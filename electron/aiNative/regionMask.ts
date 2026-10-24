// regionMask.ts：为常见区域生成空间蒙版
// 天空 = 上半部分渐变，前景 = 下半部分渐变，背景 = 边缘渐变，等

export interface RegionMask {
  key: string;
  label: string;
  // 生成蒙版数据（0-255，255=完全选中）
  generate: (width: number, height: number) => Uint8Array;
}

// 线性渐变辅助
function linearGradient(
  width: number,
  height: number,
  startY: number,
  endY: number,
  startValue: number,
  endValue: number
): Uint8Array {
  const mask = new Uint8Array(width * height);
  const range = endY - startY;
  for (let y = 0; y < height; y++) {
    const t = range !== 0 ? Math.max(0, Math.min(1, (y - startY) / range)) : 0.5;
    const value = Math.round(startValue + (endValue - startValue) * t);
    for (let x = 0; x < width; x++) {
      mask[y * width + x] = value;
    }
  }
  return mask;
}

// 径向渐变辅助（从中心向外）
function radialGradient(
  width: number,
  height: number,
  centerX: number,
  centerY: number,
  innerRadius: number,
  outerRadius: number,
  innerValue: number,
  outerValue: number
): Uint8Array {
  const mask = new Uint8Array(width * height);
  const maxDist = Math.sqrt(width * width + height * height) / 2;
  const cx = centerX * width;
  const cy = centerY * height;
  const r1 = innerRadius * maxDist;
  const r2 = outerRadius * maxDist;
  
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const dist = Math.sqrt((x - cx) ** 2 + (y - cy) ** 2);
      let t = 0;
      if (dist <= r1) t = 0;
      else if (dist >= r2) t = 1;
      else t = (dist - r1) / (r2 - r1);
      mask[y * width + x] = Math.round(innerValue + (outerValue - innerValue) * t);
    }
  }
  return mask;
}

export const REGION_MASKS: RegionMask[] = [
  {
    key: 'sky',
    label: '天空',
    generate: (w, h) => linearGradient(w, h, 0, h * 0.5, 255, 0),
  },
  {
    key: 'foreground',
    label: '前景',
    generate: (w, h) => linearGradient(w, h, h * 0.6, h, 0, 255),
  },
  {
    key: 'background',
    label: '背景',
    generate: (w, h) => radialGradient(w, h, 0.5, 0.5, 0.3, 0.7, 0, 255),
  },
  {
    key: 'subject',
    label: '主体',
    generate: (w, h) => radialGradient(w, h, 0.5, 0.45, 0.2, 0.5, 255, 0),
  },
  {
    key: 'face',
    label: '人脸',
    generate: (w, h) => radialGradient(w, h, 0.5, 0.35, 0.1, 0.25, 255, 0),
  },
  {
    key: 'person',
    label: '人物',
    generate: (w, h) => radialGradient(w, h, 0.5, 0.55, 0.15, 0.4, 255, 0),
  },
];

export function getRegionMask(key: string): RegionMask | undefined {
  return REGION_MASKS.find(m => m.key === key);
}
