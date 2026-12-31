import React, { useState } from 'react';
import { StyleSheet, TextInput, TouchableOpacity, View } from 'react-native';
import { Txt as Text } from './Txt';
import type { MemoryItem } from '../types';
import type { Theme } from '../constants/theme';
import { useScaledStyles } from '../constants/display';
import { ConfirmDialog } from './ConfirmDialog';

interface Props {
  theme: Theme;
  memories: MemoryItem[];
  onAdd: (text: string) => void;
  onRemove: (id: string) => void;
}

const SOURCE_LABEL: Record<MemoryItem['source'], string> = {
  manual: '手动记下',
  auto: '自动抽取',
  demo: '演示记忆',
};

export function MemorySheet({ theme, memories, onAdd, onRemove }: Props) {
  const S = useScaledStyles(styles);
  const [draft, setDraft] = useState('');
  const [pendingDelete, setPendingDelete] = useState<MemoryItem | null>(null);

  const submit = () => {
    if (!draft.trim()) return;
    onAdd(draft);
    setDraft('');
  };

  return (
    <View>
      <Text style={[S.lead, { color: theme.muted }]}>
        记忆只保存在这台设备上。显性实体（人名、约定、偏好）与隐性情绪状态会一起参与检索。
      </Text>
      <View style={[S.addRow, { borderColor: theme.border }]}>
        <TextInput
          value={draft}
          onChangeText={setDraft}
          onSubmitEditing={submit}
          placeholder="手动记下一件关于阿雾的事…"
          placeholderTextColor={theme.faint}
          style={[S.input, { color: theme.ink }]}
        />
        <TouchableOpacity onPress={submit} style={[S.addBtn, { backgroundColor: theme.accentSoft, borderColor: theme.accent }]}>
          <Text style={[S.addText, { color: theme.accent }]}>记住</Text>
        </TouchableOpacity>
      </View>
      {memories.length === 0 ? (
        <Text style={[S.empty, { color: theme.faint }]}>还没有记忆。也可以开启自动抽取，让 Agent 用 [[记忆]] 标记主动沉淀。</Text>
      ) : (
        memories.slice().reverse().map((m) => (
          <View key={m.id} style={[S.item, { backgroundColor: theme.input, borderColor: theme.border }]}>
            <Text style={[S.itemText, { color: theme.ink }]}>{m.text}</Text>
            <View style={S.metaRow}>
              <Text style={[S.meta, { color: theme.accent }]}>
                {m.kind === 'emotion' ? '隐性情绪' : '显性实体'} · {SOURCE_LABEL[m.source]}
              </Text>
              <TouchableOpacity onPress={() => setPendingDelete(m)}>
                <Text style={[S.del, { color: theme.danger }]}>删除</Text>
              </TouchableOpacity>
            </View>
          </View>
        ))
      )}
      <ConfirmDialog
        visible={!!pendingDelete}
        title="删除这条记忆？"
        message={pendingDelete?.text}
        confirmLabel="删除"
        theme={theme}
        onCancel={() => setPendingDelete(null)}
        onConfirm={() => { if (pendingDelete) onRemove(pendingDelete.id); setPendingDelete(null); }}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  lead: { fontSize: 12, lineHeight: 18, marginBottom: 12 },
  addRow: { flexDirection: 'row', alignItems: 'center', borderWidth: 1, borderRadius: 12, paddingLeft: 11, marginBottom: 14 },
  input: { flex: 1, paddingVertical: 10, fontSize: 13 },
  addBtn: { paddingHorizontal: 13, paddingVertical: 8, borderRadius: 9, margin: 3, borderWidth: 1 },
  addText: { fontSize: 12, fontWeight: '700' },
  empty: { fontSize: 12, lineHeight: 18, marginTop: 10 },
  item: { borderWidth: 1, borderRadius: 12, padding: 11, marginBottom: 9 },
  itemText: { fontSize: 13, lineHeight: 19 },
  metaRow: { flexDirection: 'row', justifyContent: 'space-between', marginTop: 7 },
  meta: { fontSize: 10 },
  del: { fontSize: 10 },
});
