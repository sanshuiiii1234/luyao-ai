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
  /** 设备厂牌与型号，用于首次启动自动识别提示 */
  model: string;
}

export interface DisplayPrefs {
  /** 首次启动适配向导是否已完成 */
  initialized: boolean;
  /** 用户确认的屏幕形状；auto 表示跟随自动检测 */
  shape: ShapeChoice;
  /** 自动检测到的形状 */
  detected: ScreenShape;
  /** UI 大小 0.55 ~ 1.30，整体缩小以适配小屏/圆屏 */
  uiScale: number;
  /** 显示密度（等效应用内 DPI）0.75 ~ 1.20，与 UI 大小共同构成整体缩放 */
  densityScale: number;
  /** 字体大小 0.85 ~ 1.30 */
  fontScale: number;
  /** 圆屏边缘内收 dp */
  roundInset: number;
  /** 自动检测到的设备型号（仅用于向导展示） */
  deviceModel: string;
}

export const DEFAULT_DISPLAY_PREFS: DisplayPrefs = {
  initialized: false,
  shape: 'auto',
  detected: 'phone',
  uiScale: 1,
  densityScale: 1,
  fontScale: 1,
  roundInset: 22,
  deviceModel: '',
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
  | { deviceInfo(): Promise<{ isRound: boolean; isWatch: boolean; widthDp: number; heightDp: number; densityDpi: number; model?: string }> }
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
      return {
        isRound: !!d.isRound, isWatch: !!d.isWatch, widthDp, heightDp,
        densityDpi: Number(d.densityDpi) || 0, model: d.model || '',
      };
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
    model: '',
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

/** 按屏幕形态给出推荐的整体缩放（UI 大小 × 显示密度），首次启动自动套用 */
export function recommendedScaleFor(shape: ScreenShape): { uiScale: number; densityScale: number } {
  if (shape === 'round') return { uiScale: 0.74, densityScale: 0.84 };
  if (shape === 'square') return { uiScale: 0.8, densityScale: 0.88 };
  return { uiScale: 1, densityScale: 1 };
}

/** 整体缩放系数 = UI 大小 × 显示密度，同时作用于尺寸、间距与文字，用于整体缩小适配屏幕 */
export function sizeScaleOf(prefs: DisplayPrefs): number {
  return prefs.uiScale * prefs.densityScale;
}

/** 字体微调（仅作用于 Txt 文字，避免与整体缩放重复相乘） */
export function textScaleOf(prefs: DisplayPrefs): number {
  return prefs.fontScale;
}

/** 向导自身的可操作缩放：跟随整体缩小但不低于 0.75，保证滑块仍可操作 */
export function wizardScaleOf(sizeScale: number): number {
  return Math.max(0.75, Math.min(1, sizeScale));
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
  const detected = shapeOfDevice(d);
  const firstRun = saved.initialized !== true && saved.uiScale === undefined;
  // 首次运行按自动检测到的形态套用推荐整体缩放，避免内容溢出；已有用户保持原设置
  const rec = recommendedScaleFor(detected);
  const defaultUiScale = firstRun ? rec.uiScale : 1;
  const defaultDensityScale = firstRun ? rec.densityScale : 1;
  return {
    initialized: saved.initialized === true,
    shape: (['auto', 'round', 'square', 'phone'] as const).includes(saved.shape as ShapeChoice)
      ? saved.shape as ShapeChoice : 'auto',
    detected,
    uiScale: clamp(saved.uiScale, 0.55, 1.3, defaultUiScale),
    densityScale: clamp(saved.densityScale, 0.75, 1.2, defaultDensityScale),
    fontScale: clamp(saved.fontScale, 0.85, 1.3, 1),
    roundInset: clamp(saved.roundInset, 0, 48, detected === 'round' ? 22 : 12),
    deviceModel: typeof saved.deviceModel === 'string' && saved.deviceModel ? saved.deviceModel : d.model,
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

/** 在当前 UI 缩放下使用一套样式；可传入自定义系数（如向导自身的可操作缩放） */
export function useScaledStyles<T extends Record<string, any>>(styles: T, factorOverride?: number): T {
  const { sizeScale } = useDisplay();
  const factor = factorOverride ?? sizeScale;
  return React.useMemo(() => scaleStyles(styles, factor), [styles, factor]);
}
