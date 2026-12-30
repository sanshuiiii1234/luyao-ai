import React from 'react';
import { StyleSheet, Switch, TouchableOpacity, View } from 'react-native';
import { Txt as Text } from './Txt';
import { DEMO_SCENARIOS } from '../data/demos';
import type { Theme } from '../constants/theme';

interface Props {
  theme: Theme;
  selectedId: string;
  memoryOn: boolean;
  onToggleMemory: (v: boolean) => void;
  onLoad: (id: string, memoryOn: boolean) => void;
}

export function DemoSheet({ theme, selectedId, memoryOn, onToggleMemory, onLoad }: Props) {
  return (
    <View>
      <Text style={[styles.lead, { color: theme.muted }]}>
        切换「记住这件事」，再载入同一情境并说下一句，就能对比路遥是否记得刚才说过的话。
      </Text>
      <View style={[styles.toggleRow, { backgroundColor: theme.input, borderColor: theme.border }]}>
        <View style={{ flex: 1 }}>
          <Text style={[styles.toggleTitle, { color: theme.ink }]}>在示例中记住这件事</Text>
          <Text style={[styles.toggleSub, { color: theme.faint }]}>写入本地记忆，影响下一句回复</Text>
        </View>
        <Switch value={memoryOn} onValueChange={onToggleMemory} trackColor={{ true: theme.accent, false: theme.border }} thumbColor="#FFFFFF" />
      </View>
      {DEMO_SCENARIOS.map((s) => {
        const selected = s.id === selectedId;
        return (
          <TouchableOpacity
            key={s.id}
            onPress={() => onLoad(s.id, memoryOn)}
            style={[styles.card, { backgroundColor: theme.input, borderColor: selected ? theme.accent : theme.border, borderWidth: selected ? 1.5 : 1 }]}
          >
            <Text style={[styles.cardTitle, { color: theme.ink }]}>{s.title}</Text>
            <Text style={[styles.cardSub, { color: theme.muted }]}>{s.subtitle}</Text>
            <Text style={[styles.cardMemory, { color: theme.accent }]}>记忆：{s.memory}</Text>
            <Text style={[styles.cardAction, { color: theme.accent }]}>载入并说「{s.followUp}」 →</Text>
          </TouchableOpacity>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  lead: { fontSize: 12, lineHeight: 18, marginBottom: 14 },
  toggleRow: { flexDirection: 'row', alignItems: 'center', borderWidth: 1, borderRadius: 14, paddingHorizontal: 12, paddingVertical: 10, marginBottom: 14 },
  toggleTitle: { fontSize: 13, fontWeight: '600' },
  toggleSub: { fontSize: 11, marginTop: 2 },
  card: { borderRadius: 14, padding: 13, marginBottom: 10 },
  cardTitle: { fontSize: 14, fontWeight: '700' },
  cardSub: { fontSize: 11, marginTop: 2 },
  cardMemory: { fontSize: 11, lineHeight: 17, marginTop: 8 },
  cardAction: { fontSize: 11, fontWeight: '600', marginTop: 8 },
});
