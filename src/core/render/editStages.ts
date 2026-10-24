// 渲染管线装配：预览（EditorCanvas）与导出（exportWorker）共用同一套 Stage 与顺序，
// 保证「所见即所得」。调色组内部顺序固定（有依赖关系）；多重叠加 blend 可置于 LUT 前/后；
// camera-watermark 水印不在 GL 管线内，导出时在主线程作为最后一步离屏合成。
import { GeometryStage } from './stages/GeometryStage';
import { AiStage } from './stages/AiStage';
import { LiquifyStage } from './stages/LiquifyStage';
import { RetouchStage } from './stages/RetouchStage';
import { LensStage } from './stages/LensStage';
import { AdjustStage } from './stages/AdjustStage';
import { PrimaryStage } from './stages/PrimaryStage';
import { CurveStage } from './stages/CurveStage';
import { HslStage } from './stages/HslStage';
import { ColorWarpStage } from './stages/ColorWarpStage';
import { ColorGradeStage } from './stages/ColorGradeStage';
import { LogWheelsStage } from './stages/LogWheelsStage';
import { QualifierStage } from './stages/QualifierStage';
import { GradationStage } from './stages/GradationStage';
import { TonalContrastStage } from './stages/TonalContrastStage';
import { ColorBalanceStage } from './stages/ColorBalanceStage';
import { PhotoFilterStage } from './stages/PhotoFilterStage';
import { LevelsStage } from './stages/LevelsStage';
import { ChannelMixerStage } from './stages/ChannelMixerStage';
import { SelectiveColorStage } from './stages/SelectiveColorStage';
import { BlackWhiteStage } from './stages/BlackWhiteStage';
import { GradientMapStage } from './stages/GradientMapStage';
import { MotionBlurStage } from './stages/MotionBlurStage';
import { EffectsStage } from './stages/EffectsStage';
import { DetailStage } from './stages/DetailStage';
import { RelightStage } from './stages/RelightStage';
import { FaceRefineStage } from './stages/FaceRefineStage';
import { GlowStage } from './stages/GlowStage';
import { ColorPadStage } from './stages/ColorPadStage';
import { LutStage } from './stages/LutStage';
import { ToneRollStage } from './stages/ToneRollStage';
import { OutputStage } from './stages/OutputStage';
import { BlendStage } from './stages/BlendStage';
import type { AiMaskProvider } from './stages/GradationStage';
import type { RenderStage } from './RenderStage';

export interface EditStageBundle {
  geometry: GeometryStage;
  ai: AiStage;
  retouch: RetouchStage;
  lens: LensStage;
  adjust: AdjustStage;
  primary: PrimaryStage;
  curve: CurveStage;
  hsl: HslStage;
  colorWarp: ColorWarpStage;
  colorGrade: ColorGradeStage;
  logWheels: LogWheelsStage;
  qualifier: QualifierStage;
  gradation: GradationStage;
  tonalContrast: TonalContrastStage;
  colorBalance: ColorBalanceStage;
  photoFilter: PhotoFilterStage;
  levels: LevelsStage;
  channelMixer: ChannelMixerStage;
  selectiveColor: SelectiveColorStage;
  blackWhite: BlackWhiteStage;
  gradientMap: GradientMapStage;
  motionBlur: MotionBlurStage;
  effects: EffectsStage;
  detail: DetailStage;
  relight: RelightStage;
  faceRefine: FaceRefineStage;
  colorPad: ColorPadStage;
  lut: LutStage;
  glow: GlowStage;
  blend: BlendStage;
  tonemap: ToneRollStage;
  output: OutputStage;
  /** 默认顺序（blend 在 LUT 之后） */
  readonly ordered: RenderStage[];
  /** 按叠加层相对 LUT 的位置组装管线 */
  orderedFor(position: 'before-lut' | 'after-lut'): RenderStage[];
  /** AI 之后子管线：几何与像素 AI 已在输入位图上应用，从基础调色开始（导出两阶段用） */
  orderedPostAi(position: 'before-lut' | 'after-lut'): RenderStage[];
  dispose(): void;
}

