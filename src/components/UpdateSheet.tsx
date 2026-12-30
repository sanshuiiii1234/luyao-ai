import React, { useEffect, useState } from 'react';
import { Linking, StyleSheet, Switch, TouchableOpacity, View } from 'react-native';
import { Txt as Text } from './Txt';
import { Sheet } from './Sheet';
import type { Theme } from '../constants/theme';
import { BUILTIN_RELEASE_NOTES, APP_VERSION } from '../constants/update';
import {
  cancelDownload, checkUpdate, compareVersions, fetchReleaseLogs,
  formatBytes, formatSpeed, getDownloadState, installApk, isUpdateSupported, probeMirrors,
  openInstallSettings, startBackgroundDownload,
  type DownloadProgress, type MirrorSpeed, type ReleaseInfo,
} from '../services/update';
import { useScaledStyles } from '../constants/display';

interface Props {
  visible: boolean;
  theme: Theme;
  onClose: () => void;
  initialTab?: 'update' | 'log';
  onNotice?: (message: string) => void;
}

function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

export function UpdateSheet({ visible, theme, onClose, initialTab = 'update', onNotice }: Props) {
  const S = useScaledStyles(styles);
  const [tab, setTab] = useState<'update' | 'log'>(initialTab);
  const [appVersion, setAppVersion] = useState(APP_VERSION);
  const [includePrerelease, setIncludePrerelease] = useState(false);
  const [checking, setChecking] = useState(false);
  const [latest, setLatest] = useState<ReleaseInfo | null>(null);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  const [downloading, setDownloading] = useState(false);
  const [progress, setProgress] = useState<DownloadProgress | null>(null);
  const [downloadedPath, setDownloadedPath] = useState<string | null>(null);
  const [downloadedVersion, setDownloadedVersion] = useState('');
  const [installing, setInstalling] = useState(false);
  const [mirrors, setMirrors] = useState<MirrorSpeed[]>([]);
  const [probing, setProbing] = useState(false);
  const [preferredMirror, setPreferredMirror] = useState('');

  const [logs, setLogs] = useState<ReleaseInfo[]>([]);
  const [logsLoading, setLogsLoading] = useState(false);
  const [logsError, setLogsError] = useState('');
  const [expandedTag, setExpandedTag] = useState<string>('');

  useEffect(() => {
    if (!visible) return;
    setTab(initialTab);
  }, [visible, initialTab]);

  useEffect(() => {
    if (!visible || !isUpdateSupported()) return;
    import('../services/update').then((m) => {
      m.appVersionName().then(setAppVersion).catch(() => {});
    });
  }, [visible]);

  const doCheck = async (prerelease = includePrerelease) => {
    setChecking(true);
    setError('');
    setMessage('');
    setLatest(null);
    try {
      const info = await checkUpdate(prerelease);
      if (info) {
        setLatest(info);
        setMessage(`发现新版本 v${info.version}`);
        if (info.apkUrl) setExpandedTag(info.tag);
      } else {
        setMessage('已是最新版本');
      }
    } catch (e) {
      setError(errorText(e));
    } finally {
      setChecking(false);
    }
  };

  const doDownload = async (info: ReleaseInfo) => {
    setDownloading(true);
    setDownloadedPath(null);
    setDownloadedVersion(info.version || '');
    setProgress(null);
    setError('');
    try {
      await startBackgroundDownload(info, preferredMirror);
    } catch (e) {
      setDownloading(false);
      setError(errorText(e));
    }
  };

  // 后台下载进行中：轮询原生前台服务的下载状态（退出应用/锁屏后原生继续下载）
  useEffect(() => {
    if (!downloading) return;
    let alive = true;
    const tick = async () => {
      const st = await getDownloadState();
      if (!alive || !st) return;
      setProgress({
        percent: st.percent, bytes: st.bytes, total: st.total,
        speedBps: st.speedBps, label: st.label, line: st.line,
      });
      if (st.status === 'done' && st.filePath) {
        alive = false;
        setDownloadedPath(st.filePath);
        if (st.version) setDownloadedVersion(st.version);
        setDownloading(false);
        onNotice?.('安装包已在后台下载完成，点击「立即安装」完成更新');
      } else if (st.status === 'error') {
        alive = false;
        setDownloading(false);
        setError(st.error || '下载失败，请稍后重试');
      } else if (st.status === 'idle') {
        alive = false;
        setDownloading(false);
      }
    };
    void tick();
    const timer = setInterval(() => { void tick(); }, 500);
    return () => { alive = false; clearInterval(timer); };
  }, [downloading, onNotice]);

  // 重新打开更新页：恢复后台下载进度或已下载完成状态
  useEffect(() => {
    if (!visible || !isUpdateSupported()) return;
    let alive = true;
    getDownloadState().then((st) => {
      if (!alive || !st) return;
      if (st.status === 'running') {
        if (st.version) setDownloadedVersion((v) => v || st.version || '');
        setProgress({
          percent: st.percent, bytes: st.bytes, total: st.total,
          speedBps: st.speedBps, label: st.label, line: st.line,
        });
        setDownloading(true);
      } else if (st.status === 'done' && st.filePath) {
        setDownloadedPath(st.filePath);
        if (st.version) setDownloadedVersion(st.version);
      }
    }).catch(() => {});
    return () => { alive = false; };
  }, [visible]);

  const doProbe = async (apkUrl: string) => {
    setProbing(true);
    setError('');
    try {
      const list = await probeMirrors(apkUrl);
      setMirrors(list.slice(0, 8));
      if (list.length === 0) setError('镜像测速失败，将自动尝试默认线路');
    } finally {
      setProbing(false);
    }
  };

  const doInstall = async (path: string) => {
    setInstalling(true);
    setError('');
    try {
      await installApk(path);
      onNotice?.('已拉起系统安装，请按提示完成');
    } catch (e) {
      const code = (e as Error & { code?: string }).code;
      if (code === 'UNKNOWN_SOURCES') {
        setError('需要允许「安装未知应用」权限后才能更新，已为你打开系统设置');
        openInstallSettings();
      } else {
        setError(errorText(e));
      }
    } finally {
      setInstalling(false);
    }
  };

  const loadLogs = async () => {
    setLogsLoading(true);
    setLogsError('');
    try {
      const list = await fetchReleaseLogs(15);
      setLogs(list);
    } catch (e) {
      setLogsError(errorText(e));
    } finally {
      setLogsLoading(false);
    }
  };

  useEffect(() => {
    if (visible && tab === 'log') void loadLogs();
  }, [visible, tab]);

  // 仅当已下载版本高于当前安装版本时才提供「立即安装」，避免把旧包当成可更新包
  const installablePath =
    downloadedPath && (!downloadedVersion || compareVersions(downloadedVersion, appVersion) > 0)
      ? downloadedPath
      : null;

  const renderRelease = (info: ReleaseInfo, canDownload: boolean) => {
    const expanded = expandedTag === info.tag;
    const readyPath =
      installablePath && (!downloadedVersion || downloadedVersion === info.version) ? installablePath : null;
    return (
      <View key={info.tag} style={[S.card, { backgroundColor: theme.screen, borderColor: theme.border }]}>
        <TouchableOpacity onPress={() => setExpandedTag(expanded ? '' : info.tag)}>
          <View style={S.rowBetween}>
            <Text style={[S.version, { color: theme.accent }]}>v{info.version || info.tag}</Text>
            {info.prerelease ? (
              <View style={[S.badge, { backgroundColor: theme.accentSoft }]}>
                <Text style={[S.badgeText, { color: theme.accent }]}>测试版</Text>
              </View>
            ) : null}
          </View>
          <Text style={[S.title, { color: theme.ink }]} numberOfLines={2}>{info.title || info.tag}</Text>
          <Text style={[S.meta, { color: theme.faint }]}>
            {info.publishedAt ? info.publishedAt.slice(0, 10) : '—'}
            {info.apkSize > 0 ? ` · ${formatBytes(info.apkSize)}` : ''}
            {expanded ? ' · 点击收起' : ' · 点击展开说明'}
          </Text>
        </TouchableOpacity>
        {expanded ? (
          <View style={S.expanded}>
            <Text selectable style={[S.body, { color: theme.muted }]}>
              {info.body?.trim() || '该版本没有填写更新说明。'}
            </Text>
            {canDownload && info.apkUrl ? (
              readyPath ? (
                <TouchableOpacity
                  onPress={() => void doInstall(readyPath)}
                  disabled={installing}
                  style={[S.btn, { backgroundColor: theme.accent, opacity: installing ? 0.6 : 1 }]}
                >
                  <Text style={[S.btnText, { color: theme.onAccent }]}>
                    {installing ? '正在拉起安装…' : `已下载 v${info.version}，立即安装`}
                  </Text>
                </TouchableOpacity>
              ) : (
                <TouchableOpacity
                  onPress={() => void doDownload(info)}
                  disabled={downloading}
                  style={[S.btn, { backgroundColor: theme.accent, opacity: downloading ? 0.6 : 1 }]}
                >
                  <Text style={[S.btnText, { color: theme.onAccent }]}>
                    {downloading ? '正在下载…' : `下载并安装 v${info.version}`}
                  </Text>
                </TouchableOpacity>
              )
            ) : null}
          </View>
        ) : null}
      </View>
    );
  };

  return (
    <Sheet
      visible={visible}
      full
      title="检查更新与更新日志"
      theme={theme}
      onClose={onClose}
      tabs={
        <View style={[S.tabs, { borderBottomWidth: 1, borderBottomColor: theme.border }]}>
          {([['update', '检查更新'], ['log', '更新日志']] as const).map(([key, label]) => (
            <TouchableOpacity
              key={key}
              onPress={() => setTab(key)}
              style={[
                S.tabBtn,
                { borderColor: tab === key ? theme.accent : theme.border, backgroundColor: tab === key ? theme.accentSoft : theme.screen },
              ]}
            >
              <Text style={[S.tabText, { color: tab === key ? theme.accent : theme.muted }]}>{label}</Text>
            </TouchableOpacity>
          ))}
        </View>
      }
    >
      {!isUpdateSupported() ? (
        <Text style={[S.note, { color: theme.danger }]}>当前平台不支持应用内更新，仅 Android 可用。</Text>
      ) : null}

      {tab === 'update' ? (
        <View>
          <View style={[S.card, { backgroundColor: theme.screen, borderColor: theme.border }]}>
            <Text style={[S.section, { color: theme.accent }]}>当前版本</Text>
            <Text style={[S.bigVersion, { color: theme.ink }]}>AI·LuYao v{appVersion}</Text>
            <Text style={[S.note, { color: theme.faint }]}>
              更新走官方 GitHub Releases，自动测速挑选最快镜像，并支持多线路并行分段下载。
            </Text>
            <Text style={[S.note, { color: theme.faint }]}>
              开发者：三水 · 更新反馈群：QQ 762945348
            </Text>
            <TouchableOpacity
              onPress={() => void Linking.openURL('https://github.com/sanshuiiii1234/luyao-ai').catch(() => {})}
              style={[S.repoBtn, { borderColor: theme.border, backgroundColor: theme.screen }]}
            >
              <Text style={[S.repoText, { color: theme.accent }]}>GitHub：https://github.com/sanshuiiii1234/luyao-ai</Text>
            </TouchableOpacity>
          </View>

          <View style={[S.toggleRow, { borderColor: theme.border, backgroundColor: theme.screen }]}>
            <View style={{ flex: 1 }}>
              <Text style={[S.toggleTitle, { color: theme.ink }]}>包含测试版</Text>
              <Text style={[S.toggleSub, { color: theme.faint }]}>开启后从 Releases 列表里检查预发布版本</Text>
            </View>
            <Switch
              value={includePrerelease}
              onValueChange={setIncludePrerelease}
              trackColor={{ true: theme.accent, false: theme.border }}
              thumbColor="#FFFFFF"
            />
          </View>

          <TouchableOpacity
            onPress={() => void doCheck()}
            disabled={checking}
            style={[S.btn, { backgroundColor: theme.accent, opacity: checking ? 0.6 : 1 }]}
          >
            <Text style={[S.btnText, { color: theme.onAccent }]}>
              {checking ? '正在通过镜像检查…' : '检查更新'}
            </Text>
          </TouchableOpacity>

          {message ? <Text style={[S.message, { color: theme.accent }]}>{message}</Text> : null}
          {error ? <Text style={[S.message, { color: theme.danger }]}>{error}</Text> : null}

          {latest ? (
            <View style={{ marginTop: 12 }}>
              {renderRelease(latest, true)}
              <View style={[S.card, { backgroundColor: theme.screen, borderColor: theme.border }]}>
                <View style={S.rowBetween}>
                  <Text style={[S.section, { color: theme.accent, marginTop: 0, marginBottom: 0 }]}>下载线路</Text>
                  <TouchableOpacity
                    onPress={() => void doProbe(latest.apkUrl)}
                    disabled={probing || downloading}
                    style={[S.smallBtn, { borderColor: theme.accent, backgroundColor: theme.accentSoft, opacity: (probing || downloading) ? 0.6 : 1 }]}
                  >
                    <Text style={[S.smallBtnText, { color: theme.accent }]}>
                      {probing ? '测速中…' : '测速选源'}
                    </Text>
                  </TouchableOpacity>
                </View>
                <Text style={[S.note, { color: theme.faint }]}>
                  {preferredMirror
                    ? `已优先线路：${preferredMirror}（其余线路并行分担）`
                    : '自动：测速选最快线路，多线路并行分段加速。'}
                </Text>
                {mirrors.length > 0 ? (
                  <View style={S.mirrorWrap}>
                    {mirrors.map((m) => {
                      const active = preferredMirror === m.label;
                      return (
                        <TouchableOpacity
                          key={m.label}
                          onPress={() => setPreferredMirror(active ? '' : m.label)}
                          style={[S.mirrorChip, {
                            borderColor: active ? theme.accent : theme.border,
                            backgroundColor: active ? theme.accentSoft : theme.device,
                          }]}
                        >
                          <Text style={[S.mirrorText, { color: active ? theme.accent : theme.muted }]}>
                            {m.label} · {formatSpeed(m.speedBps)}
                          </Text>
                        </TouchableOpacity>
                      );
                    })}
                    {preferredMirror ? (
                      <TouchableOpacity onPress={() => setPreferredMirror('')} style={S.mirrorChip}>
                        <Text style={[S.mirrorText, { color: theme.accent }]}>恢复自动</Text>
                      </TouchableOpacity>
                    ) : null}
                  </View>
                ) : null}
                <Text style={[S.note, { color: theme.faint }]}>加速节点部分由 MirrorHub 提供。</Text>
              </View>
            </View>
          ) : null}

          {downloading ? (
            <View style={[S.card, { backgroundColor: theme.screen, borderColor: theme.border, marginTop: 10 }]}>
              <View style={S.rowBetween}>
                <Text style={[S.progressTitle, { color: theme.ink }]}>
                  {downloadedVersion ? `正在下载 v${downloadedVersion}` : '下载安装包'}
                </Text>
                <Text style={[S.progressTitle, { color: theme.accent }]}>{progress?.percent ?? 0}%</Text>
              </View>
              <View style={[S.progressTrack, { backgroundColor: theme.border }]}>
                <View style={[S.progressFill, { backgroundColor: theme.accent, width: `${progress?.percent ?? 0}%` }]} />
              </View>
              {progress ? (
                <Text style={[S.meta, { color: theme.faint }]}>
                  {formatBytes(progress.bytes)} / {formatBytes(progress.total)} · {formatSpeed(progress.speedBps)}
                  {progress.label ? ` · ${progress.label}` : ''}
                  {progress.line > 1 ? `（${progress.line} 路并行）` : ''}
                </Text>
              ) : null}
              <Text style={[S.note, { color: theme.faint }]}>
                后台下载中：可以退出应用或锁屏，通知栏会显示进度；完成后点击通知即可直接安装。
              </Text>
              <TouchableOpacity
                onPress={() => {
                  cancelDownload();
                  setDownloading(false);
                  setError('已取消下载');
                }}
                style={[S.ghostBtn, { borderColor: theme.border, marginTop: 4 }]}
              >
                <Text style={[S.ghostText, { color: theme.muted }]}>取消下载</Text>
              </TouchableOpacity>
            </View>
          ) : null}
          {installablePath && !downloading ? (
            <View style={{ marginTop: 10 }}>
              {downloadedVersion ? (
                <Text style={[S.message, { color: theme.accent }]}>v{downloadedVersion} 已下载完成</Text>
              ) : null}
              <TouchableOpacity
                onPress={() => void doInstall(installablePath)}
                disabled={installing}
                style={[S.btn, { backgroundColor: theme.accent, opacity: installing ? 0.6 : 1 }]}
              >
                <Text style={[S.btnText, { color: theme.onAccent }]}>
                  {installing ? '正在拉起安装…' : '立即安装'}
                </Text>
              </TouchableOpacity>
            </View>
          ) : null}
        </View>
      ) : (
        <View>
          <Text style={[S.section, { color: theme.accent }]}>GitHub 更新日志</Text>
          {logsLoading ? <Text style={[S.note, { color: theme.faint }]}>正在通过镜像获取更新日志…</Text> : null}
          {logsError ? <Text style={[S.note, { color: theme.danger }]}>{logsError}</Text> : null}
          {logs.length > 0 ? (
            logs.map((r) => renderRelease(r, compareVersions(r.version, appVersion) !== 0))
          ) : !logsLoading ? (
            <View>
              <Text style={[S.note, { color: theme.faint }]}>
                暂无在线更新日志，展示内置版本记录。
              </Text>
              {BUILTIN_RELEASE_NOTES.map((r) => (
                <View key={r.version} style={[S.card, { backgroundColor: theme.screen, borderColor: theme.border }]}>
                  <Text style={[S.version, { color: theme.accent }]}>v{r.version}</Text>
                  <Text style={[S.meta, { color: theme.faint }]}>{r.date} · {r.title}</Text>
                  {r.notes.map((n, i) => (
                    <Text key={i} style={[S.body, { color: theme.muted }]}>· {n}</Text>
                  ))}
                </View>
              ))}
            </View>
          ) : null}
        </View>
      )}
    </Sheet>
  );
}

