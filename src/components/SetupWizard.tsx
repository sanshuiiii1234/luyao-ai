import React, { useEffect, useRef, useState } from 'react';
import { Modal, PanResponder, ScrollView, StyleSheet, TouchableOpacity, View } from 'react-native';
import { Txt as Text } from './Txt';
import type { Theme } from '../constants/theme';
import type { DisplayPrefs, ScreenShape } from '../constants/display';

interface Props {
  visible: boolean;
  theme: Theme;
  prefs: DisplayPrefs;
  onUpdate: (patch: Partial<DisplayPrefs>) => void;
  onFinish: () => void;
  /** 从设置里重开时可指定起始步骤 */
  initialStep?: 'shape' | 'tune';
}

const SHAPES: { key: ScreenShape; label: string; desc: string }[] = [
  { key: 'round', label: '圆形屏幕', desc: '圆屏手表 / Wear OS' },
  { key: 'square', label: '方形屏幕', desc: '方屏手表 / 小屏' },
  { key: 'phone', label: '手机竖屏', desc: '常规手机 / 平板' },
];

function ShapeIcon({ shape, active, theme }: { shape: ScreenShape; active: boolean; theme: Theme }) {
  const color = active ? theme.accent : theme.faint;
  const size = 44;
  return (
    <View style={[styles.iconBox, { width: size, height: size, borderRadius: shape === 'round' ? size / 2 : 11, borderColor: color, borderWidth: 2 }]}>
      <View style={[styles.iconDot, { backgroundColor: color }]} />
    </View>
  );
}

function Slider({
  label, hint, value, min, max, step, theme, onChange,
}: {
  label: string; hint: string; value: number; min: number; max: number; step: number;
  theme: Theme; onChange: (v: number) => void;
}) {
  const trackRef = useRef<any>(null);
  const clampStep = (raw: number) => {
    const snapped = Math.round(Math.min(max, Math.max(min, raw)) / step) * step;
    return Math.round(snapped * 100) / 100;
  };
  const pan = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      onPanResponderGrant: (e) => {
        const node = trackRef.current;
        if (!node) return;
        node.measure((_x: number, _y: number, w: number) => {
          if (w > 0) onChange(clampStep(min + (e.nativeEvent.locationX / w) * (max - min)));
        });
      },
      onPanResponderMove: (e) => {
        const node = trackRef.current;
        if (!node) return;
        node.measure((_x: number, _y: number, w: number) => {
          if (w > 0) onChange(clampStep(min + (e.nativeEvent.locationX / w) * (max - min)));
        });
      },
    }),
  ).current;
  const pct = ((value - min) / (max - min)) * 100;
  return (
    <View style={styles.sliderBlock}>
      <View style={styles.rowBetween}>
        <Text style={[styles.sliderLabel, { color: theme.ink }]}>{label}</Text>
        <Text style={[styles.sliderValue, { color: theme.accent }]}>{Math.round(value * 100)}%</Text>
      </View>
      <Text style={[styles.sliderHint, { color: theme.faint }]}>{hint}</Text>
      <View style={styles.sliderRow}>
        <TouchableOpacity onPress={() => onChange(clampStep(value - step))} style={[styles.stepBtn, { borderColor: theme.border, backgroundColor: theme.screen }]}>
          <Text style={[styles.stepText, { color: theme.muted }]}>−</Text>
        </TouchableOpacity>
        <View ref={trackRef} {...pan.panHandlers} style={[styles.track, { backgroundColor: theme.border, marginHorizontal: 10 }]}>
          <View style={[styles.trackFill, { width: `${pct}%`, backgroundColor: theme.accent }]} />
          <View style={[styles.thumb, { left: `${pct}%`, backgroundColor: theme.accent, borderColor: theme.device }]} />
        </View>
        <TouchableOpacity onPress={() => onChange(clampStep(value + step))} style={[styles.stepBtn, { borderColor: theme.border, backgroundColor: theme.screen }]}>
          <Text style={[styles.stepText, { color: theme.muted }]}>+</Text>
        </TouchableOpacity>
      </View>
    </View>
  );
}

