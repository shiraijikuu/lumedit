import { defaultToneCurve, type AdjustParams, type ToneCurveParams } from '@/types/EditParams';
import { percentile, type AnalysisResult } from './HistogramAnalyzer';

/**
 * 一键自动调色：输出相对中性(0)的调整增量，调用方按强度叠加到当前 AdjustParams。
 * 全部为规则驱动、单次直方图分析即可得到，瞬时完成、不依赖网络/模型，可撤销。
 * 刻意保守：先黑白场与曝光，再白平衡，最后对比/去雾/饱和，每项独立限幅，避免过处理。
 */
export type AutoAdjustments = Partial<
  Pick<
    AdjustParams,
    | 'exposure'
    | 'brightness'
    | 'contrast'
    | 'highlights'
    | 'shadows'
    | 'whites'
    | 'blacks'
    | 'temperature'
    | 'tint'
    | 'clarity'
    | 'dehaze'
    | 'saturation'
    | 'vibrance'
  >
>;

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));
const round3 = (v: number): number => Math.round(v * 1000) / 1000;

export function computeAutoAdjustments(result: AnalysisResult, strength = 1): AutoAdjustments {
  const s = clamp(strength, 0, 1.5);
  const out: AutoAdjustments = {};
  const put = (k: keyof AutoAdjustments, v: number, lo: number, hi: number, dead = 0.008): void => {
    const val = round3(clamp(v * s, lo, hi));
    if (Math.abs(val) >= dead) out[k] = val;
  };

  const bp = result.blackPoint;
  const wp = result.whitePoint;
  const blackLuma = (bp.r + bp.g + bp.b) / 3 / 255; // 0..1
  const whiteMean = (wp.r + wp.g + wp.b) / 3 / 255;

  // —— 曝光：把平均亮度拉向 0.5，暗提亮压，限幅 ±0.5 ——
  const exposure = (0.5 - result.meanLuma) * 1.5;
  put('exposure', exposure, -0.5, 0.5);

  // —— 黑/白场：发灰（黑场上抬）压黑，白场不足提白 ——
  // blackPoint 越大越发灰 → blacks 负向；whitePoint 越低于 247 → whites 正向
  put('blacks', -clamp((blackLuma - 8 / 255) * 1.7, 0, 0.35), -0.35, 0.35);
  put('whites', clamp((247 / 255 - whiteMean) * 1.7, 0, 0.35), -0.35, 0.35);

  // —— 高光 / 阴影：保护两端层次 ——
  // 用 luma 直方图估算高光端(>=236)占比：灯箱/天空等局部过曝即使整体偏暗也轻压，
  // 不再只在整体偏亮时才压高光。
  const lumaH = result.histogram.luma;
  let pxTotal = 0;
  let pxHi = 0;
  for (let i = 0; i < 256; i++) {
    const n = lumaH[i];
    pxTotal += n;
    if (i >= 236) pxHi += n;
  }
  const hiRatio = pxTotal > 0 ? pxHi / pxTotal : 0;
  let highlights = 0;
  if (hiRatio > 0.05) highlights = -clamp((hiRatio - 0.05) * 1.1, 0, 0.24);
  else if (result.meanLuma > 0.58) highlights = -clamp((result.meanLuma - 0.58) * 1.2, 0, 0.3);
  put('highlights', highlights, -0.3, 0.3);
  // 黑场贴地但均值偏暗时提一点阴影
  put('shadows', result.meanLuma < 0.42 && blackLuma < 4 / 255 ? clamp((0.42 - result.meanLuma) * 0.8, 0, 0.28) : 0, -0.3, 0.3);

  // —— 白平衡（灰世界）：蓝多则暖、红多则冷；绿偏补品 ——
  const { r, g, b } = result.averageColor;
  put('temperature', (b - r) * 1.6, -0.32, 0.32);
  put('tint', (g - (r + b) / 2) * 1.4, -0.25, 0.25);

  // —— 对比度 / 清晰度 / 去雾 ——
  // 对比正常的照片零调整（一键增强是“校正”不是“风格化”）；只有发灰（contrastScore 低于
  // 基线 0.62）才补偿，且刻意保守限幅，避免对本来就好的照片也无脑加对比/清晰度。
  const contrastGap = clamp((0.62 - result.contrastScore) / (0.62 - 0.15), 0, 1);
  put('contrast', contrastGap * 0.4, -0.2, 0.4);
  const haze = clamp((0.55 - result.contrastScore) * 0.5, 0, 0.18);
  put('dehaze', haze, 0, 0.2);
  put('clarity', haze * 0.9, -0.1, 0.22);

  // —— 饱和 ——
  // 仅低饱和时补自然饱和度(vibrance，对已饱和像素与肤色影响小、不易溢色)与少量全局饱和；
  // 高饱和轻压全局饱和；饱和正常的照片不动。
  if (result.meanSaturation < 0.24) {
    const need = clamp((0.24 - result.meanSaturation) / 0.24, 0, 1); // 0..1
    put('vibrance', need * 0.28, 0, 0.34);
    put('saturation', need * 0.12, 0, 0.16);
  } else if (result.meanSaturation > 0.72) {
    put('saturation', (0.72 - result.meanSaturation) * 0.5, -0.1, 0);
  }

  return out;
}

