import React, { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Modal, Pressable, ScrollView, StyleSheet, TouchableOpacity, View } from 'react-native';
import { Txt as Text } from './Txt';
import { TOP_INSET } from '../constants/insets';
import type { Theme } from '../constants/theme';
import type { RelayController } from '../hooks/useRelay';
import { useScaledStyles } from '../constants/display';
import {
  applyBackup, buildBackup, exportBackupFile, fallbackBackupLine, generateBackupLine, parseBackup, pickBackupFile,
  type BackupPreview,
} from '../services/backup';

interface Props {
  visible: boolean;
  mode: 'export' | 'import';
  theme: Theme;
  relay: RelayController;
  onClose: () => void;
  /** 导入写回本机后调用：重新载入界面状态（配置、记忆、外观、显示适配等） */
  onImported: () => Promise<void>;
}

type Phase = 'confirm' | 'working' | 'speaking';
type ImportPreview = BackupPreview & { name: string };

function errorText(err: unknown): string {
  if (err instanceof Error && err.message) return err.message;
  return typeof err === 'string' ? err : '操作失败，请重试';
}

function formatDate(ts: number): string {
  if (!Number.isFinite(ts) || ts <= 0) return '未知时间';
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** 数据导出 / 导入弹层：确认、预览、写文件，并在导出 / 导入后让 AI 以人设说一句话 */
export function BackupSheet({ visible, mode, theme, relay, onClose, onImported }: Props) {
  const S = useScaledStyles(styles);
  const [phase, setPhase] = useState<Phase>('confirm');
  const [includeKeys, setIncludeKeys] = useState(true);
  const [error, setError] = useState('');
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [resultNote, setResultNote] = useState('');
  const [line, setLine] = useState('');
  const [lineLoading, setLineLoading] = useState(false);
  const [lineFallback, setLineFallback] = useState(false);
  const [aiName, setAiName] = useState('路遥');
  /** 操作令牌：关闭或重新操作后，忽略上一次异步操作的回调 */
  const opRef = useRef(0);

  function resetState() {
    opRef.current += 1;
    setPhase('confirm');
    setIncludeKeys(true);
    setError('');
    setPreview(null);
    setResultNote('');
    setLine('');
    setLineLoading(false);
    setLineFallback(false);
  }

  useEffect(() => {
    if (!visible) return;
    resetState();
    if (mode === 'import') void runPick();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, mode]);

  async function runPick() {
    const token = ++opRef.current;
    setError('');
    setPreview(null);
    setPhase('working');
    setResultNote('请在系统窗口里选择备份文件…');
    try {
      const file = await pickBackupFile();
      if (token !== opRef.current) return;
      if (!file) {
        onClose();
        return;
      }
      const parsed = parseBackup(file.json);
      if (token !== opRef.current) return;
      setPreview({ ...parsed, name: file.name });
      setResultNote('');
      setPhase('confirm');
    } catch (e) {
      if (token !== opRef.current) return;
      setError(errorText(e));
      setResultNote('');
      setPhase('confirm');
    }
  }

  async function doExport() {
    const token = ++opRef.current;
    const startedAgent = relay.agentCfg;
    const startedMemories = relay.memories;
    setError('');
    setPhase('working');
    setResultNote('正在打包人设、记忆与配置…');
    try {
      const { json, fileName } = await buildBackup(includeKeys);
      if (token !== opRef.current) return;
      setResultNote('请选择保存位置…');
      const res = await exportBackupFile(fileName, json);
      if (token !== opRef.current) return;
      if (res.canceled) {
        setPhase('confirm');
        setError('已取消导出，可以重新选择保存位置。');
        setResultNote('');
        return;
      }
      setPhase('speaking');
      setResultNote(`已导出备份：${res.name}`);
      setAiName(startedAgent.persona.aiName.trim() || '路遥');
      setLine('');
      setLineFallback(false);
      setLineLoading(true);
      const { line: text, fallback } = await generateBackupLine({
        kind: 'export', agent: startedAgent, memories: startedMemories,
      });
      if (token !== opRef.current) return;
      setLine(text);
      setLineFallback(fallback);
      setLineLoading(false);
    } catch (e) {
      if (token !== opRef.current) return;
      setError(errorText(e));
      setResultNote('');
      setPhase('confirm');
    }
  }

  async function doImport() {
    if (!preview) return;
    const token = ++opRef.current;
    const current = preview;
    setError('');
    setPhase('working');
    setResultNote('正在写入人设、记忆与配置…');
    try {
      const applied = await applyBackup(current.payload);
      await onImported();
      if (token !== opRef.current) return;
      setPhase('speaking');
      setResultNote(`已导入 ${current.name}（${current.memoryCount} 条记忆 · ${current.messageCount} 条聊天记录）`);
      setAiName(applied.agent.persona.aiName.trim() || '路遥');
      setLine('');
      setLineFallback(false);
      setLineLoading(true);
      const { line: text, fallback } = await generateBackupLine({
        kind: 'import', agent: applied.agent, memories: applied.memories,
      });
      if (token !== opRef.current) return;
      setLine(text);
      setLineFallback(fallback);
      setLineLoading(false);
    } catch (e) {
      if (token !== opRef.current) return;
      setError(errorText(e));
      setResultNote('');
      setPhase('confirm');
    }
  }

  if (!visible) return null;

  const handleClose = () => {
    if (phase === 'working') return;
    opRef.current += 1;
    onClose();
  };

  const title =
    phase === 'working'
      ? mode === 'export' ? '正在导出' : '正在导入'
      : phase === 'speaking'
        ? mode === 'export' ? '数据已导出' : '数据已导入'
        : mode === 'export' ? '导出数据' : preview ? '确认导入' : '导入数据';

  const showCloseX = phase !== 'working';

  return (
    <Modal visible transparent animationType="fade" onRequestClose={handleClose} statusBarTranslucent>
      <View style={StyleSheet.absoluteFill} pointerEvents="box-none">
        <Pressable style={S.mask} onPress={handleClose} />
        <View style={[S.card, { backgroundColor: theme.device, borderColor: theme.border, marginTop: 36 + TOP_INSET }]}>
          <View style={S.titleRow}>
            <Text style={[S.title, { color: theme.ink }]}>{title}</Text>
            {showCloseX ? (
              <TouchableOpacity onPress={handleClose} hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}>
                <Text style={[S.closeText, { color: theme.muted }]}>关闭</Text>
              </TouchableOpacity>
            ) : null}
          </View>

          <ScrollView style={S.body} showsVerticalScrollIndicator bounces={false}>
            {error ? (
              <View style={[S.errorBox, { borderColor: theme.danger, backgroundColor: theme.screen }]}>
                <Text style={[S.errorText, { color: theme.danger }]}>{error}</Text>
              </View>
            ) : null}

            {phase === 'confirm' && mode === 'export' ? (
              <>
                <Text style={[S.text, { color: theme.muted }]}>
                  {`将导出这台设备上的：人设、长期记忆（${relay.memories.length} 条）、聊天记录（${relay.messages.length} 条）、外观与显示适配、模型与语音配置、界面偏好。`}
                </Text>
                <Text style={[S.text, { color: theme.muted, marginTop: 8 }]}>
                  导出会生成一个 JSON 备份文件，可以保存到文件管理器或发给自己的另一台设备；导入时这些内容会覆盖新设备上的现有数据。
                </Text>
                <TouchableOpacity
                  onPress={() => setIncludeKeys((v) => !v)}
                  style={[S.optionRow, { borderColor: includeKeys ? theme.accent : theme.border, backgroundColor: includeKeys ? theme.accentSoft : theme.screen }]}
                >
                  <View style={[S.checkbox, { borderColor: includeKeys ? theme.accent : theme.border, backgroundColor: includeKeys ? theme.accent : 'transparent' }]}>
                    {includeKeys ? <View style={[S.checkboxDot, { backgroundColor: theme.onAccent }]} /> : null}
                  </View>
                  <View style={{ flex: 1 }}>
                    <Text style={[S.optionTitle, { color: theme.ink }]}>包含 API Key</Text>
                    <Text style={[S.optionNote, { color: theme.faint }]}>
                      开启后导入到新设备不用重新填 Key；备份文件里会包含密钥，请只保存在自己信任的地方。
                    </Text>
                  </View>
                </TouchableOpacity>
              </>
            ) : null}

            {phase === 'confirm' && mode === 'import' ? (
              preview ? (
                <>
                  <View style={[S.previewBox, { borderColor: theme.border, backgroundColor: theme.screen }]}>
                    <Text style={[S.previewFile, { color: theme.ink }]} numberOfLines={2}>{preview.name}</Text>
                    <Text style={[S.previewLine, { color: theme.muted }]}>
                      {`来自 v${preview.version} · 导出于 ${formatDate(preview.exportedAt)}`}
                    </Text>
                    <Text style={[S.previewLine, { color: theme.muted }]}>
                      {`角色：${preview.aiName} 陪伴 ${preview.userName}`}
                    </Text>
                    <Text style={[S.previewLine, { color: theme.muted }]}>
                      {`包含 ${preview.memoryCount} 条记忆、${preview.messageCount} 条聊天记录、人设与配置`}
                    </Text>
                    <Text style={[S.previewLine, { color: preview.includeKeys ? theme.accent : theme.faint }]}>
                      {preview.includeKeys ? '备份内含 API Key，导入后可直接使用' : '备份未包含 API Key，导入后需重新填写'}
                    </Text>
                  </View>
                  <Text style={[S.text, { color: theme.muted, marginTop: 10 }]}>
                    导入会覆盖当前设备上的人设、记忆、聊天记录、外观与显示适配、模型与语音配置，且无法撤销。
                  </Text>
                </>
              ) : (
                <Text style={[S.text, { color: theme.muted }]}>
                  还没有读取到可用的备份文件。可以重新选择由 AI·LuYao 导出的 JSON 备份。
                </Text>
              )
            ) : null}

            {phase === 'working' ? (
              <View style={S.workingBox}>
                <ActivityIndicator color={theme.accent} />
                <Text style={[S.workingText, { color: theme.muted }]}>{resultNote || '处理中…'}</Text>
              </View>
            ) : null}

            {phase === 'speaking' ? (
              <>
                <Text style={[S.speaker, { color: theme.accent }]}>{`${aiName} 说`}</Text>
                <View style={[S.quoteBox, { borderColor: theme.border, backgroundColor: theme.screen }]}>
                  {lineLoading ? (
                    <View style={S.quoteLoading}>
                      <ActivityIndicator color={theme.accent} />
                      <Text style={[S.quoteLoadingText, { color: theme.muted }]}>正在想该说些什么…</Text>
                    </View>
                  ) : (
                    <Text style={[S.quoteText, { color: theme.ink }]}>{`“${line}”`}</Text>
                  )}
                </View>
                {!lineLoading && lineFallback ? (
                  <Text style={[S.hint, { color: theme.faint }]}>
                    {`模型暂时没有回应，先用${aiName}最想说的这句话：${fallbackBackupLine(mode)}`}
                  </Text>
                ) : null}
                {resultNote ? (
                  <Text style={[S.resultNote, { color: theme.faint }]}>{resultNote}</Text>
                ) : null}
              </>
            ) : null}
          </ScrollView>

          {phase === 'confirm' && mode === 'export' ? (
            <View style={S.actions}>
              <TouchableOpacity onPress={handleClose} style={[S.btn, { borderColor: theme.border, backgroundColor: theme.screen }]}>
                <Text style={[S.btnText, { color: theme.muted }]}>取消</Text>
              </TouchableOpacity>
              <TouchableOpacity onPress={() => void doExport()} style={[S.btn, { borderColor: theme.accent, backgroundColor: theme.accent }]}>
                <Text style={[S.btnText, { color: theme.onAccent }]}>选择位置并导出</Text>
              </TouchableOpacity>
            </View>
          ) : null}

          {phase === 'confirm' && mode === 'import' ? (
            <View style={S.actions}>
              <TouchableOpacity onPress={handleClose} style={[S.btn, { borderColor: theme.border, backgroundColor: theme.screen }]}>
                <Text style={[S.btnText, { color: theme.muted }]}>取消</Text>
              </TouchableOpacity>
              {preview ? (
                <TouchableOpacity onPress={() => void doImport()} style={[S.btn, { borderColor: theme.danger, backgroundColor: theme.danger }]}>
                  <Text style={[S.btnText, { color: theme.onAccent }]}>确认导入并覆盖</Text>
                </TouchableOpacity>
              ) : (
                <TouchableOpacity onPress={() => void runPick()} style={[S.btn, { borderColor: theme.accent, backgroundColor: theme.accent }]}>
                  <Text style={[S.btnText, { color: theme.onAccent }]}>重新选择文件</Text>
                </TouchableOpacity>
              )}
            </View>
          ) : null}

          {phase === 'speaking' ? (
            <View style={S.actions}>
              <TouchableOpacity onPress={handleClose} style={[S.btn, { borderColor: theme.accent, backgroundColor: theme.accent }]}>
                <Text style={[S.btnText, { color: theme.onAccent }]}>好的</Text>
              </TouchableOpacity>
            </View>
          ) : null}
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  mask: { position: 'absolute', left: 0, right: 0, top: 0, bottom: 0, backgroundColor: 'rgba(80,32,50,0.42)' },
  card: {
    marginHorizontal: 18,
    borderWidth: 1,
    borderRadius: 20,
    padding: 18,
    maxHeight: '84%',
  },
  titleRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12 },
  title: { fontSize: 16, fontWeight: '700' },
  closeText: { fontSize: 13 },
  body: { maxHeight: 360 },
  text: { fontSize: 12, lineHeight: 19 },
  errorBox: { borderWidth: 1, borderRadius: 10, paddingHorizontal: 10, paddingVertical: 8, marginBottom: 10 },
  errorText: { fontSize: 11, lineHeight: 17 },
  optionRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 10, borderWidth: 1, borderRadius: 12, padding: 12, marginTop: 12 },
  checkbox: { width: 18, height: 18, borderRadius: 5, borderWidth: 1.5, alignItems: 'center', justifyContent: 'center', marginTop: 1 },
  checkboxDot: { width: 8, height: 8, borderRadius: 2 },
  optionTitle: { fontSize: 12, fontWeight: '700' },
  optionNote: { fontSize: 10, lineHeight: 15, marginTop: 3 },
  previewBox: { borderWidth: 1, borderRadius: 12, padding: 12 },
  previewFile: { fontSize: 12, fontWeight: '700', marginBottom: 6 },
  previewLine: { fontSize: 11, lineHeight: 18 },
  workingBox: { paddingVertical: 26, alignItems: 'center', gap: 12 },
  workingText: { fontSize: 12, textAlign: 'center' },
  speaker: { fontSize: 12, fontWeight: '700', marginBottom: 8 },
  quoteBox: { borderWidth: 1, borderRadius: 14, paddingHorizontal: 14, paddingVertical: 14, minHeight: 64, justifyContent: 'center' },
  quoteText: { fontSize: 14, lineHeight: 23, fontWeight: '600' },
  quoteLoading: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  quoteLoadingText: { fontSize: 12 },
  hint: { fontSize: 10, lineHeight: 16, marginTop: 8 },
  resultNote: { fontSize: 10, lineHeight: 16, marginTop: 10 },
  actions: { flexDirection: 'row', gap: 8, marginTop: 14 },
  btn: { flex: 1, borderWidth: 1, borderRadius: 11, paddingVertical: 10, alignItems: 'center', paddingHorizontal: 8 },
  btnText: { fontSize: 12, fontWeight: '700', textAlign: 'center' },
});
