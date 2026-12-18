// 可复现的追色端到端测试素材生成器。
// 不依赖仓库外照片：固定种子生成宽色域渐变/纹理，再施加确定性的暖色分级。
// 重新生成：node test/fixtures/color-match/generate.mjs
import sharp from 'sharp';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const WIDTH = 160;
const HEIGHT = 160;

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function clamp8(v) {
  return Math.max(0, Math.min(255, Math.round(v)));
}

function makeSource() {
  const rand = mulberry32(0xC0FFEE);
  const buf = Buffer.alloc(WIDTH * HEIGHT * 3);
  let p = 0;
  for (let y = 0; y < HEIGHT; y++) {
    for (let x = 0; x < WIDTH; x++) {
      const nx = x / (WIDTH - 1);
      const ny = y / (HEIGHT - 1);
      const wave = Math.sin((nx * 3.2 + ny * 1.7) * Math.PI * 2) * 14;
      const noise = (rand() - 0.5) * 18;
      buf[p++] = clamp8(42 + nx * 128 + ny * 18 + wave + noise);
      buf[p++] = clamp8(38 + ny * 112 + nx * 24 - wave * 0.35 + noise);
      buf[p++] = clamp8(58 + (1 - nx) * 96 + (1 - ny) * 28 + wave * 0.25 + noise);
    }
  }
  return buf;
}

function warmGrade(source) {
  const out = Buffer.alloc(source.length);
  for (let i = 0; i < source.length; i += 3) {
    const r = source[i];
    const g = source[i + 1];
    const b = source[i + 2];
    // 适度提高曝光/对比并向暖黄偏移，避免大面积死白。
    out[i] = clamp8((r - 128) * 1.08 + 128 + 13);
    out[i + 1] = clamp8((g - 128) * 1.03 + 128 + 6);
    out[i + 2] = clamp8((b - 128) * 0.94 + 128 - 7);
  }
  return out;
}

const here = path.dirname(fileURLToPath(import.meta.url));
const source = makeSource();
const graded = warmGrade(source);
const options = { quality: 92, chromaSubsampling: '4:4:4' };

await sharp(source, { raw: { width: WIDTH, height: HEIGHT, channels: 3 } })
  .jpeg(options)
  .toFile(path.join(here, 'before.jpg'));
await sharp(graded, { raw: { width: WIDTH, height: HEIGHT, channels: 3 } })
  .jpeg(options)
  .toFile(path.join(here, 'after.jpg'));

console.log(`generated ${WIDTH}x${HEIGHT} before.jpg and after.jpg`);
