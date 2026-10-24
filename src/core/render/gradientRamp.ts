// 渐变映射的色带查找表：纯算法、不依赖 WebGL，便于在 Node 侧直接断言。
// 色标按位置插值成 256×1 的 RGBA 表（最暗在前），GPU 端只做一次采样。
export const GRADIENT_RAMP_SIZE = 256;

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

/** #rgb / #rrggbb → 0~1 的 RGB 三元组；解析失败返回白色 */
export function hexToRgb(hex: string): [number, number, number] {
  const h = String(hex || '').trim().replace(/^#/, '');
  const full = h.length === 3 ? h.split('').map((c) => c + c).join('') : h;
  if (!/^[0-9a-fA-F]{6}$/.test(full)) return [1, 1, 1];
  const n = parseInt(full, 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

/** 把色标插值为 256×1 RGBA 查找表（索引 0 = 最暗） */
export function buildGradientRamp(stops: { pos: number; color: string }[]): Uint8Array {
  const size = GRADIENT_RAMP_SIZE;
  const data = new Uint8Array(size * 4);
  const pts = (stops ?? [])
    .map((s) => ({ pos: clamp01(s.pos), rgb: hexToRgb(s.color) }))
    .sort((a, b) => a.pos - b.pos);
  if (pts.length === 0) pts.push({ pos: 0, rgb: [0, 0, 0] }, { pos: 1, rgb: [1, 1, 1] });
  if (pts.length === 1) pts.push({ pos: pts[0].pos, rgb: pts[0].rgb });

  for (let i = 0; i < size; i++) {
    const t = i / (size - 1);
    let lo = pts[0];
    let hi = pts[pts.length - 1];
    if (t <= pts[0].pos) {
      hi = pts[0];
    } else if (t >= hi.pos) {
      lo = hi;
    } else {
      for (let k = 0; k < pts.length - 1; k++) {
        if (t >= pts[k].pos && t <= pts[k + 1].pos) {
          lo = pts[k];
          hi = pts[k + 1];
          break;
        }
      }
    }
    const span = hi.pos - lo.pos;
    const f = span <= 1e-6 ? 0 : clamp01((t - lo.pos) / span);
    const o = i * 4;
    data[o] = Math.round((lo.rgb[0] + (hi.rgb[0] - lo.rgb[0]) * f) * 255);
    data[o + 1] = Math.round((lo.rgb[1] + (hi.rgb[1] - lo.rgb[1]) * f) * 255);
    data[o + 2] = Math.round((lo.rgb[2] + (hi.rgb[2] - lo.rgb[2]) * f) * 255);
    data[o + 3] = 255;
  }
  return data;
}

/**
 * Photoshop 式黑白换算（与 BlackWhiteStage 的 GLSL 同公式）：
 * 灰度基底取 min 通道，彩度按色相在相邻两个六色权重之间插值。
 * 参考 Compositor：纯红在默认 40% 权重下输出 40% 灰。
 */
export function psBlackWhite(r: number, g: number, b: number, weights: number[]): number {
  const w = weights && weights.length === 6 ? weights : [0.4, 0.6, 0.4, 0.6, 0.2, 0.8];
  const maxc = Math.max(r, g, b);
  const minc = Math.min(r, g, b);
  const chroma = maxc - minc;
  if (chroma <= 1e-6) return minc;
  let h: number;
  if (r >= g && r >= b) h = (g - b) / chroma;
  else if (g >= r && g >= b) h = (b - r) / chroma + 2;
  else h = (r - g) / chroma + 4;
  h *= 60;
  if (h < 0) h += 360;
  if (h >= 360) h -= 360;
  const sector = h / 60;
  let i = Math.floor(sector);
  if (i > 5) i = 5;
  if (i < 0) i = 0;
  const f = sector - Math.floor(sector);
  const wi = w[i];
  const wj = w[i === 5 ? 0 : i + 1];
  return minc + chroma * (wi + (wj - wi) * f);
}

const LUMA = [0.2126, 0.7152, 0.0722];

/**
 * 色彩平衡（与 ColorBalanceStage 的 GLSL 同公式）：
 * 按亮度归属阴影/中间调/高光，三个偏移按「目标通道 +d、其余 −d/2」施加（本身亮度中性），
 * preserveLuminosity 时再把亮度补回原值。
 */
export function applyColorBalance(
  rgb: [number, number, number],
  shadows: number[],
  midtones: number[],
  highlights: number[],
  preserveLuminosity: boolean
): [number, number, number] {
  const v3 = (a?: number[]): [number, number, number] => [
    Number(a?.[0]) || 0,
    Number(a?.[1]) || 0,
    Number(a?.[2]) || 0,
  ];
  const sh = v3(shadows);
  const mi = v3(midtones);
  const hi = v3(highlights);

  const l = rgb[0] * LUMA[0] + rgb[1] * LUMA[1] + rgb[2] * LUMA[2];
  const wS = Math.min(1, Math.max(0, 1 - l * 2));
  const wH = Math.min(1, Math.max(0, l * 2 - 1));
  const wM = Math.min(1, Math.max(0, 1 - wS - wH));

  const adj: [number, number, number] = [
    wS * sh[0] + wM * mi[0] + wH * hi[0],
    wS * sh[1] + wM * mi[1] + wH * hi[1],
    wS * sh[2] + wM * mi[2] + wH * hi[2],
  ];
  let out: [number, number, number] = [
    rgb[0] + adj[0] - 0.5 * adj[1] - 0.5 * adj[2],
    rgb[1] + adj[1] - 0.5 * adj[0] - 0.5 * adj[2],
    rgb[2] + adj[2] - 0.5 * adj[0] - 0.5 * adj[1],
  ];
  // 补偿回原亮度。单次加法在通道被截断到 0/1 后仍有残差（超出色域时），
  // 因此迭代两次：第二次按截断后的实际亮度再补一次，残差显著减小。
  const clampCh = (v: number) => Math.min(1, Math.max(0, v));
  if (preserveLuminosity) {
    const l0 = l;
    for (let i = 0; i < 2; i++) {
      const l1 = out[0] * LUMA[0] + out[1] * LUMA[1] + out[2] * LUMA[2];
      const d = l0 - l1;
      if (Math.abs(d) < 1e-4) break;
      out = [clampCh(out[0] + d), clampCh(out[1] + d), clampCh(out[2] + d)];
    }
  }
  return [clampCh(out[0]), clampCh(out[1]), clampCh(out[2])];
}
