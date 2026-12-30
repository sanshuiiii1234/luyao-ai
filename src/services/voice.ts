import { NativeEventEmitter, NativeModules, Platform } from 'react-native';
import * as Speech from 'expo-speech';
import { createAudioPlayer, setAudioModeAsync } from 'expo-audio';
import type { AudioPlayer } from 'expo-audio';
import { File, Paths } from 'expo-file-system';
import type { AgentConfig, VoiceConfig } from '../types';

interface WebRecognition {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((event: { results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> }) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
}

type WebRecognitionCtor = new () => WebRecognition;

function getWebRecognitionCtor(): WebRecognitionCtor | null {
  if (Platform.OS !== 'web' || typeof window === 'undefined') return null;
  const w = window as unknown as Record<string, unknown>;
  return (w.SpeechRecognition as WebRecognitionCtor | undefined) ??
    (w.webkitSpeechRecognition as WebRecognitionCtor | undefined) ??
    null;
}

export function isWebSpeechSupported(): boolean {
  return getWebRecognitionCtor() !== null;
}

/* ------------------------------------------------------------------ */
/* 错误与通用工具                                                       */
/* ------------------------------------------------------------------ */

function voiceError(message: string): Error {
  const err = new Error(message);
  err.name = 'VoiceMessage';
  return err;
}

function clip(text: string): string {
  const t = text.replace(/\s+/g, ' ').trim();
  return t.length > 120 ? `${t.slice(0, 120)}…` : t;
}

function resolveBase(own: string, fallback: string): string {
  return (own.trim() || fallback.trim()).replace(/\/+$/, '');
}

function resolveKey(own: string, fallback: string): string {
  return own.trim() || fallback.trim();
}

function describeHttpError(status: number, detail: string): string {
  const extra = clip(detail);
  if (status === 401 || status === 403) {
    return `语音服务鉴权失败（HTTP ${status}），请核对「语音」里的地址与 API Key。${extra ? `服务端说：${extra}` : ''}`;
  }
  if (status === 404) {
    return `语音接口不存在（HTTP 404），请核对 Base URL、模型名或路径。${extra ? `服务端说：${extra}` : ''}`;
  }
  if (status === 429) {
    return `语音服务限流或额度不足（HTTP 429）。${extra ? `服务端说：${extra}` : ''}`;
  }
  if (status >= 400) {
    return `语音服务返回 HTTP ${status}。${extra ? `服务端说：${extra}` : ''}`;
  }
  return extra;
}

async function withTimeout<T>(task: (signal: AbortSignal) => Promise<T>, timeoutMs: number, label: string): Promise<T> {
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  try {
    return await task(controller.signal);
  } catch (err) {
    if (timedOut) {
      throw voiceError(`${label}超时（${Math.round(timeoutMs / 1000)} 秒内没有响应），请检查网络与语音服务地址。`);
    }
    if (err instanceof Error && err.name === 'VoiceMessage') throw err;
    const raw = err instanceof Error ? err.message : '';
    if (/abort|cancel/i.test(raw)) throw voiceError(`${label}被中断了，请再试一次。`);
    if (err instanceof TypeError || /network request failed|failed to fetch|network error/i.test(raw)) {
      throw voiceError(`连不上语音服务。若是网页预览，可能是目标服务未开放跨域（CORS）；App 端请检查网络与地址。`);
    }
    throw voiceError(`${label}失败：${raw || '未知错误'}`);
  } finally {
    clearTimeout(timer);
  }
}

/* ------------------------------------------------------------------ */
/* 系统 TTS（兜底）                                                     */
/* ------------------------------------------------------------------ */

let cloudPlayer: AudioPlayer | null = null;
let webAudio: HTMLAudioElement | null = null;
let webAudioUrl: string | null = null;
let speakSeq = 0;
/** 系统 TTS 是否正在播报（用于避免多余 stop 与热启动冲突） */
let sysSpeaking = false;
/** 原生 TTS 当前正在播报的 utteranceId */
let ttsActiveId = '';
/** 原生 TTS 起播回调（按 utteranceId） */
const ttsStartHandlers = new Map<string, () => void>();
let ttsEventsBound = false;

interface TtsNative {
  prepare(): void;
  speakBatch(segments: string[], rate: number, pitch: number, volume: number): Promise<string>;
  stop(): void;
  info(): Promise<Record<string, unknown>>;
}

/** 常驻系统 TTS 原生模块（Android）：免去每次播报重建引擎 / 重设语言带来的延迟 */
function getNativeTts(): TtsNative | null {
  if (Platform.OS !== 'android') return null;
  const mod = (NativeModules as unknown as Record<string, unknown>).LuyaoTts as TtsNative | undefined;
  return mod ?? null;
}

/* ------------------------- 内置离线语音（sherpa-onnx） ------------------------- */

interface LocalTtsNative {
  prepare(): Promise<boolean>;
  speak(segments: string[], speed: number): Promise<boolean>;
  stop(): void;
}

function getLocalTts(): LocalTtsNative | null {
  if (Platform.OS !== 'android') return null;
  const mod = (NativeModules as unknown as Record<string, unknown>).LuyaoLocalTts as LocalTtsNative | undefined;
  return mod ?? null;
}

let localTtsBound = false;
let localStartCb: (() => void) | null = null;
let localTtsError = '';

/** 内置离线语音最近一次失败原因，供诊断日志显示 */
export function describeLocalTts(): string {
  return localTtsError;
}

function bindLocalTtsEvents(mod: LocalTtsNative): void {
  if (localTtsBound) return;
  localTtsBound = true;
  try {
    const emitter = new NativeEventEmitter(mod as never);
    emitter.addListener('onLocalTtsStart', () => {
      sysSpeaking = true;
      const cb = localStartCb;
      localStartCb = null;
      if (cb) {
        try {
          cb();
        } catch {
          // 忽略回调异常
        }
      }
    });
    const end = () => {
      sysSpeaking = false;
      localStartCb = null;
    };
    emitter.addListener('onLocalTtsDone', end);
    emitter.addListener('onLocalTtsError', (e?: { detail?: string }) => {
      localTtsError = String(e?.detail || '未知错误');
      end();
    });
  } catch {
    localTtsBound = false;
  }
}

/** 最近一次读到的系统 TTS 引擎名，用于起播日志 */
let cachedTtsEngine = '';
export function systemTtsTag(): string {
  return cachedTtsEngine;
}

function bindTtsEvents(mod: TtsNative): void {
  if (ttsEventsBound) return;
  ttsEventsBound = true;
  try {
    const emitter = new NativeEventEmitter(mod as never);
    emitter.addListener('onTtsStart', (e: { id?: string }) => {
      const id = e?.id || '';
      ttsActiveId = id;
      sysSpeaking = true;
      const cb = ttsStartHandlers.get(id);
      if (cb) {
        ttsStartHandlers.delete(id);
        try {
          cb();
        } catch {
          // 忽略回调异常
        }
      }
    });
    const finish = (e: { id?: string }) => {
      const id = e?.id || '';
      if (id) ttsStartHandlers.delete(id);
      if (!id || id === ttsActiveId) sysSpeaking = false;
    };
    emitter.addListener('onTtsDone', finish);
    emitter.addListener('onTtsError', finish);
    emitter.addListener('onTtsReady', (e: { detail?: string }) => {
      const name = String(e?.detail || '').split('|')[0];
      if (name && name !== '?') cachedTtsEngine = name;
    });
  } catch {
    ttsEventsBound = false;
  }
}

/**
 * 把整段回复切成短句，首句尽量短：
 * 不少系统 TTS 引擎是「整段合成完才出声」，首句越短起播越快，
 * 后面的句子排队，播首句的同时后台继续合成。
 */
export function splitForTts(text: string): string[] {
  const cleaned = text.replace(/[\u0000-\u001f]+/g, ' ').replace(/[ \t]{2,}/g, ' ').trim();
  if (!cleaned) return [];
  const sentences = cleaned.match(/[^。！？!?；;\n]+[。！？!?；;…]*/g) || [cleaned];
  const parts: string[] = [];
  const pushLong = (s: string) => {
    if (s.length <= 16) {
      parts.push(s);
      return;
    }
    // 长句按逗号 / 顿号 / 冒号再切，单段不超过 16 字
    const clauses: string[] = [];
    let from = 0;
    for (let i = 0; i < s.length; i += 1) {
      if ('，,、：:'.includes(s[i])) {
        clauses.push(s.slice(from, i + 1));
        from = i + 1;
      }
    }
    if (from < s.length) clauses.push(s.slice(from));
    let buf = '';
    for (const c of clauses) {
      if (buf && (buf + c).length > 16) {
        parts.push(buf);
        buf = c;
      } else {
        buf += c;
      }
    }
    if (buf) parts.push(buf);
  };
  for (const raw of sentences) {
    const s = raw.trim();
    if (s) pushLong(s);
  }
  // 首句压到 8 字以内（优先在第一个标点断开）：首包合成越快，开口越早
  if (parts.length && parts[0].length > 8) {
    const first = parts[0];
    let cut = -1;
    for (let i = 0; i < first.length; i += 1) {
      if ('，,、：:。！？!?；;'.includes(first[i])) {
        cut = i;
        break;
      }
    }
    if (cut < 0 || cut > 7) cut = 7;
    if (cut >= 2 && cut < first.length - 1) {
      parts.splice(0, 1, first.slice(0, cut + 1), first.slice(cut + 1));
    }
  }
  return parts.slice(0, 40);
}

function resetSpeechState(): void {
  speakSeq += 1;
  sysSpeaking = false;
  ttsActiveId = '';
  ttsStartHandlers.clear();
  localStartCb = null;
}

function speakWithExpo(text: string, onStart?: () => void): void {
  const start = () => {
    sysSpeaking = true;
    Speech.speak(text, {
      language: 'zh-CN',
      rate: 0.92,
      pitch: 0.96,
      onStart: () => { sysSpeaking = true; onStart?.(); },
      onDone: () => { sysSpeaking = false; },
      onStopped: () => { sysSpeaking = false; },
      onError: () => { sysSpeaking = false; },
    });
  };
  // 先等系统引擎把上一条停干净再开口，避免刚 stop 就 speak 被吞掉或延迟出声
  try {
    Promise.resolve(Speech.stop()).then(start, start);
  } catch {
    start();
  }
}

/** 系统音色播报（原生常驻 TTS 优先，失败退回 expo-speech） */
function speakSystem(clean: string, onStart?: () => void): void {
  const native = getNativeTts();
  if (native) {
    bindTtsEvents(native);
    try {
      native.prepare();
      const segments = splitForTts(clean);
      native
        .speakBatch(segments.length ? segments : [clean], 0.92, 0.96, 1)
        .then((id) => {
          if (!id) {
            speakWithExpo(clean, onStart);
            return;
          }
          if (onStart) ttsStartHandlers.set(id, onStart);
          sysSpeaking = true;
        })
        .catch(() => speakWithExpo(clean, onStart));
      return;
    } catch {
      // 原生调用异常时走 expo-speech 兜底
    }
  }
  speakWithExpo(clean, onStart);
}

export function speak(
  text: string,
  enabled: boolean,
  onStart?: () => void,
  provider: 'local' | 'system' = 'system',
): void {
  if (!enabled || !text.trim()) return;
  const clean = text.trim();
  resetSpeechState();
  if (Platform.OS === 'web' && typeof window !== 'undefined' && 'speechSynthesis' in window) {
    const synth = window.speechSynthesis;
    synth.cancel();
    const utter = new SpeechSynthesisUtterance(clean);
    utter.lang = 'zh-CN';
    utter.rate = 0.92;
    utter.pitch = 0.96;
    if (onStart) utter.onstart = () => onStart();
    synth.speak(utter);
    return;
  }
  if (provider === 'local') {
    const local = getLocalTts();
    if (local) {
      bindLocalTtsEvents(local);
      localStartCb = onStart ?? null;
      const segments = splitForTts(clean);
      local
        .speak(segments.length ? segments : [clean], 0.95)
        .then((ok) => {
          if (ok) {
            sysSpeaking = true;
            cachedTtsEngine = '内置离线·小雅';
            return;
          }
          localStartCb = null;
          speakSystem(clean, onStart);
        })
        .catch(() => {
          localStartCb = null;
          speakSystem(clean, onStart);
        });
      return;
    }
  }
  speakSystem(clean, onStart);
}

/** 预加载内置离线语音模型（解压 + 初始化引擎，不发声） */
export function prepareLocalTts(): Promise<boolean> {
  const local = getLocalTts();
  if (!local) {
    localTtsError = '原生模块未注册';
    return Promise.resolve(false);
  }
  bindLocalTtsEvents(local);
  try {
    return local.prepare().catch((e) => {
      localTtsError = e instanceof Error ? e.message : String(e);
      return false;
    });
  } catch (e) {
    localTtsError = e instanceof Error ? e.message : String(e);
    return Promise.resolve(false);
  }
}

/**
 * 启动后预热语音：内置离线语音提前解压并加载模型；
 * 系统 TTS 引擎也初始化好（部分机器首次初始化较慢）。
 */
export function warmUpSpeech(): void {
  if (Platform.OS !== 'android') return;
  const local = getLocalTts();
  if (local) {
    void prepareLocalTts();
  }
  const native = getNativeTts();
  if (native) {
    bindTtsEvents(native);
    try {
      native.prepare();
    } catch {
      // 热启动失败不影响正常播报
    }
    return;
  }
  if (local) return;
  if (sysSpeaking) return;
  try {
    Speech.speak('。', { language: 'zh-CN', rate: 1.6, volume: 0 });
  } catch {
    // 热启动失败不影响正常播报
  }
}

/** 读取系统 TTS 引擎状态，供诊断日志显示 */
export async function describeSystemTts(): Promise<string> {
  const native = getNativeTts();
  if (!native) return 'expo-speech';
  try {
    const info = await native.info();
    const state = info.ready ? '已就绪' : info.failed ? '初始化失败' : '初始化中';
    const engine = String(info.engine || '未知引擎');
    const cost = Number(info.initCost || 0);
    const lang = info.langOk ? '中文可用' : '中文语音包缺失';
    cachedTtsEngine = engine;
    return `${state} · ${engine} · ${cost}ms · ${lang}`;
  } catch {
    return '未知';
  }
}

function stopCloudAudio(): void {
  if (cloudEndWaiter) {
    const waiter = cloudEndWaiter;
    cloudEndWaiter = null;
    waiter();
  }
  if (cloudPlayer) {
    try {
      cloudPlayer.pause();
      cloudPlayer.remove();
    } catch {
      // 播放器可能已被释放
    }
    cloudPlayer = null;
  }
  if (webAudio) {
    try {
      webAudio.pause();
      webAudio.src = '';
    } catch {
      // 忽略
    }
    webAudio = null;
  }
  if (webAudioUrl && Platform.OS === 'web') {
    try {
      URL.revokeObjectURL(webAudioUrl);
    } catch {
      // 忽略
    }
    webAudioUrl = null;
  }
}

export function stopSpeaking(): void {
  resetSpeechState();
  try {
    if (Platform.OS === 'web' && typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    } else {
      const local = getLocalTts();
      if (local) {
        try {
          local.stop();
        } catch {
          // 忽略
        }
      }
      const native = getNativeTts();
      if (native) {
        try {
          native.stop();
        } catch {
          // 忽略停止失败
        }
      } else {
        Speech.stop();
      }
    }
  } catch {
    // 忽略停止失败
  }
  stopCloudAudio();
}

/** 粗略估算朗读时长：中文约每秒 4.8 字，并预留起播与尾音。 */
export function estimateSpeechMs(text: string): number {
  const chars = text.replace(/\s+/g, '').length;
  return Math.min(45000, Math.max(2200, Math.round((chars / 4.8) * 1000) + 900));
}

/* ------------------------------------------------------------------ */
/* 云端 TTS                                                           */
/* ------------------------------------------------------------------ */

interface TtsAudio {
  bytes: Uint8Array;
  ext: string;
  mime: string;
}

function hexToBytes(hex: string): Uint8Array {
  const clean = hex.trim();
  const len = Math.floor(clean.length / 2);
  const out = new Uint8Array(len);
  for (let i = 0; i < len; i += 1) {
    const byte = parseInt(clean.substr(i * 2, 2), 16);
    out[i] = Number.isNaN(byte) ? 0 : byte;
  }
  return out;
}

async function requestOpenAiTts(text: string, voice: VoiceConfig, agent: AgentConfig): Promise<TtsAudio> {
  const base = resolveBase(voice.ttsBaseUrl, agent.baseUrl);
  if (!base) throw voiceError('请先在「语音」里填写 TTS 的 Base URL（或先配置 Agent 的 Base URL）。');
  if (!/^https?:\/\//i.test(base)) throw voiceError('TTS 的 Base URL 需要以 http:// 或 https:// 开头。');
  const url = base.endsWith('/audio/speech') ? base : `${base}/audio/speech`;
  const key = resolveKey(voice.ttsApiKey, agent.apiKey);
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (key) headers.Authorization = `Bearer ${key}`;

  return withTimeout(async (signal) => {
    const res = await fetch(url, {
      method: 'POST',
      headers,
      signal,
      body: JSON.stringify({
        model: voice.ttsModel.trim() || 'tts-1',
        input: text,
        voice: voice.ttsVoice.trim() || 'alloy',
        response_format: 'mp3',
        speed: voice.ttsSpeed || 1,
      }),
    });
    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      throw voiceError(describeHttpError(res.status, detail));
    }
    const buf = await res.arrayBuffer();
    if (!buf || buf.byteLength === 0) throw voiceError('TTS 返回了空音频。');
    return { bytes: new Uint8Array(buf), ext: 'mp3', mime: 'audio/mpeg' };
  }, 45000, '语音合成');
}

async function requestMiniMaxTts(text: string, voice: VoiceConfig, agent: AgentConfig): Promise<TtsAudio> {
  const base = resolveBase(voice.ttsBaseUrl, agent.baseUrl) || 'https://api.minimaxi.com/v1';
  if (!/^https?:\/\//i.test(base)) throw voiceError('TTS 的 Base URL 需要以 http:// 或 https:// 开头。');
  const key = resolveKey(voice.ttsApiKey, agent.apiKey);
  if (!key) throw voiceError('MiniMax 语音合成需要填写 API Key。');
  const groupId = voice.ttsGroupId.trim();
  const url = `${base}/t2a_v2${groupId ? `?GroupId=${encodeURIComponent(groupId)}` : ''}`;

  return withTimeout(async (signal) => {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
      signal,
      body: JSON.stringify({
        model: voice.ttsModel.trim() || 'speech-2.5-hd-preview',
        text,
        stream: false,
        voice_setting: {
          voice_id: voice.ttsVoice.trim() || 'female-shaonv',
          speed: voice.ttsSpeed || 1,
          vol: 1,
          pitch: 0,
        },
        audio_setting: {
          sample_rate: 32000,
          bit_rate: 128000,
          format: 'mp3',
          channel: 1,
        },
      }),
    });
    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      throw voiceError(describeHttpError(res.status, detail));
    }
    const data = (await res.json()) as {
      data?: { audio?: string };
      base_resp?: { status_code?: number; status_msg?: string };
    };
    const code = data.base_resp?.status_code;
    if (typeof code === 'number' && code !== 0) {
      const msg = data.base_resp?.status_msg || '';
      const hint = /group/i.test(msg) ? '（可能是 GroupId 缺失或不匹配）' : '';
      throw voiceError(`MiniMax 语音合成失败（${code}）：${msg || '未知原因'}${hint}`);
    }
    const hex = data.data?.audio;
    if (!hex || typeof hex !== 'string') throw voiceError('MiniMax 没有返回音频，请核对模型名与音色 ID。');
    const bytes = hexToBytes(hex);
    if (bytes.length === 0) throw voiceError('MiniMax 返回了空音频。');
    return { bytes, ext: 'mp3', mime: 'audio/mpeg' };
  }, 45000, '语音合成');
}

