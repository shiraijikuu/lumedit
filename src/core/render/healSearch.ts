// 污点修复的「补丁搜索」。
//
// 思路：不生成像素，只为一个缺陷区域挑一个「从哪儿搬」的偏移，
// 之后由 RetouchStage 用与仿制图章完全相同的着色器按全分辨率取样 —— 内容不降质。
//
// 为什么这样拆：
//   - 生成式填充要么依赖模型（basic 档没有 onnxruntime-node），
//     要么在 GPU 上做扩散迭代（收敛慢、大区域只能糊成一片）
//   - 「从周边挑一块最像的补丁搬过来」是 Photoshop 污点修复画笔的经典做法，
//     在皮肤、天空、墙面这类连续区域上效果与生成式几乎无差，且完全确定性
//   - CPU 只负责挑选，工作量与缺陷面积成正比，与图片分辨率无关
//
// 评分：比较「缺陷外圈」与「候选补丁外圈」的 RGB 差异（结构项），
// 再叠加两者均值色差（色调项，权重更高）—— 这样选中的补丁既纹理接近，
// 也不会带来明显的明暗/色偏跳变，无需再做色调补偿。

import type { RetouchStroke } from '@/types/EditParams';
import { rasterizeStroke } from './retouchField';

/** 补丁搜索网格长边上限（只需要判断结构，384 足够，回读也快） */
export const HEAL_SEARCH_MAX = 384;

/**
 * 单笔半径上限（占长边比例）：污点修复服务于小瑕疵，过大既慢又容易选错补丁。
 * RetouchStage 合成笔画时用同一个上限，避免「搜索用小半径、落笔用大半径」的不一致。
 */
export const HEAL_MAX_RADIUS = 0.06;
const MAX_RADIUS_RATIO = HEAL_MAX_RADIUS;

const RING_DIRS = 16;
/** 候选中心与缺陷中心的距离（单位：笔刷半径）。必须 >2 才可能不与自身重叠 */
const RING_DISTS = [2.15, 2.7, 3.4, 4.2];
const MAX_RING_SAMPLES = 512;
/** 色调项权重：色差比纹理差更刺眼，给更高权重 */
const TONE_WEIGHT = 2;

export interface HealOffset {
  /** UI 归一化取样偏移（x 向右为正 / y 向下为正） */
  dx: number;
  dy: number;
}

const INF = 1e30;

/** 源盘内抽样点（单位圆内）：中心 + 内圈 8 点 + 外圈 8 点，用于排除「取样区压到缺陷」的候选 */
const PROBE: Array<[number, number]> = (() => {
  const p: Array<[number, number]> = [[0, 0]];
  for (let a = 0; a < 8; a++) {
    const th = (a * Math.PI) / 4;
    p.push([Math.cos(th) * 0.62, Math.sin(th) * 0.62]);
  }
  for (let a = 0; a < 8; a++) {
    const th = (a * Math.PI) / 4 + Math.PI / 8;
    p.push([Math.cos(th) * 0.92, Math.sin(th) * 0.92]);
  }
  return p;
})();

const tmp = new Float32Array(4);

/** 双线性取样（连续坐标，格心为 (i+0.5, j+0.5)） */
function sampleBilinear(
  src: Uint8Array,
  sw: number,
  sh: number,
  x: number,
  y: number,
  out: Float32Array
): void {
  const fx = x - 0.5;
  const fy = y - 0.5;
  let i0 = Math.floor(fx);
  let j0 = Math.floor(fy);
  const tx = fx - i0;
  const ty = fy - j0;
  const i1 = Math.min(sw - 1, Math.max(0, i0 + 1));
  const j1 = Math.min(sh - 1, Math.max(0, j0 + 1));
  i0 = Math.min(sw - 1, Math.max(0, i0));
  j0 = Math.min(sh - 1, Math.max(0, j0));
  const p00 = (j0 * sw + i0) * 4;
  const p10 = (j0 * sw + i1) * 4;
  const p01 = (j1 * sw + i0) * 4;
  const p11 = (j1 * sw + i1) * 4;
  for (let c = 0; c < 4; c++) {
    const a = src[p00 + c] + (src[p10 + c] - src[p00 + c]) * tx;
    const b = src[p01 + c] + (src[p11 + c] - src[p01 + c]) * tx;
    out[c] = a + (b - a) * ty;
  }
}

