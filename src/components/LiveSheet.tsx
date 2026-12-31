import React, { useEffect, useRef, useState } from 'react';
import { Animated, Easing, Image, Keyboard, KeyboardAvoidingView, Platform, StyleSheet, TextInput, TouchableOpacity, View } from 'react-native';
import { Txt as Text } from './Txt';
import type { TextInputInstance } from 'react-native';
import { WebView as RNWebView } from 'react-native-webview';
import type { WebViewMessageEvent } from 'react-native-webview';
import { TOP_INSET } from '../constants/insets';
import type { Theme } from '../constants/theme';
import type { RelayController } from '../hooks/useRelay';
import { clearLiveAvatar, loadLiveAvatar, pickLiveAvatar } from '../services/liveAvatar';
import {
  clearLive2dModel, importLive2dFolder, importLive2dZip, isLive2dSupported, live2dModelUrl, loadLive2dInfo,
  loadLiveMode, saveLiveMode, type Live2dInfo,
} from '../services/live2d';
import { Sheet } from './Sheet';
import { ConfirmDialog } from './ConfirmDialog';
import { TalkButton } from './TalkButton';
import { useScaledStyles } from '../constants/display';

// react-native-webview 的 props 类型是 iOS/Android/Windows 三份取交集，在 TS 6 下会收缩成 never，这里放宽成通用组件
const WebView = RNWebView as unknown as React.ForwardRefExoticComponent<any>;

const DEFAULT_AVATAR = require('../../assets/icon.png') as number;

/** Live2D 渲染页放在 APK 的 assets/live2d/index.html，不联网 */
const LIVE2D_PAGE = 'file:///android_asset/live2d/index.html';

interface Props {
  visible: boolean;
  theme: Theme;
  x: RelayController;
  showSettings: boolean;
  onOpenSettings: () => void;
  onCloseSettings: () => void;
  /** 打开「看看」相机，让路遥看到眼前画面 */
  onOpenCamera?: () => void;
  onClose: () => void;
}

/** 说话时在形象下方跳动的声波条 */
function SpeakBars({ theme }: { theme: Theme }) {
  const S = useScaledStyles(styles);
  const vals = useRef([0, 1, 2, 3, 4].map(() => new Animated.Value(0.4))).current;
  useEffect(() => {
    const loops = vals.map((v, i) => Animated.loop(Animated.sequence([
      Animated.timing(v, { toValue: 1, duration: 340 + i * 70, easing: Easing.inOut(Easing.quad), useNativeDriver: true }),
      Animated.timing(v, { toValue: 0.35, duration: 340 + i * 70, easing: Easing.inOut(Easing.quad), useNativeDriver: true }),
    ])));
    loops.forEach((l) => l.start());
    return () => loops.forEach((l) => l.stop());
  }, [vals]);
  return (
    <View style={S.bars} pointerEvents="none">
      {vals.map((v, i) => (
        <Animated.View
          key={i}
          style={[S.bar, { backgroundColor: theme.accent, transform: [{ scaleY: v }] }]}
        />
      ))}
    </View>
  );
}

type Live2dStatus = 'idle' | 'loading' | 'ready' | 'error';

/**
 * Live 路遥：全屏大舞台。
 * 舞台只留状态栏、话筒、收起和「设置」入口；导入 Live2D / 上传图片 / 恢复默认等个性化操作
 * 全部收进「设置」面板，让 Live2D 模型占满整个画面。
 */
