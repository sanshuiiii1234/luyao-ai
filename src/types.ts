export type DeviceState = 'idle' | 'recording' | 'thinking' | 'speaking' | 'resonance';

export type AppMode = 'demo' | 'agent';

export type AgentProtocol = 'openai' | 'webhook';

export interface Message {
  id: string;
  role: 'user' | 'luyao';
  text: string;
  at: number;
  resonance?: boolean;
  source?: 'demo' | 'agent' | 'local';
  imageUri?: string;
}

export interface VisionInput {
  base64: string;
  mimeType: string;
  uri?: string;
}

export interface MemoryItem {
  id: string;
  text: string;
  kind: 'entity' | 'emotion';
  weight: number;
  createdAt: number;
  source: 'manual' | 'auto' | 'demo';
}

/** 结构化人设：设置页按栏展示，再拼成 system prompt 发给模型 */
export interface PersonaFields {
  /** AI 的名字 */
  aiName: string;
  /** 用户的名字 */
  userName: string;
  /** AI 的性格 / 身份 */
  aiPersona: string;
  /** 用户的性格 / 身份 */
  userPersona: string;
  /** AI 的语言习惯 */
  aiStyle: string;
}

export interface AgentConfig {
  protocol: AgentProtocol;
  baseUrl: string;
  apiKey: string;
  model: string;
  webhookUrl: string;
  systemPrompt: string;
  /** 人设分栏；systemPrompt 由它拼出来 */
  persona: PersonaFields;
  timeoutMs: number;
  /** 模型是否支持视觉（「看看」拍照提问）；不填则按模型名自动判断 */
  vision?: boolean;
  /** 思考强度：off 关闭（默认），其余会向支持的模型请求更深思考 */
  thinking?: 'off' | 'low' | 'medium' | 'high';
}

export type AsrProvider = 'off' | 'system' | 'local' | 'openai';

export type TtsProvider = 'local' | 'system' | 'openai' | 'minimax' | 'breeze';

export interface VoiceConfig {
  asrProvider: AsrProvider;
  asrBaseUrl: string;
  asrApiKey: string;
  asrModel: string;
  ttsProvider: TtsProvider;
  ttsBaseUrl: string;
  ttsApiKey: string;
  ttsModel: string;
  ttsVoice: string;
  ttsGroupId: string;
  ttsSpeed: number;
}

export interface AppOptions {
  memoryInject: boolean;
  autoExtract: boolean;
  voiceInput: boolean;
  voiceOutput: boolean;
  /** 免按键连续对话：持续拾音、自动断句（仅 App 端） */
  handsFree: boolean;
  /** 长期记忆最多保存条数；0 表示不限（由用户自己决定） */
  memoryLimit: number;
}

export interface DemoScenario {
  id: string;
  title: string;
  subtitle: string;
  memory: string;
  history: Array<{ role: 'user' | 'luyao'; text: string }>;
  followUp: string;
  withoutMemory: string;
  withMemory: string;
}
