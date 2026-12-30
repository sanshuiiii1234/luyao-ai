import { NativeEventEmitter } from 'react-native';
import type { MqttConfig, XiaozhiConfig, XiaozhiHandlers, XiaozhiPhase } from './xiaozhi';
import { XiaozhiSession, xiaozhiAudio, xiaozhiMqtt } from './xiaozhi';

export interface XiaozhiTransport {
  isOpen(): boolean;
  /** 确保音频通道可用；服务端已 goodbye 时按需重新 hello（最多等 timeoutMs） */
  ensureOpen(timeoutMs?: number): Promise<boolean>;
  /** 确保本轮用的是全新会话（每轮回复后重新 hello 换 session_id / UDP 密钥） */
  ensureFresh?(timeoutMs?: number): Promise<boolean>;
  startListen(mode: 'manual' | 'auto' | 'realtime'): void;
  stopListen(): void;
  sendText(text: string): void;
  abort(): void;
  pushOpusFrame(b64: string): void;
  close(): void;
}

function dispatchMessage(msg: Record<string, any>, h: XiaozhiHandlers): void {
  const type = msg.type;
  if (type === 'stt') {
    const text = String(msg.text || '').trim();
    if (text) h.onUserText(text);
    return;
  }
  if (type === 'tts') {
    if (msg.state === 'start') h.onTtsStart();
    else if (msg.state === 'sentence_start') {
      const text = String(msg.text || '').trim();
      if (text) h.onReplySentence(text);
    } else if (msg.state === 'stop') h.onTtsStop();
    return;
  }
  if (type === 'abort') {
    h.onState('idle' as XiaozhiPhase);
    return;
  }
  if (type === 'error') {
    h.onError(String(msg.message || '服务端返回错误'));
  }
}

/** 官方 MQTT + UDP 链路（协议 v3），控制面与音频面分离 */
export class XiaozhiMqttTransport implements XiaozhiTransport {
  private mqtt: any;
  private audio: any;
  private h: XiaozhiHandlers;
  private emitter: NativeEventEmitter;
  private subs: Array<{ remove(): void }> = [];
  private open = false;
  private everOpened = false;
  private sessionId = '';
  /** 等待通道就绪的回调（按下说话时可能撞上 goodbye 后的通道重建） */
  private readyWaiters: Array<(ok: boolean) => void> = [];
  /** 通道就绪后要立刻补发的 listen 模式（避免丢在通道关闭的空档里） */
  private pendingListen: 'manual' | 'auto' | 'realtime' | null = null;
  /** 对齐固件 OnIncomingAudio：只在 Speaking 态把下行音频压入解码队列 */
  private speaking = false;
  private ttsStartedAt = 0;
  private closed = false;
  /** 当前通道是否属于「还没被这一轮用掉」的新会话 */
  private fresh = false;
  private reopenTimer: ReturnType<typeof setTimeout> | null = null;
  private roundSeq = 0;

