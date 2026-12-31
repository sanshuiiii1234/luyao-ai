import React, { useEffect, useState } from 'react';
import { StyleSheet, Switch, TextInput, TouchableOpacity, View } from 'react-native';
import { Txt as Text } from './Txt';
import type { AgentConfig, AppOptions, VoiceConfig } from '../types';
import type { Theme } from '../constants/theme';
import { isBreezeVoice } from '../services/voice';
import { useScaledStyles } from '../constants/display';
import { ConfirmDialog } from './ConfirmDialog';

interface Props {
  theme: Theme;
  mode: 'demo' | 'agent';
  setMode: (v: 'demo' | 'agent') => void;
  agentCfg: AgentConfig;
  setAgentCfg: React.Dispatch<React.SetStateAction<AgentConfig>>;
  voiceCfg: VoiceConfig;
  setVoiceCfg: React.Dispatch<React.SetStateAction<VoiceConfig>>;
  options: AppOptions;
  setOptions: React.Dispatch<React.SetStateAction<AppOptions>>;
  testResult: { ok: boolean; message: string } | null;
  testing: boolean;
  onTest: () => void;
  onTestVoice: () => void;
  onCheckSpeech: () => void;
  onClearAll: () => void;
}

function Field({ label, value, onChange, placeholder, theme, secure, multiline, autoCapitalize, readOnly }: {
  label: string; value: string; onChange: (v: string) => void; placeholder?: string;
  theme: Theme; secure?: boolean; multiline?: boolean; autoCapitalize?: 'none' | 'sentences'; readOnly?: boolean;
}) {
  return (
    <View style={styles.field}>
      <Text style={[styles.label, { color: theme.muted }]}>{label}</Text>
      <TextInput
        value={value}
        onChangeText={onChange}
        placeholder={placeholder}
        placeholderTextColor={theme.faint}
        secureTextEntry={secure}
        multiline={multiline}
        editable={!readOnly}
        autoCapitalize={autoCapitalize ?? 'none'}
        autoCorrect={false}
        style={[styles.input, { backgroundColor: theme.input, borderColor: theme.border, color: theme.ink, minHeight: multiline ? 116 : 40 }]}
      />
    </View>
  );
}

function Toggle({ label, sub, value, onChange, theme }: {
  label: string; sub?: string; value: boolean; onChange: (v: boolean) => void; theme: Theme;
}) {
  return (
    <View style={[styles.toggleRow, { borderColor: theme.border }]}>
      <View style={{ flex: 1 }}>
        <Text style={[styles.toggleTitle, { color: theme.ink }]}>{label}</Text>
        {sub ? <Text style={[styles.toggleSub, { color: theme.faint }]}>{sub}</Text> : null}
      </View>
      <Switch value={value} onValueChange={onChange} trackColor={{ true: theme.accent, false: theme.border }} thumbColor="#FFFFFF" />
    </View>
  );
}

function TimeoutField({ theme, valueMs, onCommit }: {
  theme: Theme; valueMs: number; onCommit: (ms: number) => void;
}) {
  const [text, setText] = useState(String(Math.round(valueMs / 1000)));
  useEffect(() => {
    setText(String(Math.round(valueMs / 1000)));
  }, [valueMs]);
  return (
    <Field
      label="超时（秒）"
      value={text}
      onChange={(v) => {
        const digits = v.replace(/[^0-9]/g, '');
        setText(digits);
        const n = parseInt(digits, 10);
        if (n >= 5) onCommit(Math.min(180, n) * 1000);
      }}
      placeholder="30"
      theme={theme}
    />
  );
}

function SpeedField({ theme, value, onCommit }: { theme: Theme; value: number; onCommit: (v: number) => void }) {
  const [text, setText] = useState(String(value));
  useEffect(() => {
    setText(String(value));
  }, [value]);
  return (
    <Field
      label="语速（0.6–1.6，1 为正常）"
      value={text}
      onChange={(v) => {
        const clean = v.replace(/[^0-9.]/g, '').replace(/(\..*)\./g, '$1');
        setText(clean);
        const n = parseFloat(clean);
        if (!Number.isNaN(n) && n >= 0.6 && n <= 1.6) onCommit(Math.round(n * 100) / 100);
      }}
      placeholder="1"
      theme={theme}
    />
  );
}

