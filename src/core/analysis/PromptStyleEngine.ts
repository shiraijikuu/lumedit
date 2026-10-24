// PromptStyleEngine：自然语言 → 调色风格。
// 三层解析：① 精确风格意图（拍立得 / 青橙 / 赛博…）；② 基础维度自由词（亮/暗/对比/
// 饱和/冷暖/清晰/雾/高光/阴影/颗粒/暗角…，支持「太亮」「有点平」「不要暗角」这类抱怨与
// 否定反转）；③ 完全无命中时的通用智能兜底。任意自然语言都能产生可见、合理、温和的响应。
// 输出 adjust 为「全强度增量」(AutoAdjustments)，调用方用 blendAutoAdjustments 按强度叠加。
import type { AutoAdjustments } from './AutoEnhanceEngine';

export interface PromptEffects {
  grain: number;
  vignette: number;
}

export interface PromptStyleResult {
  matched: string[];
  label: string;
  adjust: AutoAdjustments;
  effects: PromptEffects;
}

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

const ZERO_FX: PromptEffects = { grain: 0, vignette: 0 };
const EMPTY: PromptStyleResult = { matched: [], label: '', adjust: {}, effects: { ...ZERO_FX } };

// ---------------- 程度倍率（全局，不影响方向） ----------------
function degreeMultiplier(text: string): number {
  const weak = ['一点点', '一点', '稍微', '轻微', '略微', '稍稍', 'a bit', 'a little', 'slightly', 'kind of', 'sort of'];
  const strong = ['非常', '极其', '极度', '超级', '十分', '特别', '强烈', '浓重', '狠狠', '多多', 'very', 'extremely', 'super', 'really', 'so much', 'a lot'];
  if (weak.some((k) => text.includes(k))) return 0.65;
  if (strong.some((k) => text.includes(k))) return 1.4;
  return 1;
}

// ---------------- ① 精确风格意图（增量为归一化小值） ----------------
interface StyleIntent {
  label: string;
  keys: string[];
  adjust: AutoAdjustments;
  grain: number;
  vignette: number;
}