/** 兼容旧配置：在 OpenAI 项里填了 BreezeBlue 的地址/模型/音色时，自动按 BreezeBlue 协议请求 */
export function isBreezeVoice(voice: VoiceConfig, agent: AgentConfig): boolean {
  if (voice.ttsProvider === 'breeze') return true;
  if (voice.ttsProvider !== 'openai') return false;
  const base = resolveBase(voice.ttsBaseUrl, agent.baseUrl).toLowerCase();
  return (
    base.includes('breeze.blue') ||
    /^breeze-tts/i.test(voice.ttsModel.trim()) ||
    /^voc_/i.test(voice.ttsVoice.trim())
  );
}

/**
 * BreezeBlue（微风蓝）Developer API：
 * POST {base}/v1/text-to-speech/{voice_id}?output_format=mp3，鉴权头 xi-api-key。
 * 注意它不是 OpenAI /audio/speech 协议，模型名与音色 ID 也都在 body/path 里分别传。
 */
async function requestBreezeTts(text: string, voice: VoiceConfig, agent: AgentConfig): Promise<TtsAudio> {
  const agentIsBreeze = /breeze\.blue/i.test(agent.baseUrl);
  const base = resolveBase(voice.ttsBaseUrl, agentIsBreeze ? agent.baseUrl : '') || 'https://api.breeze.blue';
  if (!/^https?:\/\//i.test(base)) throw voiceError('BreezeBlue 的 Base URL 需要以 http:// 或 https:// 开头。');
  const root = /\/v1$/i.test(base) ? base : `${base}/v1`;
  const voiceId = voice.ttsVoice.trim();
  if (!voiceId) throw voiceError('请填写 BreezeBlue 的音色 ID（voc_ 开头）。');
  const key = (voice.ttsApiKey.trim() || (agentIsBreeze ? agent.apiKey.trim() : ''))
    .replace(/^Bearer\s+/i, '').trim();
  if (!key) throw voiceError('BreezeBlue 语音合成需要单独填写 API Key（不会沿用其他服务的 Key）。');
  const url = `${root}/text-to-speech/${encodeURIComponent(voiceId)}?output_format=mp3`;
  const body: Record<string, unknown> = { text, language_code: 'zh', voice_settings: { speed: voice.ttsSpeed || 1 } };
  const model = voice.ttsModel.trim();
  if (model) body.model_id = model;

  return withTimeout(async (signal) => {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'xi-api-key': key },
      body: JSON.stringify(body),
      signal,
    });
    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      const hint = res.status === 401 || res.status === 403
        ? '（BreezeBlue 使用 xi-api-key 请求头，请核对 API Key）'
        : '';
      throw voiceError(describeHttpError(res.status, `${detail}${hint}`));
    }
    const buf = await res.arrayBuffer();
    if (!buf || buf.byteLength === 0) throw voiceError('BreezeBlue 返回了空音频。');
    return { bytes: new Uint8Array(buf), ext: 'mp3', mime: 'audio/mpeg' };
  }, 45000, 'BreezeBlue 语音合成');
}

