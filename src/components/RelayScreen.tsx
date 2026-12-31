import React, { useEffect, useRef, useState } from 'react';
import { BackHandler, Keyboard, KeyboardAvoidingView, Linking, Platform, SafeAreaView, ScrollView, StatusBar as RNStatusBar, StyleSheet, Switch, TextInput, TouchableOpacity, View } from 'react-native';
import { Txt as Text } from './Txt';
import type { ScrollViewInstance, TextInputInstance } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { StatusBar } from 'expo-status-bar';
import type { Theme } from '../constants/theme';
import {
  ACCENT_PRESETS, BG_PRESETS, DEFAULT_APPEARANCE, FONT_OPTIONS, FONT_SIZE_OPTIONS, HEADER_PRESETS,
  normalizeHex, normalizeOptionalHex, saveAppearance, type Appearance,
} from '../constants/appearance';
import { ASR_PRESETS, LLM_PRESETS, useRelay } from '../hooks/useRelay';
import type { AsrProvider, TtsProvider } from '../types';
import { MessageBubble, TypingBubble } from './MessageBubble';
import { PersonaSheet } from './PersonaSheet';
import { TOP_INSET } from '../constants/insets';
import { LiveSheet } from './LiveSheet';
import { CameraSheet } from './CameraSheet';
import { TalkButton } from './TalkButton';
import { Sheet } from './Sheet';
import { UpdateSheet } from './UpdateSheet';
import { NoticeDialog } from './NoticeDialog';
import { ConfirmDialog } from './ConfirmDialog';
import { BackupSheet } from './BackupSheet';
import { ColorWheel } from './ColorWheel';
import { SetupWizard } from './SetupWizard';
import { useDisplay, useScaledStyles } from '../constants/display';
import {
  appVersionName, checkUpdate, getUpdateRepo, isUpdateSupported, markChecked, shouldSilentCheck,
} from '../services/update';
import { APP_VERSION } from '../constants/update';
import {
  fetchNotices, getSeenNoticeIds, markNoticeSeen, pickCurrentNotice, type NoticeItem,
} from '../services/notice';

interface Props {
  theme: Theme;
  scheme: string | null | undefined;
  appearance: Appearance;
  onChangeAppearance: (a: Appearance) => void;
  /** 导入备份后重新读取外观与显示适配配置 */
  onReloadAppearance?: () => Promise<void>;
  onBack?: () => void;
}

/** 聊天区每次渲染的消息条数；全部记录仍保存在本机并可完整导出 */
const MESSAGE_PAGE = 200;

const THINKING_OPTIONS: { key: 'off' | 'low' | 'medium' | 'high'; label: string }[] = [
  { key: 'off', label: '关闭' },
  { key: 'low', label: '标准' },
  { key: 'medium', label: '深度' },
  { key: 'high', label: '极致' },
];

const MEMORY_LIMIT_OPTIONS: { label: string; value: number }[] = [
  { label: '200 条', value: 200 },
  { label: '500 条', value: 500 },
  { label: '1000 条', value: 1000 },
  { label: '2000 条', value: 2000 },
  { label: '5000 条', value: 5000 },
  { label: '不限', value: 0 },
];

