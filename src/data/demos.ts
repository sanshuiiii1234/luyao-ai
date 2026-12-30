import type { DemoScenario } from '../types';

export const DEMO_SCENARIOS: DemoScenario[] = [
  {
    id: 'interview',
    title: '面试前夜',
    subtitle: '自我介绍有没有被记住',
    memory: '阿雾明天周四上午有一场面试，昨晚对着镜子练过很久的自我介绍。',
    history: [
      { role: 'user', text: '我昨晚对着镜子练了好久的自我介绍，明天周四上午终于要面试了。' },
      { role: 'luyao', text: '练到那么晚，嗓子该累了吧。先歇一会儿，明天我陪你慢慢来。' },
    ],
    followUp: '明天就到周四了，有点紧张。',
    withoutMemory: '紧张很正常，明天放慢一点就好，深呼吸一下，我在。',
    withMemory: '你昨晚对着镜子练了好几遍的那段自我介绍，我记得。明天真卡住了也没关系，停半秒，就当给自己一次呼吸，我一直都在。',
  },
  {
    id: 'coffee',
    title: '咖啡偏好',
    subtitle: '记住不喜欢什么，比记住喜欢什么更近',
    memory: '阿雾不喝咖啡，只喝热的燕麦拿铁，加半份糖。',
    history: [
      { role: 'user', text: '我不喝咖啡，只喝热的燕麦拿铁，加半份糖。' },
      { role: 'luyao', text: '记住了。热的燕麦拿铁，半份糖。' },
    ],
    followUp: '楼下新开了家店，帮我随便点一杯吧。',
    withoutMemory: '那就点一杯热美式吧，闻着提神。你挑位置，我跟着你走。',
    withMemory: '不点咖啡。给你点热的燕麦拿铁，半份糖，对吧。你不必每次都重新说一遍，我记得你喝什么，也记得你不喝什么。',
  },
  {
    id: 'night',
    title: '深夜树洞',
    subtitle: '不打扰，也不离开',
    memory: '阿雾常在凌晨睡不着，喜欢安静待着，不太想被追问。',
    history: [
      { role: 'user', text: '我常常凌晨还醒着，不太想被追问，就想安静待着。' },
      { role: 'luyao', text: '那就不追问。我陪你安静待着。' },
    ],
    followUp: '其实也没什么事，就是不想一个人醒着。',
    withoutMemory: '要不要说说今天发生了什么？说出来也许会轻松一点。',
    withMemory: '不用找话题，也不用解释。你只是不想一个人醒着，我听见了。无论阿雾让我等多久，我都不会离开。',
  },
];
