import { useCallback, useEffect, useRef, useState } from 'react';
import { Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { requestRecordingPermissionsAsync, setAudioModeAsync, useAudioStream } from 'expo-audio';
import type { AudioStreamBuffer } from 'expo-audio';
import { File, Paths } from 'expo-file-system';
import type { AgentConfig, AppOptions, MemoryItem, Message, PersonaFields, VisionInput, VoiceConfig } from '../types';
import {
  buildSystemPrompt, DEFAULT_AGENT_CONFIG, DEFAULT_OPTIONS, DEFAULT_PERSONA, DEFAULT_SYSTEM_PROMPT,
  DEFAULT_VOICE_CONFIG, RESONANCE_KEYWORDS,
} from '../constants/persona';
import { EMPTY_API_KEY_STORE, slotOf, storage, type ApiKeyStore } from '../services/storage';
import { createMemory, extractFromUser, makeId, parseMemoryTags } from '../services/memory';
import { callAgent, isVisionModel, refinePersona, testAgent } from '../services/agent';
import {
  checkSystemSpeech, describeLocalTts, describeSystemTts, isLocalAsrAvailable, isSystemSpeechAvailable, prepareLocalAsr, prepareLocalTts, speakReply,
  startSystemVoiceInput, stopSpeaking, systemTtsTag, transcribeAudio, transcribeLocal, warmUpSpeech, type SystemVoiceSession,
} from '../services/voice';

export type RelayPhase = 'idle' | 'listening' | 'thinking' | 'speaking';

const DIAG_KEY = 'luyao.relay.diag.v1';
const PRESENCE_KEY = 'luyao.presence.v1';
const MAX_DIAG = 80;
const TARGET_RATE = 16000;

export interface LlmPreset {
  id: string;
  name: string;
  baseUrl: string;
  model: string;
  /** 该平台申请 / 管理 API Key 的页面 */
  keyUrl?: string;
  /** 申请页按钮文案 */
  keyLabel?: string;
}

/** 免费 / 低价且国内可直连的 OpenAI 兼容预设；Key 由用户自己去对应平台免费申请 */
export const LLM_PRESETS: LlmPreset[] = [
  {
    id: 'agnes', name: 'Agnes AI（免费）',
    baseUrl: 'https://apihub.agnes-ai.com/v1', model: 'agnes-3.0-flash',
    keyUrl: 'https://platform.agnes-ai.com/', keyLabel: 'Agnes 控制台',
  },
  {
    id: 'zhipu', name: '智谱 GLM-4-Flash（免费）',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4', model: 'glm-4-flash',
    keyUrl: 'https://bigmodel.cn/usercenter/proj-mgmt/apikeys', keyLabel: '智谱开放平台',
  },
  {
    id: 'zhipu-vision', name: '智谱 GLM-4V-Flash（免费·视觉）',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4', model: 'glm-4v-flash',
    keyUrl: 'https://bigmodel.cn/usercenter/proj-mgmt/apikeys', keyLabel: '智谱开放平台',
  },
  {
    id: 'silicon', name: '硅基流动（免费模型）',
    baseUrl: 'https://api.siliconflow.cn/v1', model: 'Qwen/Qwen2.5-7B-Instruct',
    keyUrl: 'https://cloud.siliconflow.cn/account/ak', keyLabel: '硅基流动控制台',
  },
  {
    id: 'silicon-vision', name: '硅基 Qwen2.5-VL（视觉）',
    baseUrl: 'https://api.siliconflow.cn/v1', model: 'Qwen/Qwen2.5-VL-7B-Instruct',
    keyUrl: 'https://cloud.siliconflow.cn/account/ak', keyLabel: '硅基流动控制台',
  },
  {
    id: 'openrouter', name: 'OpenRouter（:free 模型）',
    baseUrl: 'https://openrouter.ai/api/v1', model: 'deepseek/deepseek-chat-v3-0324:free',
    keyUrl: 'https://openrouter.ai/keys', keyLabel: 'OpenRouter Keys',
  },
  {
    id: 'deepseek', name: 'DeepSeek（便宜，非免费）',
    baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-flash',
    keyUrl: 'https://platform.deepseek.com/api_keys', keyLabel: 'DeepSeek 控制台',
  },
  { id: 'custom', name: '自定义 OpenAI 兼容', baseUrl: '', model: '' },
];

export interface AsrPreset {
  id: string;
  name: string;
  baseUrl: string;
  model: string;
  keyUrl?: string;
  keyLabel?: string;
}

/** 云端语音识别预设：都走 OpenAI 兼容 /audio/transcriptions，DeepSeek 走它自己的 /tools/asr（App 内已适配） */
export const ASR_PRESETS: AsrPreset[] = [
  {
    id: 'sensevoice', name: '硅基 SenseVoice（免费）',
    baseUrl: 'https://api.siliconflow.cn/v1', model: 'FunAudioLLM/SenseVoiceSmall',
    keyUrl: 'https://cloud.siliconflow.cn/account/ak', keyLabel: '硅基流动',
  },
  {
    id: 'deepseek', name: 'DeepSeek ASR（约¥0.39/时）',
    baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-asr',
    keyUrl: 'https://platform.deepseek.com/api_keys', keyLabel: 'DeepSeek 控制台',
  },
];

function buildWav(chunks: Int16Array[], sampleRate: number): Uint8Array {
  const totalSamples = chunks.reduce((sum, c) => sum + c.length, 0);
  const buffer = new ArrayBuffer(44 + totalSamples * 2);
  const view = new DataView(buffer);
  const writeStr = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i += 1) view.setUint8(offset + i, text.charCodeAt(i));
  };
  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + totalSamples * 2, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, totalSamples * 2, true);
  let offset = 44;
  for (const chunk of chunks) {
    new Int16Array(buffer, offset, chunk.length).set(chunk);
    offset += chunk.length * 2;
  }
  return new Uint8Array(buffer);
}

