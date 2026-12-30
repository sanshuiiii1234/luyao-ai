import React, { createContext, useContext } from 'react';
import { Dimensions, NativeModules, StyleSheet } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';

export type ScreenShape = 'round' | 'square' | 'phone';
export type ShapeChoice = 'auto' | ScreenShape;

export interface DeviceInfo {
  isRound: boolean;
  isWatch: boolean;
  widthDp: number;
  heightDp: number;
  densityDpi: number;
}

export interface DisplayPrefs {
  /** 首次启动适配向导是否已完成 */
  initialized: boolean;
  /** 用户确认的屏幕形状；auto 表示跟随自动检测 */
  shape: ShapeChoice;
  /** 自动检测到的形状 */
  detected: ScreenShape;
  /** UI 大小 0.75 ~ 1.40 */
  uiScale: number;
  /** 显示密度（等效应用内 DPI）0.85 ~ 1.20 */
  densityScale: number;
  /** 字体大小 0.85 ~ 1.30 */
  fontScale: number;
  /** 圆屏边缘内收 dp */
  roundInset: number;
}

export const DEFAULT_DISPLAY_PREFS: DisplayPrefs = {
  initialized: false,
  shape: 'auto',
  detected: 'phone',
  uiScale: 1,
  densityScale: 1,
  fontScale: 1,
  roundInset: 22,
};

const STORAGE_KEY = 'luyao.displayPrefs.v1';
const SCALE_KEYS = new Set([
  'padding', 'paddingHorizontal', 'paddingVertical', 'paddingTop', 'paddingBottom', 'paddingLeft', 'paddingRight',
  'margin', 'marginHorizontal', 'marginVertical', 'marginTop', 'marginBottom', 'marginLeft', 'marginRight',
  'gap', 'rowGap', 'columnGap',
  'width', 'height', 'minWidth', 'maxWidth', 'minHeight', 'maxHeight',
  'borderRadius', 'borderTopLeftRadius', 'borderTopRightRadius', 'borderBottomLeftRadius', 'borderBottomRightRadius',
  'fontSize', 'lineHeight', 'letterSpacing',
  'top', 'left', 'right', 'bottom',
  'shadowRadius', 'textShadowRadius',
]);

const clamp = (v: unknown, min: number, max: number, fallback: number): number => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
};

const native = NativeModules.LuyaoDisplay as
  | { deviceInfo(): Promise<{ isRound: boolean; isWatch: boolean; widthDp: number; heightDp: number; densityDpi: number }> }
  | undefined;

/** 自动检测设备形态：优先原生 Configuration.isScreenRound / android.hardware.type.watch */
export async function detectDevice(): Promise<DeviceInfo> {
  if (native) {
    try {
      const d = await native.deviceInfo();
      const widthDp = Number(d.widthDp) || 0;
      const heightDp = Number(d.heightDp) || 0;
      let shape: ScreenShape = 'phone';
      if (d.isRound) shape = 'round';
      else if (d.isWatch || (widthDp > 0 && widthDp < 340 && heightDp < 480)) shape = 'square';
      return { isRound: !!d.isRound, isWatch: !!d.isWatch, widthDp, heightDp, densityDpi: Number(d.densityDpi) || 0 };
    } catch {
      // 回退尺寸判断
    }
  }
  const { width, height } = Dimensions.get('window');
  return {
    isRound: false,
    isWatch: false,
    widthDp: Math.round(width),
    heightDp: Math.round(height),
    densityDpi: 0,
  };
}

export function shapeOfDevice(d: DeviceInfo): ScreenShape {
  if (d.isRound) return 'round';
  if (d.isWatch || (d.widthDp > 0 && d.widthDp < 340 && d.heightDp < 480)) return 'square';
  return 'phone';
}

export function effectiveShape(prefs: DisplayPrefs): ScreenShape {
  return prefs.shape === 'auto' ? prefs.detected : prefs.shape;
}

/** UI 尺寸总缩放 = UI 大小 × 显示密度 */
export function sizeScaleOf(prefs: DisplayPrefs): number {
  return prefs.uiScale * prefs.densityScale;
}

/** 字体缩放 = 字体大小 × 显示密度 */
export function textScaleOf(prefs: DisplayPrefs): number {
  return prefs.fontScale * prefs.densityScale;
}

export function roundInsetOf(prefs: DisplayPrefs): number {
  return effectiveShape(prefs) === 'round' ? prefs.roundInset : 0;
}

export function isCompactShape(prefs: DisplayPrefs): boolean {
  return effectiveShape(prefs) !== 'phone';
}

export async function loadDisplayPrefs(): Promise<DisplayPrefs> {
  const d = await detectDevice();
  let saved: Partial<DisplayPrefs> = {};
  try {
    const raw = await AsyncStorage.getItem(STORAGE_KEY);
    if (raw) saved = JSON.parse(raw) as Partial<DisplayPrefs>;
  } catch {
    // 忽略存储异常
  }
  return {
    initialized: saved.initialized === true,
    shape: (['auto', 'round', 'square', 'phone'] as const).includes(saved.shape as ShapeChoice)
      ? saved.shape as ShapeChoice : 'auto',
    detected: shapeOfDevice(d),
    uiScale: clamp(saved.uiScale, 0.75, 1.4, 1),
    densityScale: clamp(saved.densityScale, 0.85, 1.2, 1),
    fontScale: clamp(saved.fontScale, 0.85, 1.3, 1),
    roundInset: clamp(saved.roundInset, 0, 48, 22),
  };
}

export async function saveDisplayPrefs(prefs: DisplayPrefs): Promise<void> {
  try {
    await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // 忽略存储异常
  }
}

function scaleValue(value: unknown, factor: number): unknown {
  if (Array.isArray(value)) return value.map((v) => scaleValue(v, factor));
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = SCALE_KEYS.has(k) && typeof v === 'number'
        ? Math.round(v * factor * 10) / 10
        : scaleValue(v, factor);
    }
    return out;
  }
  return value;
}

/** 把一套 StyleSheet 的所有尺寸按当前缩放系数生成新样式表（不修改原表） */
export function scaleStyles<T extends Record<string, any>>(styles: T, factor: number): T {
  if (Math.abs(factor - 1) < 0.001) return styles;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(styles)) {
    const flat = StyleSheet.flatten(v as any);
    out[k] = scaleValue(flat, factor);
  }
  return out as T;
}

export interface DisplayContextValue {
  prefs: DisplayPrefs;
  update: (patch: Partial<DisplayPrefs>) => void;
  sizeScale: number;
  textScale: number;
  shape: ScreenShape;
  roundInset: number;
  compact: boolean;
}

export const DisplayContext = createContext<DisplayContextValue>({
  prefs: DEFAULT_DISPLAY_PREFS,
  update: () => {},
  sizeScale: 1,
  textScale: 1,
  shape: 'phone',
  roundInset: 0,
  compact: false,
});

export const useDisplay = (): DisplayContextValue => useContext(DisplayContext);

/** 在当前 UI 缩放下使用一套样式 */
export function useScaledStyles<T extends Record<string, any>>(styles: T): T {
  const { sizeScale } = useDisplay();
  return React.useMemo(() => scaleStyles(styles, sizeScale), [styles, sizeScale]);
}
