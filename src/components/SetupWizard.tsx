import React, { useEffect, useRef, useState } from 'react';
import { Modal, PanResponder, ScrollView, StyleSheet, TouchableOpacity, View } from 'react-native';
import { Txt as Text } from './Txt';
import type { Theme } from '../constants/theme';
import { recommendedScaleFor, useScaledStyles, wizardScaleOf, type DisplayPrefs, type ScreenShape } from '../constants/display';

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

const shapeLabel = (shape: ScreenShape) => SHAPES.find((s) => s.key === shape)?.label ?? shape;

function ShapeIcon({ shape, active, theme, S }: { shape: ScreenShape; active: boolean; theme: Theme; S: any }) {
  const color = active ? theme.accent : theme.faint;
  const size = 44 * (S.iconBox?.width ? S.iconBox.width / 44 : 1);
  return (
    <View style={[S.iconBox, { width: size, height: size, borderRadius: shape === 'round' ? size / 2 : 11, borderColor: color, borderWidth: 2 }]}>
      <View style={[S.iconDot, { backgroundColor: color }]} />
    </View>
  );
}

function Slider({
  label, hint, value, min, max, step, theme, S, onChange,
}: {
  label: string; hint: string; value: number; min: number; max: number; step: number;
  theme: Theme; S: any; onChange: (v: number) => void;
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
    <View style={S.sliderBlock}>
      <View style={S.rowBetween}>
        <Text style={[S.sliderLabel, { color: theme.ink }]}>{label}</Text>
        <Text style={[S.sliderValue, { color: theme.accent }]}>{Math.round(value * 100)}%</Text>
      </View>
      <Text style={[S.sliderHint, { color: theme.faint }]}>{hint}</Text>
      <View style={S.sliderRow}>
        <TouchableOpacity onPress={() => onChange(clampStep(value - step))} style={[S.stepBtn, { borderColor: theme.border, backgroundColor: theme.screen }]}>
          <Text style={[S.stepText, { color: theme.muted }]}>−</Text>
        </TouchableOpacity>
        <View ref={trackRef} {...pan.panHandlers} style={[S.track, { backgroundColor: theme.border, marginHorizontal: S.track?.marginHorizontal ?? 10 }]}>
          <View style={[S.trackFill, { width: `${pct}%`, backgroundColor: theme.accent }]} />
          <View style={[S.thumb, { left: `${pct}%`, backgroundColor: theme.accent, borderColor: theme.device }]} />
        </View>
        <TouchableOpacity onPress={() => onChange(clampStep(value + step))} style={[S.stepBtn, { borderColor: theme.border, backgroundColor: theme.screen }]}>
          <Text style={[S.stepText, { color: theme.muted }]}>+</Text>
        </TouchableOpacity>
      </View>
    </View>
  );
}

