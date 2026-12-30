import { NativeModules } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { compareVersions } from './update';

interface NativeUpdateModule {
  fetchNotice(repo: string): Promise<string | null>;
}

const native = NativeModules.LuyaoUpdate as NativeUpdateModule | undefined;
const SEEN_KEY = 'luyao.seenNotices.v1';

export interface NoticeItem {
  id: string;
  title: string;
  body: string;
  /** 仅当当前版本低于此版本时显示；空 = 所有版本显示 */
  min_app_version?: string;
  /** none / update / link */
  action?: 'none' | 'update' | 'link';
  action_url?: string;
}

/** 拉取仓库根目录 notice.json；失败返回空列表，不打断启动 */
export async function fetchNotices(repo: string): Promise<NoticeItem[]> {
  if (!native) return [];
  try {
    const raw = await native.fetchNotice(repo);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as { notices?: NoticeItem[] } | NoticeItem[];
    const list = Array.isArray(parsed) ? parsed : parsed.notices;
    return Array.isArray(list) ? list.filter((n) => !!n && typeof n.id === 'string' && n.id.trim()) : [];
  } catch {
    return [];
  }
}

export async function getSeenNoticeIds(): Promise<Set<string>> {
  try {
    const raw = await AsyncStorage.getItem(SEEN_KEY);
    const arr: unknown = raw ? JSON.parse(raw) : [];
    return new Set(Array.isArray(arr) ? arr.filter((x): x is string => typeof x === 'string') : []);
  } catch {
    return new Set();
  }
}

export async function markNoticeSeen(id: string): Promise<void> {
  if (!id) return;
  try {
    const seen = await getSeenNoticeIds();
    seen.add(id);
    await AsyncStorage.setItem(SEEN_KEY, JSON.stringify([...seen]));
  } catch {
    // 存储失败则下次可能再弹一次，不影响主流程
  }
}

/** 与短剧屋一致：未读 + 版本门控（当前版本 < min_app_version），按 JSON 顺序取第一条 */
export function pickCurrentNotice(
  notices: NoticeItem[],
  currentVersion: string,
  seenIds: Set<string>,
): NoticeItem | null {
  return notices.find((n) => {
    if (!n.id || seenIds.has(n.id)) return false;
    const gate = (n.min_app_version || '').trim();
    if (!gate) return true;
    return compareVersions(gate, currentVersion) > 0;
  }) ?? null;
}
