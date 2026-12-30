import { NativeModules, Platform } from 'react-native';
import { fromByteArray, toByteArray } from 'base64-js';

/** 小智协议客户端侧实现（OTA v1 激活 / WebSocket v1-v3 / MQTT+UDP v3） */

export const DEFAULT_OTA_URL = 'https://api.tenclass.net/xiaozhi/ota/';
export const APP_VERSION = '0.37.2';
export const BOARD_TYPE = 'esp32-s3-box-3';
export const USER_AGENT = `${BOARD_TYPE}/2.5.2`;

export interface XiaozhiConfig {
  otaUrl: string;
  deviceId: string;
  clientId: string;
  token: string;
}

export interface MqttConfig {
  endpoint: string;
  client_id: string;
  username: string;
  password: string;
  publish_topic: string;
  subscribe_topic: string;
}

export type XiaozhiPhase = 'idle' | 'connecting' | 'listening' | 'thinking' | 'speaking' | 'error';

export interface OtaResult {
  activated: boolean;
  deviceId?: string;
  wsUrl?: string;
  wsVersion?: number;
  token?: string;
  code?: string;
  message?: string;
  challenge?: string;
  mqtt?: MqttConfig;
  needsMqtt?: boolean;
  raw?: unknown;
}

export interface XiaozhiHandlers {
  onOpen: () => void;
  onState: (phase: XiaozhiPhase, detail?: string) => void;
  onUserText: (text: string) => void;
  onReplySentence: (text: string) => void;
  onTtsStart: () => void;
  onTtsStop: () => void;
  onError: (message: string) => void;
  /** 服务端 hello 重建会话（goodbye → hello）后回调，由上层统一恢复拾音 */
  onChannelReady?: () => void;
  onSessionEnded?: () => void;
  /** 原生链路关键节点，便于定位连不上语音服务的原因 */
  onDiag?: (tag: string, detail?: string) => void;
}

export function xiaozhiAudio(): any {
  return (NativeModules as unknown as Record<string, unknown>).LuyaoAudio;
}

export function xiaozhiMqtt(): any {
  return (NativeModules as unknown as Record<string, unknown>).LuyaoMqtt;
}

export function isXiaozhiSupported(): boolean {
  return Platform.OS === 'android' && !!xiaozhiAudio();
}

export function randomUuid(): string {
  const hex = '0123456789abcdef';
  const b = Array.from({ length: 16 }, () => Math.floor(Math.random() * 256));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = (i: number) => b[i].toString(16).padStart(2, '0');
  return `${h(0)}${h(1)}${h(2)}${h(3)}-${h(4)}${h(5)}-${h(6)}${h(7)}-${h(8)}${h(9)}-${h(10)}${h(11)}${h(12)}${h(13)}${h(14)}${h(15)}`;
}

const HEX = '0123456789abcdef';
/** 每段必须正好两位小写十六进制，官方 OTA 会严格校验 MAC 格式 */
const MAC_RE = /^([0-9a-f]{2}:){5}[0-9a-f]{2}$/;

/**
 * 生成小智服务端认可的 MAC 形态设备 ID：
 * - 小写 16 进制、冒号分隔、6 组两位（官方按小写校验，非法或大写会返回 Invalid MAC address）
 * - 使用乐鑫 OUI（官方控制台只把厂商 OUI 识别为真实设备，02: 开头的本地管理地址拿不到激活码）
 */
export function randomMac(): string {
  const pick2 = () => HEX[Math.floor(Math.random() * 16)] + HEX[Math.floor(Math.random() * 16)];
  const oui = Math.random() > 0.5 ? ['3c', 'dc', '75'] : ['7c', 'df', 'a1'];
  return [...oui, pick2(), pick2(), pick2()].join(':');
}

/** 由非法输入确定性派生的合法 MAC，保证同一输入多次调用结果一致（不会导致 header/body 不一致） */
function deterministicMac(input: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < input.length; i += 1) {
    const c = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ (c + i), 0x85ebca6b) >>> 0;
  }
  const p = (n: number) => ((n >>> 8) & 0xff).toString(16).padStart(2, '0');
  return `7c:df:a1:${p(h1)}:${p(h1 >>> 8)}:${p(h2)}`;
}

/** 幂等规范化：合法 MAC 原样小写返回；非法输入映射到固定合法 MAC */
export function normalizeDeviceId(input?: string | null): string {
  const s = (input || '').trim().toLowerCase().replace(/[-_]/g, ':');
  return MAC_RE.test(s) ? s : deterministicMac(s || 'luyao-default');
}

