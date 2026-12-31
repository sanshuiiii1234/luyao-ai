import React, { createContext, useContext } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { DARK, LIGHT, type Theme } from './theme';

export type FontChoice = 'default' | 'sans' | 'serif' | 'mono';
export type FontSizeChoice = 'small' | 'normal' | 'large';

export interface Appearance {
  font: FontChoice;
  fontSize: FontSizeChoice;
  /** 主色（按键 / 强调色），HEX，如 #D64C77 */
  accent: string;
  /** 底色（背景色），HEX，如 #FFEFF4 */
  bg: string;
  /** 顶栏色，HEX；留空表示由底色与主色自动派生 */
  header: string;
}

export const DEFAULT_APPEARANCE: Appearance = {
  font: 'default',
  fontSize: 'normal',
  accent: '#D64C77',
  bg: '#FFEFF4',
  header: '',
};

export const STORAGE_KEY = 'luyao.appearance.v1';

export const FONT_OPTIONS: { key: FontChoice; label: string; family?: string }[] = [
  { key: 'default', label: '系统默认' },
  { key: 'sans', label: '无衬线', family: 'sans-serif' },
  { key: 'serif', label: '衬线', family: 'serif' },
  { key: 'mono', label: '等宽', family: 'monospace' },
];

export const FONT_SIZE_OPTIONS: { key: FontSizeChoice; label: string; scale: number }[] = [
  { key: 'small', label: '小', scale: 0.9 },
  { key: 'normal', label: '标准', scale: 1 },
  { key: 'large', label: '大', scale: 1.15 },
];

export const ACCENT_PRESETS = [
  { label: '玫瑰粉', value: '#D64C77' },
  { label: '樱花粉', value: '#F06292' },
  { label: '紫藤', value: '#8E6FD8' },
  { label: '薄荷', value: '#3BAE8E' },
  { label: '晴蓝', value: '#3D8CE0' },
  { label: '暖橙', value: '#E8833A' },
  { label: '梅子', value: '#7A3B68' },
];

export const BG_PRESETS = [
  { label: '淡粉', value: '#FFEFF4' },
  { label: '奶白', value: '#FFF9F2' },
  { label: '浅紫', value: '#F4EEFF' },
  { label: '浅蓝', value: '#EEF6FF' },
  { label: '薄荷', value: '#EEF9F4' },
  { label: '浅灰', value: '#F4F4F6' },
  { label: '暗梅子', value: '#22141B' },
];

export const HEADER_PRESETS = [
  { label: '樱粉', value: '#FFD5E0' },
  { label: '奶白', value: '#FFF9F2' },
  { label: '淡紫', value: '#E9DFFF' },
  { label: '浅蓝', value: '#DCEEFF' },
  { label: '薄荷', value: '#DDF5EB' },
  { label: '暖杏', value: '#FFE8D6' },
  { label: '暗梅', value: '#4A2637' },
];