const INTENTS: StyleIntent[] = [
  {
    label: 'polaroid', keys: ['拍立得', '宝丽来', 'polaroid', 'instax'],
    adjust: { exposure: 0.04, brightness: 0.06, contrast: -0.08, saturation: -0.12, temperature: 0.1, highlights: 0.04, shadows: 0.06, blacks: 0.08 },
    grain: 0.18, vignette: 0.2,
  },
  {
    label: 'film', keys: ['胶片', '电影胶片', 'film', 'kodak', '富士胶片', '负片感'],
    adjust: { contrast: 0.08, saturation: -0.06, temperature: 0.08, exposure: 0.02 },
    grain: 0.2, vignette: 0.1,
  },
  {
    label: 'negative', keys: ['负片', 'negative', '底片', 'cn负片'],
    adjust: { contrast: 0.12, saturation: 0.1, temperature: -0.06, brightness: -0.04 },
    grain: 0.14, vignette: 0,
  },
  {
    label: 'teal-orange', keys: ['青橙', 'teal', 'orange', 'teal and orange'],
    adjust: { contrast: 0.14, saturation: 0.06, temperature: 0.04 },
    grain: 0, vignette: 0,
  },
  {
    label: 'cinema', keys: ['电影感', 'cinematic', '电影', '影院', '大片'],
    adjust: { contrast: 0.18, saturation: -0.08, brightness: -0.04, exposure: -0.04 },
    grain: 0.05, vignette: 0.16,
  },
  {
    label: 'retro', keys: ['复古', 'retro', 'vintage', '怀旧', '年代感'],
    adjust: { contrast: -0.1, saturation: -0.14, temperature: 0.14, brightness: 0.04 },
    grain: 0.18, vignette: 0.1,
  },
  {
    label: 'japanese', keys: ['日系', 'japanese', '日式', '小清新'],
    adjust: { exposure: 0.06, brightness: 0.08, contrast: -0.08, saturation: -0.06, temperature: 0.03, shadows: 0.08, blacks: 0.08 },
    grain: 0.06, vignette: 0,
  },
  {
    label: 'fresh', keys: ['清新', 'fresh', '清爽', '通透清新'],
    adjust: { exposure: 0.06, brightness: 0.06, contrast: 0.03, saturation: 0.05, temperature: -0.04 },
    grain: 0, vignette: 0,
  },
  {
    label: 'cyber', keys: ['赛博', 'cyber', '朋克', '霓虹', 'neon', 'punk'],
    adjust: { contrast: 0.16, saturation: 0.16, temperature: -0.12, brightness: -0.03 },
    grain: 0.1, vignette: 0.08,
  },
  {
    label: 'mono', keys: ['黑白', 'mono', 'black and white', 'b&w', '单色'],
    adjust: { saturation: -1, contrast: 0.12, clarity: 0.08 },
    grain: 0.08, vignette: 0,
  },
  {
    label: 'portrait', keys: ['人像', 'portrait', '肤色', '美肤', '少女'],
    adjust: { exposure: 0.06, shadows: 0.14, contrast: -0.08, clarity: -0.1, temperature: 0.06, vibrance: 0.06 },
    grain: 0.03, vignette: 0,
  },
  {
    label: 'landscape', keys: ['风光', '风景', 'landscape', '风景照'],
    adjust: { contrast: 0.12, saturation: 0.1, clarity: 0.12, dehaze: 0.1, vibrance: 0.14 },
    grain: 0, vignette: 0.05,
  },
  {
    label: 'hdr', keys: ['hdr', '高动态', '大光比'],
    adjust: { contrast: 0.2, saturation: 0.06, clarity: 0.1 },
    grain: 0, vignette: 0,
  },
  {
    label: 'vivid', keys: ['鲜艳', 'vivid', '浓郁', '浓艳', '色彩丰富'],
    adjust: { saturation: 0.16, vibrance: 0.18, contrast: 0.1 },
    grain: 0, vignette: 0,
  },
  {
    label: 'faded', keys: ['褪色', 'faded', 'fade', '发灰', '灰调'],
    adjust: { contrast: -0.14, saturation: -0.12, brightness: 0.05, blacks: 0.08 },
    grain: 0.08, vignette: 0,
  },
  {
    label: 'soft', keys: ['柔和', 'soft', '柔焦', '温柔'],
    adjust: { contrast: -0.08, clarity: -0.08, brightness: 0.05 },
    grain: 0, vignette: 0,
  },
  {
    label: 'dreamy', keys: ['梦幻', 'dream', 'dreamy', '朦胧美'],
    adjust: { exposure: 0.05, contrast: -0.1, brightness: 0.06, temperature: 0.05 },
    grain: 0.05, vignette: 0.08,
  },
  {
    label: 'moody', keys: ['情绪', '暗调', 'moody', '阴郁', '深沉', '压迫', '压迫感', '压抑', '沉重'],
    adjust: { exposure: -0.08, contrast: 0.12, saturation: -0.1, brightness: -0.06, temperature: -0.03 },
    grain: 0.06, vignette: 0.18,
  },
  {
    label: 'highkey', keys: ['高调', 'high key', 'highkey', '明亮通透'],
    adjust: { exposure: 0.1, brightness: 0.12, contrast: -0.06, shadows: 0.08 },
    grain: 0, vignette: 0,
  },
  {
    label: 'lowkey', keys: ['低调', 'low key', 'lowkey', '暗场'],
    adjust: { exposure: -0.12, contrast: 0.14, saturation: -0.08, brightness: -0.1 },
    grain: 0.05, vignette: 0.22,
  },
  {
    label: 'warm', keys: ['暖调', '暖色', 'warm', '温暖', '偏暖'],
    adjust: { temperature: 0.2 },
    grain: 0, vignette: 0,
  },
  {
    label: 'cold', keys: ['冷调', '冷色', 'cold', '清冷', '偏冷'],
    adjust: { temperature: -0.2 },
    grain: 0, vignette: 0.05,
  },
  {
    label: 'leak', keys: ['漏光', 'light leak', 'leak', '光漏'],
    adjust: { exposure: 0.05, saturation: 0.05, temperature: 0.1 },
    grain: 0.1, vignette: 0.08,
  },
  {
    label: 'grain', keys: ['颗粒', '噪点', 'grain', '颗粒感', 'noise'],
    adjust: { contrast: 0.03 },
    grain: 0.3, vignette: 0,
  },
  {
    label: 'vignette', keys: ['暗角', '晕影', 'vignette', '四角压暗'],
    adjust: { contrast: 0.06 },
    grain: 0, vignette: 0.32,
  },
];