async function fetchTtsAudio(text: string, voice: VoiceConfig, agent: AgentConfig): Promise<TtsAudio> {
  if (isBreezeVoice(voice, agent)) return requestBreezeTts(text, voice, agent);
  return voice.ttsProvider === 'minimax'
    ? requestMiniMaxTts(text, voice, agent)
    : requestOpenAiTts(text, voice, agent);
}

async function playBytes(audio: TtsAudio): Promise<void> {
  if (Platform.OS === 'web') {
    if (typeof window === 'undefined') return;
    const blob = new Blob([audio.bytes as unknown as BlobPart], { type: audio.mime });
    webAudioUrl = URL.createObjectURL(blob);
    const el = new Audio(webAudioUrl);
    webAudio = el;
    el.onended = () => {
      if (webAudio === el) webAudio = null;
      if (webAudioUrl) {
        try {
          URL.revokeObjectURL(webAudioUrl);
        } catch {
          // 忽略
        }
        webAudioUrl = null;
      }
    };
    await el.play().catch(() => undefined);
    return;
  }

  const file = new File(Paths.cache, `luyao-tts.${audio.ext}`);
  if (file.exists) file.delete();
  file.create();
  // 注意：expo-file-system 58 的 write 是异步的，不 await 会读到空文件
  await file.write(audio.bytes);
  await setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true });
  cloudPlayer = createAudioPlayer({ uri: file.uri });
  cloudPlayer.play();
}

