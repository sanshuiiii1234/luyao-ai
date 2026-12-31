import React, { useEffect, useState } from 'react';
import { StyleSheet, TextInput, TouchableOpacity, View } from 'react-native';
import { Txt as Text } from './Txt';
import type { Theme } from '../constants/theme';
import type { PersonaFields } from '../types';
import type { RelayController } from '../hooks/useRelay';
import { Sheet } from './Sheet';
import { ConfirmDialog } from './ConfirmDialog';
import { useScaledStyles } from '../constants/display';

interface Props {
  visible: boolean;
  theme: Theme;
  x: RelayController;
  onClose: () => void;
}

/** 人设面板：AI / 用户名字、性格身份、语言习惯分栏编辑；可由 AI 根据一句话自动补充 */
export function PersonaSheet({ visible, theme, x, onClose }: Props) {
  const S = useScaledStyles(styles);
  const [note, setNote] = useState('');
  const [askReset, setAskReset] = useState(false);
  const p = x.agentCfg.persona;

  useEffect(() => {
    if (!visible) {
      setNote('');
      setAskReset(false);
      x.clearPersonaMsg();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible]);

  const set = (key: keyof PersonaFields) => (v: string) => x.updatePersona({ [key]: v });

  return (
    <Sheet visible={visible} title="路遥 · 人设" theme={theme} onClose={onClose}>
      <Text style={[S.intro, { color: theme.faint }]}>
        这里的信息会拼成系统提示词发给模型，改完立即生效、只存在本机。名字、性格、说话习惯都可以自己填，也可以让 AI 帮你完善。
      </Text>

      <View style={S.nameRow}>
        <View style={{ flex: 1 }}>
          <Text style={[S.label, { color: theme.muted }]}>AI 名字</Text>
          <TextInput
            value={p.aiName}
            onChangeText={set('aiName')}
            placeholder="路遥"
            placeholderTextColor={theme.faint}
            maxLength={16}
            style={[S.input, { backgroundColor: theme.input, borderColor: theme.border, color: theme.ink }]}
          />
        </View>
        <View style={{ flex: 1 }}>
          <Text style={[S.label, { color: theme.muted }]}>用户名字</Text>
          <TextInput
            value={p.userName}
            onChangeText={set('userName')}
            placeholder="阿雾"
            placeholderTextColor={theme.faint}
            maxLength={16}
            style={[S.input, { backgroundColor: theme.input, borderColor: theme.border, color: theme.ink }]}
          />
        </View>
      </View>

      <Text style={[S.label, { color: theme.muted }]}>AI 性格 / 身份</Text>
      <TextInput
        value={p.aiPersona}
        onChangeText={set('aiPersona')}
        placeholder="有自己情绪和偏好的路遥，平时松弛、安静，偶尔嘴硬……"
        placeholderTextColor={theme.faint}
        multiline
        maxLength={500}
        style={[S.area, { backgroundColor: theme.input, borderColor: theme.border, color: theme.ink }]}
      />

      <Text style={[S.label, { color: theme.muted }]}>用户性格 / 身份</Text>
      <TextInput
        value={p.userPersona}
        onChangeText={set('userPersona')}
        placeholder="对方是个怎样的人、希望被怎样对待……"
        placeholderTextColor={theme.faint}
        multiline
        maxLength={500}
        style={[S.area, { backgroundColor: theme.input, borderColor: theme.border, color: theme.ink }]}
      />

      <Text style={[S.label, { color: theme.muted }]}>AI 语言习惯</Text>
      <TextInput
        value={p.aiStyle}
        onChangeText={set('aiStyle')}
        placeholder="说话轻声细语、回复简短 1~3 句、怎么称呼对方……"
        placeholderTextColor={theme.faint}
        multiline
        maxLength={500}
        style={[S.area, { backgroundColor: theme.input, borderColor: theme.border, color: theme.ink }]}
      />

      <Text style={[S.section, { color: theme.accent }]}>让 AI 帮你改写 / 补充</Text>
      <Text style={[S.note, { color: theme.faint, marginTop: 0 }]}>
        可以新增，也可以直接改：比如“她其实叫小满，平时话不多，喜欢听我讲废话；性格改得毒舌一点，说话再短一点，偶尔叫我小满”。
        点下面的按钮，AI 会按你的意思重写对应的分区（整栏替换成新版），没提到的分区保持不动。
      </Text>
      <TextInput
        value={note}
        onChangeText={setNote}
        placeholder={'比如：用户叫小满，是个很敏感但嘴硬的人，喜欢听人讲废话……'}
        placeholderTextColor={theme.faint}
        multiline
        maxLength={300}
        style={[S.area, { backgroundColor: theme.screen, borderColor: theme.accent, color: theme.ink, marginTop: 8 }]}
      />
      <View style={S.btnRow}>
        <TouchableOpacity
          onPress={() => { void x.runPersonaFill(note); }}
          disabled={x.personaBusy}
          style={[
            S.primaryBtn,
            { backgroundColor: theme.accentSoft, borderColor: theme.accent },
            x.personaBusy && { opacity: 0.6 },
          ]}
        >
          <Text style={[S.primaryText, { color: theme.accent }]}>
            {x.personaBusy ? 'AI 正在改写…' : 'AI 改写 / 补充'}
          </Text>
        </TouchableOpacity>
        <TouchableOpacity
          onPress={() => setAskReset(true)}
          style={[S.ghostBtn, { borderColor: theme.border, backgroundColor: theme.screen }]}
        >
          <Text style={[S.ghostText, { color: theme.muted }]}>恢复默认</Text>
        </TouchableOpacity>
      </View>
      {x.personaMsg ? (
        <Text style={[S.note, { color: x.personaMsg.ok ? '#1F8A4C' : theme.danger }]}>{x.personaMsg.message}</Text>
      ) : null}
      {!x.apiReady ? (
        <Text style={[S.note, { color: theme.faint }]}>AI 改写需要先到「配置」里填好大模型 Key；手动改上面的分区不需要联网。</Text>
      ) : null}
      <ConfirmDialog
        visible={askReset}
        title="恢复默认人设？"
        message="当前填写的人设内容会被新版默认的「路遥」覆盖，名字也会恢复默认。"
        confirmLabel="恢复默认"
        theme={theme}
        onCancel={() => setAskReset(false)}
        onConfirm={() => { setAskReset(false); x.resetPersona(); }}
      />
    </Sheet>
  );
}

const styles = StyleSheet.create({
  intro: { fontSize: 11, lineHeight: 17 },
  nameRow: { flexDirection: 'row', gap: 10, marginTop: 12 },
  label: { fontSize: 11, fontWeight: '600', marginTop: 12, marginBottom: 5 },
  input: { borderWidth: 1, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 8, fontSize: 13 },
  area: {
    borderWidth: 1, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 9,
    fontSize: 12, lineHeight: 18, minHeight: 74, textAlignVertical: 'top',
  },
  section: { fontSize: 12, fontWeight: '700', marginTop: 20, marginBottom: 6 },
  note: { fontSize: 11, lineHeight: 17, marginTop: 8 },
  btnRow: { flexDirection: 'row', gap: 8, marginTop: 12 },
  primaryBtn: { flex: 1, borderWidth: 1, borderRadius: 10, paddingVertical: 11, alignItems: 'center' },
  primaryText: { fontSize: 12, fontWeight: '700' },
  ghostBtn: { borderWidth: 1, borderRadius: 10, paddingVertical: 11, paddingHorizontal: 14, alignItems: 'center' },
  ghostText: { fontSize: 12, fontWeight: '600' },
});