export function createEditStageBundle(getAiMask?: AiMaskProvider): EditStageBundle {
  const geometry = new GeometryStage();
  const ai = new AiStage();
  const liquify = new LiquifyStage();
  const retouch = new RetouchStage();
  const lens = new LensStage();
  const adjust = new AdjustStage();
  const primary = new PrimaryStage();
  const curve = new CurveStage();
  const hsl = new HslStage();
  const colorWarp = new ColorWarpStage();
  const colorGrade = new ColorGradeStage();
  const logWheels = new LogWheelsStage();
  const qualifier = new QualifierStage();
  const gradation = new GradationStage(getAiMask);
  const tonalContrast = new TonalContrastStage();
  const colorBalance = new ColorBalanceStage();
  const blackWhite = new BlackWhiteStage();
  const photoFilter = new PhotoFilterStage();
  const levels = new LevelsStage();
  const channelMixer = new ChannelMixerStage();
  const selectiveColor = new SelectiveColorStage();
  const gradientMap = new GradientMapStage();
  const motionBlur = new MotionBlurStage();
  const effects = new EffectsStage();
  const detail = new DetailStage();
  const relight = new RelightStage(getAiMask);
  const faceRefine = new FaceRefineStage(getAiMask);
  const colorPad = new ColorPadStage();
  const lut = new LutStage();
  const glow = new GlowStage();
  const blend = new BlendStage();
  const tonemap = new ToneRollStage();
  const output = new OutputStage();

  // 调色组（顺序固定，存在色彩依赖）
  const colorStages: RenderStage[] = [
    geometry,
    ai,
    // 液化紧跟几何之后：它作用在「裁剪/旋转后的画布」上，且必须在调色之前，
    // 这样位移场坐标与用户画布上看到的完全一致（用户拖动时的所见即所得）。
    liquify,
    // 修饰（图章/污点修复）同处该位置：它同样按归一化画布坐标工作，
    // 且必须在调色之前，保证「取样自的画面」与用户看到的一致。
    retouch,
    lens,
    adjust,
    primary,
    // 色阶紧跟一级校色：先定黑白场与中间调，后续曲线与分级都在这个基础上走
    levels,
    curve,
    hsl,
    colorWarp,
    colorGrade,
    logWheels,
    qualifier,
    gradation,
    tonalContrast,
    colorBalance,
    blackWhite,
    // 经典三件套：通道混合（含单色黑白）、可选颜色、照片滤镜，都作用在已定调的画面上
    channelMixer,
    selectiveColor,
    photoFilter,
    gradientMap,
    effects,
    motionBlur,
    detail,
    relight,
    faceRefine,
  ];

  const compose = (position: 'before-lut' | 'after-lut'): RenderStage[] => [
    ...colorStages,
    ...(position === 'before-lut' ? [blend] : []),
    colorPad,
    lut,
    glow,
    tonemap,
    ...(position === 'after-lut' ? [blend] : []),
    output,
  ];

  // 导出两阶段：几何 + 原生像素 AI 已在主进程位图上完成，子管线从基础调色开始
  const postAiColorStages = colorStages.slice(2);
  const composePostAi = (position: 'before-lut' | 'after-lut'): RenderStage[] => [
    ...postAiColorStages,
    ...(position === 'before-lut' ? [blend] : []),
    colorPad,
    lut,
    glow,
    tonemap,
    ...(position === 'after-lut' ? [blend] : []),
    output,
  ];

  return {
    geometry,
    ai,
    retouch,
    lens,
    adjust,
    primary,
    // 色阶紧跟一级校色：先定黑白场与中间调，后续曲线与分级都在这个基础上走
    levels,
    curve,
    hsl,
    colorWarp,
    colorGrade,
    logWheels,
    qualifier,
    gradation,
    tonalContrast,
    colorBalance,
    blackWhite,
    // 经典三件套：通道混合（含单色黑白）、可选颜色、照片滤镜，都作用在已定调的画面上
    channelMixer,
    selectiveColor,
    photoFilter,
    gradientMap,
    effects,
    motionBlur,
    detail,
    relight,
    faceRefine,
    colorPad,
    lut,
    glow,
    blend,
    tonemap,
    output,
    get ordered() {
      return compose('after-lut');
    },
    orderedFor: compose,
    orderedPostAi: composePostAi,
    dispose() {
      geometry.destroy();
      ai.destroy();
      // 液化也要释放：它不在返回对象的字段里（没有对外暴露），但持有 program /
      // VAO / VBO / FBO。dispose 在导出 worker 里是**每次导出都跑**的，漏掉它
      // 就是每张图泄漏一套 GL 资源（批量导出时累积）。
      liquify.destroy();
      retouch.destroy();
      lens.destroy();
      adjust.destroy();
      primary.destroy();
      curve.destroy();
      hsl.destroy();
      colorWarp.destroy();
      colorGrade.destroy();
      logWheels.destroy();
      qualifier.destroy();
      gradation.destroy();
      tonalContrast.destroy();
      colorBalance.destroy();
      blackWhite.destroy();
      channelMixer.destroy();
      selectiveColor.destroy();
      photoFilter.destroy();
      gradientMap.destroy();
      effects.destroy();
      motionBlur.destroy();
      detail.destroy();
      relight.destroy();
      faceRefine.destroy();
      colorPad.destroy();
      lut.destroy();
      glow.destroy();
      blend.destroy();
      tonemap.destroy();
      output.destroy();
    },
  };
}
