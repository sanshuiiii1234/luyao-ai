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
