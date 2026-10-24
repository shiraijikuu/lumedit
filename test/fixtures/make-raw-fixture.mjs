// 生成「可被 LumEdit 识别为 RAW」的端到端测试素材。
//
// 背景：make-dng.py 产出的 synth.dng 只有 CFA 原始帧、没有内嵌 JPEG 预览，
// 而 imageLoader 的 RAW 判定依赖 extractRawPreview() 抽到内嵌 JPEG —— 因此
// synth.dng 连「打开」这一步都过不去（报「不支持的图片格式」），
// 「载入全分辨率原片」这条链路从来没有自动化覆盖。
//
// 本脚本 = CFA 原始帧（make-dng.py）+ 追加一张同尺寸 JPEG 预览，产出完整素材。
// 用法：node test/fixtures/make-raw-fixture.mjs [W] [H] [out.dng]
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const W = Number(process.argv[2] ?? 320);
const H = Number(process.argv[3] ?? 240);
const OUT = path.join(HERE, process.argv[4] ?? 'synth-full.dng');

// 与 make-dng.py 的 wave 图案同构（横/纵各 1/4 周期），保证内嵌预览与 CFA 内容对得上，
// 便于后续做「全分辨率解码 vs 内嵌预览」的像素级对位断言。
const buf = Buffer.alloc(W * H * 3);
for (let y = 0; y < H; y++) {
  for (let x = 0; x < W; x++) {
    const v =
      0.5 + 0.225 * Math.sin((2 * Math.PI * x) / 16) + 0.225 * Math.sin((2 * Math.PI * y) / 16);
    const g = Math.max(0, Math.min(255, Math.round(v * 255)));
    const o = (y * W + x) * 3;
    buf[o] = g;
    buf[o + 1] = g;
    buf[o + 2] = g;
  }
}
const jpeg = await sharp(buf, { raw: { width: W, height: H, channels: 3 } })
  .jpeg({ quality: 92 })
  .toBuffer();
// extractLargestEmbeddedJpeg 要求候选 JPEG 至少 4096 字节（防误报）
if (jpeg.length < 4096) throw new Error('预览 JPEG 太小：' + jpeg.length);

const tmpDng = path.join(HERE, '_cfa-only.dng');
execFileSync('python', [path.join(HERE, 'make-dng.py'), String(W), String(H), tmpDng, 'wave'], {
  stdio: 'inherit',
});
const cfa = readFileSync(tmpDng);
writeFileSync(OUT, Buffer.concat([cfa, jpeg]));
console.log(`wrote ${OUT}: cfa=${cfa.length}B + preview jpeg=${jpeg.length}B (${W}x${H})`);