export function RelayScreen({ theme, scheme, appearance, onChangeAppearance, onReloadAppearance, onBack }: Props) {
  const display = useDisplay();
  const S = useScaledStyles(styles);
  const [showSetup, setShowSetup] = useState(!display.prefs.initialized);
  // 首次启动已自动识别设备形态，直接进入缩放调节；从设置里重开则从形状页开始
  const [setupStep, setSetupStep] = useState<'shape' | 'tune'>(display.prefs.initialized ? 'shape' : 'tune');
  const x = useRelay();
  const scrollRef = useRef<ScrollViewInstance | null>(null);
  /** 最近一次内容变化时已渲染的总消息数，用于只在新增消息时滚到底部 */
  const lastMessageTotalRef = useRef(0);
  /** 聊天区当前渲染多少条最新消息（历史记录可点按钮向前展开） */
  const [visibleCount, setVisibleCount] = useState(MESSAGE_PAGE);
  const [input, setInput] = useState('');
  const [showConfig, setShowConfig] = useState(false);
  const [showPersona, setShowPersona] = useState(false);
  const [showLive, setShowLive] = useState(false);
  const [showLiveSettings, setShowLiveSettings] = useState(false);
  const [showCamera, setShowCamera] = useState(false);
  const [showUpdate, setShowUpdate] = useState(false);
  const [updateTab, setUpdateTab] = useState<'update' | 'log'>('update');
  const [notice, setNotice] = useState<NoticeItem | null>(null);
  const [configTab, setConfigTab] = useState<'model' | 'voice' | 'look' | 'more'>('model');
  /** 数据导出 / 导入弹层：null 表示关闭 */
  const [backupMode, setBackupMode] = useState<'export' | 'import' | null>(null);
  /** 二次确认弹窗：所有清除 / 删除 / 恢复默认操作都先经过这里 */
  const [confirmAsk, setConfirmAsk] = useState<{
    title: string;
    message?: string;
    confirmLabel?: string;
    onConfirm: () => void;
  } | null>(null);
  /** 输入方式：voice=微信式按住说话条，text=文字输入框；由左侧胶囊切换并记住上次选择 */
  const [inputMode, setInputMode] = useState<'voice' | 'text'>('voice');
  const [defaultLive, setDefaultLive] = useState(false);
  /** 记忆列表是否展开显示全部（默认只展示最近 30 条） */
  const [showAllMemories, setShowAllMemories] = useState(false);
  const [accentDraft, setAccentDraft] = useState(appearance.accent);
  const [bgDraft, setBgDraft] = useState(appearance.bg);
  const [headerDraft, setHeaderDraft] = useState(appearance.header || '');
  /** 当前展开的颜料盘；同时只展开一个，避免多个 WebView 占用资源 */
  const [colorPanel, setColorPanel] = useState<'accent' | 'bg' | 'header' | null>(null);
  const inputRef = useRef<TextInputInstance>(null);

  useEffect(() => {
    setAccentDraft(appearance.accent);
    setBgDraft(appearance.bg);
    setHeaderDraft(appearance.header || '');
  }, [appearance.accent, appearance.bg, appearance.header]);

  const updateAppearance = (patch: Partial<Appearance>) => {
    const next = { ...appearance, ...patch };
    onChangeAppearance(next);
    saveAppearance(next).catch(() => {});
  };

  const renderColorSection = (
    id: 'accent' | 'bg' | 'header',
    title: string,
    presets: { label: string; value: string }[],
    value: string,
    draft: string,
    setDraft: (v: string) => void,
    applyHex: (hex: string) => void,
    auto?: { active: boolean; onPress: () => void },
  ) => {
    const activePreset = presets.find((p) => p.value.toUpperCase() === value.toUpperCase());
    return (
      <>
        <Text style={[S.section, { color: theme.accent }]}>{title}</Text>
        <View style={S.presetRow}>
          {presets.map((p) => {
            const active = p.value.toUpperCase() === value.toUpperCase();
            return (
              <TouchableOpacity
                key={p.value}
                onPress={() => applyHex(p.value)}
                style={[S.swatch, { backgroundColor: p.value, borderColor: active ? theme.ink : theme.border }]}
                accessibilityLabel={`${title} ${p.label}`}
              >
                {active ? <View style={[S.swatchDot, { backgroundColor: theme.accent }]} /> : null}
              </TouchableOpacity>
            );
          })}
        </View>
        <View style={S.hexRow}>
          <TextInput
            value={draft}
            onChangeText={setDraft}
            placeholder={activePreset?.value || '#D64C77'}
            placeholderTextColor={theme.faint}
            style={[S.field, { flex: 1, minWidth: Math.round(96 * display.sizeScale), borderColor: theme.border, backgroundColor: theme.input, color: theme.ink }]}
          />
          <TouchableOpacity
            onPress={() => applyHex(normalizeHex(draft, value))}
            style={[S.hexApply, { borderColor: theme.accent, backgroundColor: theme.accentSoft }]}
          >
            <Text style={[S.hexApplyText, { color: theme.accent }]}>应用</Text>
          </TouchableOpacity>
          <TouchableOpacity
            onPress={() => setColorPanel(colorPanel === id ? null : id)}
            style={[S.hexApply, { borderColor: colorPanel === id ? theme.accent : theme.border, backgroundColor: theme.screen }]}
          >
            <Text style={[S.hexApplyText, { color: colorPanel === id ? theme.accent : theme.muted }]}>颜料盘</Text>
          </TouchableOpacity>
          {auto?.active ? (
            <TouchableOpacity
              onPress={auto.onPress}
              style={[S.hexApply, { borderColor: theme.border, backgroundColor: theme.screen }]}
            >
              <Text style={[S.hexApplyText, { color: theme.muted }]}>自动</Text>
            </TouchableOpacity>
          ) : null}
        </View>
        {colorPanel === id ? (
          <View style={[S.colorPanel, { borderColor: theme.border, backgroundColor: theme.screen }]}>
            <ColorWheel value={value} onChange={applyHex} theme={theme} />
          </View>
        ) : null}
      </>
    );
  };

  useEffect(() => {
    AsyncStorage.getItem('luyao.inputMode.v1')
      .then((v) => { if (v === 'voice' || v === 'text') setInputMode(v); })
      .catch(() => {});
    AsyncStorage.getItem('luyao.defaultLive.v1')
      .then((v) => { if (v === '1') { setDefaultLive(true); setShowLive(true); } })
      .catch(() => {});
  }, []);

  // 冷启动站内通知（notice.json）+ 每日一次静默更新检查；失败静默，不打断启动
  useEffect(() => {
    if (!isUpdateSupported() || !display.prefs.initialized) return;
    const timer = setTimeout(() => {
      void (async () => {
        const repo = await getUpdateRepo();
        if (!repo) return;
        const version = await appVersionName();
        const notices = await fetchNotices(repo);
        const current = pickCurrentNotice(notices, version, await getSeenNoticeIds());
        if (current) {
          setNotice(current);
          await markNoticeSeen(current.id);
        }
        if (await shouldSilentCheck()) {
          try {
            const latest = await checkUpdate(false, repo);
            if (latest) x.flashNotice(`发现新版本 v${latest.version}，可到「检查更新」安装`);
          } catch {
            // 静默检查失败不打扰用户
          }
          await markChecked();
        }
      })();
    }, 1200);
    return () => clearTimeout(timer);
  }, [display.prefs.initialized]);

  const toggleDefaultLive = () => {
    const next = !defaultLive;
    setDefaultLive(next);
    AsyncStorage.setItem('luyao.defaultLive.v1', next ? '1' : '0').catch(() => {});
  };

  // 系统返回键 / 侧滑返回手势：优先关闭已打开的面板，没有面板时才退出
  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (showCamera) {
        setShowCamera(false);
        return true;
      }
      if (showUpdate) {
        setShowUpdate(false);
        return true;
      }
      if (showLive) {
        if (showLiveSettings) setShowLiveSettings(false);
        else setShowLive(false);
        return true;
      }
      if (showPersona) {
        setShowPersona(false);
        return true;
      }
      if (showConfig) {
        setShowConfig(false);
        return true;
      }
      if (onBack) {
        onBack();
        return true;
      }
      return false;
    });
    return () => sub.remove();
  }, [showCamera, showLive, showLiveSettings, showPersona, showConfig, showUpdate, onBack]);

  const toggleInputMode = () => {
    const next = inputMode === 'voice' ? 'text' : 'voice';
    setInputMode(next);
    AsyncStorage.setItem('luyao.inputMode.v1', next).catch(() => {});
    if (next === 'text') {
      setTimeout(() => inputRef.current?.focus(), 120);
    } else {
      Keyboard.dismiss();
    }
  };

  const activePreset = LLM_PRESETS.find(
    (p) => !!p.baseUrl
      && x.agentCfg.baseUrl.trim().replace(/\/+$/, '') === p.baseUrl.replace(/\/+$/, '')
      && (!p.model || x.agentCfg.model.trim() === p.model),
  );

  const activeAsrPreset = ASR_PRESETS.find(
    (p) => x.voiceCfg.asrBaseUrl.trim().replace(/\/+$/, '') === p.baseUrl.replace(/\/+$/, ''),
  );

  const openLink = (url?: string) => {
    if (!url) return;
    void Linking.openURL(url).catch(() => x.flashNotice('打不开浏览器，请手动访问：' + url));
  };

  const ledColor =
    x.phase === 'listening' ? theme.ledRed :
    x.phase === 'thinking' ? theme.ledGreen :
    x.phase === 'speaking' ? theme.ledWhite :
    theme.border;

  const submit = () => {
    const text = input.trim();
    if (!text || !x.apiReady) return;
    setInput('');
    x.sendText(text);
  };

  const asrCloud = x.voiceCfg.asrProvider === 'openai';
  const ttsCloud = x.voiceCfg.ttsProvider === 'openai' || x.voiceCfg.ttsProvider === 'minimax' || x.voiceCfg.ttsProvider === 'breeze';
  const ttsLocal = x.voiceCfg.ttsProvider === 'local';

  const setAsr = (p: AsrProvider) => x.setVoiceCfg((v) => ({ ...v, asrProvider: p }));
  const setTts = (p: TtsProvider) => x.setVoiceCfg((v) => ({ ...v, ttsProvider: p }));

  const totalMessages = x.messages.length;
  const hiddenMessages = Math.max(0, totalMessages - visibleCount);
  const visibleMessages = hiddenMessages > 0 ? x.messages.slice(hiddenMessages) : x.messages;

  return (
    <SafeAreaView style={[S.root, { backgroundColor: theme.header }]}>
      <StatusBar style={scheme === 'dark' ? 'light' : 'dark'} />
      <RNStatusBar barStyle={scheme === 'dark' ? 'light-content' : 'dark-content'} />
      <KeyboardAvoidingView style={S.fill} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <View style={[S.device, { backgroundColor: theme.screen }]}>
          <View style={[S.header, {
            backgroundColor: theme.header,
            paddingTop: 10 + TOP_INSET,
            ...(display.roundInset ? { paddingHorizontal: display.roundInset } : {}),
          }]}>
            <View style={S.headerRow}>
              <View style={S.titleBox}>
                <Text numberOfLines={1} style={[S.title, { color: theme.headerInk }]}>AI·LuYao</Text>
                <TouchableOpacity
                  onPress={() => setShowPersona(true)}
                  style={[S.badge, S.headerBadgeShrink, { backgroundColor: theme.headerSoft }]}
                  accessibilityLabel="编辑人设"
                >
                  <Text numberOfLines={1} style={[S.badgeText, { color: theme.headerInk }]}>
                    {`人设 · ${x.agentCfg.persona.aiName.trim() || '路遥'}`}
                  </Text>
                </TouchableOpacity>
                <TouchableOpacity
                  onPress={() => { Keyboard.dismiss(); setShowLive(true); }}
                  style={[S.badge, S.headerLiveBtn, { backgroundColor: theme.headerSoft }]}
                  accessibilityLabel="打开 Live 路遥"
                >
                  <Text style={[S.badgeText, { color: theme.headerInk }]}>Live</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  onPress={() => { Keyboard.dismiss(); setShowCamera(true); }}
                  style={[S.badge, S.headerLiveBtn, { backgroundColor: theme.headerSoft }]}
                  accessibilityLabel="让她看看"
                >
                  <Text style={[S.badgeText, { color: theme.headerInk }]}>看看</Text>
                </TouchableOpacity>
              </View>
              <View style={[S.led, { backgroundColor: ledColor, borderColor: theme.headerSoft }]} />
              <TouchableOpacity
                onPress={() => setShowConfig(true)}
                style={[S.chip, S.headerChip, { backgroundColor: theme.headerSoft, borderColor: 'transparent' }]}
                accessibilityLabel="路遥模型与语音配置"
              >
                <Text style={[S.chipText, { color: theme.headerInk }]}>配置</Text>
              </TouchableOpacity>
            </View>
            <Text style={[S.status, { color: theme.headerMuted }]} numberOfLines={2}>
              {x.statusText}
            </Text>
          </View>

          <ScrollView
            ref={scrollRef}
            style={[S.chat, { backgroundColor: theme.screen }]}
            contentContainerStyle={[S.chatContent, display.roundInset ? { paddingHorizontal: display.roundInset } : null]}
            onContentSizeChange={() => {
              if (totalMessages > lastMessageTotalRef.current) {
                scrollRef.current?.scrollToEnd({ animated: true });
              }
              lastMessageTotalRef.current = totalMessages;
            }}
            keyboardShouldPersistTaps="handled"
          >
            {!x.apiReady ? (
              <View style={S.empty}>
                <View style={[S.emptyIcon, { backgroundColor: theme.accentSoft }]}>
                  <View style={[S.emptyIconInner, { backgroundColor: theme.accent }]}>
                    <View style={S.emptyWave}>
                      <View style={[S.emptyBar, { height: Math.round(10 * display.sizeScale) }]} />
                      <View style={[S.emptyBar, { height: Math.round(20 * display.sizeScale) }]} />
                      <View style={[S.emptyBar, { height: Math.round(14 * display.sizeScale) }]} />
                      <View style={[S.emptyBar, { height: Math.round(22 * display.sizeScale) }]} />
                    </View>
                  </View>
                </View>
                <Text style={[S.emptyTitle, { color: theme.ink }]}>先把路遥接上线</Text>
                <Text style={[S.emptySub, { color: theme.faint }]}>
                  不再依赖小智或任何云托管：语音识别和播报默认用内置离线引擎，免费且无需配置；
                  只需要一个免费的大模型 Key（如 Agnes AI、智谱 glm-4-flash），点下面填进去就能聊。
                </Text>
                <TouchableOpacity
                  onPress={() => setShowConfig(true)}
                  style={[S.emptyBtn, { backgroundColor: theme.accentSoft, borderColor: theme.accent }]}
                >
                  <Text style={[S.emptyBtnText, { color: theme.accent }]}>配置模型</Text>
                </TouchableOpacity>
              </View>
            ) : x.messages.length === 0 ? (
              <View style={S.empty}>
                <View style={[S.emptyIcon, { backgroundColor: theme.accentSoft }]}>
                  <View style={[S.emptyIconInner, { backgroundColor: theme.accent }]}>
                    <View style={S.emptyWave}>
                      <View style={[S.emptyBar, { height: Math.round(10 * display.sizeScale) }]} />
                      <View style={[S.emptyBar, { height: Math.round(20 * display.sizeScale) }]} />
                      <View style={[S.emptyBar, { height: Math.round(14 * display.sizeScale) }]} />
                      <View style={[S.emptyBar, { height: Math.round(22 * display.sizeScale) }]} />
                    </View>
                  </View>
                </View>
                <Text style={[S.emptyTitle, { color: theme.ink }]}>和路遥说点什么</Text>
                <Text style={[S.emptySub, { color: theme.faint }]}>
                  按住下方按钮说话，松手发送，上滑取消。记忆保存在这台手机里，换模型、换服务都不会丢人设。
                </Text>
              </View>
            ) : (
              <>
                {hiddenMessages > 0 ? (
                  <TouchableOpacity
                    onPress={() => setVisibleCount((n) => n + MESSAGE_PAGE)}
                    style={[S.chatMoreBtn, { borderColor: theme.border, backgroundColor: theme.surface }]}
                    accessibilityLabel="查看更早的消息"
                  >
                    <Text style={[S.chatMoreText, { color: theme.muted }]}>
                      {`查看更早的 ${Math.min(hiddenMessages, MESSAGE_PAGE)} 条消息（共 ${totalMessages} 条）`}
                    </Text>
                  </TouchableOpacity>
                ) : null}
                {visibleMessages.map((m, i) => (
                  <MessageBubble
                    key={m.id}
                    message={m}
                    theme={theme}
                    animate={i === visibleMessages.length - 1 && m.role === 'luyao'}
                  />
                ))}
                {x.phase === 'thinking' ? <TypingBubble theme={theme} /> : null}
              </>
            )}
          </ScrollView>

          <View style={[S.quickBar, { backgroundColor: theme.surface, borderTopColor: theme.border }]}>
            <TouchableOpacity
              onPress={() => x.setOptions((o) => ({ ...o, voiceOutput: !o.voiceOutput }))}
              style={[
                S.chip,
                { borderColor: !x.options.voiceOutput ? theme.accent : theme.border, backgroundColor: !x.options.voiceOutput ? theme.accentSoft : theme.surface },
              ]}
            >
              <Text style={[S.chipText, { color: !x.options.voiceOutput ? theme.accent : theme.muted }]}>
                {!x.options.voiceOutput ? '静音（只出字）' : '静音'}
              </Text>
            </TouchableOpacity>
            <TouchableOpacity
              onPress={() => setShowConfig(true)}
              style={[S.chip, { borderColor: theme.border, backgroundColor: theme.surface }]}
            >
              <Text style={[S.chipText, { color: theme.accent }]}>记忆 {x.memories.length}</Text>
            </TouchableOpacity>
            <View style={{ flex: 1 }} />
            <Text style={[S.chipText, { color: theme.faint }]}>
              {x.voiceCfg.asrProvider === 'system' ? '系统识别' : x.voiceCfg.asrProvider === 'local' ? '离线识别' : x.voiceCfg.asrProvider === 'openai' ? '云端识别' : '识别已关'}
            </Text>
          </View>

          <View style={[S.inputRow, {
            backgroundColor: theme.surface, borderTopColor: theme.border,
            ...(display.roundInset ? { paddingHorizontal: display.roundInset, paddingBottom: Math.max(8, display.roundInset / 2) } : {}),
          }]}>
            <TouchableOpacity
              onPress={toggleInputMode}
              disabled={x.phase === 'listening' || x.phase === 'thinking'}
              style={[
                S.modeCapsule,
                { borderColor: 'transparent', backgroundColor: theme.accentSoft },
                (x.phase === 'listening' || x.phase === 'thinking') && { opacity: 0.5 },
              ]}
            >
              <Text style={[S.modeText, { color: theme.accent }]}>{inputMode === 'voice' ? '键盘' : '语音'}</Text>
            </TouchableOpacity>
            {inputMode === 'voice' ? (
              <TalkButton
                theme={theme}
                recording={x.phase === 'listening'}
                disabled={!x.apiReady || x.phase === 'thinking'}
                onStart={x.startRecording}
                onFinish={x.finishRecording}
              />
            ) : (
              <>
                <TextInput
                  ref={inputRef}
                  value={input}
                  onChangeText={setInput}
                  onSubmitEditing={submit}
                  placeholder={x.apiReady ? '说点什么…' : '请先点右上角「配置」填模型 Key'}
                  placeholderTextColor={theme.faint}
                  style={[S.input, { backgroundColor: theme.input, color: theme.ink }]}
                  multiline
                  maxLength={500}
                  editable={x.apiReady}
                />
                <TouchableOpacity
                  onPress={submit}
                  disabled={!input.trim() || !x.apiReady}
                  style={[
                    S.sendBtn,
                    {
                      backgroundColor: input.trim() && x.apiReady ? theme.accentSoft : theme.border,
                      borderColor: input.trim() && x.apiReady ? theme.accent : theme.border,
                    },
                  ]}
                >
                  <Text style={[S.sendText, { color: input.trim() && x.apiReady ? theme.accent : theme.muted }]}>发送</Text>
                </TouchableOpacity>
              </>
            )}
          </View>

          {x.notice ? (
            <View style={[S.toast, { backgroundColor: '#6B3049' }]} pointerEvents="none">
              <Text style={[S.toastText, { color: '#FFFFFF' }]} numberOfLines={3}>{x.notice}</Text>
            </View>
          ) : null}

          <Sheet visible={showConfig} full title="路遥 · 设置" theme={theme} onClose={() => setShowConfig(false)} tabs={
            <View style={[S.configTabs, { borderBottomWidth: 1, borderBottomColor: theme.border }]}>
              {([
                ['model', '大模型'],
                ['voice', '语音'],
                ['look', '外观'],
                ['more', '更多'],
              ] as const).map(([key, label]) => (
                <TouchableOpacity
                  key={key}
                  onPress={() => setConfigTab(key)}
                  style={[
                    S.configTabBtn,
                    { borderColor: configTab === key ? theme.accent : theme.border, backgroundColor: configTab === key ? theme.accentSoft : theme.screen },
                  ]}
                >
                  <Text style={[S.configTabText, { color: configTab === key ? theme.accent : theme.muted }]}>{label}</Text>
                </TouchableOpacity>
              ))}
            </View>
          }>
            {configTab === 'model' ? (
              <>

            <Text style={[S.section, { color: theme.accent }]}>大模型（OpenAI 兼容）</Text>
            <Text style={[S.note, { color: theme.faint, marginTop: 0 }]}>
              内置 Agnes AI、智谱 glm-4-flash、硅基流动、OpenRouter 等免费预设：点选一个，再点下方链接去对应平台申请 Key 粘回来即可。
              每个平台的 Key 会分别记住，切换模型时自动带出对应 Key；Key 只保存在这台手机里，只发给你填的服务商。
            </Text>
            <View style={S.presetRow}>
              {LLM_PRESETS.map((p) => {
                const active = !!p.baseUrl
                  && x.agentCfg.baseUrl.trim().replace(/\/+$/, '') === p.baseUrl.replace(/\/+$/, '')
                  && (!p.model || x.agentCfg.model.trim() === p.model);
                return (
                  <TouchableOpacity
                    key={p.id}
                    onPress={() => x.applyPreset(p)}
                    style={[
                      S.presetChip,
                      { borderColor: active ? theme.accent : theme.border, backgroundColor: active ? theme.accentSoft : theme.screen },
                    ]}
                  >
                    <Text style={[S.presetText, { color: active ? theme.accent : theme.muted }]}>{p.name}</Text>
                  </TouchableOpacity>
                );
              })}
            </View>
            {activePreset?.keyUrl ? (
              <TouchableOpacity
                onPress={() => openLink(activePreset.keyUrl)}
                style={[S.keyLinkRow, { borderColor: theme.accent, backgroundColor: theme.accentSoft }]}
              >
                <Text style={[S.keyLinkText, { color: theme.accent }]}>
                  {`没有 Key？去${activePreset.keyLabel || activePreset.name}申请 ↗`}
                </Text>
              </TouchableOpacity>
            ) : null}
            <Field
              label="Base URL" theme={theme}
              value={x.agentCfg.baseUrl}
              onChange={(v) => x.setAgentCfg((c) => ({ ...c, baseUrl: v }))}
              placeholder="https://open.bigmodel.cn/api/paas/v4"
            />
            <Field
              label="模型名" theme={theme}
              value={x.agentCfg.model}
              onChange={(v) => x.setAgentCfg((c) => ({ ...c, model: v }))}
              placeholder="glm-4-flash"
            />
            <Field
              label="API Key" theme={theme} secure
              value={x.agentCfg.apiKey}
              onChange={x.setAgentApiKey}
              placeholder="粘贴你申请的 Key"
            />
            <View style={[S.toggleRow, { borderColor: theme.border, backgroundColor: theme.screen }]}>
              <View style={{ flex: 1 }}>
                <Text style={[S.toggleTitle, { color: theme.ink }]}>模型支持视觉</Text>
                <Text style={[S.toggleNote, { color: theme.faint }]}>
                  {`用于「看看」拍照提问；按模型名自动识别：${x.autoVision ? '支持' : '不支持'}，可手动开关`}
                </Text>
              </View>
              <Switch
                value={x.agentCfg.vision ?? x.autoVision}
                onValueChange={(v) => x.setAgentCfg((c) => ({ ...c, vision: v }))}
                trackColor={{ true: theme.accent, false: theme.border }}
                thumbColor="#FFFFFF"
              />
            </View>
            <Text style={[S.label, { color: theme.muted, marginTop: 12 }]}>思考强度（深度思索）</Text>
            <View style={S.segRow}>
              {THINKING_OPTIONS.map((opt) => {
                const active = (x.agentCfg.thinking ?? 'off') === opt.key;
                return (
                  <TouchableOpacity
                    key={opt.key}
                    onPress={() => x.setAgentCfg((c) => ({ ...c, thinking: opt.key }))}
                    style={[S.segBtn, { borderColor: active ? theme.accent : theme.border, backgroundColor: active ? theme.accentSoft : theme.screen }]}
                    accessibilityLabel={`思考强度 ${opt.label}`}
                  >
                    <Text style={[S.segText, { color: active ? theme.accent : theme.muted }]}>{opt.label}</Text>
                  </TouchableOpacity>
                );
              })}
            </View>
            <Text style={[S.note, { color: theme.faint }]}>
              默认「关闭」。选「标准 / 深度 / 极致」后，支持思考的模型（GLM-4.5+、Qwen3、o 系列等）会先多想一会儿再作答，越深越慢、越费额度；不支持的模型会自动按普通模式回答并提示，不会让对话失败。
            </Text>
            <View style={S.btnRow}>
              <TouchableOpacity
                onPress={() => { void x.runTest(); }}
                style={[S.primaryBtn, { backgroundColor: theme.accentSoft, borderColor: theme.accent }]}
              >
                <Text style={[S.primaryText, { color: theme.accent }]}>
                  {x.testing ? '正在测试…' : '测试连接'}
                </Text>
              </TouchableOpacity>
            </View>
            {x.testResult ? (
              <Text style={[S.note, { color: x.testResult.ok ? '#1F8A4C' : theme.danger }]}>
                {x.testResult.ok ? '连接正常：' : '连接失败：'}{x.testResult.message}
              </Text>
            ) : null}

            <TouchableOpacity
              onPress={() => { setShowConfig(false); setShowPersona(true); }}
              style={[S.keyLinkRow, { borderColor: theme.border, backgroundColor: theme.screen }]}
            >
              <Text style={[S.keyLinkText, { color: theme.accent }]}>
                {`人设与称呼（${x.agentCfg.persona.aiName.trim() || '路遥'} / ${x.agentCfg.persona.userName.trim() || '阿雾'}）已移到顶栏「人设」→`}
              </Text>
            </TouchableOpacity>
              </>
            ) : null}
            {configTab === 'voice' ? (
              <>
            <Text style={[S.section, { color: theme.accent }]}>语音识别（ASR）</Text>
            <View style={S.segRow}>
              <SegBtn label="内置离线" active={x.voiceCfg.asrProvider === 'local'} theme={theme} onPress={() => setAsr('local')} />
              <SegBtn label="手机自带" active={x.voiceCfg.asrProvider === 'system'} theme={theme} onPress={() => setAsr('system')} />
              <SegBtn label="云端" active={asrCloud} theme={theme} onPress={() => setAsr('openai')} />
              <SegBtn label="关闭" active={x.voiceCfg.asrProvider === 'off'} theme={theme} onPress={() => setAsr('off')} />
            </View>
            <Text style={[S.note, { color: theme.faint }]}>
              {x.voiceCfg.asrProvider === 'local'
                ? '把中文识别模型（Paraformer，约 82MB）直接打包进了 App：不联网、不要 Key、不上传录音，也不受国产 ROM 限制系统识别的影响。松手后 1 秒左右出字。'
                : x.voiceCfg.asrProvider === 'system'
                  ? (x.canVoice ? '用 Android 系统语音服务转文字：免费、不用 Key。注意：小米 / vivo / 华为 / OPPO 等国产系统大多拒绝第三方 App 绑定识别服务，会报“不允许绑定”。' : '这台设备/预览环境没有系统语音识别，建议改成「内置离线」或直接打字。')
                  : x.voiceCfg.asrProvider === 'openai'
                    ? '录音（16k WAV）上传云端识别：硅基 SenseVoice 免费，DeepSeek ASR 按量约 ¥0.39/小时，也可填其他 OpenAI 兼容 /audio/transcriptions（Whisper 等）。'
                    : '不录音、不识别，只能打字。'}
            </Text>
            {asrCloud ? (
              <>
                <View style={S.presetRow}>
                  {ASR_PRESETS.map((p) => {
                    const active = activeAsrPreset?.id === p.id;
                    return (
                      <TouchableOpacity
                        key={p.id}
                        onPress={() => x.applyAsrPreset(p)}
                        style={[
                          S.presetChip,
                          { borderColor: active ? theme.accent : theme.border, backgroundColor: active ? theme.accentSoft : theme.screen },
                        ]}
                      >
                        <Text style={[S.presetText, { color: active ? theme.accent : theme.muted }]}>{p.name}</Text>
                      </TouchableOpacity>
                    );
                  })}
                </View>
                <Field label="ASR Base URL" theme={theme} value={x.voiceCfg.asrBaseUrl}
                  onChange={(v) => x.setVoiceCfg((c) => ({ ...c, asrBaseUrl: v }))}
                  placeholder="https://api.siliconflow.cn/v1" />
                <Field label="ASR API Key" theme={theme} secure value={x.voiceCfg.asrApiKey}
                  onChange={x.setAsrApiKey}
                  placeholder="留空则复用上面大模型的 Key" />
                <Field label="ASR 模型名" theme={theme} value={x.voiceCfg.asrModel}
                  onChange={(v) => x.setVoiceCfg((c) => ({ ...c, asrModel: v }))}
                  placeholder="FunAudioLLM/SenseVoiceSmall" />
                {activeAsrPreset?.keyUrl ? (
                  <TouchableOpacity onPress={() => openLink(activeAsrPreset.keyUrl)} style={S.inlineLink}>
                    <Text style={[S.inlineLinkText, { color: theme.accent }]}>
                      {`没有 Key？去${activeAsrPreset.keyLabel || activeAsrPreset.name}申请 ↗`}
                    </Text>
                  </TouchableOpacity>
                ) : (
                  <TouchableOpacity onPress={() => openLink('https://cloud.siliconflow.cn/account/ak')} style={S.inlineLink}>
                    <Text style={[S.inlineLinkText, { color: theme.accent }]}>去硅基流动申请 Key（SenseVoiceSmall 免费）↗</Text>
                  </TouchableOpacity>
                )}
              </>
            ) : null}

            <Text style={[S.section, { color: theme.accent }]}>语音播报（TTS）</Text>
            <View style={S.segRow}>
              <SegBtn label="内置离线" active={ttsLocal} theme={theme} onPress={() => setTts('local')} />
              <SegBtn label="手机自带" active={x.voiceCfg.ttsProvider === 'system'} theme={theme} onPress={() => setTts('system')} />
              <SegBtn label="云端接口" active={ttsCloud} theme={theme} onPress={() => setTts('openai')} />
            </View>
            <Text style={[S.note, { color: theme.faint }]}>
              {ttsLocal
                ? '内置离线女声「小雅」：不联网、不依赖系统引擎，回应最快。'
                : x.voiceCfg.ttsProvider === 'system'
                  ? '用手机系统 TTS 朗读：若系统装的是 Google 文字转语音，国内每句可能要等 3~4 秒。'
                  : /breeze\.blue/i.test(x.voiceCfg.ttsBaseUrl) || /^breeze-tts/i.test(x.voiceCfg.ttsModel)
                    ? '按短句调用 BreezeBlue 语音合成，首句播完前后台继续合成下一句，失败自动退回离线音色。'
                    : '按短句调用 OpenAI 兼容的 /audio/speech 合成，首句先开口，失败会自动退回离线音色。'}
            </Text>
            {ttsCloud ? (
              <>
                <Field label="TTS Base URL" theme={theme} value={x.voiceCfg.ttsBaseUrl}
                  onChange={(v) => x.setVoiceCfg((c) => ({ ...c, ttsBaseUrl: v }))}
                  placeholder="https://api.openai.com/v1" />
                <Field label="TTS API Key" theme={theme} secure value={x.voiceCfg.ttsApiKey}
                  onChange={(v) => x.setVoiceCfg((c) => ({ ...c, ttsApiKey: v }))}
                  placeholder="留空则复用大模型的 Key" />
                <Field label="TTS 模型名" theme={theme} value={x.voiceCfg.ttsModel}
                  onChange={(v) => x.setVoiceCfg((c) => ({ ...c, ttsModel: v }))}
                  placeholder="tts-1 / gpt-4o-mini-tts" />
                <Field label="音色 voice" theme={theme} value={x.voiceCfg.ttsVoice}
                  onChange={(v) => x.setVoiceCfg((c) => ({ ...c, ttsVoice: v }))}
                  placeholder="zh-CN-XiaoxiaoNeural 等" />
                <TouchableOpacity onPress={() => openLink('https://platform.openai.com/api-keys')} style={S.inlineLink}>
                  <Text style={[S.inlineLinkText, { color: theme.accent }]}>去 OpenAI 申请 Key ↗</Text>
                </TouchableOpacity>
              </>
            ) : null}

            <Text style={[S.section, { color: theme.accent }]}>语音测试</Text>
            <Text style={[S.note, { color: theme.faint, marginTop: 0 }]}>
              试听会按上面的「语音播报」设置念一句：手机自带音色或刚填的云端 TTS；听不到或报错都会在下面提示。
            </Text>
            <View style={S.btnRow}>
              <TouchableOpacity
                onPress={() => { void x.runVoiceTest(); }}
                style={[S.primaryBtn, { backgroundColor: theme.accentSoft, borderColor: theme.accent }]}
              >
                <Text style={[S.primaryText, { color: theme.accent }]}>
                  {x.voiceTesting ? '正在播放…' : '试听声音'}
                </Text>
              </TouchableOpacity>
              <TouchableOpacity
                onPress={x.stopVoiceTest}
                style={[S.ghostBtn, { borderColor: theme.border, backgroundColor: theme.screen }]}
              >
                <Text style={[S.ghostText, { color: theme.muted }]}>停止</Text>
              </TouchableOpacity>
            </View>
            {x.voiceTestResult ? (
              <Text style={[S.note, { color: x.voiceTestResult.ok ? '#1F8A4C' : theme.danger }]}>
                {x.voiceTestResult.ok ? '试听：' : '试听失败：'}{x.voiceTestResult.message}
              </Text>
            ) : null}
            <View style={S.btnRow}>
              <TouchableOpacity
                onPress={() => { void x.runAsrCheck(); }}
                style={[S.ghostBtn, { borderColor: theme.border, backgroundColor: theme.screen, flex: 1 }]}
              >
                <Text style={[S.ghostText, { color: theme.accent }]}>检查语音识别环境</Text>
              </TouchableOpacity>
            </View>
            {x.asrCheckResult ? (
              <Text style={[S.note, { color: theme.muted }]}>{x.asrCheckResult}</Text>
            ) : null}
              </>
            ) : null}
            {configTab === 'look' ? (
              <>
            <Text style={[S.section, { color: theme.accent }]}>字体</Text>
            <Text style={[S.label, { color: theme.muted }]}>字体样式</Text>
            <View style={S.segRow}>
              {FONT_OPTIONS.map((f) => (
                <TouchableOpacity
                  key={f.key}
                  onPress={() => updateAppearance({ font: f.key })}
                  style={[S.segBtn, { borderColor: appearance.font === f.key ? theme.accent : theme.border, backgroundColor: appearance.font === f.key ? theme.accentSoft : theme.screen }]}
                >
                  <Text style={[S.segText, { color: appearance.font === f.key ? theme.accent : theme.muted }]}>{f.label}</Text>
                </TouchableOpacity>
              ))}
            </View>
            <Text style={[S.label, { color: theme.muted, marginTop: 12 }]}>字号</Text>
            <View style={S.segRow}>
              {FONT_SIZE_OPTIONS.map((f) => (
                <TouchableOpacity
                  key={f.key}
                  onPress={() => updateAppearance({ fontSize: f.key })}
                  style={[S.segBtn, { borderColor: appearance.fontSize === f.key ? theme.accent : theme.border, backgroundColor: appearance.fontSize === f.key ? theme.accentSoft : theme.screen }]}
                >
                  <Text style={[S.segText, { color: appearance.fontSize === f.key ? theme.accent : theme.muted }]}>{f.label}</Text>
                </TouchableOpacity>
              ))}
            </View>

            {renderColorSection(
              'accent', '主色', ACCENT_PRESETS, appearance.accent, accentDraft, setAccentDraft,
              (hex) => updateAppearance({ accent: normalizeHex(hex, appearance.accent) }),
            )}
            {renderColorSection(
              'bg', '底色', BG_PRESETS, appearance.bg, bgDraft, setBgDraft,
              (hex) => updateAppearance({ bg: normalizeHex(hex, appearance.bg) }),
            )}
            {renderColorSection(
              'header', '顶栏色', HEADER_PRESETS, appearance.header || '', headerDraft, setHeaderDraft,
              (hex) => updateAppearance({ header: normalizeOptionalHex(hex) }),
              { active: !appearance.header, onPress: () => updateAppearance({ header: '' }) },
            )}
            <Text style={[S.note, { color: theme.faint }]}>主色影响按键与强调元素，底色直接决定页面与聊天区的背景色，顶栏色可独立指定或自动跟随；支持预设色块、颜料盘与 HEX 输入，改完立刻生效并保存在本机。</Text>
            <TouchableOpacity
              onPress={() => setConfirmAsk({
                title: '恢复默认淡粉外观？',
                message: '当前的主色、底色与顶栏色会被默认配色覆盖。',
                confirmLabel: '恢复默认',
                onConfirm: () => updateAppearance(DEFAULT_APPEARANCE),
              })}
              style={[S.ghostBtn, { borderColor: theme.border, backgroundColor: theme.screen, marginTop: 12 }]}
            >
              <Text style={[S.ghostText, { color: theme.muted }]}>恢复默认淡粉外观</Text>
            </TouchableOpacity>
              </>
            ) : null}
            {configTab === 'more' ? (
              <>
            <Text style={[S.section, { color: theme.accent }]}>启动界面</Text>
            <View style={[S.toggleRow, { borderColor: theme.border, backgroundColor: theme.screen }]}>
              <View style={{ flex: 1 }}>
                <Text style={[S.toggleTitle, { color: theme.ink }]}>打开 App 默认进入 Live</Text>
                <Text style={[S.toggleNote, { color: theme.faint }]}>开启后启动直接显示 Live 形象，仍可点「收起」回到聊天页</Text>
              </View>
              <TouchableOpacity
                onPress={toggleDefaultLive}
                style={[S.toggleBtn, { borderColor: theme.accent, backgroundColor: defaultLive ? theme.accentSoft : theme.surface }]}
                accessibilityLabel="打开 App 默认进入 Live"
              >
                <Text style={[S.toggleBtnText, { color: defaultLive ? theme.accent : theme.muted }]}>{defaultLive ? '已开启' : '已关闭'}</Text>
              </TouchableOpacity>
            </View>
            <Text style={[S.section, { color: theme.accent }]}>长期记忆（{x.memories.length} 条，存在本机）</Text>
            <Text style={[S.note, { color: theme.faint, marginTop: 0 }]}>
              每轮会从你说的话里抽取值得记住的事，也会解析路遥回复里的 [[记忆]] 行；只发给当前配置的模型。
            </Text>
            <Text style={[S.note, { color: theme.muted, marginTop: 8 }]}>
              {x.options.memoryLimit > 0
                ? `最多保存 ${x.options.memoryLimit} 条，超出后自动删除最早的记忆；保存多少由你决定。`
                : '当前不限制保存条数，记忆会一直累积（仍受设备存储空间限制）。'}
            </Text>
            <View style={S.presetRow}>
              {MEMORY_LIMIT_OPTIONS.map((opt) => {
                const active = (x.options.memoryLimit || 0) === opt.value;
                return (
                  <TouchableOpacity
                    key={opt.value}
                    onPress={() => {
                      if (opt.value > 0 && x.memories.length > opt.value) {
                        setConfirmAsk({
                          title: '减少记忆保存上限？',
                          message: `当前有 ${x.memories.length} 条记忆，设为 ${opt.label} 后会自动删除较早的 ${x.memories.length - opt.value} 条，无法恢复。`,
                          confirmLabel: '调整并删除',
                          onConfirm: () => x.applyMemoryLimit(opt.value),
                        });
                      } else {
                        x.applyMemoryLimit(opt.value);
                      }
                    }}
                    style={[
                      S.limitBtn,
                      {
                        borderColor: active ? theme.accent : theme.border,
                        backgroundColor: active ? theme.accentSoft : theme.screen,
                      },
                    ]}
                  >
                    <Text style={[S.limitText, { color: active ? theme.accent : theme.muted }]}>{opt.label}</Text>
                  </TouchableOpacity>
                );
              })}
            </View>
            {x.memories.length === 0 ? (
              <Text style={[S.note, { color: theme.faint }]}>还没有记忆，多聊几轮就会有了。</Text>
            ) : (
              <>
              {(showAllMemories ? x.memories : x.memories.slice(-30)).slice().reverse().map((m) => (
                <View key={m.id} style={[S.memRow, { borderColor: theme.border }]}>
                  <Text style={[S.memText, { color: theme.ink }]} numberOfLines={2}>{m.text}</Text>
                  <TouchableOpacity onPress={() => setConfirmAsk({
                    title: '删除这条记忆？',
                    message: m.text,
                    confirmLabel: '删除',
                    onConfirm: () => x.removeMemory(m.id),
                  })}>
                    <Text style={[S.memDel, { color: theme.faint }]}>删除</Text>
                  </TouchableOpacity>
                </View>
              ))
              }
              {x.memories.length > 30 ? (
                <TouchableOpacity
                  onPress={() => setShowAllMemories((v) => !v)}
                  style={[S.ghostBtn, { borderColor: theme.border, backgroundColor: theme.screen, marginTop: 6 }]}
                >
                  <Text style={[S.ghostText, { color: theme.accent }]}>
                    {showAllMemories ? `收起，只显示最近 30 条` : `展开全部 ${x.memories.length} 条记忆`}
                  </Text>
                </TouchableOpacity>
              ) : null}
              </>
            )}
            <View style={S.btnRow}>
              <TouchableOpacity
                onPress={() => setConfirmAsk({
                  title: '清空全部记忆？',
                  message: `将删除本机保存的 ${x.memories.length} 条长期记忆，路遥之后不会再记得这些事。`,
                  confirmLabel: '清空记忆',
                  onConfirm: x.clearMemories,
                })}
                style={[S.ghostBtn, { borderColor: theme.border, backgroundColor: theme.screen, flex: 1 }]}
              >
                <Text style={[S.ghostText, { color: theme.danger }]}>清空记忆</Text>
              </TouchableOpacity>
              <TouchableOpacity
                onPress={() => setConfirmAsk({
                  title: '清空聊天记录？',
                  message: `将删除当前设备上的 ${x.messages.length} 条对话消息，无法恢复。`,
                  confirmLabel: '清空记录',
                  onConfirm: x.clearChat,
                })}
                style={[S.ghostBtn, { borderColor: theme.border, backgroundColor: theme.screen, flex: 1 }]}
              >
                <Text style={[S.ghostText, { color: theme.accent }]}>清空聊天记录</Text>
              </TouchableOpacity>
            </View>

            <Text style={[S.section, { color: theme.accent }]}>数据导出与导入</Text>
            <Text style={[S.note, { color: theme.faint, marginTop: 0 }]}>
              把全部数据打包成一份 JSON 备份：人设、长期记忆、全部聊天记录、外观与显示适配、Live 形象与 Live2D 模型、模型与语音配置；在另一台设备导入即可近乎完整还原路遥。导出和导入时，路遥会按当前人设与记忆说一句话。
            </Text>
            <View style={S.btnRow}>
              <TouchableOpacity
                onPress={() => setBackupMode('export')}
                style={[S.ghostBtn, { borderColor: theme.accent, backgroundColor: theme.accentSoft, flex: 1 }]}
              >
                <Text style={[S.ghostText, { color: theme.accent }]}>导出数据</Text>
              </TouchableOpacity>
              <TouchableOpacity
                onPress={() => setBackupMode('import')}
                style={[S.ghostBtn, { borderColor: theme.border, backgroundColor: theme.screen, flex: 1 }]}
              >
                <Text style={[S.ghostText, { color: theme.muted }]}>导入数据</Text>
              </TouchableOpacity>
            </View>

            <Text style={[S.section, { color: theme.accent }]}>诊断日志（最近 {x.diag.length} 条）</Text>
            <View style={[S.diagBox, { backgroundColor: theme.screen, borderColor: theme.border }]}>
              {x.diag.length === 0 ? (
                <Text style={[S.diagLine, { color: theme.faint }]}>暂无事件</Text>
              ) : x.diag.slice(-25).map((line, i) => (
                <Text selectable key={`${i}-${line}`} style={[S.diagLine, { color: theme.muted }]}>{line}</Text>
              ))}
            </View>
            <TouchableOpacity
              onPress={() => setConfirmAsk({
                title: '清空诊断日志？',
                message: `将删除最近记录的 ${x.diag.length} 条诊断事件，仅影响问题排查。`,
                confirmLabel: '清空日志',
                onConfirm: x.clearDiag,
              })}
              style={[S.ghostBtn, { borderColor: theme.border, backgroundColor: theme.screen, marginTop: 8 }]}
            >
              <Text style={[S.ghostText, { color: theme.muted }]}>清空日志</Text>
            </TouchableOpacity>
            <Text style={[S.section, { color: theme.accent }]}>显示适配</Text>
            <Text style={[S.note, { color: theme.faint, marginTop: 0 }]}>
              {`当前：${display.shape === 'round' ? '圆形屏幕' : display.shape === 'square' ? '方形屏幕' : '手机竖屏'} · 整体缩放 ${Math.round(display.sizeScale * 100)}% · 字体微调 ${Math.round(display.textScale * 100)}%`}
            </Text>
            <View style={S.btnRow}>
              <TouchableOpacity
                onPress={() => { setSetupStep('shape'); setShowSetup(true); }}
                style={[S.ghostBtn, { borderColor: theme.border, backgroundColor: theme.screen, flex: 1 }]}
              >
                <Text style={[S.ghostText, { color: theme.accent }]}>屏幕形状</Text>
              </TouchableOpacity>
              <TouchableOpacity
                onPress={() => { setSetupStep('tune'); setShowSetup(true); }}
                style={[S.ghostBtn, { borderColor: theme.border, backgroundColor: theme.screen, flex: 1 }]}
              >
                <Text style={[S.ghostText, { color: theme.accent }]}>UI 大小 / DPI</Text>
              </TouchableOpacity>
            </View>
            <Text style={[S.section, { color: theme.accent }]}>关于与反馈</Text>
            <View style={[S.memRow, { borderColor: theme.border }]}>
              <View style={{ flex: 1 }}>
                <Text style={[S.note, { color: theme.ink, marginTop: 0 }]}>开发者：三水</Text>
                <Text style={[S.note, { color: theme.faint, marginTop: 2 }]}>AI·LuYao 独立开发与维护</Text>
              </View>
            </View>
            <TouchableOpacity
              onPress={() => {
                void Linking.openURL('mqqapi://card/show_pslcard?src_type=internal&version=1&uin=762945348')
                  .catch(() => x.flashNotice('更新反馈 QQ 群：762945348'));
              }}
              style={[S.ghostBtn, { borderColor: theme.border, backgroundColor: theme.screen, marginTop: 8 }]}
            >
              <Text style={[S.ghostText, { color: theme.accent }]}>更新反馈群：QQ 762945348</Text>
            </TouchableOpacity>
            <TouchableOpacity
              onPress={() => void Linking.openURL('https://github.com/sanshuiiii1234/luyao-ai').catch(() => {})}
              style={[S.ghostBtn, { borderColor: theme.border, backgroundColor: theme.screen, marginTop: 8 }]}
            >
              <Text style={[S.ghostText, { color: theme.muted }]}>GitHub：https://github.com/sanshuiiii1234/luyao-ai</Text>
            </TouchableOpacity>
            <Text style={[S.section, { color: theme.accent }]}>应用内更新</Text>
            <TouchableOpacity
              onPress={() => { setUpdateTab('update'); setShowUpdate(true); }}
              style={[S.ghostBtn, { borderColor: theme.accent, backgroundColor: theme.accentSoft, marginTop: 2 }]}
            >
              <Text style={[S.ghostText, { color: theme.accent }]}>检查更新（GitHub 镜像下载）</Text>
            </TouchableOpacity>
            <TouchableOpacity
              onPress={() => { setUpdateTab('log'); setShowUpdate(true); }}
              style={[S.ghostBtn, { borderColor: theme.border, backgroundColor: theme.screen, marginTop: 8 }]}
            >
              <Text style={[S.ghostText, { color: theme.muted }]}>查看更新日志</Text>
            </TouchableOpacity>
            <Text style={[S.note, { color: theme.faint }]}>安装包版本：v{APP_VERSION} · 独立开发与维护，模型与语音全部自配</Text>
              </>
            ) : null}
          </Sheet>

          <PersonaSheet visible={showPersona} theme={theme} x={x} onClose={() => setShowPersona(false)} />
          <UpdateSheet visible={showUpdate} theme={theme} initialTab={updateTab} onClose={() => setShowUpdate(false)} onNotice={x.flashNotice} />
          <NoticeDialog
            notice={notice}
            theme={theme}
            onClose={() => setNotice(null)}
            onUpdate={() => { setUpdateTab('update'); setShowUpdate(true); }}
          />
          <ConfirmDialog
            visible={!!confirmAsk}
            title={confirmAsk?.title ?? ''}
            message={confirmAsk?.message}
            confirmLabel={confirmAsk?.confirmLabel}
            theme={theme}
            onCancel={() => setConfirmAsk(null)}
            onConfirm={() => { confirmAsk?.onConfirm(); setConfirmAsk(null); }}
          />
          {backupMode ? (
            <BackupSheet
              key={backupMode}
              visible
              mode={backupMode}
              theme={theme}
              relay={x}
              onClose={() => setBackupMode(null)}
              onFinished={() => {
                setShowConfig(false);
                setBackupMode(null);
              }}
              onImported={async () => {
                await x.reloadAll();
                setVisibleCount(MESSAGE_PAGE);
                const [savedLive, savedInput] = await Promise.all([
                  AsyncStorage.getItem('luyao.defaultLive.v1').catch(() => null),
                  AsyncStorage.getItem('luyao.inputMode.v1').catch(() => null),
                ]);
                setDefaultLive(savedLive === '1');
                if (savedInput === 'voice' || savedInput === 'text') setInputMode(savedInput);
                await onReloadAppearance?.();
              }}
            />
          ) : null}
        </View>
      </KeyboardAvoidingView>

      <LiveSheet
        visible={showLive}
        theme={theme}
        x={x}
        showSettings={showLiveSettings}
        onOpenSettings={() => setShowLiveSettings(true)}
        onCloseSettings={() => setShowLiveSettings(false)}
        onOpenCamera={() => setShowCamera(true)}
        onClose={() => { setShowLiveSettings(false); setShowLive(false); }}
      />
      <Sheet visible={showCamera} title="让她看看" theme={theme} modal onClose={() => setShowCamera(false)}>
        <CameraSheet
          theme={theme}
          onCapture={(image) => {
            setShowCamera(false);
            void x.sendImage(image);
          }}
          onCancel={() => setShowCamera(false)}
          onError={(message) => x.flashNotice(message)}
        />
      </Sheet>
      <SetupWizard
        visible={showSetup}
        theme={theme}
        prefs={display.prefs}
        onUpdate={display.update}
        onFinish={() => setShowSetup(false)}
        initialStep={setupStep}
      />
    </SafeAreaView>
  );
}

