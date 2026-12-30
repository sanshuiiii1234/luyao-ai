import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, NativeEventEmitter } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { getRecordingPermissionsAsync, requestRecordingPermissionsAsync } from 'expo-audio';
import type { Message } from '../types';
import { makeId } from '../services/memory';
import {
  DEFAULT_OTA_URL, isXiaozhiSupported, normalizeDeviceId, normalizeOtaUrl,
  pollActivation as pollActivationApi, randomMac, randomUuid, requestOta, xiaozhiAudio, xiaozhiMqtt,
} from '../services/xiaozhi';
import type { OtaResult, XiaozhiConfig, XiaozhiPhase } from '../services/xiaozhi';
import { createXiaozhiTransport } from '../services/xiaozhiTransport';
import type { XiaozhiTransport } from '../services/xiaozhiTransport';

const CFG_KEY = 'luyao.xiaozhi.cfg.v1';
const OPT_KEY = 'luyao.xiaozhi.opts.v1';
const MSG_KEY = 'luyao.xiaozhi.messages.v1';
const DIAG_KEY = 'luyao.xiaozhi.diag.v1';
const AEC_KEY = 'luyao.xiaozhi.aec.v1';
const MAX_MESSAGES = 120;
const MAX_DIAG = 200;

interface XiaozhiOptions {
  muted: boolean;
}

const DEFAULT_OPTS: XiaozhiOptions = { muted: false };
const DEFAULT_CFG: XiaozhiConfig = { otaUrl: DEFAULT_OTA_URL, deviceId: '', clientId: '', token: '' };

/**
 * QQ 式按住说话（PTT）状态机：
 * 按下 → 起采集 + listen.start(manual)；松手 → 停采集 + listen.stop；上滑 → abort 取消。
 * 不常开麦克风、不自动续听、不提供打断按钮，完全由用户手势决定每一轮的开始与结束。
 */