/* =====================================================================================
 * RAW 一键转档（自动影调）
 * 「自动优化」是中性校正（能不动就不动，刻意保守）；一键转档是**转档**：
 * 直出 RAW 普遍发灰、黑场不实、白场没顶，需要主动铺满色阶。
 * 两件事分工明确，避免互相打架：
 *   ① 黑白场与曝光 —— 交给 adjust（blacks / whites / exposure），负责整体铺开；
 *   ② 影调形状     —— 交给参数化曲线四段，负责各分区归位。
 * 只做这两类，不碰白平衡/饱和（那属于风格，不该由转档决定）。
 * ===================================================================================== */

export interface RawToneConvertResult {
  /** 转档相关的中性调整（不含白平衡/饱和） */
  adjust: Pick<AutoAdjustments, 'exposure' | 'blacks' | 'whites' | 'contrast'>;
  toneCurve: ToneCurveParams;
}

/** 分区归位目标：略带 S（暗的更暗、亮的更亮），但不过火 —— 转档不是风格化 */
const TONE_TARGETS: [number, number, number, number] = [0.1, 0.34, 0.62, 0.88];
/** 分区均值偏差 → 滑块值的增益 */
const TONE_GAIN = 200;

/**
 * 一键转档：直方图百分位定黑白场 + 曝光归位 + 四段分区归位。
 * 纯函数、瞬时、不依赖模型，输出可直接写进 params（可撤销）。
 */
export function computeRawToneConvert(result: AnalysisResult): RawToneConvertResult {
  const tone = defaultToneCurve();
  const zero: RawToneConvertResult = { adjust: {}, toneCurve: tone };
  const luma = result.histogram.luma;
  let total = 0;
  for (let i = 0; i < 256; i++) total += luma[i];
  if (!total) return zero;

  // —— ① 黑白场：0.1% / 99.9% 分位，抗极值噪点（比取 min/max 稳得多） ——
  // 目标黑场 2/255、白场 253/255：留一点余量，避免纯黑纯白贴死后丢层次。
  const blackP = percentile(luma, 0.001);
  const whiteP = percentile(luma, 0.999);
  const blacks = -clamp(((blackP - 2) / 255) * 1.6, 0, 0.5);
  const whites = clamp(((253 - whiteP) / 255) * 1.6, 0, 0.5);
  // —— 曝光：把平均亮度拉到 0.48（略低于中灰，符合直出观感；不是纯 0.5） ——
  const exposure = clamp((0.48 - result.meanLuma) * 1.2, -0.6, 0.6);

  const adjust: RawToneConvertResult['adjust'] = {};
  const put = (k: keyof RawToneConvertResult['adjust'], v: number, dead = 0.005): void => {
    const val = round3(v);
    if (Math.abs(val) >= dead) adjust[k] = val;
  };
  put('blacks', blacks);
  put('whites', whites);
  put('exposure', exposure);

  // —— ② 四段分区归位：算各分区实际均值，拉向其目标 ——
  // 用**归一化边界**而非像素值划段，与渲染端 toneBands 的分区完全一致；
  // 否则"面板上看到的分区"和"这里统计的分区"会错开。
  const bounds = [0, tone.split1, tone.split2, tone.split3, 1];
  const sum = [0, 0, 0, 0];
  const cnt = [0, 0, 0, 0];
  for (let i = 0; i < 256; i++) {
    const n = luma[i];
    if (!n) continue;
    const v = i / 255;
    let bi = 0;
    while (bi < 3 && v >= bounds[bi + 1]) bi++;
    sum[bi] += v * n;
    cnt[bi] += n;
  }
  let any = false;
  for (let i = 0; i < 4; i++) {
    if (!cnt[i]) continue;
    const m = sum[i] / cnt[i];
    const amt = Math.round(clamp((TONE_TARGETS[i] - m) * TONE_GAIN, -100, 100));
    if (amt !== 0) any = true;
    if (i === 0) tone.shadows = amt;
    else if (i === 1) tone.darks = amt;
    else if (i === 2) tone.lights = amt;
    else tone.highlights = amt;
  }
  tone.enabled = any;

  // —— 对比度：只补发灰的部分，且限幅很小（分区曲线已经承担了大部分 S） ——
  const contrastGap = clamp((0.62 - result.contrastScore) / (0.62 - 0.15), 0, 1);
  put('contrast', contrastGap * 0.25);

  return { adjust, toneCurve: tone };
}