function Field({ label, value, onChange, placeholder, theme, secure }: {
  label: string; value: string; onChange: (v: string) => void; placeholder?: string; theme: Theme; secure?: boolean;
}) {
  const S = useScaledStyles(styles);
  return (
    <View style={{ marginTop: 10 }}>
      <Text style={[S.label, { color: theme.muted }]}>{label}</Text>
      <TextInput
        value={value}
        onChangeText={onChange}
        placeholder={placeholder}
        placeholderTextColor={theme.faint}
        secureTextEntry={secure}
        autoCapitalize="none"
        autoCorrect={false}
        style={[S.field, { backgroundColor: theme.screen, borderColor: theme.border, color: theme.ink }]}
      />
    </View>
  );
}

function SegBtn({ label, active, theme, onPress }: { label: string; active: boolean; theme: Theme; onPress: () => void }) {
  const S = useScaledStyles(styles);
  return (
    <TouchableOpacity
      onPress={onPress}
      style={[
        S.segBtn,
        { borderColor: active ? theme.accent : theme.border, backgroundColor: active ? theme.accentSoft : theme.screen },
      ]}
    >
      <Text style={[S.segText, { color: active ? theme.accent : theme.muted }]}>{label}</Text>
    </TouchableOpacity>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, alignItems: 'center' },
  fill: { flex: 1, width: '100%' },
  device: { width: '100%', maxWidth: 480, flex: 1, overflow: 'hidden' },
  configTabs: { flexDirection: 'row', gap: 8, paddingHorizontal: 16, paddingVertical: 10 },
  configTabBtn: { flex: 1, borderWidth: 1, borderRadius: 12, paddingVertical: 8, alignItems: 'center' },
  configTabText: { fontSize: 12, fontWeight: '700' },
  header: {
    paddingHorizontal: 16, paddingTop: 10, paddingBottom: 16,
    borderBottomLeftRadius: 22, borderBottomRightRadius: 22,
  },
  headerRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  titleBox: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 6 },
  title: { fontSize: 17, fontWeight: '700', letterSpacing: 0.2, flexShrink: 1 },
  badge: { paddingHorizontal: 8, paddingVertical: 3, borderRadius: 10 },
  headerBadgeShrink: { flexShrink: 1, minWidth: 0 },
  headerLiveBtn: { flexShrink: 0 },
  badgeText: { fontSize: 10, fontWeight: '600' },
  led: { width: 9, height: 9, borderRadius: 5, borderWidth: 1, marginRight: 4 },
  chip: { borderWidth: 1, borderRadius: 14, paddingHorizontal: 10, paddingVertical: 5 },
  headerChip: { paddingHorizontal: 12, paddingVertical: 6 },
  chipText: { fontSize: 11, fontWeight: '600' },
  status: { fontSize: 11, marginTop: 10, letterSpacing: 0.3 },
  chat: { flex: 1 },
  chatMoreBtn: { alignSelf: 'center', borderWidth: 1, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 6, marginBottom: 10 },
  chatMoreText: { fontSize: 10 },
  chatContent: { paddingTop: 14, paddingBottom: 14, paddingHorizontal: 14, flexGrow: 1 },
  empty: { flex: 1, justifyContent: 'center', alignItems: 'center', paddingHorizontal: 22 },
  emptyIcon: { width: 74, height: 74, borderRadius: 37, alignItems: 'center', justifyContent: 'center' },
  emptyIconInner: { width: 54, height: 54, borderRadius: 27, alignItems: 'center', justifyContent: 'center' },
  emptyWave: { flexDirection: 'row', alignItems: 'center', gap: 3 },
  emptyBar: { width: 3, backgroundColor: '#FFFFFF', borderRadius: 2 },
  emptyTitle: { fontSize: 18, fontWeight: '700', lineHeight: 28, textAlign: 'center', marginTop: 18 },
  emptySub: { fontSize: 12, lineHeight: 20, textAlign: 'center', marginTop: 10 },
  emptyBtn: { marginTop: 22, borderRadius: 22, borderWidth: 1, paddingHorizontal: 22, paddingVertical: 10 },
  emptyBtnText: { fontSize: 13, fontWeight: '600', color: '#FFFFFF' },
  quickBar: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 14, paddingVertical: 8, borderTopWidth: 1 },
  inputRow: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 12, paddingVertical: 9, borderTopWidth: 1 },
  modeCapsule: { height: 42, borderRadius: 21, borderWidth: 1, paddingHorizontal: 13, alignItems: 'center', justifyContent: 'center' },
  modeText: { fontSize: 13, fontWeight: '700' },
  input: { flex: 1, borderRadius: 18, paddingHorizontal: 14, paddingVertical: 9, fontSize: 14, maxHeight: 80 },
  sendBtn: { borderRadius: 18, borderWidth: 1, paddingHorizontal: 16, paddingVertical: 11, justifyContent: 'center' },
  sendText: { fontSize: 13, fontWeight: '700' },
  swatch: { width: 34, height: 34, borderRadius: 17, borderWidth: 2, alignItems: 'center', justifyContent: 'center' },
  swatchDot: { width: 9, height: 9, borderRadius: 5, backgroundColor: '#FFFFFF' },
  hexRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 10, alignItems: 'center' },
  colorPanel: { borderWidth: 1, borderRadius: 14, marginTop: 10, paddingVertical: 6, alignItems: 'center', overflow: 'hidden' },
  hexApply: { borderWidth: 1, borderRadius: 10, paddingHorizontal: 14, paddingVertical: 9 },
  hexApplyText: { fontSize: 12, fontWeight: '700' },
  toggleRow: {
    flexDirection: 'row', alignItems: 'center', gap: 10,
    borderWidth: 1, borderRadius: 14, paddingHorizontal: 12, paddingVertical: 10,
  },
  toggleTitle: { fontSize: 13, fontWeight: '700' },
  toggleNote: { fontSize: 10, lineHeight: 15, marginTop: 2 },
  toggleBtn: { borderWidth: 1, borderRadius: 12, paddingHorizontal: 10, paddingVertical: 6 },
  toggleBtnText: { fontSize: 11, fontWeight: '700' },
  toast: {
    position: 'absolute', left: 16, right: 16, bottom: 86,
    borderRadius: 12, paddingHorizontal: 13, paddingVertical: 9, opacity: 0.95,
  },
  toastText: { fontSize: 12, lineHeight: 18 },
  section: { fontSize: 12, fontWeight: '700', marginTop: 16, marginBottom: 6 },
  label: { fontSize: 11, fontWeight: '600', marginBottom: 4 },
  note: { fontSize: 11, lineHeight: 17, marginTop: 8 },
  field: { borderWidth: 1, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 9, fontSize: 13 },
  promptBox: { borderWidth: 1, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 9, fontSize: 11, lineHeight: 17, minHeight: 130, textAlignVertical: 'top' },
  presetRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 8 },
  keyLinkRow: { borderWidth: 1, borderRadius: 10, paddingVertical: 9, paddingHorizontal: 12, marginTop: 10, alignItems: 'center' },
  keyLinkText: { fontSize: 12, fontWeight: '700' },
  inlineLink: { marginTop: 8 },
  inlineLinkText: { fontSize: 11, fontWeight: '600' },
  presetChip: { borderWidth: 1, borderRadius: 14, paddingHorizontal: 10, paddingVertical: 5 },
  presetText: { fontSize: 11, fontWeight: '600' },
  segRow: { flexDirection: 'row', gap: 8, marginTop: 8 },
  segBtn: { flex: 1, borderWidth: 1, borderRadius: 10, paddingVertical: 8, alignItems: 'center' },
  segText: { fontSize: 12, fontWeight: '600' },
  memRow: { flexDirection: 'row', alignItems: 'center', gap: 10, borderBottomWidth: 1, paddingVertical: 7 },
  memText: { flex: 1, fontSize: 12, lineHeight: 17 },
  memDel: { fontSize: 11, fontWeight: '600' },
  btnRow: { flexDirection: 'row', gap: 8, marginTop: 14 },
  limitBtn: { borderWidth: 1, borderRadius: 11, paddingHorizontal: 11, paddingVertical: 6 },
  limitText: { fontSize: 11, fontWeight: '700' },
  primaryBtn: { flex: 1, borderWidth: 1, borderRadius: 10, paddingVertical: 11, alignItems: 'center' },
  primaryText: { fontSize: 12, fontWeight: '700' },
  ghostBtn: { borderWidth: 1, borderRadius: 10, paddingVertical: 10, paddingHorizontal: 12, alignItems: 'center' },
  ghostText: { fontSize: 12, fontWeight: '600' },
  diagBox: { borderWidth: 1, borderRadius: 10, paddingHorizontal: 10, paddingVertical: 8, marginTop: 6 },
  diagLine: { fontSize: 10, lineHeight: 16 },
});