export function SettingsSheet({
  theme, mode, setMode, agentCfg, setAgentCfg, voiceCfg, setVoiceCfg, options, setOptions,
  testResult, testing, onTest, onTestVoice, onCheckSpeech, onClearAll,
}: Props) {
  const S = useScaledStyles(styles);
  const [confirmClear, setConfirmClear] = useState(false);
  const breezeDetected = isBreezeVoice(voiceCfg, agentCfg);
  const patchAgent = (p: Partial<AgentConfig>) => setAgentCfg((prev) => ({ ...prev, ...p }));
  const patchVoice = (p: Partial<VoiceConfig>) => setVoiceCfg((prev) => ({ ...prev, ...p }));
  const patchOptions = (p: Partial<AppOptions>) => setOptions((prev) => ({ ...prev, ...p }));

  return (
    <View>
      <Text style={[S.section, { color: theme.accent }]}>运行模式</Text>
      <View style={S.segment}>
        {(['demo', 'agent'] as const).map((m) => (
          <TouchableOpacity
            key={m}
            onPress={() => setMode(m)}
            style={[S.segmentBtn, { backgroundColor: mode === m ? theme.accent : theme.input, borderColor: theme.border }]}
          >
            <Text style={[S.segmentText, { color: mode === m ? '#FFFFFF' : theme.muted }]}>
              {m === 'demo' ? '离线演示' : '自接 Agent'}
            </Text>
          </TouchableOpacity>
        ))}
      </View>
      <Text style={[S.note, { color: theme.faint }]}>
        自接 Agent 时，App 会把人设、检索到的记忆与最近 20 轮对话一起发给你的服务；密钥只存在本机。
      </Text>

      <Text style={[S.section, { color: theme.accent }]}>Agent 接入</Text>
      <View style={S.segment}>
        {(['openai', 'webhook'] as const).map((p) => (
          <TouchableOpacity
            key={p}
            onPress={() => patchAgent({ protocol: p })}
            style={[S.segmentBtn, { backgroundColor: agentCfg.protocol === p ? theme.accent : theme.input, borderColor: theme.border }]}
          >
            <Text style={[S.segmentText, { color: agentCfg.protocol === p ? '#FFFFFF' : theme.muted }]}>
              {p === 'openai' ? 'OpenAI 兼容接口' : '自定义 Webhook'}
            </Text>
          </TouchableOpacity>
        ))}
      </View>

      {agentCfg.protocol === 'openai' ? (
        <>
          <Field label="Base URL" value={agentCfg.baseUrl} onChange={(v) => patchAgent({ baseUrl: v })} placeholder="https://api.minimaxi.com/v1" theme={theme} />
          <Field label="API Key" value={agentCfg.apiKey} onChange={(v) => patchAgent({ apiKey: v })} placeholder="填你自己的密钥" theme={theme} secure />
          <Field label="模型名" value={agentCfg.model} onChange={(v) => patchAgent({ model: v })} placeholder="abab6.5s-chat" theme={theme} />
          <Text style={[S.note, { color: theme.faint }]}>
            想用「看一眼」摄像头，请让模型名支持图像输入（如 GPT-4o、Qwen-VL、MiniMax-VL 等），画面会以 image_url 的 base64 形式随消息发送。
          </Text>
        </>
      ) : (
        <>
          <Field label="Webhook 地址" value={agentCfg.webhookUrl} onChange={(v) => patchAgent({ webhookUrl: v })} placeholder="https://your-agent.example.com/chat" theme={theme} />
          <Field label="Bearer Token（可选）" value={agentCfg.apiKey} onChange={(v) => patchAgent({ apiKey: v })} placeholder="可留空" theme={theme} secure />
          <Text style={[S.note, { color: theme.faint }]}>
            请求体：{'{ message, history, memories, persona, audio?, image? }'}；返回 {'{ "reply": "..." }'} 或 OpenAI choices 格式均可。长按录音在 audio.base64，摄像头画面在 image.base64。
          </Text>
        </>
      )}

      <TimeoutField theme={theme} valueMs={agentCfg.timeoutMs} onCommit={(ms) => patchAgent({ timeoutMs: ms })} />

      <Field label="人设 System Prompt（自动生成，只读）" value={agentCfg.systemPrompt} onChange={() => {}} theme={theme} multiline autoCapitalize="sentences" readOnly />
      <Text style={[S.note, { color: theme.faint }]}>
        这段提示词由「人设」面板里的名字、性格、说话习惯自动拼成，再加上内置的活人感规则与唯一性底层机制。想改人设请回主界面点「人设」编辑，改完这里会同步更新；直接手改这里的内容不会生效。
      </Text>

      <TouchableOpacity
        onPress={onTest}
        disabled={testing}
        style={[S.testBtn, { backgroundColor: theme.accentSoft, borderColor: theme.accent, opacity: testing ? 0.6 : 1 }]}
      >
        <Text style={[S.testText, { color: theme.accent }]}>
          {testing ? '正在连接，请稍候…' : '测试连接（发一句「路遥在吗？」）'}
        </Text>
      </TouchableOpacity>
      {testResult ? (
        <Text style={[S.testResult, { color: testResult.ok ? theme.accent : theme.danger }]}>{testResult.message}</Text>
      ) : null}

      <Text style={[S.section, { color: theme.accent }]}>语音（听与说）</Text>
      <Text style={[S.note, { color: theme.faint }]}>
        默认用手机自带的听与说，不用填任何地址和 Key。只有想换更好的音色或识别精度时，才需要在下面接入云端服务。
      </Text>

      <Text style={[S.label, { color: theme.muted }]}>语音识别 ASR（按一下说话 → 文字）</Text>
      <View style={S.segment}>
        {(['system', 'openai', 'off'] as const).map((p) => (
          <TouchableOpacity
            key={p}
            onPress={() => patchVoice({ asrProvider: p })}
            style={[S.segmentBtn, { backgroundColor: voiceCfg.asrProvider === p ? theme.accent : theme.input, borderColor: theme.border }]}
          >
            <Text style={[S.segmentText, { color: voiceCfg.asrProvider === p ? '#FFFFFF' : theme.muted }]}>
              {p === 'system' ? '手机自带' : p === 'openai' ? '云端 ASR' : '关闭'}
            </Text>
          </TouchableOpacity>
        ))}
      </View>
      {voiceCfg.asrProvider === 'system' ? (
        <>
          <Text style={[S.note, { color: theme.faint }]}>
            直接用手机自带中文语音识别，免费、不用填地址和 Key。回「路遥」页按住绿色说话键即开始听，松手结束聆听并把话送出去。想要像盒子一样免按键边说边听，点顶部的「小智」即可，那里连大模型和声音都一并托管。
          </Text>
          <TouchableOpacity onPress={onCheckSpeech} style={[S.testBtn, { backgroundColor: theme.accentSoft, borderColor: theme.accent }]}>
            <Text style={[S.testText, { color: theme.accent }]}>检测这台手机的系统语音识别</Text>
          </TouchableOpacity>
        </>
      ) : voiceCfg.asrProvider === 'openai' ? (
        <>
          <Field label="ASR Base URL（可留空沿用）" value={voiceCfg.asrBaseUrl} onChange={(v) => patchVoice({ asrBaseUrl: v })} placeholder="https://api.openai.com/v1" theme={theme} />
          <Field label="ASR API Key（可留空沿用）" value={voiceCfg.asrApiKey} onChange={(v) => patchVoice({ asrApiKey: v })} placeholder="留空则使用 Agent 的 Key" theme={theme} secure />
          <Field label="ASR 模型" value={voiceCfg.asrModel} onChange={(v) => patchVoice({ asrModel: v })} placeholder="whisper-1" theme={theme} />
          <Text style={[S.note, { color: theme.faint }]}>
            请求 POST {'{Base URL}/audio/transcriptions'}，multipart 上传录音文件；硅基流动 SenseVoice、Groq Whisper 等 OpenAI 兼容接口也可以直接填。云端 ASR 可配合「免按键连续对话」使用。
          </Text>
        </>
      ) : (
        <Text style={[S.note, { color: theme.faint }]}>
          未开启时：App 端录音只有在「自定义 Webhook」协议下才会把 audio.base64 发给你的 Agent。
        </Text>
      )}

      <Text style={[S.label, { color: theme.muted }]}>语音合成 TTS（路遥的声音）</Text>
      <View style={S.segment}>
        {(['system', 'openai', 'minimax', 'breeze'] as const).map((p) => (
          <TouchableOpacity
            key={p}
            onPress={() =>
              patchVoice({
                ttsProvider: p,
                ...(p === 'breeze' ? {
                  ttsBaseUrl: voiceCfg.ttsBaseUrl || 'https://api.breeze.blue',
                  ttsModel: voiceCfg.ttsModel === 'tts-1' || !voiceCfg.ttsModel
                    ? 'breeze-tts-2-multilingual' : voiceCfg.ttsModel,
                } : {}),
                ...(p === 'openai' && !breezeDetected ? { ttsModel: 'tts-1', ttsVoice: 'alloy' } : {}),
                ...(p === 'minimax' ? { ttsModel: 'speech-2.5-hd-preview', ttsVoice: 'female-shaonv' } : {}),
              })
            }
            style={[S.segmentBtn, { backgroundColor: voiceCfg.ttsProvider === p ? theme.accent : theme.input, borderColor: theme.border }]}
          >
            <Text style={[S.segmentText, { color: voiceCfg.ttsProvider === p ? '#FFFFFF' : theme.muted }]}>
              {p === 'system' ? '系统' : p === 'openai' ? 'OpenAI' : p === 'minimax' ? 'MiniMax' : 'BreezeBlue'}
            </Text>
          </TouchableOpacity>
        ))}
      </View>
      {breezeDetected ? (
        <>
          {voiceCfg.ttsProvider === 'openai' ? (
            <Text style={[S.note, { color: theme.accent, marginTop: 0 }]}>
              检测到 BreezeBlue 的地址 / 模型 / 音色，已自动按 BreezeBlue 协议请求（也可直接选「BreezeBlue」）。
            </Text>
          ) : null}
          <Field label="BreezeBlue Base URL" value={voiceCfg.ttsBaseUrl} onChange={(v) => patchVoice({ ttsBaseUrl: v })} placeholder="https://api.breeze.blue" theme={theme} />
          <Field label="API Key（可留空沿用）" value={voiceCfg.ttsApiKey} onChange={(v) => patchVoice({ ttsApiKey: v })} placeholder="留空则使用 Agent 的 Key" theme={theme} secure />
          <Field label="模型 model_id" value={voiceCfg.ttsModel} onChange={(v) => patchVoice({ ttsModel: v })} placeholder="breeze-tts-2-multilingual" theme={theme} />
          <Field label="音色 ID（voc_ 开头）" value={voiceCfg.ttsVoice} onChange={(v) => patchVoice({ ttsVoice: v })} placeholder="voc_32f26adgs4w7" theme={theme} />
          <SpeedField theme={theme} value={voiceCfg.ttsSpeed} onCommit={(v) => patchVoice({ ttsSpeed: v })} />
          <Text style={[S.note, { color: theme.faint }]}>
            请求 POST {'{Base URL}/v1/text-to-speech/{音色 ID}?output_format=mp3'}，使用 xi-api-key 鉴权，返回 mp3 后在 App 内播放。
          </Text>
        </>
      ) : voiceCfg.ttsProvider === 'system' ? (
        <Text style={[S.note, { color: theme.faint }]}>使用手机自带语音朗读，不产生费用，但音色比较机械。</Text>
      ) : voiceCfg.ttsProvider === 'openai' ? (
        <>
          <Field label="TTS Base URL（可留空沿用）" value={voiceCfg.ttsBaseUrl} onChange={(v) => patchVoice({ ttsBaseUrl: v })} placeholder="https://api.openai.com/v1" theme={theme} />
          <Field label="TTS API Key（可留空沿用）" value={voiceCfg.ttsApiKey} onChange={(v) => patchVoice({ ttsApiKey: v })} placeholder="留空则使用 Agent 的 Key" theme={theme} secure />
          <Field label="TTS 模型" value={voiceCfg.ttsModel} onChange={(v) => patchVoice({ ttsModel: v })} placeholder="tts-1" theme={theme} />
          <Field label="音色 Voice" value={voiceCfg.ttsVoice} onChange={(v) => patchVoice({ ttsVoice: v })} placeholder="alloy / nova / shimmer" theme={theme} />
          <SpeedField theme={theme} value={voiceCfg.ttsSpeed} onCommit={(v) => patchVoice({ ttsSpeed: v })} />
          <Text style={[S.note, { color: theme.faint }]}>请求 POST {'{Base URL}/audio/speech'}，返回 mp3 后在 App 内播放。</Text>
        </>
      ) : (
        <>
          <Field label="MiniMax Base URL" value={voiceCfg.ttsBaseUrl} onChange={(v) => patchVoice({ ttsBaseUrl: v })} placeholder="https://api.minimaxi.com/v1" theme={theme} />
          <Field label="MiniMax API Key" value={voiceCfg.ttsApiKey} onChange={(v) => patchVoice({ ttsApiKey: v })} placeholder="留空则使用 Agent 的 Key" theme={theme} secure />
          <Field label="GroupId（可选）" value={voiceCfg.ttsGroupId} onChange={(v) => patchVoice({ ttsGroupId: v })} placeholder="部分账号需要填写" theme={theme} />
          <Field label="TTS 模型" value={voiceCfg.ttsModel} onChange={(v) => patchVoice({ ttsModel: v })} placeholder="speech-2.5-hd-preview" theme={theme} />
          <Field label="音色 voice_id" value={voiceCfg.ttsVoice} onChange={(v) => patchVoice({ ttsVoice: v })} placeholder="female-shaonv" theme={theme} />
          <SpeedField theme={theme} value={voiceCfg.ttsSpeed} onCommit={(v) => patchVoice({ ttsSpeed: v })} />
          <Text style={[S.note, { color: theme.faint }]}>
            请求 POST {'{Base URL}/t2a_v2'}，支持情绪语音与声纹克隆；把已授权克隆的音色 ID 填进 voice_id 即可以路遥的音色说话。
          </Text>
        </>
      )}
      <TouchableOpacity onPress={onTestVoice} style={[S.testBtn, { backgroundColor: theme.accentSoft, borderColor: theme.accent }]}>
        <Text style={[S.testText, { color: theme.accent }]}>试听一句「阿雾，我在这里」</Text>
      </TouchableOpacity>

      <Text style={[S.section, { color: theme.accent }]}>体验与记忆</Text>
      <Toggle label="注入长期记忆" sub="把相关记忆写进 system prompt" value={options.memoryInject} onChange={(v) => patchOptions({ memoryInject: v })} theme={theme} />
      <Toggle label="自动抽取用户事实" sub="识别「记住…」「我喜欢…」等句式" value={options.autoExtract} onChange={(v) => patchOptions({ autoExtract: v })} theme={theme} />
      <Toggle label="语音播报" sub={voiceCfg.ttsProvider === 'system' ? '路遥回复后用本机语音朗读' : '路遥回复后用配置的云端音色朗读'} value={options.voiceOutput} onChange={(v) => patchOptions({ voiceOutput: v })} theme={theme} />
      <Toggle label="按一下语音输入" sub="用手机自带语音识别（免费），或切换云端 ASR" value={options.voiceInput} onChange={(v) => patchOptions({ voiceInput: v })} theme={theme} />
      <Toggle label="免按键连续对话" sub="像盒子一样：自动听、自动断句、自己说；按一下可打断" value={options.handsFree} onChange={(v) => patchOptions({ handsFree: v })} theme={theme} />

      <TouchableOpacity
        onPress={() => setConfirmClear(true)}
        style={[S.clearBtn, { borderColor: theme.danger }]}
      >
        <Text style={[S.clearText, { color: theme.danger }]}>清除本机记忆、对话与配置</Text>
      </TouchableOpacity>
      <ConfirmDialog
        visible={confirmClear}
        title="清除全部本机数据？"
        message="会删除这台设备上的记忆、聊天记录、模型与语音配置，且无法恢复。"
        confirmLabel="全部清除"
        theme={theme}
        onCancel={() => setConfirmClear(false)}
        onConfirm={() => { setConfirmClear(false); onClearAll(); }}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  section: { fontSize: 12, fontWeight: '700', marginTop: 6, marginBottom: 10, letterSpacing: 1 },
  note: { fontSize: 11, lineHeight: 17, marginTop: 8, marginBottom: 8 },
  segment: { flexDirection: 'row', gap: 8, marginBottom: 10 },
  segmentBtn: { flex: 1, borderWidth: 1, borderRadius: 10, paddingVertical: 9, paddingHorizontal: 3, alignItems: 'center' },
  segmentText: { fontSize: 11, fontWeight: '600' },
  field: { marginBottom: 10 },
  label: { fontSize: 11, marginBottom: 5 },
  input: { borderWidth: 1, borderRadius: 10, paddingHorizontal: 11, fontSize: 13, textAlignVertical: 'top' },
  toggleRow: { flexDirection: 'row', alignItems: 'center', borderWidth: 1, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 9, marginBottom: 8 },
  toggleTitle: { fontSize: 13, fontWeight: '600' },
  toggleSub: { fontSize: 10, marginTop: 2 },
  testBtn: { borderWidth: 1, borderRadius: 10, paddingVertical: 10, alignItems: 'center', marginTop: 4 },
  testText: { fontSize: 12, fontWeight: '700' },
  testResult: { fontSize: 11, lineHeight: 17, marginTop: 8 },
  clearBtn: { borderWidth: 1, borderRadius: 10, paddingVertical: 10, alignItems: 'center', marginTop: 18 },
  clearText: { fontSize: 11, fontWeight: '600' },
});
