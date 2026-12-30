import { useCallback, useEffect, useRef, useState } from 'react';
import { Platform } from 'react-native';
import { requestRecordingPermissionsAsync, setAudioModeAsync, useAudioStream } from 'expo-audio';
import type { AudioStreamBuffer } from 'expo-audio';
import { File, Paths } from 'expo-file-system';
import type { AgentConfig, DeviceState, VoiceConfig } from '../types';
import { transcribeAudio } from '../services/voice';

export type HandsFreePhase = 'off' | 'listening' | 'hearing' | 'processing' | 'waiting';

interface Params {
  enabled: boolean;
  voice: VoiceConfig;
  agent: AgentConfig;
  deviceState: DeviceState;
  busy: boolean;
  onTranscript: (text: string) => void;
  onError: (message: string) => void;
  onSpeechStart: () => void;
}

const TARGET_RATE = 16000;
const PRE_ROLL_MS = 420;
const MIN_SPEECH_MS = 380;
const MAX_SPEECH_MS = 16000;
const SILENCE_END_MS = 820;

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

/**
 * 免按键连续对话：持续从麦克风采集 PCM，在本地做能量检测（VAD）判断一句话的开始和结束，
 * 说话结束后把这段音频交给 ASR，再把识别到的文字送进普通对话流程。
 * 播放与思考期间不接收新语音（半双工），避免自己的声音被录进去；按键可随时打断。
 */