const INTENT_CN: Record<string, string> = {
  polaroid: '拍立得', film: '胶片', negative: '负片', 'teal-orange': '青橙', cinema: '电影感',
  retro: '复古', japanese: '日系', fresh: '清新', cyber: '赛博朋克', mono: '黑白', portrait: '人像',
  landscape: '风光', hdr: 'HDR', vivid: '鲜艳', faded: '褪色', soft: '柔和', dreamy: '梦幻',
  moody: '情绪暗调', highkey: '高调', lowkey: '低调', warm: '暖调', cold: '冷调', leak: '漏光',
  grain: '颗粒', vignette: '暗角', auto: '智能优化',
};

// ---------------- ② 基础维度自由词 ----------------
interface WordRule {
  field: keyof AutoAdjustments;
  pos: string[];
  neg: string[];
  amt: number;
}

const RULES: WordRule[] = [
  {
    field: 'exposure', amt: 0.3,
    pos: ['提亮', '变亮', '亮一', '亮些', '亮点', '增亮', '明亮', '曝光', '亮堂', '亮', 'bright', 'brighter', 'brighten', 'lighten', 'lighter'],
    neg: ['压暗', '变暗', '暗一', '暗些', '暗点', '减光', '暗', 'dark', 'darker', 'dim'],
  },
  {
    field: 'brightness', amt: 0.16,
    pos: ['整体提亮', '整体变亮', '提亮度', '亮度提高'],
    neg: ['整体压暗', '整体变暗', '降亮度', '亮度降低'],
  },
  {
    field: 'highlights', amt: 0.18,
    pos: ['高光提亮', '提亮亮部', '亮部细节', '高光细节'],
    neg: ['压高光', '高光压', '压暗高光', '高光柔和', '高光压暗'],
  },
  {
    field: 'shadows', amt: 0.18,
    pos: ['阴影提亮', '暗部提亮', '提暗部', '提阴影', '提亮暗部', '暗部细节'],
    neg: ['压暗部', '阴影压', '暗部压', '压暗阴影'],
  },
  {
    field: 'whites', amt: 0.14,
    pos: ['白色色阶', '提白', '白场提高'],
    neg: ['压白', '白色色阶压', '白场压'],
  },
  {
    field: 'blacks', amt: 0.16,
    pos: ['黑位下沉', '加深黑场', '黑场加深'],
    neg: ['抬黑场', '黑位抬', '黑色色阶抬', '黑位上抬'],
  },
  {
    field: 'contrast', amt: 0.22,
    pos: ['对比', '反差', '立体感', 'contrast'],
    neg: ['平淡', '发平', '点平', '些平', '很平', '好平', '平', 'flat', 'low contrast', '灰平'],
  },
  {
    field: 'clarity', amt: 0.2,
    pos: ['清晰', '锐利', '清楚', '锐化', '锐', 'sharp', 'crisp', 'clarity'],
    neg: ['朦胧', '模糊', '柔化', '虚点', '虚一', '虚', '柔', 'soft', 'soften', 'blurry'],
  },
  {
    field: 'dehaze', amt: 0.2,
    pos: ['通透', '清澈', '去雾', '除雾', '干净', '通透感', 'clear', 'dehaze'],
    neg: ['有雾', '雾气', '雾霾', '雾蒙', '雾感', '雾', 'fog', 'foggy', 'misty', 'hazy'],
  },
  {
    field: 'saturation', amt: 0.22,
    pos: ['鲜艳', '饱和', '浓郁', '浓艳', '艳', '浓', 'colorful', 'saturated', 'rich'],
    neg: ['淡雅', '素净', '素雅', '清淡', '低饱和', '降饱和', '去色', '淡一', '淡些', '淡点', '淡', 'desaturate', 'muted'],
  },
  {
    field: 'vibrance', amt: 0.2,
    pos: ['水灵', '自然鲜艳', '自然饱和', 'vibrance', 'vibrant'],
    neg: ['发灰', '灰蒙'],
  },
  {
    field: 'temperature', amt: 0.2,
    pos: ['暖一', '暖些', '暖点', '暖', 'warm'],
    neg: ['冷一', '冷些', '冷点', '冷', 'cool', 'cold'],
  },
  {
    field: 'tint', amt: 0.16,
    pos: ['偏品', '品红', 'magenta'],
    neg: ['偏绿', '发绿', '绿调'],
  },
];

