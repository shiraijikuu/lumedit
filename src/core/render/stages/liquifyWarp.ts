import type { LiquifyParams } from '@/types/EditParams';

/**
 * 位移量上限（归一化）。超出会被裁掉，防止极端笔画把画面拉飞。
 * 从 LiquifyStage 搬到这里，因为只有位移场重建用得到它。
 */
export const DISP_CLAMP = 0.35;

/**
 * 按笔画列表重建位移场。
 * 坐标约定：数组按「纹理坐标」排布（第 0 行 = v=0 = 画面底部），
 * 而笔画点来自 UI（y 向下），故 y 需翻转一次。
 *
 * 关键实现细节：路径按"顶点稀疏"输入，但位移场是"笔刷中心稠密"输出。
 * 相邻顶点之间按 rGrid/2 步长做线性插值补点（push 模式同时继承段方向），
 * 避免"小笔刷 + 快速拖动（pointermove 采样稀疏）"时相邻笔刷之间留下未变形缝隙。
 *
 * 算法参考：
 *   GIMP iwarp.c (iwarp_move, master/plug-ins/common/iwarp.c)
 *     num = (gint) (l * 2 / deform_area_radius) + 1;  // 子步数
 *     然后把段分成 num 步，每步调用 iwarp_deform(中间点, -dx/num, -dy/num)。
 *   即子步长 = deform_radius / 2，与本实现的 subStep = rGrid * 0.5 一致。
 *   差异：GIMP 逐子步调用 iwarp_deform（在缓冲区上迭代推进，像素被"带着走"），
 *   本实现是一次性加总出位移场，因此 push 不能照搬 GIMP 的"子段方向"，
 *   否则位移量只剩一段的增量（见下方 netX/netY 处的说明）。取整笔拖动向量后，
 *   "拖多远 = 推多远"，量级与 GIMP 迭代推进的结果相当。
 *   已知近似：弯笔取首尾连线，忽略局部切线变化。
 */
/**
 * 单个笔刷的衰减包络，t2 = (d/r)²（0..1）。
 * 对齐 Photoshop Liquify 的 Brush Density 语义（实现参考 photocraft crates/algo/src/liquify.rs
 * 的 falloff）：
 *   density=0   → (1-t2)³      只有笔刷中心有力，向外迅速羽化
 *   density=100 → (1-t2²)²     中间是一块平台，几乎覆盖整个笔刷
 * 两者在笔刷边缘（t2=1）都取 0 且斜率为 0，所以任何密度下都不会出现硬边接缝。
 */
function falloff(t2: number, density01: number): number {
  const t = t2 < 0 ? 0 : t2 > 1 ? 1 : t2;
  const d = Number.isFinite(density01) ? (density01 < 0 ? 0 : density01 > 1 ? 1 : density01) : 0.5;
  const feathered = (1 - t) * (1 - t) * (1 - t);
  const dense = (1 - t * t) * (1 - t * t);
  return feathered + (dense - feathered) * d;
}

/**
 * @param pxPerGrid 网格像素 / 文档像素（= LiquifyStage 的 k）。
 *   笔刷尺寸是文档像素，而位移场工作在网格上，必须靠它换算，否则笔刷会随网格分辨率变大变小。
 */