/** 等当前这句真正播完，便于下一句无缝接上；停止播报时由 cloudEndWaiter 立刻解锁 */
let cloudEndWaiter: (() => void) | null = null;

function playSegmentToEnd(audio: TtsAudio, seq: number, onPlayStart?: () => void): Promise<void> {
  return new Promise<void>((resolve) => {
    let done = false;
    let cur: AudioPlayer | null = null;
    let sub: { remove?: () => void } | null = null;
    const finish = () => {
      if (done) return;
      done = true;
      cloudEndWaiter = null;
      if (cloudPlayer === cur) cloudPlayer = null;
      try { sub?.remove?.(); } catch { /* 忽略 */ }
      resolve();
    };

    if (Platform.OS === 'web') {
      if (typeof window === 'undefined') { resolve(); return; }
      const blob = new Blob([audio.bytes as unknown as BlobPart], { type: audio.mime });
      webAudioUrl = URL.createObjectURL(blob);
      const el = new Audio(webAudioUrl);
      webAudio = el;
      el.onended = () => {
        if (webAudio === el) webAudio = null;
        if (webAudioUrl) { try { URL.revokeObjectURL(webAudioUrl); } catch { /* 忽略 */ } webAudioUrl = null; }
        finish();
      };
      cloudEndWaiter = finish;
      el.play().then(() => onPlayStart?.()).catch(() => undefined);
      setTimeout(finish, 60000);
      return;
    }

    const file = new File(Paths.cache, `luyao-tts-${seq}.${audio.ext}`);
    file.write(audio.bytes)
      .then(() => {
        if (seq !== speakSeq) { finish(); return; }
        return setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true });
      })
      .then(() => {
        if (seq !== speakSeq) { finish(); return; }
        const player = createAudioPlayer({ uri: file.uri });
        cur = player;
        cloudPlayer = player;
        cloudEndWaiter = finish;
        try {
          sub = player.addListener('playbackStatusUpdate', (status: { didJustFinish?: boolean }) => {
            if (status?.didJustFinish) finish();
          });
        } catch {
          // 监听不可用时仍靠下面的超时兜底
        }
        player.play();
        onPlayStart?.();
        // 兜底：按字节数粗略估时长 + 8 秒，避免个别 ROM 不回 didJustFinish 时卡住队列
        const maxMs = Math.max(4000, (audio.bytes.byteLength / 12000) * 1000 + 8000);
        setTimeout(finish, maxMs);
      })
      .catch(() => finish());
  });
}