// 效果词（grain / vignette），视为增益方向
const FX_WORDS: { field: 'grain' | 'vignette'; amt: number; words: string[] }[] = [
  { field: 'grain', amt: 0.3, words: ['颗粒', '噪点', '颗粒感', 'grain', 'noise'] },
  { field: 'vignette', amt: 0.32, words: ['暗角', '晕影', '四角压暗', '角暗', 'vignette'] },
];

// 单字词误判例外：单字前一字符命中则跳过（漂亮 / 淡定 / 温柔 / 水平·平台·平面）
const SINGLE_EXCEPT: Record<string, string[]> = {
  亮: ['漂'],
  淡: ['定'],
  柔: ['温'],
  平: ['水', '台', '面', '和'],
};

// 方向标记：
// reverse_all（过度 / 轻微抱怨「有点」/ 否定去除）→ 任意词都反转：
//   太亮→压暗、有点亮→压暗、有点暗→提亮、不要暗角→去暗角、去掉颗粒→去颗粒
// strong（程度副词「很/非常」）→ 仅反转「缺点(neg)」词、增益词保持：
//   很暗→提亮、很平→增对比、很鲜艳→保持加艳、非常清晰→保持
const EXCESS_MARKS = ['过于', '太过', '过度', '过分', '太', 'too', 'overly', 'excessively'];
const SOFT_MARKS = ['有点', '有些'];
const STRONG_MARKS = ['非常', '十分', '特别', '很', '好', 'so', 'very', 'really', 'super'];
const NEGATE_MARKS = ['不要', '不想', '不用', '去掉', '去除', '删掉', '删除', '别', '勿', '少', '减少', "don't", 'dont', 'do not', 'remove', 'no more', 'stop', 'less'];
const REACH = 5;

interface Mark {
  start: number;
  end: number;
  kind: 'reverse_all' | 'strong';
}

function buildMarks(text: string): Mark[] {
  const marks: Mark[] = [];
  const collect = (words: string[], kind: Mark['kind']): void => {
    for (const w of words) {
      let from = 0;
      let idx = text.indexOf(w, from);
      while (idx !== -1) {
        marks.push({ start: idx, end: idx + w.length, kind });
        from = idx + w.length;
        idx = text.indexOf(w, from);
      }
    }
  };
  collect(EXCESS_MARKS, 'reverse_all');
  collect(SOFT_MARKS, 'reverse_all');
  collect(STRONG_MARKS, 'strong');
  collect(NEGATE_MARKS, 'reverse_all');
  return marks;
}

function markAt(marks: Mark[], idx: number, len = 1): Mark | undefined {
  const we = idx + len;
  let best: Mark | undefined;
  for (const m of marks) {
    // 标记在词前（紧邻），或与词区间重叠（如「有点」覆盖「点平」的首字）
    const before = m.end <= idx && idx <= m.end + REACH;
    const overlap = m.start < we && m.end > idx;
    if ((before || overlap) && (!best || m.end > best.end)) best = m;
  }
  return best;
}

function wordIndices(text: string, w: string): number[] {
  const out: number[] = [];
  const single = w.length === 1;
  let from = 0;
  let idx = text.indexOf(w, from);
  while (idx !== -1) {
    let skip = false;
    if (single) {
      const pre = text[idx - 1];
      const ex = SINGLE_EXCEPT[w];
      if (ex && pre && ex.includes(pre)) skip = true;
    }
    if (!skip) out.push(idx);
    from = idx + w.length;
    idx = text.indexOf(w, from);
  }
  return out;
}

