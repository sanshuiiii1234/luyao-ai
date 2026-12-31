import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Animated, StyleSheet, Switch, TouchableOpacity, useWindowDimensions, View } from 'react-native';
import { Txt as Text } from './Txt';
import { CameraView, useCameraPermissions } from 'expo-camera';
import type { VisionInput } from '../types';
import type { Theme } from '../constants/theme';
import { useDisplay, useScaledStyles } from '../constants/display';

const LIVE_INTERVALS = [2000, 3000, 5000];
const CHANGE_THRESHOLD = 0.08;
const HEARTBEAT_MS = 20000;

interface Props {
  theme: Theme;
  liveAvailable: boolean;
  observe?: (image: VisionInput, previous: string) => Promise<string>;
  onRemember?: (text: string) => void;
  onCapture: (image: VisionInput) => void;
  onCancel: () => void;
  onError: (message: string) => void;
}

/** 对 base64 采样出一个粗签名，用来快速判断两帧是否发生了明显变化。 */
function frameSignature(base64: string): string {
  const samples = 256;
  const step = base64.length / samples;
  let out = '';
  for (let i = 0; i < samples; i += 1) {
    out += base64[Math.floor(i * step)] ?? '';
  }
  return out;
}

function changedRatio(a: string, b: string): number {
  if (!a || !b || a.length !== b.length) return 1;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) diff += 1;
  }
  return diff / a.length;
}