export interface SpeakReplyOptions {
  enabled: boolean;
  voice: VoiceConfig;
  agent: AgentConfig;
  /** 云端合成失败时的提示（随后会自动退回系统语音） */
  onFallback?: (message: string) => void;
  onCloudStarted?: () => void;
  /** 真正开始出声时回调（用于测起播延迟） */
  onStart?: () => void;
}

/**
 * 朗读路遥的回复：配置了云端 TTS 时优先用云端音色，失败自动退回系统语音。
 * 返回预计朗读时长（毫秒），供状态灯计时使用。
 */
export async function speakReply(text: string, opts: SpeakReplyOptions): Promise<number> {
  const clean = text.trim();
  if (!opts.enabled || !clean) return 0;
  const estimate = estimateSpeechMs(clean);

  if (opts.voice.ttsProvider === 'system' || opts.voice.ttsProvider === 'local') {
    speak(clean, true, opts.onStart, opts.voice.ttsProvider);
    return estimate;
  }

  stopSpeaking();
  const seq = ++speakSeq;
  let started = false;
  try {
    // 不等整段回复合成完：按短句先合成第一句立刻开口，播的同时后台合成下一句
    const segments = splitForTts(clean);
    const list = segments.length ? segments : [clean];
    let prefetched: Promise<TtsAudio | null> | null = null;
    for (let i = 0; i < list.length; i += 1) {
      if (seq !== speakSeq) return estimate;
      const audio = i === 0
        ? await fetchTtsAudio(list[0], opts.voice, opts.agent)
        : await (prefetched ?? fetchTtsAudio(list[i], opts.voice, opts.agent));
      prefetched = null;
      if (seq !== speakSeq) return estimate;
      if (audio) {
        if (i + 1 < list.length) {
          prefetched = fetchTtsAudio(list[i + 1], opts.voice, opts.agent).catch(() => null);
        }
        const startCb = !started ? () => {
          started = true;
          cachedTtsEngine = '云端音色';
          opts.onCloudStarted?.();
          opts.onStart?.();
        } : undefined;
        await playSegmentToEnd(audio, seq, startCb);
      }
    }
    if (!started) {
      cachedTtsEngine = '云端音色';
      opts.onCloudStarted?.();
      opts.onStart?.();
    }
    return estimate;
  } catch (err) {
    if (seq !== speakSeq) return estimate;
    const message = err instanceof Error ? err.message : '语音合成失败';
    opts.onFallback?.(message);
    // 云端失败直接退回内置离线「小雅」，不再落到要联网超时的 Google TTS
    speak(clean, true, opts.onStart, 'local');
    return estimate;
  }
}

