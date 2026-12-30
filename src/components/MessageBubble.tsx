import React, { useEffect, useRef, useState } from 'react';
import { Image, StyleSheet, View } from 'react-native';
import { Txt as Text } from './Txt';
import type { Message } from '../types';
import type { Theme } from '../constants/theme';
import { useScaledStyles } from '../constants/display';

interface Props {
  message: Message;
  theme: Theme;
  animate: boolean;
}

export function MessageBubble({ message, theme, animate }: Props) {
  const S = useScaledStyles(styles);
  const [shown, setShown] = useState(animate ? '' : message.text);
  const idx = useRef(0);

  useEffect(() => {
    if (!animate) {
      setShown(message.text);
      return;
    }
    idx.current = 0;
    setShown('');
    const timer = setInterval(() => {
      idx.current += 1;
      setShown(message.text.slice(0, idx.current));
      if (idx.current >= message.text.length) clearInterval(timer);
    }, 26);
    return () => clearInterval(timer);
  }, [animate, message.text]);

  const isUser = message.role === 'user';

  return (
    <View style={[S.row, isUser ? S.rowUser : S.rowLuyao]}>
      <View
        style={[
          S.bubble,
          {
            backgroundColor: isUser ? theme.userBubble : theme.luyaoBubble,
            borderColor: isUser ? theme.userBubble : (message.resonance ? theme.accent : theme.border),
            borderWidth: !isUser && message.resonance ? 1.4 : 1,
          },
          isUser ? S.bubbleUser : S.bubbleLuyao,
        ]}
      >
        {message.imageUri ? (
          <Image
            source={{ uri: message.imageUri }}
            style={[S.photo, { borderColor: theme.border }]}
            resizeMode="cover"
          />
        ) : null}
        <Text style={[S.text, { color: isUser ? theme.userInk : theme.ink }]}>{shown || (animate ? '…' : '')}</Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', marginBottom: 10, paddingHorizontal: 2 },
  rowUser: { justifyContent: 'flex-end' },
  rowLuyao: { justifyContent: 'flex-start' },
  bubble: {
    maxWidth: '84%', borderRadius: 14, paddingHorizontal: 13, paddingVertical: 9,
    shadowColor: '#E05C84', shadowOpacity: 0.10, shadowRadius: 8, shadowOffset: { width: 0, height: 2 },
    elevation: 1,
  },
  bubbleUser: { borderBottomRightRadius: 5 },
  bubbleLuyao: { borderBottomLeftRadius: 5 },
  photo: { width: 150, height: 112, borderRadius: 10, borderWidth: 1, marginBottom: 6 },
  text: { fontSize: 14, lineHeight: 21 },
});
