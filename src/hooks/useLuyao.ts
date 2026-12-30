import { useCallback, useEffect, useRef, useState } from 'react';
import type { AgentConfig, AppOptions, DeviceState, MemoryItem, Message, VisionInput, VoiceConfig } from '../types';
import { DEFAULT_AGENT_CONFIG, DEFAULT_OPTIONS, DEFAULT_VOICE_CONFIG, RESONANCE_KEYWORDS } from '../constants/persona';
import { DEMO_SCENARIOS } from '../data/demos';
import { storage } from '../services/storage';
import { createMemory, makeId, parseMemoryTags, extractFromUser } from '../services/memory';
import { callAgent, observeFrame, testAgent } from '../services/agent';
import { speakReply, stopSpeaking } from '../services/voice';

export interface SendExtra {
  audioBase64?: string;
  audioMimeType?: string;
  image?: VisionInput;
}

function isResonant(text: string): boolean {
  return RESONANCE_KEYWORDS.some((kw) => text.includes(kw));
}

export function useLuyao() {
  const [hydrated, setHydrated] = useState(false);
  const [mode, setMode] = useState<'demo' | 'agent'>('demo');
  const [agentCfg, setAgentCfg] = useState<AgentConfig>(DEFAULT_AGENT_CONFIG);
  const [voiceCfg, setVoiceCfg] = useState<VoiceConfig>(DEFAULT_VOICE_CONFIG);
  const [options, setOptions] = useState<AppOptions>(DEFAULT_OPTIONS);
  const [memories, setMemories] = useState<MemoryItem[]>([]);
  const [messages, setMessages] = useState<Message[]>([]);
  const [deviceState, setDeviceState] = useState<DeviceState>('idle');
  const [demoScenarioId, setDemoScenarioId] = useState(DEMO_SCENARIOS[0].id);
  const [demoMemoryOn, setDemoMemoryOn] = useState(true);
  const [inputText, setInputText] = useState('');
  const [interimText, setInterimText] = useState('');
  const [sheet, setSheet] = useState<'none' | 'memory' | 'settings' | 'demo' | 'camera'>('none');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<{ ok: boolean; message: string } | null>(null);
  const [testing, setTesting] = useState(false);
  const idleTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    let alive = true;
    (async () => {
      const [a, vo, o, m, msg, demoOn] = await Promise.all([
        storage.loadAgent(),
        storage.loadVoice(),
        storage.loadOptions(),
        storage.loadMemories(),
        storage.loadMessages(),
        storage.loadDemoMemoryOn(),
      ]);
      if (!alive) return;
      setAgentCfg(a);
      setVoiceCfg(vo);
      setOptions(o);
      setMemories(m);
      setMessages(msg);
      setDemoMemoryOn(demoOn);
      setHydrated(true);
    })();
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    if (!hydrated) return;
    storage.saveAgent(agentCfg);
  }, [agentCfg, hydrated]);

  useEffect(() => {
    if (!hydrated) return;
    storage.saveVoice(voiceCfg);
  }, [voiceCfg, hydrated]);

  useEffect(() => {
    if (!hydrated) return;
    storage.saveOptions(options);
  }, [options, hydrated]);

  useEffect(() => {
    if (!hydrated) return;
    storage.saveMemories(memories);
  }, [memories, hydrated]);

  useEffect(() => {
    if (!hydrated) return;
    storage.saveMessages(messages);
  }, [messages, hydrated]);

  useEffect(() => {
    if (!hydrated) return;
    storage.saveDemoMemoryOn(demoMemoryOn);
  }, [demoMemoryOn, hydrated]);

  useEffect(() => () => {
    if (idleTimer.current) clearTimeout(idleTimer.current);
    stopSpeaking();
  }, []);

  const flashNotice = useCallback((text: string) => {
    setNotice(text);
    setTimeout(() => setNotice((cur) => (cur === text ? null : cur)), 8000);
  }, []);

  const appendMessages = useCallback((items: Message[]) => {
    setMessages((prev) => [...prev, ...items].slice(-120));
  }, []);

  const finishReply = useCallback((text: string, resonance: boolean, source: Message['source']) => {
    const msg: Message = { id: makeId(), role: 'luyao', text, at: Date.now(), resonance, source };
    appendMessages([msg]);
    setDeviceState(resonance ? 'resonance' : 'speaking');
    if (idleTimer.current) clearTimeout(idleTimer.current);

    void speakReply(text, {
      enabled: options.voiceOutput,
      voice: voiceCfg,
      agent: agentCfg,
      onFallback: (message) => flashNotice(`云端语音不可用，已切回系统音色：${message}`),
    }).then((duration) => {
      if (duration <= 0) {
        setDeviceState((prev) => (prev === 'recording' ? prev : 'idle'));
        return;
      }
      idleTimer.current = setTimeout(() => {
        setDeviceState((prev) => (prev === 'recording' ? prev : 'idle'));
      }, duration);
    });
  }, [appendMessages, options.voiceOutput, voiceCfg, agentCfg, flashNotice]);

  const currentScenario = DEMO_SCENARIOS.find((s) => s.id === demoScenarioId) ?? DEMO_SCENARIOS[0];

  const syncDemoMemory = useCallback((enabled: boolean, scenarioId = demoScenarioId) => {
    const scenario = DEMO_SCENARIOS.find((s) => s.id === scenarioId);
    if (!scenario) return;
    setMemories((prev) => {
      const without = prev.filter((m) => !(m.source === 'demo' && m.text === scenario.memory));
      return enabled ? [...without, createMemory(scenario.memory, 'demo')] : without;
    });
  }, [demoScenarioId]);

  const toggleDemoMemory = useCallback((enabled: boolean) => {
    setDemoMemoryOn(enabled);
    syncDemoMemory(enabled);
  }, [syncDemoMemory]);

  const loadDemo = useCallback((scenarioId: string, memoryEnabled = demoMemoryOn) => {
    const scenario = DEMO_SCENARIOS.find((s) => s.id === scenarioId);
    if (!scenario) return;
    setDemoScenarioId(scenarioId);
    setDemoMemoryOn(memoryEnabled);
    stopSpeaking();
    setMessages(
      scenario.history.map((h, idx) => ({
        id: `demo-${scenarioId}-${idx}`,
        role: h.role,
        text: h.text,
        at: Date.now() - (scenario.history.length - idx) * 1000,
        source: 'demo',
      })),
    );
    // 只保留当前情境的演示记忆，避免旧情境干扰对比
    setMemories((prev) => [
      ...prev.filter((m) => m.source !== 'demo'),
      ...(memoryEnabled ? [createMemory(scenario.memory, 'demo')] : []),
    ]);
    setDeviceState('idle');
    setSheet('none');
  }, [demoMemoryOn]);

  const sendText = useCallback(async (raw: string, extra: SendExtra = {}) => {
    const text = raw.trim();
    const { audioBase64, audioMimeType, image } = extra;
    if ((!text && !audioBase64 && !image) || busy) return;
    stopSpeaking();
    setInputText('');
    setInterimText('');
    const fallbackText = audioBase64 ? '[长按录音]' : image ? '[拍了一张照片]' : '';
    const userMsg: Message = {
      id: makeId(),
      role: 'user',
      text: text || fallbackText,
      at: Date.now(),
      imageUri: image?.uri,
    };
    appendMessages([userMsg]);

    if (options.autoExtract) {
      const fact = extractFromUser(text);
      if (fact) {
        setMemories((prev) => (prev.some((m) => m.text === fact) ? prev : [...prev, createMemory(fact, 'auto')]));
      }
    }

    setBusy(true);
    setDeviceState('thinking');

    if (mode === 'demo') {
      const scenario = currentScenario;
      await new Promise((r) => setTimeout(r, 520));
      if (image) {
        finishReply(
          '离线演示里我看不见画面。去右上角「设置」接入一个支持视觉的 Agent（或让它处理 image.base64），我才能真的看见你举起的东西和此刻的环境。',
          false,
          'local',
        );
      } else if (text === scenario.followUp) {
        const reply = demoMemoryOn ? scenario.withMemory : scenario.withoutMemory;
        finishReply(reply, isResonant(reply), 'demo');
      } else {
        finishReply(
          '这是离线演示：点下方的「说下一句」可以对比「记住这件事」开与关的差别；想让我真的听懂你，去右上角设置里接入你自己的 Agent。',
          false,
          'local',
        );
      }
      setBusy(false);
      return;
    }

    try {
      const result = await callAgent({
        userText: text || fallbackText,
        history: messages,
        memories,
        config: agentCfg,
        options,
        audioBase64,
        audioMimeType,
        imageBase64: image?.base64,
        imageMimeType: image?.mimeType,
      });
      const { cleanText, extracted } = parseMemoryTags(result.text);
      if (extracted.length > 0) {
        setMemories((prev) => {
          const next = [...prev];
          for (const fact of extracted) {
            if (!next.some((m) => m.text === fact)) next.push(createMemory(fact, 'auto'));
          }
          return next;
        });
      }
      finishReply(cleanText || result.text, isResonant(cleanText), 'agent');
    } catch (err) {
      const message = err instanceof Error ? err.message : '连接 Agent 失败。';
      finishReply(`${message}\n（可在右上角「设置」里检查 Agent 地址与密钥）`, false, 'local');
      flashNotice(message);
    } finally {
      setBusy(false);
    }
  }, [busy, appendMessages, options, mode, currentScenario, demoMemoryOn, finishReply, messages, memories, agentCfg, flashNotice]);

  const observeLive = useCallback(async (image: VisionInput, previous: string): Promise<string> => {
    if (mode !== 'agent') throw new Error('实时看见需要先在「设置」里接入 Agent。');
    return observeFrame({
      config: agentCfg,
      imageBase64: image.base64,
      imageMimeType: image.mimeType,
      previous,
    });
  }, [mode, agentCfg]);

  const addMemory = useCallback((text: string) => {
    const t = text.trim();
    if (!t) return;
    setMemories((prev) => (prev.some((m) => m.text === t) ? prev : [...prev, createMemory(t, 'manual')]));
  }, []);

  const removeMemory = useCallback((id: string) => {
    setMemories((prev) => prev.filter((m) => m.id !== id));
  }, []);

  const clearChat = useCallback(() => {
    stopSpeaking();
    setMessages([]);
    setDeviceState('idle');
  }, []);

  const clearAllData = useCallback(async () => {
    await storage.clearAll();
    setMemories([]);
    setMessages([]);
    setAgentCfg(DEFAULT_AGENT_CONFIG);
    setVoiceCfg(DEFAULT_VOICE_CONFIG);
    setOptions(DEFAULT_OPTIONS);
    setDemoMemoryOn(true);
    setDeviceState('idle');
    flashNotice('本机数据已清除。');
  }, [flashNotice]);

  const runTest = useCallback(async () => {
    if (testing) return;
    setTesting(true);
    setTestResult(null);
    try {
      const result = await testAgent(agentCfg);
      setTestResult(result);
    } finally {
      setTesting(false);
    }
  }, [agentCfg, testing]);

  return {
    hydrated, mode, setMode, agentCfg, setAgentCfg, voiceCfg, setVoiceCfg, options, setOptions,
    memories, messages, deviceState, setDeviceState,
    demoScenarioId, demoMemoryOn, toggleDemoMemory, loadDemo, currentScenario,
    inputText, setInputText, interimText, setInterimText,
    sheet, setSheet, busy, notice, testResult, setTestResult, testing,
    sendText, addMemory, removeMemory, clearChat, clearAllData, runTest, flashNotice, observeLive,
  };
}

export type LuyaoController = ReturnType<typeof useLuyao>;