/** 首次启动适配向导：先确认屏幕形状，再通过整体缩放把界面缩小到适应屏幕 */
export function SetupWizard({ visible, theme, prefs, onUpdate, onFinish, initialStep = 'shape' }: Props) {
  const [step, setStep] = useState<'shape' | 'tune'>(initialStep);
  const [shape, setShape] = useState<ScreenShape>(prefs.shape === 'auto' ? prefs.detected : prefs.shape);
  useEffect(() => {
    if (!visible) return;
    setStep(initialStep);
    const initialShape = prefs.shape === 'auto' ? prefs.detected : prefs.shape;
    setShape(initialShape);
    // 首次使用：自动检测已选好屏幕形状，这里补上对应的推荐整体缩放
    if (!prefs.initialized) {
      onUpdate({
        ...recommendedScaleFor(initialShape),
        roundInset: initialShape === 'round' ? 22 : 12,
      });
    }
  }, [visible, initialStep]);
  const sizeScale = prefs.uiScale * prefs.densityScale;
  // 向导自身跟随缩小，但保留最小可操作比例；预览区按真实整体缩放展示
  const S = useScaledStyles(styles, wizardScaleOf(sizeScale));
  const inset = shape === 'round' ? prefs.roundInset : 12;
  const previewScale = Math.max(0.45, sizeScale);

  if (!visible) return null;

  const finish = () => {
    onUpdate({ shape, initialized: true });
    onFinish();
  };

  return (
    <Modal visible transparent animationType="fade" statusBarTranslucent onRequestClose={() => {}}>
      <View style={S.mask}>
        <View style={[S.card, { backgroundColor: theme.device, borderColor: theme.border }]}>
          <Text style={[S.title, { color: theme.ink }]}>屏幕适配设置</Text>
          <View style={[S.autoBanner, { backgroundColor: theme.accentSoft, borderColor: theme.accent }]}>
            <Text style={[S.autoTitle, { color: theme.accent }]}>
              {`已自动识别：${prefs.deviceModel ? `${prefs.deviceModel} · ` : ''}${shapeLabel(shape)}`}
            </Text>
            <Text style={[S.autoSub, { color: theme.muted }]}>
              {`已自动选择对应屏幕形状，并套用推荐整体缩放 ${Math.round(prefs.uiScale * prefs.densityScale * 100)}%`}
            </Text>
          </View>
          <Text style={[S.sub, { color: theme.faint }]}>
            {step === 'shape'
              ? '如果识别有误，可手动更正屏幕形状；选择后会套用对应的推荐缩放。'
              : '调节整体缩放（UI 大小与 DPI），把界面整体缩小以适应屏幕，实时预览直到合适。'}
          </Text>

          {step === 'shape' ? (
            <View style={S.shapeList}>
              {SHAPES.map((s) => {
                const active = shape === s.key;
                const detected = prefs.detected === s.key;
                return (
                  <TouchableOpacity
                    key={s.key}
                    onPress={() => {
                      setShape(s.key);
                      onUpdate({
                        ...recommendedScaleFor(s.key),
                        roundInset: s.key === 'round' ? 22 : 12,
                      });
                    }}
                    style={[S.shapeCard, {
                      borderColor: active ? theme.accent : theme.border,
                      backgroundColor: active ? theme.accentSoft : theme.screen,
                    }]}
                  >
                    <ShapeIcon shape={s.key} active={active} theme={theme} S={S} />
                    <View style={{ flex: 1 }}>
                      <View style={S.rowBetween}>
                        <Text style={[S.shapeLabel, { color: active ? theme.accent : theme.ink }]}>{s.label}</Text>
                        {detected ? <Text style={[S.detected, { color: theme.accent }]}>已检测到</Text> : null}
                      </View>
                      <Text style={[S.shapeDesc, { color: theme.faint }]}>{s.desc}</Text>
                    </View>
                  </TouchableOpacity>
                );
              })}
            </View>
          ) : (
            <ScrollView showsVerticalScrollIndicator={false} bounces={false} style={S.tuneBody}>
              <View style={[S.preview, {
                backgroundColor: theme.screen, borderColor: theme.border,
                borderRadius: shape === 'round' ? 130 : 20,
                paddingHorizontal: inset, paddingVertical: inset,
              }]}>
                <Text style={[S.previewTitle, { color: theme.ink, fontSize: Math.round(15 * previewScale * 10) / 10 }]}>路遥 · 预览</Text>
                <Text style={[S.previewBody, { color: theme.muted, fontSize: Math.round(11 * previewScale * 10) / 10 }]}>文字、按钮与间距会整体同步缩小。</Text>
                <TouchableOpacity style={[S.previewBtn, {
                  backgroundColor: theme.accent,
                  height: Math.round(38 * previewScale),
                  paddingHorizontal: Math.round(22 * previewScale),
                  borderRadius: Math.round(10 * previewScale),
                }]}>
                  <Text style={[S.previewBtnText, { color: theme.onAccent, fontSize: Math.round(13 * previewScale * 10) / 10 }]}>按住说话</Text>
                </TouchableOpacity>
              </View>

              <Slider
                label="UI 大小" hint="整体缩小按钮、间距与卡片，以适配小屏"
                value={prefs.uiScale} min={0.55} max={1.3} step={0.05} theme={theme} S={S}
                onChange={(uiScale) => onUpdate({ uiScale })}
              />
              <Slider
                label="显示密度（等效 DPI）" hint="与 UI 大小叠加为整体缩放，仅作用于本应用"
                value={prefs.densityScale} min={0.75} max={1.2} step={0.05} theme={theme} S={S}
                onChange={(densityScale) => onUpdate({ densityScale })}
              />
              <Slider
                label="字体大小" hint="单独微调文字，避免整体缩小后字太小"
                value={prefs.fontScale} min={0.85} max={1.3} step={0.05} theme={theme} S={S}
                onChange={(fontScale) => onUpdate({ fontScale })}
              />
              {shape === 'round' ? (
                <Slider
                  label="圆屏边缘内收" hint="圆角被裁切时调大，内容更靠内"
                  value={prefs.roundInset} min={0} max={48} step={2} theme={theme} S={S}
                  onChange={(roundInset) => onUpdate({ roundInset })}
                />
              ) : null}
              <TouchableOpacity
                onPress={() => onUpdate({ ...recommendedScaleFor(shape), fontScale: 1, roundInset: shape === 'round' ? 22 : 12 })}
                style={[S.resetBtn, { borderColor: theme.border }]}
              >
                <Text style={[S.resetText, { color: theme.muted }]}>恢复推荐大小</Text>
              </TouchableOpacity>
            </ScrollView>
          )}

          <View style={S.actions}>
            {step === 'tune' ? (
              <TouchableOpacity
                onPress={() => setStep('shape')}
                style={[S.btn, { borderColor: theme.border, backgroundColor: theme.screen }]}
              >
                <Text style={[S.btnText, { color: theme.muted }]}>上一步</Text>
              </TouchableOpacity>
            ) : null}
            <TouchableOpacity
              onPress={() => (step === 'shape' ? setStep('tune') : finish())}
              style={[S.btn, { borderColor: theme.accent, backgroundColor: theme.accent }]}
            >
              <Text style={[S.btnText, { color: theme.onAccent }]}>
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
  autoBanner: { borderWidth: 1, borderRadius: 12, paddingHorizontal: 10, paddingVertical: 8, marginBottom: 10, alignItems: 'center' },
  autoTitle: { fontSize: 12, fontWeight: '700', textAlign: 'center' },
  autoSub: { fontSize: 10, marginTop: 3, textAlign: 'center' },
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