  constructor(cfg: XiaozhiConfig, mqtt: MqttConfig, handlers: XiaozhiHandlers) {
    this.mqtt = xiaozhiMqtt();
    this.audio = xiaozhiAudio();
    this.h = handlers;
    this.emitter = new NativeEventEmitter(this.mqtt);
    if (!this.mqtt) throw new Error('当前安装包不支持 MQTT 通道。');

    this.subs.push(
      this.emitter.addListener('onMqttReady', (e: { session_id?: string; sample_rate?: number }) => {
        const firstOpen = !this.everOpened;
        this.open = true;
        this.everOpened = true;
        this.fresh = true;
        if (this.reopenTimer) {
          clearTimeout(this.reopenTimer);
          this.reopenTimer = null;
        }
        this.sessionId = String(e?.session_id || '');
        if (e?.sample_rate && e.sample_rate !== 24000) {
          this.audio?.setPlaybackRate?.(e.sample_rate);
        }
        this.flushReady(true);
        // 通道重建（goodbye 后按需 hello）不乱动 UI 状态，交由上层按需补发 listen
        if (firstOpen) this.h.onOpen();
        else this.h.onChannelReady?.();
        if (this.pendingListen) {
          const mode = this.pendingListen;
          this.pendingListen = null;
          this.send({ type: 'listen', state: 'start', mode });
        }
      }),
      this.emitter.addListener('onMqttMessage', (e: { text?: string }) => {
        try {
          const msg = JSON.parse(String(e?.text || '')) as Record<string, any>;
          if (msg.type === 'tts') {
            if (msg.state === 'start') {
              this.speaking = true;
              this.ttsStartedAt = Date.now();
            } else if (msg.state === 'stop') {
              this.speaking = false;
              // 保留当前会话不重连，服务端会按同一 session 延续上下文记忆；
              // 仅当下一轮没有响应时才走 ensureFresh() 兜底换新会话
              this.fresh = false;
            }
          } else if (msg.type === 'abort') {
            this.speaking = false;
          }
          dispatchMessage(msg, this.h);
        } catch {
          // ignore non-json
        }
      }),
      this.emitter.addListener('onMqttAudio', (e: { data?: string }) => {
        // 固件 OnIncomingAudio：仅 Speaking 态入解码队列，容忍 250ms 早到/尾包
        if (!this.speaking && Date.now() - this.ttsStartedAt > 250) return;
        if (e?.data) this.audio?.playFrame?.(e.data);
      }),
      this.emitter.addListener('onMqttError', (e: { message?: string }) => {
        this.open = false;
        this.fresh = false;
        this.sessionId = '';
        this.pendingListen = null;
        this.flushReady(false);
        this.h.onError(String(e?.message || 'MQTT 连接失败'));
      }),
      this.emitter.addListener('onMqttSessionEnded', () => {
        this.open = false;
        this.fresh = false;
        this.sessionId = '';
        this.pendingListen = null;
        this.flushReady(false);
        this.h.onSessionEnded?.();
      }),
      this.emitter.addListener('onMqttDiag', (e: { tag?: string; detail?: string }) => {
        this.h.onDiag?.(String(e?.tag || ''), e?.detail ? String(e.detail) : undefined);
      }),
    );

    this.h.onState('connecting', '正在连接 MQTT 语音通道…');
    this.mqtt.connect(
      JSON.stringify({ ...mqtt, device_id: cfg.deviceId }),
    ).catch((err: unknown) => {
      this.h.onError(err instanceof Error ? err.message : 'MQTT 连接失败');
    });
  }

  private flushReady(ok: boolean): void {
    const waiters = this.readyWaiters;
    this.readyWaiters = [];
    waiters.forEach((fn) => {
      try {
        fn(ok);
      } catch {
        // ignore
      }
    });
  }

  isOpen(): boolean {
    return this.open;
  }

  ensureOpen(timeoutMs = 6000): Promise<boolean> {
    if (this.open) return Promise.resolve(true);
    if (this.closed) return Promise.resolve(false);
    return new Promise<boolean>((resolve) => {
      let done = false;
      let timer: ReturnType<typeof setTimeout> | null = null;
      const finish = (ok: boolean) => {
        if (done) return;
        done = true;
        if (timer) clearTimeout(timer);
        const i = this.readyWaiters.indexOf(finish);
        if (i >= 0) this.readyWaiters.splice(i, 1);
        resolve(ok);
      };
      this.readyWaiters.push(finish);
      timer = setTimeout(() => finish(false), timeoutMs);
      this.h.onDiag?.('请求打开语音通道');
      try {
        this.mqtt?.openAudioChannel?.();
      } catch {
        finish(false);
      }
    });
  }

  private send(payload: Record<string, unknown>): void {
    if (!this.open) return;
    const body = this.sessionId ? { session_id: this.sessionId, ...payload } : payload;
    this.mqtt?.sendMessage?.(JSON.stringify(body));
  }

