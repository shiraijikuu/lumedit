// ============================================================
// 机身标准画幅：把 RAW 解码器输出裁到「相机自己声明的画幅」。
//
// 背景：LibRaw/dcraw 解拜耳输出的是传感器的「图像区」，包含厂商留出的
// 余量（光学黑/哑元像素）。以索尼 A7C II 为例（传感器原生横坐标系）：
//   · dcraw 输出      7028×4688
//   · 机身标准画幅    7008×4672（EXIF ExifImageWidth/Height 声明，
//                     也是机身内嵌 JPEG 的尺寸，Photoshop/Camera Raw 同）
// 两者宽高比不同（1.49915 vs 1.50000），直接输出会让画面比相机/PS 多出
// 一圈，宽高比也对不上。
//
// 余量并不对称，不能简单取中。实测标定（方法见下）得到原生坐标系下的余量：
//   left=12  right=8   top=8  bottom=8
// 即标准画幅在解码输出内的左上原点为 (12, 8)，而对称取中会得到 (10, 8)——
// 水平方向固定偏 2px。
//
// 方法：以机身内嵌 JPEG（= EXIF 声明画幅）为参照，对 dcraw 输出做逐整数像素
//       归一化互相关（NCC）对齐。横拍 3 张 ARW × 5 区域（四角+中央）共 15 次
//       测量，全部给出 (12, 8)（1 次 y=7），零方差 → 纯平移、无缩放。
//       正对照：人为把参照图平移 (3,2)/(10,8)/(17,13)，算法分别找回
//       (9,6)/(2,0)/(0,0)，与 (12,8) 的差恒等于人为位移 → 检索正确。
//
// ⚠ 关键：dcraw 默认**会**按 EXIF 把输出转正（实测竖拍 ARW 解出 4688×7028，
//   而非 7028×4688）。而上面标定的余量是在**未旋转的原生坐标系**里的，
//   因此必须按 orientation 把余量映射到「显示方向的解码输出」上。
//   竖拍实测（_ELY0164，orientation=8，解码输出 4688×7028）：5 区域全部给出
//   (8, 8)，零方差 —— 与下表的 o8 推导一致。
// ============================================================

/** 请求的目标画幅：由渲染层在预览解码阶段得到（= 内嵌 JPEG = EXIF 声明画幅） */
export interface RawFrameRequest {
  /** 目标宽（显示方向，已按 EXIF 转正） */
  w: number;
  /** 目标高（显示方向，已按 EXIF 转正） */
  h: number;
  /** 机身型号（EXIF Model），用于查实测余量表；缺省走对称兜底 */
  model?: string;
  /** EXIF Orientation（1~8）。缺省按 1 处理 */
  orientation?: number;
}

/** 裁剪矩形，单位为解码器输出图像素（显示方向） */
export interface RawFrameCrop {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * 实测余量表：**传感器原生（未旋转）坐标系**下，标准画幅相对解码输出的左上边距。
 * 未命中机型 → 对称取中，此时最多偏数像素、不影响观感。
 */
const NATIVE_MARGIN: ReadonlyArray<{ match: RegExp; left: number; top: number }> = [
  // SONY ILCE-7CM2 (A7C II)：7028×4688 → 标准画幅 7008×4672 位于 (12, 8)
  { match: /ILCE-7CM2/i, left: 12, top: 8 },
];

/**
 * 把原生坐标系的余量映射为「显示方向解码输出」中的裁剪原点。
 *
 * 设原生余量 mx = 水平总量、my = 垂直总量，left/top 为原生左上边距。
 * 旋转 90° 的倍数会让显示方向的两个边距总量互换（显示水平 ← 原生垂直）。
 * 旋转方向决定「显示左/上边贴着原生的哪条边」：
 *   o6 = 顺时针 90°：显示左 ← 原生下，显示上 ← 原生左
 *   o8 = 逆时针 90°：显示左 ← 原生上，显示上 ← 原生右
 *   o3 = 180°      ：显示左 ← 原生右，显示上 ← 原生下
 *   o5/o7 为镜像转置：显示左 ← 原生上 / 原生下，显示上 ← 原生左 / 原生右
 */
function mapOrigin(
  mx: number,
  my: number,
  orientation: number,
  left: number,
  top: number
): { x: number; y: number } {
  switch (orientation) {
    case 3:
      return { x: mx - left, y: my - top };
    case 5:
      return { x: top, y: left };
    case 6:
      return { x: my - top, y: left };
    case 7:
      return { x: my - top, y: mx - left };
    case 8:
      return { x: top, y: mx - left };
    default:
      return { x: left, y: top };
  }
}

/**
 * 计算「机身标准画幅」在解码器输出中的裁剪矩形。
 *
 * 仅在解码器输出确实大于目标画幅时才裁剪；尺寸相同、或输出反而更小
 * （机型未知/非标准容器）时返回 null，保持原样输出。
 *
 * 注意：srcW/srcH 与 frame.w/h 必须同为**显示方向**（dcraw 已按 EXIF 转正，
 * 预览位图也已转正），orientation 只用于把实测余量映射到该方向。
 */
export function rawFrameCrop(
  srcW: number,
  srcH: number,
  frame: RawFrameRequest | null | undefined
): RawFrameCrop | null {
  if (!frame) return null;
  const { w: fw, h: fh } = frame;
  if (!Number.isFinite(fw) || !Number.isFinite(fh) || fw <= 0 || fh <= 0) return null;
  if (!Number.isFinite(srcW) || !Number.isFinite(srcH)) return null;
  const mx = srcW - fw;
  const my = srcH - fh;
  if (mx < 0 || my < 0) return null; // 解码输出比标准画幅小：不动
  if (mx === 0 && my === 0) return null; // 已经一致：不动

  const m = NATIVE_MARGIN.find((b) => b.match.test(frame.model ?? ''));
  // 未命中机型：按对称取中（余量按定义均分，等价于 left=mx/2, top=my/2）
  const orientation = frame.orientation ?? 1;
  const left = m ? m.left : mx / 2;
  const top = m ? m.top : my / 2;
  // 命中机型时，原生余量的总量应等于显示方向的余量总量（仅 90° 倍数旋转时互换）
  const rot = orientation === 5 || orientation === 6 || orientation === 7 || orientation === 8;
  const natX = rot ? my : mx;
  const natY = rot ? mx : my;
  const o = m ? mapOrigin(natX, natY, orientation, left, top) : { x: mx / 2, y: my / 2 };

  return {
    x: clamp(Math.round(o.x), 0, mx),
    y: clamp(Math.round(o.y), 0, my),
    w: fw,
    h: fh,
  };
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}
