import React from 'react';
import { Modal, Pressable, StyleSheet, TouchableOpacity, View } from 'react-native';
import { Txt as Text } from './Txt';
import type { Theme } from '../constants/theme';
import { useScaledStyles } from '../constants/display';

interface Props {
  visible: boolean;
  title: string;
  message?: string;
  /** 确认按钮文案，默认「确认」 */
  confirmLabel?: string;
  /** 取消按钮文案，默认「取消」 */
  cancelLabel?: string;
  /** 危险操作：确认按钮用警示色 */
  danger?: boolean;
  theme: Theme;
  onCancel: () => void;
  onConfirm: () => void;
}

/** 二次确认弹窗：所有清除、删除、覆盖类操作统一走这里 */
export function ConfirmDialog({
  visible, title, message, confirmLabel = '确认', cancelLabel = '取消', danger = true, theme, onCancel, onConfirm,
}: Props) {
  const S = useScaledStyles(styles);
  if (!visible) return null;
  return (
    <Modal visible transparent animationType="fade" onRequestClose={onCancel} statusBarTranslucent>
      <View style={StyleSheet.absoluteFill} pointerEvents="box-none">
        <Pressable style={S.mask} onPress={onCancel} />
        <View style={[S.card, { backgroundColor: theme.device, borderColor: theme.border }]}>
          <Text style={[S.title, { color: theme.ink }]}>{title}</Text>
          {message ? (
            <Text style={[S.message, { color: theme.muted }]}>{message}</Text>
          ) : null}
          <Text style={[S.warn, { color: theme.faint }]}>确认后无法撤销，请再想一下。</Text>
          <View style={S.actions}>
            <TouchableOpacity
              onPress={onCancel}
              style={[S.btn, { borderColor: theme.border, backgroundColor: theme.screen }]}
              accessibilityLabel={cancelLabel}
            >
              <Text style={[S.btnText, { color: theme.muted }]}>{cancelLabel}</Text>
            </TouchableOpacity>
            <TouchableOpacity
              onPress={() => { onCancel(); onConfirm(); }}
              style={[S.btn, { borderColor: danger ? theme.danger : theme.accent, backgroundColor: danger ? theme.danger : theme.accent }]}
              accessibilityLabel={confirmLabel}
            >
              <Text style={[S.btnText, { color: danger ? '#FFFFFF' : theme.onAccent }]}>{confirmLabel}</Text>
            </TouchableOpacity>
          </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  mask: { position: 'absolute', left: 0, right: 0, top: 0, bottom: 0, backgroundColor: 'rgba(40,16,26,0.5)' },
  card: {
    marginHorizontal: 26,
    marginTop: '38%',
    borderWidth: 1,
    borderRadius: 20,
    padding: 18,
  },
  title: { fontSize: 16, fontWeight: '700', marginBottom: 8 },
  message: { fontSize: 12, lineHeight: 19 },
  warn: { fontSize: 10, marginTop: 10 },
  actions: { flexDirection: 'row', gap: 8, marginTop: 14 },
  btn: { flex: 1, borderWidth: 1, borderRadius: 11, paddingVertical: 10, alignItems: 'center' },
  btnText: { fontSize: 13, fontWeight: '700' },
});
