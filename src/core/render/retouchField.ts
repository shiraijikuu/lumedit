// 修饰工具（仿制图章 / 污点修复）的「场」构建。
//
// 与液化同一范式：渲染不改动像素，而是把笔画列表在 CPU 上栅格化成一张场纹理，
// 着色器按场采样源图。好处：
//   - 每笔可单独撤销（笔画列表即真相）
//   - 工程文件可完整还原
//   - 导出与预览走同一条代码路径
//
// 坐标约定（务必与 liquifyWarp.ts 一致）：
//   - 笔画点来自 UI：归一化 0..1，x 向右、y 向下
//   - 数组按「纹理坐标」排布：第 0 行 = v=0 = 画面底部
//   ⇒ 写入数组时 y 必须翻转一次：row = (1 - y) * gh
//   ⇒ 竖直方向的取样偏移同理取反：duv.y = -dy（UI 向下为正）
//
// 半径语义统一为「相对画布长边」的比例：网格 gw/gh 与 width/height 等比，
// 因此 rCells = radius * max(gw,gh) 在网格里仍是正圆，不受画幅比例影响。

import type { RetouchStroke } from '@/types/EditParams';

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

/** 按长边上限求网格尺寸（与 LiquifyStage 同一算法，保证坐标一致） */
export function retouchGrid(
  width: number,
  height: number,
  maxLong: number
): { gw: number; gh: number } {
  const long = Math.max(width, height) || 1;
  const k = Math.min(1, maxLong / long);
  return {
    gw: Math.max(8, Math.round(width * k)),
    gh: Math.max(8, Math.round(height * k)),
  };
}

/** 笔画点 → 网格列（x 不翻转） */
function toGX(x: number, gw: number): number {
  return x * gw;
}
/** 笔画点 → 网格行（y 翻转：UI 向下 → 纹理向上） */
function toGY(y: number, gh: number): number {
  return (1 - y) * gh;
}

/**
 * 沿折线盖一枚软边圆刷，写入单通道覆盖图（同一笔内取 max，避免路径重叠处变硬）。
 *
 * @param out 长度 gw*gh 的覆盖缓冲（调用前由调用方清零）
 */
function stampPath(
  out: Float32Array,
  gw: number,
  gh: number,
  pts: number[],
  rCells: number,
  hardness: number
): void {
  const n = pts.length >> 1;
  if (n === 0) return;
  const r = Math.max(0.75, rCells);
  // 硬度：内圈恒 1，外圈 (1-hardness) 为羽化宽度；全硬时留一丝渐变避免锯齿
  const inner = Math.min(0.98, Math.max(0, hardness));
  const invFeather = 1 / Math.max(1e-4, 1 - inner);
  // 步进取 0.3r：足够密（相邻圆盘重叠 ~70%），又不至于每格一戳
  const step = Math.max(0.4, r * 0.3);

  for (let i = 0; i < n; i++) {
    const ax = toGX(pts[i * 2], gw);
    const ay = toGY(pts[i * 2 + 1], gh);
    const bi = Math.min(i + 1, n - 1);
    const bx = toGX(pts[bi * 2], gw);
    const by = toGY(pts[bi * 2 + 1], gh);
    const segLen = Math.hypot(bx - ax, by - ay);
    const steps = Math.max(1, Math.ceil(segLen / step));
    for (let s = 0; s <= steps; s++) {
      const t = s / steps;
      stampDisk(out, gw, gh, ax + (bx - ax) * t, ay + (by - ay) * t, r, inner, invFeather);
    }
  }
}

function stampDisk(
  out: Float32Array,
  gw: number,
  gh: number,
  cx: number,
  cy: number,
  r: number,
  inner: number,
  invFeather: number
): void {
  const x0 = Math.max(0, Math.floor(cx - r));
  const x1 = Math.min(gw - 1, Math.ceil(cx + r));
  const y0 = Math.max(0, Math.floor(cy - r));
  const y1 = Math.min(gh - 1, Math.ceil(cy + r));
  for (let y = y0; y <= y1; y++) {
    const dy = (y + 0.5 - cy) / r;
    const row = y * gw;
    for (let x = x0; x <= x1; x++) {
      const dx = (x + 0.5 - cx) / r;
      const d = Math.sqrt(dx * dx + dy * dy);
      if (d >= 1) continue;
      let a: number;
      if (d <= inner) a = 1;
      else {
        const t = clamp01((1 - d) * invFeather);
        a = t * t * (3 - 2 * t);
      }
      const i = row + x;
      if (a > out[i]) out[i] = a;
    }
  }
}