export function LiveSheet({ visible, theme, x, showSettings, onOpenSettings, onCloseSettings, onOpenCamera, onClose }: Props) {
  const S = useScaledStyles(styles);
  const [askResetAvatar, setAskResetAvatar] = useState(false);
  const [avatarUri, setAvatarUri] = useState<string | null>(null);
  const [modelInfo, setModelInfo] = useState<Live2dInfo | null>(null);
  const [liveMode, setLiveMode] = useState<'live2d' | 'image'>('image');
  const [busy, setBusy] = useState<null | 'image' | 'zip' | 'folder' | 'reset'>(null);
  const [hint, setHint] = useState<string | null>(null);
  const [input, setInput] = useState('');
  const [typing, setTyping] = useState(false);
  const liveInputRef = useRef<TextInputInstance>(null);

  const [webReady, setWebReady] = useState(false);
  const [l2dStatus, setL2dStatus] = useState<Live2dStatus>('idle');
  const [l2dMessage, setL2dMessage] = useState<string | null>(null);
  const webRef = useRef<any>(null);

  const float = useRef(new Animated.Value(0)).current;
  const sway = useRef(new Animated.Value(0)).current;
  const beat = useRef(new Animated.Value(0)).current;
  const ringA = useRef(new Animated.Value(0)).current;
  const ringB = useRef(new Animated.Value(0)).current;

  const speaking = x.phase === 'speaking';
  const listening = x.phase === 'listening';
  const thinking = x.phase === 'thinking';
  const fast = speaking || listening;
  const useLive2d = !!modelInfo && liveMode === 'live2d';
  const l2dSupported = isLive2dSupported();

  useEffect(() => {
    if (!visible) {
      setWebReady(false);
      return;
    }
    let alive = true;
    setHint(null);
    setWebReady(false);
    setL2dStatus('idle');
    setL2dMessage(null);
    loadLiveAvatar()
      .then((uri) => { if (alive) setAvatarUri(uri); })
      .catch(() => {});
    Promise.all([loadLive2dInfo(), loadLiveMode()])
      .then(([info, mode]) => {
        if (!alive) return;
        setModelInfo(info);
        setLiveMode(mode ?? (info ? 'live2d' : 'image'));
      })
      .catch(() => {});
    return () => { alive = false; };
  }, [visible]);

  // 图片形象的动效：上下漂浮
  useEffect(() => {
    if (!visible) return;
    const loop = Animated.loop(Animated.sequence([
      Animated.timing(float, { toValue: 1, duration: 2300, easing: Easing.inOut(Easing.sin), useNativeDriver: true }),
      Animated.timing(float, { toValue: 0, duration: 2300, easing: Easing.inOut(Easing.sin), useNativeDriver: true }),
    ]));
    loop.start();
    return () => loop.stop();
  }, [visible, float]);

  // 图片形象的动效：轻微摇摆
  useEffect(() => {
    if (!visible) return;
    const loop = Animated.loop(Animated.sequence([
      Animated.timing(sway, { toValue: 1, duration: 3600, easing: Easing.inOut(Easing.sin), useNativeDriver: true }),
      Animated.timing(sway, { toValue: 0, duration: 3600, easing: Easing.inOut(Easing.sin), useNativeDriver: true }),
    ]));
    loop.start();
    return () => loop.stop();
  }, [visible, sway]);

  // 图片形象的呼吸律动：聆听和说话时更快
  useEffect(() => {
    if (!visible) return;
    const dur = fast ? 820 : 2100;
    beat.setValue(0);
    const loop = Animated.loop(Animated.sequence([
      Animated.timing(beat, { toValue: 1, duration: dur, easing: Easing.inOut(Easing.quad), useNativeDriver: true }),
      Animated.timing(beat, { toValue: 0, duration: dur, easing: Easing.inOut(Easing.quad), useNativeDriver: true }),
    ]));
    loop.start();
    return () => loop.stop();
  }, [visible, fast, beat]);

  // 图片形象背后的波纹
  useEffect(() => {
    if (!visible) return;
    const mk = (v: Animated.Value, delay: number) => Animated.loop(Animated.sequence([
      Animated.delay(delay),
      Animated.timing(v, { toValue: 1, duration: 2600, easing: Easing.out(Easing.quad), useNativeDriver: true }),
      Animated.timing(v, { toValue: 0, duration: 0, useNativeDriver: true }),
    ]));
    const a = mk(ringA, 0);
    const b = mk(ringB, 1300);
    a.start();
    b.start();
    return () => { a.stop(); b.stop(); };
  }, [visible, ringA, ringB]);

  // 渲染页就绪 / 切到 Live2D 模式 / 换模型时，把模型地址交给页面
  useEffect(() => {
    if (!visible || !webReady || !useLive2d || !modelInfo) return;
    setL2dStatus('loading');
    setL2dMessage(null);
    const url = live2dModelUrl(modelInfo);
    webRef.current?.injectJavaScript(`window.l2d && window.l2d.load(${JSON.stringify(url)});true;`);
  }, [visible, webReady, useLive2d, modelInfo]);

  // 把对话状态同步给模型：只有 speaking 时才驱动口型
  useEffect(() => {
    if (!visible || !webReady || !useLive2d || l2dStatus !== 'ready') return;
    webRef.current?.injectJavaScript(`window.l2d && window.l2d.setState(${JSON.stringify(x.phase)});true;`);
  }, [visible, webReady, useLive2d, l2dStatus, x.phase]);

  if (!visible) return null;

  const aiName = x.agentCfg.persona.aiName.trim() || '路遥';
  const stateLabel = listening ? '正在听你说…' : thinking ? '正在想…' : speaking ? '正在说话…' : '待机中';
  const stateColor = listening ? theme.ledRed : thinking ? theme.ledGreen : speaking ? theme.accent : theme.faint;

  const lastReply = [...x.messages].reverse().find((m) => m.role === 'luyao');
  const bubbleText = !x.apiReady
    ? '还没连上大模型呢，先回首页点右上角「设置」，填一个免费的 Key，再回来找我说话吧。'
    : lastReply?.text || '我在这里呀。按住下面的话筒和我说话吧，我会一直陪着你。';

  const onWebMessage = (e: WebViewMessageEvent) => {
    try {
      const msg = JSON.parse(e.nativeEvent.data) as { type?: string; message?: string };
      if (msg.type === 'ready') {
        setWebReady(true);
      } else if (msg.type === 'loading') {
        setL2dStatus('loading');
      } else if (msg.type === 'loaded') {
        setL2dStatus('ready');
        setL2dMessage(null);
      } else if (msg.type === 'error') {
        setL2dStatus('error');
        setL2dMessage(msg.message || '模型加载失败');
      }
    } catch {
      // 忽略非 JSON 消息
    }
  };

  const switchMode = async (mode: 'live2d' | 'image') => {
    setLiveMode(mode);
    await saveLiveMode(mode);
    if (mode === 'live2d') {
      setL2dStatus('loading');
      setL2dMessage(null);
    }
  };

  const onPickImage = async () => {
    if (busy) return;
    setBusy('image');
    setHint(null);
    try {
      const uri = await pickLiveAvatar();
      if (uri) {
        setAvatarUri(uri);
        await switchMode('image');
        setHint('已换上新的图片形象');
      }
    } catch (err) {
      setHint(`没换成：${err instanceof Error ? err.message : String(err) || '读取图片失败'}`);
    } finally {
      setBusy(null);
    }
  };

  const importModel = async (kind: 'zip' | 'folder') => {
    if (busy) return;
    setBusy(kind);
    setHint(null);
    try {
      const info = kind === 'zip' ? await importLive2dZip() : await importLive2dFolder();
      if (info) {
        setModelInfo(info);
        await switchMode('live2d');
        setHint(`已导入 ${info.name}${info.summary ? ' · ' + info.summary : ''}`);
      }
    } catch (err) {
      const raw = err instanceof Error ? err.message : String(err);
      setHint(`导入失败：${raw || '未知错误'}`);
    } finally {
      setBusy(null);
    }
  };

  const onReset = async () => {
    if (busy) return;
    setBusy('reset');
    try {
      await clearLiveAvatar();
      await clearLive2dModel();
      setAvatarUri(null);
      setModelInfo(null);
      await switchMode('image');
      setL2dStatus('idle');
      setHint('已恢复默认形象');
    } catch {
      setHint('恢复默认失败，请再试一次');
    } finally {
      setBusy(null);
    }
  };

  const sendLiveText = () => {
    const text = input.trim();
    if (!text || !x.apiReady) return;
    setInput('');
    x.sendText(text);
  };

  const charStyle = {
    transform: [
      { translateY: float.interpolate({ inputRange: [0, 1], outputRange: [3, -7] }) },
      { rotate: sway.interpolate({ inputRange: [0, 1], outputRange: ['-1.4deg', '1.4deg'] }) },
      { scale: beat.interpolate({ inputRange: [0, 1], outputRange: [1, 1.03] }) },
    ],
  };

  const ringStyle = (v: Animated.Value) => ({
    transform: [{ scale: v.interpolate({ inputRange: [0, 1], outputRange: [0.78, 1.26] }) }],
    opacity: v.interpolate({ inputRange: [0, 0.12, 1], outputRange: [0, 0.5, 0] }),
  });

  return (
    <View style={[S.root, { backgroundColor: theme.bg }]}>
      <View pointerEvents="none" style={[S.blob, S.blobTop, { backgroundColor: theme.header }]} />
      <View pointerEvents="none" style={[S.blob, S.blobBottom, { backgroundColor: theme.accentSoft }]} />

      <View style={[S.topBar, { paddingTop: 10 + TOP_INSET }]}>
        <View style={S.titleRow}>
          <Text numberOfLines={1} style={[S.title, { color: theme.ink }]}>Live · {aiName}</Text>
          <View style={[S.statePill, { backgroundColor: theme.surface, borderColor: theme.border }]}>
            <View style={[S.stateDot, { backgroundColor: stateColor }]} />
            <Text style={[S.stateText, { color: theme.accent }]}>{stateLabel}</Text>
          </View>
        </View>
        <View style={S.topActions}>
          {onOpenCamera ? (
            <TouchableOpacity
              onPress={onOpenCamera}
              hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
              style={[S.topBtn, { borderColor: theme.border, backgroundColor: theme.surface }]}
              accessibilityLabel="让她看看眼前的画面"
            >
              <Text style={[S.topBtnText, { color: theme.accent }]}>看看</Text>
            </TouchableOpacity>
          ) : null}
          <TouchableOpacity
            onPress={onOpenSettings}
            hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
            style={[S.topBtn, { borderColor: theme.accent, backgroundColor: theme.accentSoft }]}
            accessibilityLabel="Live 形象设置"
          >
            <Text style={[S.topBtnText, { color: theme.accent }]}>设置</Text>
          </TouchableOpacity>
          <TouchableOpacity
            onPress={onClose}
            hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
            style={[S.topBtn, { borderColor: theme.border, backgroundColor: theme.surface }]}
            accessibilityLabel="收起 Live 路遥"
          >
            <Text style={[S.topBtnText, { color: theme.muted }]}>收起</Text>
          </TouchableOpacity>
        </View>
      </View>

      <View style={S.stageArea}>
        {useLive2d ? (
          <View style={S.l2dStage} pointerEvents="box-none">
            {/* Live2D 只做展示、不需要点按：整块不接收触摸，避免 WebView 抢走手势导致「收起」和返回失效 */}
            <View style={S.l2dWebBox} pointerEvents="none">
              <WebView
                ref={webRef}
                source={{ uri: LIVE2D_PAGE }}
                style={S.l2dWeb}
                containerStyle={S.l2dWebContainer}
                originWhitelist={['*']}
                allowFileAccess
                allowFileAccessFromFileURLs
                allowUniversalAccessFromFileURLs
                javaScriptEnabled
                domStorageEnabled={false}
                focusable={false}
                scrollEnabled={false}
                overScrollMode="never"
                bounces={false}
                showsHorizontalScrollIndicator={false}
                showsVerticalScrollIndicator={false}
                onShouldStartLoadWithRequest={(req: { url?: string }) => {
                  const u = req?.url || '';
                  return u === LIVE2D_PAGE || u.startsWith('about:') || u.startsWith('data:') || u.startsWith('blob:');
                }}
                onMessage={onWebMessage}
                onError={() => {
                  setL2dStatus('error');
                  setL2dMessage('渲染页加载失败');
                }}
              />
            </View>
            {l2dStatus !== 'ready' ? (
              <View style={S.l2dOverlay} pointerEvents="none">
                <Text style={[S.l2dOverlayText, { color: l2dStatus === 'error' ? theme.danger : theme.muted }]}>
                  {l2dStatus === 'error' ? `模型没能显示：${l2dMessage || '未知错误'}` : '正在加载 Live2D 模型…'}
                </Text>
              </View>
            ) : null}
          </View>
        ) : (
          <View style={S.stageWrap}>
            <View style={[S.ringBase, { backgroundColor: theme.accentSoft }]} pointerEvents="none" />
            <Animated.View style={[S.ring, { borderColor: theme.accent }, ringStyle(ringA)]} pointerEvents="none" />
            <Animated.View style={[S.ring, { borderColor: theme.accent }, ringStyle(ringB)]} pointerEvents="none" />
            <Animated.View
              style={[
                S.charCard,
                { borderColor: theme.surface, backgroundColor: avatarUri ? theme.accentSoft : theme.surface },
                charStyle,
              ]}
            >
              <Image
                source={avatarUri ? { uri: avatarUri } : DEFAULT_AVATAR}
                style={S.charImg}
                resizeMode={avatarUri ? 'contain' : 'cover'}
              />
            </Animated.View>
            {speaking ? <SpeakBars theme={theme} /> : null}
          </View>
        )}

        <View style={[S.bubble, { backgroundColor: theme.surface, borderColor: theme.border }]} pointerEvents="none">
          <Text style={[S.bubbleText, { color: theme.ink }]} numberOfLines={2}>{bubbleText}</Text>
        </View>
      </View>

      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <View style={[S.bottomBar, { backgroundColor: theme.surface, borderTopColor: theme.border }]}>
          {x.notice ? <Text style={[S.hint, { color: theme.danger }]}>{x.notice}</Text> : null}
          {typing ? (
            <View style={S.talkRow}>
              <TextInput
                ref={liveInputRef}
                value={input}
                onChangeText={setInput}
                placeholder="和路遥说点什么…"
                placeholderTextColor={theme.faint}
                multiline
                maxLength={500}
                returnKeyType="send"
                onSubmitEditing={sendLiveText}
                style={[S.liveInput, { backgroundColor: theme.input, color: theme.ink, borderColor: theme.border }]}
              />
              <TouchableOpacity
                onPress={sendLiveText}
                disabled={!input.trim() || !x.apiReady}
                hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                style={[S.liveSend, { borderColor: theme.accent, backgroundColor: input.trim() && x.apiReady ? theme.accentSoft : theme.screen }]}
              >
                <Text style={[S.liveSendText, { color: input.trim() && x.apiReady ? theme.accent : theme.faint }]}>发送</Text>
              </TouchableOpacity>
            </View>
          ) : (
            <View style={S.talkRow}>
              <TalkButton
                theme={theme}
                recording={listening}
                disabled={!x.apiReady || thinking}
                onStart={x.startRecording}
                onFinish={x.finishRecording}
              />
            </View>
          )}
          <TouchableOpacity
            onPress={() => {
              const next = !typing;
              setTyping(next);
              if (next) setTimeout(() => liveInputRef.current?.focus(), 120);
              else Keyboard.dismiss();
            }}
            style={[S.modePill, { borderColor: theme.border, backgroundColor: theme.screen }]}
            accessibilityLabel={typing ? '切换到按住说话' : '切换到打字输入'}
          >
            <Text style={[S.modePillText, { color: theme.accent }]}>{typing ? '语音' : '键盘'}</Text>
          </TouchableOpacity>
        </View>
      </KeyboardAvoidingView>

      <Sheet visible={showSettings} modal title="Live 形象设置" theme={theme} onClose={onCloseSettings}>
        {useLive2d || avatarUri ? (
          <>
            <Text style={[S.section, { color: theme.accent }]}>当前形象</Text>
            <View style={S.settingsRow}>
              <TouchableOpacity
                onPress={() => { void switchMode('live2d'); }}
                disabled={!modelInfo}
                style={[S.actionBtn, { borderColor: useLive2d ? theme.accent : theme.border, backgroundColor: useLive2d ? theme.accentSoft : theme.screen }, !modelInfo && { opacity: 0.5 }]}
              >
                <Text style={[S.actionText, { color: useLive2d ? theme.accent : theme.muted }]}>Live2D 模型</Text>
              </TouchableOpacity>
              <TouchableOpacity
                onPress={() => { void switchMode('image'); }}
                style={[S.actionBtn, { borderColor: !useLive2d ? theme.accent : theme.border, backgroundColor: !useLive2d ? theme.accentSoft : theme.screen }]}
              >
                <Text style={[S.actionText, { color: !useLive2d ? theme.accent : theme.muted }]}>图片形象</Text>
              </TouchableOpacity>
            </View>
          </>
        ) : null}

        <Text style={[S.section, { color: theme.accent }]}>更换 Live2D 模型（Cubism 3/4）</Text>
        {l2dSupported ? (
          <View style={S.settingsRow}>
            <TouchableOpacity
              onPress={() => { void importModel('zip'); }}
              disabled={!!busy}
              style={[S.actionBtn, { borderColor: theme.accent, backgroundColor: theme.accentSoft }, !!busy && { opacity: 0.6 }]}
            >
              <Text style={[S.actionText, { color: theme.accent }]}>{busy === 'zip' ? '导入中…' : '导入模型 zip'}</Text>
            </TouchableOpacity>
            <TouchableOpacity
              onPress={() => { void importModel('folder'); }}
              disabled={!!busy}
              style={[S.actionBtn, { borderColor: theme.accent, backgroundColor: theme.accentSoft }, !!busy && { opacity: 0.6 }]}
            >
              <Text style={[S.actionText, { color: theme.accent }]}>{busy === 'folder' ? '读取中…' : '选模型文件夹'}</Text>
            </TouchableOpacity>
          </View>
        ) : (
          <Text style={[S.note, { color: theme.faint }]}>Live2D 模型仅 Android 安装版支持。</Text>
        )}
        {modelInfo && l2dStatus === 'error' ? (
          <Text style={[S.note, { color: theme.danger }]}>{l2dMessage || '模型加载失败'}</Text>
        ) : null}

        <Text style={[S.section, { color: theme.accent }]}>图片形象</Text>
        <View style={S.settingsRow}>
          <TouchableOpacity
            onPress={() => { void onPickImage(); }}
            disabled={!!busy}
            style={[S.actionBtn, { borderColor: theme.border, backgroundColor: theme.screen }, !!busy && { opacity: 0.6 }]}
          >
            <Text style={[S.actionText, { color: theme.muted }]}>{busy === 'image' ? '读取中…' : '上传图片形象'}</Text>
          </TouchableOpacity>
          <TouchableOpacity
            onPress={() => setAskResetAvatar(true)}
            disabled={!!busy || (!avatarUri && !modelInfo)}
            style={[
              S.actionBtn,
              { borderColor: theme.border, backgroundColor: theme.screen },
              (!!busy || (!avatarUri && !modelInfo)) && { opacity: 0.5 },
            ]}
          >
            <Text style={[S.actionText, { color: theme.muted }]}>{busy === 'reset' ? '处理中…' : '恢复默认'}</Text>
          </TouchableOpacity>
        </View>

        {hint ? <Text style={[S.note, { color: theme.accent }]}>{hint}</Text> : null}
        <ConfirmDialog
          visible={askResetAvatar}
          title="恢复默认形象？"
          message="会删除已上传的形象图片或导入的 Live2D 模型，并回到默认形象。"
          confirmLabel="恢复默认"
          theme={theme}
          onCancel={() => setAskResetAvatar(false)}
          onConfirm={() => { setAskResetAvatar(false); void onReset(); }}
        />
        <Text style={[S.note, { color: theme.faint }]}>
          已内置「小桃」Live2D 模型，打开 Live 路遥即可直接显示；导入自己的模型会覆盖它。导入时把含 .model3.json、.moc3 和贴图文件夹的整个模型文件夹打包成 zip，或直接选文件夹；不做视线跟随和点击互动。图片支持 PNG / JPG / WebP，透明底 PNG 效果最好。
        </Text>
      </Sheet>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, zIndex: 20, elevation: 20 },
  blob: { position: 'absolute', borderRadius: 999 },
  blobTop: { width: 260, height: 260, top: -90, right: -80, opacity: 0.55 },
  blobBottom: { width: 240, height: 240, bottom: 140, left: -100, opacity: 0.7 },
  topBar: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    paddingHorizontal: 16, paddingBottom: 6,
    zIndex: 10,
  },
  titleRow: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 8 },
  title: { fontSize: 17, fontWeight: '700', letterSpacing: 0.3, flexShrink: 1 },
  statePill: {
    flexDirection: 'row', alignItems: 'center', gap: 5,
    borderWidth: 1, borderRadius: 12, paddingHorizontal: 9, paddingVertical: 3,
  },
  stateDot: { width: 7, height: 7, borderRadius: 4 },
  stateText: { fontSize: 10, fontWeight: '600' },
  topActions: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  topBtn: { borderWidth: 1, borderRadius: 14, paddingHorizontal: 12, paddingVertical: 6 },
  topBtnText: { fontSize: 11, fontWeight: '700' },
  stageArea: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 12, zIndex: 1 },
  stageWrap: { flex: 1, width: '100%', alignItems: 'center', justifyContent: 'center' },
  ringBase: { position: 'absolute', width: 290, height: 290, borderRadius: 145, opacity: 0.75 },
  ring: { position: 'absolute', width: 296, height: 296, borderRadius: 148, borderWidth: 2 },
  charCard: {
    width: 288, height: 288, borderRadius: 36, borderWidth: 3, overflow: 'hidden',
    alignItems: 'center', justifyContent: 'center',
    shadowColor: '#E05C84', shadowOpacity: 0.22, shadowRadius: 16, shadowOffset: { width: 0, height: 8 },
    elevation: 8,
  },
  charImg: { width: '100%', height: '100%' },
  bars: { position: 'absolute', bottom: 8, flexDirection: 'row', alignItems: 'center', height: 26 },
  bar: { width: 4, height: 22, borderRadius: 2, marginHorizontal: 3 },
  // Live2D 铺满整个舞台，模型会按舞台尺寸等比放大到底部对齐
  l2dStage: {
    flex: 1, width: '100%', overflow: 'hidden', borderRadius: 20,
  },
  l2dWebBox: { flex: 1, overflow: 'hidden', borderRadius: 20 },
  l2dWeb: { flex: 1, backgroundColor: 'transparent' },
  l2dWebContainer: { flex: 1, backgroundColor: 'transparent', overflow: 'hidden' },
  l2dOverlay: {
    position: 'absolute', top: 0, left: 0, right: 0, bottom: 0,
    alignItems: 'center', justifyContent: 'center', paddingHorizontal: 18,
  },
  l2dOverlayText: { fontSize: 12, lineHeight: 19, textAlign: 'center' },
  bubble: {
    position: 'absolute', left: 12, right: 12, bottom: 8,
    borderWidth: 1, borderRadius: 16, paddingHorizontal: 14, paddingVertical: 8,
    opacity: 0.92,
  },
  bubbleText: { fontSize: 12, lineHeight: 18, textAlign: 'center' },
  bottomBar: { borderTopWidth: 1, paddingHorizontal: 16, paddingTop: 8, paddingBottom: 14, zIndex: 10 },
  section: { fontSize: 12, fontWeight: '700', marginTop: 16, marginBottom: 6 },
  note: { fontSize: 11, lineHeight: 17, marginTop: 8 },
  settingsRow: { flexDirection: 'row', gap: 8 },
  actionBtn: { flex: 1, borderWidth: 1, borderRadius: 12, paddingVertical: 10, alignItems: 'center' },
  actionText: { fontSize: 12, fontWeight: '700' },
  hint: { fontSize: 11, lineHeight: 16, marginBottom: 6, textAlign: 'center' },
  talkRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  liveInput: {
    flex: 1, borderWidth: 1, borderRadius: 14, paddingHorizontal: 12, paddingVertical: 8,
    fontSize: 13, lineHeight: 19, maxHeight: 76,
  },
  liveSend: { borderWidth: 1, borderRadius: 14, paddingHorizontal: 14, paddingVertical: 10 },
  liveSendText: { fontSize: 12, fontWeight: '700' },
  modePill: {
    alignSelf: 'center', marginTop: 6, borderWidth: 1, borderRadius: 12,
    paddingHorizontal: 14, paddingVertical: 3,
  },
  modePillText: { fontSize: 11, fontWeight: '700' },
});
