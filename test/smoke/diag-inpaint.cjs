// TEMP DEBUG（交付前删除）：用真机 dump 的 input/mask 在独立 node 层复跑 inpaint，定位 MI-GAN 是否真正重绘。
const path = require('node:path');
const fs = require('node:fs');
const sharp = require('sharp');
const { NativeAiService } = require('./nativeai.cjs');

const ROOT = path.resolve(__dirname, '..', '..');
const dir = path.resolve(ROOT, 'build/ai-models');
const svc = new NativeAiService(dir);
const DEV = process.env.DEV;
if (DEV != null) svc.setDmlDevice(Number(DEV));
console.log('using dml device', svc.getDmlDevice());

(async () => {
  const input = fs.readFileSync(path.join(ROOT, 'test/_dump-input.png'));
  const maskPng = fs.readFileSync(path.join(ROOT, 'test/_dump-mask.png'));
  const meta = await sharp(input).metadata();
  console.log('input', meta.width, meta.height);

  // 统计 mask 洞像素（resize 到输入尺寸后）
  const mg = await sharp(maskPng).rotate().resize(meta.width, meta.height, { fit: 'fill' }).ensureAlpha().raw().toBuffer();
  let holes = 0; let minX = meta.width, minY = meta.height, maxX = -1, maxY = -1;
  for (let y = 0; y < meta.height; y++) for (let x = 0; x < meta.width; x++) {
    const i = (y * meta.width + x) * 4;
    const v = Math.max(mg[i], mg[i + 1], mg[i + 2], mg[i + 3]);
    if (v > 128) { holes++; if (x < minX) minX = x; if (x > maxX) maxX = x; if (y < minY) minY = y; if (y > maxY) maxY = y; }
  }
  console.log('holes', holes, 'bbox', { minX, minY, maxX, maxY });

  const t = Date.now();
  const r = await svc.processOps(input, [{ feature: 'inpaint', mask: maskPng, strength: 1 }], (p) => {
    console.log('  prog', p.feature, p.phase, Math.round((p.ratio || 0) * 100) + '%', p.message || '');
  });
  fs.writeFileSync(path.join(ROOT, `test/_dump-node-inpaint-dev${DEV ?? 'default'}.jpg`), r.buffer);

  // 对比输入/输出在洞区的像素差异
  const before = await sharp(input).rotate().removeAlpha().raw().toBuffer();
  const after = await sharp(r.buffer).rotate().removeAlpha().raw().toBuffer();
  let diff = 0, n = 0, maxd = 0;
  for (let y = minY; y <= maxY; y++) for (let x = minX; x <= maxX; x++) {
    const i = (y * meta.width + x) * 3;
    const d = (Math.abs(before[i] - after[i]) + Math.abs(before[i + 1] - after[i + 1]) + Math.abs(before[i + 2] - after[i + 2])) / 3;
    diff += d; n++; if (d > maxd) maxd = d;
  }
  console.log('inpaint', r.width, 'x', r.height, Date.now() - t, 'ms; bbox mean diff', (diff / n).toFixed(2), 'max', maxd);
  svc.dispose();
  console.log('DONE');
})().catch((e) => { console.error('FAIL', e); process.exit(1); });
