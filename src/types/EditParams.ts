import { normalizeRawSettings } from '../core/raw/rawWorkflow';
import { normalizeRawDevelopment } from '../core/raw/rawDevelopment';
import { normalizeRawAdjustParams } from '../core/raw/rawAdjustParams';
// ============================================================
// 类型契约（已定稿，撤销栈 / 工程文件 / 渲染入参统一复用）
// ============================================================

export interface GeometryParams {
  /** 裁剪框左上角 X，归一化 0~1（UI 坐标系：原点左上） */
  x: number;
  /** 裁剪框左上角 Y，归一化 0~1（UI 坐标系：原点左上） */
  y: number;
  /** 裁剪框宽度，归一化 0~1 */
  width: number;
  /** 裁剪框高度，归一化 0~1 */
  height: number;
  /** 旋转角度（度），顺时针为正；UI 步进按钮每次 ±90 */
  rotation: number;
  flipH: boolean;
  flipV: boolean;
}

// ---------------- 第一档：基础影调（基础版 / 完整版均含） ----------------
export interface AdjustParams {
  /** 曝光（EV 档）-2 ~ 2 */
  exposure: number;
  /** 亮度（加性）-1 ~ 1 */
  brightness: number;
  /** 对比度 -1 ~ 1 */
  contrast: number;
  /** 高光 -1 ~ 1（压暗/提亮亮部） */
  highlights: number;
  /** 阴影 -1 ~ 1（提亮/压暗暗部） */
  shadows: number;
  /** 白色色阶 -1 ~ 1 */
  whites: number;
  /** 黑色色阶 -1 ~ 1 */
  blacks: number;
  /** 色温 -1（冷） ~ 1（暖） */
  temperature: number;
  /** 色调 -1（绿） ~ 1（品红） */
  tint: number;
  /** 清晰度（局部对比）-1 ~ 1 */
  clarity: number;
  /** 去朦胧 -1 ~ 1 */
  dehaze: number;
  /** 饱和度（全局）-1 ~ 1 */
  saturation: number;
  /** 自然饱和度（保护高饱和）-1 ~ 1 */
  vibrance: number;
}

// ---------------- 第一档：RGB 色调曲线 ----------------
export interface CurvePoint {
  /** 输入 0~1 */
  x: number;
  /** 输出 0~1 */
  y: number;
}
export interface CurveParams {
  /** 主曲线（同时作用 RGB） */
  master: CurvePoint[];
  red: CurvePoint[];
  green: CurvePoint[];
  blue: CurvePoint[];
}

/**
 * 参数化色调曲线（对标 Lightroom / Capture One 的「分区曲线」）。
 * 与上面手绘控制点曲线的区别：控制点曲线是「想拉哪拉哪」，参数化曲线是
 * 「把影调切成阴影/暗部/亮部/高光四段，每段整体上下推」——批量出片时
 * 只要动四个数，不会把手绘曲线的形状带跑。
 * 两者串联生效：先手绘曲线，再叠参数化（顺序与 LR 一致）。
 */
export interface ToneCurveParams {
  enabled: boolean;
  /** 高光段（最亮区）提压，-100 ~ 100 */
  highlights: number;
  /** 亮部段（中上）提压，-100 ~ 100 */
  lights: number;
  /** 暗部段（中下）提压，-100 ~ 100 */
  darks: number;
  /** 阴影段（最暗区）提压，-100 ~ 100 */
  shadows: number;
  /** 分区边界（0~1，必须递增）：阴影|暗部、暗部|亮部、亮部|高光 */
  split1: number;
  split2: number;
  split3: number;
}

export function defaultToneCurve(): ToneCurveParams {
  return {
    enabled: false,
    highlights: 0,
    lights: 0,
    darks: 0,
    shadows: 0,
    split1: 0.25,
    split2: 0.5,
    split3: 0.75,
  };
}

/** 分区边界之间的最小间隔：太近会让某一段宽度趋近 0，滑块看着没反应 */
const TONE_SPLIT_GAP = 0.05;

/**
 * 归一化参数化曲线：四段限幅 ±100，边界夹到 (0,1) 且强制递增。
 * 只做「夹取」不做「排序」——顺序错了说明数据坏了，夹取后仍可能非递增，
 * 故最后再按最小间隔推一遍，保证渲染端拿到的边界一定可用。
 */
export function normalizeToneCurve(t: Partial<ToneCurveParams> | null | undefined): ToneCurveParams {
  const d = defaultToneCurve();
  if (!t) return d;
  const seg = (v: unknown): number => clampNum(v, -100, 100, 0);
  let s1 = clampNum(t.split1, TONE_SPLIT_GAP, 1 - 2 * TONE_SPLIT_GAP, d.split1);
  let s2 = clampNum(t.split2, TONE_SPLIT_GAP, 1 - TONE_SPLIT_GAP, d.split2);
  let s3 = clampNum(t.split3, 2 * TONE_SPLIT_GAP, 1 - TONE_SPLIT_GAP, d.split3);
  s2 = Math.max(s2, s1 + TONE_SPLIT_GAP);
  s3 = Math.max(s3, s2 + TONE_SPLIT_GAP);
  s3 = Math.min(s3, 1 - TONE_SPLIT_GAP);
  if (s3 <= s2) s2 = s3 - TONE_SPLIT_GAP;
  if (s2 <= s1) s1 = s2 - TONE_SPLIT_GAP;
  return {
    enabled: !!t.enabled,
    highlights: seg(t.highlights),
    lights: seg(t.lights),
    darks: seg(t.darks),
    shadows: seg(t.shadows),
    split1: s1,
    split2: s2,
    split3: s3,
  };
}

// ---------------- 第二档：HSL 混色器（仅完整版） ----------------
export const HSL_HUES = ['red', 'orange', 'yellow', 'green', 'aqua', 'blue', 'purple', 'magenta'] as const;
export type HslHue = (typeof HSL_HUES)[number];
export interface HslChannel {
  /** 色相偏移 -1 ~ 1 */
  hue: number;
  /** 饱和 -1 ~ 1 */
  sat: number;
  /** 明亮度 -1 ~ 1 */
  lum: number;
}
export type HslParams = Record<HslHue, HslChannel>;

// ---------------- 第二档：色彩扭曲器（2D 色相×饱和变形网格，对标达芬奇 Color Warper） ----------------
export const WARP_COLS = 12;
export const WARP_ROWS = 7;
export interface ColorWarpParams {
  enabled: boolean;
  /** 每点色相偏移（-1~1，0=无），行优先（row=饱和度层级，col=色相） */
  dh: number[];
  /** 每点饱和偏移（-1~1，0=无） */
  ds: number[];
}
export function defaultColorWarp(): ColorWarpParams {
  return {
    enabled: false,
    dh: new Array(WARP_COLS * WARP_ROWS).fill(0),
    ds: new Array(WARP_COLS * WARP_ROWS).fill(0),
  };
}

// ---------------- 第二档：五条连续专用曲线（对标达芬奇 Curves） ----------------
export interface WarpCurve {
  points: CurvePoint[];
}
export interface DenseCurvesParams {
  enabled: boolean;
  hueVsHue: WarpCurve;
  hueVsSat: WarpCurve;
  hueVsLum: WarpCurve;
  lumVsSat: WarpCurve;
  satVsSat: WarpCurve;
}
function neutralWarpCurve(): WarpCurve {
  return { points: [
    { x: 0, y: 0 },
    { x: 1, y: 0 },
  ] };
}
export function defaultDenseCurves(): DenseCurvesParams {
  return {
    enabled: false,
    hueVsHue: neutralWarpCurve(),
    hueVsSat: neutralWarpCurve(),
    hueVsLum: neutralWarpCurve(),
    lumVsSat: neutralWarpCurve(),
    satVsSat: neutralWarpCurve(),
  };
}

// ---------------- 第二档：颜色分级（仅完整版） ----------------
export interface GradeWheel {
  /** 色相 0~360 */
  hue: number;
  /** 饱和 0~1 */
  sat: number;
}
export interface ColorGradeParams {
  shadows: GradeWheel;
  midtones: GradeWheel;
  highlights: GradeWheel;
}

// ---------------- 第二档：Log 色轮（Lift / Gamma / Gain） ----------------
export interface LogWheel {
  /** 色相平面 X，-1（青绿）~ 1（红橙） */
  x: number;
  /** 色相平面 Y，-1（蓝）~ 1（黄） */
  y: number;
  /** 亮度偏移，-1 ~ 1 */
  luma: number;
}
export interface LogWheelsParams {
  enabled: boolean;
  lift: LogWheel;
  gamma: LogWheel;
  gain: LogWheel;
}

// ---------------- 第二档：效果（仅完整版） ----------------
export interface EffectsParams {
  /** 晕影 -1（黑角）~ 1（白角） */
  vignette: number;
  /** 颗粒 0 ~ 1 */
  grain: number;
  /** 锐化 0 ~ 1 */
  sharpen: number;
  /** 降噪 0 ~ 1 */
  denoise: number;
}

/** 镜头校正（对标达芬奇 Lens Correction） */
export interface LensParams {
  enabled: boolean;
  /** 畸变 -1（桶形）~ 1（枕形） */
  distortion: number;
  /** 横向色差 -1 ~ 1 */
  chromatic: number;
  /** 去暗角 -1（加暗角）~ 1（提亮角落） */
  devignette: number;
}
export function defaultLensParams(): LensParams {
  return { enabled: false, distortion: 0, chromatic: 0, devignette: 0 };
}

/** 色调对比度（对标达芬奇 Tonal Contrast：阴影/中间/高光分区对比） */
export interface TonalContrastParams {
  enabled: boolean;
  shadows: number;
  midtones: number;
  highlights: number;
}
export function defaultTonalContrastParams(): TonalContrastParams {
  return { enabled: false, shadows: 0, midtones: 0, highlights: 0 };
}