/** 候选取样盘是否压到缺陷本身（或出界） */
function overlapsDefect(
  cov: Float32Array,
  sw: number,
  sh: number,
  cx: number,
  cy: number,
  ox: number,
  oy: number,
  r: number
): boolean {
  for (let k = 0; k < PROBE.length; k++) {
    const px = Math.round(cx + ox + PROBE[k][0] * r);
    const py = Math.round(cy + oy + PROBE[k][1] * r);
    if (px < 0 || px >= sw || py < 0 || py >= sh) return true;
    if (cov[py * sw + px] > 0.004) return true;
  }
  return false;
}

function findOne(
  src: Uint8Array,
  sw: number,
  sh: number,
  st: RetouchStroke,
  cov: Float32Array,
  long: number
): HealOffset {
  const rCells = Math.max(1.6, st.radius * long);
  const { x0, y0, x1, y1 } = rasterizeStroke(sw, sh, st, cov);
  if (x1 < x0) return { dx: 0, dy: 0 };

  // 缺陷格 + 质心
  const cells: number[] = [];
  let cx = 0;
  let cy = 0;
  for (let y = y0; y <= y1; y++) {
    const row = y * sw;
    for (let x = x0; x <= x1; x++) {
      if (cov[row + x] > 0.004) {
        cells.push(row + x);
        cx += x;
        cy += y;
      }
    }
  }
  if (!cells.length) return { dx: 0, dy: 0 };
  cx /= cells.length;
  cy /= cells.length;

  // 候选（按距离升序，评分持平时取最近的）
  const cands: Array<{ ox: number; oy: number; d: number }> = [];
  for (let i = 0; i < RING_DISTS.length; i++) {
    const d = RING_DISTS[i] * rCells;
    for (let a = 0; a < RING_DIRS; a++) {
      const th = (a * 2 * Math.PI) / RING_DIRS;
      cands.push({ ox: Math.cos(th) * d, oy: Math.sin(th) * d, d });
    }
  }
  cands.sort((a, b) => a.d - b.d);

  // 缺陷外圈：对局部窗口做 chamfer 距离变换，取 pad 以内且非缺陷的格
  const pad = Math.max(2, Math.ceil(rCells * 0.45));
  const wx0 = Math.max(0, x0 - pad);
  const wx1 = Math.min(sw - 1, x1 + pad);
  const wy0 = Math.max(0, y0 - pad);
  const wy1 = Math.min(sh - 1, y1 + pad);
  const ww = wx1 - wx0 + 1;
  const wh = wy1 - wy0 + 1;
  if (ww <= 0 || wh <= 0) return { dx: 0, dy: 0 };

  const dist = new Float32Array(ww * wh);
  dist.fill(INF);
  for (let k = 0; k < cells.length; k++) {
    const x = cells[k] % sw;
    const y = (cells[k] / sw) | 0;
    dist[(y - wy0) * ww + (x - wx0)] = 0;
  }
  // 3×4 chamfer（轴向 1、对角 1.414），两遍扫描
  for (let y = 0; y < wh; y++) {
    for (let x = 0; x < ww; x++) {
      const i = y * ww + x;
      let d = dist[i];
      if (x > 0) d = Math.min(d, dist[i - 1] + 1);
      if (y > 0) {
        d = Math.min(d, dist[i - ww] + 1);
        if (x > 0) d = Math.min(d, dist[i - ww - 1] + 1.4142);
        if (x < ww - 1) d = Math.min(d, dist[i - ww + 1] + 1.4142);
      }
      dist[i] = d;
    }
  }
  for (let y = wh - 1; y >= 0; y--) {
    for (let x = ww - 1; x >= 0; x--) {
      const i = y * ww + x;
      let d = dist[i];
      if (x < ww - 1) d = Math.min(d, dist[i + 1] + 1);
      if (y < wh - 1) {
        d = Math.min(d, dist[i + ww] + 1);
        if (x < ww - 1) d = Math.min(d, dist[i + ww + 1] + 1.4142);
        if (x > 0) d = Math.min(d, dist[i + ww - 1] + 1.4142);
      }
      dist[i] = d;
    }
  }

  const ring: number[] = [];
  for (let y = wy0; y <= wy1; y++) {
    const row = y * sw;
    for (let x = wx0; x <= wx1; x++) {
      if (dist[(y - wy0) * ww + (x - wx0)] <= pad && cov[row + x] <= 0.004) ring.push(row + x);
    }
  }

  // 没有任何可用外圈（缺陷贴到画面边缘）：退化为「取最近的可用候选」
  if (!ring.length) {
    for (let i = 0; i < cands.length; i++) {
      if (!overlapsDefect(cov, sw, sh, cx, cy, cands[i].ox, cands[i].oy, rCells)) {
        return { dx: cands[i].ox / sw, dy: -cands[i].oy / sh };
      }
    }
    return { dx: 0, dy: 0 };
  }

  const stride = Math.max(1, Math.ceil(ring.length / MAX_RING_SAMPLES));
  // 外圈基准均值（色调项用）
  let m0r = 0;
  let m0g = 0;
  let m0b = 0;
  let rn = 0;
  for (let k = 0; k < ring.length; k += stride) {
    const p = ring[k] * 4;
    m0r += src[p];
    m0g += src[p + 1];
    m0b += src[p + 2];
    rn++;
  }
  m0r /= rn;
  m0g /= rn;
  m0b /= rn;

  let best = INF;
  let bestOx = 0;
  let bestOy = 0;
  for (let i = 0; i < cands.length; i++) {
    const { ox, oy } = cands[i];
    if (overlapsDefect(cov, sw, sh, cx, cy, ox, oy, rCells)) continue;
    let ssd = 0;
    let n = 0;
    let mr = 0;
    let mg = 0;
    let mb = 0;
    for (let k = 0; k < ring.length; k += stride) {
      const idx = ring[k];
      const x = idx % sw;
      const y = (idx / sw) | 0;
      const sx = x + 0.5 + ox;
      const sy = y + 0.5 + oy;
      if (sx < 0 || sx >= sw || sy < 0 || sy >= sh) continue;
      sampleBilinear(src, sw, sh, sx, sy, tmp);
      const p = idx * 4;
      const dr = src[p] - tmp[0];
      const dg = src[p + 1] - tmp[1];
      const db = src[p + 2] - tmp[2];
      ssd += dr * dr + dg * dg + db * db;
      mr += tmp[0];
      mg += tmp[1];
      mb += tmp[2];
      n++;
    }
    if (!n) continue;
    const structure = ssd / (3 * n);
    mr /= n;
    mg /= n;
    mb /= n;
    const tr = mr - m0r;
    const tg = mg - m0g;
    const tb = mb - m0b;
    const tone = (tr * tr + tg * tg + tb * tb) / 3;
    const score = structure + TONE_WEIGHT * tone;
    // 严格小于：评分持平时保留先遍历到的（cands 已按距离升序 → 取最近）
    if (score < best) {
      best = score;
      bestOx = ox;
      bestOy = oy;
    }
  }
  if (best === INF) return { dx: 0, dy: 0 };
  return { dx: bestOx / sw, dy: -bestOy / sh };
}

/**
 * 为每条污点修复笔画求解取样偏移。
 *
 * @param src 搜索网格上的源像素（RGBA8，行 0 = 画面底部，与纹理坐标一致）
 */
export function findHealOffsets(
  src: Uint8Array,
  sw: number,
  sh: number,
  strokes: RetouchStroke[]
): HealOffset[] {
  const long = Math.max(sw, sh);
  const cov = new Float32Array(sw * sh);
  const out: HealOffset[] = [];
  for (const s of strokes) {
    const rr = Math.min(Math.max(0.0015, s.radius), MAX_RADIUS_RATIO);
    out.push(findOne(src, sw, sh, rr === s.radius ? s : { ...s, radius: rr }, cov, long));
  }
  return out;
}
