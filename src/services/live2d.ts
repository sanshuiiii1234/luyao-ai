import AsyncStorage from '@react-native-async-storage/async-storage';
import { NativeModules, Platform } from 'react-native';

/** 已导入的 Live2D 模型（文件保存在应用私有目录 live2d/model/ 下） */
export interface Live2dInfo {
  /** .model3.json 的绝对路径；内置模型则为相对 assets/live2d/index.html 的路径 */
  path: string;
  name: string;
  summary: string;
  importedAt: number;
  /** 是否为 APK 内置模型 */
  builtin?: boolean;
}

/** APK 内置 Live2D 模型（小桃，Cubism 4，口型绑定 ParamMouthOpenY） */
export const BUILTIN_LIVE2D_MODEL: Live2dInfo = {
  path: 'model/XiaoTao.model3.json',
  name: '小桃',
  summary: '内置 Live2D · 贴图 1 张 · 表情 4 个',
  importedAt: 0,
  builtin: true,
};

type NativeResult = { path: string; name: string; summary: string } | null;

type NativeLive2d = {
  pickZip: () => Promise<NativeResult>;
  pickFolder: () => Promise<NativeResult>;
  statModel: (path: string) => Promise<boolean>;
  clearModel: () => Promise<boolean>;
};

const KEY = 'luyao.live2dModel.v1';
const MODE_KEY = 'luyao.liveMode.v1';
const BUILTIN_OFF_KEY = 'luyao.live2dBuiltinOff.v1';

function native(): NativeLive2d | null {
  if (Platform.OS !== 'android') return null;
  const mod = (NativeModules as unknown as Record<string, unknown>).LuyaoLive2d as NativeLive2d | undefined;
  return mod ?? null;
}

/** 只有 Android 安装版带原生导入模块 */
export function isLive2dSupported(): boolean {
  return native() !== null;
}

/** 绝对路径 → file:// URL：逐段编码，中文与空格都能被 WebView 里的 XHR 正确读取 */
export function live2dFileUrl(absPath: string): string {
  return 'file://' + absPath.split('/').map((seg) => encodeURIComponent(seg)).join('/');
}

/** 模型地址：内置模型用相对 assets/live2d/index.html 的路径，用户导入模型用绝对 file:// URL */
export function live2dModelUrl(info: Live2dInfo): string {
  return info.builtin ? info.path : live2dFileUrl(info.path);
}

export async function loadLive2dInfo(): Promise<Live2dInfo | null> {
  try {
    const raw = await AsyncStorage.getItem(KEY);
    if (raw) {
      const info = JSON.parse(raw) as Live2dInfo;
      if (info && info.path && !info.builtin) {
        const mod = native();
        if (mod) {
          const ok = await mod.statModel(info.path);
          if (ok) return info;
          await AsyncStorage.removeItem(KEY).catch(() => {});
        }
      }
    }
    const off = await AsyncStorage.getItem(BUILTIN_OFF_KEY);
    if (off === '1') return null;
    if (!native()) return null;
    return BUILTIN_LIVE2D_MODEL;
  } catch {
    return null;
  }
}

async function importVia(kind: 'zip' | 'folder'): Promise<Live2dInfo | null> {
  const mod = native();
  if (!mod) throw new Error('Live2D 模型只支持 Android 安装版。');
  const picked = kind === 'zip' ? await mod.pickZip() : await mod.pickFolder();
  if (!picked) return null;
  const info: Live2dInfo = {
    path: picked.path,
    name: picked.name || 'Live2D',
    summary: picked.summary || '',
    importedAt: Date.now(),
  };
  await AsyncStorage.setItem(KEY, JSON.stringify(info));
  await AsyncStorage.removeItem(BUILTIN_OFF_KEY).catch(() => {});
  return info;
}

/** 选一个 zip 模型包导入并替换旧模型；用户取消返回 null */
export function importLive2dZip(): Promise<Live2dInfo | null> {
  return importVia('zip');
}

/** 直接选模型文件夹导入并替换旧模型；用户取消返回 null */
export function importLive2dFolder(): Promise<Live2dInfo | null> {
  return importVia('folder');
}

export async function clearLive2dModel(): Promise<void> {
  try {
    await AsyncStorage.removeItem(KEY);
    await AsyncStorage.setItem(BUILTIN_OFF_KEY, '1');
  } catch {
    // 忽略
  }
  const mod = native();
  if (mod) {
    try {
      await mod.clearModel();
    } catch {
      // 忽略清理失败
    }
  }
}

export async function loadLiveMode(): Promise<'live2d' | 'image' | null> {
  try {
    const v = await AsyncStorage.getItem(MODE_KEY);
    return v === 'live2d' || v === 'image' ? v : null;
  } catch {
    return null;
  }
}

export async function saveLiveMode(mode: 'live2d' | 'image'): Promise<void> {
  try {
    await AsyncStorage.setItem(MODE_KEY, mode);
  } catch {
    // 忽略
  }
}
