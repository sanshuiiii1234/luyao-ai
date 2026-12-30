import React, { useMemo, useRef } from 'react';
import { PanResponder, StyleSheet, useWindowDimensions, View } from 'react-native';
import { Txt as Text } from './Txt';
import type { Theme } from '../constants/theme';
import { useScaledStyles } from '../constants/display';

interface Props {
  /** 当前颜色 HEX，如 #D64C77 */
  value: string;
  onChange: (hex: string) => void;
  theme?: Theme;
  height?: number;
}

const HUE_STEPS = 36;
const SV_GRADIENT_STEPS = 10;

export function hsvToRgb(h: number, s: number, v: number): [number, number, number] {
  const c = v * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = v - c;
  let r = 0, g = 0, b = 0;
  if (h < 60) { r = c; g = x; }
  else if (h < 120) { r = x; g = c; }
  else if (h < 180) { g = c; b = x; }
  else if (h < 240) { g = x; b = c; }
  else if (h < 300) { r = x; b = c; }
  else { r = c; b = x; }
  return [
    Math.round((r + m) * 255),
    Math.round((g + m) * 255),
    Math.round((b + m) * 255),
  ];
}

export function rgbToHex(rgb: [number, number, number]): string {
  return '#' + rgb.map((n) => ('0' + Math.max(0, Math.min(255, n)).toString(16)).slice(-2)).join('').toUpperCase();
}

export function hexToHsv(hex: string): [number, number, number] {
  let t = hex.replace('#', '');
  if (t.length === 3) t = t[0] + t[0] + t[1] + t[1] + t[2] + t[2];
  if (!/^[0-9A-Fa-f]{6}$/.test(t)) return [340, 0.6, 1];
  const r = parseInt(t.slice(0, 2), 16) / 255;
  const g = parseInt(t.slice(2, 4), 16) / 255;
  const b = parseInt(t.slice(4, 6), 16) / 255;
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
  let h = 0;
  if (d > 0) {
    if (mx === r) h = 60 * (((g - b) / d) % 6);
    else if (mx === g) h = 60 * ((b - r) / d + 2);
    else h = 60 * ((r - g) / d + 4);
    if (h < 0) h += 360;
  }
  return [h, mx === 0 ? 0 : d / mx, mx];
}

/**
 * 纯 React Native 调色盘（色相条 + 饱和度/明度面板），不依赖 WebView / Canvas，
 * 避免部分机型 WebView 白屏导致「调不出颜料盘」。
 */