/** 渐变映射（Compositor / Photoshop Gradient Map）：按像素亮度在自定义色带上取色 */
export interface GradientMapParams {
  enabled: boolean;
  /** 色标：位置 0~1 + #rrggbb 颜色，按位置升序 */
  stops: { pos: number; color: string }[];
  /** 与原图混合强度 0~1（1 = 完全替换为渐变色） */
  mix: number;
}
export function defaultGradientMapParams(): GradientMapParams {
  return {
    enabled: false,
    stops: [
      { pos: 0, color: '#000000' },
      { pos: 0.5, color: '#808080' },
      { pos: 1, color: '#ffffff' },
    ],
    mix: 1,
  };
}

/** 黑白（Photoshop 式六色权重 + 可选色调），权重顺序：红 / 黄 / 绿 / 青 / 蓝 / 品 */
export interface BlackWhiteParams {
  enabled: boolean;
  /** 六色权重，0~1，Photoshop 默认 40/60/40/60/20/80 */
  weights: number[];
  /** 是否为灰度着色 */
  tint: boolean;
  /** 色调色相 0~360 */
  tintHue: number;
  /** 色调饱和度 0~1 */
  tintSaturation: number;
  /** 与原图混合强度 0~1 */
  mix: number;
}
export function defaultBlackWhiteParams(): BlackWhiteParams {
  return {
    enabled: false,
    weights: [0.4, 0.6, 0.4, 0.6, 0.2, 0.8],
    tint: false,
    tintHue: 40,
    tintSaturation: 0.2,
    mix: 1,
  };
}

/** 色彩平衡：阴影 / 中间调 / 高光，各为 [青↔红, 品↔绿, 黄↔蓝]，-1~1 */
export interface ColorBalanceParams {
  enabled: boolean;
  shadows: number[];
  midtones: number[];
  highlights: number[];
  /** 保持明度：只改颜色，不改亮度 */
  preserveLuminosity: boolean;
}
export function defaultColorBalanceParams(): ColorBalanceParams {
  return {
    enabled: false,
    shadows: [0, 0, 0],
    midtones: [0, 0, 0],
    highlights: [0, 0, 0],
    preserveLuminosity: true,
  };
}

// ---- Photoshop 经典调整（照片滤镜 / 色阶 / 通道混合器 / 可选颜色）----
// 这四个是「摄影师手上的老工具」：LumEdit 此前的调色以曲线、色轮、分级为主，
// 缺的是这类按通道/按色系的直接控制。均为纯算法，两档同码。

/**
 * 软打样 + 色域警告：**只作用于预览，绝不进导出**（由渲染上下文 purpose 保证）。
 * 做法是「编码进目标空间 → 裁到合法范围 → 解码回 sRGB 显示」，被裁掉的部分就是目标
 * 设备印不出来的颜色；往返后与原始值偏离超过阈值即判定为色域外并高亮。
 * 注意这是无 ICC 的矩阵近似（CMYK 更是粗近似），用于「哪里有风险」的判断，不是色彩管理。
 */
export const SOFT_PROOF_TARGETS = ['srgb', 'adobe-rgb', 'display-p3', 'cmyk'] as const;
export type SoftProofTarget = (typeof SOFT_PROOF_TARGETS)[number];
export interface SoftProofParams {
  enabled: boolean;
  target: SoftProofTarget;
  /** 高亮目标色域之外的像素 */
  gamutWarning: boolean;
}
export function defaultSoftProofParams(): SoftProofParams {
  return { enabled: false, target: 'adobe-rgb', gamutWarning: true };
}

/** 照片滤镜预设色（近似 Photoshop 的加温/冷却滤镜片） */
export const PHOTO_FILTER_PRESETS = {
  warm85: [250, 214, 165],
  warm81: [247, 201, 161],
  cool80: [166, 200, 230],
  cool82: [181, 211, 240],
  custom: [255, 200, 150],
} as const;
export type PhotoFilterPreset = keyof typeof PHOTO_FILTER_PRESETS;

export interface PhotoFilterParams {
  enabled: boolean;
  preset: PhotoFilterPreset;
  /** 自定义滤镜色（preset = 'custom' 时生效），各通道 0~255 */
  color: [number, number, number];
  /** 浓度 0~100 */
  density: number;
  /** 保持明度：按滤镜色自身亮度归一，只染色不改明暗 */
  preserveLuminosity: boolean;
}
export function defaultPhotoFilterParams(): PhotoFilterParams {
  return {
    enabled: false,
    preset: 'warm85',
    color: [255, 200, 150],
    density: 25,
    preserveLuminosity: true,
  };
}

/** 单一色阶通道：输入黑白场 + 中间调（gamma）+ 输出黑白场。 */
export interface LevelsChannelParams {
  inputBlack: number;
  inputWhite: number;
  /** 中间调：<1 提亮、>1 压暗 */
  gamma: number;
  outputBlack: number;
  outputWhite: number;
}
export type LevelsChannel = 'rgb' | 'red' | 'green' | 'blue';
export interface LevelsParams extends LevelsChannelParams {
  enabled: boolean;
  /** 面板当前编辑通道；渲染始终同时应用 RGB 主通道和三个独立通道。 */
  channel: LevelsChannel;
  red: LevelsChannelParams;
  green: LevelsChannelParams;
  blue: LevelsChannelParams;
}
export function defaultLevelsChannelParams(): LevelsChannelParams {
  return { inputBlack: 0, inputWhite: 255, gamma: 1, outputBlack: 0, outputWhite: 255 };
}
export function defaultLevelsParams(): LevelsParams {
  return {
    enabled: false,
    channel: 'rgb',
    ...defaultLevelsChannelParams(),
    red: defaultLevelsChannelParams(),
    green: defaultLevelsChannelParams(),
    blue: defaultLevelsChannelParams(),
  };
}

/** 通道混合器：每个输出通道由 RGB 三通道加权合成，权重 -200~200，另加常数 -100~100 */
export interface ChannelMixerParams {
  enabled: boolean;
  /** 单色输出（黑白转换的常用做法） */
  monochrome: boolean;
  red: [number, number, number];
  green: [number, number, number];
  blue: [number, number, number];
  /** 各输出通道的常数偏移 */
  constant: [number, number, number];
  /** 保持明度：权重按行归一到 100，避免整体变亮/变暗 */
  preserveLuminosity: boolean;
}
export function defaultChannelMixerParams(): ChannelMixerParams {
  return {
    enabled: false,
    monochrome: false,
    red: [100, 0, 0],
    green: [0, 100, 0],
    blue: [0, 0, 100],
    constant: [0, 0, 0],
    preserveLuminosity: true,
  };
}

export const SELECTIVE_HUES = [
  'red',
  'yellow',
  'green',
  'cyan',
  'blue',
  'magenta',
  'white',
  'neutral',
  'black',
] as const;
export type SelectiveHue = (typeof SELECTIVE_HUES)[number];
export interface SelectiveInk {
  c: number;
  m: number;
  y: number;
  k: number;
}
export type SelectiveColorMap = Record<SelectiveHue, SelectiveInk>;
/** 可选颜色：按像素所属色系施加 CMYK 偏移，relative 按原分量比例缩放，absolute 直接加减 */
export interface SelectiveColorParams {
  enabled: boolean;
  method: 'relative' | 'absolute';
  colors: SelectiveColorMap;
}
export function defaultSelectiveColorParams(): SelectiveColorParams {
  const zero = (): SelectiveInk => ({ c: 0, m: 0, y: 0, k: 0 });
  return {
    enabled: false,
    method: 'relative',
    colors: {
      red: zero(),
      yellow: zero(),
      green: zero(),
      cyan: zero(),
      blue: zero(),
      magenta: zero(),
      white: zero(),
      neutral: zero(),
      black: zero(),
    },
  };
}

/** 动感模糊（Compositor Motion Blur）：沿角度方向的定向模糊 */
export interface MotionBlurParams {
  enabled: boolean;
  /** 模糊角度（度），0 = 水平向右 */
  angle: number;
  /** 模糊半径（像素） */
  radius: number;
}
export function defaultMotionBlurParams(): MotionBlurParams {
  return { enabled: false, angle: 0, radius: 0 };
}

/** 细节（对标达芬奇 Blur/Sharpen + Motion Effects Texture）：精细锐化 / 空域降噪 / 纹理突出 */
export interface DetailParams {
  enabled: boolean;
  /** 精细锐化（亮度 USM）0 ~ 1 */
  sharpen: number;
  /** 空域降噪（边缘保持平滑）0 ~ 1 */
  noiseReduce: number;
  /** 纹理突出（中频增强）0 ~ 1 */
  texture: number;
}
export function defaultDetailParams(): DetailParams {
  return { enabled: false, sharpen: 0, noiseReduce: 0, texture: 0 };
}

/** 辉光与光学特效（对标达芬奇 Effects：Bloom / Halation / 色散 / 变形宽银幕拉丝） */
export interface GlowParams {
  enabled: boolean;
  /** Bloom 辉光 0 ~ 1 */
  bloom: number;
  /** 胶片 Halation 高光红边 0 ~ 1 */
  halation: number;
  /** 色散（艺术化 RGB 分离）0 ~ 1 */
  dispersion: number;
  /** 变形宽银幕水平拉丝 0 ~ 1 */
  anamorphic: number;
}
export function defaultGlowParams(): GlowParams {
  return { enabled: false, bloom: 0, halation: 0, dispersion: 0, anamorphic: 0 };
}

