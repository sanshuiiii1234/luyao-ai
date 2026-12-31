import AsyncStorage from '@react-native-async-storage/async-storage';
import type { AgentConfig, AppOptions, MemoryItem, Message, VoiceConfig } from '../types';
import {
  buildSystemPrompt, DEFAULT_AGENT_CONFIG, DEFAULT_OPTIONS, DEFAULT_SYSTEM_PROMPT, DEFAULT_VOICE_CONFIG,
  LEGACY_SYSTEM_PROMPT, normalizePersona, upgradeLegacyPersona,
} from '../constants/persona';
import type { PersonaFields } from '../types';

const KEYS = {
  agent: 'luyao.agent.v1',
  voice: 'luyao.voice.v1',
  options: 'luyao.options.v1',
  memories: 'luyao.memories.v1',
  messages: 'luyao.messages.v1',
  demoMemoryOn: 'luyao.demoMemoryOn.v1',
  asrMigrated: 'luyao.asrSystemMigrated.v1',
  asrLocalMigrated: 'luyao.asrLocalMigrated.v1',
  ttsLocalMigrated: 'luyao.ttsLocalMigrated.v1',
  apiKeys: 'luyao.apiKeys.v1',
};

/** 按服务地址（Base URL）分别记住每个平台的 Key，切换模型预设时自动带出对应 Key */
export interface ApiKeyStore {
  llm: Record<string, string>;
  asr: Record<string, string>;
}

export const EMPTY_API_KEY_STORE: ApiKeyStore = { llm: {}, asr: {} };

export function slotOf(baseUrl: string): string {
  return baseUrl.trim().replace(/\/+$/, '');
}

async function readJson<T>(key: string, fallback: T): Promise<T> {
  try {
    const raw = await AsyncStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

async function writeJson(key: string, value: unknown): Promise<void> {
  try {
    await AsyncStorage.setItem(key, JSON.stringify(value));
  } catch {
    // 存储失败时不影响当次会话
  }
}

export const storage = {
  loadAgent: async (): Promise<AgentConfig> => {
    const saved = await readJson<Partial<AgentConfig> | null>(KEYS.agent, null);
    if (!saved) return DEFAULT_AGENT_CONFIG;
    const rawPersona = (saved as { persona?: Partial<PersonaFields> }).persona;
    const normalized = normalizePersona(rawPersona);
    // 老版本人设没被改过时，自动升级为新版更有活人感的默认人设
    const persona = upgradeLegacyPersona(normalized);
    // 老版本只有一整段 systemPrompt：若用户当时改过，就把那段文字收进「AI 性格/身份」里，避免丢失
    if (
      !rawPersona && saved.systemPrompt && saved.systemPrompt.trim()
      && saved.systemPrompt !== DEFAULT_SYSTEM_PROMPT && saved.systemPrompt !== LEGACY_SYSTEM_PROMPT
    ) {
      persona.aiPersona = saved.systemPrompt.trim();
    }
    return {
      ...DEFAULT_AGENT_CONFIG,
      ...saved,
      persona,
      systemPrompt: buildSystemPrompt(persona),
    };
  },
  saveAgent: (v: AgentConfig) => writeJson(KEYS.agent, v),
  loadApiKeys: async (): Promise<ApiKeyStore> => {
    const saved = await readJson<Partial<ApiKeyStore> | null>(KEYS.apiKeys, null);
    return {
      llm: saved?.llm && typeof saved.llm === 'object' ? saved.llm : {},
      asr: saved?.asr && typeof saved.asr === 'object' ? saved.asr : {},
    };
  },
  saveApiKeys: (v: ApiKeyStore) => writeJson(KEYS.apiKeys, v),
  loadVoice: async (): Promise<VoiceConfig> => {
    const saved = await readJson<Partial<VoiceConfig> | null>(KEYS.voice, null);
    const voice = { ...DEFAULT_VOICE_CONFIG, ...(saved ?? {}) };
    // 旧版默认把 ASR 关掉，升级一次自动切到「手机自带」，之后尊重用户自己的选择
    try {
      if (!(await AsyncStorage.getItem(KEYS.asrMigrated))) {
        if (voice.asrProvider === 'off' && !voice.asrBaseUrl && !voice.asrApiKey) {
          voice.asrProvider = 'system';
          await writeJson(KEYS.voice, voice);
        }
        await AsyncStorage.setItem(KEYS.asrMigrated, '1');
      }
      // 0.26.0：内置离线识别上线，旧默认的「手机自带」在国产 ROM 上普遍被拒绝绑定，统一迁到离线
      if (!(await AsyncStorage.getItem(KEYS.asrLocalMigrated))) {
        if (voice.asrProvider === 'system') {
          voice.asrProvider = 'local';
          await writeJson(KEYS.voice, voice);
        }
        await AsyncStorage.setItem(KEYS.asrLocalMigrated, '1');
      }
      // 0.33.0：内置离线语音上线，旧默认的「手机自带」在部分机器上要连 Google 服务器（国内超时 3~4 秒），统一迁到离线
      if (!(await AsyncStorage.getItem(KEYS.ttsLocalMigrated))) {
        if (voice.ttsProvider === 'system') {
          voice.ttsProvider = 'local';
          await writeJson(KEYS.voice, voice);
        }
        await AsyncStorage.setItem(KEYS.ttsLocalMigrated, '1');
      }
    } catch {
      // 忽略迁移失败
    }
    return voice;
  },
  saveVoice: (v: VoiceConfig) => writeJson(KEYS.voice, v),
  loadOptions: async (): Promise<AppOptions> => {
    const saved = await readJson<Partial<AppOptions> | null>(KEYS.options, null);
    const merged: AppOptions = { ...DEFAULT_OPTIONS, ...(saved ?? {}) };
    // 记忆上限由用户决定：0 表示不限，其余限制在 1 ~ 20000 条；旧数据缺省时用默认值
    const raw = Number(merged.memoryLimit);
    merged.memoryLimit = Number.isFinite(raw) && raw >= 0
      ? Math.min(20000, Math.floor(raw))
      : DEFAULT_OPTIONS.memoryLimit;
    return merged;
  },
  saveOptions: (v: AppOptions) => writeJson(KEYS.options, v),
  loadMemories: () => readJson<MemoryItem[]>(KEYS.memories, []),
  saveMemories: (v: MemoryItem[]) => writeJson(KEYS.memories, v),
  loadMessages: () => readJson<Message[]>(KEYS.messages, []),
  saveMessages: (v: Message[]) => writeJson(KEYS.messages, v.slice(-120)),
  loadDemoMemoryOn: () => readJson<boolean>(KEYS.demoMemoryOn, true),
  saveDemoMemoryOn: (v: boolean) => writeJson(KEYS.demoMemoryOn, v),
  async clearAll(): Promise<void> {
    await Promise.all(Object.values(KEYS).map((k) => AsyncStorage.removeItem(k)));
  },
};
