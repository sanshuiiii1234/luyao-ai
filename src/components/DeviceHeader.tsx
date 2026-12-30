import React, { useEffect, useRef } from 'react';
import { Animated, StyleSheet, TouchableOpacity, View } from 'react-native';
import { Txt as Text } from './Txt';
import type { DeviceState } from '../types';
import { STATE_LABELS, PERSONA_NAME } from '../constants/persona';
import type { Theme } from '../constants/theme';

interface Props {
  theme: Theme;
  state: DeviceState;
  mode: 'demo' | 'agent';
  memoryCount: number;
  statusText?: string;
  onOpenXiaozhi?: () => void;
  onOpenCamera: () => void;
  onOpenMemory: () => void;
  onOpenSettings: () => void;
}

export function DeviceHeader({ theme, state, mode, memoryCount, statusText, onOpenXiaozhi, onOpenCamera, onOpenMemory, onOpenSettings }: Props) {
  const blink = useRef(new Animated.Value(1)).current;
  const pulse = useRef(new Animated.Value(0.55)).current;

  useEffect(() => {
    const blinkLoop = Animated.loop(
      Animated.sequence([
        Animated.delay(2600),
        Animated.timing(blink, { toValue: 0.08, duration: 110, useNativeDriver: true }),
        Animated.timing(blink, { toValue: 1, duration: 130, useNativeDriver: true }),
      ]),
    );
    blinkLoop.start();
    return () => blinkLoop.stop();
  }, [blink]);

  useEffect(() => {
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(pulse, { toValue: 1, duration: 900, useNativeDriver: true }),
        Animated.timing(pulse, { toValue: 0.35, duration: 900, useNativeDriver: true }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [pulse]);

  const ledColor =
    state === 'recording' ? theme.ledRed :
    state === 'thinking' ? theme.ledGreen :
    state === 'resonance' ? theme.accent :
    theme.ledWhite;

  const ledActive = state !== 'idle';

  return (
    <View style={styles.wrap}>
      <View style={[styles.camera, { backgroundColor: theme.border }]} />
      <View style={styles.row}>
        <Animated.View style={[styles.eyes, { opacity: blink }]}>
          <View style={[styles.eye, { backgroundColor: theme.ink }]} />
          <View style={[styles.eye, { backgroundColor: theme.ink }]} />
        </Animated.View>

        <View style={styles.titleBox}>
          <Text style={[styles.title, { color: theme.ink }]}>{PERSONA_NAME}</Text>
          <View style={[styles.modeBadge, { backgroundColor: theme.accentSoft }]}>
            <Text style={[styles.modeText, { color: theme.accent }]}>
              {mode === 'demo' ? '离线演示' : '自接 Agent'}
            </Text>
          </View>
        </View>

        <Animated.View style={[styles.led, { backgroundColor: ledColor, opacity: ledActive ? pulse : 0.6 }]} />

        {onOpenXiaozhi ? (
          <TouchableOpacity
            style={[styles.chip, { borderColor: theme.accent, backgroundColor: theme.accentSoft }]}
            onPress={onOpenXiaozhi}
            accessibilityLabel="小智模式"
          >
            <Text style={[styles.chipText, { color: theme.accent }]}>小智</Text>
          </TouchableOpacity>
        ) : null}
        <TouchableOpacity style={[styles.chip, { borderColor: theme.border }]} onPress={onOpenCamera} accessibilityLabel="让她看一眼">
          <Text style={[styles.chipText, { color: theme.muted }]}>看一眼</Text>
        </TouchableOpacity>
        <TouchableOpacity style={[styles.chip, { borderColor: theme.border }]} onPress={onOpenMemory} accessibilityLabel="记忆">
          <Text style={[styles.chipText, { color: theme.muted }]}>记忆 {memoryCount}</Text>
        </TouchableOpacity>
        <TouchableOpacity style={[styles.chip, { borderColor: theme.border }]} onPress={onOpenSettings} accessibilityLabel="设置">
          <Text style={[styles.chipText, { color: theme.muted }]}>设置</Text>
        </TouchableOpacity>
      </View>
      <Text style={[styles.status, { color: ledActive ? theme.accent : theme.faint }]} numberOfLines={1}>
        {statusText || STATE_LABELS[state]}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { paddingHorizontal: 18, paddingTop: 10, paddingBottom: 10, borderBottomWidth: 1 },
  camera: { width: 8, height: 8, borderRadius: 4, alignSelf: 'center', marginBottom: 8 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  eyes: { flexDirection: 'row', gap: 4, alignItems: 'center' },
  eye: { width: 9, height: 15, borderRadius: 5 },
  titleBox: { flexDirection: 'row', alignItems: 'center', gap: 6, flex: 1 },
  title: { fontSize: 18, fontWeight: '700', letterSpacing: 2 },
  modeBadge: { paddingHorizontal: 7, paddingVertical: 2, borderRadius: 8 },
  modeText: { fontSize: 10, fontWeight: '600' },
  led: { width: 8, height: 8, borderRadius: 4, marginRight: 2 },
  chip: { borderWidth: 1, borderRadius: 12, paddingHorizontal: 9, paddingVertical: 4 },
  chipText: { fontSize: 11, fontWeight: '500' },
  status: { fontSize: 11, marginTop: 7, letterSpacing: 0.4 },
});