/** AI 重照明（对标达芬奇 Relight）：深度重建法线，方向光/环境光重新打光 */
export interface RelightParams {
  enabled: boolean;
  /** 深度位图引用（aiMaskStore key，近=白），由深度模型生成 */
  depthSource?: string;
  /** 光源方位角 -180 ~ 180（度） */
  azimuth: number;
  /** 光源高度角 0 ~ 90（度） */
  elevation: number;
  /** 方向光强度 0 ~ 2 */
  intensity: number;
  /** 环境光 0 ~ 1 */
  ambient: number;
  /** 光色温 -1 冷 ~ 1 暖 */
  warmth: number;
  /** 高光（镜面反射）0 ~ 1 */
  specular: number;
  /** 背光阴影加深 0 ~ 1 */
  shadows: number;
}
export function defaultRelightParams(): RelightParams {
  return {
    enabled: false,
    depthSource: undefined,
    azimuth: -35,
    elevation: 45,
    intensity: 0.8,
    ambient: 0.35,
    warmth: 0,
    specular: 0.25,
    shadows: 0.3,
  };
}

/** AI 人脸精修（对标达芬奇 Face Refinement）：人脸解析分区，磨皮/亮眼/唇色/腮红等 */
export interface FaceRefineParams {
  enabled: boolean;
  /** 人脸 label map 引用（aiMaskStore key，像素值 0~18） */
  faceSource?: string;
  /**
   * 紧致人脸框，归一化 0..1（x, y, w, h，y 轴向下），由人脸解析一并回传。
   * 用于着色器的几何先验：当 label map 检不出眉/唇等稀缺类时，
   * 退化为"脸框内上/下带的皮肤"来作用，避免滑块恒等于零。
   */
  faceRect?: [number, number, number, number];
  /**
   * 5 个面部关键点，归一化 0..1（x0,y0,x1,y1,...,x4,y4），y 轴向下。
   * 顺序：P0 右眼、P1 左眼、P2 鼻尖、P3 右嘴角、P4 左嘴角。
   * 由 YuNet 检测一并回传；着色器用它把眼/唇的解剖带收窄成以关键点为中心的椭圆，
   * 比单纯的横向带更贴合实际五官位置（尤其侧脸/低头时）。
   */
  landmarks?: number[];
  smoothSkin: number;
  faceGlow: number;
  skinTone: number;
  skinSaturation: number;
  brightenEyes: number;
  sharpenEyes: number;
  lipHue: number;
  lipSaturation: number;
  lipBrightness: number;
  darkenBrows: number;
  faceContrast: number;
  blush: number;
  /**
   * 中性灰 / 频率分离磨皮（对标像素蛋糕）。
   * 把图像拆成低频层（光影/颜色）与高频层（毛孔/纹理）：
   *   lowFreq = 大半径模糊，highFreq = 原图 - lowFreq
   * 对低频层再做一次保边平滑（去掉痘印、皱纹等"光影级"瑕疵），
   * 高频层按 textureKeep 衰减（0=完全磨平质感，1=完整保留毛孔）。
   * lightReshape 控制低频层被重塑的强度。
   */
  freqSeparation: number;
  textureKeep: number;
}
export function defaultFaceRefineParams(): FaceRefineParams {
  return {
    enabled: false,
    faceSource: undefined,
    smoothSkin: 0,
    faceGlow: 0,
    skinTone: 0,
    skinSaturation: 0,
    brightenEyes: 0,
    sharpenEyes: 0,
    lipHue: 0,
    lipSaturation: 0,
    lipBrightness: 0,
    darkenBrows: 0,
    faceContrast: 0,
    blush: 0,
    freqSeparation: 0,
    textureKeep: 1,
  };
}

/** 液化工具类型：推拉 / 膨胀 / 收缩 */
export type LiquifyMode = 'push' | 'bloat' | 'pucker';

/**
 * 一次液化笔画。位移场由笔画列表「重新计算」而非增量累积，
 * 因此每条笔画都可单独撤销/删除，工程文件也能完整还原。
 */
export interface LiquifyStroke {
  mode: LiquifyMode;
  /** 笔画路径，归一化 0..1（y 轴向下），[x0,y0,x1,y1,...] */
  points: number[];
  /**
   * 笔刷直径，文档像素（对齐 Photoshop Liquify 的 Brush Size：直径，非半径）。
   * 与图像尺寸无关，6000px 的图上 100 就是 100 像素。
   * 早期版本这里存的是归一化半径 `radius`（相对画布长边），旧工程由 restoreParams 换算迁移。
   */
  size: number;
  /**
   * 笔刷密度 0..100：满强度区域朝笔刷边缘延伸多远。
   * 0 = 只有中心有力（羽化），100 = 几乎整个笔刷（中间平）。任何密度下边缘都衰减到 0。
   */
  density: number;
  /** 该笔画强度（push 为 0..1，bloat/pucker 为 0..1） */
  strength: number;
  /** @deprecated 旧版归一化半径，仅用于读取旧工程，迁移后由 restoreParams 删除 */
  radius?: number;
}

/**
 * 液化 / 身形塑形（对标像素蛋糕的看家本领）。
 *
 * 实现方式：把全部笔画累积成一张「位移场」，着色器按位移场反向采样源图
 * （out(p) = src(p - d(p))），是一张位移图 + 双线性重采样，不改动任何像素数据。
 * 位移场在 CPU 上按笔画列表重建，随参数变化自动重算（带签名缓存）。
 */
export interface LiquifyParams {
  enabled: boolean;
  /** 全局强度倍率 0..2，用于整体加减力度而不破坏每条笔画的比例 */
  amount: number;
  strokes: LiquifyStroke[];
}
export function defaultLiquifyParams(): LiquifyParams {
  return { enabled: false, amount: 1, strokes: [] };
}

// ---------------- 修饰工具：仿制图章 / 污点修复 ----------------
/** 修饰笔画种类：clone=仿制图章（从取样点搬运像素），heal=污点修复（用周边补丁自动填补） */
export type RetouchKind = 'clone' | 'heal';

/**
 * 一次修饰笔画。
 *
 * 与液化同范式：只存「笔画」，渲染时按笔画列表重建场，
 * 因此每笔都可单独撤销、工程文件可完整还原，不改动原始像素。
 *
 * 仿制图章的取样偏移 (dx,dy) 在落笔瞬间固定：
 *   source(p) = p + (dx, dy)
 * 即「取样点 - 落笔点」，落笔后整笔保持同一相对位移（Photoshop 的「不对齐」语义）。
 */
export interface RetouchStroke {
  kind: RetouchKind;
  /** 笔画路径，归一化 0..1（y 轴向下），[x0,y0,x1,y1,...] */
  points: number[];
  /** 笔刷半径，归一化（相对画布长边） */
  radius: number;
  /** 边缘硬度 0..1（1=硬边，0=全羽化） */
  hardness: number;
  /** 不透明度 0..1（heal 恒按 1 处理） */
  opacity: number;
  /** 仿制图章取样偏移；heal 忽略（恒 0） */
  dx: number;
  dy: number;
}

/**
 * 修饰工具（仿制图章 + 污点修复）。
 *
 * 两者都是纯几何/像素搬运算法，不依赖任何 AI 模型，因此两个档位都可用。
 * 与液化同处几何之后的管线位置：在「裁剪旋转后的画布」上按归一化坐标工作。
 */
export interface RetouchParams {
  enabled: boolean;
  strokes: RetouchStroke[];
}
export function defaultRetouchParams(): RetouchParams {
  return { enabled: false, strokes: [] };
}

/** 修饰笔画上限：场按笔画重建，过多会让每次重算变慢，设上限保护交互流畅度 */
export const MAX_RETOUCH_STROKES = 256;

export interface LutParams {
  /** 内置 LUT 标识 */
  id: string | null;
  /** 外部 cube 文件路径 */
  path: string | null;
  isBuiltin: boolean;
  /** 0 ~ 1 */
  strength: number;
}

// ---------------- 水印（整体复用 camera-watermark 引擎，可选；未启用不写入工程） ----------------
// 不自研水印渲染：保存 camera-watermark 编辑器的完整 state，编辑窗与离屏导出都由其原始引擎渲染。

export interface WatermarkParams {
  enabled: boolean;
  /** camera-watermark 完整 state（JSON 安全，含文字/样式/图片水印/画框/二维码等全部设置） */
  cwmState: Record<string, unknown> | null;
  /** camera-watermark 从原图解析出的 EXIF meta（离屏全分辨率合成时复用，保证变量一致） */
  cwmMeta: Record<string, unknown> | null;
}

// ---------------- 多重图片叠加（混合图层，进 WebGL 管线，参数化/可撤销/进工程） ----------------
/** W3C Compositing 混合模式（与 Canvas2D globalCompositeOperation 同公式），normal 为普通 Alpha 合成 */
export type BlendMode =
  | 'normal'
  | 'multiply'
  | 'screen'
  | 'overlay'
  | 'soft-light'
  | 'hard-light'
  | 'difference'
  | 'exclusion'
  | 'color-dodge'
  | 'color-burn';

/** 混合模式固定顺序（BlendStage 以该索引选择 shader 分支，勿随意调序） */
export const BLEND_MODES: BlendMode[] = [
  'normal',
  'multiply',
  'screen',
  'overlay',
  'soft-light',
  'hard-light',
  'difference',
  'exclusion',
  'color-dodge',
  'color-burn',
];

/** 混合图层数量上限（多 pass / UI 列表共同约束） */
export const MAX_BLEND_LAYERS = 8;

