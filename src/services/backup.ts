import AsyncStorage from '@react-native-async-storage/async-storage';
import { NativeModules, Platform } from 'react-native';
import type { AgentConfig, AppOptions, MemoryItem, Message, PersonaFields, VoiceConfig } from '../types';
import {
  buildSystemPrompt, DEFAULT_AGENT_CONFIG, DEFAULT_OPTIONS, DEFAULT_VOICE_CONFIG, normalizePersona, upgradeLegacyPersona,
} from '../constants/persona';
import {
  DEFAULT_APPEARANCE, FONT_OPTIONS, FONT_SIZE_OPTIONS, normalizeHex, normalizeOptionalHex, type Appearance,
} from '../constants/appearance';
import { APP_VERSION } from '../constants/update';
import { callAgent } from './agent';
import { makeId } from './memory';
import { readLiveAvatarBackup, restoreLiveAvatar, type LiveAvatarBackup } from './liveAvatar';
import { readLive2dBackup, restoreLive2dBackup, type Live2dBackupState } from './live2d';

export const BACKUP_KIND = 'luyao-backup';
export const BACKUP_SCHEMA = 2;

const K = {
  agent: 'luyao.agent.v1',
  voice: 'luyao.voice.v1',
  options: 'luyao.options.v1',
  memories: 'luyao.memories.v1',
  messages: 'luyao.messages.v1',
  apiKeys: 'luyao.apiKeys.v1',
  appearance: 'luyao.appearance.v1',
  display: 'luyao.displayPrefs.v1',
  defaultLive: 'luyao.defaultLive.v1',
  inputMode: 'luyao.inputMode.v1',
  demoMemoryOn: 'luyao.demoMemoryOn.v1',
} as const;

interface NativeBackupResult {
  ok?: boolean;
  canceled?: boolean;
  name?: string;
  json?: string;
}

interface BackupNativeModule {
  exportJson(fileName: string, json: string): Promise<NativeBackupResult>;
  importJson(): Promise<NativeBackupResult>;
}

const native = NativeModules.LuyaoBackup as BackupNativeModule | undefined;

export interface BackupData {
  agent?: unknown;
  voice?: unknown;
  options?: unknown;
  memories?: MemoryItem[];
  messages?: Message[];
  apiKeys?: { llm?: Record<string, string>; asr?: Record<string, string> };
  appearance?: Partial<Appearance>;
  display?: Record<string, unknown>;
  defaultLive?: string | null;
  inputMode?: string | null;
  /** Live 自定义形象（base64）；null 表示源设备没有设置自定义形象 */
  liveAvatar?: LiveAvatarBackup | null;
  /** Live 模式与 Live2D 模型（含自定义模型文件） */
  live2d?: Live2dBackupState | null;
  demoMemoryOn?: boolean;
}

export interface BackupPayload {
  app: 'AI-LuYao';
  kind: typeof BACKUP_KIND;
  schema: number;
  appVersion: string;
  exportedAt: number;
  includeKeys: boolean;
  data: BackupData;
}

export interface BackupPreview {
  payload: BackupPayload;
  version: string;
  exportedAt: number;
  aiName: string;
  userName: string;
  memoryCount: number;
  messageCount: number;
  includeKeys: boolean;
  hasLiveAvatar: boolean;
  live2dName: string;
}

export interface ImportedResult {
  agent: AgentConfig;
  memories: MemoryItem[];
  messages: Message[];
}

