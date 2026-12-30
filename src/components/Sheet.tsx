import React from 'react';
import { Keyboard, Modal, Pressable, ScrollView, StyleSheet, TouchableOpacity, View } from 'react-native';
import { Txt as Text } from './Txt';
import { TOP_INSET } from '../constants/insets';
import type { Theme } from '../constants/theme';
import { useScaledStyles } from '../constants/display';

interface Props {
  visible: boolean;
  title: string;
  theme: Theme;
  onClose: () => void;
  children: React.ReactNode;
  /** 全屏模式：内容很长的配置页用，避免窄面板里滚动到边界被系统拉伸回弹 */
  full?: boolean;
  /** 固定在标题栏下方、不随内容滚动的标签栏 */
  tabs?: React.ReactNode;
  /** 用独立系统窗口呈现：覆盖 WebView 等原生视图，避免图层被盖住 */
  modal?: boolean;
}

export function Sheet({ visible, title, theme, onClose, children, full, tabs, modal }: Props) {
  const S = useScaledStyles(styles);
  if (!visible) return null;
  const content = (
    <View style={StyleSheet.absoluteFill} pointerEvents="box-none">
      <Pressable style={[S.mask, { backgroundColor: 'rgba(80,32,50,0.36)' }]} onPress={onClose} />
      <View style={[S.panel, full && S.panelFull, { backgroundColor: theme.device, borderColor: full ? 'transparent' : theme.border }]}>
        <View style={[S.header, { borderColor: theme.border, paddingTop: full ? 13 + TOP_INSET : 13 }]}>
          <Text style={[S.title, { color: theme.ink }]}>{title}</Text>
          <TouchableOpacity onPress={onClose} hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }} style={S.close}>
            <Text style={[S.closeText, { color: theme.muted }]}>关闭</Text>
          </TouchableOpacity>
        </View>
        {tabs}
        <ScrollView
          style={S.body}
          contentContainerStyle={S.bodyContent}
          keyboardShouldPersistTaps="handled"
          onScrollBeginDrag={() => Keyboard.dismiss()}
          nestedScrollEnabled={false}
          overScrollMode="never"
          bounces={false}
          alwaysBounceVertical={false}
          decelerationRate="fast"
          showsVerticalScrollIndicator
        >
          {children}
        </ScrollView>
      </View>
    </View>
  );
  if (modal) {
    return (
      <Modal visible transparent animationType="slide" onRequestClose={onClose} statusBarTranslucent>
        {content}
      </Modal>
    );
  }
  return content;
}

const styles = StyleSheet.create({
  mask: StyleSheet.absoluteFill,
  panel: {
    position: 'absolute', left: 0, right: 0, bottom: 0,
    maxHeight: '86%', borderTopWidth: 1,
    borderTopLeftRadius: 22, borderTopRightRadius: 22,
    paddingTop: 4,
  },
  panelFull: {
    top: 0, maxHeight: undefined,
    borderTopLeftRadius: 0, borderTopRightRadius: 0, borderTopWidth: 0,
    paddingTop: 0,
  },
  header: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    paddingHorizontal: 18, paddingVertical: 13, borderBottomWidth: 1,
  },
  title: { fontSize: 16, fontWeight: '700' },
  close: { paddingHorizontal: 6, paddingVertical: 2 },
  closeText: { fontSize: 13 },
  body: { flex: 1 },
  bodyContent: { padding: 18, paddingBottom: 32 },
});
