// aiEditAssistant.ts：AI 修图助手 — 用语义理解解析复杂指令
// 输入："天空调蓝，人脸提亮，胶片感"
// 输出：全局风格 + 区域调整序列

import { matchStyle, initStyleEmbeddings, embedText } from './styleEmbed';

// ---------------- 区域语义定义 ----------------
interface Region {
  key: string;
  label: string;
  labelEn: string;
  description: string;  // 用于语义匹配的描述
  point: { x: number; y: number };
  inverse?: boolean;
}

const REGIONS: Region[] = [
  { 
    key: 'sky', 
    label: '天空', 
    labelEn: 'sky',
    description: 'sky, clouds, heaven, upper part of image, atmosphere',
    point: { x: 0.5, y: 0.1 } 
  },
  { 
    key: 'face', 
    label: '人脸', 
    labelEn: 'face',
    description: 'face, portrait, person face, human face, facial features',
    point: { x: 0.5, y: 0.35 } 
  },
  { 
    key: 'person', 
    label: '人物', 
    labelEn: 'person',
    description: 'person, human, body, figure, people',
    point: { x: 0.5, y: 0.5 } 
  },
  { 
    key: 'background', 
    label: '背景', 
    labelEn: 'background',
    description: 'background, backdrop, behind subject, surroundings',
    point: { x: 0.5, y: 0.5 },
    inverse: true 
  },
  { 
    key: 'subject', 
    label: '主体', 
    labelEn: 'subject',
    description: 'subject, main object, focal point, center of interest',
    point: { x: 0.5, y: 0.45 } 
  },
  { 
    key: 'foreground', 
    label: '前景', 
    labelEn: 'foreground',
    description: 'foreground, front, closer to viewer, bottom of image',
    point: { x: 0.5, y: 0.75 } 
  },
];

// 预计算区域向量
let regionVectors: Map<string, Float32Array> = new Map();

async function initRegionVectors(): Promise<void> {
  if (regionVectors.size > 0) return;
  await initStyleEmbeddings();
  for (const region of REGIONS) {
    const vector = await embedText(region.description);
    regionVectors.set(region.key, vector);
  }
}

// ---------------- 调整意图语义定义 ----------------
interface AdjustmentType {
  field: string;
  label: string;
  description: string;
  positiveValue: number;
  negativeValue: number;
}

const ADJUSTMENT_TYPES: AdjustmentType[] = [
  { 
    field: 'exposure', 
    label: '曝光',
    description: 'brightness, exposure, light, dark, bright, luminance',
    positiveValue: 0.3,
    negativeValue: -0.3 
  },
  { 
    field: 'temperature', 
    label: '色温',
    description: 'warm, cool, temperature, orange, blue, cold, hot',
    positiveValue: 0.3,
    negativeValue: -0.3 
  },
  {
    field: 'tint',
    label: '色调',
    description: 'tint, magenta, green, greenish, pinkish, hue shift, magenta cast',
    positiveValue: 0.3,
    negativeValue: -0.3
  },
  {
    field: 'saturation',
    label: '饱和度',
    description: 'saturation, vivid, colorful, muted, desaturated, intense',
    positiveValue: 0.3,
    negativeValue: -0.3 
  },
  { 
    field: 'contrast', 
    label: '对比度',
    description: 'contrast, dramatic, flat, punchy, soft contrast',
    positiveValue: 0.3,
    negativeValue: -0.2 
  },
  { 
    field: 'clarity', 
    label: '清晰度',
    description: 'clarity, sharp, crisp, soft, smooth, detailed',
    positiveValue: 0.3,
    negativeValue: -0.2 
  },
  { 
    field: 'highlights', 
    label: '高光',
    description: 'highlights, bright areas, specular, whites',
    positiveValue: 0.3,
    negativeValue: -0.3 
  },
  { 
    field: 'shadows', 
    label: '阴影',
    description: 'shadows, dark areas, blacks, deep tones',
    positiveValue: 0.3,
    negativeValue: -0.3 
  },
];

// 预计算调整向量（正向和负向）
let adjustmentVectors: Map<string, { positive: Float32Array; negative: Float32Array }> = new Map();