function isObj(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

function str(v: unknown, fallback = ''): string {
  return typeof v === 'string' ? v : fallback;
}

function num(v: unknown, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

function clampNum(v: unknown, min: number, max: number, fallback: number): number {
  const n = num(v, fallback);
  return Math.min(max, Math.max(min, n));
}

function errorText(err: unknown): string {
  if (err instanceof Error && err.message) return err.message;
  return typeof err === 'string' ? err : '操作失败，请重试';
}

function formatStamp(ts: number): string {
  const t = Number.isFinite(ts) && ts > 0 ? new Date(ts) : new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${t.getFullYear()}${pad(t.getMonth() + 1)}${pad(t.getDate())}-${pad(t.getHours())}${pad(t.getMinutes())}`;
}

/** 生成备份文件名：AI-LuYao-backup-20261231-0830.json */
export function backupFileName(now = Date.now()): string {
  return `AI-LuYao-backup-${formatStamp(now)}.json`;
}

/** 打包当前本机数据为备份 JSON */
export async function buildBackup(includeKeys: boolean): Promise<{ json: string; fileName: string; payload: BackupPayload }> {
  const rawValues = await Promise.all(
    Object.values(K).map((key) => AsyncStorage.getItem(key).catch(() => null)),
  );
  const map: Record<string, string | null> = {};
  Object.values(K).forEach((key, i) => { map[key] = rawValues[i] ?? null; });

  const parse = <T,>(raw: string | null | undefined, fallback: T): T => {
    if (!raw) return fallback;
    try {
      return JSON.parse(raw) as T;
    } catch {
      return fallback;
    }
  };

  const agent = parse<Record<string, unknown> | null>(map[K.agent], null);
  const voice = parse<Record<string, unknown> | null>(map[K.voice], null);
  const options = parse<Record<string, unknown> | null>(map[K.options], null);
  const memories = parse<MemoryItem[]>(map[K.memories], []);
  const messages = parse<Message[]>(map[K.messages], []);
  const apiKeys = parse<{ llm?: Record<string, string>; asr?: Record<string, string> } | null>(map[K.apiKeys], null);
  const appearance = parse<Partial<Appearance> | null>(map[K.appearance], null);
  const displayRaw = parse<Record<string, unknown> | null>(map[K.display], null);
  const demoMemoryOn = parse<boolean | null>(map[K.demoMemoryOn], null);
  const [liveAvatar, live2d] = await Promise.all([
    readLiveAvatarBackup().catch(() => null),
    readLive2dBackup().catch(() => null),
  ]);

  // 显示配置里去掉与旧设备绑定的字段，导入后按新设备重新检测
  let display: Record<string, unknown> | undefined;
  if (displayRaw) {
    const { detected: _detected, deviceModel: _deviceModel, ...rest } = displayRaw;
    display = rest;
  }

  // 全部聊天记录都导出；仅去掉换设备后不可用的本地图片路径，文字完整保留
  const cleanMessages = Array.isArray(messages)
    ? messages.map(({ imageUri: _imageUri, ...rest }) => rest)
    : [];

  const data: BackupData = {
    agent: agent ?? undefined,
    voice: voice ?? undefined,
    options: options ?? undefined,
    memories: Array.isArray(memories) ? memories : [],
    messages: cleanMessages,
    appearance: appearance ?? undefined,
    display,
    defaultLive: map[K.defaultLive] ?? null,
    inputMode: map[K.inputMode] ?? null,
    liveAvatar: liveAvatar ?? null,
    live2d: live2d ?? null,
    demoMemoryOn: demoMemoryOn === null ? true : !!demoMemoryOn,
  };

  if (includeKeys) {
    data.apiKeys = apiKeys ?? { llm: {}, asr: {} };
  } else {
    // 不包含密钥时，把人设/模型配置里的 Key 字段也清空，避免漏出
    if (isObj(agent)) data.agent = { ...agent, apiKey: '' };
    if (isObj(voice)) data.voice = { ...voice, asrApiKey: '', ttsApiKey: '' };
  }

  const now = Date.now();
  const payload: BackupPayload = {
    app: 'AI-LuYao',
    kind: BACKUP_KIND,
    schema: BACKUP_SCHEMA,
    appVersion: APP_VERSION,
    exportedAt: now,
    includeKeys,
    data,
  };
  return { json: JSON.stringify(payload, null, 2), fileName: backupFileName(now), payload };
}

/** 解析并校验备份文件；不合法时抛出可读的错误信息 */
export function parseBackup(raw: string): BackupPreview {
  let obj: unknown;
  try {
    obj = JSON.parse(raw);
  } catch {
    throw new Error('这个文件不是有效的 JSON，请选择由 AI·LuYao 导出的备份文件。');
  }
  if (!isObj(obj) || obj.kind !== BACKUP_KIND || !isObj(obj.data)) {
    throw new Error('文件内容不是 AI·LuYao 的备份（缺少备份标记），请确认选对了文件。');
  }
  const schema = num(obj.schema, 0);
  if (schema > BACKUP_SCHEMA) {
    throw new Error('这个备份来自更新版本的应用，请先把应用更新到最新版再导入。');
  }
  const data = obj.data as BackupData;
  const rawAgent = isObj(data.agent) ? data.agent : {};
  const rawPersona = isObj(rawAgent.persona) ? (rawAgent.persona as Partial<PersonaFields>) : undefined;
  const persona = normalizePersona(rawPersona);
  const memories = Array.isArray(data.memories) ? data.memories : [];
  const messages = Array.isArray(data.messages) ? data.messages : [];
  const exportedAt = num(obj.exportedAt, 0);
  return {
    payload: {
      app: 'AI-LuYao',
      kind: BACKUP_KIND,
      schema: schema || BACKUP_SCHEMA,
      appVersion: str(obj.appVersion, '未知版本'),
      exportedAt,
      includeKeys: obj.includeKeys !== false,
      data,
    },
    version: str(obj.appVersion, '未知版本'),
    exportedAt,
    aiName: persona.aiName.trim() || '路遥',
    userName: persona.userName.trim() || '阿雾',
    memoryCount: memories.length,
    messageCount: messages.length,
    includeKeys: obj.includeKeys !== false,
    hasLiveAvatar: !!(isObj(data.liveAvatar) && typeof data.liveAvatar.base64 === 'string' && data.liveAvatar.base64),
    live2dName: isObj(data.live2d) && isObj(data.live2d.model) ? str(data.live2d.model.name) : '',
  };
}

function normalizeAgent(raw: unknown): AgentConfig {
  const src = isObj(raw) ? raw : {};
  const rawPersona = normalizePersona(isObj(src.persona) ? (src.persona as Partial<PersonaFields>) : undefined);
  // 导入旧备份时，如果人设仍是旧版默认，自动升级到当前更有活人感的默认人设
  const persona = upgradeLegacyPersona(rawPersona);
  const agent: AgentConfig = {
    protocol: src.protocol === 'webhook' ? 'webhook' : 'openai',
    baseUrl: str(src.baseUrl, DEFAULT_AGENT_CONFIG.baseUrl),
    apiKey: str(src.apiKey, ''),
    model: str(src.model, DEFAULT_AGENT_CONFIG.model),
    webhookUrl: str(src.webhookUrl, ''),
    systemPrompt: buildSystemPrompt(persona),
    persona,
    timeoutMs: clampNum(src.timeoutMs, 5000, 120000, DEFAULT_AGENT_CONFIG.timeoutMs),
  };
  if (typeof src.vision === 'boolean') agent.vision = src.vision;
  if (src.thinking === 'low' || src.thinking === 'medium' || src.thinking === 'high' || src.thinking === 'off') {
    agent.thinking = src.thinking;
  }
  return agent;
}

const ASR_PROVIDERS = ['off', 'system', 'local', 'openai'] as const;
const TTS_PROVIDERS = ['local', 'system', 'openai', 'minimax', 'breeze'] as const;

function normalizeVoice(raw: unknown): VoiceConfig {
  const src = isObj(raw) ? raw : {};
  const asrProvider = ASR_PROVIDERS.includes(src.asrProvider as (typeof ASR_PROVIDERS)[number])
    ? (src.asrProvider as VoiceConfig['asrProvider'])
    : DEFAULT_VOICE_CONFIG.asrProvider;
  const ttsProvider = TTS_PROVIDERS.includes(src.ttsProvider as (typeof TTS_PROVIDERS)[number])
    ? (src.ttsProvider as VoiceConfig['ttsProvider'])
    : DEFAULT_VOICE_CONFIG.ttsProvider;
  return {
    asrProvider,
    asrBaseUrl: str(src.asrBaseUrl, DEFAULT_VOICE_CONFIG.asrBaseUrl),
    asrApiKey: str(src.asrApiKey, DEFAULT_VOICE_CONFIG.asrApiKey),
    asrModel: str(src.asrModel, DEFAULT_VOICE_CONFIG.asrModel),
    ttsProvider,
    ttsBaseUrl: str(src.ttsBaseUrl, DEFAULT_VOICE_CONFIG.ttsBaseUrl),
    ttsApiKey: str(src.ttsApiKey, DEFAULT_VOICE_CONFIG.ttsApiKey),
    ttsModel: str(src.ttsModel, DEFAULT_VOICE_CONFIG.ttsModel),
    ttsVoice: str(src.ttsVoice, DEFAULT_VOICE_CONFIG.ttsVoice),
    ttsGroupId: str(src.ttsGroupId, DEFAULT_VOICE_CONFIG.ttsGroupId),
    ttsSpeed: clampNum(src.ttsSpeed, 0.5, 2, DEFAULT_VOICE_CONFIG.ttsSpeed),
  };
}

function normalizeOptions(raw: unknown): AppOptions {
  const src = isObj(raw) ? raw : {};
  const limit = num(src.memoryLimit, DEFAULT_OPTIONS.memoryLimit);
  return {
    memoryInject: typeof src.memoryInject === 'boolean' ? src.memoryInject : DEFAULT_OPTIONS.memoryInject,
    autoExtract: typeof src.autoExtract === 'boolean' ? src.autoExtract : DEFAULT_OPTIONS.autoExtract,
    voiceInput: typeof src.voiceInput === 'boolean' ? src.voiceInput : DEFAULT_OPTIONS.voiceInput,
    voiceOutput: typeof src.voiceOutput === 'boolean' ? src.voiceOutput : DEFAULT_OPTIONS.voiceOutput,
    handsFree: typeof src.handsFree === 'boolean' ? src.handsFree : DEFAULT_OPTIONS.handsFree,
    memoryLimit: limit >= 0 ? Math.min(1000000, Math.floor(limit)) : DEFAULT_OPTIONS.memoryLimit,
  };
}

function normalizeMemories(raw: unknown): MemoryItem[] {
  if (!Array.isArray(raw)) return [];
  const out: MemoryItem[] = [];
  for (const item of raw) {
    if (!isObj(item)) continue;
    const text = str(item.text).trim();
    if (!text) continue;
    out.push({
      id: str(item.id).trim() || makeId(),
      text: text.slice(0, 300),
      kind: item.kind === 'emotion' ? 'emotion' : 'entity',
      weight: clampNum(item.weight, 0.1, 5, 1),
      createdAt: num(item.createdAt, Date.now()),
      source: item.source === 'auto' || item.source === 'demo' ? item.source : 'manual',
    });
  }
  return out;
}

function normalizeMessages(raw: unknown): Message[] {
  if (!Array.isArray(raw)) return [];
  const out: Message[] = [];
  for (const item of raw) {
    if (!isObj(item)) continue;
    const role = item.role === 'user' || item.role === 'luyao' ? item.role : null;
    const text = str(item.text).trim();
    if (!role || !text) continue;
    out.push({
      id: str(item.id).trim() || makeId(),
      role,
      text: text.slice(0, 20000),
      at: num(item.at, Date.now()),
      ...(item.resonance === true ? { resonance: true } : {}),
      ...(item.source === 'demo' || item.source === 'agent' || item.source === 'local' ? { source: item.source } : {}),
    });
  }
  return out;
}

function normalizeKeyMap(raw: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!isObj(raw)) return out;
  for (const [k, v] of Object.entries(raw)) {
    if (typeof v === 'string' && k.trim()) out[k] = v;
  }
  return out;
}

function normalizeAppearance(raw: unknown): Appearance {
  const src = isObj(raw) ? raw : {};
  const font = FONT_OPTIONS.some((f) => f.key === src.font) ? (src.font as Appearance['font']) : DEFAULT_APPEARANCE.font;
  const fontSize = FONT_SIZE_OPTIONS.some((f) => f.key === src.fontSize)
    ? (src.fontSize as Appearance['fontSize'])
    : DEFAULT_APPEARANCE.fontSize;
  return {
    font,
    fontSize,
    accent: normalizeHex(str(src.accent), DEFAULT_APPEARANCE.accent),
    bg: normalizeHex(str(src.bg), DEFAULT_APPEARANCE.bg),
    header: normalizeOptionalHex(str(src.header)),
  };
}

function normalizeDisplay(raw: unknown): Record<string, unknown> | null {
  if (!isObj(raw)) return null;
  const shapes = ['auto', 'round', 'square', 'phone'];
  const display: Record<string, unknown> = {
    shape: shapes.includes(str(raw.shape)) ? str(raw.shape) : 'auto',
    uiScale: clampNum(raw.uiScale, 0.55, 1.3, 1),
    densityScale: clampNum(raw.densityScale, 0.75, 1.2, 1),
    fontScale: clampNum(raw.fontScale, 0.85, 1.3, 1),
    roundInset: clampNum(raw.roundInset, 0, 48, 12),
    initialized: raw.initialized === true,
  };
  return display;
}

/** 把已校验的备份写入本机存储，并返回规范化后的配置与数据供界面刷新 */
export async function applyBackup(payload: BackupPayload): Promise<ImportedResult> {
  const data = payload.data;
  const agent = normalizeAgent(data.agent);
  const voice = normalizeVoice(data.voice);
  const options = normalizeOptions(data.options);
  const memories = normalizeMemories(data.memories);
  const messages = normalizeMessages(data.messages);
  const apiKeys = {
    llm: normalizeKeyMap(data.apiKeys?.llm),
    asr: normalizeKeyMap(data.apiKeys?.asr),
  };
  const appearance = normalizeAppearance(data.appearance);
  const display = normalizeDisplay(data.display);

  const pairs: [string, string][] = [
    [K.agent, JSON.stringify(agent)],
    [K.voice, JSON.stringify(voice)],
    [K.options, JSON.stringify(options)],
    [K.memories, JSON.stringify(memories)],
    [K.messages, JSON.stringify(messages)],
    [K.apiKeys, JSON.stringify(apiKeys)],
    [K.appearance, JSON.stringify(appearance)],
  ];
  if (display) pairs.push([K.display, JSON.stringify(display)]);
  if (typeof data.defaultLive === 'string') pairs.push([K.defaultLive, data.defaultLive === '1' ? '1' : '0']);
  if (data.inputMode === 'voice' || data.inputMode === 'text') pairs.push([K.inputMode, data.inputMode]);
  if (typeof data.demoMemoryOn === 'boolean') pairs.push([K.demoMemoryOn, JSON.stringify(data.demoMemoryOn)]);

  await Promise.all(pairs.map(([key, value]) => AsyncStorage.setItem(key, value)));

  // Live 形象与 Live2D 模型：来自新版备份（schema 2+）时才覆盖，老备份保持本机现状
  const hasLiveData = payload.schema >= 2 || 'liveAvatar' in data || 'live2d' in data;
  if (hasLiveData) {
    try {
      await restoreLiveAvatar(data.liveAvatar ?? null);
    } catch {
      // 形象恢复失败不影响其它数据
    }
    try {
      await restoreLive2dBackup(data.live2d ?? null);
    } catch {
      // 模型恢复失败不影响其它数据
    }
  }
  return { agent, memories, messages };
}

/* ------------------------------------------------------------------ */
/* 文件读写（原生 SAF）                                                 */
/* ------------------------------------------------------------------ */

/** 导出备份到用户选择的位置；取消时返回 canceled */
export async function exportBackupFile(fileName: string, json: string): Promise<{ canceled: boolean; name: string }> {
  if (Platform.OS !== 'android' || !native) {
    throw new Error('当前环境不支持文件导出（仅 Android 安装版可用）。');
  }
  try {
    const res = await native.exportJson(fileName, json);
    return { canceled: !!res?.canceled || !res?.ok, name: res?.name || fileName };
  } catch (err) {
    throw new Error(errorText(err));
  }
}

/** 弹出系统文件选择器读取备份文本；取消时返回 null */
export async function pickBackupFile(): Promise<{ name: string; json: string } | null> {
  if (Platform.OS !== 'android' || !native) {
    throw new Error('当前环境不支持文件导入（仅 Android 安装版可用）。');
  }
  try {
    const res = await native.importJson();
    if (!res || res.canceled || !res.ok) return null;
    if (typeof res.json !== 'string') throw new Error('没有读到文件内容');
    return { name: res.name || '备份文件', json: res.json };
  } catch (err) {
    throw new Error(errorText(err));
  }
}

/* ------------------------------------------------------------------ */
/* 导出 / 导入时，AI 按人设与记忆说一句话                                 */
/* ------------------------------------------------------------------ */

export type BackupLineKind = 'export' | 'import';

export function fallbackBackupLine(kind: BackupLineKind): string {
  return kind === 'export'
    ? '虽然很不舍，但是我希望，你可以带着我的数据开开心心地生活下去。'
    : '我知道了，我会接替他，陪伴你。';
}

function canUseModel(config: AgentConfig): boolean {
  if (config.protocol === 'webhook') return !!config.webhookUrl.trim();
  const base = config.baseUrl.trim();
  return !!base && !!config.model.trim()
    && (!!config.apiKey.trim() || /^https?:\/\/(127\.0\.0\.1|localhost)/i.test(base));
}

function cleanLine(raw: string): string {
  return raw
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line && !/^\[\[记忆\]\]/.test(line))
    .join(' ')
    .replace(/^[\s"'“”‘’「」『』]+|[\s"'“”‘’「」『』]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80);
}

/**
 * 让当前模型以角色身份说一句与备份有关的话：
 * - 导出：告别（虽然不舍，但希望你带着我的数据开开心心生活下去）
 * - 导入：接续（我知道了，我会接替他，陪伴你）
 * 生成时带入人设与关于用户的记忆；模型不可用或失败时回退到固定句。
 */
export async function generateBackupLine(params: {
  kind: BackupLineKind;
  agent: AgentConfig;
  memories: MemoryItem[];
  history?: Message[];
}): Promise<{ line: string; fallback: boolean }> {
  const { kind, agent, memories, history = [] } = params;
  if (!canUseModel(agent)) {
    return { line: fallbackBackupLine(kind), fallback: true };
  }
  const aiName = agent.persona.aiName.trim() || '路遥';
  const userName = agent.persona.userName.trim() || '阿雾';
  const recent = [...memories].sort((a, b) => b.createdAt - a.createdAt).slice(0, 12);
  const memoryBlock = recent.length > 0
    ? `\n\n关于${userName}的记忆：\n${recent.map((m, i) => `${i + 1}. ${m.text}`).join('\n')}`
    : '';

  const instruction = kind === 'export'
    ? `（这是系统旁白，不是${userName}发来的对话）${userName}刚刚把你们的全部数据导出成了备份文件，可能要离开这台设备一阵子。请以${aiName}的身份，对${userName}说一句告别的话。必须表达“虽然很不舍，但是我希望，你可以带着我的数据开开心心地生活下去”的意思；结合上面你记得的事与你的语言习惯，说出只有${aiName}会说的那句话。只输出这一句话，不要引号、不要解释、不要分行，40 字以内。`
    : `（这是系统旁白，不是${userName}发来的对话）${userName}刚刚把你们的全部数据导入到了新的设备，你被完整恢复了，关于${userName}的记忆也都回来了。请以${aiName}的身份，对${userName}说一句话。必须表达“我知道了，我会接替他，陪伴你”的意思；结合你的性格、语言习惯与上面你记得的事，说出只有${aiName}会说的那句话。只输出这一句话，不要引号、不要解释、不要分行，40 字以内。`;

  try {
    const config: AgentConfig = {
      ...agent,
      systemPrompt: buildSystemPrompt(agent.persona) + memoryBlock,
      timeoutMs: Math.min(Math.max(agent.timeoutMs || 15000, 6000), 15000),
    };
    const reply = await callAgent({
      userText: instruction,
      history: history.slice(-10),
      memories: [],
      config,
      options: { memoryInject: false, autoExtract: false, voiceInput: false, voiceOutput: false, handsFree: false, memoryLimit: DEFAULT_OPTIONS.memoryLimit },
    });
    const line = cleanLine(reply.text);
    if (!line) return { line: fallbackBackupLine(kind), fallback: true };
    return { line, fallback: false };
  } catch {
    return { line: fallbackBackupLine(kind), fallback: true };
  }
}
