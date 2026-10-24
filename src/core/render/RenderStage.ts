import type { TargetFormat } from './gpuUtils';
import type { RawRenderMode, RawRenderReason } from './gpuCapabilities';
import type { TexturePool } from './texturePool';
import type { EditParams } from '@/types/EditParams';

export type RenderContext = {
  gl: WebGL2RenderingContext;
  width: number;
  height: number;
  pool?: TexturePool;
  /**
   * 中间渲染目标格式。能力探测后由渲染器/导出 Worker 决定：
   * - 'rgba8'   ：不支持浮点颜色缓冲时回退（旧行为）
   * - 'rgba16f' ：半浮点中间纹理，消除多级串联的量化色带，且能在 Stage 间保留 >1 的高光
   * Legacy input is RGBA8; RAW uses linear RGBA16F with rawLinearInput=true.
   * 缺省按 rgba8，保证旧调用点零改动。
   */
  targetFormat?: TargetFormat;
  /** Explicit shared capability decision for the current RAW source. */
  rawRenderMode?: RawRenderMode;
  rawRenderReason?: RawRenderReason;
  /** The input is linear Rec.2020 binary16; pipeline adapts it once to extended sRGB. */
  rawLinearInput?: boolean;
  /**
   * 这次渲染的用途。**只影响显示的变换（软打样、色域警告）必须据此跳过导出**，
   * 否则会把「模拟打印效果」写进成品文件。缺省按 'export' 处理，即最保守、不做显示侧变换。
   */
  purpose?: 'preview' | 'export';
};

export interface RenderStage {
  readonly name: string;
  /**
   * 执行渲染阶段
   * MVP 规则：固定返回新 WebGLTexture，旧纹理由 RenderPipeline 统一销毁
   * 注意：不要销毁 input 纹理
   */
  execute(
    input: WebGLTexture,
    params: EditParams,
    context: RenderContext
  ): WebGLTexture;

  destroy(): void;
}