export interface StrokeCoverage {
  /** 长度 gw*gh 的覆盖图（0..1） */
  cov: Float32Array;
  /** 覆盖区域的包围盒（网格坐标，已裁剪到界内）；无覆盖时 x0 > x1 */
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/**
 * 单笔画栅格化（污点修复按笔独立处理，需要各自的覆盖图与包围盒）。
 * out 可传入复用缓冲，避免逐笔分配（搜索网格上每帧都会跑一遍）。
 */
export function rasterizeStroke(
  gw: number,
  gh: number,
  st: RetouchStroke,
  out?: Float32Array
): StrokeCoverage {
  const cov = out && out.length >= gw * gh ? out : new Float32Array(gw * gh);
  cov.fill(0);
  const r = Math.max(0.75, st.radius * Math.max(gw, gh));
  stampPath(cov, gw, gh, st.points, r, st.hardness);
  // 包围盒按「点 ± 半径」解析求出，比全图扫描快
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (let i = 0; i + 1 < st.points.length; i += 2) {
    const x = toGX(st.points[i], gw);
    const y = toGY(st.points[i + 1], gh);
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  if (!Number.isFinite(minX)) return { cov, x0: 1, y0: 1, x1: 0, y1: 0 };
  return {
    cov,
    x0: Math.max(0, Math.floor(minX - r)),
    y0: Math.max(0, Math.floor(minY - r)),
    x1: Math.min(gw - 1, Math.ceil(maxX + r)),
    y1: Math.min(gh - 1, Math.ceil(maxY + r)),
  };
}

/**
 * 仿制图章场：RGBA 浮点，r=du、g=dv（uv 空间的取样偏移，未预乘）、b 保留、a=覆盖度。
 *
 * 多笔按绘制顺序合成：覆盖度用 over（a + a0*(1-a)），
 * 位移用同权重加权（w0 = a0*(1-a)），权重和为 1，故结果仍是「未预乘」的真实位移，
 * 着色器里直接 `uv + f.rg` 即可，无需除以覆盖度。
 */
export function buildCloneField(
  strokes: RetouchStroke[],
  gw: number,
  gh: number,
  scratch?: Float32Array
): Float32Array {
  const out = new Float32Array(gw * gh * 4);
  const cov = scratch && scratch.length >= gw * gh ? scratch : new Float32Array(gw * gh);
  const long = Math.max(gw, gh);

  for (const st of strokes) {
    if (st.kind !== 'clone' || st.points.length < 2) continue;
    cov.fill(0);
    stampPath(cov, gw, gh, st.points, st.radius * long, st.hardness);
    const op = clamp01(st.opacity);
    const dx = st.dx;
    // UI 的 dy 向下为正，uv 的 v 向上为正，故取反
    const dv = -st.dy;
    for (let i = 0, p = 0; i < cov.length; i++, p += 4) {
      const a = cov[i] * op;
      if (a <= 0) continue;
      const a0 = out[p + 3];
      const w0 = a0 * (1 - a);
      const a1 = a + w0;
      if (a1 <= 1e-6) continue;
      out[p] = (out[p] * w0 + dx * a) / a1;
      out[p + 1] = (out[p + 1] * w0 + dv * a) / a1;
      out[p + 3] = a1;
    }
  }
  return out;
}

/** 污点修复掩码：单通道覆盖度（0..255），多笔取 over 叠加 */
export function buildHealMask(strokes: RetouchStroke[], gw: number, gh: number): Uint8Array {
  const out = new Uint8Array(gw * gh);
  const cov = new Float32Array(gw * gh);
  const long = Math.max(gw, gh);
  for (const st of strokes) {
    if (st.kind !== 'heal' || st.points.length < 2) continue;
    cov.fill(0);
    stampPath(cov, gw, gh, st.points, st.radius * long, st.hardness);
    for (let i = 0; i < cov.length; i++) {
      const a = cov[i];
      if (a <= 0) continue;
      const a0 = out[i] / 255;
      const a1 = a + a0 * (1 - a);
      out[i] = Math.round(Math.min(1, a1) * 255);
    }
  }
  return out;
}

/**
 * 笔画列表指纹：拖动中每加一个点都会变，用于缓存判定。
 * 只取首尾与两个中点做采样，避免长笔画每帧拼大字符串。
 */
export function retouchSignature(strokes: RetouchStroke[]): string {
  let s = `${strokes.length}`;
  for (const st of strokes) {
    s += `;${st.kind},${st.radius.toFixed(4)},${st.hardness.toFixed(3)},${st.opacity.toFixed(3)},${st.dx.toFixed(5)},${st.dy.toFixed(5)},${st.points.length}`;
    const n = st.points.length;
    const picks = [0, Math.max(0, (n >> 2) << 1), Math.max(0, (n >> 1) & ~1), Math.max(0, n - 2)];
    for (const i of picks) {
      s += `,${st.points[i]?.toFixed(5) ?? ''},${st.points[i + 1]?.toFixed(5) ?? ''}`;
    }
  }
  return s;
}
