import AsyncStorage from '@react-native-async-storage/async-storage';
import { Directory, File, Paths } from 'expo-file-system';

const KEY = 'luyao.liveAvatar.v1';
const DIR_NAME = 'live-avatar';

function avatarDir(): Directory {
  const dir = new Directory(Paths.document, DIR_NAME);
  if (!dir.exists) dir.create({ intermediates: true, idempotent: true });
  return dir;
}

/** 读取已保存的自定义 Live 形象；文件被清理或丢失时返回 null，界面自动回到默认形象 */
export async function loadLiveAvatar(): Promise<string | null> {
  try {
    const uri = await AsyncStorage.getItem(KEY);
    if (!uri) return null;
    const file = new File(uri);
    return file.exists ? file.uri : null;
  } catch {
    return null;
  }
}

/**
 * 打开系统文件选择器挑一张图片作为 Live 形象，
 * 复制进应用私有目录长期保存（选图返回的是临时缓存，重启后会被清掉）。
 */
export async function pickLiveAvatar(): Promise<string | null> {
  const res = await File.pickFileAsync({ mimeTypes: ['image/*'] });
  if (res.canceled || !res.result) return null;
  const picked = res.result;
  const ext = (picked.extension || 'png').replace(/^\./, '').toLowerCase() || 'png';
  const dir = avatarDir();
  const dest = new File(dir, `avatar-${Date.now()}.${ext}`);
  await picked.copy(dest, { overwrite: true });
  // 只保留最新一张，避免越存越多
  try {
    for (const entry of dir.list()) {
      if (entry instanceof File && entry.uri !== dest.uri) entry.delete();
    }
  } catch {
    // 清理旧文件失败不影响使用
  }
  await AsyncStorage.setItem(KEY, dest.uri);
  return dest.uri;
}

/** 自定义 Live 形象（以 base64 随备份文件迁移） */
export interface LiveAvatarBackup {
  ext: string;
  base64: string;
}

/** 导出当前自定义 Live 形象；没有自定义形象时返回 null */
export async function readLiveAvatarBackup(): Promise<LiveAvatarBackup | null> {
  try {
    const uri = await loadLiveAvatar();
    if (!uri) return null;
    const file = new File(uri);
    if (!file.exists) return null;
    const base64 = await file.base64();
    if (!base64) return null;
    const ext = (file.extension || 'png').replace(/^\./, '').toLowerCase() || 'png';
    return { ext, base64 };
  } catch {
    return null;
  }
}

/** 用备份里的形象替换当前自定义形象；备份里没有形象时清空 */
export async function restoreLiveAvatar(backup: LiveAvatarBackup | null): Promise<void> {
  if (!backup || typeof backup.base64 !== 'string' || !backup.base64) {
    await clearLiveAvatar();
    return;
  }
  try {
    const dir = avatarDir();
    for (const entry of dir.list()) {
      if (entry instanceof File) entry.delete();
    }
    const ext = String(backup.ext || 'png').replace(/[^a-z0-9]/gi, '').toLowerCase().slice(0, 8) || 'png';
    const dest = new File(dir, `avatar-restored-${Date.now()}.${ext}`);
    await dest.write(backup.base64, { encoding: 'base64' });
    await AsyncStorage.setItem(KEY, dest.uri);
  } catch {
    // 恢复形象失败不阻断其它数据的导入
  }
}

/** 恢复默认形象：忘掉记录并删掉保存的图片 */
export async function clearLiveAvatar(): Promise<void> {
  try {
    await AsyncStorage.removeItem(KEY);
  } catch {
    // 忽略
  }
  try {
    const dir = new Directory(Paths.document, DIR_NAME);
    if (dir.exists) {
      for (const entry of dir.list()) {
        if (entry instanceof File) entry.delete();
      }
    }
  } catch {
    // 忽略
  }
}