export function isLegacyDeviceId(input?: string | null): boolean {
  return !!input && input !== normalizeDeviceId(input);
}

export function isValidMac(input?: string | null): boolean {
  return MAC_RE.test((input || '').trim().toLowerCase());
}

/** 规整 OTA 地址：允许填域名、域名/、.../xiaozhi/ota/ 三种写法 */
export function normalizeOtaUrl(input: string): string {
  let s = (input || '').trim() || DEFAULT_OTA_URL;
  if (!/^https?:\/\//i.test(s)) s = `https://${s}`;
  s = s.replace(/\/xiaozhi\/ota\/?$/i, '');
  if (!/\/$/.test(s)) s += '/';
  return `${s}xiaozhi/ota/`;
}

function otaHeaders(deviceId: string, clientId: string): Record<string, string> {
  return {
    'Content-Type': 'application/json',
    'Accept-Language': 'zh-CN',
    'Activation-Version': '1',
    'Device-Id': deviceId,
    'Client-Id': clientId,
    'User-Agent': USER_AGENT,
  };
}

function otaBody(deviceId: string, clientId: string): Record<string, unknown> {
  return {
    version: 2,
    language: 'zh-CN',
    flash_size: 16777216,
    minimum_free_heap_size: '65536',
    mac_address: deviceId,
    uuid: clientId,
    chip_model_name: 'esp32s3',
    application: { name: 'luyao-app', version: APP_VERSION },
    board: { type: BOARD_TYPE, name: BOARD_TYPE, mac: deviceId },
    protocol: {
      features: { mcp: false, aec: true, glyph_push: false, udp_probe: true },
    },
  };
}

function parseMqtt(value: unknown): MqttConfig | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const m = value as Record<string, unknown>;
  const endpoint = String(m.endpoint || '').trim();
  const clientId = String(m.client_id || '').trim();
  const username = String(m.username || '').trim();
  const password = String(m.password || '').trim();
  if (!endpoint || !clientId || !username || !password) return undefined;
  return {
    endpoint,
    client_id: clientId,
    username,
    password,
    publish_topic: String(m.publish_topic || 'device-server').trim(),
    subscribe_topic: String(m.subscribe_topic || '').trim().replace(/^null$/i, ''),
  };
}

export async function requestOta(cfg: XiaozhiConfig, timeoutMs = 15000): Promise<OtaResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const url = normalizeOtaUrl(cfg.otaUrl);
  // 一次请求只算一次设备身份，确保 header、mac_address、board.mac 完全一致
  const deviceId = normalizeDeviceId(cfg.deviceId);
  try {
    let res: Response;
    try {
      res = await fetch(url, {
        method: 'POST',
        headers: otaHeaders(deviceId, cfg.clientId),
        body: JSON.stringify(otaBody(deviceId, cfg.clientId)),
        signal: controller.signal,
      });
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') {
        throw new Error('OTA 请求超时，请检查网络与 OTA 地址。');
      }
      throw new Error('连不上 OTA 地址，请检查地址是否正确、手机是否能访问该服务器。');
    }
    const text = await res.text();
    if (!res.ok) {
      throw new Error(`OTA 服务返回 HTTP ${res.status}：${text.slice(0, 160)}`);
    }
    let data: Record<string, unknown>;
    try {
      data = JSON.parse(text) as Record<string, unknown>;
    } catch {
      throw new Error('OTA 返回的不是 JSON，地址可能填错了。');
    }

    const websocket = data.websocket as { url?: string; token?: string; version?: number } | undefined;
    const activation = data.activation as { code?: string; message?: string; challenge?: string } | undefined;
    const mqtt = parseMqtt(data.mqtt);

    const base: OtaResult = {
      activated: true,
      deviceId,
      mqtt,
      needsMqtt: !!mqtt,
      raw: data,
    };

    if (activation?.code) {
      return {
        ...base,
        activated: false,
        code: String(activation.code),
        challenge: activation.challenge ? String(activation.challenge) : undefined,
        message: activation.message || '请在小智控制台输入下方激活码完成绑定。',
      };
    }

    if (websocket?.url || mqtt) {
      return {
        ...base,
        wsUrl: websocket?.url,
        wsVersion: websocket?.version,
        token: websocket?.token || cfg.token || '',
      };
    }

    return {
      ...base,
      activated: false,
      message: '服务端没有返回激活码或连接地址，请检查 OTA 地址是否为 xiaozhi 协议的 OTA 接口。',
    };
  } finally {
    clearTimeout(timer);
  }
}