export function ColorWheel({ value, onChange, theme, height }: Props) {
  const S = useScaledStyles(styles);
  const { width } = useWindowDimensions();
  const panelWidth = Math.min(280, Math.max(180, width - 72));
  const panelHeight = height ? Math.max(110, height - 96) : 140;
  const [h, s, v] = useMemo(() => hexToHsv(value), [value]);
  const hueColor = useMemo(() => rgbToHex(hsvToRgb(h, 1, 1)), [h]);
  const currentHex = useMemo(() => rgbToHex(hsvToRgb(h, s, v)), [h, s, v]);

  const svRef = useRef<any>(null);
  const hueRef = useRef<any>(null);
  const emit = (nextH: number, nextS: number, nextV: number) => {
    const hex = rgbToHex(hsvToRgb(nextH, nextS, nextV));
    if (hex.toUpperCase() !== value.toUpperCase()) onChange(hex);
  };

  const measure = (ref: React.RefObject<any>): [number, number] | null => {
    const node = ref.current;
    if (!node) return null;
    let result: [number, number] | null = null;
    node.measure((_x: number, _y: number, w: number, hh: number) => {
      if (w > 0 && hh > 0) result = [w, hh];
    });
    return result;
  };

  const svPan = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      onPanResponderGrant: (e) => {
        const size = measure(svRef);
        if (!size) return;
        const [w, hh] = size;
        const x = e.nativeEvent.locationX;
        const y = e.nativeEvent.locationY;
        emit(h, Math.max(0, Math.min(1, x / w)), Math.max(0, Math.min(1, 1 - y / hh)));
      },
      onPanResponderMove: (e) => {
        const size = measure(svRef);
        if (!size) return;
        const [w, hh] = size;
        emit(h, Math.max(0, Math.min(1, e.nativeEvent.locationX / w)), Math.max(0, Math.min(1, 1 - e.nativeEvent.locationY / hh)));
      },
    }),
  ).current;

  const huePan = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      onPanResponderGrant: (e) => {
        const size = measure(hueRef);
        if (!size) return;
        emit((e.nativeEvent.locationX / size[0]) * 360, s, v);
      },
      onPanResponderMove: (e) => {
        const size = measure(hueRef);
        if (!size) return;
        emit((e.nativeEvent.locationX / size[0]) * 360, s, v);
      },
    }),
  ).current;

  const hueBlocks = useMemo(
    () => Array.from({ length: HUE_STEPS }, (_, i) => rgbToHex(hsvToRgb(i * (360 / HUE_STEPS), 1, 1))),
    [],
  );

  return (
    <View style={[S.wrap, { width: panelWidth }]}>
      <View
        ref={svRef}
        {...svPan.panHandlers}
        style={[S.svPanel, { width: panelWidth, height: panelHeight, backgroundColor: hueColor }]}
      >
        {Array.from({ length: SV_GRADIENT_STEPS }, (_, i) => (
          <View
            key={`w${i}`}
            pointerEvents="none"
            style={{
              position: 'absolute', left: `${i * 10}%`, top: 0, bottom: 0, width: '10%',
              backgroundColor: `rgba(255,255,255,${(1 - i / SV_GRADIENT_STEPS).toFixed(2)})`,
            }}
          />
        ))}
        {Array.from({ length: SV_GRADIENT_STEPS }, (_, i) => (
          <View
            key={`b${i}`}
            pointerEvents="none"
            style={{
              position: 'absolute', left: 0, right: 0, top: `${i * 10}%`, height: '10%',
              backgroundColor: `rgba(0,0,0,${(i / SV_GRADIENT_STEPS).toFixed(2)})`,
            }}
          />
        ))}
        <View
          pointerEvents="none"
          style={{
            position: 'absolute',
            left: `${s * 100}%`, top: `${(1 - v) * 100}%`,
            width: 18, height: 18, borderRadius: 9, marginLeft: -9, marginTop: -9,
            borderWidth: 3, borderColor: '#FFFFFF', backgroundColor: currentHex,
            shadowColor: '#000000', shadowOpacity: 0.35, shadowRadius: 2,
          }}
        />
      </View>

      <View
        ref={hueRef}
        {...huePan.panHandlers}
        style={[S.hueBar, { width: panelWidth }]}
      >
        {hueBlocks.map((c, i) => (
          <View key={i} style={{ flex: 1, backgroundColor: c }} />
        ))}
        <View
          pointerEvents="none"
          style={{
            position: 'absolute', left: `${(h / 360) * 100}%`, top: -2, bottom: -2,
            width: 4, marginLeft: -2, backgroundColor: '#FFFFFF',
            borderWidth: 1, borderColor: 'rgba(0,0,0,0.45)', borderRadius: 2,
          }}
        />
      </View>

      <View style={S.previewRow}>
        <View style={[S.chip, { backgroundColor: currentHex }]} />
        <Text style={[S.hexText, { color: theme?.muted || '#8A6A75' }]}>{currentHex}</Text>
        <Text style={[S.hint, { color: theme?.faint || '#8A6A75' }]}>拖动选色</Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { alignSelf: 'center', alignItems: 'center' },
  svPanel: { borderRadius: 12, overflow: 'hidden', borderWidth: 1, borderColor: 'rgba(0,0,0,0.12)' },
  hueBar: { height: 22, borderRadius: 11, overflow: 'visible', flexDirection: 'row', marginTop: 10, borderWidth: 1, borderColor: 'rgba(0,0,0,0.12)' },
  previewRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 10, alignSelf: 'stretch' },
  chip: { width: 24, height: 24, borderRadius: 6, borderWidth: 1, borderColor: 'rgba(0,0,0,0.15)' },
  hexText: { fontSize: 12, fontWeight: '700', fontVariant: ['tabular-nums'] },
  hint: { fontSize: 10, marginLeft: 'auto' },
});