export interface BlendLayer {
  id: string;
  /** 图层显示名（默认取文件名） */
  name: string;
  /** 外部图片绝对路径（文件引用，不嵌入工程；加载失败/缺失则跳过该层） */
  imagePath: string | null;
  mode: BlendMode;
  /** 不透明度 0~1 */
  opacity: number;
  /** 中心位置，归一化 0~1（相对画面左上） */
  x: number;
  y: number;
  /** 缩放，1=图层等比 contain 铺满画面 */
  scale: number;
  /** 旋转角度（度，顺时针） */
  rotation: number;
  flipH: boolean;
  flipV: boolean;
  visible: boolean;
}

export interface BlendParams {
  enabled: boolean;
  layers: BlendLayer[];
  /** 合成组相对 LUT 的位置：before-lut=叠加层参与后续 LUT 调色；after-lut=LUT 之后再叠加 */
  position: 'before-lut' | 'after-lut';
}

export function defaultBlendParams(): BlendParams {
  return { enabled: false, layers: [], position: 'after-lut' };
}

let blendSeq = 0;
/** 新建一个叠加图层（默认居中、全尺寸、normal、全不透明） */
export function createBlendLayer(imagePath: string | null, name: string): BlendLayer {
  blendSeq += 1;
  return {
    id: `b_${Date.now().toString(36)}_${blendSeq}`,
    name,
    imagePath,
    mode: 'normal',
    opacity: 1,
    x: 0.5,
    y: 0.5,
    scale: 1,
    rotation: 0,
    flipH: false,
    flipV: false,
    visible: true,
  };
}

function clampB(v: unknown, lo: number, hi: number, fb: number): number {
  const n = typeof v === 'number' && Number.isFinite(v) ? v : fb;
  return Math.min(hi, Math.max(lo, n));
}

/** 把任意（旧工程/损坏快照）图层数据补全为合法 BlendLayer */
export function normalizeBlendLayer(l: Partial<BlendLayer> | null | undefined, idx = 0): BlendLayer {
  const mode = BLEND_MODES.includes(l?.mode as BlendMode) ? (l!.mode as BlendMode) : 'normal';
  return {
    id: typeof l?.id === 'string' && l.id ? l.id : `b${idx + 1}`,
    name: typeof l?.name === 'string' && l.name ? l.name : `Layer ${idx + 1}`,
    imagePath: typeof l?.imagePath === 'string' ? l.imagePath : null,
    mode,
    opacity: clampB(l?.opacity, 0, 1, 1),
    x: clampB(l?.x, -0.5, 1.5, 0.5),
    y: clampB(l?.y, -0.5, 1.5, 0.5),
    scale: clampB(l?.scale, 0.02, 20, 1),
    rotation: clampB(l?.rotation, -180, 180, 0),
    flipH: !!l?.flipH,
    flipV: !!l?.flipV,
    visible: l?.visible !== false,
  };
}

export type GradationType =
  | 'linear'
  | 'radial'
  | 'brush'
  | 'luminance'
  | 'color'
  | 'ai'
  | 'polygon'
  | 'sky'
  | 'skin'
  /** 矩形选框：PS 式硬边选区（区别于 linear 的软渐变），边界由 feather 羽化 */
  | 'rect'
  /** 椭圆选框：同上，内切于 (x1,y1)-(x2,y2) 包围盒 */
  | 'ellipse';
/** 全部合法蒙版类型（白名单，normalizeGradation 按此查表，避免漏项被静默降级） */
export const GRADATION_TYPES: readonly GradationType[] = [
  'linear',
  'radial',
  'brush',
  'luminance',
  'color',
  'ai',
  'polygon',
  'sky',
  'skin',
  'rect',
  'ellipse',
];
/** 多边形 Power Window 顶点数上限（shader 固定数组 / UI 共同约束） */
export const MAX_POLY_VERTS = 24;

export interface GradationParams {
  enabled: boolean;
  /** linear=线性渐变（沿线段 0→1，垂直方向无限延伸），radial=径向（圆心→边缘），
   *  brush=画笔（笔画累积），luminance=亮度区间，color=色相范围 */
  type: GradationType;
  /** 与之前累积蒙版的组合方式（首个有效蒙版忽略）：并集/交集/差集 */
  combine: MaskCombine;
  /** 线段/圆心端点（归一化，y 以画面顶部为原点）：linear 为渐变起点（无效果侧），radial 为圆心 */
  x1: number;
  y1: number;
  /** linear 为渐变终点（全效果侧，箭头端），radial 为蒙版边缘上的点 */
  x2: number;
  y2: number;
  /** 亮度蒙版：画面亮度 [lo, hi] 区间入选，soft 为过渡带宽 */
  lumaLo: number;
  lumaHi: number;
  lumaSoft: number;
  /** 颜色范围蒙版：中心色相 0~360、半宽（度）、柔化（度）——同取色限定 */
  hueCenter: number;
  hueRange: number;
  hueFeather: number;
  /** 画笔蒙版：笔画列表（归一化坐标，radius 按画面高度比例） */
  strokes: MaskStroke[];
  /** 多边形蒙版（type='polygon'）：顶点列表（归一化，y 顶部原点），首尾自动闭合 */
  polyPts: Array<[number, number]>;
  /** 选框羽化（rect / ellipse）：边界过渡带宽度，按画面高度归一化，0=硬边。
   *  过渡以边界为中心（一半在内一半在外），与 PS「羽化」语义一致。 */
  feather: number;
  /** AI 蒙版（type='ai'）：运行时稠密掩膜的引用 key（位图不进工程/撤销栈，由 AI 会话按 key 提供） */
  aiSource?: string;
  /** 反选：把这一层的蒙版内外翻转（「除了这块，全画面都调」）。
   *  与差集共用渲染端的 invert flag，两者同时命中时相互抵消（异或）。 */
  invert?: boolean;
  /** 渐变内曝光（EV） */
  exposure: number;
  /** 渐变内色温 */
  temperature: number;
  /** 渐变内色调 */
  tint: number;
  /** 渐变内饱和度（-1 去色 ~ 1 增艳），线性光域按亮度混合 */
  saturation: number;
  /** 渐变内对比度（-1 压平 ~ 1 加强），以中灰 0.18 为支点 */
  contrast: number;
}

/** 蒙版组合方式：并集（加蒙版）/ 交集（限定在已有蒙版内）/ 差集（从已有蒙版挖除） */
export type MaskCombine = 'union' | 'intersect' | 'subtract';

/** 蒙版笔画（画笔蒙版）：归一化坐标点列（y 顶部原点），radius 按画面高度比例 */
export interface MaskStroke {
  pts: Array<[number, number]>;
  radius: number;
  hardness: number;
}

/** 多局部蒙版列表项：在单渐变参数上附加稳定 id（供 UI 列表 key 与选中） */
export interface GradationItem extends GradationParams {
  id: string;
}

// ---------------- 第二档：HSL 取色限定器（二级调色，仅完整版） ----------------
export interface QualifierParams {
  enabled: boolean;
  /** 中心色相 0~360（吸管点选像素后设定） */
  centerHue: number;
  /** 色相选中半宽（度），0~180 */
  hueRange: number;
  /** 选区边界柔化（度），0~60 */
  hueFeather: number;
  /** 选区内曝光（EV）-2 ~ 2 */
  exposure: number;
  /** 选区内色温 -1 ~ 1 */
  temperature: number;
  /** 选区内饱和度 -1 ~ 1 */
  saturation: number;
}

// ---------------- 第二档：Soft Clip 高光/阴影滚降（仅完整版） ----------------
export interface ToneRollParams {
  /** 高光滚降 0~1：把接近白的高光平滑压回、保住层次（0=关闭） */
  highlights: number;
  /** 阴影滚降 0~1：把接近黑的阴影平滑压实（0=关闭） */
  shadows: number;
}

// ---------------- 输出色彩管理（场景→显示 tone map + 输出色域 + HDR） ----------------
export type ToneMapOperator = 'none' | 'aces' | 'filmic' | 'agx' | 'reinhard';
export type OutputGamut = 'srgb' | 'display-p3' | 'adobe-rgb' | 'rec2020';
export type HdrMode = 'off' | 'pq' | 'hlg';
export interface OutputParams {
  /** 场景→显示色调映射算子（在场景线性光下执行），none=直接 sRGB 编码 */
  toneOp: ToneMapOperator;
  /** 色调映射前场景曝光 EV */
  exposure: number;
  /** 输出色域（线性矩阵变换后编码回 sRGB 显示） */
  gamut: OutputGamut;
  /** HDR 输出编码（SDR 显示器保持 off） */
  hdr: HdrMode;
  /** 8bit 输出抖动：量化前叠加 ±0.5/255 白噪声，消除天空等平滑渐变上的色带 */
  dither: boolean;
}

// ---------------- 一级调色条（RGB 分通道 Lift/Gamma/Gain/Offset，对标达芬奇一级调色） ----------------
export interface RgbTriplet {
  r: number;
  g: number;
  b: number;
}
export interface PrimaryParams {
  enabled: boolean;
  /** Lift（阴影，-1~1，0=无） */
  lift: RgbTriplet;
  /** Gamma（中间调，-1~1，0=无） */
  gamma: RgbTriplet;
  /** Gain（亮部，-1~1，0=无） */
  gain: RgbTriplet;
  /** Offset（整体加性，-1~1，0=无） */
  offset: RgbTriplet;
}


// ---------------- OPPO 风方形调色盘（基础版 / 完整版均含，v0.6.0） ----------------
export interface ColorPadParams {
  /** 是否启用 */
  enabled: boolean;
  /** 控制点 X：-1（左，低饱和）~ +1（右，高饱和） */
  x: number;
  /** 控制点 Y：-1（下，压暗）~ +1（上，提亮） */
  y: number;
  /** 滤镜强度 0~1：缩放控制点（明度/饱和）的作用量，0=不作用 */
  strength: number;
  /** 柔光（Orton 高光漫射）强度 0~1 */
  glow: number;
}

