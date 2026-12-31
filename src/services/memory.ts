import type { MemoryItem } from '../types';

const STOPWORDS = new Set([
  '的', '了', '和', '是', '在', '我', '你', '他', '她', '它', '吗', '呢', '吧', '啊',
  '有', '就', '不', '也', '都', '很', '会', '要', '去', '到', '说', '这', '那', '一个',
  'the', 'a', 'an', 'is', 'to', 'of', 'and', 'i', 'you',
]);

export function makeId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function tokenize(text: string): string[] {
  const cleaned = text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  const tokens: string[] = [];
  for (const word of cleaned.split(/\s+/)) {
    if (/^[\u4e00-\u9fff]+$/.test(word)) {
      if (word.length === 1) {
        if (!STOPWORDS.has(word)) tokens.push(word);
        continue;
      }
      for (let i = 0; i < word.length - 1; i++) {
        const gram = word.slice(i, i + 2);
        if (!STOPWORDS.has(gram)) tokens.push(gram);
      }
    } else if (word.length >= 2 && !STOPWORDS.has(word)) {
      tokens.push(word);
    }
  }
  return Array.from(new Set(tokens));
}

/** 双轨记忆的轻量前端检索：显性实体权重 + 隐性情绪状态 + 时间衰减 */
export function retrieveMemories(
  query: string,
  memories: MemoryItem[],
  limit = 4,
): MemoryItem[] {
  const q = new Set(tokenize(query));
  if (q.size === 0) return memories.slice().sort((a, b) => b.createdAt - a.createdAt).slice(0, limit);

  const now = Date.now();
  return memories
    .map((item) => {
      const m = new Set(tokenize(item.text));
      let hits = 0;
      q.forEach((t) => {
        if (m.has(t)) hits += 1;
      });
      const ageDays = (now - item.createdAt) / 86_400_000;
      const decay = 1 / (1 + ageDays * 0.02);
      const score = hits * 2 + item.weight * 0.6 * decay;
      return { item, score };
    })
    .filter((x) => x.score > 0.5)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((x) => x.item);
}

export function formatMemoryBlock(items: MemoryItem[]): string {
  if (items.length === 0) return '';
  return '\n\n关于阿雾的记忆（按相关度）：\n' + items.map((m, i) => `${i + 1}. ${m.text}`).join('\n');
}

/** 匹配各种写法的记忆标记（模型偶尔会写成中文括号或半角） */
const MEMORY_TAG_RE = /\[\[\s*记忆\s*\]\]|【\s*记忆\s*】|\[\s*记忆\s*\]/;

/** 是否值得写进长期记忆：只收陈述句，问句、复述对方的提问一律丢弃 */
export function isMemoryWorthKeeping(text: string): boolean {
  const t = text.trim();
  if (t.length < 2 || t.length > 80) return false;
  if (/[?？]/.test(t)) return false;
  if (/(吗|呢|嘛|么)[\s。！!~～]*$/.test(t)) return false;
  return true;
}

/**
 * 解析 Agent 回复里的 [[记忆]] 标记：
 * - 标签可以单独成行，也可以跟在正常回复后面、甚至夹在一行里；
 * - 标签后的内容若像问句（例如把用户的问题原样抄进来）会被丢弃；
 * - 返回给聊天界面的 cleanText 一定不包含任何记忆标签。
 */
export function parseMemoryTags(reply: string): { cleanText: string; extracted: string[] } {
  const extracted: string[] = [];
  const kept: string[] = [];
  for (const line of reply.split('\n')) {
    if (!MEMORY_TAG_RE.test(line)) {
      kept.push(line);
      continue;
    }
    const first = line.search(MEMORY_TAG_RE);
    const before = line.slice(0, first).trim();
    const rest = line.replace(new RegExp(MEMORY_TAG_RE.source, 'g'), '').trim();
    if (rest && isMemoryWorthKeeping(rest)) extracted.push(rest);
    if (before) kept.push(before);
  }
  const cleanedLines = kept
    .map((l) => l.replace(new RegExp(MEMORY_TAG_RE.source, 'g'), '').trim())
    .filter((l, i, arr) => l.length > 0 || (i > 0 && i < arr.length - 1));
  return { cleanText: cleanedLines.join('\n').trim(), extracted };
}

/** 从用户自然语句里识别值得记住的显性事实 */
export function extractFromUser(text: string): string | null {
  const t = text.trim();
  if (!t || t.length < 4 || t.length > 80) return null;
  // 问句不记：像「阿雾还是之前的你吗？」这种只是在提问，不是事实
  if (/[?？]/.test(t) || /(吗|呢|嘛|么)$/.test(t)) return null;
  const explicit = t.match(/(?:请)?记住[：:\s]*([^。！？!?]+)/);
  if (explicit && explicit[1].trim()) return explicit[1].trim();

  const patterns = [
    /(?:我|阿雾)(?:叫|是|名字是)\s*([^。！？!?]{2,20})/,
    /我(?:不)?喜欢\s*([^。！？!?]{2,40})/,
    /我(?:害怕|怕|讨厌|不想|需要)\s*([^。！？!?]{2,40})/,
    /我(?:明天|下周|今天|后天)[^。！？!?]{2,40}/,
  ];
  for (const p of patterns) {
    const m = t.match(p);
    if (m) return `阿雾${m[0].replace(/^我/, '')}`.trim();
  }
  return null;
}

export function createMemory(text: string, source: MemoryItem['source'] = 'manual'): MemoryItem {
  const emotion = /紧张|孤独|难过|害怕|遗憾|不想|想念|安心|温柔/.test(text);
  return {
    id: makeId(),
    text: text.trim(),
    kind: emotion ? 'emotion' : 'entity',
    weight: emotion ? 1.2 : 1,
    createdAt: Date.now(),
    source,
  };
}
