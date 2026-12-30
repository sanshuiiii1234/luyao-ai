import React from 'react';
import { Linking, Modal, Pressable, ScrollView, StyleSheet, TouchableOpacity, View } from 'react-native';
import { Txt as Text } from './Txt';
import { TOP_INSET } from '../constants/insets';
import type { Theme } from '../constants/theme';
import type { NoticeItem } from '../services/notice';
import { useScaledStyles } from '../constants/display';

interface Props {
  notice: NoticeItem | null;
  theme: Theme;
  onClose: () => void;
  onUpdate: () => void;
}

/** 冷启动站内通知弹窗：样式随主题，按钮行为由 notice.json 的 action 决定 */
export function NoticeDialog({ notice, theme, onClose, onUpdate }: Props) {
  const S = useScaledStyles(styles);
  if (!notice) return null;
  const action = notice.action || 'none';
  const primaryLabel = action === 'update' ? '前往更新' : action === 'link' ? '查看详情' : '知道了';
  const onPrimary = () => {
    if (action === 'update') {
      onClose();
      onUpdate();
    } else if (action === 'link' && notice.action_url) {
      void Linking.openURL(notice.action_url).catch(() => {});
      onClose();
    } else {
      onClose();
    }
  };

  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose}>
      <View style={StyleSheet.absoluteFill} pointerEvents="box-none">
        <Pressable style={S.mask} onPress={onClose} />
        <View style={[S.card, { backgroundColor: theme.device, borderColor: theme.border, marginTop: 70 + TOP_INSET }]}>
          <Text style={[S.title, { color: theme.ink }]}>{notice.title}</Text>
          <ScrollView style={S.body} showsVerticalScrollIndicator bounces={false}>
            <Text selectable style={[S.text, { color: theme.muted }]}>{notice.body}</Text>
          </ScrollView>
          <View style={S.actions}>
            {action !== 'none' ? (
              <TouchableOpacity
                onPress={onClose}
                style={[S.btn, { borderColor: theme.border, backgroundColor: theme.screen }]}
              >
                <Text style={[S.btnText, { color: theme.muted }]}>知道了</Text>
              </TouchableOpacity>
            ) : null}
            <TouchableOpacity
              onPress={onPrimary}
              style={[S.btn, { borderColor: theme.accent, backgroundColor: theme.accent }]}
            >
              <Text style={[S.btnText, { color: theme.onAccent }]}>{primaryLabel}</Text>
            </TouchableOpacity>
          </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  mask: { position: 'absolute', left: 0, right: 0, top: 0, bottom: 0, backgroundColor: 'rgba(80,32,50,0.42)' },
  card: {
    marginHorizontal: 28,
    borderWidth: 1,
    borderRadius: 20,
    padding: 18,
    maxHeight: '72%',
  },
  title: { fontSize: 16, fontWeight: '700', marginBottom: 10 },
  body: { maxHeight: 320 },
  text: { fontSize: 12, lineHeight: 19 },
  actions: { flexDirection: 'row', gap: 8, marginTop: 14 },
  btn: { flex: 1, borderWidth: 1, borderRadius: 11, paddingVertical: 10, alignItems: 'center' },
  btnText: { fontSize: 13, fontWeight: '700' },
});
