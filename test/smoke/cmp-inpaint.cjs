// TEMP DEBUG（交付前删除）：裁剪 input / node结果 / utility结果 的瓶身区放大并排对比。
const path = require('node:path');
const sharp = require('sharp');
const ROOT = path.resolve(__dirname, '..', '..');
const test = path.join(ROOT, 'test');
// bbox 452,354..639,633 (853x1280)，向外扩 30px
const L = 420, T = 320, S = 260;
async function crop(file, out) {
  await sharp(path.join(test, file)).extract({ left: L, top: T, width: S, height: S }).resize(S * 2, S * 2, { fit: 'fill' }).png().toFile(path.join(test, out));
}
(async () => {
  await crop('_dump-input.png', 'cmp-input.png');
  await crop('_dump-node-inpaint-dev1.jpg', 'cmp-node.png');
  await crop('_dump-native-inpaint.jpg', 'cmp-utility.png');
  // 定量：瓶身 bbox 内 utility/node 结果与输入的平均像素差
  const meta = await sharp(path.join(test, '_dump-input.png')).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  async function regionBuf(file) {
    return sharp(path.join(test, file)).rotate().removeAlpha().resize(meta.info.width, meta.info.height, { fit: 'fill' }).raw().toBuffer();
  }
  const inb = await regionBuf('_dump-input.png');
  for (const f of ['_dump-node-inpaint-dev1.jpg', '_dump-native-inpaint.jpg']) {
    const b = await regionBuf(f);
    let d = 0, n = 0;
    for (let y = 354; y <= 633; y++) for (let x = 452; x <= 639; x++) {
      const i = (y * meta.info.width + x) * 3;
      d += (Math.abs(inb[i] - b[i]) + Math.abs(inb[i + 1] - b[i + 1]) + Math.abs(inb[i + 2] - b[i + 2])) / 3; n++;
    }
    console.log(f, 'bbox mean diff vs input =', (d / n).toFixed(2));
  }
  console.log('crops written');
})().catch((e) => { console.error(e); process.exit(1); });