async function initAdjustmentVectors(): Promise<void> {
  if (adjustmentVectors.size > 0) return;
  await initStyleEmbeddings();
  for (const adj of ADJUSTMENT_TYPES) {
    const positive = await embedText(`increase ${adj.description.split(',')[0]}`);
    const negative = await embedText(`decrease ${adj.description.split(',')[0]}`);
    adjustmentVectors.set(adj.field, { positive, negative });
  }
}

// ---------------- 语义匹配 ----------------
function cosineSimilarity(a: Float32Array, b: Float32Array): number {
  let dot = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
  }
  return dot;
}

// ---------------- 中文规则匹配（优先，可靠；嵌入用于英文 / 模糊兜底） ----------------
// 区域：按特异性排序（「人脸」在「人物」前，避免被宽泛词截走）
const REGION_RULES_ZH: { key: string; words: string[] }[] = [
  { key: 'face', words: ['人脸', '面部', '脸'] },
  { key: 'sky', words: ['天空', '天上', '云层', '蓝天'] },
  { key: 'foreground', words: ['前景', '地面'] },
  { key: 'background', words: ['背景', '后面'] },
  { key: 'person', words: ['人物', '人像', '全身', '人'] },
  { key: 'subject', words: ['主体', '主角', '建筑', '教堂', '房子', '物体'] },
];

function detectRegionZH(text: string): Region | null {
  for (const r of REGION_RULES_ZH) {
    if (r.words.some(w => text.includes(w))) {
      return REGIONS.find(x => x.key === r.key) ?? null;
    }
  }
  return null;
}

// 调整：字段 + 正向 / 反向中文动作词
const ADJUST_RULES_ZH: { field: string; pos: string[]; neg: string[] }[] = [
  { field: 'temperature', pos: ['调暖', '偏暖', '暖一点', '暖些', '加暖'], neg: ['调蓝', '偏蓝', '蓝一点', '冷一点', '冷些', '调冷'] },
  { field: 'exposure', pos: ['提亮', '变亮', '亮一点', '亮些', '调亮', '加曝光'], neg: ['压暗', '变暗', '暗一点', '暗些', '调暗', '压一点', '减曝光'] },
  { field: 'saturation', pos: ['鲜艳', '加饱和', '饱和点', '艳一点'], neg: ['褪色', '降饱和', '淡一点', '去饱和', '发灰'] },
  { field: 'contrast', pos: ['加对比', '对比强', '更通透', '通透'], neg: ['降对比', '对比低'] },
  { field: 'clarity', pos: ['更清晰', '清晰一点', '锐化', '加锐', '锐一点'], neg: ['模糊', '柔化', '虚化', '变糊'] },
  { field: 'highlights', pos: ['高光提亮', '提亮高光'], neg: ['压高光', '高光压暗'] },
  { field: 'shadows', pos: ['阴影提亮', '暗部提亮', '提亮暗部'], neg: ['压暗阴影', '暗部压暗'] },
];

function detectAdjustmentZH(text: string): { field: string; value: number } | null {
  for (const rule of ADJUST_RULES_ZH) {
    const isPos = rule.pos.some(w => text.includes(w));
    const isNeg = rule.neg.some(w => text.includes(w));
    if (isPos || isNeg) {
      const t = ADJUSTMENT_TYPES.find(a => a.field === rule.field);
      if (!t) continue;
      return { field: rule.field, value: isPos ? t.positiveValue : t.negativeValue };
    }
  }
  return null;
}

// 识别区域：中文规则优先，嵌入语义兜底（英文 / 模糊表达）
async function detectRegion(text: string): Promise<Region | null> {
  const zh = detectRegionZH(text);
  if (zh) return zh;

  await initRegionVectors();
  const textVector = await embedText(text);
  let bestMatch: Region | null = null;
  let bestScore = 0.3; // 阈值
  for (const region of REGIONS) {
    const vector = regionVectors.get(region.key);
    if (!vector) continue;
    const score = cosineSimilarity(textVector, vector);
    if (score > bestScore) {
      bestScore = score;
      bestMatch = region;
    }
  }
  return bestMatch;
}