  /** 强制向服务端重新 hello，等到新的 server hello 才返回 true */
  private openNewSession(timeoutMs = 6000): Promise<boolean> {
    if (this.closed) return Promise.resolve(false);
    if (this.reopenTimer) {
      clearTimeout(this.reopenTimer);
      this.reopenTimer = null;
    }
    return new Promise<boolean>((resolve) => {
      let done = false;
      let timer: ReturnType<typeof setTimeout> | null = null;
      const finish = (ok: boolean) => {
        if (done) return;
        done = true;
        if (timer) clearTimeout(timer);
        const i = this.readyWaiters.indexOf(finish);
        if (i >= 0) this.readyWaiters.splice(i, 1);
        resolve(ok);
      };
      this.readyWaiters.push(finish);
      timer = setTimeout(() => finish(false), timeoutMs);
      this.h.onDiag?.('请求新会话通道');
      try {
        if (typeof this.mqtt?.reopenAudioChannel === 'function') this.mqtt.reopenAudioChannel();
        else this.mqtt?.openAudioChannel?.();
      } catch {
        finish(false);
      }
    });
  }

  /** 兜底：强制换一个全新会话（旧 session 被服务端静默作废时用） */
  ensureFresh(timeoutMs = 6000): Promise<boolean> {
    if (this.open && this.fresh) return Promise.resolve(true);
    this.roundSeq += 1;
    return this.openNewSession(timeoutMs);
  }

  startListen(mode: 'manual' | 'auto' | 'realtime'): void {
    this.roundSeq += 1;
    if (this.reopenTimer) {
      clearTimeout(this.reopenTimer);
      this.reopenTimer = null;
    }
    if (this.open) {
      this.pendingListen = null;
      this.send({ type: 'listen', state: 'start', mode });
      return;
    }
    // 通道恰好在重建：记下意图，等 server hello 后自动补发
    this.pendingListen = mode;
    void this.openNewSession(6000).then((ok) => {
      if (!ok && this.pendingListen === mode) this.pendingListen = null;
    });
  }

  stopListen(): void {
    this.pendingListen = null;
    if (this.open) this.send({ type: 'listen', state: 'stop' });
  }

  sendText(text: string): void {
    if (this.open) {
      this.mqtt?.sendText?.(text);
      return;
    }
    void this.ensureOpen(6000).then((ok) => {
      if (ok) this.mqtt?.sendText?.(text);
    });
  }

  abort(): void {
    this.pendingListen = null;
    if (this.open) this.send({ type: 'abort', reason: 'wake_word_detected' });
  }

  pushOpusFrame(b64: string): void {
    if (this.open) this.mqtt?.sendAudio?.(b64);
  }

  close(): void {
    this.closed = true;
    this.open = false;
    this.fresh = false;
    this.sessionId = '';
    this.pendingListen = null;
    if (this.reopenTimer) {
      clearTimeout(this.reopenTimer);
      this.reopenTimer = null;
    }
    this.flushReady(false);
    this.subs.forEach((s) => s.remove());
    this.subs = [];
    try {
      this.mqtt?.disconnect?.();
    } catch {
      // ignore
    }
  }
}

export function createXiaozhiTransport(
  cfg: XiaozhiConfig,
  handlers: XiaozhiHandlers,
  ota: {
    wsUrl?: string;
    wsVersion?: number;
    mqtt?: MqttConfig;
    token?: string;
  },
): XiaozhiTransport {
  if (ota.mqtt && xiaozhiMqtt()) {
    return new XiaozhiMqttTransport(cfg, ota.mqtt, handlers);
  }
  if (ota.wsUrl) {
    const session = new XiaozhiSession(cfg, ota.wsUrl, handlers, ota.wsVersion || 1);
    session.connect();
    return session;
  }
  throw new Error('OTA 没有下发 WebSocket 或 MQTT 连接配置。');
}