// 字段温和限幅
const FIELD_CAP: Record<keyof AutoAdjustments, [number, number]> = {
  exposure: [-0.7, 0.7], brightness: [-0.5, 0.5], contrast: [-0.5, 0.5], highlights: [-0.5, 0.5],
  shadows: [-0.5, 0.5], whites: [-0.5, 0.5], blacks: [-0.5, 0.5], temperature: [-0.5, 0.5],
  tint: [-0.4, 0.4], clarity: [-0.5, 0.5], dehaze: [-0.4, 0.4], saturation: [-1, 0.5], vibrance: [-0.5, 0.5],
};

// ---------------- 主解析 ----------------
export function parseStylePrompt(rawText: string): PromptStyleResult {
  const text = rawText.toLowerCase().trim();
  if (!text) return { ...EMPTY, effects: { ...ZERO_FX } };

  const mult = degreeMultiplier(text);
  const marks = buildMarks(text);

  const full: AutoAdjustments = {};
  const fx: PromptEffects = { ...ZERO_FX };
  const hitIntents: string[] = [];

  const addTo = (field: keyof AutoAdjustments, delta: number): void => {
    full[field] = (full[field] ?? 0) + delta;
  };

  // ① 精确意图（独立层：仅做否定跳过，不参与参数层区间互斥）
  for (const intent of INTENTS) {
    let valid = 0;
    for (const k of intent.keys) {
      for (const idx of wordIndices(text, k)) {
        const mk = markAt(marks, idx, k.length);
        if (!mk || mk.kind !== 'reverse_all') valid += 1;
      }
    }
    if (valid === 0) continue;
    hitIntents.push(intent.label);
    (Object.keys(intent.adjust) as (keyof AutoAdjustments)[]).forEach((k) => addTo(k, intent.adjust[k] ?? 0));
    fx.grain += intent.grain;
    fx.vignette += intent.vignette;
  }

  // ② 参数层（基础维度 + 效果词）：收集所有命中，按词长降序贪心占用区间，
  //    保证「阴影提亮」(4字) 胜过「提亮」(2字) 与单字「亮」，「暗角」胜过单字「暗」。
  interface ParamHit {
    idx: number;
    len: number;
    field: string;
    polarity: 1 | -1;
    amt: number;
    isFx: boolean;
  }
  const paramHits: ParamHit[] = [];
  for (const rule of RULES) {
    for (const w of rule.pos) {
      for (const idx of wordIndices(text, w)) paramHits.push({ idx, len: w.length, field: rule.field, polarity: 1, amt: rule.amt, isFx: false });
    }
    for (const w of rule.neg) {
      for (const idx of wordIndices(text, w)) paramHits.push({ idx, len: w.length, field: rule.field, polarity: -1, amt: rule.amt, isFx: false });
    }
  }
  for (const fxw of FX_WORDS) {
    for (const w of fxw.words) {
      for (const idx of wordIndices(text, w)) paramHits.push({ idx, len: w.length, field: fxw.field, polarity: 1, amt: fxw.amt, isFx: true });
    }
  }
  paramHits.sort((a, b) => b.len - a.len || a.idx - b.idx);

  const occupied: Array<[number, number]> = [];
  for (const h of paramHits) {
    if (occupied.some(([a, b]) => h.idx < b && h.idx + h.len > a)) continue;
    occupied.push([h.idx, h.idx + h.len]);
    const mk = markAt(marks, h.idx, h.len);
    if (h.isFx) {
      // strong（很多颗粒）保持增益；其余标记（有点 / 不要）反转
      const reverse = !!mk && mk.kind !== 'strong';
      fx[h.field as 'grain' | 'vignette'] += (reverse ? -1 : 1) * h.amt * mult;
    } else {
      const reverse = mk ? (mk.kind === 'strong' ? h.polarity === -1 : true) : false;
      const sign = h.polarity * (reverse ? -1 : 1);
      addTo(h.field as keyof AutoAdjustments, sign * h.amt * mult);
    }
  }

  // 限幅
  (Object.keys(full) as (keyof AutoAdjustments)[]).forEach((k) => {
    const [lo, hi] = FIELD_CAP[k];
    full[k] = clamp(full[k] ?? 0, lo, hi);
  });
  fx.grain = clamp(fx.grain, -0.5, 0.6);
  fx.vignette = clamp(fx.vignette, -0.5, 0.6);

  // ③ 兜底：精确意图、调整、效果均无命中 → 通用智能增强
  const anyAdj = Object.values(full).some((v) => Math.abs(v ?? 0) > 1e-3);
  const anyFx = Math.abs(fx.grain) > 1e-3 || Math.abs(fx.vignette) > 1e-3;
  if (hitIntents.length === 0 && !anyAdj && !anyFx) {
    return {
      matched: ['auto'], label: INTENT_CN.auto,
      adjust: { exposure: 0.05, contrast: 0.08, vibrance: 0.08, clarity: 0.05, whites: 0.02, blacks: -0.02 },
      effects: { ...ZERO_FX },
    };
  }

  // label：精确意图（前 2）+ 维度净值（top 2）+ 去颗粒/去暗角
  const parts: string[] = hitIntents.slice(0, 2).map((l) => INTENT_CN[l] ?? l);
  const FIELD_NAME: Partial<Record<keyof AutoAdjustments, string>> = {
    exposure: '曝光', brightness: '亮度', contrast: '对比', highlights: '高光', shadows: '阴影',
    whites: '白场', blacks: '黑场', tint: '色调', vibrance: '自然饱和',
  };
  const dimLabel = (f: keyof AutoAdjustments, v: number): string => {
    if (f === 'temperature') return v >= 0 ? '暖调' : '冷调';
    if (f === 'saturation') return v >= 0 ? '增饱和' : '淡雅';
    if (f === 'clarity') return v >= 0 ? '清晰' : '柔和';
    if (f === 'dehaze') return v >= 0 ? '去雾' : '雾气';
    const cn = FIELD_NAME[f] ?? f;
    return v >= 0 ? cn : '降' + cn;
  };
  const dimEntries = (Object.keys(full) as (keyof AutoAdjustments)[])
    .map((f) => [f, full[f] ?? 0] as [keyof AutoAdjustments, number])
    .filter(([, v]) => Math.abs(v) >= 0.04)
    .sort((a, b) => Math.abs(b[1]) - Math.abs(a[1]));
  for (const [f, v] of dimEntries.slice(0, 2)) parts.push(dimLabel(f, v));
  if (fx.grain <= -0.05 && !hitIntents.includes('grain')) parts.push('去颗粒');
  if (fx.vignette <= -0.05 && !hitIntents.includes('vignette')) parts.push('去暗角');

  const label = [...new Set(parts)].slice(0, 3).join(' · ');
  return { matched: label ? [label] : ['auto'], label, adjust: full, effects: fx };
}