const FIELD_RANGE: Record<keyof AutoAdjustments, [number, number]> = {
  exposure: [-2, 2],
  brightness: [-1, 1],
  contrast: [-1, 1],
  highlights: [-1, 1],
  shadows: [-1, 1],
  whites: [-1, 1],
  blacks: [-1, 1],
  temperature: [-1, 1],
  tint: [-1, 1],
  clarity: [-1, 1],
  dehaze: [-1, 1],
  saturation: [-1, 1],
  vibrance: [-1, 1],
};

/**
 * 把全强度增量按 strength 叠加到应用前快照上，返回新的 AdjustParams（数值限幅）。
 * strength=0 完全回到 before，strength=1 全量应用。
 */
export function blendAutoAdjustments(
  before: AdjustParams,
  full: AutoAdjustments,
  strength: number
): AdjustParams {
  const next: AdjustParams = { ...before };
  const s = clamp(strength, 0, 1.5);
  for (const key of Object.keys(full) as Array<keyof AutoAdjustments>) {
    const delta = full[key] ?? 0;
    const [lo, hi] = FIELD_RANGE[key];
    next[key] = clamp((before[key] ?? 0) + delta * s, lo, hi);
  }
  return next;
}

/* =====================================================================================
 * AI 一键优化 · 风格模板
 * 调色页「自动优化」是纯中性校正（computeAutoAdjustments）；AI 一键优化在此之上叠加一层
 * 固定的风格化影调偏移，提供多种出片风格。每个模板仍是规则驱动、瞬时、可撤销、可进工程。
 * 切模板 = 在同一份「应用前快照」上替换风格（不叠加、只占一个撤销步）。
 * ===================================================================================== */

export type AiEnhanceTemplateId =
  | 'smart'
  | 'vivid'
  | 'fresh'
  | 'warm-film'
  | 'cinema'
  | 'portrait'
  | 'landscape'
  | 'mono';

export interface AiEnhanceTemplate {
  id: AiEnhanceTemplateId;
  /** i18n 键名后缀（ai.tpl.<id> / ai.tpl.<id>Hint） */
  icon: string;
  /** 在中性校正之上叠加的固定风格增量（相对 0） */
  style: AutoAdjustments;
}

