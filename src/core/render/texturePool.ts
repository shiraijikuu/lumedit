// 纹理池：Stage 输出目标（FBO 颜色附件）按「尺寸 × 格式」分桶复用，
// 避免拖一次滑块就反复 texImage2D 全分辨率纹理（RGBA8 ≈16MB/张、RGBA16F ≈32MB/张）。
// 仅池自己 acquire 出来的纹理会被回收；管线传入的外来纹理 release 时直接删除。
import type { RenderContext } from './RenderStage';
import { createTargetTexture, type TargetFormat } from './gpuUtils';

const MAX_FREE_PER_BUCKET = 3;

/** 目标格式每像素字节数（仅用于显存占用核算，不参与渲染） */
const BYTES_PER_PX: Record<TargetFormat, number> = { rgba8: 4, rgba16f: 8 };

function bucketKey(width: number, height: number, format: TargetFormat): string {
  return `${width}x${height}@${format}`;
}

export class TexturePool {
  private free = new Map<string, WebGLTexture[]>();
  private owned = new Set<WebGLTexture>();
  /** Allocation identity prevents a float handle entering an RGBA8 bucket. */
  private allocation = new WeakMap<WebGLTexture, string>();
  private available = new WeakSet<WebGLTexture>();
  /** 每张自有纹理的字节数，用于显存峰值核算与回归断言 */
  private size = new Map<WebGLTexture, number>();
  /** 历史峰值（自上次 resetPeak 起），单位字节 */
  private peak = 0;
  /**
   * 每桶保留的空闲纹理数。放大到高清级时中间纹理动辄上百 MB，
   * 由渲染器下调到 1，避免多张全分辨率纹理同时驻留撑爆显存。
   */
  private maxFree = MAX_FREE_PER_BUCKET;

  /** 调整空闲桶上限（同时立即裁剪超出的部分） */
  setMaxFree(n: number): void {
    const next = Math.max(1, Math.floor(n));
    if (next === this.maxFree) return;
    this.maxFree = next;
    this.trimFree();
  }
  /** 当前拥有的纹理总数（含空闲桶内待复用），与历史语义保持一致 */
  get liveCount(): number {
    return this.owned.size;
  }
  /** 当前自有纹理占用的显存字节数（借出中 + 空闲桶内） */
  get liveBytes(): number {
    let n = 0;
    for (const b of this.size.values()) n += b;
    return n;
  }
  /** 自上次 resetPeak 以来的峰值显存字节数 */
  get peakBytes(): number {
    return this.peak;
  }
  /** 重置峰值统计（换图 / 切换高清级别后重新观察） */
  resetPeak(): void {
    this.peak = this.liveBytes;
  }

  constructor(private gl: WebGL2RenderingContext) {}

  private note(): void {
    const n = this.liveBytes;
    if (n > this.peak) this.peak = n;
  }

  private forget(tex: WebGLTexture): void {
    this.size.delete(tex);
    this.owned.delete(tex);
    this.gl.deleteTexture(tex);
  }

  /** 借一块指定尺寸/格式的可渲染纹理（优先取空闲桶，否则新建并记录所有权） */
  acquire(width: number, height: number, format: TargetFormat = 'rgba8'): WebGLTexture {
    const key = bucketKey(width, height, format);
    const bucket = this.free.get(key);
    if (bucket && bucket.length > 0) {
      const tex = bucket.pop()!;
      this.available.delete(tex);
      return tex;
    }
    const tex = createTargetTexture(this.gl, width, height, format);
    this.owned.add(tex);
    this.allocation.set(tex, key);
    this.size.set(tex, width * height * BYTES_PER_PX[format]);
    this.note();
    return tex;
  }

  /** 归还：自有纹理回收到对应桶（桶超上限则删除），外来纹理直接删除 */
  release(texture: WebGLTexture, width: number, height: number, format: TargetFormat = 'rgba8'): void {
    if (!this.owned.has(texture)) {
      this.gl.deleteTexture(texture);
      return;
    }
    const key = bucketKey(width, height, format);
    if (this.allocation.get(texture) !== key) throw new Error('TexturePool release dimensions/format mismatch');
    if (this.available.has(texture)) throw new Error('TexturePool texture already released');
    const bucket = this.free.get(key) ?? [];
    if (bucket.length >= this.maxFree) {
      this.forget(texture);
      return;
    }
    bucket.push(texture);
    this.available.add(texture);
    this.free.set(key, bucket);
  }

  get freeCount(): number {
    let n = 0;
    for (const b of this.free.values()) n += b.length;
    return n;
  }

  owns(texture: WebGLTexture): boolean {
    return this.owned.has(texture);
  }

  /** 清空所有空闲桶内待复用纹理（不影响已借出、正在使用的纹理） */
  trimFree(): void {
    for (const bucket of this.free.values()) {
      for (const t of bucket) {
        this.forget(t);
      }
    }
    this.free.clear();
  }

  /** 上下文丢失/切换图片时清空全部池纹理（含被借出、空闲桶内的所有自有纹理） */
  dispose(): void {
    for (const t of this.owned) this.gl.deleteTexture(t);
    this.owned.clear();
    this.allocation = new WeakMap();
    this.available = new WeakSet();
    this.free.clear();
    this.size.clear();
    this.peak = 0;
  }
}

/** Stage 统一入口：按 RenderContext 决定的目标格式借纹理（无池时即时新建） */
export function acquireTarget(
  ctx: RenderContext,
  width: number,
  height: number
): WebGLTexture {
  const format = ctx.targetFormat ?? 'rgba8';
  if (ctx.pool) return ctx.pool.acquire(width, height, format);
  return createTargetTexture(ctx.gl, width, height, format);
}

/** Stage 统一出口：按 RenderContext 的目标格式归还（外来纹理会被直接删除） */
export function releaseTarget(
  ctx: RenderContext,
  texture: WebGLTexture,
  width: number,
  height: number
): void {
  const format = ctx.targetFormat ?? 'rgba8';
  if (ctx.pool) {
    ctx.pool.release(texture, width, height, format);
  } else {
    ctx.gl.deleteTexture(texture);
  }
}