export function useHandsFree(params: Params) {
  const { enabled, deviceState, busy } = params;
  const [phase, setPhase] = useState<HandsFreePhase>('off');

  const phaseRef = useRef<HandsFreePhase>('off');
  const callbacksRef = useRef(params);
  callbacksRef.current = params;

  const chunksRef = useRef<Int16Array[]>([]);
  const speechSamplesRef = useRef(0);
  const silentSamplesRef = useRef(0);
  const preRef = useRef<Int16Array[]>([]);
  const preSamplesRef = useRef(0);
  const loudBuffersRef = useRef(0);
  const noiseRef = useRef(220);
  const rateRef = useRef(TARGET_RATE);
  const pendingReplyRef = useRef(false);
  const seenBusyRef = useRef(false);
  const finalizingRef = useRef(false);

  const setPhaseSafe = useCallback((next: HandsFreePhase) => {
    if (phaseRef.current === next) return;
    phaseRef.current = next;
    setPhase(next);
  }, []);

  const resetBuffers = useCallback(() => {
    chunksRef.current = [];
    speechSamplesRef.current = 0;
    silentSamplesRef.current = 0;
    preRef.current = [];
    preSamplesRef.current = 0;
    loudBuffersRef.current = 0;
  }, []);

  const trimPreRoll = useCallback(() => {
    const maxSamples = Math.round((rateRef.current * PRE_ROLL_MS) / 1000);
    while (preSamplesRef.current > maxSamples && preRef.current.length > 1) {
      const dropped = preRef.current.shift();
      if (dropped) preSamplesRef.current -= dropped.length;
    }
  }, []);

  const finalizeSpeech = useCallback(async () => {
    if (finalizingRef.current) return;
    finalizingRef.current = true;
    const chunks = chunksRef.current;
    const totalSamples = chunks.reduce((sum, c) => sum + c.length, 0);
    const sampleRate = rateRef.current;
    resetBuffers();
    setPhaseSafe('processing');

    try {
      if (totalSamples < (sampleRate * MIN_SPEECH_MS) / 1000) {
        setPhaseSafe('listening');
        return;
      }
      const wav = buildWav(chunks, sampleRate);
      const file = new File(Paths.cache, 'luyao-handsfree.wav');
      if (file.exists) file.delete();
      file.create();
      await file.write(wav);
      const text = await transcribeAudio({
        uri: file.uri,
        fileName: 'luyao-handsfree.wav',
        mimeType: 'audio/wav',
        voice: callbacksRef.current.voice,
        agent: callbacksRef.current.agent,
      });
      if (!text.trim()) {
        setPhaseSafe('listening');
        return;
      }
      pendingReplyRef.current = true;
      seenBusyRef.current = false;
      setPhaseSafe('waiting');
      callbacksRef.current.onTranscript(text.trim());
    } catch (err) {
      const message = err instanceof Error ? err.message : '语音识别失败';
      callbacksRef.current.onError(message);
      setPhaseSafe('listening');
    } finally {
      finalizingRef.current = false;
    }
  }, [resetBuffers, setPhaseSafe]);

  const handleBuffer = useCallback((buffer: AudioStreamBuffer) => {
    const current = phaseRef.current;
    if (current !== 'listening' && current !== 'hearing') return;
    if (!buffer?.data || buffer.data.byteLength < 2) return;

    const samples = new Int16Array(buffer.data);
    const sampleRate = buffer.sampleRate || TARGET_RATE;
    rateRef.current = sampleRate;

    let energy = 0;
    for (let i = 0; i < samples.length; i += 1) {
      const s = samples[i];
      energy += s * s;
    }
    const rms = Math.sqrt(energy / samples.length);
    const threshold = Math.max(430, noiseRef.current * 2.7);

    if (current === 'listening') {
      if (rms < threshold) {
        noiseRef.current = noiseRef.current * 0.92 + rms * 0.08;
        loudBuffersRef.current = 0;
        preRef.current.push(samples);
        preSamplesRef.current += samples.length;
        trimPreRoll();
        return;
      }
      loudBuffersRef.current += 1;
      preRef.current.push(samples);
      preSamplesRef.current += samples.length;
      trimPreRoll();
      if (loudBuffersRef.current < 2) return;

      // 连续两帧都超过阈值，认为开始说话：把预录的 0.4 秒也带上，避免吞掉第一个字。
      chunksRef.current = [...preRef.current];
      speechSamplesRef.current = preSamplesRef.current;
      silentSamplesRef.current = 0;
      loudBuffersRef.current = 0;
      preRef.current = [];
      preSamplesRef.current = 0;
      setPhaseSafe('hearing');
      callbacksRef.current.onSpeechStart();
      return;
    }

    // hearing：继续收集，直到静音足够长或达到上限
    chunksRef.current.push(samples);
    speechSamplesRef.current += samples.length;
    if (rms < threshold * 0.85) silentSamplesRef.current += samples.length;
    else silentSamplesRef.current = 0;

    const speechMs = (speechSamplesRef.current / sampleRate) * 1000;
    const silentMs = (silentSamplesRef.current / sampleRate) * 1000;
    if ((speechMs > MIN_SPEECH_MS && silentMs > SILENCE_END_MS) || speechMs > MAX_SPEECH_MS) {
      void finalizeSpeech();
    }
  }, [finalizeSpeech, setPhaseSafe, trimPreRoll]);

  const { stream } = useAudioStream({
    sampleRate: TARGET_RATE,
    channels: 1,
    encoding: 'int16',
    onBuffer: handleBuffer,
  });

  const streamRef = useRef(stream);
  streamRef.current = stream;

  // 开关切换：[开始 / 停止] 连续对话会话
  useEffect(() => {
    if (!enabled) {
      pendingReplyRef.current = false;
      resetBuffers();
      setPhaseSafe('off');
      const s = streamRef.current;
      if (s) {
        try {
          s.stop();
        } catch {
          // 已停止
        }
      }
      return;
    }

    if (Platform.OS === 'web' || !streamRef.current) {
      callbacksRef.current.onError('连续对话目前只支持安装版 App，网页端请用长按对讲。');
      setPhaseSafe('off');
      return;
    }

    let cancelled = false;
    (async () => {
      try {
        const perm = await requestRecordingPermissionsAsync();
        if (cancelled) return;
        if (!perm.granted) {
          callbacksRef.current.onError('需要麦克风权限才能开始连续对话。');
          setPhaseSafe('off');
          return;
        }
        await setAudioModeAsync({
          allowsRecording: true,
          playsInSilentMode: true,
          shouldRouteThroughEarpiece: false,
          interruptionMode: 'doNotMix',
        });
        if (cancelled) return;
        resetBuffers();
        noiseRef.current = 220;
        loudBuffersRef.current = 0;
        pendingReplyRef.current = false;
        seenBusyRef.current = false;
        // 如果开启时她正在说话/思考，先等这一轮结束再开始听
        if (callbacksRef.current.busy || callbacksRef.current.deviceState !== 'idle') {
          pendingReplyRef.current = true;
          seenBusyRef.current = true;
          setPhaseSafe('waiting');
        } else {
          setPhaseSafe('listening');
        }
        await streamRef.current?.start();
      } catch (err) {
        if (cancelled) return;
        callbacksRef.current.onError(
          err instanceof Error ? `无法开始连续对话：${err.message}` : '无法开始连续对话，请检查麦克风权限。',
        );
        setPhaseSafe('off');
      }
    })();

    return () => {
      cancelled = true;
      pendingReplyRef.current = false;
      resetBuffers();
      setPhaseSafe('off');
      const s = streamRef.current;
      if (s) {
        try {
          s.stop();
        } catch {
          // 已停止
        }
      }
    };
  }, [enabled, resetBuffers, setPhaseSafe]);

  // 等这一轮回复说完，再回到聆听
  useEffect(() => {
    if (!enabled) return;
    const current = phaseRef.current;
    if (current !== 'waiting' && current !== 'processing') return;

    if (busy || deviceState !== 'idle') seenBusyRef.current = true;

    // 识别失败 / 空文本时，phase 已被置回 listening，这里只处理等待回复后的恢复
    if (pendingReplyRef.current && seenBusyRef.current && !busy && deviceState === 'idle') {
      pendingReplyRef.current = false;
      seenBusyRef.current = false;
      resetBuffers();
      setPhaseSafe('listening');
    }
  }, [enabled, busy, deviceState, resetBuffers, setPhaseSafe]);

  return { phase, active: enabled && phase !== 'off' };
}