export const PROMPT_EXAMPLES = ['拍立得', '日系清新一点', '太亮了，压一点', '通透点，带点暖意', '青橙电影感'];

/** 所有可用风格标签（基础版列表用） */
export const ALL_STYLES: { key: string; label: string }[] = [
  { key: 'polaroid', label: '拍立得' },
  { key: 'film', label: '胶片' },
  { key: 'negative', label: '负片' },
  { key: 'teal-orange', label: '青橙' },
  { key: 'cinema', label: '电影感' },
  { key: 'retro', label: '复古' },
  { key: 'japanese', label: '日系' },
  { key: 'fresh', label: '清新' },
  { key: 'cyber', label: '赛博朋克' },
  { key: 'mono', label: '黑白' },
  { key: 'portrait', label: '人像' },
  { key: 'landscape', label: '风光' },
  { key: 'hdr', label: 'HDR' },
  { key: 'vivid', label: '鲜艳' },
  { key: 'faded', label: '褪色' },
  { key: 'soft', label: '柔和' },
  { key: 'dreamy', label: '梦幻' },
  { key: 'moody', label: '情绪暗调' },
  { key: 'highkey', label: '高调' },
  { key: 'lowkey', label: '低调' },
  { key: 'warm', label: '暖调' },
  { key: 'cold', label: '冷调' },
  { key: 'leak', label: '漏光' },
  { key: 'grain', label: '颗粒' },
  { key: 'vignette', label: '暗角' },
];
