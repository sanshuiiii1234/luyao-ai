import { NativeModules, Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { APP_VERSION, DEFAULT_UPDATE_REPO, UPDATE_CHECK_INTERVAL_MS } from '../constants/update';

interface NativeUpdateModule {
  appVersion(): Promise<string>;
  appVersionCode(): Promise<number>;
  checkUpdate(repo: string, includePrerelease: boolean): Promise<string>;
  fetchReleases(repo: string, limit: number): Promise<string>;
  /** 启动后台下载（前台服务 + 独立线程），立即返回；进度通过 getDownloadState 查询 */
  startDownload(apkUrl: string, expectedSize: number, preferredLabel: string, version: string): Promise<boolean>;
  getDownloadState(): Promise<DownloadState>;
  probeMirrors(apkUrl: string): Promise<string>;
  cancelDownload(): void;
  canInstallUnknownApps(): Promise<boolean>;
  openInstallSettings(): void;
  installApk(path: string): Promise<boolean>;
}

const native = NativeModules.LuyaoUpdate as NativeUpdateModule | undefined;

const LAST_CHECK_KEY = 'luyao.lastUpdateCheck.v1';
export const UPDATE_PROGRESS_EVENT = 'LuyaoUpdateProgress';

export interface ReleaseInfo {
  tag: string;
  version: string;
  title: string;
  body: string;
  htmlUrl: string;
  prerelease: boolean;
  publishedAt: string;
  apkName: string;
  apkUrl: string;
  apkSize: number;
}

export interface DownloadProgress {
  percent: number;
  bytes: number;
  total: number;
  speedBps: number;
  label: string;
  line: number;
}

export interface MirrorSpeed {
  label: string;
  url: string;
  speedBps: number;
}

/** 后台下载状态（原生侧持久保存，退出应用后仍可恢复） */
export interface DownloadState {
  status: 'idle' | 'running' | 'done' | 'error';
  percent: number;
  bytes: number;
  total: number;
  speedBps: number;
  label: string;
  line: number;
  filePath: string;
  error: string;
  version: string;
}

/** 测速候选镜像，返回按速度降序的线路列表 */
export async function probeMirrors(apkUrl: string): Promise<MirrorSpeed[]> {
  if (!native || !apkUrl) return [];
  try {
    const raw = await native.probeMirrors(apkUrl);
    const list = JSON.parse(raw) as MirrorSpeed[];
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

export const isUpdateSupported = (): boolean => Platform.OS === 'android' && !!native;

/** 读取安装包真实版本名（与 AndroidManifest / build.gradle 一致） */
export async function appVersionName(): Promise<string> {
  if (native) {
    try {
      const v = await native.appVersion();
      if (v) return v;
    } catch {
      // 回退常量
    }
  }
  return APP_VERSION;
}

/** 语义版本比较：2.10.10 > 2.10.9；无法解析返回 0 */
export function compareVersions(candidate: string, current: string): number {
  const parse = (v: string) => {
    const m = /(?:^|[^0-9])(\d+(?:\.\d+)+)/.exec(v.trim());
    if (!m) return null;
    const parts = m[1].split('.').map((p) => parseInt(p, 10));
    return parts.length ? parts : null;
  };
  const a = parse(candidate);
  const b = parse(current);
  if (!a || !b) return 0;
  const len = Math.max(a.length, b.length);
  for (let i = 0; i < len; i++) {
    const x = a[i] ?? 0;
    const y = b[i] ?? 0;
    if (x !== y) return x > y ? 1 : -1;
  }
  return 0;
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function formatSpeed(bps: number): string {
  if (!Number.isFinite(bps) || bps <= 0) return '—';
  return `${formatBytes(bps)}/s`;
}

/** 更新仓库固定为内置官方地址，不在应用内显示或允许修改 */
export async function getUpdateRepo(): Promise<string> {
  return DEFAULT_UPDATE_REPO.trim();
}

/** 距上次静默检查是否已超过 24 小时 */
export async function shouldSilentCheck(): Promise<boolean> {
  try {
    const raw = await AsyncStorage.getItem(LAST_CHECK_KEY);
    if (!raw) return true;
    const last = Number(raw);
    return !Number.isFinite(last) || Date.now() - last >= UPDATE_CHECK_INTERVAL_MS;
  } catch {
    return true;
  }
}

export async function markChecked(): Promise<void> {
  try {
    await AsyncStorage.setItem(LAST_CHECK_KEY, String(Date.now()));
  } catch {
    // ignore
  }
}

async function currentVersion(): Promise<string> {
  if (native) {
    try {
      const v = await native.appVersion();
      if (v) return v;
    } catch {
      // 回退常量
    }
  }
  const { APP_VERSION } = await import('../constants/update');
  return APP_VERSION;
}

/** 校验仓库格式并拉取最新 Release；不高于当前版本时返回 null */
export async function checkUpdate(includePrerelease = false, repoOverride?: string): Promise<ReleaseInfo | null> {
  if (!native) throw new Error('当前平台不支持应用内更新');
  const repo = (repoOverride || (await getUpdateRepo())).trim();
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)) {
    throw new Error('请先填写 GitHub 仓库地址（owner/repo）');
  }
  const raw = await native.checkUpdate(repo, includePrerelease);
  const info = JSON.parse(raw) as ReleaseInfo;
  const current = await currentVersion();
  if (!info.version || compareVersions(info.version, current) <= 0) return null;
  return info;
}

/** 获取在线更新日志列表（按发布时间倒序） */
export async function fetchReleaseLogs(limit = 15, repoOverride?: string): Promise<ReleaseInfo[]> {
  if (!native) return [];
  const repo = (repoOverride || (await getUpdateRepo())).trim();
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)) return [];
  const raw = await native.fetchReleases(repo, limit);
  const list = JSON.parse(raw) as ReleaseInfo[];
  return Array.isArray(list) ? list : [];
}

/** 启动后台下载：原生前台服务继续下载，退出应用/锁屏也不中断；返回后自行轮询 getDownloadState */
export async function startBackgroundDownload(
  info: Pick<ReleaseInfo, 'apkUrl' | 'apkSize' | 'version'>,
  preferredLabel: string = '',
): Promise<boolean> {
  if (!native) throw new Error('当前平台不支持应用内下载');
  if (!info.apkUrl) throw new Error('该版本未附带 APK 安装包');
  return await native.startDownload(info.apkUrl, info.apkSize || 0, preferredLabel || '', info.version || '');
}

/** 查询后台下载状态：重新进入更新页时恢复进度或「立即安装」 */
export async function getDownloadState(): Promise<DownloadState | null> {
  if (!native) return null;
  try {
    return await native.getDownloadState();
  } catch {
    return null;
  }
}

export function cancelDownload(): void {
  native?.cancelDownload();
}

export async function canInstallUnknownApps(): Promise<boolean> {
  if (!native) return false;
  try {
    return await native.canInstallUnknownApps();
  } catch {
    return false;
  }
}

export function openInstallSettings(): void {
  native?.openInstallSettings();
}

export async function installApk(path: string): Promise<void> {
  if (!native) throw new Error('当前平台不支持应用内安装');
  const allowed = await canInstallUnknownApps();
  if (!allowed) {
    const err = new Error('需要允许「安装未知应用」权限后才能更新');
    (err as Error & { code?: string }).code = 'UNKNOWN_SOURCES';
    throw err;
  }
  await native.installApk(path);
}
