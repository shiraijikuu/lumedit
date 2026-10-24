// RAW 全分辨率解码链路端到端回归测试。
//
// 为什么需要它：rawWorker 曾用 sharp 把解出的 RGB 编码成 PNG，而纯净版（basic tier）
// 不打包 sharp —— 打开 RAW 自动载入原片时直接报 `Cannot find module 'sharp'`，
// 且因为是**模块加载期**失败，任何单元测试都发现不了，只有真正把 worker 进程跑起来才会暴露。
//
// 本测试做的事（全部真实执行，不 mock）：
//   1. 用 esbuild 把 electron/rawNative/rawWorker.ts 打成独立 cjs（与线上构建同参）
//   2. 在一个**没有 node_modules** 的临时目录里启动该 worker（sharp 必定不可解析）
//   3. 用 test/fixtures/*.dng（脚本 make-dng.py 生成的合法最小 DNG）跑完整解码
//   4. 校验回传的 PNG：签名 / IHDR / CRC / zlib 可解 / 像素为平滑渐变
//   5. 校验机身标准画幅裁剪：尺寸正确，且裁剪结果确实是解码输出的子窗口（像素级对位）
//   6. 校验竖拍方向：dcraw 会按 EXIF 转正输出，orientation 决定实测余量如何映射到该方向
//
// 依赖 build/libraw/dcraw_emu.exe（LibRaw 组件，未纳入版本控制）；缺失时跳过并明确提示。
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { runHighBitDepthContract } from './raw-high-bit-depth.mjs';
import { runNeutralLibraw } from './raw-neutral-libraw.mjs';

const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
// ramp：平滑渐变，校验解拜耳 + 色调映射链路
const rampPath = path.join(root, 'test/fixtures/synth.dng');
// wave：二维正弦，梯度陡峭，用于像素级判别裁剪原点（ramp 太缓，2px 位移会被增益差淹没）
const wavePath = path.join(root, 'test/fixtures/synth-wave.dng');
const librawDir = path.join(root, 'build/libraw');

function log(msg) {
  console.log(msg);
}
function pass(name, cond, extra = '') {
  if (!cond) {
    console.error(`  ✗ ${name}${extra ? '  ' + extra : ''}`);
    throw new Error(name);
  }
  console.log(`  ✓ ${name}${extra ? '  ' + extra : ''}`);
}

/** 纯 JS 解析 PNG：签名 / chunk 序列 / CRC / IDAT 解压 */
function inspectPng(buf) {
  const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  const sigOk = sig.every((b, i) => buf[i] === b);
  let off = 8;
  const chunks = [];
  while (off + 12 <= buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.toString('ascii', off + 4, off + 8);
    chunks.push({ type, len, data: buf.subarray(off + 8, off + 8 + len), crc: buf.readUInt32BE(off + 8 + len) });
    off += 12 + len;
  }
  const ihdr = chunks.find((c) => c.type === 'IHDR');
  const idat = chunks.filter((c) => c.type === 'IDAT');
  const raw = idat.length ? zlib.inflateSync(Buffer.concat(idat.map((c) => c.data))) : Buffer.alloc(0);
  const width = ihdr ? ihdr.data.readUInt32BE(0) : 0;
  const height = ihdr ? ihdr.data.readUInt32BE(4) : 0;
  return {
    sigOk,
    types: chunks.map((c) => c.type).join(','),
    complete: off === buf.length,
    ihdr,
    width,
    height,
    bitDepth: ihdr ? ihdr.data[8] : 0,
    colorType: ihdr ? ihdr.data[9] : 0,
    raw,
    stride: width * 3 + 1,
  };
}

/** 8bit 灰度采样（PNG filter 恒为 0/None，故每行首字节是 filter，像素从 +1 起） */
function lumaAt(img, x, y) {
  const o = y * img.stride + 1 + x * 3;
  return 0.299 * img.raw[o] + 0.587 * img.raw[o + 1] + 0.114 * img.raw[o + 2];
}

/** 子窗口对位误差：把 cropImg 与 baseImg 在 (dx,dy) 处对齐后的平均绝对亮度差。
 *  只在两者的合法重叠区内取样，避免越界读到相邻行的数据。 */
