import type { ToneCurveParams } from '@/types/EditParams';

/**
 * 参数化色调曲线（四段分区）。
 *
 * 与手绘控制点曲线的分工：控制点曲线是「想拉哪拉哪」，参数化曲线是「按影调分区整体推」。
 * 批量出片时只要动四个数，不会把手绘曲线的形状带跑 —— 这正是像素蛋糕「一键 Raw 转档」
 * 之类流程需要的形态。
 *
 * 权重用**升余弦**（raised cosine）而不是矩形窗：
 *   - 矩形窗会让相邻分区在边界上出现折角（滑块一大就出带状断层）；
 *   - 升余弦在每个分区中心取 1、在相邻分区中心取 0，且在分区边界上
 *     w_i + w_{i+1} = 1 —— 权重和恒为 1，跨边界移动时总强度不跳变。
 * 最外侧两段（阴影/高光）在画面端点处保留 0.5 权重，所以「提阴影」会带动纯黑、
 * 「压高光」会带动纯白，与 Lightroom 的观感一致（而不是死死钉住 0 和 1）。
 */

/** 滑块满量程（±100）时该分区中心的最大输出位移 */
const MAX_SHIFT = 0.3;

const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);

/** 归一化的升余弦窗：|u| >= 1 时为 0，u = 0 时为 1，两端一阶导为 0 */
function raisedCosine(u: number): number {
  if (u <= -1 || u >= 1) return 0;
  return 0.5 * (1 + Math.cos(Math.PI * u));
}

export interface ToneBands {
  /** 四个分区中心 */
  centers: [number, number, number, number];
  /** 四个分区半宽（= 分区宽度，故窗在相邻分区中心处正好归零） */
  halves: [number, number, number, number];
  /** 四段滑块归一化到 -1 ~ 1 */
  amts: [number, number, number, number];
}

/**
 * 由分区边界推导四个分区的中心/半宽。
 * 边界已由 normalizeToneCurve 保证严格递增，这里仍做一次防御性夹取 —— 渲染端
 * 拿到 NaN 会静默产出全黑纹理，比报错更难查。
 */
export function toneBands(t: ToneCurveParams): ToneBands {
  const s1 = clamp01(t.split1);
  const s2 = clamp01(t.split2);
  const s3 = clamp01(t.split3);
  const b = [0, Math.max(s1, 1e-3), Math.max(s2, s1 + 1e-3), Math.max(s3, s2 + 1e-3), 1] as const;
  const halves: [number, number, number, number] = [
    Math.max(b[1] - b[0], 1e-3),
    Math.max(b[2] - b[1], 1e-3),
    Math.max(b[3] - b[2], 1e-3),
    Math.max(b[4] - b[3], 1e-3),
  ];
  const centers: [number, number, number, number] = [
    (b[0] + b[1]) / 2,
    (b[1] + b[2]) / 2,
    (b[2] + b[3]) / 2,
    (b[3] + b[4]) / 2,
  ];
  return {
    centers,
    halves,
    amts: [t.shadows / 100, t.darks / 100, t.lights / 100, t.highlights / 100],
  };
}

/** 四段全为 0 或等于关闭时视为恒等（渲染端短路直通，零开销） */
export function isIdentityToneCurve(t: ToneCurveParams | null | undefined): boolean {
  if (!t || !t.enabled) return true;
  return t.shadows === 0 && t.darks === 0 && t.lights === 0 && t.highlights === 0;
}

/**
 * 参数化曲线在 x 处的输出。x 为 0~1 的输入影调。
 * 未启用或四段全零时严格返回 x（保证与恒等路径逐位一致）。
 */
export function evalToneCurve(x: number, t: ToneCurveParams | null | undefined): number {
  if (isIdentityToneCurve(t)) return x;
  const { centers, halves, amts } = toneBands(t!);
  let d = 0;
  for (let i = 0; i < 4; i++) {
    const a = amts[i];
    if (a === 0) continue;
    d += a * MAX_SHIFT * raisedCosine((x - centers[i]) / halves[i]);
  }
  return clamp01(x + d);
}
