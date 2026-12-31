import React, { useCallback, useRef, useState } from 'react';
import { ActivityIndicator, StyleSheet, TouchableOpacity, useWindowDimensions, View } from 'react-native';
import { Txt as Text } from './Txt';
import { CameraView, useCameraPermissions } from 'expo-camera';
import type { VisionInput } from '../types';
import type { Theme } from '../constants/theme';
import { useDisplay, useScaledStyles } from '../constants/display';

interface Props {
  theme: Theme;
  onCapture: (image: VisionInput) => void;
  onCancel: () => void;
  onError: (message: string) => void;
}

export function CameraSheet({ theme, onCapture, onCancel, onError }: Props) {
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

  const cameraRef = useRef<CameraView | null>(null);
  const capturingRef = useRef(false);
  const sizeTriedRef = useRef(false);

  // 相机就绪时挑一个够用又尽量小的拍照尺寸，避免上传几百万像素的大图。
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
          画面只会发送给你在设置里指定的视觉模型，不会上传到别处。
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
    setFacing((f) => (f === 'front' ? 'back' : 'front'));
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

      <Text style={[S.hint, { color: theme.faint }]}>
        按中间快门拍下一张画面，连同你的问题一起发给视觉模型，路遥会直接在聊天里回答你。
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
});