export function buildWarpField(
  lq: LiquifyParams,
  LW: number,
  LH: number,
  pxPerGrid = 1
): Float32Array {
  const n = LW * LH;
  const sumX = new Float32Array(n);
  const sumY = new Float32Array(n);
  const sumW = new Float32Array(n);
  const longSide = Math.max(LW, LH);
  /** 文档长边像素（网格长边 ÷ 缩放比），仅用于兼容旧版归一化 radius */
  const longPx = longSide / (pxPerGrid || 1);

  for (const st of lq.strokes) {
    const pts = st.points;
    if (pts.length < 2) continue;
    // 顶点 → 网格坐标（y 翻转到纹理空间）
    const vx = new Float32Array(pts.length >> 1);
    const vy = new Float32Array(pts.length >> 1);
    for (let i = 0; i + 1 < pts.length; i += 2) {
      vx[i >> 1] = pts[i] * LW;
      vy[i >> 1] = (1 - pts[i + 1]) * LH;
    }
    const nVerts = vx.length;
    // 笔刷直径（文档像素）→ 网格单位下的半径。
    // 旧工程只有归一化 radius，这里兜底换算（正常路径由 restoreParams 迁移，走不到这里）。
    const sizePx = st.size ?? (st.radius ?? 0.08) * longPx * 2;
    const rGrid = Math.max(1, (sizePx / 2) * pxPerGrid);
    /** 密度 0..100 → 0..1 */
    const dens = ((st.density ?? 50) / 100) || 0;
    // 单笔刷"安全间距"：段长超过 rGrid/2 就插值补点（rGrid/2 保证相邻笔刷 50% 覆盖）
    const subStep = rGrid * 0.5;

    // 笔刷采样点。早期版本用 nSegs = nVerts - 1 驱动循环，
    // 而膨胀/收缩单击只会留下 1 个顶点（nSegs = 0）→ 循环不执行 → 工具完全无效果。
    // 这里统一成「采样点列表」：单顶点就是一个笔刷中心，多顶点沿段插值补点，
    // 两种笔画走同一条代码路径。
    const sx: number[] = [];
    const sy: number[] = [];
    if (nVerts === 1) {
      // 膨胀 / 收缩：单个笔刷中心，方向由「中心 → 网格点」径向决定，无需段方向
      sx.push(vx[0]);
      sy.push(vy[0]);
    } else {
      for (let seg = 0; seg < nVerts - 1; seg++) {
        const ax0 = vx[seg], ay0 = vy[seg];
        const ax1 = vx[seg + 1], ay1 = vy[seg + 1];
        const sdx = ax1 - ax0;
        const sdy = ay1 - ay0;
        const segLen = Math.hypot(sdx, sdy);
        if (segLen < 1e-4) continue;
        const steps = Math.max(1, Math.ceil(segLen / subStep));
        for (let k = 0; k <= steps; k++) {
          const t = k / steps;
          sx.push(ax0 + sdx * t);
          sy.push(ay0 + sdy * t);
        }
      }
    }
    if (sx.length === 0) continue;
    // 推拉的位移量 = 整笔拖动向量（首顶点 → 末顶点，网格单位），不是单段增量。
    // 早期取「相邻顶点段增量」，而 UI 每 0.006 归一化距离就落一个点
    // （liquifyAddPoint 的抽稀阈值），跨度 0.4 的拖动会被切成约 66 段，
    // 一段只剩 0.006 → 实测整笔位移仅 2~5px，用户感觉推拉完全没效果。
    const netX = vx[nVerts - 1] - vx[0];
    const netY = vy[nVerts - 1] - vy[0];

    // 包围盒（含笔刷半径）
    let minX = LW;
    let maxX = 0;
    let minY = LH;
    let maxY = 0;
    for (let i = 0; i < nVerts; i++) {
      if (vx[i] - rGrid < minX) minX = vx[i] - rGrid;
      if (vx[i] + rGrid > maxX) maxX = vx[i] + rGrid;
      if (vy[i] - rGrid < minY) minY = vy[i] - rGrid;
      if (vy[i] + rGrid > maxY) maxY = vy[i] + rGrid;
    }
    const gx0 = Math.max(0, Math.floor(minX));
    const gx1 = Math.min(LW - 1, Math.ceil(maxX));
    const gy0 = Math.max(0, Math.floor(minY));
    const gy1 = Math.min(LH - 1, Math.ceil(maxY));
    if (gx1 < gx0 || gy1 < gy0) continue;

    const r2 = rGrid * rGrid;

    for (let gy = gy0; gy <= gy1; gy++) {
      for (let gx = gx0; gx <= gx1; gx++) {
        let ax = 0;
        let ay = 0;
        let w = 0;
        /** 距离衰减包络：该网格点到笔画的最近距离对应的 f（0..1） */
        let fmax = 0;
        // 遍历该笔画的所有采样点：单顶点=一个中心，多顶点=沿段插值出来的中心序列
        for (let sIdx = 0; sIdx < sx.length; sIdx++) {
          const qx = sx[sIdx];
          const qy = sy[sIdx];
          const ddx = gx - qx;
          const ddy = gy - qy;
          const d2 = ddx * ddx + ddy * ddy;
          if (d2 > r2) continue;
          const d = Math.sqrt(d2);
          const f = falloff(d2 / r2, dens);
          if (f <= 0) continue;
          if (f > fmax) fmax = f;
          if (st.mode === 'push') {
            // 沿整笔拖动向量（弯笔取首尾连线，与「拖多远=推多远」的直觉一致）
            ax += netX * st.strength * f;
            ay += netY * st.strength * f;
          } else {
            // 膨胀 / 收缩：沿「采样点 → 网格点」的径向
            const len = Math.max(d, 1e-4);
            const sign = st.mode === 'bloat' ? 1 : -1;
            ax += (ddx / len) * f * st.strength * sign * rGrid * 0.55;
            ay += (ddy / len) * f * st.strength * sign * rGrid * 0.55;
          }
          w += f;
        }
        if (w <= 0) continue;
        const idx = gy * LW + gx;
        // 先按 w 求加权平均（定方向与量级），再乘距离衰减包络 fmax。
        // 只除以 w 会把 f 的软衰减整个约掉：位移在笔刷内变成平台、到边界硬切到 0
        // （实测 122.6px 平台 → 2px 内归零），笔刷边缘会出现明显接缝。
        sumX[idx] += (ax / w) * fmax;
        sumY[idx] += (ay / w) * fmax;
        sumW[idx] += 1;
      }
    }
  }

  // 转归一化位移 + 夹紧
  const out = new Float32Array(n * 2);
  const invW = 1 / LW;
  const invH = 1 / LH;
  for (let i = 0; i < n; i++) {
    if (sumW[i] <= 0) continue;
    let dx = (sumX[i] / sumW[i]) * invW * lq.amount;
    let dy = (sumY[i] / sumW[i]) * invH * lq.amount;
    if (dx > DISP_CLAMP) dx = DISP_CLAMP; else if (dx < -DISP_CLAMP) dx = -DISP_CLAMP;
    if (dy > DISP_CLAMP) dy = DISP_CLAMP; else if (dy < -DISP_CLAMP) dy = -DISP_CLAMP;
    out[i * 2] = dx;
    out[i * 2 + 1] = dy;
  }
  return out;
}