export function useXiaozhi() {
  const audio = xiaozhiAudio();
  const supported = isXiaozhiSupported();

  const [hydrated, setHydrated] = useState(false);
  const [cfg, setCfg] = useState<XiaozhiConfig>(DEFAULT_CFG);
  const [phase, setPhase] = useState<XiaozhiPhase>('idle');
  const [statusText, setStatusText] = useState('正在准备…');
  const [messages, setMessages] = useState<Message[]>([]);
  const [messagesLoaded, setMessagesLoaded] = useState(false);
  const [activationCode, setActivationCode] = useState<string | null>(null);
  const [otaMessage, setOtaMessage] = useState('');
  const [notice, setNotice] = useState<string | null>(null);
  const [connected, setConnected] = useState(false);
  const [muted, setMuted] = useState(false);
  const [connectionKind, setConnectionKind] = useState<'mqtt' | 'websocket' | null>(null);
  const [diag, setDiag] = useState<string[]>([]);
  const diagRef = useRef<string[]>([]);
  const [aecEnabled, setAecEnabled] = useState(true);
  const aecRef = useRef(true);

  const cfgRef = useRef<XiaozhiConfig>(DEFAULT_CFG);
  const optsRef = useRef<XiaozhiOptions>(DEFAULT_OPTS);
  const phaseRef = useRef<XiaozhiPhase>('idle');
  const transportRef = useRef<XiaozhiTransport | null>(null);
  const captureRef = useRef(false);
  const capturePromiseRef = useRef<Promise<boolean> | null>(null);
  const preparingRef = useRef(false);
  const captureSeqRef = useRef(0);
  const recordingStartRef = useRef(0);
  const sttTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** 当前这一轮录制下来的 Opus 帧，会话过期时用于换新会话重发 */
  const opusBufferRef = useRef<string[]>([]);
  const pendingStopRef = useRef<{ cancel: boolean } | null>(null);
  const finishRecordingRef = useRef<(cancel: boolean) => void>(() => undefined);
  const ignoreNextSttRef = useRef(false);
  const assistantTurnRef = useRef<string | null>(null);
  const pendingTextRef = useRef<string | null>(null);
  const pollRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pollCountRef = useRef(0);
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const bootRef = useRef(false);
  const macRetryRef = useRef(0);
  const refreshOtaRef = useRef<() => Promise<void>>(async () => undefined);
  const doRefreshOtaRef = useRef<() => Promise<void>>(async () => undefined);
  const otaInFlightRef = useRef<Promise<void> | null>(null);
  const reconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const reconnectCountRef = useRef(0);
  const lastFrameAtRef = useRef(Date.now());
  const lastConnErrorRef = useRef('');

  useEffect(() => {
    phaseRef.current = phase;
  }, [phase]);

  const flash = useCallback((message: string) => {
    setNotice(message);
    if (noticeTimer.current) clearTimeout(noticeTimer.current);
    noticeTimer.current = setTimeout(() => setNotice(null), 4600);
  }, []);

  const logDiag = useCallback((tag: string, detail?: string) => {
    const d = new Date();
    const ts = [d.getHours(), d.getMinutes(), d.getSeconds()]
      .map((v) => String(v).padStart(2, '0')).join(':');
    const line = `${ts} ${tag}${detail ? ' · ' + detail.slice(0, 90) : ''}`;
    const next = [...diagRef.current.slice(-(MAX_DIAG - 1)), line];
    diagRef.current = next;
    setDiag(next);
    void AsyncStorage.setItem(DIAG_KEY, JSON.stringify(next));
  }, []);

  const clearDiag = useCallback(() => {
    diagRef.current = [];
    setDiag([]);
    void AsyncStorage.removeItem(DIAG_KEY);
  }, []);

  const copyDiag = useCallback(() => {
    const text = diagRef.current.join('\n') || '暂无诊断日志';
    xiaozhiMqtt()?.copyText?.(text);
    flash('诊断日志已复制到剪贴板');
  }, [flash]);

  const persistCfg = useCallback((next: XiaozhiConfig) => {
    cfgRef.current = next;
    setCfg(next);
    void AsyncStorage.setItem(CFG_KEY, JSON.stringify(next));
  }, []);

  const persistOpts = useCallback((next: XiaozhiOptions) => {
    optsRef.current = next;
    setMuted(next.muted);
    void AsyncStorage.setItem(OPT_KEY, JSON.stringify(next));
  }, []);

  const stopPolling = useCallback(() => {
    if (pollRef.current) {
      clearTimeout(pollRef.current);
      pollRef.current = null;
    }
    pollCountRef.current = 0;
  }, []);

  const clearAutoReconnect = useCallback(() => {
    if (reconnectTimerRef.current) {
      clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
  }, []);

  // 连接异常后持续退避自动重连，直到连上为止
  const scheduleReconnect = useCallback(() => {
    clearAutoReconnect();
    reconnectCountRef.current += 1;
    const delays = [1500, 3000, 5000, 8000, 12000, 20000];
    const delay = delays[reconnectCountRef.current - 1] || 20000;
    reconnectTimerRef.current = setTimeout(() => {
      reconnectTimerRef.current = null;
      void refreshOtaRef.current();
    }, delay);
  }, [clearAutoReconnect]);

  /** 会话被服务端作废时的兜底：换新会话，把这一轮录好的帧限速重发 */
  const retryWithFreshSession = useCallback(async (): Promise<boolean> => {
    const transport = transportRef.current;
    if (!transport) return false;
    const frames = opusBufferRef.current.slice();
    if (frames.length === 0) return false;
    logDiag('会话无响应 · 换新会话重发', `${frames.length} 帧`);
    const ok = transport.ensureFresh ? await transport.ensureFresh(6000) : false;
    if (!ok) {
      logDiag('新会话未就绪');
      return false;
    }
    transport.startListen('manual');
    for (let i = 0; i < frames.length; i += 1) {
      await new Promise((r) => setTimeout(r, 18));
      transport.pushOpusFrame(frames[i]);
    }
    await new Promise((r) => setTimeout(r, 60));
    transport.stopListen();
    logDiag('已重发录音', `${frames.length} 帧`);
    return true;
  }, [logDiag]);

  const finishRecording = useCallback((cancel: boolean) => {
    // 还在等语音通道重建、尚未开始采集就松手：直接取消这次按下
    if (preparingRef.current && !captureRef.current && !capturePromiseRef.current) {
      preparingRef.current = false;
      captureSeqRef.current += 1;
      pendingStopRef.current = null;
      logDiag('按下取消 · 通道未就绪');
      setPhase('idle');
      setStatusText('按住下方按钮说话');
      return;
    }
    if (capturePromiseRef.current && !captureRef.current) {
      pendingStopRef.current = { cancel };
      return;
    }
    if (!captureRef.current) return;
    const dur = Date.now() - recordingStartRef.current;
    captureSeqRef.current += 1;
    capturePromiseRef.current = null;
    captureRef.current = false;
    audio?.stopCapture?.();
    if (cancel) {
      ignoreNextSttRef.current = true;
      transportRef.current?.abort();
      logDiag('上滑取消', `${dur}ms`);
      setPhase('idle');
      setStatusText('已取消 · 按住下方按钮说话');
    } else {
      transportRef.current?.stopListen();
      logDiag('松手发送', `${dur}ms`);
      setPhase('thinking');
      setStatusText(dur < 600 ? '正在识别…（说话时间偏短）' : '正在识别…');
      if (sttTimerRef.current) clearTimeout(sttTimerRef.current);
      const seqAtStop = captureSeqRef.current;
      // 第一段等现有会话（保留上下文记忆）；没响应再换新会话重发这一轮录音
      const arm = (delay: number, isRetry: boolean) => {
        sttTimerRef.current = setTimeout(() => {
          sttTimerRef.current = null;
          if (captureSeqRef.current !== seqAtStop || phaseRef.current !== 'thinking') return;
          if (!isRetry) {
            setStatusText('正在重新连接语音…');
            void retryWithFreshSession().then((sent) => {
              if (captureSeqRef.current !== seqAtStop || phaseRef.current !== 'thinking') return;
              if (sent) {
                arm(9000, true);
              } else {
                logDiag('未收到识别结果', '可重按一次');
                setPhase('idle');
                setStatusText('没听清 · 请再按一次说话');
              }
            });
          } else {
            logDiag('未收到识别结果', '可重按一次');
            setPhase('idle');
            setStatusText('没听清 · 请再按一次说话');
          }
        }, delay);
      };
      arm(3200, false);
    }
  }, [audio, logDiag, retryWithFreshSession]);
  finishRecordingRef.current = finishRecording;

  const startRecording = useCallback(async (): Promise<boolean> => {
    if (!supported) {
      flash('路遥定制版需要 Android 安装版。');
      return false;
    }
    const transport = transportRef.current;
    if (!transport) {
      flash('还没连上路遥服务，请稍候或点「重连」。');
      return false;
    }
    if (captureRef.current || capturePromiseRef.current || preparingRef.current) return false;

    audio?.stopPlayback?.();
    ignoreNextSttRef.current = false;
    assistantTurnRef.current = null;
    pendingStopRef.current = null;
    opusBufferRef.current = [];
    preparingRef.current = true;
    const seq = ++captureSeqRef.current;

    // 优先复用当前会话以保留对话上下文；只有通道已关（goodbye/重连）才重新 hello
    let opened = true;
    if (!transport.isOpen()) {
      logDiag('等待语音通道');
      setStatusText('正在连接语音通道…');
      opened = await transport.ensureOpen(6000);
      if (captureSeqRef.current !== seq) {
        preparingRef.current = false;
        return false;
      }
      if (opened) logDiag('语音通道已就绪');
    }
    if (!opened) {
      preparingRef.current = false;
      logDiag('语音通道未就绪');
      flash('语音通道还没恢复，请稍后再按一次，或点「重连」。');
      setStatusText('语音通道未就绪 · 可点「重连」');
      setPhase('idle');
      return false;
    }
    logDiag('语音通道就绪');
    preparingRef.current = false;

    const start = async (): Promise<boolean> => {
      // 已授权时只查询不弹窗：避免重复走权限 Activity 导致回调丢失
      let perm = await getRecordingPermissionsAsync();
      if (!perm.granted) perm = await requestRecordingPermissionsAsync();
      if (!perm.granted) {
        logDiag('麦克风权限未授予');
        flash('需要麦克风权限才能和路遥说话。');
        return false;
      }
      if (captureSeqRef.current !== seq) return false;
      // 先告诉服务端「开始听」，再开麦，避免开头几帧落在服务端重置音频状态之前被清掉
      transport.startListen('manual');
      if (sttTimerRef.current) {
        clearTimeout(sttTimerRef.current);
        sttTimerRef.current = null;
      }
      try {
        await audio?.startCapture?.();
      } catch (err) {
        transport.stopListen();
        const msg = err instanceof Error ? err.message : '无法启动麦克风。';
        logDiag('麦克风启动失败', msg);
        flash(msg);
        return false;
      }
      if (captureSeqRef.current !== seq) {
        audio?.stopCapture?.();
        transport.stopListen();
        return false;
      }
      return true;
    };

    let settled = false;
    const tracked = start().then((v) => { settled = true; return v; });
    capturePromiseRef.current = tracked;
    const ok = await Promise.race([
      tracked,
      new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 8000)),
    ]);
    if (capturePromiseRef.current === tracked) capturePromiseRef.current = null;
    if (!settled) {
      captureSeqRef.current += 1;
      logDiag('录音启动超时 · 解除等待');
      return false;
    }
    if (!ok || captureSeqRef.current !== seq) {
      audio?.stopCapture?.();
      return false;
    }

    captureRef.current = true;
    recordingStartRef.current = Date.now();
    lastFrameAtRef.current = Date.now();
    logDiag('开始录音', 'manual');
    setPhase('listening');
    setStatusText('正在录音 · 松手发送，上滑取消');

    // 极短点按：按下还没就绪就松手，按当时手势意图立刻结束
    const pending = pendingStopRef.current as { cancel: boolean } | null;
    if (pending) {
      pendingStopRef.current = null;
      finishRecordingRef.current(pending.cancel);
    }
    return true;
  }, [audio, flash, logDiag, supported]);

  const connectWith = useCallback((ota: OtaResult) => {
    transportRef.current?.close();
    transportRef.current = null;
    captureSeqRef.current += 1;
    capturePromiseRef.current = null;
    preparingRef.current = false;
    captureRef.current = false;
    pendingStopRef.current = null;
    ignoreNextSttRef.current = false;
    audio?.stopCapture?.();
    audio?.stopPlayback?.();
    setActivationCode(null);

    const sessionCfg: XiaozhiConfig = { ...cfgRef.current, token: ota.token || cfgRef.current.token };
    persistCfg(sessionCfg);
    setConnectionKind(ota.mqtt ? 'mqtt' : 'websocket');

    const handlers = {
      onOpen: () => {
        clearAutoReconnect();
        reconnectCountRef.current = 0;
        lastConnErrorRef.current = '';
        setConnected(true);
        logDiag('MQTT 通道已连接');
        setPhase('idle');
        setStatusText('已连接 · 按住下方按钮说话');
      },
      onChannelReady: () => {
        logDiag('音频通道已就绪');
        if (captureRef.current) {
          transportRef.current?.startListen('manual');
          logDiag('录音中补发 listen.start', 'manual');
        }
      },
      onSessionEnded: () => {
        logDiag('会话结束 goodbye', captureRef.current ? '录音中' : undefined);
      },
      onDiag: (tag: string, detail?: string) => {
        logDiag(tag, detail);
      },
      onState: (p: XiaozhiPhase, detail?: string) => {
        if (p === 'connecting') {
          setPhase('connecting');
          const base = detail || '正在连接路遥服务…';
          const last = lastConnErrorRef.current;
          setStatusText(last ? `${base}（上次：${last}）` : base);
        } else {
          setPhase(p);
        }
      },
      onUserText: (text: string) => {
        if (sttTimerRef.current) {
          clearTimeout(sttTimerRef.current);
          sttTimerRef.current = null;
        }
        if (pendingTextRef.current && pendingTextRef.current === text) {
          pendingTextRef.current = null;
          return;
        }
        if (ignoreNextSttRef.current) {
          ignoreNextSttRef.current = false;
          logDiag('已忽略取消的 STT', text);
          return;
        }
        assistantTurnRef.current = null;
        logDiag('STT', text);
        setMessages((prev) => [...prev, { id: makeId(), role: 'user', text, at: Date.now() }]);
      },
      onReplySentence: (text: string) => {
        if (!assistantTurnRef.current) {
          const id = makeId();
          assistantTurnRef.current = id;
          setMessages((prev) => [...prev, { id, role: 'luyao', text, at: Date.now(), source: 'agent' }]);
        } else {
          const id = assistantTurnRef.current;
          setMessages((prev) => prev.map((m) => (m.id === id ? { ...m, text: m.text + text } : m)));
        }
      },
      onTtsStart: () => {
        logDiag('tts.start');
        setPhase('speaking');
        setStatusText('路遥正在说…');
      },
      onTtsStop: () => {
        logDiag('tts.stop');
        setPhase('idle');
        setStatusText('按住下方按钮说话');
      },
      onError: (message: string) => {
        if (sttTimerRef.current) {
          clearTimeout(sttTimerRef.current);
          sttTimerRef.current = null;
        }
        logDiag('连接异常', message);
        lastConnErrorRef.current = message.slice(0, 80);
        captureSeqRef.current += 1;
        capturePromiseRef.current = null;
        preparingRef.current = false;
        pendingStopRef.current = null;
        if (captureRef.current) {
          captureRef.current = false;
          audio?.stopCapture?.();
        }
        setConnected(false);
        setPhase('error');
        setStatusText(`连接异常：${message.slice(0, 60)} · 自动重连中`);
        flash(message);
        scheduleReconnect();
      },
    };

    try {
      const transport = createXiaozhiTransport(sessionCfg, handlers, {
        wsUrl: ota.wsUrl,
        wsVersion: ota.wsVersion,
        mqtt: ota.mqtt,
        token: ota.token,
      });
      transportRef.current = transport;
    } catch (err) {
      setConnected(false);
      setPhase('error');
      setStatusText('连接失败');
      flash(err instanceof Error ? err.message : '无法建立连接');
    }
  }, [audio, clearAutoReconnect, flash, logDiag, persistCfg, scheduleReconnect]);

  const doRefreshOta = useCallback(async () => {
    stopPolling();
    setActivationCode(null);
    setOtaMessage('');
    setPhase('connecting');
    setStatusText('正在获取设备配置…');
    logDiag('OTA 请求', cfgRef.current.otaUrl);
    const current = cfgRef.current;
    const fixedId = normalizeDeviceId(current.deviceId);
    if (fixedId !== current.deviceId) {
      macRetryRef.current = 0;
      persistCfg({ ...current, deviceId: fixedId });
    }
    const cfg = { ...cfgRef.current, deviceId: fixedId };
    try {
      const res = await requestOta(cfg);
      if (res.deviceId && res.deviceId !== cfgRef.current.deviceId) {
        persistCfg({ ...cfgRef.current, deviceId: res.deviceId });
      }
      if (res.activated && (res.mqtt || res.wsUrl)) {
        logDiag('OTA 已授权', res.mqtt ? 'MQTT+UDP' : 'WebSocket');
        connectWith(res);
        return;
      }
      if (res.code) {
        logDiag('等待绑定', res.code);
        setActivationCode(res.code);
        setOtaMessage(res.message || '请在 xiaozhi.me 控制台输入下方激活码。');
        setStatusText('等待绑定 · 只需绑定一次');
        const pollOnce = async () => {
          if (!pollRef.current) return;
          try {
            const state = await pollActivationApi(cfgRef.current, 20000);
            if (!pollRef.current) return;
            if (state === 'bound') {
              stopPolling();
              setActivationCode(null);
              setOtaMessage('绑定成功，正在连接…');
              await doRefreshOtaRef.current();
              return;
            }
            if (state === 'expired') {
              stopPolling();
              void doRefreshOtaRef.current();
              return;
            }
            pollCountRef.current += 1;
            if (pollCountRef.current > 120) {
              stopPolling();
              flash('等待绑定时间较久，请点「重新获取激活码」。');
              return;
            }
          } catch {
            // 网络抖动时继续等下一轮
          }
          if (pollRef.current) {
            pollRef.current = setTimeout(() => { void pollOnce(); }, 2000);
          }
        };
        pollRef.current = setTimeout(() => { void pollOnce(); }, 2000);
        return;
      }
      setPhase('error');
      setStatusText('OTA 未返回可用配置');
      logDiag('OTA 无配置', res.message);
      flash(res.message || 'OTA 返回内容无法识别，请检查地址。');
    } catch (err) {
      const message = err instanceof Error ? err.message : 'OTA 请求失败';
      if (/invalid mac address/i.test(message) && macRetryRef.current < 3) {
        macRetryRef.current += 1;
        const nextId = randomMac();
        setStatusText(`设备身份被拒绝，正在自动换第 ${macRetryRef.current} 台设备重试…`);
        persistCfg({ ...cfgRef.current, deviceId: nextId, clientId: randomUuid(), token: '' });
        flash(`已自动更换设备身份：${nextId}`);
        await doRefreshOtaRef.current();
        return;
      }
      setPhase('error');
      setStatusText('OTA 请求失败');
      logDiag('OTA 失败', message);
      flash(message);
    }
  }, [connectWith, flash, logDiag, persistCfg, stopPolling]);

  doRefreshOtaRef.current = doRefreshOta;

  // 单飞：权限弹窗、切前台、重连定时可能同时触发，合并为一次连接
  const refreshOta = useCallback(() => {
    if (otaInFlightRef.current) return otaInFlightRef.current;
    const task = doRefreshOta().finally(() => {
      if (otaInFlightRef.current === task) otaInFlightRef.current = null;
    });
    otaInFlightRef.current = task;
    return task;
  }, [doRefreshOta]);

  refreshOtaRef.current = refreshOta;

  // 初始化：读取或生成合法的设备身份与用户选项
  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const rawCfg = await AsyncStorage.getItem(CFG_KEY);
        const rawOpt = await AsyncStorage.getItem(OPT_KEY);
        const rawMsg = await AsyncStorage.getItem(MSG_KEY);
        const rawDiag = await AsyncStorage.getItem(DIAG_KEY);
        const rawAec = await AsyncStorage.getItem(AEC_KEY);
        const old = rawCfg ? (JSON.parse(rawCfg) as XiaozhiConfig) : null;
        const next: XiaozhiConfig = {
          otaUrl: normalizeOtaUrl(old?.otaUrl || DEFAULT_OTA_URL),
          deviceId: normalizeDeviceId(old?.deviceId),
          clientId: old?.clientId && /^[0-9a-f-]{36}$/i.test(old.clientId) ? old.clientId : randomUuid(),
          token: old?.token || '',
        };
        if (JSON.stringify(next) !== JSON.stringify(old)) {
          await AsyncStorage.setItem(CFG_KEY, JSON.stringify(next));
        }
        const o: XiaozhiOptions = rawOpt
          ? { ...DEFAULT_OPTS, ...(JSON.parse(rawOpt) as Partial<XiaozhiOptions>) }
          : DEFAULT_OPTS;
        if (!alive) return;
        cfgRef.current = next;
        setCfg(next);
        optsRef.current = o;
        setMuted(o.muted);
        audio?.setMuted?.(o.muted);
        const saved = rawMsg ? (JSON.parse(rawMsg) as unknown) : null;
        if (Array.isArray(saved)) {
          setMessages(
            saved.filter((m): m is Message =>
              !!m && typeof m === 'object' &&
              ((m as Message).role === 'user' || (m as Message).role === 'luyao'),
            ).slice(-MAX_MESSAGES),
          );
        }
        if (rawDiag) {
          const savedDiag = JSON.parse(rawDiag) as unknown;
          if (Array.isArray(savedDiag)) {
            const lines = savedDiag.filter((x): x is string => typeof x === 'string').slice(-MAX_DIAG);
            diagRef.current = lines;
            setDiag(lines);
          }
        }
        const aec = rawAec === null ? true : rawAec === '1';
        aecRef.current = aec;
        setAecEnabled(aec);
        audio?.setAecEnabled?.(aec);
        setMessagesLoaded(true);
        setHydrated(true);
      } catch {
        const fallback = { ...DEFAULT_CFG, deviceId: randomMac(), clientId: randomUuid() };
        cfgRef.current = fallback;
        setCfg(fallback);
        if (alive) {
          setMessagesLoaded(true);
          setHydrated(true);
        }
      }
    })();
    return () => { alive = false; };
  }, [audio]);

  // 聊天记录落盘保存
  useEffect(() => {
    if (!messagesLoaded) return;
    void AsyncStorage.setItem(MSG_KEY, JSON.stringify(messages.slice(-MAX_MESSAGES)));
  }, [messages, messagesLoaded]);

  // 开箱即用：进入页面自动请求 OTA / 连接
  useEffect(() => {
    if (!hydrated || !supported || bootRef.current) return;
    bootRef.current = true;
    void refreshOta();
  }, [hydrated, supported, refreshOta]);

  // 原生音频事件：上行 Opus 帧 + 电平统计
  useEffect(() => {
    if (!supported || !audio) return;
    const emitter = new NativeEventEmitter(audio);
    const frameSub = emitter.addListener('onFrame', (event: { data?: string }) => {
      if (!captureRef.current || !event?.data) return;
      lastFrameAtRef.current = Date.now();
      // 留一份本轮录音（最多 60 秒），会话无响应时换新会话重发
      if (opusBufferRef.current.length < 1050) opusBufferRef.current.push(event.data);
      transportRef.current?.pushOpusFrame(event.data);
    });
    const statSub = emitter.addListener('onAudioStat', (event: { avg?: number; peak?: number; frames?: number }) => {
      const avg = Number(event?.avg || 0);
      const peak = Number(event?.peak || 0);
      const frames = Number(event?.frames || 0);
      logDiag(peak > 0.01 ? '麦克风电平' : '麦克风近乎静音', `avg=${avg.toFixed(4)} peak=${peak.toFixed(4)} n=${frames}`);
    });
    return () => {
      frameSub.remove();
      statSub.remove();
    };
  }, [audio, logDiag, supported]);

  // 录音帧看门狗：只记录异常，不打断用户按住的手势
  useEffect(() => {
    if (!supported) return;
    const timer = setInterval(() => {
      if (!captureRef.current) return;
      if (Date.now() - lastFrameAtRef.current >= 3000) {
        logDiag('录音无音频帧');
        lastFrameAtRef.current = Date.now();
      }
    }, 1500);
    return () => clearInterval(timer);
  }, [logDiag, supported]);

  // 切后台自动取消本次录音，回到前台只恢复连接（不主动开麦）
  useEffect(() => {
    const sub = AppState.addEventListener('change', (next) => {
      if (next === 'background') {
        if (captureRef.current || capturePromiseRef.current) finishRecordingRef.current(true);
        audio?.stopPlayback?.();
        return;
      }
      if (next !== 'active') return;
      const transport = transportRef.current;
      if (!transport || !transport.isOpen()) {
        clearAutoReconnect();
        reconnectCountRef.current = 0;
        logDiag('回到前台 · 恢复连接');
        if (phaseRef.current !== 'connecting' && !otaInFlightRef.current) {
          void refreshOtaRef.current();
        }
      }
    });
    return () => sub.remove();
  }, [audio, clearAutoReconnect]);

  useEffect(() => () => {
    stopPolling();
    clearAutoReconnect();
    if (noticeTimer.current) clearTimeout(noticeTimer.current);
    transportRef.current?.close();
    transportRef.current = null;
    captureSeqRef.current += 1;
    capturePromiseRef.current = null;
    preparingRef.current = false;
    captureRef.current = false;
    audio?.stopCapture?.();
    audio?.stopPlayback?.();
  }, [audio, clearAutoReconnect, stopPolling]);

  const sendText = useCallback((raw: string) => {
    const text = raw.trim();
    if (!text) return;
    const transport = transportRef.current;
    if (!transport || !transport.isOpen()) {
      flash('还没连上路遥服务。');
      return;
    }
    audio?.stopPlayback?.();
    assistantTurnRef.current = null;
    pendingTextRef.current = text;
    setMessages((prev) => [...prev, { id: makeId(), role: 'user', text, at: Date.now() }]);
    transport.sendText(text);
    setPhase('thinking');
    setStatusText('正在识别…');
  }, [audio, flash]);

  const toggleMuted = useCallback(() => {
    const next = !optsRef.current.muted;
    if (next) audio?.stopPlayback?.();
    audio?.setMuted?.(next);
    persistOpts({ ...optsRef.current, muted: next });
  }, [audio, persistOpts]);

  const toggleAec = useCallback(() => {
    const next = !aecRef.current;
    aecRef.current = next;
    setAecEnabled(next);
    void AsyncStorage.setItem(AEC_KEY, next ? '1' : '0');
    audio?.setAecEnabled?.(next);
    logDiag(next ? '回声消除已开' : '回声消除已关 · 增强收音');
    if (captureRef.current) {
      captureSeqRef.current += 1;
      capturePromiseRef.current = null;
      captureRef.current = false;
      audio?.stopCapture?.();
    }
  }, [audio, logDiag]);

  const clearMessages = useCallback(() => {
    setMessages([]);
    void AsyncStorage.removeItem(MSG_KEY);
  }, []);

  const setOtaUrl = useCallback((url: string) => {
    macRetryRef.current = 0;
    persistCfg({ ...cfgRef.current, otaUrl: url });
  }, [persistCfg]);

  /** 切换 OTA / 服务器地址后立刻断开旧链路并重新获取配置 */
  const switchServer = useCallback((url: string) => {
    const next = normalizeOtaUrl(url);
    macRetryRef.current = 0;
    reconnectCountRef.current = 0;
    clearAutoReconnect();
    stopPolling();
    transportRef.current?.close();
    transportRef.current = null;
    captureSeqRef.current += 1;
    capturePromiseRef.current = null;
    preparingRef.current = false;
    if (captureRef.current) {
      captureRef.current = false;
      audio?.stopCapture?.();
    }
    audio?.stopPlayback?.();
    setConnected(false);
    setActivationCode(null);
    setOtaMessage('');
    persistCfg({ ...cfgRef.current, otaUrl: next });
    logDiag('切换服务器', next);
    setPhase('connecting');
    setStatusText('已切换服务器，正在重新获取配置…');
    setTimeout(() => { void refreshOtaRef.current(); }, 150);
  }, [audio, clearAutoReconnect, logDiag, persistCfg, stopPolling]);

  const resetIdentity = useCallback(() => {
    macRetryRef.current = 0;
    reconnectCountRef.current = 0;
    clearAutoReconnect();
    stopPolling();
    transportRef.current?.close();
    transportRef.current = null;
    captureSeqRef.current += 1;
    capturePromiseRef.current = null;
    preparingRef.current = false;
    if (captureRef.current) {
      captureRef.current = false;
      audio?.stopCapture?.();
    }
    audio?.stopPlayback?.();
    setConnected(false);
    setActivationCode(null);
    setOtaMessage('');
    persistCfg({
      ...cfgRef.current,
      deviceId: randomMac(),
      clientId: randomUuid(),
      token: '',
    });
    setPhase('idle');
    setStatusText('已换新设备身份，请重新绑定一次');
  }, [audio, clearAutoReconnect, persistCfg, stopPolling]);

  return {
    supported, hydrated, cfg, phase, statusText, messages, activationCode, otaMessage, notice,
    connected, muted, connectionKind, diag, aecEnabled,
    refreshOta, startRecording, finishRecording, sendText, flash,
    toggleMuted, setOtaUrl, switchServer, resetIdentity, clearMessages, clearDiag, copyDiag, toggleAec,
  };
}
