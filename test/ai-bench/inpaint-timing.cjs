// 临时探针：量 MI-GAN 在 CPU 上一次 512² / 256² 推理要多久。
// 目的：判断「给纯净档补浏览器内 inpaint 适配器」这条路值不值得走。
// WASM 单线程通常比原生 CPU 再慢 2~4 倍，所以这里的时间可以当乐观下界。
const ort = require('onnxruntime-node');

const MODEL = 'build/ai-models/migan-inpaint.onnx';

function makeInputs(size) {
  const plane = size * size;
  const image = new Uint8Array(3 * plane);
  const mask = new Uint8Array(plane);
  for (let p = 0; p < plane; p++) {
    image[p] = (p * 7) & 255;
    image[plane + p] = (p * 13) & 255;
    image[2 * plane + p] = (p * 29) & 255;
  }
  // 中间一块 40% 区域当洞
  const x0 = Math.floor(size * 0.3);
  const x1 = Math.floor(size * 0.7);
  for (let y = x0; y < x1; y++) {
    for (let x = x0; x < x1; x++) mask[y * size + x] = 255;
  }
  return {
    image: new ort.Tensor('uint8', image, [1, 3, size, size]),
    mask: new ort.Tensor('uint8', mask, [1, 1, size, size]),
  };
}

async function main() {
  const t0 = Date.now();
  const sess = await ort.InferenceSession.create(MODEL, { executionProviders: ['cpu'] });
  console.log(`会话就绪 ${Date.now() - t0}ms`);
  console.log('inputs:', sess.inputNames.join(','), ' outputs:', sess.outputNames.join(','));

  for (const size of [256, 512]) {
    const feeds = makeInputs(size);
    const t = Date.now();
    const out = await sess.run(feeds);
    const dt = Date.now() - t;
    const r = out[sess.outputNames[0]];
    console.log(
      `size=${size}  推理 ${dt}ms  输出 dims=${JSON.stringify(r.dims)} type=${r.type}`
    );
  }
}

main()
  .then(() => process.exit(0))
  .catch((e) => {
    console.error('ERR', e.message);
    process.exit(1);
  });
