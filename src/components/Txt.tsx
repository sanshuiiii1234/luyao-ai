import React from 'react';
import { StyleSheet, Text as RNText } from 'react-native';
import type { TextProps, TextStyle } from 'react-native';
import { useFont } from '../constants/appearance';

/** 统一文本组件：自动应用用户自选字体与字号，不覆盖单个文本自己的颜色/字重等样式 */
export function Txt(props: TextProps) {
  const { fontFamily, fontScale } = useFont();
  const flat = StyleSheet.flatten(props.style) as TextStyle | undefined;
  const extra: TextStyle = {
    ...(fontFamily ? { fontFamily } : {}),
    ...(flat?.fontSize && fontScale !== 1
      ? { fontSize: Math.round(flat.fontSize * fontScale * 10) / 10 }
      : {}),
  };
  return <RNText {...props} style={[props.style, extra]} />;
}
