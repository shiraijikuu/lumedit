// 原生 AI 服务真机探针（验证后可删）：esbuild 先把 nativeAi.ts 打成 nativeai.cjs，再跑本驱动。
// 用法： node run-nativeai.cjs [图] ; ONLY=portrait|denoise|sharpen|super-res|inpaint（逗号分隔）; LONG=边长
const path = require('node:path');
const fs = require('node:fs');
const sharp = require('sharp');
const { NativeAiService } = require('./nativeai.cjs');

const dir = path.resolve('build/ai-models');
const svc = new NativeAiService(dir);
const SRC = process.argv[2] || 'E:\\图片\\7.24\\jpg\\_DSC0494.JPG';
const LONG = +(process.env.LONG || 800);
const ONLY = (process.env.ONLY || 'portrait,denoise,sharpen,super-res,inpaint').split(',');
const OUT = path.join(process.env.TEMP, 'nativeai');
fs.mkdirSync(OUT, { recursive: true });
const want = (f) => ONLY.includes(f);
const prog = (tag) => (p) => {
  if (p.phase !== 'tile') console.log(`  [${tag}]`, p.feature, p.phase, Math.round(p.ratio * 100) + '%', p.message || '');
};

(async () => {
  // 先方向校正到 raw，拿真实正向尺寸（sharp.rotate().metadata() 仍报旋转前尺寸，不可靠）
  const rb = await sharp(SRC).rotate().removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const k = LONG / Math.max(rb.info.width, rb.info.height);
  const w = Math.round(rb.info.width * k);
  const h = Math.round(rb.info.height * k);
  const input = await sharp(rb.data, { raw: { width: rb.info.width, height: rb.info.height, channels: 3 } })
    .resize(w, h, { fit: 'fill' })
    .png()
    .toBuffer();
  console.log('oriented input', w, 'x', h);

  if (want('portrait')) {
    const t = Date.now();
    const r = await svc.processOps(input, [{ feature: 'portrait-matting', background: 'white', strength: 1 }], prog('portrait'));
    fs.writeFileSync(path.join(OUT, 'portrait.png'), r.buffer);
    console.log('portrait', r.width, 'x', r.height, r.mime, Date.now() - t, 'ms');
  }
  if (want('denoise')) {
    const t = Date.now();
    const r = await svc.processOps(input, [{ feature: 'denoise', strength: 1, longEdge: LONG }], prog('denoise'));
    fs.writeFileSync(path.join(OUT, 'denoise.jpg'), r.buffer);
    console.log('denoise', r.width, 'x', r.height, Date.now() - t, 'ms');
  }
  if (want('sharpen')) {
    const t = Date.now();
    const r = await svc.processOps(input, [{ feature: 'sharpen', strength: 1 }], prog('sharpen'));
    fs.writeFileSync(path.join(OUT, 'sharpen.jpg'), r.buffer);
    console.log('sharpen', r.width, 'x', r.height, Date.now() - t, 'ms');
  }
  if (want('super-res')) {
    const t = Date.now();
    const r = await svc.processOps(input, [{ feature: 'super-res', scale: 2 }], prog('sr'));
    fs.writeFileSync(path.join(OUT, 'superres.jpg'), r.buffer);
    console.log('superres', r.width, 'x', r.height, Date.now() - t, 'ms');
  }
  if (want('inpaint')) {
    // 竖幅全身人像：涂画面中央显眼的人物躯干，验证 MI-GAN 确实重绘目标区域
    const mask = Buffer.alloc(w * h, 0);
    for (let y = Math.round(h * 0.30); y < h * 0.62; y++)
      for (let x = Math.round(w * 0.36); x < w * 0.64; x++) mask[y * w + x] = 255;
    const maskPng = await sharp(mask, { raw: { width: w, height: h, channels: 1 } }).png().toBuffer();
    const t = Date.now();
    const r = await svc.processOps(input, [{ feature: 'inpaint', mask: maskPng, strength: 1 }], prog('inpaint'));
    fs.writeFileSync(path.join(OUT, 'inpaint.jpg'), r.buffer);
    console.log('inpaint', r.width, 'x', r.height, Date.now() - t, 'ms');
  }

  svc.dispose();
  console.log('ALL DONE ->', OUT);
})().catch((e) => {
  console.error('FAIL', e);
  process.exit(1);
});
