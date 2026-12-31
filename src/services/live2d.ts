import AsyncStorage from '@react-native-async-storage/async-storage';
import { NativeModules, Platform } from 'react-native';
import { Directory, File, Paths } from 'expo-file-system';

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

/* ------------------------------------------------------------------ */
/* 备份：Live 模式、Live2D 模型信息与自定义模型文件（base64）            */
/* ------------------------------------------------------------------ */

export interface Live2dBackupFile {
  /** 相对模型目录的文件路径，如 XiaoTao.moc3 / textures/texture_00.png */
  path: string;
  base64: string;
}

export interface Live2dBackupModel {
  name: string;
  summary: string;
  importedAt: number;
  builtin: boolean;
  /** 自定义模型：.model3.json 相对模型目录的路径 */
  entry?: string;
}

export interface Live2dBackupState {
  mode: 'live2d' | 'image' | null;
  model: Live2dBackupModel | null;
  /** 用户是否主动关闭过内置模型 */
  builtinOff: boolean;
  files: Live2dBackupFile[];
}

function safeRelParts(rel: string): string[] | null {
  const parts = rel.replace(/\\/g, '/').split('/').filter((p) => p && p !== '.');
  if (parts.length === 0 || parts.some((p) => p === '..')) return null;
  return parts;
}

/** 读取当前 Live 模式与 Live2D 模型（自定义模型连同全部文件）用于备份 */
export async function readLive2dBackup(): Promise<Live2dBackupState> {
  const mode = await loadLiveMode();
  let builtinOff = false;
  try {
    builtinOff = (await AsyncStorage.getItem(BUILTIN_OFF_KEY)) === '1';
  } catch {
    // 忽略
  }

  let raw: Live2dInfo | null = null;
  try {
    const json = await AsyncStorage.getItem(KEY);
    if (json) {
      const info = JSON.parse(json) as Live2dInfo;
      if (info && info.path) raw = info;
    }
  } catch {
    // 忽略损坏记录
  }

  if (!raw) {
    const model: Live2dBackupModel | null = !builtinOff && native()
      ? { name: BUILTIN_LIVE2D_MODEL.name, summary: BUILTIN_LIVE2D_MODEL.summary, importedAt: 0, builtin: true }
      : null;
    return { mode, model, builtinOff, files: [] };
  }

  if (raw.builtin) {
    return {
      mode,
      model: { name: raw.name || BUILTIN_LIVE2D_MODEL.name, summary: raw.summary || '', importedAt: 0, builtin: true },
      builtinOff,
      files: [],
    };
  }

  const files: Live2dBackupFile[] = [];
  let entry = '';
  try {
    const idx = raw.path.lastIndexOf('/');
    const dirPath = idx > 0 ? raw.path.slice(0, idx) : '';
    if (dirPath) {
      entry = raw.path.slice(dirPath.length + 1);
      const dir = new Directory(live2dFileUrl(dirPath));
      if (dir.exists) {
        const walk = async (d: Directory, prefix: string): Promise<void> => {
          const items = d.list();
          for (const item of items) {
            const name = item.name;
            const rel = prefix ? `${prefix}/${name}` : name;
            if (item instanceof Directory) {
              await walk(item, rel);
            } else if (item instanceof File) {
              const base64 = await item.base64();
              if (base64) files.push({ path: rel, base64 });
            }
          }
        };
        await walk(dir, '');
      }
    }
  } catch {
    // 模型文件读取失败时只保留模型信息
  }
  files.sort((a, b) => a.path.localeCompare(b.path));
  return {
    mode,
    model: {
      name: raw.name || 'Live2D',
      summary: raw.summary || '',
      importedAt: Number.isFinite(raw.importedAt) ? raw.importedAt : 0,
      builtin: false,
      entry,
    },
    builtinOff,
    files,
  };
}

/** 把备份里的 Live 模式与 Live2D 模型完整还原到本机；state 为 null 时恢复默认状态 */
export async function restoreLive2dBackup(state: Live2dBackupState | null): Promise<void> {
  const mod = native();
  try {
    await AsyncStorage.removeItem(KEY);
    await AsyncStorage.removeItem(BUILTIN_OFF_KEY);
    await AsyncStorage.removeItem(MODE_KEY);
    if (mod) {
      try {
        await mod.clearModel();
      } catch {
        // 忽略原生清理失败
      }
    }
  } catch {
    // 忽略
  }
  if (!state) return;

  try {
    if (state.mode === 'live2d' || state.mode === 'image') {
      await AsyncStorage.setItem(MODE_KEY, state.mode);
    }

    const model = state.model;
    if (!model) {
      if (state.builtinOff) await AsyncStorage.setItem(BUILTIN_OFF_KEY, '1');
      return;
    }
    if (model.builtin) {
      // 内置模型：模型文件无需还原，清掉自定义目录后即可使用内置
      return;
    }

    const files = Array.isArray(state.files) ? state.files : [];
    const entryParts = typeof model.entry === 'string' ? safeRelParts(model.entry) : null;
    if (files.length === 0 || !entryParts) {
      // 没有可用的自定义模型文件时退回内置模型
      return;
    }

    const modelDir = new Directory(Paths.document, 'live2d', 'model');
    try {
      const root = new Directory(Paths.document, 'live2d');
      if (!root.exists) root.create({ intermediates: true, idempotent: true });
      if (modelDir.exists) modelDir.delete();
      modelDir.create({ intermediates: true, idempotent: true });
    } catch {
      // 目录创建失败则放弃还原自定义模型
      return;
    }

    let wrote = 0;
    for (const f of files) {
      if (!f || typeof f.path !== 'string' || typeof f.base64 !== 'string') continue;
      const parts = safeRelParts(f.path);
      if (!parts) continue;
      try {
        let dir = modelDir;
        for (let i = 0; i < parts.length - 1; i++) {
          const next = new Directory(dir, parts[i]);
          if (!next.exists) next.create({ intermediates: true, idempotent: true });
          dir = next;
        }
        const file = new File(dir, parts[parts.length - 1]);
        await file.write(f.base64, { encoding: 'base64' });
        wrote += 1;
      } catch {
        // 单个文件失败不影响其它文件
      }
    }

    const mainFile = new File(modelDir, ...entryParts);
    if (wrote === 0 || !mainFile.exists) return;
    const rawPath = decodeURIComponent(mainFile.uri.replace(/^file:\/\//, ''));
    const info: Live2dInfo = {
      path: rawPath,
      name: model.name || 'Live2D',
      summary: model.summary || '',
      importedAt: Number.isFinite(model.importedAt) && model.importedAt > 0 ? model.importedAt : Date.now(),
    };
    await AsyncStorage.setItem(KEY, JSON.stringify(info));
  } catch {
    // 忽略还原异常
  }
}