/* ------------------------------------------------------------------ */
/* 云端 ASR                                                           */
/* ------------------------------------------------------------------ */

export interface TranscribeParams {
  uri: string;
  fileName?: string;
  mimeType?: string;
  voice: VoiceConfig;
  agent: AgentConfig;
  timeoutMs?: number;
}

/** 把录音文件上传到 OpenAI 兼容的 /audio/transcriptions 接口，返回识别文字。 */
export async function transcribeAudio(params: TranscribeParams): Promise<string> {
  const { voice, agent } = params;
  if (voice.asrProvider === 'off' || voice.asrProvider === 'system') {
    throw voiceError('当前使用手机自带语音识别，不需要上传录音到云端 ASR。');
  }
  const base = resolveBase(voice.asrBaseUrl, agent.baseUrl);
  if (!base) throw voiceError('请先在「语音」里填写 ASR 的 Base URL。');
  if (!/^https?:\/\//i.test(base)) throw voiceError('ASR 的 Base URL 需要以 http:// 或 https:// 开头。');
  const isDeepSeekAsr = /api\.deepseek\.com/i.test(base) || /^deepseek(-asr)?$/i.test(voice.asrModel.trim());
  const url = isDeepSeekAsr
    ? (base.endsWith('/tools/asr') ? base : `${base.replace(/\/v1$/, '')}/v1/tools/asr`)
    : (base.endsWith('/audio/transcriptions') ? base : `${base}/audio/transcriptions`);
  const key = resolveKey(voice.asrApiKey, agent.apiKey);
  const headers: Record<string, string> = {};
  if (key) headers.Authorization = `Bearer ${key}`;

  const form = new FormData();
  // Expo 58 的全局 fetch 使用标准 FormData（只认 Blob 或带 bytes() 的 expo File），
  // 传 { uri, name, type } 对象会报 "Unsupported FormDataPart implementation"。
  let fileAdded = false;
  try {
    form.append('file', new File(params.uri) as unknown as Blob);
    fileAdded = true;
  } catch {
    fileAdded = false;
  }
  if (!fileAdded) {
    form.append('file', {
      uri: params.uri,
      name: params.fileName || 'luyao-voice.m4a',
      type: params.mimeType || 'audio/m4a',
    } as unknown as Blob);
  }
  if (!isDeepSeekAsr) {
    // DeepSeek /v1/tools/asr 只收 multipart 的 file（16 位 PCM WAV 或 Ogg Opus，≤120 秒 / 8MiB），不传 model/language
    form.append('model', voice.asrModel.trim() || 'whisper-1');
    form.append('language', 'zh');
    form.append('response_format', 'json');
  }

  const timeoutMs = params.timeoutMs ?? 60000;
  return withTimeout(async (signal) => {
    const res = await fetch(url, { method: 'POST', headers, body: form, signal });
    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      throw voiceError(describeHttpError(res.status, detail));
    }
    const raw = await res.text();
    let text = '';
    try {
      const parsed = JSON.parse(raw) as { text?: string; transcription?: string };
      text = parsed.text ?? parsed.transcription ?? '';
    } catch {
      text = raw;
    }
    return text.trim();
  }, timeoutMs, '语音识别');
}

