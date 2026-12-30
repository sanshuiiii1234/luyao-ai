import React, { useEffect, useRef, useState } from 'react';
import { KeyboardAvoidingView, Platform, SafeAreaView, ScrollView, StatusBar as RNStatusBar, StyleSheet, TextInput, TouchableOpacity, View } from 'react-native';
import { Txt as Text } from './Txt';
import type { ScrollViewInstance } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import type { Theme } from '../constants/theme';
import { useXiaozhi } from '../hooks/useXiaozhi';
import { DEFAULT_OTA_URL } from '../services/xiaozhi';
import { MessageBubble } from './MessageBubble';
import { TalkButton } from './TalkButton';
import { Sheet } from './Sheet';

interface Props {
  theme: Theme;
  scheme: string | null | undefined;
  onBack?: () => void;
}

export function XiaozhiScreen({ theme, scheme, onBack }: Props) {
  const x = useXiaozhi();
  const scrollRef = useRef<ScrollViewInstance | null>(null);
  const [input, setInput] = useState('');
  const [showConfig, setShowConfig] = useState(false);
  const [serverInput, setServerInput] = useState(x.cfg.otaUrl || DEFAULT_OTA_URL);

  useEffect(() => {
    if (showConfig) setServerInput(x.cfg.otaUrl || DEFAULT_OTA_URL);
  }, [showConfig, x.cfg.otaUrl]);

  const ledColor =
    x.phase === 'listening' ? theme.ledRed :
    x.phase === 'thinking' ? theme.ledGreen :
    x.phase === 'speaking' ? theme.ledWhite :
    x.phase === 'error' ? theme.danger :
    x.phase === 'connecting' ? theme.accent :
    theme.border;

  const submit = () => {
    const text = input.trim();
    if (!text) return;
    setInput('');
    x.sendText(text);
  };

  const showActivation = !!x.activationCode;

  return (
    <SafeAreaView style={[styles.root, { backgroundColor: theme.header }]}>
      <StatusBar style="light" />
      <RNStatusBar barStyle="light-content" />
      <KeyboardAvoidingView style={styles.fill} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <View style={[styles.device, { backgroundColor: theme.screen }]}>
          <View style={[styles.header, { backgroundColor: theme.header }]}>
            <View style={styles.headerRow}>
              <View style={styles.titleBox}>
                <Text style={[styles.title, { color: theme.headerInk }]}>AI·LuYao</Text>
                <View style={[styles.badge, { backgroundColor: theme.headerSoft }]}>
                  <Text style={[styles.badgeText, { color: theme.headerInk }]}>
                    {x.connectionKind === 'mqtt'
                      ? '语音已连接 · 按住说话'
                      : x.connectionKind === 'websocket'
                        ? '托管链路 · 已连接'
                        : '定制版 · 待绑定'}
                  </Text>
                </View>
              </View>
              <View style={[styles.led, { backgroundColor: ledColor, borderColor: theme.headerSoft }]} />
              <TouchableOpacity
                onPress={() => setShowConfig(true)}
                style={[styles.chip, styles.headerChip, { backgroundColor: theme.headerSoft, borderColor: 'transparent' }]}
                accessibilityLabel="路遥连接配置"
              >
                <Text style={[styles.chipText, { color: theme.headerInk }]}>配置</Text>
              </TouchableOpacity>
            </View>
            <Text style={[styles.status, { color: theme.headerMuted }]} numberOfLines={2}>
              {x.statusText}
            </Text>
          </View>

          <ScrollView
            ref={scrollRef}
            style={[styles.chat, { backgroundColor: theme.screen }]}
            contentContainerStyle={styles.chatContent}
            onContentSizeChange={() => scrollRef.current?.scrollToEnd({ animated: true })}
            keyboardShouldPersistTaps="handled"
          >
            {!x.supported ? (
              <View style={styles.empty}>
                <Text style={[styles.emptyTitle, { color: theme.ink }]}>路遥定制版仅在 Android 安装版可用</Text>
                <Text style={[styles.emptySub, { color: theme.faint }]}>
                  它需要手机端的 Opus 采集与播放能力；Web 预览与 Expo Go 里没有这个原生模块。
                </Text>
              </View>
            ) : showActivation ? (
              <View style={[styles.activateCard, { backgroundColor: theme.surface, borderColor: theme.border }]}>
                <Text style={[styles.activateTitle, { color: theme.accent }]}>绑定这台手机 · 路遥</Text>
                <Text style={[styles.activateSub, { color: theme.muted }]}>
                  {x.otaMessage || '请在控制台输入下方激活码。'}
                </Text>
                <View style={[styles.codeBox, { backgroundColor: theme.accentSoft }]}>
                  <Text style={[styles.code, { color: theme.accent }]} selectable>{x.activationCode}</Text>
                </View>
                <Text style={[styles.activateHint, { color: theme.faint }]}>
                  浏览器打开 xiaozhi.me 控制台 →「添加设备」→ 输入上面 6 位数字。此码会保持有效直到绑定成功，只需绑定这一次，之后打开 App 自动连接。
                </Text>
              </View>
            ) : x.messages.length === 0 ? (
              <View style={styles.empty}>
                <View style={[styles.emptyIcon, { backgroundColor: theme.accentSoft }]}>
                  <View style={[styles.emptyIconInner, { backgroundColor: theme.accent }]}>
                    <View style={styles.emptyWave}>
                      <View style={[styles.emptyBar, { height: 10 }]} />
                      <View style={[styles.emptyBar, { height: 20 }]} />
                      <View style={[styles.emptyBar, { height: 14 }]} />
                      <View style={[styles.emptyBar, { height: 22 }]} />
                    </View>
                  </View>
                </View>
                <Text style={[styles.emptyTitle, { color: theme.ink }]}>和路遥说点什么</Text>
                <Text style={[styles.emptySub, { color: theme.faint }]}>
                  这就是路遥智伴定制版：默认连官方托管，也可以切到自建开源服务；按住下方按钮说话，松手发送，上滑取消。按住下方按钮说话，松手就发送，上滑可取消。
                </Text>
                <TouchableOpacity
                  onPress={() => { void x.refreshOta(); }}
                  style={[styles.emptyBtn, { backgroundColor: theme.accent }]}
                >
                  <Text style={[styles.emptyBtnText, { color: theme.headerInk }]}>
                    {x.connected ? '重新连接' : '获取配置 / 激活码'}
                  </Text>
                </TouchableOpacity>
              </View>
            ) : (
              x.messages.map((m, i) => (
                <MessageBubble
                  key={m.id}
                  message={m}
                  theme={theme}
                  animate={i === x.messages.length - 1 && m.role === 'luyao'}
                />
              ))
            )}
          </ScrollView>

          <View style={[styles.quickBar, { backgroundColor: theme.surface, borderTopColor: theme.border }]}>
            <TouchableOpacity
              onPress={x.toggleMuted}
              style={[
                styles.chip,
                { borderColor: x.muted ? theme.accent : theme.border, backgroundColor: x.muted ? theme.accentSoft : theme.surface },
              ]}
            >
              <Text style={[styles.chipText, { color: x.muted ? theme.accent : theme.muted }]}>
                {x.muted ? '静音（只出字）' : '静音'}
              </Text>
            </TouchableOpacity>
            <View style={{ flex: 1 }} />
            <TouchableOpacity
              onPress={() => { void x.refreshOta(); }}
              style={[styles.chip, { borderColor: theme.border, backgroundColor: theme.surface }]}
            >
              <Text style={[styles.chipText, { color: theme.accent }]}>{x.connected ? '重连' : '连接'}</Text>
            </TouchableOpacity>
          </View>

          <View style={[styles.inputRow, { backgroundColor: theme.surface, borderTopColor: theme.border }]}>
            <TextInput
              value={input}
              onChangeText={setInput}
              onSubmitEditing={submit}
              placeholder="也可以直接打字问…"
              placeholderTextColor={theme.faint}
              style={[styles.input, { backgroundColor: theme.input, color: theme.ink }]}
              multiline
              maxLength={500}
            />
            <TouchableOpacity
              onPress={submit}
              disabled={!input.trim() || !x.connected}
              style={[
                styles.sendBtn,
                { backgroundColor: input.trim() && x.connected ? theme.accent : theme.border },
              ]}
            >
              <Text style={styles.sendText}>发送</Text>
            </TouchableOpacity>
          </View>

          <View style={{ backgroundColor: theme.surface }}>
            <TalkButton
              theme={theme}
              recording={x.phase === 'listening'}
              disabled={!x.supported || !x.connected || x.phase === 'connecting'}
              onStart={x.startRecording}
              onFinish={x.finishRecording}
            />
          </View>

          {x.notice ? (
            <View style={[styles.toast, { backgroundColor: '#1E3A63' }]} pointerEvents="none">
              <Text style={[styles.toastText, { color: '#FFFFFF' }]} numberOfLines={3}>{x.notice}</Text>
            </View>
          ) : null}

          <Sheet visible={showConfig} title="路遥 · 连接状态" theme={theme} onClose={() => setShowConfig(false)}>
            <Text style={[styles.section, { color: theme.accent }]}>绑定状态</Text>
            <Text style={[styles.note, { color: theme.faint, marginTop: 0 }]}>
              默认走官方托管服务：首次打开获取 6 位激活码，在 xiaozhi.me 控制台绑定一次后自动连接，
              语音识别、大模型、音色都不需要再配置。
            </Text>

            <Text style={[styles.section, { color: theme.accent }]}>服务器地址（官方托管 / 自建开源）</Text>
            <Text style={[styles.note, { color: theme.faint, marginTop: 0 }]}>
              自建 xiaozhi-esp32-server 后，填 http://服务器IP:8003 保存即可切换到自己的服务端：
              本地 SenseVoice 语音识别免费、人设与记忆都在自己手里。
            </Text>
            <TextInput
              value={serverInput}
              onChangeText={setServerInput}
              placeholder={DEFAULT_OTA_URL}
              placeholderTextColor={theme.faint}
              autoCapitalize="none"
              autoCorrect={false}
              keyboardType="url"
              style={[styles.field, { backgroundColor: theme.screen, borderColor: theme.border, color: theme.ink, marginTop: 8 }]}
            />
            <View style={styles.btnRow}>
              <TouchableOpacity
                onPress={() => { x.switchServer(serverInput); setShowConfig(false); }}
                style={[styles.primaryBtn, { backgroundColor: theme.accent, borderColor: theme.accent }]}
              >
                <Text style={[styles.primaryText, { color: theme.headerInk }]}>保存并连接</Text>
              </TouchableOpacity>
              <TouchableOpacity
                onPress={() => { setServerInput(DEFAULT_OTA_URL); x.switchServer(DEFAULT_OTA_URL); }}
                style={[styles.ghostBtn, { borderColor: theme.border, backgroundColor: theme.screen }]}
              >
                <Text style={[styles.ghostText, { color: theme.accent }]}>恢复官方服务器</Text>
              </TouchableOpacity>
            </View>

            <Text style={[styles.section, { color: theme.accent }]}>语音方式（QQ 式按住说话）</Text>
            <Text style={[styles.note, { color: theme.faint, marginTop: 0 }]}>
              按住下方按钮开始录音，松手立即发送并等待路遥回复；按住时手指上滑超过一定距离变成「松开取消」，
              松手即放弃本次语音。不再常开麦克风，也不会有说话被漏录的情况。
            </Text>
            <TouchableOpacity
              onPress={x.toggleAec}
              style={[styles.ghostBtn, {
                borderColor: x.aecEnabled ? theme.border : theme.accent,
                backgroundColor: theme.screen,
                marginTop: 8,
                width: '100%',
              }]}
            >
              <Text style={[styles.ghostText, { color: x.aecEnabled ? theme.muted : theme.accent }]}>
                {x.aecEnabled ? '系统回声消除：开（录不到人声可关）' : '增强收音：已关闭回声消除'}
              </Text>
            </TouchableOpacity>

            <Text style={[styles.section, { color: theme.accent }]}>这台“设备”的身份</Text>
            <Text style={[styles.mono, { color: theme.ink }]} selectable>Device-Id: {x.cfg.deviceId}</Text>
            <Text style={[styles.mono, { color: theme.muted }]} selectable>Client-Id: {x.cfg.clientId}</Text>
            <Text style={[styles.note, { color: theme.faint }]}>
              当前链路：{x.connectionKind === 'mqtt' ? 'MQTT + UDP/AES 加密音频（官方 TLS 8883 / 自建明文 1883）' : x.connectionKind === 'websocket' ? 'WebSocket Opus 流' : '未连接'}
              {'\n'}安装包版本：v0.21.0
            </Text>

            <View style={styles.btnRow}>
              <TouchableOpacity
                onPress={() => { setShowConfig(false); void x.refreshOta(); }}
                style={[styles.primaryBtn, { backgroundColor: theme.accent, borderColor: theme.accent }]}
              >
                <Text style={[styles.primaryText, { color: theme.headerInk }]}>重新连接</Text>
              </TouchableOpacity>
              <TouchableOpacity
                onPress={x.resetIdentity}
                style={[styles.ghostBtn, { borderColor: theme.border, backgroundColor: theme.screen }]}
              >
                <Text style={[styles.ghostText, { color: theme.accent }]}>换一台新设备</Text>
              </TouchableOpacity>
            </View>
            <Text style={[styles.note, { color: theme.faint }]}>
              换设备后会生成新的 Device-Id / Client-Id，需要在 xiaozhi.me 控制台重新绑定一次激活码。
            </Text>
            <TouchableOpacity
              onPress={x.clearMessages}
              style={[styles.ghostBtn, { borderColor: theme.border, backgroundColor: theme.screen, marginTop: 12, width: '100%' }]}
            >
              <Text style={[styles.ghostText, { color: theme.accent }]}>清空聊天记录</Text>
            </TouchableOpacity>

            <Text style={[styles.section, { color: theme.accent }]}>诊断日志（自动保存最近 200 条）</Text>
            <Text style={[styles.note, { color: theme.faint, marginTop: 0 }]}>
              连不上或语音异常时，点「复制日志」把内容发我，可直接看到卡在哪一步。
            </Text>
            <View style={[styles.btnRow, { marginTop: 8 }]}>
              <TouchableOpacity
                onPress={x.copyDiag}
                style={[styles.primaryBtn, { backgroundColor: theme.screen, borderColor: theme.accent }]}
              >
                <Text style={[styles.primaryText, { color: theme.accent }]}>复制日志</Text>
              </TouchableOpacity>
              <TouchableOpacity
                onPress={x.clearDiag}
                style={[styles.ghostBtn, { borderColor: theme.border, flex: 1 }]}
              >
                <Text style={[styles.ghostText, { color: theme.muted }]}>清空日志</Text>
              </TouchableOpacity>
            </View>
            <View style={[styles.diagBox, { backgroundColor: theme.screen, borderColor: theme.border }]}>
              {x.diag.length === 0 ? (
                <Text style={[styles.diagLine, { color: theme.faint }]}>暂无事件</Text>
              ) : x.diag.map((line, i) => (
                <Text selectable key={`${i}-${line}`} style={[styles.diagLine, { color: theme.muted }]}>{line}</Text>
              ))}
            </View>
          </Sheet>
        </View>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  fill: { flex: 1, width: '100%' },
  device: {
    width: '100%', maxWidth: 480, flex: 1, overflow: 'hidden',
  },
  header: { paddingHorizontal: 16, paddingTop: 8, paddingBottom: 14 },
  headerRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  titleBox: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 8 },
  title: { fontSize: 18, fontWeight: '700', letterSpacing: 0.3 },
  badge: { paddingHorizontal: 8, paddingVertical: 3, borderRadius: 10 },
  badgeText: { fontSize: 10, fontWeight: '600' },
  led: { width: 9, height: 9, borderRadius: 5, borderWidth: 1, marginRight: 4 },
  chip: { borderWidth: 1, borderRadius: 14, paddingHorizontal: 10, paddingVertical: 5 },
  headerChip: { paddingHorizontal: 12, paddingVertical: 6 },
  chipText: { fontSize: 11, fontWeight: '600' },
  dot: { width: 6, height: 6, borderRadius: 3 },
  status: { fontSize: 11, marginTop: 8, letterSpacing: 0.3 },
  chat: { flex: 1 },
  chatContent: { paddingTop: 14, paddingBottom: 14, paddingHorizontal: 14, flexGrow: 1 },
  empty: { flex: 1, justifyContent: 'center', alignItems: 'center', paddingHorizontal: 22 },
  emptyIcon: { width: 74, height: 74, borderRadius: 37, alignItems: 'center', justifyContent: 'center' },
  emptyIconInner: { width: 54, height: 54, borderRadius: 27, alignItems: 'center', justifyContent: 'center' },
  emptyWave: { flexDirection: 'row', alignItems: 'center', gap: 3 },
  emptyBar: { width: 3, backgroundColor: '#FFFFFF', borderRadius: 2 },
  emptyTitle: { fontSize: 18, fontWeight: '700', lineHeight: 28, textAlign: 'center', marginTop: 18 },
  emptySub: { fontSize: 12, lineHeight: 20, textAlign: 'center', marginTop: 10 },
  emptyBtn: { marginTop: 22, borderRadius: 22, paddingHorizontal: 22, paddingVertical: 10 },
  emptyBtnText: { fontSize: 13, fontWeight: '600' },
  activateCard: { borderWidth: 1, borderRadius: 16, padding: 18, marginTop: 14 },
  activateTitle: { fontSize: 14, fontWeight: '700' },
  activateSub: { fontSize: 12, lineHeight: 18, marginTop: 6 },
  codeBox: { borderRadius: 12, marginVertical: 14, paddingVertical: 8 },
  code: { fontSize: 40, fontWeight: '800', letterSpacing: 8, textAlign: 'center' },
  activateHint: { fontSize: 11, lineHeight: 18 },
  quickBar: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 14, paddingVertical: 8, borderTopWidth: 1 },
  inputRow: { flexDirection: 'row', alignItems: 'flex-end', gap: 8, paddingHorizontal: 14, paddingVertical: 9, borderTopWidth: 1 },
  input: { flex: 1, borderRadius: 18, paddingHorizontal: 14, paddingVertical: 9, fontSize: 14, maxHeight: 80 },
  sendBtn: { borderRadius: 18, paddingHorizontal: 16, paddingVertical: 11, justifyContent: 'center' },
  sendText: { color: '#FFFFFF', fontSize: 13, fontWeight: '700' },
  toast: {
    position: 'absolute', left: 16, right: 16, bottom: 130,
    borderRadius: 12, paddingHorizontal: 13, paddingVertical: 9, opacity: 0.95,
  },
  toastText: { fontSize: 12, lineHeight: 18 },
  section: { fontSize: 12, fontWeight: '700', marginTop: 14, marginBottom: 6 },
  field: { borderWidth: 1, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 9, fontSize: 13 },
  note: { fontSize: 11, lineHeight: 17, marginTop: 8 },
  mono: { fontSize: 11, lineHeight: 18, marginTop: 2 },
  btnRow: { flexDirection: 'row', gap: 8, marginTop: 14 },
  primaryBtn: { flex: 1, borderWidth: 1, borderRadius: 10, paddingVertical: 11, alignItems: 'center' },
  primaryText: { fontSize: 12, fontWeight: '700' },
  ghostBtn: { borderWidth: 1, borderRadius: 10, paddingVertical: 10, paddingHorizontal: 12, alignItems: 'center' },
  ghostText: { fontSize: 12, fontWeight: '600' },
  diagBox: { borderWidth: 1, borderRadius: 10, paddingHorizontal: 10, paddingVertical: 8, marginTop: 6 },
  diagLine: { fontSize: 10, lineHeight: 16 },
});