/** 轮询 POST /xiaozhi/ota/activate：200 已绑定 / 202 等待用户绑定（含 "Device activation timeout"） */
export async function pollActivation(
  cfg: XiaozhiConfig,
  timeoutMs = 20000,
): Promise<'bound' | 'pending' | 'expired'> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const url = `${normalizeOtaUrl(cfg.otaUrl)}activate`;
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: otaHeaders(normalizeDeviceId(cfg.deviceId), cfg.clientId),
      body: '{}',
      signal: controller.signal,
    });
    const text = await res.text();
    if (res.status === 200) return 'bound';
    // 官方在未绑定期间固定返回 202 {"message":"Device activation timeout"}，
    // 这只是长轮询等待超时，绝不是激活码过期；只有明确写 code/activation expired 才算过期。
    if (res.status === 202) return /(code|activation)\s+expired|已过期/i.test(text) ? 'expired' : 'pending';
    throw new Error(`激活查询返回 HTTP ${res.status}：${text.slice(0, 100)}`);
  } finally {
    clearTimeout(timer);
  }
}

export function normalizeWsUrl(input: string): string {
  const s = input.trim();
  if (/^wss?:\/\//i.test(s)) return s;
  if (/^https:\/\//i.test(s)) return s.replace(/^https:/i, 'wss:');
  if (/^http:\/\//i.test(s)) return s.replace(/^http:/i, 'ws:');
  return s;
}

function bytesToBase64(bytes: Uint8Array): string {
  return fromByteArray(bytes);
}

function base64ToBytes(b64: string): Uint8Array {
  return toByteArray(b64);
}

export class XiaozhiSession {
  private ws: any = null;
  private cfg: XiaozhiConfig;
  private wsUrl: string;
  private h: XiaozhiHandlers;
  private opened = false;
  private closedByUser = false;
  private sessionId = randomUuid();
  private version: number;
  private timestamp = 0;
  private speaking = false;
  private ttsStartedAt = 0;
  private audio = xiaozhiAudio();

  constructor(cfg: XiaozhiConfig, wsUrl: string, handlers: XiaozhiHandlers, version = 1) {
    this.cfg = cfg;
    this.wsUrl = normalizeWsUrl(wsUrl);
    this.h = handlers;
    this.version = version > 0 ? version : 1;
  }

  isOpen(): boolean {
    return this.opened;
  }

  ensureOpen(): Promise<boolean> {
    return Promise.resolve(this.opened);
  }

  connect(): void {
    this.closedByUser = false;
    this.h.onState('connecting', '正在连接小智服务器…');
    const token = (this.cfg.token || 'test-token').trim();
    const auth = /^Bearer\s/i.test(token) ? token : `Bearer ${token}`;
    try {
      const WSAny: any = WebSocket;
      this.ws = new WSAny(this.wsUrl, undefined, {
        headers: {
          Authorization: auth,
          'Protocol-Version': String(this.version),
          'Device-Id': normalizeDeviceId(this.cfg.deviceId),
          'Client-Id': this.cfg.clientId,
          'User-Agent': USER_AGENT,
        },
      });
    } catch (err) {
      this.h.onError(err instanceof Error ? err.message : '创建 WebSocket 失败');
      return;
    }

    this.ws.binaryType = 'arraybuffer';

    this.ws.onopen = () => {
      this.send({
        type: 'hello',
        version: this.version,
        transport: 'websocket',
        features: { aec: true, mcp: false, glyph_push: false },
        audio_params: { format: 'opus', sample_rate: 16000, channels: 1, frame_duration: 60 },
      });
    };

    this.ws.onmessage = (event: any) => {
      const data = event?.data;
      if (typeof data === 'string') {
        this.handleText(data);
        return;
      }
      if (data instanceof ArrayBuffer) {
        if (!this.speaking && Date.now() - this.ttsStartedAt > 250) return;
        const payload = this.decodeAudio(new Uint8Array(data));
        if (payload && payload.byteLength > 0) this.audio?.playFrame?.(bytesToBase64(payload));
        return;
      }
      if (data && typeof data.arrayBuffer === 'function') {
        data.arrayBuffer().then((buf: ArrayBuffer) => {
          if (!this.speaking && Date.now() - this.ttsStartedAt > 250) return;
          const payload = this.decodeAudio(new Uint8Array(buf));
          if (payload && payload.byteLength > 0) this.audio?.playFrame?.(bytesToBase64(payload));
        }).catch(() => undefined);
      }
    };

    this.ws.onerror = () => {
      if (this.closedByUser) return;
      this.h.onError('WebSocket 连接出错，请检查网络或服务器地址。');
    };

    this.ws.onclose = (event: any) => {
      this.opened = false;
      if (this.closedByUser) return;
      const code = event?.code;
      if (code === 1005) {
        this.h.onError('官方服务器已关闭 WebSocket 通道（1005）；正在改用 MQTT+UDP 链路，请稍候。');
      } else {
        this.h.onError(`连接已断开（code=${code ?? '未知'}），可点「重连」再试。`);
      }
    };
  }

  private decodeAudio(data: Uint8Array): Uint8Array | null {
    if (data.byteLength === 0) return null;
    if (this.version === 2) {
      if (data.byteLength < 16) return null;
      const size = ((data[12] << 24) | (data[13] << 16) | (data[14] << 8) | data[15]) >>> 0;
      if (data.byteLength < 16 + size) return null;
      return data.subarray(16, 16 + size);
    }
    if (this.version === 3) {
      if (data.byteLength < 4) return null;
      const size = (data[2] << 8) | data[3];
      if (data.byteLength < 4 + size) return null;
      return data.subarray(4, 4 + size);
    }
    return data;
  }

  private encodeAudio(opus: Uint8Array): Uint8Array {
    if (this.version === 2) {
      const out = new Uint8Array(16 + opus.byteLength);
      out[0] = 0; out[1] = 2;
      out[8] = (this.timestamp >>> 24) & 0xff;
      out[9] = (this.timestamp >>> 16) & 0xff;
      out[10] = (this.timestamp >>> 8) & 0xff;
      out[11] = this.timestamp & 0xff;
      const size = opus.byteLength;
      out[12] = (size >>> 24) & 0xff;
      out[13] = (size >>> 16) & 0xff;
      out[14] = (size >>> 8) & 0xff;
      out[15] = size & 0xff;
      out.set(opus, 16);
      this.timestamp += 960;
      return out;
    }
    if (this.version === 3) {
      const out = new Uint8Array(4 + opus.byteLength);
      const size = opus.byteLength;
      out[2] = (size >>> 8) & 0xff;
      out[3] = size & 0xff;
      out.set(opus, 4);
      return out;
    }
    return opus;
  }

  private handleText(raw: string): void {
    let msg: Record<string, any>;
    try {
      msg = JSON.parse(raw) as Record<string, any>;
    } catch {
      return;
    }
    const type = msg.type;
    if (type === 'hello') {
      this.opened = true;
      if (msg.session_id) this.sessionId = String(msg.session_id);
      if (typeof msg.version === 'number' && msg.version > 0) this.version = msg.version;
      this.h.onOpen();
      return;
    }
    if (type === 'stt') {
      const text = String(msg.text || '').trim();
      if (text) this.h.onUserText(text);
      return;
    }
    if (type === 'tts') {
      const state = msg.state;
      if (state === 'start') {
        this.speaking = true;
        this.ttsStartedAt = Date.now();
        this.h.onTtsStart();
      } else if (state === 'sentence_start') {
        const text = String(msg.text || '').trim();
        if (text) this.h.onReplySentence(text);
      } else if (state === 'stop') {
        this.speaking = false;
        this.h.onTtsStop();
      }
      return;
    }
    if (type === 'abort') {
      this.speaking = false;
      this.h.onState('idle');
      return;
    }
    if (type === 'error') {
      this.h.onError(String(msg.message || '服务端返回错误'));
    }
  }

  private send(payload: Record<string, unknown>): void {
    if (!this.ws) return;
    try {
      this.ws.send(JSON.stringify({ session_id: this.sessionId, ...payload }));
    } catch {
      // ignore
    }
  }

  startListen(mode: 'manual' | 'auto' | 'realtime'): void {
    this.send({ type: 'listen', state: 'start', mode });
  }

  stopListen(): void {
    this.send({ type: 'listen', state: 'stop' });
  }

  sendText(text: string): void {
    this.send({ type: 'listen', state: 'detect', text });
  }

  abort(): void {
    this.send({ type: 'abort', reason: 'wake_word_detected' });
  }

  pushOpusFrame(b64: string): void {
    if (!this.ws || !this.opened) return;
    try {
      const bytes = this.encodeAudio(base64ToBytes(b64));
      const copy = new Uint8Array(bytes.byteLength);
      copy.set(bytes);
      this.ws.send(copy.buffer);
    } catch {
      // ignore
    }
  }

  close(): void {
    this.closedByUser = true;
    this.opened = false;
    try {
      this.ws?.close();
    } catch {
      // ignore
    }
    this.ws = null;
  }
}