/* ------------------------------------------------------------------ */
/* 浏览器端语音识别（Web 预览）                                          */
/* ------------------------------------------------------------------ */

export interface WebVoiceSession {
  stop: () => void;
}

/** 浏览器端语音识别：长按开始，松开结束并把最终转写交给回调 */
export function startWebVoiceInput(handlers: {
  onInterim: (text: string) => void;
  onFinal: (text: string) => void;
  onError: (message: string) => void;
  onEnd: () => void;
}): WebVoiceSession | null {
  const Ctor = getWebRecognitionCtor();
  if (!Ctor) {
    handlers.onError('当前浏览器不支持语音识别，可以直接用文字输入。');
    handlers.onEnd();
    return null;
  }
  let stopped = false;
  let latest = '';
  const rec = new Ctor();
  rec.lang = 'zh-CN';
  rec.continuous = true;
  rec.interimResults = true;
  rec.onresult = (event) => {
    let interim = '';
    for (let i = 0; i < event.results.length; i++) {
      const transcript = event.results[i][0]?.transcript ?? '';
      if (event.results[i].isFinal) latest += transcript;
      else interim += transcript;
    }
    handlers.onInterim((latest + interim).trim());
  };
  rec.onerror = (event) => {
    if (event.error === 'not-allowed') handlers.onError('需要允许麦克风权限才能长按倾诉。');
    else if (event.error !== 'no-speech' && event.error !== 'aborted') handlers.onError(`语音识别中断：${event.error}`);
  };
  rec.onend = () => {
    if (!stopped) handlers.onFinal(latest.trim());
    handlers.onEnd();
  };
  try {
    rec.start();
  } catch {
    handlers.onError('无法启动语音识别，请检查麦克风权限。');
    handlers.onEnd();
    return null;
  }
  return {
    stop: () => {
      if (stopped) return;
      stopped = true;
      try {
        rec.stop();
      } catch {
        // 已停止
      }
      handlers.onFinal(latest.trim());
    },
  };
}

/* ------------------------------------------------------------------ */
/* 内置离线语音识别（sherpa-onnx + Paraformer-zh-small，模型随 APK 打包）   */
/* ------------------------------------------------------------------ */

type LocalAsrNative = {
  prepare: () => Promise<boolean>;
  transcribe: (wavPath: string) => Promise<string>;
};

function localAsrModule(): LocalAsrNative | null {
  if (Platform.OS !== 'android') return null;
  const mod = (NativeModules as unknown as Record<string, unknown>).LuyaoOfflineAsr as LocalAsrNative | undefined;
  return mod ?? null;
}

export function isLocalAsrAvailable(): boolean {
  return localAsrModule() !== null;
}