const styles = StyleSheet.create({
  tabs: { flexDirection: 'row', gap: 8, paddingHorizontal: 16, paddingVertical: 10 },
  tabBtn: { flex: 1, borderWidth: 1, borderRadius: 12, paddingVertical: 8, alignItems: 'center' },
  tabText: { fontSize: 12, fontWeight: '700' },
  section: { fontSize: 12, fontWeight: '700', marginTop: 8, marginBottom: 8, letterSpacing: 1 },
  note: { fontSize: 11, lineHeight: 17, marginTop: 6, marginBottom: 6 },
  card: { borderWidth: 1, borderRadius: 12, padding: 12, marginBottom: 10 },
  bigVersion: { fontSize: 18, fontWeight: '700', marginBottom: 4 },
  version: { fontSize: 14, fontWeight: '700' },
  title: { fontSize: 12, fontWeight: '600', marginTop: 3 },
  meta: { fontSize: 10, marginTop: 4 },
  body: { fontSize: 11, lineHeight: 17, marginTop: 6 },
  rowBetween: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  badge: { borderRadius: 8, paddingHorizontal: 8, paddingVertical: 2 },
  badgeText: { fontSize: 10, fontWeight: '700' },
  expanded: { marginTop: 6, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: 'rgba(128,128,128,0.2)', paddingTop: 6 },
  toggleRow: { flexDirection: 'row', alignItems: 'center', borderWidth: 1, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 9, marginTop: 8, marginBottom: 10 },
  toggleTitle: { fontSize: 13, fontWeight: '600' },
  toggleSub: { fontSize: 10, marginTop: 2 },
  btn: { borderRadius: 10, paddingVertical: 11, alignItems: 'center', marginTop: 6 },
  btnText: { fontSize: 13, fontWeight: '700' },
  ghostBtn: { borderWidth: 1, borderRadius: 10, paddingVertical: 9, alignItems: 'center' },
  ghostText: { fontSize: 12, fontWeight: '600' },
  message: { fontSize: 12, marginTop: 10, lineHeight: 18 },
  progressTitle: { fontSize: 12, fontWeight: '700' },
  progressTrack: { height: 8, borderRadius: 4, overflow: 'hidden', marginTop: 8 },
  progressFill: { height: 8, borderRadius: 4 },
  smallBtn: { borderWidth: 1, borderRadius: 8, paddingHorizontal: 10, paddingVertical: 4 },
  smallBtnText: { fontSize: 11, fontWeight: '700' },
  mirrorWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 6 },
  mirrorChip: { borderWidth: 1, borderRadius: 8, paddingHorizontal: 8, paddingVertical: 5 },
  mirrorText: { fontSize: 10, fontWeight: '600' },
  repoBtn: { borderWidth: 1, borderRadius: 8, paddingHorizontal: 8, paddingVertical: 6, marginTop: 6 },
  repoText: { fontSize: 10, fontWeight: '600' },
});