// 识别调整意图：中文规则优先，嵌入语义兜底
async function detectAdjustment(text: string): Promise<{ field: string; value: number } | null> {
  const zh = detectAdjustmentZH(text);
  if (zh) return zh;

  await initAdjustmentVectors();
  const textVector = await embedText(text);
  let bestMatch: { field: string; value: number } | null = null;
  let bestScore = 0.2; // 阈值
  for (const adj of ADJUSTMENT_TYPES) {
    const vectors = adjustmentVectors.get(adj.field);
    if (!vectors) continue;
    const posScore = cosineSimilarity(textVector, vectors.positive);
    const negScore = cosineSimilarity(textVector, vectors.negative);
    if (posScore > bestScore && posScore > negScore) {
      bestScore = posScore;
      bestMatch = { field: adj.field, value: adj.positiveValue };
    } else if (negScore > bestScore && negScore > posScore) {
      bestScore = negScore;
      bestMatch = { field: adj.field, value: adj.negativeValue };
    }
  }
  return bestMatch;
}

// ---------------- 指令解析 ----------------
export interface RegionalAdjust {
  region: Region;
  adjustments: { field: string; value: number }[];
}

export interface EditPlan {
  globalStyle: string | null;
  regionalAdjusts: RegionalAdjust[];
  rawInput: string;
}

// 分句（按逗号、顿号等分隔）
function splitClauses(text: string): string[] {
  return text.split(/[，,、;；]/).map(s => s.trim()).filter(s => s.length > 0);
}

// 主解析函数
export async function parseEditPlan(text: string): Promise<EditPlan> {
  await initStyleEmbeddings();
  
  const clauses = splitClauses(text);
  const regionalAdjusts: RegionalAdjust[] = [];
  let globalStyle: string | null = null;
  
  for (const clause of clauses) {
    // 尝试识别区域
    const region = await detectRegion(clause);
    
    if (region) {
      // 识别调整意图
      const adjustment = await detectAdjustment(clause);
      if (adjustment) {
        // 检查是否已有该区域的调整
        const existing = regionalAdjusts.find(r => r.region.key === region.key);
        if (existing) {
          existing.adjustments.push(adjustment);
        } else {
          regionalAdjusts.push({ region, adjustments: [adjustment] });
        }
      }
    } else {
      // 没有识别到区域，可能是全局风格
      try {
        const styleMatch = await matchStyle(clause);
        if (styleMatch) {
          globalStyle = styleMatch.key;
        }
      } catch {
        // 忽略
      }
    }
  }
  
  return {
    globalStyle,
    regionalAdjusts,
    rawInput: text,
  };
}

// 判断是否为复杂指令
// 中文调整动作/语义词：英文 description 覆盖不到「提亮 / 调蓝 / 压暗 / 偏暖」这类中文表达。
// 门控偏向召回（宁可多触发 parseEditPlan，由嵌入阈值进一步把关），避免漏掉中文复杂指令。
const ADJUST_KEYWORDS_ZH = [
  '曝光', '提亮', '变亮', '调亮', '压暗', '变暗', '调暗', '亮度',
  '色温', '调暖', '偏暖', '调蓝', '偏蓝', '调冷', '偏冷',
  '饱和', '鲜艳', '褪色', '发灰', '变淡', '变淡',
  '对比', '层次', '通透',
  '清晰', '锐化', '柔', '糊', '模糊',
  '高光', '阴影', '暗部',
  // 高频单字（中文指令里常以单字表达方向）
  '亮', '暗', '暖', '冷', '蓝', '艳', '淡', '锐', '灰',
];

export function isComplexInstruction(text: string): boolean {
  // 启发式：同时包含区域关键词与调整关键词
  const regionKeywords = REGIONS.flatMap(r => [r.label, ...r.labelEn.split(' ')]);
  const adjustKeywords = [
    ...ADJUSTMENT_TYPES.flatMap(a => [a.label, ...a.description.split(',')]),
    ...ADJUST_KEYWORDS_ZH,
  ];

  const lowerText = text.toLowerCase();
  const hasRegion = regionKeywords.some(k => lowerText.includes(k.toLowerCase()));
  const hasAdjust = adjustKeywords.some(k => lowerText.includes(k.toLowerCase()));

  return hasRegion && hasAdjust;
}