export function CameraSheet({
  theme,
  liveAvailable,
  observe,
  onRemember,
  onCapture,
  onCancel,
  onError,
}: Props) {
  const S = useScaledStyles(styles);
  const display = useDisplay();
  const { width: winW, height: winH } = useWindowDimensions();
  const [permission, requestPermission] = useCameraPermissions();

  // 取景框保持 3:4 竖幅（与相机 4:3 传感器一致），并按窗口大小自适应，避免预览被裁切或超出面板
  const sheetPadding = Math.round(40 * display.sizeScale);
  const maxPreviewW = Math.max(140, winW - sheetPadding);
  const maxPreviewH = Math.min(380 * display.sizeScale, Math.max(190, winH * 0.42));
  const previewHeight = Math.round(Math.max(160, Math.min(maxPreviewH, maxPreviewW / 0.75)));
  const previewWidth = Math.round(previewHeight * 0.75);
  const [facing, setFacing] = useState<'front' | 'back'>('front');
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [mountError, setMountError] = useState<string | null>(null);
  const [pictureSize, setPictureSize] = useState<string | undefined>(undefined);

  const [live, setLive] = useState(false);
  const [intervalMs, setIntervalMs] = useState(LIVE_INTERVALS[1]);
  const [changeOnly, setChangeOnly] = useState(true);
  const [caption, setCaption] = useState('');
  const [thinking, setThinking] = useState(false);
  const [liveError, setLiveError] = useState<string | null>(null);
  const [frames, setFrames] = useState(0);
  const [skipped, setSkipped] = useState(0);
  const [remembered, setRemembered] = useState(false);

  const cameraRef = useRef<CameraView | null>(null);
  const capturingRef = useRef(false);
  const captionRef = useRef('');
  const sizeTriedRef = useRef(false);
  const pulse = useRef(new Animated.Value(0.35)).current;

  // 相机就绪时挑一个够用又尽量小的拍照尺寸，避免每一帧都上传几百万像素。
  const handleCameraReady = useCallback(() => {
    setReady(true);
    if (sizeTriedRef.current) return;
    sizeTriedRef.current = true;
    const camera = cameraRef.current as unknown as {
      getAvailablePictureSizesAsync?: () => Promise<string[]>;
    } | null;
    if (!camera?.getAvailablePictureSizesAsync) return;
    camera
      .getAvailablePictureSizesAsync()
      .then((sizes) => {
        if (!Array.isArray(sizes) || sizes.length === 0) return;
        const parsed = sizes
          .map((size) => {
            const match = /^(\d+)\s*[xX]\s*(\d+)$/.exec(String(size).trim());
            if (!match) return null;
            const w = Number(match[1]);
            const h = Number(match[2]);
            if (!w || !h) return null;
            return { size: String(size), area: w * h, longest: Math.max(w, h) };
          })
          .filter((item): item is { size: string; area: number; longest: number } => item !== null)
          .sort((a, b) => a.area - b.area);
        if (parsed.length === 0) return;
        const pick =
          parsed.find((p) => p.longest >= 640 && p.longest <= 1280) ??
          parsed.find((p) => p.longest > 1280) ??
          parsed[0];
        setReady(false);
        setPictureSize(pick.size);
      })
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    if (!live) return;
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(pulse, { toValue: 1, duration: 700, useNativeDriver: true }),
        Animated.timing(pulse, { toValue: 0.3, duration: 700, useNativeDriver: true }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [live, pulse]);

  // 实时视觉主循环：取帧 → 本地粗判变化 → 需要时问一次 Agent → 更新字幕
  useEffect(() => {
    if (!live || !ready || !observe || mountError) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let inFlight = false;
    let lastSignature = '';
    let lastCaption = captionRef.current;
    let lastAskedAt = 0;

    const schedule = () => {
      if (cancelled) return;
      timer = setTimeout(() => {
        void tick();
      }, intervalMs);
    };

    const tick = async () => {
      if (cancelled) return;
      if (inFlight || capturingRef.current || !cameraRef.current) {
        schedule();
        return;
      }
      inFlight = true;
      try {
        capturingRef.current = true;
        const photo = await cameraRef.current.takePictureAsync({
          quality: 0.35,
          base64: true,
          shutterSound: false,
        });
        capturingRef.current = false;
        if (cancelled) return;
        if (!photo?.base64) return;

        setFrames((n) => n + 1);
        const signature = frameSignature(photo.base64);
        const now = Date.now();
        const changed = changedRatio(lastSignature, signature) > CHANGE_THRESHOLD;
        const heartbeat = lastAskedAt > 0 && now - lastAskedAt > HEARTBEAT_MS;

        if (changeOnly && lastAskedAt > 0 && !changed && !heartbeat) {
          setSkipped((n) => n + 1);
          return;
        }

        lastSignature = signature;
        lastAskedAt = now;
        setThinking(true);
        const text = await observe(
          { base64: photo.base64, mimeType: 'image/jpeg', uri: photo.uri },
          lastCaption,
        );
        if (cancelled) return;
        setLiveError(null);
        if (text) {
          lastCaption = text;
          captionRef.current = text;
          setCaption(text);
          setRemembered(false);
        }
      } catch (err) {
        capturingRef.current = false;
        if (!cancelled) setLiveError(err instanceof Error ? err.message : '实时识别失败。');
      } finally {
        inFlight = false;
        if (!cancelled) setThinking(false);
        schedule();
      }
    };

    void tick();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
      capturingRef.current = false;
    };
  }, [live, ready, facing, intervalMs, changeOnly, observe, mountError]);

  const toggleLive = useCallback(
    (next: boolean) => {
      if (next && !liveAvailable) {
        onError('实时看见需要先在「设置」里接入 Agent，并确认模型支持视觉。');
        return;
      }
      if (next) {
        setLiveError(null);
        setFrames(0);
        setSkipped(0);
      }
      setLive(next);
    },
    [liveAvailable, onError],
  );

  if (!permission) {
    return (
      <View style={S.center}>
        <ActivityIndicator color={theme.accent} />
        <Text style={[S.hint, { color: theme.muted }]}>正在检查摄像头权限…</Text>
      </View>
    );
  }

  if (!permission.granted) {
    return (
      <View style={S.center}>
        <Text style={[S.title, { color: theme.ink }]}>让她看见，需要摄像头权限</Text>
        <Text style={[S.hint, { color: theme.muted }]}>
          画面只会发送给你在设置里指定的 Agent，不会上传到别处；关闭实时看见或退出相机后立即停止取帧。
        </Text>
        <TouchableOpacity
          onPress={() => void requestPermission()}
          style={[S.primaryBtn, { backgroundColor: theme.accentSoft, borderColor: theme.accent }]}
        >
          <Text style={[S.primaryText, { color: theme.accent }]}>
            {permission.canAskAgain ? '允许使用摄像头' : '已拒绝，请到系统设置里开启'}
          </Text>
        </TouchableOpacity>
      </View>
    );
  }

  const takePicture = async () => {
    if (!cameraRef.current || busy || capturingRef.current) return;
    setBusy(true);
    try {
      capturingRef.current = true;
      const photo = await cameraRef.current.takePictureAsync({ quality: 0.45, base64: true });
      capturingRef.current = false;
      if (photo?.base64) {
        onCapture({ base64: photo.base64, mimeType: 'image/jpeg', uri: photo.uri });
      } else {
        onError('拍照没有返回图像数据，请重试。');
      }
    } catch {
      capturingRef.current = false;
      onError('拍照失败，请重试或切换镜头。');
    } finally {
      capturingRef.current = false;
      setBusy(false);
    }
  };

  const switchFacing = () => {
    setReady(false);
    setCaption('');
    captionRef.current = '';
    setRemembered(false);
    setFacing((f) => (f === 'front' ? 'back' : 'front'));
  };

  const rememberCaption = () => {
    if (!caption || !onRemember) return;
    onRemember(`摄像头看见：${caption}`);
    setRemembered(true);
  };

  return (
    <View>
      <View style={[S.previewWrap, { width: previewWidth, height: previewHeight, borderColor: theme.border, backgroundColor: '#0E120F' }]}>
        <CameraView
          ref={cameraRef}
          style={[S.preview, { borderRadius: S.previewWrap.borderRadius }]}
          facing={facing}
          ratio="4:3"
          animateShutter={false}
          pictureSize={pictureSize}
          onCameraReady={handleCameraReady}
          onMountError={(event) => setMountError(event?.message || '无法打开摄像头')}
        />

        {live ? (
          <View style={S.captionBox} pointerEvents="none">
            <View style={S.captionHead}>
              <Animated.View style={[S.liveDot, { backgroundColor: theme.accent, opacity: pulse }]} />
              <Text style={S.captionLabel}>
                {liveError ? '实时看见中断' : thinking ? '正在看…' : caption ? '路遥现在看到的' : '实时看见已开启'}
              </Text>
            </View>
            <Text style={S.captionText}>
              {liveError || caption || '把镜头对准你想让我看见的地方'}
            </Text>
          </View>
        ) : null}

        <View style={S.overlay} pointerEvents="none">
          <Text style={S.overlayText}>
            {mountError ? `摄像头不可用：${mountError}` : '把你想让她看见的东西对准画面'}
          </Text>
        </View>
      </View>

      <View style={S.controls}>
        <TouchableOpacity onPress={switchFacing} style={[S.sideBtn, { borderColor: theme.border }]}>
          <Text style={[S.sideText, { color: theme.muted }]}>
            {facing === 'front' ? '切到后摄' : '切到前摄'}
          </Text>
        </TouchableOpacity>

        <TouchableOpacity
          onPress={() => void takePicture()}
          disabled={!ready || busy || !!mountError}
          style={[S.shutter, { borderColor: theme.accent, opacity: !ready || busy || mountError ? 0.45 : 1 }]}
        >
          <View style={[S.shutterInner, { backgroundColor: theme.accent }]}>
            {busy ? <ActivityIndicator color="#FFFFFF" size="small" /> : null}
          </View>
        </TouchableOpacity>

        <TouchableOpacity onPress={onCancel} style={[S.sideBtn, { borderColor: theme.border }]}>
          <Text style={[S.sideText, { color: theme.muted }]}>取消</Text>
        </TouchableOpacity>
      </View>

      <View style={[S.liveCard, { borderColor: theme.border, backgroundColor: theme.accentSoft }]}>
        <View style={S.liveRow}>
          <View style={S.liveTitleWrap}>
            <Text style={[S.liveTitle, { color: theme.ink }]}>实时看见（让她一直看）</Text>
            <Text style={[S.liveSub, { color: theme.muted }]}>
              {liveAvailable
                ? '打开后每隔几秒自动看一眼；画面有变化时，路遥会说出她看到了什么，可一键记进长期记忆'
                : '需先在「设置」接入支持视觉的大模型'}
            </Text>
          </View>
          <Switch
            value={live}
            onValueChange={toggleLive}
            disabled={!liveAvailable || !!mountError}
            trackColor={{ false: theme.border, true: theme.accent }}
            thumbColor="#FFFFFF"
          />
        </View>

        {live ? (
          <>
            <View style={S.chipRow}>
              {LIVE_INTERVALS.map((ms) => {
                const active = intervalMs === ms;
                return (
                  <TouchableOpacity
                    key={ms}
                    onPress={() => setIntervalMs(ms)}
                    style={[
                      S.chip,
                      { borderColor: active ? theme.accent : theme.border, backgroundColor: active ? theme.device : 'transparent' },
                    ]}
                  >
                    <Text style={[S.chipText, { color: active ? theme.accent : theme.muted }]}>
                      每 {ms / 1000} 秒
                    </Text>
                  </TouchableOpacity>
                );
              })}
              <TouchableOpacity
                onPress={() => setChangeOnly((v) => !v)}
                style={[S.chip, { borderColor: changeOnly ? theme.accent : theme.border, backgroundColor: changeOnly ? theme.device : 'transparent' }]}
              >
                <Text style={[S.chipText, { color: changeOnly ? theme.accent : theme.muted }]}>
                  {changeOnly ? '仅变化时询问' : '每帧都询问'}
                </Text>
              </TouchableOpacity>
            </View>

            <View style={S.statsRow}>
              <Text style={[S.statsText, { color: theme.muted }]}>
                已看 {frames} 帧 · 画面未变跳过 {skipped} 次
              </Text>
              {caption && onRemember ? (
                <TouchableOpacity
                  onPress={rememberCaption}
                  style={[S.rememberBtn, { borderColor: theme.accent }]}
                >
                  <Text style={[S.rememberText, { color: theme.accent }]}>
                    {remembered ? '已记入记忆' : '记住此刻'}
                  </Text>
                </TouchableOpacity>
              ) : null}
            </View>
          </>
        ) : null}
      </View>

      <Text style={[S.hint, { color: theme.faint }]}>
        {live
          ? '实时看见相当于把摄像头当成路遥的眼睛：每隔几秒拍一张发给你配置的视觉模型，只有画面明显变化时才真正提问（省调用次数）；她的观察显示在取景框上方，点「记住此刻」才会写进长期记忆。关闭开关或离开此页立即停止。'
          : '两种用法：按中间快门＝拍一张单张问她「这是什么」；打开「实时看见」＝让她持续盯着画面，有变化就主动告诉你看到什么。'}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  center: { alignItems: 'center', paddingVertical: 26, paddingHorizontal: 8 },
  title: { fontSize: 15, fontWeight: '700', marginBottom: 8 },
  hint: { fontSize: 12, lineHeight: 18, textAlign: 'center', marginTop: 8 },
  primaryBtn: { marginTop: 18, borderRadius: 12, borderWidth: 1, paddingHorizontal: 18, paddingVertical: 11 },
  primaryText: { color: '#FFFFFF', fontSize: 13, fontWeight: '700' },
  previewWrap: { alignSelf: 'center', borderRadius: 16, borderWidth: 1, overflow: 'hidden' },
  preview: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, width: '100%', height: '100%', overflow: 'hidden' },
  captionBox: {
    position: 'absolute', left: 10, right: 10, top: 10,
    borderRadius: 12, paddingHorizontal: 11, paddingVertical: 8,
    backgroundColor: 'rgba(12,18,14,0.62)',
  },
  captionHead: { flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 3 },
  liveDot: { width: 7, height: 7, borderRadius: 4 },
  captionLabel: { color: '#CFE6D6', fontSize: 10, letterSpacing: 0.6 },
  captionText: { color: '#FFFFFF', fontSize: 14, lineHeight: 20, fontWeight: '600' },
  overlay: {
    position: 'absolute', left: 0, right: 0, bottom: 0,
    paddingVertical: 8, paddingHorizontal: 12, backgroundColor: 'rgba(0,0,0,0.36)',
  },
  overlayText: { color: '#FFFFFF', fontSize: 11, textAlign: 'center' },
  controls: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 14, paddingHorizontal: 6 },
  sideBtn: { borderWidth: 1, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 9 },
  sideText: { fontSize: 11, fontWeight: '600' },
  shutter: { width: 68, height: 68, borderRadius: 34, borderWidth: 2, alignItems: 'center', justifyContent: 'center' },
  shutterInner: { width: 50, height: 50, borderRadius: 25, alignItems: 'center', justifyContent: 'center' },
  liveCard: { marginTop: 16, borderRadius: 14, borderWidth: 1, paddingHorizontal: 12, paddingVertical: 10 },
  liveRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 },
  liveTitleWrap: { flex: 1 },
  liveTitle: { fontSize: 13, fontWeight: '700' },
  liveSub: { fontSize: 11, marginTop: 2, lineHeight: 16 },
  chipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 10 },
  chip: { borderWidth: 1, borderRadius: 9, paddingHorizontal: 9, paddingVertical: 5 },
  chipText: { fontSize: 11, fontWeight: '600' },
  statsRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 10, gap: 8 },
  statsText: { fontSize: 11, flex: 1 },
  rememberBtn: { borderWidth: 1, borderRadius: 9, paddingHorizontal: 9, paddingVertical: 5 },
  rememberText: { fontSize: 11, fontWeight: '600' },
});
