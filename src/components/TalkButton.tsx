import React, { useEffect, useRef, useState } from 'react';
import { PanResponder, StyleSheet, View } from 'react-native';
import { Txt as Text } from './Txt';
import type { Theme } from '../constants/theme';
import { useScaledStyles } from '../constants/display';

interface Props {
  theme: Theme;
  recording: boolean;
  disabled?: boolean;
  /** 按下开始录音；返回 false 表示未就绪（未连接/无权限），按钮随即复位 */
  onStart: () => Promise<boolean | void> | boolean | void;
  /** 松手结束；cancel=true 表示上滑取消 */
  onFinish: (cancel: boolean) => void;
}

/** 上滑超过该距离进入「松开取消」 */
const CANCEL_DY = -70;
const MAX_MS = 60_000;

/**
 * 微信式语音条：占满底部一行，按住录音、松手发送、上滑取消。
 * 左侧的「语音 / 键盘」胶囊负责在语音条与文字输入框之间切换。
 */
export function TalkButton({ theme, recording, disabled, onStart, onFinish }: Props) {
  const S = useScaledStyles(styles);
  const [pressed, setPressed] = useState(false);
  const [cancelArmed, setCancelArmed] = useState(false);
  const [seconds, setSeconds] = useState(0);
  const activeRef = useRef(false);
  const startAtRef = useRef(0);
  const cancelRef = useRef(false);
  const disabledRef = useRef(!!disabled);
  const onStartRef = useRef(onStart);
  const onFinishRef = useRef(onFinish);

  disabledRef.current = !!disabled;
  onStartRef.current = onStart;
  onFinishRef.current = onFinish;

  const active = pressed || recording;

  useEffect(() => {
    if (!active) {
      setCancelArmed(false);
      setSeconds(0);
      return;
    }
    const timer = setInterval(() => {
      const elapsed = Date.now() - startAtRef.current;
      setSeconds(Math.floor(elapsed / 1000));
      if (elapsed >= MAX_MS && activeRef.current) {
        activeRef.current = false;
        setPressed(false);
        setCancelArmed(false);
        onFinishRef.current(false);
      }
    }, 250);
    return () => clearInterval(timer);
  }, [active]);

  const panRef = useRef<ReturnType<typeof PanResponder.create> | null>(null);
  if (!panRef.current) {
    const end = (cancel: boolean) => {
      if (!activeRef.current) return;
      activeRef.current = false;
      cancelRef.current = false;
      setPressed(false);
      setCancelArmed(false);
      onFinishRef.current(cancel);
    };
    panRef.current = PanResponder.create({
      onStartShouldSetPanResponder: () => !disabledRef.current,
      onMoveShouldSetPanResponder: () => activeRef.current,
      onPanResponderTerminationRequest: () => false,
      onPanResponderGrant: () => {
        if (disabledRef.current) return;
        activeRef.current = true;
        cancelRef.current = false;
        startAtRef.current = Date.now();
        setPressed(true);
        setCancelArmed(false);
        Promise.resolve(onStartRef.current())
          .then((ok) => {
            if (ok === false && activeRef.current) {
              activeRef.current = false;
              setPressed(false);
            }
          })
          .catch(() => {
            if (activeRef.current) {
              activeRef.current = false;
              setPressed(false);
            }
          });
      },
      onPanResponderMove: (_, g) => {
        const armed = g.dy < CANCEL_DY;
        if (armed !== cancelRef.current) {
          cancelRef.current = armed;
          setCancelArmed(armed);
        }
      },
      onPanResponderRelease: (_, g) => end(g.dy < CANCEL_DY),
      onPanResponderTerminate: () => end(true),
    });
  }

  return (
    <View style={[S.wrap, { opacity: disabled ? 0.55 : 1 }]} {...panRef.current.panHandlers}>
      <View
        pointerEvents="none"
        style={[
          S.pill,
          {
            borderColor: cancelArmed ? theme.danger : active ? theme.accent : theme.border,
            backgroundColor: cancelArmed ? '#FFE3E6' : active ? theme.accentSoft : theme.input,
          },
        ]}
      >
        {cancelArmed ? (
          <Text style={[S.label, { color: theme.danger }]}>松开 取消</Text>
        ) : active ? (
          <View style={S.liveRow}>
            <View style={S.wave}>
              <View style={[S.bar, { height: 8, backgroundColor: theme.accent }]} />
              <View style={[S.bar, { height: 14, backgroundColor: theme.accent }]} />
              <View style={[S.bar, { height: 10, backgroundColor: theme.accent }]} />
              <View style={[S.bar, { height: 16, backgroundColor: theme.accent }]} />
            </View>
            <Text style={[S.label, { color: theme.accent }]}>松手发送 · {seconds}s</Text>
          </View>
        ) : (
          <View style={S.liveRow}>
            <View style={[S.micDot, { backgroundColor: theme.accent }]} />
            <Text style={[S.label, { color: theme.ink }]}>按住 说话</Text>
          </View>
        )}
      </View>
      {active && !cancelArmed ? (
        <Text pointerEvents="none" style={[S.tip, { color: theme.faint }]}>上滑取消</Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  pill: {
    alignSelf: 'stretch', height: 42, borderRadius: 21, borderWidth: 1,
    alignItems: 'center', justifyContent: 'center',
  },
  liveRow: { flexDirection: 'row', alignItems: 'center', gap: 7 },
  label: { fontSize: 14, fontWeight: '600', letterSpacing: 0.3 },
  micDot: { width: 7, height: 7, borderRadius: 4 },
  wave: { flexDirection: 'row', alignItems: 'center', gap: 2 },
  bar: { width: 3, borderRadius: 2 },
  tip: { position: 'absolute', bottom: -15, fontSize: 10 },
});
