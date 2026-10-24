import type { CurveParams, CurvePoint, ToneCurveParams } from '@/types/EditParams';
import { evalToneCurve } from './parametricCurve';

export const CURVE_LUT_SIZE = 256;

/** 控制点是否为默认线性（两点对角） */
export function isLinearCurve(points: CurvePoint[]): boolean {
  if (points.length !== 2) return false;
  const [a, b] = points;
  return a.x === 0 && a.y === 0 && b.x === 1 && b.y === 1;
}

export function isIdentityCurve(curve: CurveParams): boolean {
  return (
    isLinearCurve(curve.master) &&
    isLinearCurve(curve.red) &&
    isLinearCurve(curve.green) &&
    isLinearCurve(curve.blue)
  );
}

/** 对单条曲线在 t∈[0,1] 处做分段线性插值（控制点需按 x 升序） */
export function evalCurve(points: CurvePoint[], t: number): number {
  if (points.length === 0) return t;
  if (t <= points[0].x) return points[0].y;
  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i];
    const b = points[i + 1];
    if (t >= a.x && t <= b.x) {
      const f = b.x === a.x ? 0 : (t - a.x) / (b.x - a.x);
      return a.y + (b.y - a.y) * f;
    }
  }
  return points[points.length - 1].y;
}

const clamp01 = (v: number): number => (v < 0 ? 0 : v > 1 ? 1 : v);

/**
 * 烘焙四条曲线为 256×1 RGBA8：
 * R=主曲线(master) G=红通道 B=绿通道 A=蓝通道。着色器先采 master 再采通道曲线。
 *
 * @param tone 参数化曲线（可选）。串联在控制点曲线**之后**：先按控制点求值，
 *   再叠分区位移。顺序与 Lightroom 一致（点曲线在前、分区在后），
 *   否则「先分区再点曲线」会让点曲线的锚点被分区位移整体推走，手感不对。
 */
export function bakeCurveLut(curve: CurveParams, tone?: ToneCurveParams | null): Uint8Array {
  const n = CURVE_LUT_SIZE;
  const out = new Uint8Array(n * 4);
  for (let i = 0; i < n; i++) {
    const t = i / (n - 1);
    const m = evalCurve(curve.master, t);
    const r = evalCurve(curve.red, t);
    const g = evalCurve(curve.green, t);
    const b = evalCurve(curve.blue, t);
    out[i * 4 + 0] = Math.round(clamp01(evalToneCurve(m, tone)) * 255);
    out[i * 4 + 1] = Math.round(clamp01(evalToneCurve(r, tone)) * 255);
    out[i * 4 + 2] = Math.round(clamp01(evalToneCurve(g, tone)) * 255);
    out[i * 4 + 3] = Math.round(clamp01(evalToneCurve(b, tone)) * 255);
  }
  return out;
}