export function defaultColorPadParams(): ColorPadParams {
  return { enabled: false, x: 0, y: 0, strength: 0.8, glow: 0 };
}

// ---------------- AI 增强（插件化，本地推理；v0.6.0） ----------------
export type AiFeatureId =
  | 'masking' // 智能蒙版（SAM2，产出选区蒙版喂局部工具）
  | 'portrait-matting' // 人像抠图
  | 'denoise' // AI 降噪（像素替换）
  | 'super-res' // AI 超分（像素替换，改变尺寸）
  | 'inpaint' // 生成式移除（像素替换）
  | 'sharpen'; // AI 锐化（像素替换）

/** 像素替换类特征（走 AiStage，几何后调色前）；其余（masking）产出蒙版走局部工具 */
export const AI_PIXEL_FEATURES: AiFeatureId[] = [
  'portrait-matting',
  'denoise',
  'super-res',
  'inpaint',
  'sharpen',
];

/** 一次 AI 操作：参数进撤销栈/工程；结果位图由 aiClient 按 id 运行时关联，不持久化 */
export interface AiOperation {
  id: string;
  feature: AiFeatureId;
  enabled: boolean;
  /** 功能参数（强度 strength、缩放 scale、点/框 prompt 坐标等，均为可序列化标量） */
  options: Record<string, number | string>;
}
export interface AiParams {
  enabled: boolean;
  operations: AiOperation[];
}
export function defaultAiParams(): AiParams {
  return { enabled: false, operations: [] };
}
export function createAiOperation(
  feature: AiFeatureId,
  options: Record<string, number | string> = {}
): AiOperation {
  return {
    id: `ai-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    feature,
    enabled: true,
    options,
  };
}

export interface EditParams {
  /** Versioned, optional source preference; opening an old project never opts in. */
  raw?: import('../core/raw/rawWorkflow').RawSettings;
  /** Recoverable source identity and bounded last preview; never authorizes decoding. */
  rawDevelopment?: import('../core/raw/rawDevelopment').RawDevelopmentRef | null;
  /** RAW 线性开发参数；只在 RAW 开发管线中消费。 */
  rawAdjust?: import('../core/raw/rawAdjustParams').RawAdjustParams;
  geometry: GeometryParams;
  adjust: AdjustParams;
  /** 第一档：RGB 色调曲线（手绘控制点） */
  curve: CurveParams;
  /** 参数化色调曲线（四段分区，串联在手绘曲线之后） */
  toneCurve: ToneCurveParams;
  /** 第二档：HSL 混色器（基础版不挂载 Stage / 不显示 UI，但保留以兼容工程文件） */
  hsl: HslParams;
  /** 色彩扭曲器（2D 色相×饱和变形网格） */
  colorWarp: ColorWarpParams;
  /** 五条连续专用曲线 */
  denseCurves: DenseCurvesParams;
  /** 第二档：颜色分级 */
  colorGrade: ColorGradeParams;
  /** 第二档：Log 色轮 Lift / Gamma / Gain */
  logWheels: LogWheelsParams;
  /** 第二档：效果 */
  effects: EffectsParams;
  /** 镜头校正（畸变/横向色差/去暗角） */
  lens: LensParams;
  /** 色调对比度（分区对比） */
  tonalContrast: TonalContrastParams;
  /** 渐变映射（Compositor / Photoshop Gradient Map） */
  gradientMap: GradientMapParams;
  /** 黑白（Photoshop 式六色权重 + 色调） */
  blackWhite: BlackWhiteParams;
  /** 色彩平衡（阴影 / 中间调 / 高光） */
  colorBalance: ColorBalanceParams;
  /** 照片滤镜（加温 / 冷却滤镜片 + 浓度） */
  photoFilter: PhotoFilterParams;
  /** 色阶（输入黑白场 + 中间调 + 输出黑白场） */
  levels: LevelsParams;
  /** 通道混合器（输出通道的 RGB 加权） */
  channelMixer: ChannelMixerParams;
  /** 可选颜色（9 个色系的 CMYK 偏移） */
  selectiveColor: SelectiveColorParams;
  /** 软打样 + 色域警告（只作用于预览，不进导出） */
  softProof: SoftProofParams;
  /** 动感模糊 */
  motionBlur: MotionBlurParams;
  /** 细节：精细锐化/空域降噪/纹理 */
  detail: DetailParams;
  /** 辉光与光学特效 */
  glow: GlowParams;
  /** AI 重照明（深度法线方向光） */
  relight: RelightParams;
  /** AI 人脸精修（人脸解析分区） */
  faceRefine: FaceRefineParams;
  /** 液化 / 身形塑形（位移场 warp，对标像素蛋糕） */
  liquify: LiquifyParams;
  /** 修饰：仿制图章 / 污点修复（纯算法，无模型依赖） */
  retouch: RetouchParams;
  /** v0.3.0：局部渐变（兼容字段，新工程以 gradations 为准；旧工程由 ensureParams 迁移） */
  gradation: GradationParams;
  /** v0.4.0：多局部蒙版（线性/径向叠加，上限 8） */
  gradations: GradationItem[];
  /** v0.4.0：HSL 取色限定器（二级调色） */
  qualifier: QualifierParams;
  /** v0.4.0：Soft Clip 高光/阴影滚降 */
  tonemap: ToneRollParams;
  /** 输出色彩管理（场景→显示 tone map + 色域 + HDR） */
  output: OutputParams;
  /** 一级调色条（RGB 分通道 Lift/Gamma/Gain/Offset） */
  primary: PrimaryParams;
  /** OPPO 风方形调色盘（明度 × 饱和 + 滤镜强度 + 柔光） */
  colorPad: ColorPadParams;
  lut: LutParams;
  /** v0.5.0：多重图片叠加（混合图层，进 GL 管线） */
  blend?: BlendParams;
  /** P1：camera-watermark 水印（管线最后一步，导出阶段离屏合成） */
  watermark?: WatermarkParams;
  /** v0.6.0：插件化 AI 增强（可选，旧工程无） */
  ai?: AiParams;
}

export function linearCurve(): CurvePoint[] {
  return [
    { x: 0, y: 0 },
    { x: 1, y: 1 },
  ];
}

function defaultHsl(): HslParams {
  const out = {} as HslParams;
  for (const h of HSL_HUES) out[h] = { hue: 0, sat: 0, lum: 0 };
  return out;
}

export const defaultEditParams: EditParams = {
  rawDevelopment: null,
  rawAdjust: { version: 1, exposure: 0, contrast: 0, highlights: 0, shadows: 0, whites: 0, blacks: 0, temperature: 0, tint: 0, vibrance: 0 },
  raw: { version: 1, enabled: false, source: null, fallbackReason: null },
  geometry: {
    x: 0,
    y: 0,
    width: 1,
    height: 1,
    rotation: 0,
    flipH: false,
    flipV: false,
  },
  adjust: {
    exposure: 0,
    brightness: 0,
    contrast: 0,
    highlights: 0,
    shadows: 0,
    whites: 0,
    blacks: 0,
    temperature: 0,
    tint: 0,
    clarity: 0,
    dehaze: 0,
    saturation: 0,
    vibrance: 0,
  },
  curve: {
    master: linearCurve(),
    red: linearCurve(),
    green: linearCurve(),
    blue: linearCurve(),
  },
  toneCurve: defaultToneCurve(),
  hsl: defaultHsl(),
  colorWarp: defaultColorWarp(),
  denseCurves: defaultDenseCurves(),
  colorGrade: {
    shadows: { hue: 220, sat: 0 },
    midtones: { hue: 40, sat: 0 },
    highlights: { hue: 40, sat: 0 },
  },
  logWheels: {
    enabled: false,
    lift: { x: 0, y: 0, luma: 0 },
    gamma: { x: 0, y: 0, luma: 0 },
    gain: { x: 0, y: 0, luma: 0 },
  },
  effects: {
    vignette: 0,
    grain: 0,
    sharpen: 0,
    denoise: 0,
  },
  lens: defaultLensParams(),
  tonalContrast: defaultTonalContrastParams(),
  gradientMap: defaultGradientMapParams(),
  blackWhite: defaultBlackWhiteParams(),
  colorBalance: defaultColorBalanceParams(),
  photoFilter: defaultPhotoFilterParams(),
  levels: defaultLevelsParams(),
  channelMixer: defaultChannelMixerParams(),
  selectiveColor: defaultSelectiveColorParams(),
  softProof: defaultSoftProofParams(),
  motionBlur: defaultMotionBlurParams(),
  detail: defaultDetailParams(),
  glow: defaultGlowParams(),
  relight: defaultRelightParams(),
  faceRefine: defaultFaceRefineParams(),
  liquify: defaultLiquifyParams(),
  retouch: defaultRetouchParams(),
  gradation: {
    enabled: false,
    type: 'linear',
    combine: 'union',
    lumaLo: 0.25,
    lumaHi: 0.75,
    lumaSoft: 0.15,
    hueCenter: 0,
    hueRange: 30,
    hueFeather: 15,
    strokes: [],
    polyPts: [],
    feather: 0,
    x1: 0.15,
    y1: 0.5,
    x2: 0.85,
    y2: 0.5,
    exposure: 0,
    temperature: 0,
    tint: 0,
    saturation: 0,
    contrast: 0,
  },
  gradations: [],
  qualifier: {
    enabled: false,
    centerHue: 0,
    hueRange: 30,
    hueFeather: 15,
    exposure: 0,
    temperature: 0,
    saturation: 0,
  },
  tonemap: {
    highlights: 0,
    shadows: 0,
  },
  output: {
    toneOp: 'none',
    exposure: 0,
    gamut: 'srgb',
    hdr: 'off',
    dither: false,
  },
  primary: {
    enabled: false,
    lift: { r: 0, g: 0, b: 0 },
    gamma: { r: 0, g: 0, b: 0 },
    gain: { r: 0, g: 0, b: 0 },
    offset: { r: 0, g: 0, b: 0 },
  },
  colorPad: defaultColorPadParams(),
  lut: {
    id: null,
    path: null,
    isBuiltin: false,
    strength: 0,
  },
  blend: defaultBlendParams(),
  ai: defaultAiParams(),
};

/** 多局部蒙版数量上限（shader 多 pass / UI 列表共同约束） */
export const MAX_GRADATIONS = 8;

let gradSeq = 0;
/** 新建一个默认蒙版（线性，水平贯穿，中性参数），id 进程内唯一 */
export function createGradation(type: GradationType = 'linear'): GradationItem {
  gradSeq += 1;
  // 选框（rect / ellipse）默认给一个居中偏小的框，落笔即可见
  const marquee = type === 'rect' || type === 'ellipse';
  return {
    id: `g_${Date.now().toString(36)}_${gradSeq}`,
    enabled: true,
    type,
    combine: 'union',
    lumaLo: 0.25,
    lumaHi: 0.75,
    lumaSoft: 0.15,
    hueCenter: 0,
    hueRange: 30,
    hueFeather: 15,
    strokes: [],
    polyPts: type === 'polygon' ? [[0.28, 0.28], [0.72, 0.28], [0.72, 0.72], [0.28, 0.72]] : [],
    feather: marquee ? 0.02 : 0,
    aiSource: undefined,
    x1: marquee ? 0.32 : 0.15,
    y1: marquee ? 0.32 : 0.5,
    x2: marquee ? 0.68 : 0.85,
    y2: marquee ? 0.68 : 0.5,
    exposure: 0,
    temperature: 0,
    tint: 0,
    saturation: 0,
    contrast: 0,
  };
}

function cloneStrokes(strokes: MaskStroke[] | null | undefined): MaskStroke[] {
  return Array.isArray(strokes)
    ? strokes.map((st) => ({
        radius: st.radius,
        hardness: st.hardness,
        pts: Array.isArray(st.pts) ? st.pts.map(([x, y]) => [x, y] as [number, number]) : [],
      }))
    : [];
}

function normalizePolyPts(pts: unknown): Array<[number, number]> {
  if (!Array.isArray(pts)) return [];
  const out: Array<[number, number]> = [];
  for (const q of pts) {
    if (Array.isArray(q) && typeof q[0] === 'number' && typeof q[1] === 'number'
      && Number.isFinite(q[0]) && Number.isFinite(q[1])) {
      out.push([Math.min(1.5, Math.max(-0.5, q[0])), Math.min(1.5, Math.max(-0.5, q[1]))]);
    }
    if (out.length >= MAX_POLY_VERTS) break;
  }
  return out;
}

function clampNum(v: unknown, lo: number, hi: number, fallback: number): number {
  const n = typeof v === 'number' && Number.isFinite(v) ? v : fallback;
  return Math.min(hi, Math.max(lo, n));
}

/** 把任意（可能来自旧工程/损坏快照的）蒙版数据补全为合法 GradationItem */
export function normalizeGradation(g: Partial<GradationItem> | null | undefined, idx = 0): GradationItem {
  return {
    id: (g && typeof g.id === 'string' && g.id) || `g${idx + 1}`,
    enabled: !!g?.enabled,
    // 白名单查表：早期这里是逐项三元链，漏了 sky / skin，导致这两类蒙版在
    // 读工程 / 撤销时被静默降级成 linear。改成查表，新增类型不会再漏。
    type: GRADATION_TYPES.includes(g?.type as GradationType) ? (g!.type as GradationType) : 'linear',
    combine: g?.combine === 'intersect' || g?.combine === 'subtract' ? g.combine : 'union',
    lumaLo: clampNum(g?.lumaLo, 0, 1, 0.25),
    lumaHi: clampNum(g?.lumaHi, 0, 1, 0.75),
    lumaSoft: clampNum(g?.lumaSoft, 0, 0.5, 0.15),
    hueCenter: clampNum(g?.hueCenter, 0, 360, 0),
    hueRange: clampNum(g?.hueRange, 0, 180, 30),
    hueFeather: clampNum(g?.hueFeather, 0, 90, 15),
    strokes: cloneStrokes(g?.strokes),
    polyPts: normalizePolyPts(g?.polyPts),
    feather: clampNum(g?.feather, 0, 0.5, 0),
    aiSource: typeof g?.aiSource === 'string' && g.aiSource ? g.aiSource : undefined,
    invert: !!g?.invert,
    x1: clampNum(g?.x1, -0.5, 1.5, 0.15),
    y1: clampNum(g?.y1, -0.5, 1.5, 0.5),
    x2: clampNum(g?.x2, -0.5, 1.5, 0.85),
    y2: clampNum(g?.y2, -0.5, 1.5, 0.5),
    exposure: clampNum(g?.exposure, -2, 2, 0),
    temperature: clampNum(g?.temperature, -1, 1, 0),
    tint: clampNum(g?.tint, -1, 1, 0),
    // 旧版工程/撤销快照没有这两个字段，缺失时补 0（向后兼容，不会把已有调色改坏）
    // 饱和度量下限取 -0.95（而非 -1）：乘子 1+sat 需 > 0，否则差集求逆会除零
    saturation: clampNum(g?.saturation, -0.95, 1, 0),
    // 对比度下限 -0.95（非 -1）：-1 会把画面压成纯支点灰，信息丢失后差集无法求逆
    contrast: clampNum(g?.contrast, -0.95, 1, 0),
  };
}

/**
 * 用默认值补齐缺失字段（兼容旧版工程文件 / 历史撤销快照）。
 * 纯函数：不修改入参，返回一个结构完整的新对象。
 */
export function ensureParams(p: Partial<EditParams> | null | undefined): EditParams {
  const d = defaultEditParams;
  const out: EditParams = cloneParams(d);
  if (!p) return out;
  out.raw = normalizeRawSettings(p.raw);
  out.rawDevelopment = normalizeRawDevelopment(p.rawDevelopment);
  out.rawAdjust = normalizeRawAdjustParams(p.rawAdjust);
  if (p.geometry) Object.assign(out.geometry, p.geometry);
  if (p.adjust) Object.assign(out.adjust, d.adjust, p.adjust);
  if (p.curve) {
    out.curve.master = p.curve.master?.length ? p.curve.master.map((q) => ({ ...q })) : linearCurve();
    out.curve.red = p.curve.red?.length ? p.curve.red.map((q) => ({ ...q })) : linearCurve();
    out.curve.green = p.curve.green?.length ? p.curve.green.map((q) => ({ ...q })) : linearCurve();
    out.curve.blue = p.curve.blue?.length ? p.curve.blue.map((q) => ({ ...q })) : linearCurve();
  }
  if (p.toneCurve) out.toneCurve = normalizeToneCurve(p.toneCurve);
  if (p.hsl) {
    for (const h of HSL_HUES) {
      const ch = p.hsl[h];
      if (ch) Object.assign(out.hsl[h], ch);
    }
  }
  if (p.colorWarp) {
    out.colorWarp.enabled = !!p.colorWarp.enabled;
    const dW = defaultColorWarp();
    out.colorWarp.dh =
      Array.isArray(p.colorWarp.dh) && p.colorWarp.dh.length === dW.dh.length ? p.colorWarp.dh.slice() : dW.dh.slice();
    out.colorWarp.ds =
      Array.isArray(p.colorWarp.ds) && p.colorWarp.ds.length === dW.ds.length ? p.colorWarp.ds.slice() : dW.ds.slice();
  }
  if (p.denseCurves) {
    out.denseCurves.enabled = !!p.denseCurves.enabled;
    for (const k of ['hueVsHue', 'hueVsSat', 'hueVsLum', 'lumVsSat', 'satVsSat'] as const) {
      const pts = p.denseCurves[k]?.points;
      if (Array.isArray(pts) && pts.length) out.denseCurves[k] = { points: pts.map((q) => ({ x: q.x, y: q.y })) };
    }
  }
  if (p.colorGrade) {
    Object.assign(out.colorGrade.shadows, p.colorGrade.shadows);
    Object.assign(out.colorGrade.midtones, p.colorGrade.midtones);
    Object.assign(out.colorGrade.highlights, p.colorGrade.highlights);
  }
  if (p.logWheels) {
    out.logWheels.enabled = !!p.logWheels.enabled;
    for (const key of ['lift', 'gamma', 'gain'] as const) {
      Object.assign(out.logWheels[key], p.logWheels[key] ?? {});
    }
  }
  if (p.effects) Object.assign(out.effects, p.effects);
  if (p.lens) Object.assign(out.lens, p.lens);
  if (p.tonalContrast) Object.assign(out.tonalContrast, p.tonalContrast);
  if (p.gradientMap) {
    Object.assign(out.gradientMap, p.gradientMap);
    if (Array.isArray(p.gradientMap.stops) && p.gradientMap.stops.length >= 2) {
      out.gradientMap.stops = p.gradientMap.stops;
    }
  }
  if (p.blackWhite) {
    Object.assign(out.blackWhite, p.blackWhite);
    if (Array.isArray(p.blackWhite.weights) && p.blackWhite.weights.length === 6) {
      out.blackWhite.weights = p.blackWhite.weights;
    }
  }
  if (p.colorBalance) {
    for (const key of ['shadows', 'midtones', 'highlights'] as const) {
      if (Array.isArray(p.colorBalance[key]) && p.colorBalance[key]!.length === 3) {
        out.colorBalance[key] = p.colorBalance[key]!;
      }
    }
    if (typeof p.colorBalance.preserveLuminosity === 'boolean') {
      out.colorBalance.preserveLuminosity = p.colorBalance.preserveLuminosity;
    }
    out.colorBalance.enabled = !!p.colorBalance.enabled;
  }
  if (p.photoFilter) {
    const pf = p.photoFilter as Partial<PhotoFilterParams>;
    if (pf.preset && pf.preset in PHOTO_FILTER_PRESETS) out.photoFilter.preset = pf.preset;
    if (Array.isArray(pf.color) && pf.color.length === 3) {
      const cur = out.photoFilter.color;
      out.photoFilter.color = [
        clampNum(pf.color[0], 0, 255, cur[0]),
        clampNum(pf.color[1], 0, 255, cur[1]),
        clampNum(pf.color[2], 0, 255, cur[2]),
      ];
    }
    out.photoFilter.density = clampNum(pf.density, 0, 100, out.photoFilter.density);
    if (typeof pf.preserveLuminosity === 'boolean') {
      out.photoFilter.preserveLuminosity = pf.preserveLuminosity;
    }
    out.photoFilter.enabled = !!pf.enabled;
  }
  if (p.levels) {
    const lv = p.levels as Partial<LevelsParams>;
    const normalizeChannel = (dst: LevelsChannelParams, src?: Partial<LevelsChannelParams>): void => {
      if (!src) return;
      dst.inputBlack = clampNum(src.inputBlack, 0, 254, dst.inputBlack);
      dst.inputWhite = clampNum(src.inputWhite, 1, 255, dst.inputWhite);
      if (dst.inputWhite <= dst.inputBlack) dst.inputWhite = dst.inputBlack + 1;
      dst.gamma = clampNum(src.gamma, 0.1, 10, dst.gamma);
      dst.outputBlack = clampNum(src.outputBlack, 0, 255, dst.outputBlack);
      dst.outputWhite = clampNum(src.outputWhite, 0, 255, dst.outputWhite);
    };
    normalizeChannel(out.levels, lv);
    for (const key of ['red', 'green', 'blue'] as const) normalizeChannel(out.levels[key], lv[key]);
    if (lv.channel === 'rgb' || lv.channel === 'red' || lv.channel === 'green' || lv.channel === 'blue') {
      out.levels.channel = lv.channel;
    }
    out.levels.enabled = !!lv.enabled;
  }
  if (p.channelMixer) {
    const cm = p.channelMixer as Partial<ChannelMixerParams>;
    for (const key of ['red', 'green', 'blue'] as const) {
      const src = cm[key];
      if (!Array.isArray(src) || src.length !== 3) continue;
      const cur = out.channelMixer[key];
      out.channelMixer[key] = [
        clampNum(src[0], -200, 200, cur[0]),
        clampNum(src[1], -200, 200, cur[1]),
        clampNum(src[2], -200, 200, cur[2]),
      ];
    }
    if (Array.isArray(cm.constant) && cm.constant.length === 3) {
      const cur = out.channelMixer.constant;
      out.channelMixer.constant = [
        clampNum(cm.constant[0], -100, 100, cur[0]),
        clampNum(cm.constant[1], -100, 100, cur[1]),
        clampNum(cm.constant[2], -100, 100, cur[2]),
      ];
    }
    if (typeof cm.monochrome === 'boolean') out.channelMixer.monochrome = cm.monochrome;
    if (typeof cm.preserveLuminosity === 'boolean') {
      out.channelMixer.preserveLuminosity = cm.preserveLuminosity;
    }
    out.channelMixer.enabled = !!cm.enabled;
  }
  if (p.selectiveColor) {
    const sc = p.selectiveColor as Partial<SelectiveColorParams>;
    if (sc.method === 'absolute' || sc.method === 'relative') out.selectiveColor.method = sc.method;
    if (sc.colors) {
      for (const hue of SELECTIVE_HUES) {
        const ink = (sc.colors as Partial<SelectiveColorMap>)[hue];
        if (!ink) continue;
        const cur = out.selectiveColor.colors[hue];
        out.selectiveColor.colors[hue] = {
          c: clampNum(ink.c, -100, 100, cur.c),
          m: clampNum(ink.m, -100, 100, cur.m),
          y: clampNum(ink.y, -100, 100, cur.y),
          k: clampNum(ink.k, -100, 100, cur.k),
        };
      }
    }
    out.selectiveColor.enabled = !!sc.enabled;
  }
  if (p.softProof) {
    const sp = p.softProof as Partial<SoftProofParams>;
    if (sp.target && SOFT_PROOF_TARGETS.includes(sp.target)) out.softProof.target = sp.target;
    if (typeof sp.gamutWarning === 'boolean') out.softProof.gamutWarning = sp.gamutWarning;
    out.softProof.enabled = !!sp.enabled;
  }
  if (p.motionBlur) Object.assign(out.motionBlur, p.motionBlur);
  if (p.detail) Object.assign(out.detail, p.detail);
  if (p.glow) Object.assign(out.glow, p.glow);
  if (p.gradation) {
    const gp = p.gradation as Partial<GradationParams> & { x?: number; y?: number; w?: number; h?: number; rotation?: number };
    if (typeof gp.w === 'number') {
      // 旧版（中心 + 宽高 + 旋转）→ 线段两端
      const cx = (gp.x ?? 0.2) + gp.w / 2;
      const cy = (gp.y ?? 0.2) + (gp.h ?? 0.6) / 2;
      const th = ((gp.rotation ?? 0) * Math.PI) / 180;
      const half = gp.w / 2;
      out.gradation.x1 = cx - Math.cos(th) * half;
      out.gradation.y1 = cy - Math.sin(th) * half;
      out.gradation.x2 = cx + Math.cos(th) * half;
      out.gradation.y2 = cy + Math.sin(th) * half;
    } else {
      out.gradation.x1 = Math.min(1.5, Math.max(-0.5, gp.x1 ?? out.gradation.x1));
      out.gradation.y1 = Math.min(1.5, Math.max(-0.5, gp.y1 ?? out.gradation.y1));
      out.gradation.x2 = Math.min(1.5, Math.max(-0.5, gp.x2 ?? out.gradation.x2));
      out.gradation.y2 = Math.min(1.5, Math.max(-0.5, gp.y2 ?? out.gradation.y2));
    }
    out.gradation.enabled = !!gp.enabled;
    out.gradation.type = gp.type === 'radial' ? 'radial' : gp.type === 'brush' ? 'brush' : gp.type === 'luminance' ? 'luminance' : gp.type === 'color' ? 'color' : 'linear';
    out.gradation.exposure = gp.exposure ?? 0;
    out.gradation.temperature = gp.temperature ?? 0;
    out.gradation.tint = gp.tint ?? 0;
  }
  if (p.lut) Object.assign(out.lut, p.lut);
  if (Array.isArray(p.gradations)) {
    out.gradations = p.gradations.slice(0, MAX_GRADATIONS).map((g, i) => normalizeGradation(g, i));
  } else if (p.gradation?.enabled) {
    // 旧版只有单个 gradation：迁移为多蒙版列表第一项
    out.gradations = [normalizeGradation({ ...p.gradation, id: 'g1' }, 0)];
  }
  if (p.qualifier) Object.assign(out.qualifier, p.qualifier);
  if (p.tonemap) Object.assign(out.tonemap, p.tonemap);
  if (p.output) Object.assign(out.output, p.output);
  if (p.primary) {
    out.primary.enabled = !!p.primary.enabled;
    for (const k of ['lift', 'gamma', 'gain', 'offset'] as const) {
      Object.assign(out.primary[k], p.primary[k] ?? {});
    }
  }
  if (p.colorPad) Object.assign(out.colorPad, p.colorPad);
  if (p.blend) {
    out.blend = {
      enabled: !!p.blend.enabled,
      position: p.blend.position === 'before-lut' ? 'before-lut' : 'after-lut',
      layers: Array.isArray(p.blend.layers)
        ? p.blend.layers.slice(0, MAX_BLEND_LAYERS).map((l, i) => normalizeBlendLayer(l, i))
        : [],
    };
  }
  if (p.watermark) out.watermark = p.watermark;
  // liquify / retouch 是「带笔画」的分组，之前漏在这里 → 所有走 restoreParams 的路径
  // （撤销、重做、预设、会话恢复、打开工程）都会把它们重置成 defaultEditParams 的空笔画，
  // 表现为「撤销任意一步就把液化/修饰的全部笔画清空」。必须原样保留。
  if (p.liquify) {
    out.liquify = {
      enabled: !!p.liquify.enabled,
      amount: clampNum(p.liquify.amount, 0, 2, 1),
      // 注意保留旧字段 radius：旧工程的归一化半径由 store 的 restoreParams 换算迁移
      strokes: Array.isArray(p.liquify.strokes)
        ? p.liquify.strokes.map((s) => ({ ...s, points: [...s.points] }))
        : [],
    };
  }
  if (p.retouch) {
    out.retouch = {
      enabled: !!p.retouch.enabled,
      strokes: Array.isArray(p.retouch.strokes)
        ? p.retouch.strokes.slice(0, MAX_RETOUCH_STROKES).map((s) => ({
            kind: s.kind === 'heal' ? 'heal' : 'clone',
            points: Array.isArray(s.points) ? [...s.points] : [],
            radius: s.radius,
            hardness: s.hardness,
            opacity: s.opacity,
            dx: s.dx,
            dy: s.dy,
          }))
        : [],
    };
  }
  if (p.ai) {
    out.ai = {
      enabled: !!p.ai.enabled,
      operations: Array.isArray(p.ai.operations)
        ? p.ai.operations.map((o) => ({
            id: typeof o.id === 'string' ? o.id : createAiOperation(o.feature).id,
            feature: o.feature,
            enabled: o.enabled !== false,
            options: { ...(o.options ?? {}) },
          }))
        : [],
    };
  }
  return out;
}

/** 深拷贝参数（结构化克隆，杜绝撤销栈别名引用） */
export function cloneParams(p: EditParams): EditParams {
  const cloned: EditParams = {
    rawDevelopment: normalizeRawDevelopment(p.rawDevelopment),
    rawAdjust: normalizeRawAdjustParams(p.rawAdjust),
    raw: normalizeRawSettings(p.raw),
    geometry: { ...p.geometry },
    adjust: { ...p.adjust },
    curve: {
      master: p.curve.master.map((q) => ({ ...q })),
      red: p.curve.red.map((q) => ({ ...q })),
      green: p.curve.green.map((q) => ({ ...q })),
      blue: p.curve.blue.map((q) => ({ ...q })),
    },
    toneCurve: { ...(p.toneCurve ?? defaultToneCurve()) },
    hsl: Object.fromEntries(
      HSL_HUES.map((h) => [h, { ...p.hsl[h] }])
    ) as HslParams,
    colorWarp: {
      enabled: p.colorWarp?.enabled ?? false,
      dh: (p.colorWarp?.dh ?? defaultColorWarp().dh).slice(),
      ds: (p.colorWarp?.ds ?? defaultColorWarp().ds).slice(),
    },
    denseCurves: {
      enabled: p.denseCurves?.enabled ?? false,
      hueVsHue: {
        points: (p.denseCurves?.hueVsHue.points ?? defaultDenseCurves().hueVsHue.points).map((q) => ({ ...q })),
      },
      hueVsSat: {
        points: (p.denseCurves?.hueVsSat.points ?? defaultDenseCurves().hueVsSat.points).map((q) => ({ ...q })),
      },
      hueVsLum: {
        points: (p.denseCurves?.hueVsLum.points ?? defaultDenseCurves().hueVsLum.points).map((q) => ({ ...q })),
      },
      lumVsSat: {
        points: (p.denseCurves?.lumVsSat.points ?? defaultDenseCurves().lumVsSat.points).map((q) => ({ ...q })),
      },
      satVsSat: {
        points: (p.denseCurves?.satVsSat.points ?? defaultDenseCurves().satVsSat.points).map((q) => ({ ...q })),
      },
    },
    colorGrade: {
      shadows: { ...p.colorGrade.shadows },
      midtones: { ...p.colorGrade.midtones },
      highlights: { ...p.colorGrade.highlights },
    },
    logWheels: {
      enabled: p.logWheels.enabled,
      lift: { ...p.logWheels.lift },
      gamma: { ...p.logWheels.gamma },
      gain: { ...p.logWheels.gain },
    },
    effects: { ...p.effects },
    lens: { ...(p.lens ?? defaultLensParams()) },
    tonalContrast: { ...(p.tonalContrast ?? defaultTonalContrastParams()) },
    gradientMap: {
      ...defaultGradientMapParams(),
      ...(p.gradientMap ?? {}),
      stops: (p.gradientMap?.stops ?? defaultGradientMapParams().stops).map((s) => ({ ...s })),
    },
    blackWhite: {
      ...defaultBlackWhiteParams(),
      ...(p.blackWhite ?? {}),
      weights: (p.blackWhite?.weights ?? defaultBlackWhiteParams().weights).slice(),
    },
    colorBalance: {
      ...defaultColorBalanceParams(),
      ...(p.colorBalance ?? {}),
      shadows: (p.colorBalance?.shadows ?? [0, 0, 0]).slice(),
      midtones: (p.colorBalance?.midtones ?? [0, 0, 0]).slice(),
      highlights: (p.colorBalance?.highlights ?? [0, 0, 0]).slice(),
    },
    photoFilter: {
      ...defaultPhotoFilterParams(),
      ...(p.photoFilter ?? {}),
      color: (p.photoFilter?.color ?? defaultPhotoFilterParams().color).slice() as [number, number, number],
    },
    levels: {
      ...defaultLevelsParams(),
      ...(p.levels ?? {}),
      red: { ...defaultLevelsChannelParams(), ...(p.levels?.red ?? {}) },
      green: { ...defaultLevelsChannelParams(), ...(p.levels?.green ?? {}) },
      blue: { ...defaultLevelsChannelParams(), ...(p.levels?.blue ?? {}) },
    },
    channelMixer: {
      ...defaultChannelMixerParams(),
      ...(p.channelMixer ?? {}),
      red: (p.channelMixer?.red ?? defaultChannelMixerParams().red).slice() as [number, number, number],
      green: (p.channelMixer?.green ?? defaultChannelMixerParams().green).slice() as [number, number, number],
      blue: (p.channelMixer?.blue ?? defaultChannelMixerParams().blue).slice() as [number, number, number],
      constant: (p.channelMixer?.constant ?? defaultChannelMixerParams().constant).slice() as [
        number,
        number,
        number,
      ],
    },
    selectiveColor: {
      ...defaultSelectiveColorParams(),
      ...(p.selectiveColor ?? {}),
      colors: (() => {
        const base = defaultSelectiveColorParams().colors;
        const src = p.selectiveColor?.colors;
        if (!src) return base;
        const out = { ...base };
        for (const hue of SELECTIVE_HUES) {
          if (src[hue]) out[hue] = { ...base[hue], ...src[hue] };
        }
        return out;
      })(),
    },
    softProof: { ...defaultSoftProofParams(), ...(p.softProof ?? {}) },
    motionBlur: { ...(p.motionBlur ?? defaultMotionBlurParams()) },
    detail: { ...(p.detail ?? defaultDetailParams()) },
    glow: { ...(p.glow ?? defaultGlowParams()) },
    relight: { ...(p.relight ?? defaultRelightParams()) },
    faceRefine: { ...(p.faceRefine ?? defaultFaceRefineParams()) },
    liquify: {
      enabled: p.liquify?.enabled ?? false,
      amount: p.liquify?.amount ?? 1,
      strokes: Array.isArray(p.liquify?.strokes)
        ? p.liquify!.strokes.map((s) => ({ ...s, points: [...s.points] }))
        : [],
    },
    retouch: {
      enabled: p.retouch?.enabled ?? false,
      strokes: Array.isArray(p.retouch?.strokes)
        ? p.retouch!.strokes.slice(0, MAX_RETOUCH_STROKES).map((s) => ({
            kind: s.kind === 'heal' ? 'heal' : 'clone',
            points: Array.isArray(s.points) ? [...s.points] : [],
            radius: s.radius,
            hardness: s.hardness,
            opacity: s.opacity,
            dx: s.dx,
            dy: s.dy,
          }))
        : [],
    },
    gradation: { ...p.gradation, strokes: cloneStrokes(p.gradation.strokes) },
    gradations: Array.isArray(p.gradations)
      ? p.gradations.map((g) => ({ ...g, strokes: cloneStrokes(g.strokes) }))
      : [],
    qualifier: { ...defaultEditParams.qualifier, ...(p.qualifier ?? {}) },
    tonemap: { ...defaultEditParams.tonemap, ...(p.tonemap ?? {}) },
    output: { ...defaultEditParams.output, ...(p.output ?? {}) },
    primary: {
      enabled: p.primary?.enabled ?? false,
      lift: { ...(p.primary?.lift ?? { r: 0, g: 0, b: 0 }) },
      gamma: { ...(p.primary?.gamma ?? { r: 0, g: 0, b: 0 }) },
      gain: { ...(p.primary?.gain ?? { r: 0, g: 0, b: 0 }) },
      offset: { ...(p.primary?.offset ?? { r: 0, g: 0, b: 0 }) },
    },
    colorPad: { ...defaultEditParams.colorPad, ...(p.colorPad ?? {}) },
    lut: { ...p.lut },
  };
  if (p.blend) {
    cloned.blend = {
      enabled: p.blend.enabled,
      position: p.blend.position,
      layers: p.blend.layers.map((l) => ({ ...l })),
    };
  }
  if (p.watermark) {
    cloned.watermark = {
      enabled: p.watermark.enabled,
      cwmState: p.watermark.cwmState ? JSON.parse(JSON.stringify(p.watermark.cwmState)) : null,
      cwmMeta: p.watermark.cwmMeta ? JSON.parse(JSON.stringify(p.watermark.cwmMeta)) : null,
    };
  }
  if (p.ai) {
    cloned.ai = {
      enabled: p.ai.enabled,
      operations: p.ai.operations.map((o) => ({
        id: o.id,
        feature: o.feature,
        enabled: o.enabled,
        options: { ...(o.options ?? {}) },
      })),
    };
  }
  return cloned;
}

// ---------------- 调色预设（v0.3.0）：整套颜色参数的保存 / 应用 ----------------
/** 预设覆盖的颜色分组（不含几何与水印；应用时经 ensureParams 补齐兼容） */
export interface PresetColorParams {
  adjust: AdjustParams;
  curve: CurveParams;
  toneCurve: ToneCurveParams;
  hsl: HslParams;
  colorGrade: ColorGradeParams;
  logWheels: LogWheelsParams;
  effects: EffectsParams;
  qualifier: QualifierParams;
  tonemap: ToneRollParams;
  colorPad: ColorPadParams;
  lut: LutParams;
}

/** 从当前参数中摘出预设所需的颜色分组（深拷贝） */
export function pickPresetParams(p: EditParams): PresetColorParams {
  const c = cloneParams(p);
  return {
    adjust: c.adjust,
    curve: c.curve,
    toneCurve: c.toneCurve,
    hsl: c.hsl,
    colorGrade: c.colorGrade,
    logWheels: c.logWheels,
    effects: c.effects,
    qualifier: c.qualifier,
    tonemap: c.tonemap,
    colorPad: c.colorPad,
    lut: c.lut,
  };
}
