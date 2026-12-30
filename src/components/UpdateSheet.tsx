import React, { useEffect, useState } from 'react';
import { StyleSheet, Switch, TextInput, TouchableOpacity, View } from 'react-native';
import { Txt as Text } from './Txt';
import { Sheet } from './Sheet';
import type { Theme } from '../constants/theme';
import { BUILTIN_RELEASE_NOTES, APP_VERSION } from '../constants/update';
import {
  cancelDownload, checkUpdate, compareVersions, downloadApk, fetchReleaseLogs,
  formatBytes, formatSpeed, getUpdateRepo, installApk, isUpdateSupported,
  openInstallSettings, setUpdateRepo,
  type DownloadProgress, type ReleaseInfo,
} from '../services/update';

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
  const [tab, setTab] = useState<'update' | 'log'>(initialTab);
  const [repo, setRepo] = useState('');
  const [appVersion, setAppVersion] = useState(APP_VERSION);
  const [includePrerelease, setIncludePrerelease] = useState(false);
  const [checking, setChecking] = useState(false);
  const [latest, setLatest] = useState<ReleaseInfo | null>(null);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  const [downloading, setDownloading] = useState(false);
  const [progress, setProgress] = useState<DownloadProgress | null>(null);
  const [downloadedPath, setDownloadedPath] = useState<string | null>(null);
  const [installing, setInstalling] = useState(false);

  const [logs, setLogs] = useState<ReleaseInfo[]>([]);
  const [logsLoading, setLogsLoading] = useState(false);
  const [logsError, setLogsError] = useState('');
  const [expandedTag, setExpandedTag] = useState<string>('');

  useEffect(() => {
    if (!visible) return;
    setTab(initialTab);
    getUpdateRepo().then(setRepo).catch(() => {});
  }, [visible, initialTab]);

  useEffect(() => {
    if (!visible || !isUpdateSupported()) return;
    import('../services/update').then((m) => {
      m.appVersionName().then(setAppVersion).catch(() => {});
    });
  }, [visible]);

  const saveRepo = async () => {
    await setUpdateRepo(repo);
    setLatest(null);
    setMessage('');
    setError('');
    onNotice?.('已保存更新仓库');
  };

  const doCheck = async (prerelease = includePrerelease) => {
    setChecking(true);
    setError('');
    setMessage('');
    setLatest(null);
    setDownloadedPath(null);
    setProgress(null);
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
    setProgress(null);
    setError('');
    try {
      const path = await downloadApk(info, setProgress);
      setDownloadedPath(path);
      setProgress({ percent: 100, bytes: info.apkSize, total: info.apkSize, speedBps: 0, label: '完成', line: 0 });
      onNotice?.('安装包已下载，点击「立即安装」完成更新');
    } catch (e) {
      setError(errorText(e));
    } finally {
      setDownloading(false);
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

  const renderRelease = (info: ReleaseInfo, canDownload: boolean) => {
    const expanded = expandedTag === info.tag;
    return (
      <View key={info.tag} style={[styles.card, { backgroundColor: theme.screen, borderColor: theme.border }]}>
        <TouchableOpacity onPress={() => setExpandedTag(expanded ? '' : info.tag)}>
          <View style={styles.rowBetween}>
            <Text style={[styles.version, { color: theme.accent }]}>v{info.version || info.tag}</Text>
            {info.prerelease ? (
              <View style={[styles.badge, { backgroundColor: theme.accentSoft }]}>
                <Text style={[styles.badgeText, { color: theme.accent }]}>测试版</Text>
              </View>
            ) : null}
          </View>
          <Text style={[styles.title, { color: theme.ink }]} numberOfLines={2}>{info.title || info.tag}</Text>
          <Text style={[styles.meta, { color: theme.faint }]}>
            {info.publishedAt ? info.publishedAt.slice(0, 10) : '—'}
            {info.apkSize > 0 ? ` · ${formatBytes(info.apkSize)}` : ''}
            {expanded ? ' · 点击收起' : ' · 点击展开说明'}
          </Text>
        </TouchableOpacity>
        {expanded ? (
          <View style={styles.expanded}>
            <Text selectable style={[styles.body, { color: theme.muted }]}>
              {info.body?.trim() || '该版本没有填写更新说明。'}
            </Text>
            {canDownload && info.apkUrl ? (
              <TouchableOpacity
                onPress={() => void doDownload(info)}
                disabled={downloading}
                style={[styles.btn, { backgroundColor: theme.accent, opacity: downloading ? 0.6 : 1 }]}
              >
                <Text style={[styles.btnText, { color: theme.onAccent }]}>
                  {downloading ? '正在下载…' : `下载并安装 v${info.version}`}
                </Text>
              </TouchableOpacity>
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
        <View style={[styles.tabs, { borderBottomWidth: 1, borderBottomColor: theme.border }]}>
          {([['update', '检查更新'], ['log', '更新日志']] as const).map(([key, label]) => (
            <TouchableOpacity
              key={key}
              onPress={() => setTab(key)}
              style={[
                styles.tabBtn,
                { borderColor: tab === key ? theme.accent : theme.border, backgroundColor: tab === key ? theme.accentSoft : theme.screen },
              ]}
            >
              <Text style={[styles.tabText, { color: tab === key ? theme.accent : theme.muted }]}>{label}</Text>
            </TouchableOpacity>
          ))}
        </View>
      }
    >
      {!isUpdateSupported() ? (
        <Text style={[styles.note, { color: theme.danger }]}>当前平台不支持应用内更新，仅 Android 可用。</Text>
      ) : null}

      {tab === 'update' ? (
        <View>
          <View style={[styles.card, { backgroundColor: theme.screen, borderColor: theme.border }]}>
            <Text style={[styles.section, { color: theme.accent }]}>当前版本</Text>
            <Text style={[styles.bigVersion, { color: theme.ink }]}>AI·LuYao v{appVersion}</Text>
            <Text style={[styles.note, { color: theme.faint }]}>
              更新走 GitHub Releases，国内自动优先走 gh-proxy / ghfast 镜像，支持 4 段并行加速下载。
            </Text>
          </View>

          <Text style={[styles.section, { color: theme.accent }]}>GitHub 更新仓库</Text>
          <View style={styles.repoRow}>
            <TextInput
              value={repo}
              onChangeText={setRepo}
              placeholder="owner/repo"
              placeholderTextColor={theme.faint}
              autoCapitalize="none"
              autoCorrect={false}
              style={[styles.input, { backgroundColor: theme.screen, borderColor: theme.border, color: theme.ink }]}
            />
            <TouchableOpacity
              onPress={() => void saveRepo()}
              style={[styles.smallBtn, { borderColor: theme.accent, backgroundColor: theme.accentSoft }]}
            >
              <Text style={[styles.smallBtnText, { color: theme.accent }]}>保存</Text>
            </TouchableOpacity>
          </View>
          <Text style={[styles.note, { color: theme.faint }]}>
            填写发布 APK 的 GitHub 仓库（如 owner/repo），保存后点下方检查更新；也可直接粘贴仓库地址。
          </Text>

          <View style={[styles.toggleRow, { borderColor: theme.border, backgroundColor: theme.screen }]}>
            <View style={{ flex: 1 }}>
              <Text style={[styles.toggleTitle, { color: theme.ink }]}>包含测试版</Text>
              <Text style={[styles.toggleSub, { color: theme.faint }]}>开启后从 Releases 列表里检查预发布版本</Text>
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
            style={[styles.btn, { backgroundColor: theme.accent, opacity: checking ? 0.6 : 1 }]}
          >
            <Text style={[styles.btnText, { color: theme.onAccent }]}>
              {checking ? '正在通过镜像检查…' : '检查更新'}
            </Text>
          </TouchableOpacity>

          {message ? <Text style={[styles.message, { color: theme.accent }]}>{message}</Text> : null}
          {error ? <Text style={[styles.message, { color: theme.danger }]}>{error}</Text> : null}

          {latest ? (
            <View style={{ marginTop: 12 }}>
              {renderRelease(latest, true)}
              {progress && downloading ? (
                <View style={[styles.card, { backgroundColor: theme.screen, borderColor: theme.border }]}>
                  <View style={styles.rowBetween}>
                    <Text style={[styles.progressTitle, { color: theme.ink }]}>下载安装包</Text>
                    <Text style={[styles.progressTitle, { color: theme.accent }]}>{progress.percent}%</Text>
                  </View>
                  <View style={[styles.progressTrack, { backgroundColor: theme.border }]}>
                    <View style={[styles.progressFill, { backgroundColor: theme.accent, width: `${progress.percent}%` }]} />
                  </View>
                  <Text style={[styles.meta, { color: theme.faint }]}>
                    {formatBytes(progress.bytes)} / {formatBytes(progress.total)} · {formatSpeed(progress.speedBps)}
                    {progress.label ? ` · 线路 ${progress.label}` : ''}
                    {progress.line > 1 ? `（${progress.line} 段并行）` : ''}
                  </Text>
                  <TouchableOpacity
                    onPress={() => { cancelDownload(); setDownloading(false); setError('已取消下载'); }}
                    style={[styles.ghostBtn, { borderColor: theme.border, marginTop: 10 }]}
                  >
                    <Text style={[styles.ghostText, { color: theme.muted }]}>取消下载</Text>
                  </TouchableOpacity>
                </View>
              ) : null}
              {downloadedPath ? (
                <TouchableOpacity
                  onPress={() => void doInstall(downloadedPath)}
                  disabled={installing}
                  style={[styles.btn, { backgroundColor: theme.accent, opacity: installing ? 0.6 : 1 }]}
                >
                  <Text style={[styles.btnText, { color: theme.onAccent }]}>
                    {installing ? '正在拉起安装…' : '立即安装'}
                  </Text>
                </TouchableOpacity>
              ) : null}
            </View>
          ) : null}
        </View>
      ) : (
        <View>
          <Text style={[styles.section, { color: theme.accent }]}>GitHub 更新日志</Text>
          {logsLoading ? <Text style={[styles.note, { color: theme.faint }]}>正在通过镜像获取更新日志…</Text> : null}
          {logsError ? <Text style={[styles.note, { color: theme.danger }]}>{logsError}</Text> : null}
          {logs.length > 0 ? (
            logs.map((r) => renderRelease(r, compareVersions(r.version, appVersion) !== 0))
          ) : !logsLoading ? (
            <View>
              <Text style={[styles.note, { color: theme.faint }]}>
                {repo ? '暂无在线更新日志，展示内置版本记录。' : '尚未配置更新仓库，展示内置版本记录。'}
              </Text>
              {BUILTIN_RELEASE_NOTES.map((r) => (
                <View key={r.version} style={[styles.card, { backgroundColor: theme.screen, borderColor: theme.border }]}>
                  <Text style={[styles.version, { color: theme.accent }]}>v{r.version}</Text>
                  <Text style={[styles.meta, { color: theme.faint }]}>{r.date} · {r.title}</Text>
                  {r.notes.map((n, i) => (
                    <Text key={i} style={[styles.body, { color: theme.muted }]}>· {n}</Text>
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
  repoRow: { flexDirection: 'row', gap: 8 },
  input: { flex: 1, borderWidth: 1, borderRadius: 10, paddingHorizontal: 11, fontSize: 13 },
  smallBtn: { borderWidth: 1, borderRadius: 10, paddingHorizontal: 14, justifyContent: 'center' },
  smallBtnText: { fontSize: 12, fontWeight: '700' },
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
});