export function normalizeHex(raw: string, fallback: string): string {
  const s = raw.trim();
  if (/^#[0-9a-fA-F]{6}$/.test(s)) return s.toUpperCase();
  if (/^#[0-9a-fA-F]{3}$/.test(s)) {
    return ('#' + s[1] + s[1] + s[2] + s[2] + s[3] + s[3]).toUpperCase();
  }
  return fallback;
}

/** 可选 HEX：合法颜色返回大写 HEX，否则返回空串（表示自动派生） */
export function normalizeOptionalHex(raw: string): string {
  const s = raw.trim();
  if (/^#[0-9a-fA-F]{6}$/.test(s)) return s.toUpperCase();
  if (/^#[0-9a-fA-F]{3}$/.test(s)) {
    return ('#' + s[1] + s[1] + s[2] + s[2] + s[3] + s[3]).toUpperCase();
  }
  return '';
}

export function loadAppearance(): Promise<Appearance> {
  return AsyncStorage.getItem(STORAGE_KEY)
    .then((raw) => {
      if (!raw) return DEFAULT_APPEARANCE;
      const obj = JSON.parse(raw) as Partial<Appearance>;
      return {
        font: FONT_OPTIONS.some((f) => f.key === obj.font) ? obj.font! : DEFAULT_APPEARANCE.font,
        fontSize: FONT_SIZE_OPTIONS.some((f) => f.key === obj.fontSize) ? obj.fontSize! : DEFAULT_APPEARANCE.fontSize,
        accent: normalizeHex(String(obj.accent || ''), DEFAULT_APPEARANCE.accent),
        bg: normalizeHex(String(obj.bg || ''), DEFAULT_APPEARANCE.bg),
        header: normalizeOptionalHex(String(obj.header || '')),
      };
    })
    .catch(() => DEFAULT_APPEARANCE);
}

export function saveAppearance(a: Appearance): Promise<void> {
  return AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(a));
}

function parseHex(hex: string): [number, number, number] {
  const h = hex.replace('#', '');
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}

function mix(a: string, b: string, ratio: number): string {
  const x = parseHex(a);
  const y = parseHex(b);
  const out = x.map((v, i) => Math.round(v * (1 - ratio) + y[i] * ratio));
  return '#' + out.map((v) => Math.max(0, Math.min(255, v)).toString(16).padStart(2, '0')).join('').toUpperCase();
}

/** 计算相对亮度，用于判断深色背景 */
function luminance(hex: string): number {
  const [r, g, b] = parseHex(hex).map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function isDarkBg(bg: string): boolean {
  return luminance(bg) < 0.28;
}

/** 根据自选背景与按键色，派生出整套协调的主题色 */
export function buildTheme(a: Appearance): Theme {
  const dark = isDarkBg(a.bg);
  const base = dark ? DARK : LIGHT;
  const accent = normalizeHex(a.accent, DEFAULT_APPEARANCE.accent);
  const bg = normalizeHex(a.bg, DEFAULT_APPEARANCE.bg);
  const white = '#FFFFFF';
  const black = '#1A1015';
  // 顶栏色可独立指定，留空时按底色与主色自动派生；顶栏文字按顶栏自身明暗自适应。
  const header = normalizeOptionalHex(a.header) || mix(bg, accent, dark ? 0.16 : 0.11);
  const headerDark = luminance(header) < 0.30;
  const headerInk = headerDark ? mix(white, accent, 0.12) : mix(black, accent, 0.42);
  const headerMuted = headerDark ? 'rgba(255,255,255,0.72)' : 'rgba(92,58,72,0.72)';
  const headerSoft = headerDark ? 'rgba(255,255,255,0.12)' : 'rgba(255,255,255,0.58)';

  if (dark) {
    const accentSoft = mix(bg, accent, 0.26);
    return {
      ...base,
      bg,
      device: mix(bg, white, 0.05),
      screen: bg,
      surface: mix(bg, white, 0.08),
      header,
      headerInk,
      headerMuted,
      headerSoft,
      ink: '#FBEDF2',
      muted: mix(base.muted, accent, 0.12),
      border: mix(bg, accent, 0.24),
      userBubble: mix(accent, white, 0.28),
      userInk: mix(black, accent, 0.18),
      luyaoBubble: mix(bg, white, 0.11),
      accent,
      accentSoft,
      onAccent: luminance(accent) > 0.36 ? black : white,
      input: mix(bg, white, 0.09),
      ledRed: mix(accent, '#FF5C7F', 0.5),
    };
  }

  const accentSoft = mix(white, accent, 0.10);
  const userInk = headerInk;
  return {
    ...base,
    bg,
    device: white,
    // 页面/聊天区背景直接使用用户所选的底色，不再混入大量白色把底色冲淡
    screen: bg,
    surface: white,
    header,
    headerInk,
    headerMuted,
    headerSoft,
    ink: mix('#3D2A31', accent, 0.06),
    muted: mix('#8A6A75', accent, 0.08),
    faint: mix('#B79AA4', accent, 0.06),
    border: mix(bg, accent, 0.13),
    userBubble: header,
    userInk,
    luyaoBubble: white,
    accent,
    accentSoft,
    onAccent: white,
    input: mix(bg, accent, 0.04),
    ledRed: mix(accent, '#FF5C7F', 0.45),
  };
}

export function fontOf(a: Appearance): string | undefined {
  return FONT_OPTIONS.find((f) => f.key === a.font)?.family;
}

export function fontScaleOf(a: Appearance): number {
  return FONT_SIZE_OPTIONS.find((f) => f.key === a.fontSize)?.scale ?? 1;
}

interface FontContextValue {
  fontFamily?: string;
  fontScale: number;
}

export const FontContext = createContext<FontContextValue>({ fontFamily: undefined, fontScale: 1 });

export function useFont(): FontContextValue {
  return useContext(FontContext);
}