function nativeRejection(err: unknown): { code: string; message: string } {
  const e = err as { code?: string; message?: string } | null;
  return {
    code: String(e?.code || ''),
    message: String(e?.message || '').replace(/^.*asr_(init_failed|failed)[^:]*:\s*/, '') || '未知错误',
  };
}

/** 预加载离线模型：首次会把 APK 里的模型解到应用目录（约 82MB），之后秒开 */
export async function prepareLocalAsr(): Promise<void> {
  const mod = localAsrModule();
  if (!mod) throw voiceError('这台设备不支持内置离线识别（仅 Android 安装版可用）。');
  try {
    await mod.prepare();
  } catch (err) {
    const { message } = nativeRejection(err);
    throw voiceError(`内置离线识别引擎加载失败：${message}`);
  }
}

/** 本地识别一个 16k WAV 录音文件：不联网、不要 Key，也绕开了系统识别服务的绑定限制 */
export async function transcribeLocal(wavUri: string): Promise<string> {
  const mod = localAsrModule();
  if (!mod) throw voiceError('这台设备不支持内置离线识别（仅 Android 安装版可用）。');
  try {
    const text = await mod.transcribe(wavUri);
    return String(text || '').trim();
  } catch (err) {
    const { code, message } = nativeRejection(err);
    if (code === 'asr_init_failed') throw voiceError(`内置离线识别引擎加载失败：${message}`);
    throw voiceError(`内置离线识别失败：${message}`);
  }
}

/* ------------------------------------------------------------------ */
/* Android 系统自带语音识别（免费、无需 API Key）                          */
/* ------------------------------------------------------------------ */

export interface SystemVoiceSession {
  stop: () => void;
  cancel: () => void;
}

export function isSystemSpeechAvailable(): boolean {
  return Platform.OS === 'android' && !!(NativeModules as unknown as Record<string, unknown>).LuyaoSpeech;
}

/** 检测这台手机是否真的装有可用的系统语音识别服务 */
export async function checkSystemSpeech(): Promise<'available' | 'unavailable' | 'unsupported'> {
  if (Platform.OS !== 'android') return 'unsupported';
  const mod = (NativeModules as unknown as Record<string, unknown>).LuyaoSpeech as any;
  if (!mod?.isAvailable) return 'unsupported';
  const ok = await mod.isAvailable();
  return ok ? 'available' : 'unavailable';
}

export function startSystemVoiceInput(handlers: {
  onInterim: (text: string) => void;
  onFinal: (text: string) => void;
  onError: (message: string) => void;
  onEnd?: () => void;
  onRetry?: () => void;
}): SystemVoiceSession | null {
  const mod = (NativeModules as unknown as Record<string, unknown>).LuyaoSpeech as any;
  if (Platform.OS !== 'android' || !mod) {
    handlers.onError('这台设备没有手机自带语音识别，请到配置里改用「云端接口」或直接打字。');
    handlers.onEnd?.();
    return null;
  }
  let done = false;
  const emitter = new NativeEventEmitter(mod);
  const subs = [
    emitter.addListener('onSpeechRetry', () => {
      if (!done) handlers.onRetry?.();
    }),
    emitter.addListener('onSpeechPartial', (e: { text?: string }) => {
      if (!done) handlers.onInterim(e?.text || '');
    }),
    emitter.addListener('onSpeechFinal', (e: { text?: string }) => {
      if (done) return;
      done = true;
      subs.forEach((s) => s.remove());
      handlers.onFinal((e?.text || '').trim());
      handlers.onEnd?.();
    }),
    emitter.addListener('onSpeechError', (e: { error?: string }) => {
      if (done) return;
      done = true;
      subs.forEach((s) => s.remove());
      const rawCode = e?.error || '';
      const code = /not allowed to bind/i.test(rawCode) ? 'bind_denied' : rawCode;
      const hint: Record<string, string> = {
        bind_denied: '这台手机限制了第三方 App 使用系统语音识别（部分国产 ROM 在 Android 11+ 会拒绝绑定识别服务）。请到配置里把语音识别改成「云端接口」（硅基 SenseVoice 免费 / DeepSeek ASR），或者直接打字。',
        no_match: '没听清这句话，请靠近麦克风、放慢语速再说一次。',
        timeout: '没听到声音，请按住语音键后立刻开口。',
        permission: '需要麦克风权限才能用手机自带语音识别。',
        client: '手机系统语音服务未就绪，请到配置里改用「云端接口」或直接打字。',
        network: '手机自带语音识别连不上网络，可稍后重试或改用云端 ASR。',
        network_timeout: '手机自带语音识别网络超时，可稍后重试或改用云端 ASR。',
        server: '手机系统语音服务暂时不可用，请改用云端接口或直接打字。',
        busy: '语音服务正忙，请稍后再按一次。',
        audio: '没拿到麦克风音频，请检查麦克风权限后重试。',
      };
      handlers.onError(hint[code] || `手机自带语音识别中断（${code}），请再试一次。`);
      handlers.onEnd?.();
    }),
  ];
  mod.start();
  return {
    stop: () => {
      if (!done) mod.stop();
    },
    cancel: () => {
      done = true;
      subs.forEach((s) => s.remove());
      mod.cancel();
      handlers.onEnd?.();
    },
  };
}