export const PERSONA_LABELS: Record<keyof PersonaFields, string> = {
  aiName: 'AI 名字',
  userName: '用户名字',
  aiPersona: 'AI 性格/身份',
  userPersona: '用户性格/身份',
  aiStyle: 'AI 语言习惯',
};

function asrLabel(provider: string): string {
  if (provider === 'system') return '系统识别';
  if (provider === 'local') return '内置离线';
  if (provider === 'openai') return '云端接口';
  return '已关闭';
}

function isResonant(text: string): boolean {
  return RESONANCE_KEYWORDS.some((kw) => text.includes(kw));
}

export function useRelay() {
  const [hydrated, setHydrated] = useState(false);
  const [agentCfg, setAgentCfg] = useState<AgentConfig>(DEFAULT_AGENT_CONFIG);
  const [voiceCfg, setVoiceCfg] = useState<VoiceConfig>(DEFAULT_VOICE_CONFIG);
  const [apiKeys, setApiKeys] = useState<ApiKeyStore>(EMPTY_API_KEY_STORE);
  const [options, setOptions] = useState<AppOptions>(DEFAULT_OPTIONS);
  const [memories, setMemories] = useState<MemoryItem[]>([]);
  const [messages, setMessages] = useState<Message[]>([]);
  const [phase, setPhase] = useState<RelayPhase>('idle');
  const [interim, setInterim] = useState('');
  const [notice, setNotice] = useState<string | null>(null);
  const [diag, setDiag] = useState<string[]>([]);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; message: string } | null>(null);
  const [voiceTesting, setVoiceTesting] = useState(false);
  const [voiceTestResult, setVoiceTestResult] = useState<{ ok: boolean; message: string } | null>(null);
  const [asrCheckResult, setAsrCheckResult] = useState<string | null>(null);
  const [personaBusy, setPersonaBusy] = useState(false);
  const [personaMsg, setPersonaMsg] = useState<{ ok: boolean; message: string } | null>(null);

  const agentRef = useRef(agentCfg);
  const voiceRef = useRef(voiceCfg);
  const apiKeysRef = useRef(apiKeys);
  const optionsRef = useRef(options);
  const memoriesRef = useRef(memories);
  const messagesRef = useRef(messages);
  /** 上一次用户和路遥说话的时间，用于让她感知过了多久 */
  const lastSeenRef = useRef<number | null>(null);
  const diagRef = useRef<string[]>([]);
  const noticeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const releaseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const speakTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const voiceTestTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const sysSessionRef = useRef<SystemVoiceSession | null>(null);
  const busyRef = useRef(false);
  const recordingRef = useRef(false);
  const chunksRef = useRef<Int16Array[]>([]);
  const rateRef = useRef(TARGET_RATE);

  agentRef.current = agentCfg;
  voiceRef.current = voiceCfg;
  apiKeysRef.current = apiKeys;
  optionsRef.current = options;
  memoriesRef.current = memories;
  messagesRef.current = messages;

  const logDiag = useCallback((line: string) => {
    const stamp = new Date().toTimeString().slice(0, 8);
    const next = [...diagRef.current, `${stamp} ${line}`].slice(-MAX_DIAG);
    diagRef.current = next;
    setDiag(next);
    AsyncStorage.setItem(DIAG_KEY, JSON.stringify(next)).catch(() => {});
  }, []);

  const flashNotice = useCallback((text: string) => {
    setNotice(text);
    if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
    noticeTimerRef.current = setTimeout(() => setNotice((cur) => (cur === text ? null : cur)), 7000);
  }, []);

  /** 从本机存储重新载入全部数据（首次启动与导入备份后都会用到） */
  const loadFromStorage = useCallback(async () => {
    const [a, v, o, m, msg, keys, presenceRaw] = await Promise.all([
      storage.loadAgent(),
      storage.loadVoice(),
      storage.loadOptions(),
      storage.loadMemories(),
      storage.loadMessages(),
      storage.loadApiKeys(),
      AsyncStorage.getItem(PRESENCE_KEY).catch(() => null),
    ]);
    try {
      const parsed = presenceRaw ? JSON.parse(presenceRaw) : null;
      const seen = Number(parsed?.lastSeenAt);
      lastSeenRef.current = Number.isFinite(seen) && seen > 0 ? seen : null;
    } catch {
      lastSeenRef.current = null;
    }
    // 兼容旧版：只有一个全局 apiKey，把它归到当前服务地址对应的槽位
    const llmSlot = slotOf(a.baseUrl);
    if (llmSlot && a.apiKey.trim() && !keys.llm[llmSlot]) keys.llm[llmSlot] = a.apiKey;
    const asrSlot = slotOf(v.asrBaseUrl);
    if (asrSlot && v.asrApiKey.trim() && !keys.asr[asrSlot]) keys.asr[asrSlot] = v.asrApiKey;
    apiKeysRef.current = keys;
    agentRef.current = a;
    voiceRef.current = v;
    optionsRef.current = o;
    memoriesRef.current = m;
    messagesRef.current = msg;
    setApiKeys(keys);
    setAgentCfg(a);
    setVoiceCfg(v);
    setOptions(o);
    setMemories(m);
    setMessages(msg);
  }, []);

  // 载入本机数据
  useEffect(() => {
    let alive = true;
    (async () => {
      const rawDiag = await AsyncStorage.getItem(DIAG_KEY).catch(() => null);
      await loadFromStorage();
      if (!alive) return;
      if (rawDiag) {
        try {
          const parsed = JSON.parse(rawDiag) as string[];
          if (Array.isArray(parsed)) {
            diagRef.current = parsed.slice(-MAX_DIAG);
            setDiag(diagRef.current);
          }
        } catch {
          // 忽略损坏日志
        }
      }
      setHydrated(true);
    })();
    return () => { alive = false; };
  }, [loadFromStorage]);

  useEffect(() => { if (hydrated) storage.saveAgent(agentCfg).catch(() => {}); }, [agentCfg, hydrated]);
  useEffect(() => { if (hydrated) storage.saveApiKeys(apiKeys).catch(() => {}); }, [apiKeys, hydrated]);
  useEffect(() => { if (hydrated) storage.saveVoice(voiceCfg).catch(() => {}); }, [voiceCfg, hydrated]);
  useEffect(() => { if (hydrated) storage.saveOptions(options).catch(() => {}); }, [options, hydrated]);
  useEffect(() => { if (hydrated) storage.saveMemories(memories).catch(() => {}); }, [memories, hydrated]);
  useEffect(() => { if (hydrated) storage.saveMessages(messages).catch(() => {}); }, [messages, hydrated]);

  // 内置离线识别：启动后把模型从 APK 解出来并建好识别器，首次按住说话就不用等
  useEffect(() => {
    if (!hydrated || voiceCfg.asrProvider !== 'local' || !isLocalAsrAvailable()) return;
    let alive = true;
    prepareLocalAsr()
      .then(() => { if (alive) logDiag('内置离线识别引擎已就绪'); })
      .catch((err) => { if (alive) logDiag(`内置离线识别预加载失败：${err instanceof Error ? err.message : String(err)}`); });
    return () => { alive = false; };
  }, [hydrated, voiceCfg.asrProvider, logDiag]);

  // 启动后热一下系统 TTS 引擎，避免回复时出声慢半拍
  const warmedRef = useRef(false);
  useEffect(() => {
    if (!hydrated || warmedRef.current || !options.voiceOutput) return;
    warmedRef.current = true;
    const t = setTimeout(() => warmUpSpeech(), 700);
    const t2 = setTimeout(() => {
      prepareLocalTts()
        .then((ok) => logDiag(ok ? '内置离线语音已就绪（小雅）' : `内置离线语音不可用：${describeLocalTts() || '未知原因'}`))
        .catch(() => {});
    }, 1800);
    const t3 = setTimeout(() => {
      describeSystemTts()
        .then((info) => logDiag(`系统语音：${info}`))
        .catch(() => {});
    }, 2600);
    return () => { clearTimeout(t); clearTimeout(t2); clearTimeout(t3); };
  }, [hydrated, options.voiceOutput, logDiag]);

  useEffect(() => () => {
    stopSpeaking();
    if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current);
    if (releaseTimerRef.current) clearTimeout(releaseTimerRef.current);
    if (speakTimerRef.current) clearTimeout(speakTimerRef.current);
    sysSessionRef.current?.cancel();
  }, []);

  const appendMessage = useCallback((msg: Message) => {
    const next = [...messagesRef.current, msg];
    messagesRef.current = next;
    setMessages(next);
  }, []);

  const addMemories = useCallback((texts: string[], source: MemoryItem['source']) => {
    if (texts.length === 0) return;
    setMemories((prev) => {
      const next = [...prev];
      for (const t of texts) {
        const clean = t.trim();
        if (!clean) continue;
        if (next.some((m) => m.text === clean)) continue;
        next.push(createMemory(clean, source));
      }
      const limit = optionsRef.current.memoryLimit;
      return limit > 0 ? next.slice(-limit) : next;
    });
  }, []);

  const finishReply = useCallback((text: string) => {
    const clean = text.trim();
    if (!clean) {
      setPhase('idle');
      return;
    }
    appendMessage({
      id: makeId(), role: 'luyao', text: clean, at: Date.now(),
      resonance: isResonant(clean), source: 'agent',
    });
    setPhase('speaking');
    if (speakTimerRef.current) clearTimeout(speakTimerRef.current);
    const replyAt = Date.now();
    void speakReply(clean, {
      enabled: optionsRef.current.voiceOutput,
      voice: voiceRef.current,
      agent: agentRef.current,
      onStart: () => {
        const tag = systemTtsTag();
        logDiag(`语音起播：文字出现后 ${Date.now() - replyAt}ms${tag ? `（引擎 ${tag}）` : ''}`);
      },
      onFallback: (m) => flashNotice(`云端语音不可用，已改用内置离线音色：${m}`),
    }).then((ms) => {
      if (speakTimerRef.current) clearTimeout(speakTimerRef.current);
      speakTimerRef.current = setTimeout(() => {
        setPhase((p) => (p === 'speaking' ? 'idle' : p));
      }, Math.max(ms, 500));
    }).catch(() => {
      setPhase('idle');
    });
  }, [appendMessage, flashNotice, logDiag]);

  const handleRecognized = useCallback(async (raw: string) => {
    const text = raw.trim();
    if (!text || busyRef.current) return;
    busyRef.current = true;
    setInterim('');
    if (speakTimerRef.current) clearTimeout(speakTimerRef.current);
    stopSpeaking();
    logDiag(`识别：${text}`);

    const history = messagesRef.current;
    const presence = { now: Date.now(), lastSeenAt: lastSeenRef.current };
    lastSeenRef.current = presence.now;
    appendMessage({ id: makeId(), role: 'user', text, at: presence.now });
    AsyncStorage.setItem(PRESENCE_KEY, JSON.stringify({ lastSeenAt: presence.now })).catch(() => {});

    const autoExtract = optionsRef.current.autoExtract;
    if (autoExtract) {
      const fact = extractFromUser(text);
      if (fact) addMemories([fact], 'auto');
    }

    setPhase('thinking');
    try {
      const result = await callAgent({
        userText: text,
        history,
        memories: memoriesRef.current,
        config: agentRef.current,
        options: optionsRef.current,
        presence,
      });
      if (result.warning) flashNotice(result.warning);
      const { cleanText, extracted } = parseMemoryTags(result.text);
      if (extracted.length > 0) addMemories(extracted, 'auto');
      // 标签后的内容绝不能进聊天界面；整条回复只有记忆标签时，用一句自然的话兜底
      const reply = cleanText || '嗯，我在。';
      if (!cleanText) logDiag('回复里只有记忆标记，已用兜底短句');
      logDiag(`回复（${reply.length}字，上下文 ${Math.min(history.length, 40)} 条）`);
      finishReply(reply);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '对话失败，请检查配置。';
      logDiag(`失败：${msg}`);
      flashNotice(msg);
      setPhase('idle');
    } finally {
      busyRef.current = false;
    }
  }, [addMemories, appendMessage, finishReply, flashNotice, logDiag]);

  /* ---------------- 录音（云端 ASR 模式） ---------------- */
  const onBuffer = useCallback((buffer: AudioStreamBuffer) => {
    if (!recordingRef.current) return;
    if (!buffer?.data || buffer.data.byteLength < 2) return;
    chunksRef.current.push(new Int16Array(buffer.data));
    if (buffer.sampleRate) rateRef.current = buffer.sampleRate;
  }, []);

  const { stream } = useAudioStream({ sampleRate: TARGET_RATE, channels: 1, encoding: 'int16', onBuffer });

  const clearReleaseTimer = () => {
    if (releaseTimerRef.current) {
      clearTimeout(releaseTimerRef.current);
      releaseTimerRef.current = null;
    }
  };

  const startRecording = useCallback(async (): Promise<boolean> => {
    if (busyRef.current) {
      flashNotice('路遥还在回复，稍等一下。');
      return false;
    }
    const voice = voiceRef.current;
    if (voice.asrProvider === 'off') {
      flashNotice('语音识别已关闭，请在「配置」里打开，或直接用输入框打字。');
      return false;
    }
    stopSpeaking();
    if (speakTimerRef.current) clearTimeout(speakTimerRef.current);
    clearReleaseTimer();
    setInterim('');
    setPhase('listening');
    logDiag(`按住说话（ASR=${asrLabel(voice.asrProvider)}）`);

    if (voice.asrProvider === 'system') {
      const state = await checkSystemSpeech();
      if (state !== 'available') {
        setPhase('idle');
        flashNotice(state === 'unsupported'
          ? '这台设备没有系统语音识别，请在「配置」里改用云端 ASR，或直接打字。'
          : '手机没有可用的系统语音服务，请在「配置」里改用云端 ASR。');
        return false;
      }
      sysSessionRef.current = startSystemVoiceInput({
        onInterim: (t) => setInterim(t),
        onFinal: (t) => {
          sysSessionRef.current = null;
          clearReleaseTimer();
          if (t.trim()) {
            void handleRecognized(t);
          } else {
            setPhase('idle');
            flashNotice('没听清，请再按一次说话。');
          }
        },
        onError: (msg) => {
          sysSessionRef.current = null;
          clearReleaseTimer();
          logDiag(`系统识别错误：${msg}`);
          setPhase((p) => (p === 'listening' ? 'idle' : p));
          flashNotice(msg);
        },
      });
      return true;
    }

    if (voice.asrProvider === 'local' && !isLocalAsrAvailable()) {
      setPhase('idle');
      flashNotice('这台设备不支持内置离线识别，请改用云端接口或直接打字。');
      return false;
    }

    // 云端 / 离线：边按边采集 16k PCM，松手后拼成 wav
    try {
      const perm = await requestRecordingPermissionsAsync();
      if (!perm.granted) {
        setPhase('idle');
        flashNotice('需要麦克风权限才能录音。');
        return false;
      }
      await setAudioModeAsync({
        allowsRecording: true,
        playsInSilentMode: true,
        shouldRouteThroughEarpiece: false,
        interruptionMode: 'doNotMix',
      });
      if (Platform.OS === 'web' || !stream) {
        setPhase('idle');
        flashNotice(voice.asrProvider === 'local' ? '内置离线识别只支持安装版。' : '云端 ASR 目前只支持安装版。');
        return false;
      }
      chunksRef.current = [];
      rateRef.current = TARGET_RATE;
      recordingRef.current = true;
      await stream.start();
      return true;
    } catch (err) {
      recordingRef.current = false;
      setPhase('idle');
      const msg = err instanceof Error ? err.message : '无法开始录音';
      logDiag(`录音失败：${msg}`);
      flashNotice(`无法开始录音：${msg}`);
      return false;
    }
  }, [flashNotice, handleRecognized, logDiag, stream]);

  const finishRecording = useCallback((cancel: boolean) => {
    if (cancel) {
      logDiag('上滑取消');
      const s = sysSessionRef.current;
      sysSessionRef.current = null;
      clearReleaseTimer();
      if (s) s.cancel();
      if (recordingRef.current) {
        recordingRef.current = false;
        try { stream?.stop(); } catch { /* 已停止 */ }
      }
      setInterim('');
      setPhase((p) => (p === 'listening' ? 'idle' : p));
      return;
    }

    if (!sysSessionRef.current && !recordingRef.current) {
      // 系统识别已自动给出结果，这里无需再处理
      return;
    }

    if (sysSessionRef.current) {
      sysSessionRef.current.stop();
      clearReleaseTimer();
      releaseTimerRef.current = setTimeout(() => {
        if (sysSessionRef.current) {
          const s = sysSessionRef.current;
          sysSessionRef.current = null;
          try { s.cancel(); } catch { /* 忽略 */ }
          setPhase((p) => (p === 'listening' ? 'idle' : p));
          flashNotice('没听清，请再按一次说话。');
        }
      }, 4000);
      return;
    }

    // 云端 ASR：结束采集 → 上传转写
    recordingRef.current = false;
    try { stream?.stop(); } catch { /* 已停止 */ }
    const chunks = chunksRef.current;
    chunksRef.current = [];
    const sampleRate = rateRef.current;
    const total = chunks.reduce((sum, c) => sum + c.length, 0);
    if (total < (sampleRate * 0.25)) {
      setPhase('idle');
      flashNotice('说得太短了，按住多说一点再松手。');
      return;
    }
    setPhase('thinking');
    void (async () => {
      try {
        const wav = buildWav(chunks, sampleRate);
        const file = new File(Paths.cache, 'luyao-relay.wav');
        if (file.exists) file.delete();
        file.create();
        // expo-file-system 58 的 write 是异步的，必须 await，否则后面的识别会读到 0 字节空文件
        await file.write(wav);
        if (file.size < 44) throw new Error('录音写入失败：生成的音频文件为空');
        logDiag(`录音 ${(total / sampleRate).toFixed(1)}s / ${(file.size / 1024).toFixed(0)}KB`);
        const local = voiceRef.current.asrProvider === 'local';
        const text = local
          ? await transcribeLocal(file.uri)
          : await transcribeAudio({
            uri: file.uri,
            fileName: 'luyao-relay.wav',
            mimeType: 'audio/wav',
            voice: voiceRef.current,
            agent: agentRef.current,
          });
        if (!text.trim()) {
          setPhase('idle');
          flashNotice('没听清，请再按一次说话。');
          return;
        }
        await handleRecognized(text);
      } catch (err) {
        const local = voiceRef.current.asrProvider === 'local';
        const msg = err instanceof Error ? err.message : '语音识别失败';
        logDiag(`${local ? '离线识别' : '云端识别'}失败：${msg}`);
        flashNotice(msg);
        setPhase('idle');
      }
    })();
  }, [flashNotice, handleRecognized, logDiag, stream]);

  const sendText = useCallback((raw: string) => {
    void handleRecognized(raw);
  }, [handleRecognized]);

  const clearChat = useCallback(() => {
    stopSpeaking();
    if (speakTimerRef.current) clearTimeout(speakTimerRef.current);
    messagesRef.current = [];
    setMessages([]);
    setPhase('idle');
    setInterim('');
    logDiag('清空聊天记录');
  }, [logDiag]);

  const clearMemories = useCallback(() => {
    setMemories([]);
    logDiag('清空记忆');
  }, [logDiag]);

  const addMemory = useCallback((text: string) => {
    addMemories([text], 'manual');
  }, [addMemories]);

  /** 调整长期记忆保存上限：0 表示不限；调低时只保留最近的条目 */
  const applyMemoryLimit = useCallback((limit: number) => {
    const safe = Number.isFinite(limit) && limit >= 0 ? Math.min(1000000, Math.floor(limit)) : DEFAULT_OPTIONS.memoryLimit;
    setOptions((prev) => {
      const next = { ...prev, memoryLimit: safe };
      optionsRef.current = next;
      return next;
    });
    setMemories((prev) => (safe > 0 && prev.length > safe ? prev.slice(-safe) : prev));
    logDiag(safe > 0 ? `记忆保存上限设为 ${safe} 条` : '记忆保存上限设为不限');
  }, [logDiag]);

  const removeMemory = useCallback((id: string) => {
    setMemories((prev) => prev.filter((m) => m.id !== id));
  }, []);

  /** 记住当前服务商的 Key；切换模型预设时按 Base URL 自动带出对应 Key */
  const setAgentApiKey = useCallback((key: string) => {
    const slot = slotOf(agentRef.current.baseUrl);
    const next: ApiKeyStore = {
      ...apiKeysRef.current,
      llm: { ...apiKeysRef.current.llm, ...(slot ? { [slot]: key } : {}) },
    };
    apiKeysRef.current = next;
    setApiKeys(next);
    setAgentCfg((prev) => ({ ...prev, apiKey: key }));
  }, []);

  const setAsrApiKey = useCallback((key: string) => {
    const slot = slotOf(voiceRef.current.asrBaseUrl);
    const next: ApiKeyStore = {
      ...apiKeysRef.current,
      asr: { ...apiKeysRef.current.asr, ...(slot ? { [slot]: key } : {}) },
    };
    apiKeysRef.current = next;
    setApiKeys(next);
    setVoiceCfg((prev) => ({ ...prev, asrApiKey: key }));
  }, []);

  const applyAsrPreset = useCallback((preset: AsrPreset) => {
    const prev = voiceRef.current;
    const next: ApiKeyStore = {
      ...apiKeysRef.current,
      asr: { ...apiKeysRef.current.asr },
    };
    const prevSlot = slotOf(prev.asrBaseUrl);
    if (prevSlot) next.asr[prevSlot] = prev.asrApiKey;
    const nextSlot = slotOf(preset.baseUrl);
    const nextKey = nextSlot ? (next.asr[nextSlot] ?? '') : '';
    apiKeysRef.current = next;
    setApiKeys(next);
    setVoiceCfg((c) => ({
      ...c,
      asrProvider: 'openai',
      asrBaseUrl: preset.baseUrl,
      asrModel: preset.model,
      asrApiKey: nextKey,
    }));
  }, []);

  const applyPreset = useCallback((preset: LlmPreset) => {
    const prev = agentRef.current;
    const next: ApiKeyStore = {
      ...apiKeysRef.current,
      llm: { ...apiKeysRef.current.llm },
    };
    const prevSlot = slotOf(prev.baseUrl);
    if (prevSlot) next.llm[prevSlot] = prev.apiKey;
    const nextBase = preset.baseUrl || prev.baseUrl;
    const nextSlot = slotOf(nextBase);
    const nextKey = nextSlot ? (next.llm[nextSlot] ?? '') : '';
    apiKeysRef.current = next;
    setApiKeys(next);
    setAgentCfg((c) => ({
      ...c,
      baseUrl: nextBase,
      model: preset.model || c.model,
      apiKey: nextKey,
    }));
  }, []);

  /** 改某个分栏：同步重建 systemPrompt */
  const updatePersona = useCallback((patch: Partial<PersonaFields>) => {
    setAgentCfg((prev) => {
      const persona = { ...prev.persona, ...patch };
      return { ...prev, persona, systemPrompt: buildSystemPrompt(persona) };
    });
  }, []);

  const resetPersona = useCallback(() => {
    setAgentCfg((prev) => ({ ...prev, persona: DEFAULT_PERSONA, systemPrompt: DEFAULT_SYSTEM_PROMPT }));
    setPersonaMsg(null);
  }, []);

  const clearPersonaMsg = useCallback(() => setPersonaMsg(null), []);

  /** 把用户的一句话描述发给大模型，由它把内容填进对应分栏 */
  const runPersonaFill = useCallback(async (note: string) => {
    if (personaBusy) return;
    setPersonaBusy(true);
    setPersonaMsg(null);
    logDiag('AI 补充人设：开始');
    try {
      const current = agentRef.current.persona;
      const patch = await refinePersona({ config: agentRef.current, current, note });
      const keys = Object.keys(patch) as (keyof PersonaFields)[];
      if (keys.length === 0) {
        const message = 'AI 没有给出改动。可以写得更具体些（比如名字、性格、说话习惯，或想禁止的行为）。';
        setPersonaMsg({ ok: false, message });
        logDiag('AI 补充人设：无改动');
      } else {
        updatePersona(patch);
        const labels = keys.map((k) => PERSONA_LABELS[k]).join('、');
        const message = `AI 已补充：${labels}`;
        setPersonaMsg({ ok: true, message });
        logDiag(`AI 补充人设：${message}`);
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : 'AI 补充人设失败';
      setPersonaMsg({ ok: false, message });
      logDiag(`AI 补充人设失败：${message}`);
    } finally {
      setPersonaBusy(false);
    }
  }, [logDiag, personaBusy, updatePersona]);

  const runVoiceTest = useCallback(async () => {
    if (voiceTesting) return;
    const tts = voiceRef.current;
    const kind = tts.ttsProvider === 'local' ? '内置离线 TTS（小雅）' : tts.ttsProvider === 'system' ? '系统 TTS' : `云端 TTS（${tts.ttsModel || '默认模型'} / ${tts.ttsVoice || '默认音色'}）`;
    setVoiceTesting(true);
    setVoiceTestResult(null);
    logDiag(`试听声音：${kind}`);
    const testAt = Date.now();
    let fallback: string | null = null;
    try {
      const ms = await speakReply(`你好，我是${agentRef.current.persona.aiName.trim() || '路遥'}。今天也陪着你，有事就和我说吧。`, {
        enabled: true,
        voice: tts,
        agent: agentRef.current,
        onFallback: (m) => { fallback = m; },
        onStart: () => logDiag(`试听起播：点击后 ${Date.now() - testAt}ms`),
      });
      if (fallback) {
        const message = `云端合成失败，已退回内置离线音色：${fallback}`;
        setVoiceTestResult({ ok: false, message });
        logDiag(`试听失败：${message}`);
        setVoiceTesting(false);
        return;
      }
      const message = tts.ttsProvider === 'local'
        ? '已用内置离线音色「小雅」播放'
        : tts.ttsProvider === 'system'
          ? '已用系统音色播放（音色取决于手机语音包）'
        : `已用云端音色播放（${tts.ttsVoice || tts.ttsModel || '默认'}）`;
      setVoiceTestResult({ ok: true, message });
      logDiag(`试听成功：${message}`);
      if (voiceTestTimerRef.current) clearTimeout(voiceTestTimerRef.current);
      voiceTestTimerRef.current = setTimeout(() => setVoiceTesting(false), Math.max(ms, 900));
    } catch (err) {
      const message = err instanceof Error ? err.message : '试听失败';
      setVoiceTestResult({ ok: false, message });
      logDiag(`试听异常：${message}`);
      setVoiceTesting(false);
    }
  }, [logDiag, voiceTesting]);

  const stopVoiceTest = useCallback(() => {
    stopSpeaking();
    if (voiceTestTimerRef.current) clearTimeout(voiceTestTimerRef.current);
    setVoiceTesting(false);
  }, []);

  const runAsrCheck = useCallback(async () => {
    const provider = voiceRef.current.asrProvider;
    let message: string;
    if (provider === 'system') {
      const r = await checkSystemSpeech();
      message = r === 'available'
        ? '系统语音识别可用（真正的识别请回首页按住说话试一次）'
        : r === 'unavailable'
          ? '系统语音识别不可用：没有识别服务或被禁用，建议改用「云端接口」或打字'
          : '当前环境不支持系统语音识别（如 Web 预览），建议改用「云端接口」或打字';
    } else if (provider === 'local') {
      if (!isLocalAsrAvailable()) {
        message = '当前环境不支持内置离线识别（仅 Android 安装版可用），建议改用云端接口或打字';
      } else {
        try {
          await prepareLocalAsr();
          message = '内置离线识别可用：Paraformer 中文模型已随 App 打包在手机里，不联网、不要 Key，请回首页按住说话实测';
        } catch (err) {
          message = err instanceof Error ? err.message : '内置离线识别引擎加载失败';
        }
      }
    } else if (provider === 'openai') {
      const base = voiceRef.current.asrBaseUrl.trim() || agentRef.current.baseUrl.trim();
      message = base
        ? `云端 ASR 已指向 ${base}${voiceRef.current.asrApiKey.trim() ? '' : '（Key 复用大模型 Key）'}，识别效果请回首页按住说话实测`
        : '云端 ASR 还没填 Base URL';
    } else {
      message = '语音识别已关闭，只能打字';
    }
    setAsrCheckResult(message);
    logDiag(`识别环境自检：${message}`);
  }, [logDiag]);

  const runTest = useCallback(async () => {
    if (testing) return;
    setTesting(true);
    setTestResult(null);
    logDiag(`测试大模型：${agentRef.current.model} @ ${agentRef.current.baseUrl}`);
    try {
      const result = await testAgent(agentRef.current);
      setTestResult(result);
      logDiag(`测试结果：${result.ok ? '成功' : '失败'} ${result.message}`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '测试失败';
      setTestResult({ ok: false, message: msg });
      logDiag(`测试异常：${msg}`);
    } finally {
      setTesting(false);
    }
  }, [logDiag, testing]);

  const clearDiag = useCallback(() => {
    diagRef.current = [];
    setDiag([]);
    AsyncStorage.removeItem(DIAG_KEY).catch(() => {});
  }, []);

  const apiReady = !!agentCfg.baseUrl.trim() && !!agentCfg.model.trim()
    && (!!agentCfg.apiKey.trim() || /^https?:\/\/(127\.0\.0\.1|localhost)/i.test(agentCfg.baseUrl.trim()));
  const canVoice = voiceCfg.asrProvider === 'system' ? isSystemSpeechAvailable()
    : voiceCfg.asrProvider === 'local' ? isLocalAsrAvailable()
    : voiceCfg.asrProvider === 'openai';

  const statusText =
    phase === 'listening' ? (interim ? `“${interim}”` : '正在听你说… 松手发送，上滑取消')
    : phase === 'thinking' ? '路遥正在想…'
    : phase === 'speaking' ? '路遥正在说话…'
    : !apiReady ? '还没配置大模型：点右上角「配置」填一个免费 Key'
    : '按住下方按钮说话，松手发送';

  /** 模型名自动判断是否支持视觉；用户可在配置里手动覆盖 */
  const autoVision = isVisionModel(agentCfg.model, agentCfg.protocol);
  const visionSupported = apiReady && (agentCfg.vision ?? autoVision);

  /** 单帧「看看」：把拍下的一张照片连同文字一起发给视觉模型 */
  const sendImage = useCallback(async (image: VisionInput, prompt?: string) => {
    if (!apiReady) {
      flashNotice('还没配置大模型：请先点右上角「配置」接入模型。');
      return;
    }
    if (!visionSupported) {
      flashNotice('当前模型未识别为视觉模型：请到「配置」里换成支持视觉的模型（如 glm-4v-flash），或手动打开视觉开关。');
      return;
    }
    if (busyRef.current) {
      flashNotice('路遥还在回复，稍等一下。');
      return;
    }
    busyRef.current = true;
    if (speakTimerRef.current) clearTimeout(speakTimerRef.current);
    stopSpeaking();
    const text = (prompt ?? '').trim() || '看看这个';
    const history = messagesRef.current;
    const presence = { now: Date.now(), lastSeenAt: lastSeenRef.current };
    lastSeenRef.current = presence.now;
    appendMessage({ id: makeId(), role: 'user', text: `（照片）${text}`, at: presence.now });
    AsyncStorage.setItem(PRESENCE_KEY, JSON.stringify({ lastSeenAt: presence.now })).catch(() => {});
    setPhase('thinking');
    try {
      const result = await callAgent({
        userText: text,
        history,
        memories: memoriesRef.current,
        config: agentRef.current,
        options: optionsRef.current,
        imageBase64: image.base64,
        imageMimeType: image.mimeType,
        presence,
      });
      if (result.warning) flashNotice(result.warning);
      const { cleanText, extracted } = parseMemoryTags(result.text);
      if (extracted.length > 0) addMemories(extracted, 'auto');
      const reply = cleanText || '嗯，我看到了。';
      logDiag(`看图回复（${reply.length}字）`);
      finishReply(reply);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '看图失败，请检查模型配置。';
      logDiag(`看图失败：${msg}`);
      flashNotice(msg);
      setPhase('idle');
    } finally {
      busyRef.current = false;
    }
  }, [apiReady, visionSupported, appendMessage, addMemories, finishReply, flashNotice, logDiag]);

  return {
    hydrated, agentCfg, setAgentCfg, setAgentApiKey, voiceCfg, setVoiceCfg, setAsrApiKey, options, setOptions,
    memories, messages, phase, interim, notice, diag, testing, testResult,
    voiceTesting, voiceTestResult, asrCheckResult,
    personaBusy, personaMsg,
    apiReady, canVoice, statusText, visionSupported, autoVision,
    startRecording, finishRecording, sendText, sendImage,
    /** 以路遥身份在聊天里说一句（导出 / 导入备份后触发）：隐藏提示不会出现在消息列表里 */
    appendAiLine: finishReply,
    clearChat, clearMemories, addMemory, removeMemory, applyMemoryLimit, applyPreset, applyAsrPreset, runTest, clearDiag,
    runVoiceTest, stopVoiceTest, runAsrCheck,
    updatePersona, resetPersona, clearPersonaMsg, runPersonaFill,
    /** 导入备份后从本机存储重新载入全部配置与数据 */
    reloadAll: loadFromStorage,
    flashNotice,
  };
}

export type RelayController = ReturnType<typeof useRelay>;
