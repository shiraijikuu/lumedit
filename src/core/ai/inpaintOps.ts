// 生成式移除用到的三个蒙版算子（二值膨胀 / 8 邻域连通域 / 高斯羽化）。
//
// 这些函数在 electron/aiNative/nativeAi.ts 里各有一份同名实现，算法逐行一致；
// 这里再写一份不是偷懒，是因为两侧的运行依赖不同：
//   主进程侧：Buffer + sharp（缩放/原始像素 IO）
//   渲染侧：Uint8Array + Canvas（无 sharp、无 node）
// 算子本身是纯数学，没有平台差异。改算法时要两边一起改，否则两档效果会不一致。

export interface MaskComponents {
  /** 每像素的连通域编号，0=背景 */
  labels: Int32Array;
  /** 连通域个数（编号 1..count） */
  count: number;
  /** boxes[id] = [x0, y0, x1, y1]，含端点 */
  boxes: Int32Array[];
  /** areas[id] = 像素数 */
  areas: number[];
}

/** 8 邻域连通域标记（flood fill，显式栈避免递归爆栈） */
export function labelComponents(bin: Uint8Array, W: number, H: number): MaskComponents {
  const labels = new Int32Array(W * H);
  const boxes: Int32Array[] = [new Int32Array([0, 0, 0, 0])]; // 下标 0 占位
  const areas: number[] = [0];
  let count = 0;
  const stack: number[] = [];
  for (let i = 0; i < W * H; i++) {
    if (bin[i] <= 127 || labels[i] !== 0) continue;
    count++;
    const box = new Int32Array([W, H, -1, -1]);
    let area = 0;
    labels[i] = count;
    stack.length = 0;
    stack.push(i);
    while (stack.length) {
      const p = stack.pop()!;
      const x = p % W;
      const y = (p / W) | 0;
      area++;
      if (x < box[0]) box[0] = x;
      if (y < box[1]) box[1] = y;
      if (x > box[2]) box[2] = x;
      if (y > box[3]) box[3] = y;
      for (let dy = -1; dy <= 1; dy++) {
        const ny = y + dy;
        if (ny < 0 || ny >= H) continue;
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue;
          const nx = x + dx;
          if (nx < 0 || nx >= W) continue;
          const q = ny * W + nx;
          if (bin[q] > 127 && labels[q] === 0) {
            labels[q] = count;
            stack.push(q);
          }
        }
      }
    }
    boxes.push(box);
    areas.push(area);
  }
  return { labels, count, boxes, areas };
}

/** 方形半径 max-filter（二值膨胀）。可分离两遍，每行/列用单调队列做滑动窗口最大值，O(n)。 */
export function dilateMaskU8(mask: Uint8Array, W: number, H: number, radius: number): Uint8Array {
  if (radius <= 0) return Uint8Array.from(mask);
  const tmp = new Uint8Array(W * H);
  const out = new Uint8Array(W * H);
  const r = radius;
  for (let y = 0; y < H; y++) {
    const row = y * W;
    const dq: number[] = [];
    for (let x = 0; x < W; x++) {
      const v = mask[row + x];
      while (dq.length && mask[row + dq[dq.length - 1]] <= v) dq.pop();
      dq.push(x);
      while (dq[0] < x - 2 * r) dq.shift();
      if (x >= r) tmp[row + (x - r)] = mask[row + dq[0]];
    }
    for (let x = W - r; x < W; x++) {
      if (x < 0) continue;
      while (dq[0] < x - r) dq.shift();
      tmp[row + x] = mask[row + dq[0]];
    }
  }
  for (let x = 0; x < W; x++) {
    const dq: number[] = [];
    for (let y = 0; y < H; y++) {
      const v = tmp[y * W + x];
      while (dq.length && tmp[dq[dq.length - 1] * W + x] <= v) dq.pop();
      dq.push(y);
      while (dq[0] < y - 2 * r) dq.shift();
      if (y >= r) out[(y - r) * W + x] = tmp[dq[0] * W + x];
    }
    for (let y = H - r; y < H; y++) {
      if (y < 0) continue;
      while (dq[0] < y - r) dq.shift();
      out[y * W + x] = tmp[dq[0] * W + x];
    }
  }
  return out;
}

/** 可分离高斯模糊（蒙版软羽化），返回 0..255 */
export function gaussianBlurMaskU8(mask: Uint8Array, W: number, H: number, sigma: number): Uint8Array {
  if (sigma <= 0.1) return Uint8Array.from(mask);
  const r = Math.max(1, Math.ceil(sigma * 3));
  const k = new Float32Array(r * 2 + 1);
  let ksum = 0;
  for (let i = -r; i <= r; i++) {
    const v = Math.exp(-(i * i) / (2 * sigma * sigma));
    k[i + r] = v;
    ksum += v;
  }
  for (let i = 0; i < k.length; i++) k[i] /= ksum;
  const tmp = new Float32Array(W * H);
  const out = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) {
    const row = y * W;
    for (let x = 0; x < W; x++) {
      let acc = 0;
      for (let i = -r; i <= r; i++) {
        const xx = Math.min(W - 1, Math.max(0, x + i));
        acc += mask[row + xx] * k[i + r];
      }
      tmp[row + x] = acc;
    }
  }
  for (let x = 0; x < W; x++) {
    for (let y = 0; y < H; y++) {
      let acc = 0;
      for (let i = -r; i <= r; i++) {
        const yy = Math.min(H - 1, Math.max(0, y + i));
        acc += tmp[yy * W + x] * k[i + r];
      }
      out[y * W + x] = Math.round(Math.min(255, Math.max(0, acc)));
    }
  }
  return out;
}