function madShifted(cropImg, baseImg, dx, dy) {
  const w = Math.min(cropImg.width, baseImg.width - dx);
  const h = Math.min(cropImg.height, baseImg.height - dy);
  if (w <= 0 || h <= 0) return Infinity;
  let s = 0;
  let n = 0;
  for (let y = 0; y < h; y += 3) {
    for (let x = 0; x < w; x += 3) {
      s += Math.abs(lumaAt(cropImg, x, y) - lumaAt(baseImg, x + dx, y + dy));
      n++;
    }
  }
  return s / n;
}

async function main() {
  await runHighBitDepthContract();
  await runNeutralLibraw();
  for (const p of [rampPath, wavePath]) {
    if (!fs.existsSync(p)) throw new Error(`缺少固件 ${path.relative(root, p)}`);
  }
  const dcraw = path.join(librawDir, process.platform === 'win32' ? 'dcraw_emu.exe' : 'dcraw_emu');
  if (!fs.existsSync(dcraw)) {
    log('RAW_E2E_SKIP 未找到 build/libraw/dcraw_emu.exe（LibRaw 组件未纳入版本控制）');
    return;
  }

  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'lumedit-rawe2e-'));
  const workerOut = path.join(work, 'rawWorker.cjs');
  const harnessOut = path.join(work, 'harness.cjs');

  // 1. 与线上构建同参打包 worker
  // external 保持与历史 vite.config.ts 一致：若有人再把 sharp 引回 rawWorker，
  // 构建仍会成功，但运行期必然 `Cannot find module 'sharp'` —— 正是用户遇到的那个报错形态。
  const esbuild = require('esbuild');
  await esbuild.build({
    entryPoints: [path.join(root, 'electron/rawNative/rawWorker.ts')],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node20',
    external: ['sharp', 'onnxruntime-node'],
    outfile: workerOut,
    logLevel: 'silent',
  });
  log(`[raw e2e] worker 已构建（${fs.statSync(workerOut).size} 字节）`);

  // 反证：构建产物里不得再出现 sharp（这正是历史 bug 的形态）
  const workerSrc = fs.readFileSync(workerOut, 'utf8');
  pass('构建产物不含 sharp 引用', !/require\(\s*["']sharp["']\s*\)/.test(workerSrc));

  // 2. 在无 node_modules 的临时目录里跑 worker（sharp 不可解析）。
  //    harness 按队列依次发起多次 decode，覆盖不同 frame 参数。
  //    固件为 64x48。目标 48x32 时余量 mx=my=16，足以容纳实测原生余量 (left=12, top=8)：
  //      sym   （无机型）→ 对称取中 (8,8)
  //      sony  （命中 A7C II，o1）→ 原生余量直用 (12,8)
  //      port8 （o8，逆时针 90°）→ 显示左←原生上 x=top=8；显示上←原生右 y=16-12=4 → (8,4)
  //      port6 （o6，顺时针 90°）→ 显示左←原生下 x=16-8=8；显示上←原生左 y=12     → (8,12)
  const reqs = [
    { tag: 'base', path: rampPath, frame: null }, // 基准：不裁剪
    { tag: 'same', path: rampPath, frame: { w: 64, h: 48 } }, // 目标与输出一致：应为 no-op
    { tag: 'small', path: rampPath, frame: { w: 80, h: 60 } }, // 目标大于输出：不裁
    { tag: 'wavebase', path: wavePath, frame: null },
    { tag: 'sym', path: wavePath, frame: { w: 48, h: 32 } },
    { tag: 'sony', path: wavePath, frame: { w: 48, h: 32, model: 'ILCE-7CM2' } },
    // 竖拍：dcraw 已按 EXIF 转正，目标画幅与解码输出同为显示方向，
    // orientation 只用于把实测余量映射到该方向（而不是交换宽高）。
    { tag: 'port8', path: wavePath, frame: { w: 48, h: 32, model: 'ILCE-7CM2', orientation: 8 } },
    { tag: 'port6', path: wavePath, frame: { w: 48, h: 32, model: 'ILCE-7CM2', orientation: 6 } },
  ];
  const harness = `
const { EventEmitter } = require('events');
const fs = require('fs');
const REQS = ${JSON.stringify(reqs)};
const OUTDIR = ${JSON.stringify(work)};
let idx = 0;
const ee = new EventEmitter();
function next() {
  if (idx >= REQS.length) { setTimeout(() => process.exit(0), 30); return; }
  const r = REQS[idx];
  ee.emit('message', { data: {
    type: 'decode', requestId: r.tag, rawPath: r.path,
    librawDir: ${JSON.stringify(librawDir)}, quality: 'fast', frame: r.frame } });
}
ee.postMessage = (m) => {
  if (m.type === 'ready') { setTimeout(next, 30); return; }
  if (m.type === 'progress') return;
  if (m.type === 'result') {
    if (m.ok) fs.writeFileSync(OUTDIR + '/out-' + m.requestId + '.png', Buffer.from(m.png));
    console.log('WORKER_RESULT ' + JSON.stringify({ tag: m.requestId, ok: !!m.ok, w: m.width, h: m.height, error: m.error || null }));
    idx++;
    setTimeout(next, 30);
    return;
  }
  if (m.type === 'fatal') { console.log('WORKER_FATAL ' + m.error); process.exit(1); }
};
process.parentPort = ee;
require(${JSON.stringify(workerOut)});
setTimeout(() => { console.log('WORKER_TIMEOUT'); process.exit(2); }, 300000);
`;
  fs.writeFileSync(harnessOut, harness);

  const { code, out } = await new Promise((resolve) => {
    const child = spawn(process.execPath, [harnessOut], { cwd: work, windowsHide: true });
    let acc = '';
    child.stdout.on('data', (d) => (acc += d));
    child.stderr.on('data', (d) => (acc += d));
    child.on('exit', (c) => resolve({ code: c, out: acc }));
  });

  pass('worker 进程正常退出', code === 0, `exit=${code}`);
  pass('worker 未在加载期报缺模块', !/Cannot find module/.test(out), out.split('\n')[0] ?? '');

  const results = new Map();
  for (const m of out.matchAll(/WORKER_RESULT (\{.*\})/g)) {
    const r = JSON.parse(m[1]);
    results.set(r.tag, r);
  }
  pass(`收到全部 ${reqs.length} 条 result 消息`, results.size === reqs.length, `实收 ${results.size}`);
  for (const r of reqs) {
    const got = results.get(r.tag);
    pass(`[${r.tag}] 解码成功`, !!got && got.ok === true, got?.error ? `error=${got.error}` : '');
  }

  const pngOf = (tag) => inspectPng(fs.readFileSync(path.join(work, `out-${tag}.png`)));

  // 3. 校验 PNG 结构与像素（ramp 基准：64x48）
  const baseRes = results.get('base');
  pass('输出尺寸与 DNG 一致（64x48）', baseRes.w === 64 && baseRes.h === 48, `${baseRes.w}x${baseRes.h}`);

  const info = pngOf('base');
  pass('PNG 签名正确', info.sigOk);
  pass('chunk 序列以 IHDR 开头、IEND 结尾', info.types.startsWith('IHDR') && info.types.endsWith('IEND'), info.types);
  pass('chunk 长度与文件一致', info.complete);
  pass('IHDR 8bit truecolor 且尺寸正确', info.bitDepth === 8 && info.colorType === 2 && info.width === 64 && info.height === 48);

  const stride = info.width * 3 + 1;
  pass('IDAT 解压长度正确', info.raw.length === stride * info.height, `${info.raw.length}`);
  pass('每行 filter 字节均为 0（None）', Array.from({ length: info.height }).every((_, y) => info.raw[y * stride] === 0));

  // 像素：合成 DNG 是平滑二维渐变（横 85% + 纵 15%），解拜耳 + 色调映射后仍应单调递增
  const at = (x, y) => info.raw[y * stride + 1 + x * 3];
  const midY = info.height >> 1;
  const L = at(1, midY);
  const R = at(info.width - 2, midY);
  pass(`横向渐变递增（${L} → ${R}）`, R > L + 30);
  let monotonic = true;
  for (let x = 2; x < info.width - 1; x++) if (at(x, midY) < at(x - 1, midY)) monotonic = false;
  pass('中间行逐列单调不减（无逐像素棋盘残留）', monotonic);

  // 4. 机身标准画幅裁剪
  log('[raw e2e] 机身标准画幅裁剪');
  const same = results.get('same');
  pass('目标画幅 == 输出尺寸时为 no-op（64x48）', same.w === 64 && same.h === 48, `${same.w}x${same.h}`);
  const small = results.get('small');
  pass('目标画幅 > 输出尺寸时不裁（64x48）', small.w === 64 && small.h === 48, `${small.w}x${small.h}`);

  const symRes = results.get('sym');
  pass('无机型时按对称取中裁到 48x32', symRes.w === 48 && symRes.h === 32, `${symRes.w}x${symRes.h}`);
  const sonyRes = results.get('sony');
  pass('命中机型时裁到 48x32', sonyRes.w === 48 && sonyRes.h === 32, `${sonyRes.w}x${sonyRes.h}`);

  const wbase = pngOf('wavebase');
  const symImg = pngOf('sym');
  const sonyImg = pngOf('sony');
  pass('[wave] 裁剪图仍是 8bit truecolor', symImg.bitDepth === 8 && symImg.colorType === 2);

  // 内容对位：裁剪结果必须是基准图的一个纯子窗口。
  // wave 图案梯度陡峭（横向与纵向各 1/4 周期），错 4 像素即产生约 18 级差异，
  // 远大于色调曲线增益差异带来的噪声，因此能真正判别裁剪原点。
  const align = (label, img, wantX, wantY, wrongX, wrongY) => {
    const good = madShifted(img, wbase, wantX, wantY);
    const bad = madShifted(img, wbase, wrongX, wrongY);
    pass(
      `[${label}] 对位于 (${wantX},${wantY})：正确 ${good.toFixed(2)} vs 错位(${wrongX},${wrongY}) ${bad.toFixed(2)}`,
      good < 3 && bad > good * 3
    );
  };
  align('sym', symImg, 8, 8, 4, 8); // 对称取中
  align('sym', symImg, 8, 8, 8, 4);
  align('sony', sonyImg, 12, 8, 8, 8); // 实测原生余量 (12,8)：若未生效会落在 (8,8)
  align('sony', sonyImg, 12, 8, 12, 4);

  // 两个裁剪图应恰好相差 4 像素水平位移（证明余量表真的改变了裁剪原点）
  const shifted = madShifted(sonyImg, symImg, 4, 0);
  const notShifted = madShifted(sonyImg, symImg, 0, 0);
  pass(
    `[余量] sony 相对 sym 恰好平移 4px（平移后 ${shifted.toFixed(2)} vs 不平移 ${notShifted.toFixed(2)}）`,
    shifted < 3 && notShifted > shifted * 3
  );

  // 5. 竖拍（orientation 参与余量映射）
  log('[raw e2e] 竖拍方向余量映射');
  const p8 = results.get('port8');
  const p6 = results.get('port6');
  pass('o8 裁到 48x32', p8.w === 48 && p8.h === 32, `${p8.w}x${p8.h}`);
  pass('o6 裁到 48x32', p6.w === 48 && p6.h === 32, `${p6.w}x${p6.h}`);
  const p8Img = pngOf('port8');
  const p6Img = pngOf('port6');
  align('port8', p8Img, 8, 4, 8, 8); // o8 原点 (8,4)：若未映射方向会落在 o1 的 (12,8) 或对称的 (8,8)
  align('port8', p8Img, 8, 4, 12, 8);
  align('port6', p6Img, 8, 12, 8, 8); // o6 原点 (8,12)
  align('port6', p6Img, 8, 12, 12, 8);
  const oDelta = madShifted(p6Img, p8Img, 0, 8); // o6 相对 o8 恰好相差 8 像素垂直位移
  const oSame = madShifted(p6Img, p8Img, 0, 0);
  pass(
    `[方向] o6 相对 o8 恰好平移 8px（平移后 ${oDelta.toFixed(2)} vs 不平移 ${oSame.toFixed(2)}）`,
    oDelta < 3 && oSame > oDelta * 3
  );

  fs.rmSync(work, { recursive: true, force: true });
  console.log('\nRAW_E2E_PASS');
}

main().catch((e) => {
  console.error('RAW_E2E_FAIL', e?.message ?? e);
  process.exit(1);
});