/** 首次启动适配向导：先确认屏幕形状，再调节 UI 大小与显示密度（等效 DPI） */
export function SetupWizard({ visible, theme, prefs, onUpdate, onFinish, initialStep = 'shape' }: Props) {
  const [step, setStep] = useState<'shape' | 'tune'>(initialStep);
  const [shape, setShape] = useState<ScreenShape>(prefs.shape === 'auto' ? prefs.detected : prefs.shape);
  useEffect(() => {
    if (!visible) return;
    setStep(initialStep);
    setShape(prefs.shape === 'auto' ? prefs.detected : prefs.shape);
  }, [visible, initialStep]);
  const sizeScale = prefs.uiScale * prefs.densityScale;
  const inset = shape === 'round' ? prefs.roundInset : 12;

  if (!visible) return null;

  const finish = () => {
    onUpdate({ shape, initialized: true, ...(shape === 'round' ? { detected: 'round' as ScreenShape } : {}) });
    onFinish();
  };

  return (
    <Modal visible transparent animationType="fade" statusBarTranslucent onRequestClose={() => {}}>
      <View style={styles.mask}>
        <View style={[styles.card, { backgroundColor: theme.device, borderColor: theme.border }]}>
          <Text style={[styles.title, { color: theme.ink }]}>屏幕适配设置</Text>
          <Text style={[styles.sub, { color: theme.faint }]}>
            {step === 'shape'
              ? '第一步：请确认你的屏幕形状，图标会按屏幕自动排布。'
              : '第二步：调节 UI 大小与显示密度，实时预览直到舒服为止。'}
          </Text>

          {step === 'shape' ? (
            <View style={styles.shapeList}>
              {SHAPES.map((s) => {
                const active = shape === s.key;
                const detected = prefs.detected === s.key;
                return (
                  <TouchableOpacity
                    key={s.key}
                    onPress={() => setShape(s.key)}
                    style={[styles.shapeCard, {
                      borderColor: active ? theme.accent : theme.border,
                      backgroundColor: active ? theme.accentSoft : theme.screen,
                    }]}
                  >
                    <ShapeIcon shape={s.key} active={active} theme={theme} />
                    <View style={{ flex: 1 }}>
                      <View style={styles.rowBetween}>
                        <Text style={[styles.shapeLabel, { color: active ? theme.accent : theme.ink }]}>{s.label}</Text>
                        {detected ? <Text style={[styles.detected, { color: theme.accent }]}>已检测到</Text> : null}
                      </View>
                      <Text style={[styles.shapeDesc, { color: theme.faint }]}>{s.desc}</Text>
                    </View>
                  </TouchableOpacity>
                );
              })}
            </View>
          ) : (
            <ScrollView showsVerticalScrollIndicator={false} bounces={false} style={styles.tuneBody}>
              <View style={[styles.preview, {
                backgroundColor: theme.screen, borderColor: theme.border,
                borderRadius: shape === 'round' ? 130 : 20,
                paddingHorizontal: inset, paddingVertical: inset,
              }]}>
                <Text style={[styles.previewTitle, { color: theme.ink }]}>路遥 · 预览</Text>
                <Text style={[styles.previewBody, { color: theme.muted }]}>文字、按钮与间距会按你的设置同步缩放。</Text>
                <TouchableOpacity style={[styles.previewBtn, { backgroundColor: theme.accent, height: Math.round(38 * sizeScale), borderRadius: Math.round(10 * sizeScale) }]}>
                  <Text style={[styles.previewBtnText, { color: theme.onAccent }]}>按住说话</Text>
                </TouchableOpacity>
              </View>

              <Slider
                label="UI 大小" hint="放大或缩小按钮、间距与卡片"
                value={prefs.uiScale} min={0.75} max={1.4} step={0.05} theme={theme}
                onChange={(uiScale) => onUpdate({ uiScale })}
              />
              <Slider
                label="显示密度（等效 DPI）" hint="仅作用于本应用，不影响系统其它应用"
                value={prefs.densityScale} min={0.85} max={1.2} step={0.05} theme={theme}
                onChange={(densityScale) => onUpdate({ densityScale })}
              />
              <Slider
                label="字体大小" hint="单独微调文字，避免大屏字太小"
                value={prefs.fontScale} min={0.85} max={1.3} step={0.05} theme={theme}
                onChange={(fontScale) => onUpdate({ fontScale })}
              />
              {shape === 'round' ? (
                <Slider
                  label="圆屏边缘内收" hint="圆角被裁切时调大，内容更靠内"
                  value={prefs.roundInset} min={0} max={48} step={2} theme={theme}
                  onChange={(roundInset) => onUpdate({ roundInset })}
                />
              ) : null}
              <TouchableOpacity
                onPress={() => onUpdate({ uiScale: 1, densityScale: 1, fontScale: 1, roundInset: 22 })}
                style={[styles.resetBtn, { borderColor: theme.border }]}
              >
                <Text style={[styles.resetText, { color: theme.muted }]}>恢复默认大小</Text>
              </TouchableOpacity>
            </ScrollView>
          )}

          <View style={styles.actions}>
            {step === 'tune' ? (
              <TouchableOpacity
                onPress={() => setStep('shape')}
                style={[styles.btn, { borderColor: theme.border, backgroundColor: theme.screen }]}
              >
                <Text style={[styles.btnText, { color: theme.muted }]}>上一步</Text>
              </TouchableOpacity>
            ) : null}
            <TouchableOpacity
              onPress={() => (step === 'shape' ? setStep('tune') : finish())}
              style={[styles.btn, { borderColor: theme.accent, backgroundColor: theme.accent }]}
            >
              <Text style={[styles.btnText, { color: theme.onAccent }]}>
                {step === 'shape' ? '下一步：调节大小' : '完成适配'}
              </Text>
            </TouchableOpacity>
          </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  mask: { flex: 1, backgroundColor: 'rgba(20,12,16,0.62)', justifyContent: 'center', alignItems: 'center', padding: 18 },
  card: { width: '100%', maxWidth: 380, maxHeight: '90%', borderWidth: 1, borderRadius: 20, padding: 18 },
  title: { fontSize: 18, fontWeight: '700', textAlign: 'center' },
  sub: { fontSize: 11, lineHeight: 17, textAlign: 'center', marginTop: 6, marginBottom: 14 },
  shapeList: { gap: 8 },
  shapeCard: { flexDirection: 'row', alignItems: 'center', gap: 12, borderWidth: 1, borderRadius: 14, padding: 12 },
  iconBox: { alignItems: 'center', justifyContent: 'center' },
  iconDot: { width: 8, height: 8, borderRadius: 4 },
  shapeLabel: { fontSize: 14, fontWeight: '700' },
  shapeDesc: { fontSize: 10, marginTop: 2 },
  detected: { fontSize: 10, fontWeight: '700' },
  rowBetween: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  tuneBody: { maxHeight: 460 },
  preview: { borderWidth: 1, alignItems: 'center', justifyContent: 'center', marginBottom: 12, minHeight: 128 },
  previewTitle: { fontSize: 15, fontWeight: '700' },
  previewBody: { fontSize: 11, marginTop: 5, marginBottom: 12, textAlign: 'center' },
  previewBtn: { paddingHorizontal: 22, alignItems: 'center', justifyContent: 'center' },
  previewBtnText: { fontSize: 13, fontWeight: '700' },
  sliderBlock: { marginBottom: 10 },
  sliderLabel: { fontSize: 13, fontWeight: '700' },
  sliderValue: { fontSize: 12, fontWeight: '700' },
  sliderHint: { fontSize: 10, marginTop: 2 },
  sliderRow: { flexDirection: 'row', alignItems: 'center', marginTop: 6 },
  stepBtn: { width: 30, height: 30, borderWidth: 1, borderRadius: 8, alignItems: 'center', justifyContent: 'center' },
  stepText: { fontSize: 16, fontWeight: '700' },
  track: { flex: 1, height: 6, borderRadius: 3 },
  trackFill: { height: 6, borderRadius: 3 },
  thumb: { position: 'absolute', top: -7, width: 20, height: 20, borderRadius: 10, marginLeft: -10, borderWidth: 2 },
  resetBtn: { alignSelf: 'center', borderWidth: 1, borderRadius: 8, paddingHorizontal: 12, paddingVertical: 5, marginTop: 2 },
  resetText: { fontSize: 11 },
  actions: { flexDirection: 'row', gap: 8, marginTop: 14 },
  btn: { flex: 1, borderWidth: 1, borderRadius: 11, paddingVertical: 11, alignItems: 'center' },
  btnText: { fontSize: 13, fontWeight: '700' },
});