export const AI_ENHANCE_TEMPLATES: AiEnhanceTemplate[] = [
  {
    id: 'smart',
    icon: '✦',
    // 智能通用：中性校正 + 轻微通透与层次，比纯校正更“出片”但依然自然
    style: {
      contrast: 0.06,
      clarity: 0.05,
      dehaze: 0.04,
      vibrance: 0.08,
      whites: 0.03,
      blacks: -0.03,
    },
  },
  {
    id: 'vivid',
    icon: '🌈',
    // 鲜艳通透：明显提饱和与对比
    style: {
      vibrance: 0.22,
      saturation: 0.12,
      contrast: 0.1,
      clarity: 0.08,
      exposure: 0.03,
    },
  },
  {
    id: 'fresh',
    icon: '🍃',
    // 清新日系：提亮、抬黑场（低反差灰调）、微冷、降饱和
    style: {
      exposure: 0.12,
      brightness: 0.08,
      contrast: -0.08,
      shadows: 0.18,
      blacks: 0.1,
      highlights: 0.06,
      saturation: -0.08,
      vibrance: 0.05,
      temperature: -0.05,
      clarity: -0.05,
    },
  },
  {
    id: 'warm-film',
    icon: '🎞️',
    // 暖色胶片：暖调、高光压缩、抬黑场发灰、降饱和
    style: {
      temperature: 0.12,
      tint: 0.03,
      contrast: 0.06,
      highlights: -0.1,
      shadows: 0.1,
      blacks: 0.06,
      saturation: -0.1,
      vibrance: 0.04,
      clarity: -0.04,
      exposure: 0.03,
    },
  },
  {
    id: 'cinema',
    icon: '🎬',
    // 青橙电影：高对比、压暗部、去饱和留青橙基调
    style: {
      temperature: -0.06,
      contrast: 0.18,
      clarity: 0.08,
      dehaze: 0.06,
      highlights: -0.08,
      shadows: -0.12,
      blacks: -0.05,
      saturation: -0.12,
      vibrance: 0.06,
    },
  },
  {
    id: 'portrait',
    icon: '👤',
    // 人像柔肤：提亮暗部、降对比与清晰度（柔肤）、暖肤
    style: {
      exposure: 0.08,
      shadows: 0.16,
      highlights: 0.05,
      blacks: 0.03,
      contrast: -0.1,
      clarity: -0.12,
      dehaze: -0.04,
      temperature: 0.06,
      tint: 0.03,
      vibrance: 0.08,
    },
  },
  {
    id: 'landscape',
    icon: '🏔️',
    // 风光 HDR：去雾、清晰度、自然饱和、保天空提暗部
    style: {
      clarity: 0.16,
      dehaze: 0.12,
      contrast: 0.1,
      vibrance: 0.18,
      saturation: 0.06,
      highlights: -0.06,
      shadows: 0.1,
      exposure: 0.02,
    },
  },
  {
    id: 'mono',
    icon: '⚫',
    // 黑白：全去饱和 + 高对比与清晰度
    style: {
      saturation: -1,
      contrast: 0.14,
      clarity: 0.1,
      blacks: -0.06,
      highlights: -0.04,
    },
  },
];

/** 单项全强度增量的温和上限（防止中性校正与风格叠加后过冲；终值仍会再按 FIELD_RANGE 限幅） */
const FULL_DELTA_CAP: Record<keyof AutoAdjustments, [number, number]> = {
  exposure: [-0.7, 0.7],
  brightness: [-0.5, 0.5],
  contrast: [-0.5, 0.5],
  highlights: [-0.5, 0.5],
  shadows: [-0.5, 0.5],
  whites: [-0.5, 0.5],
  blacks: [-0.5, 0.5],
  temperature: [-0.5, 0.5],
  tint: [-0.4, 0.4],
  clarity: [-0.5, 0.5],
  dehaze: [-0.4, 0.4],
  saturation: [-1, 0.5],
  vibrance: [-0.5, 0.5],
};

export function getAiEnhanceTemplate(id: AiEnhanceTemplateId): AiEnhanceTemplate {
  return AI_ENHANCE_TEMPLATES.find((tpl) => tpl.id === id) ?? AI_ENHANCE_TEMPLATES[0];
}

/**
 * AI 一键优化：先做与「自动优化」相同的中性校正（曝光/黑白场/白平衡），再叠加所选风格模板。
 * 返回全强度增量（strength=1），调用方用 blendAutoAdjustments 按强度叠加并支持强度滑条。
 */
export function computeAiEnhance(result: AnalysisResult, templateId: AiEnhanceTemplateId): AutoAdjustments {
  const neutral = computeAutoAdjustments(result, 1);
  const tpl = getAiEnhanceTemplate(templateId);
  const keys = new Set<keyof AutoAdjustments>([
    ...(Object.keys(neutral) as Array<keyof AutoAdjustments>),
    ...(Object.keys(tpl.style) as Array<keyof AutoAdjustments>),
  ]);
  const out: AutoAdjustments = {};
  for (const key of keys) {
    const [lo, hi] = FULL_DELTA_CAP[key];
    const merged = clamp((neutral[key] ?? 0) + (tpl.style[key] ?? 0), lo, hi);
    if (Math.abs(merged) >= 0.008) out[key] = round3(merged);
  }
  return out;
}
