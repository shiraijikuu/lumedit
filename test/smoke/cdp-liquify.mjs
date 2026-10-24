// 液化「推拉」回归测试。
//
// 背景（2026-10-21 实测发现）：
// buildWarpField 里 push 取的是「相邻两个顶点之间的段增量」，而 UI 每 0.006 归一化
// 距离就落一个点（liquifyAddPoint 的抽稀阈值）——跨度 0.4 的拖动会被切成约 66 段，
// 一段只剩 0.006，整笔位移只剩 2~5px，用户感觉推拉完全没效果。
// 同时位移被 w 归一化，把 f 的 smoothstep 软衰减整个约掉，笔刷内是平台、到边界硬切。
//
// 断言三件事：
//   1. 位移量与顶点密度无关（同一条路径，2 顶点和 66 顶点应给出同等峰值位移）
//   2. 位移沿垂直于笔画方向平滑衰减，不是硬边
//   3. 笔刷大小是文档像素直径（size=82 → 影响跨度约 82px），对齐 PS 的 Brush Size
//
// 用法：node test/smoke/cdp-liquify.mjs [打包版 LumEdit.exe 路径]

import { spawn } from 'node:child_process';
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require2 = createRequire(import.meta.url);
const sharp = require2('sharp');

const EXE = process.argv[2] || 'E:/lumedit-dist/basic/win-unpacked/LumEdit.exe';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const USERDIR = path.join(ROOT, 'test/fixtures/_liq-userdata');
const IMG = path.join(ROOT, 'test/fixtures/_liq-gradient.png');
const BRIDGE = 17930;
const CFG = path.join(USERDIR, 'mcp-bridge.json');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const W = 512, H = 512;
const SCALE = 200 / (W - 1); // 渐变斜率：像素差 / SCALE = 位移像素

const results = [];
const ok = (name, pass, extra = '') => results.push(`${pass ? 'PASS' : 'FAIL'}  ${name}${extra ? '  ' + extra : ''}`);

fs.rmSync(USERDIR, { recursive: true, force: true });
fs.mkdirSync(USERDIR, { recursive: true });

// 水平渐变测试图：位移量 d 与像素差成正比（d = diff / SCALE），
// 不像条纹图那样「一格就饱和」，可以直接量出位移幅度。
{
  const raw = Buffer.alloc(W * H * 3);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const v = Math.round(20 + (200 * x) / (W - 1));
      const i = (y * W + x) * 3;
      raw[i] = v; raw[i + 1] = v; raw[i + 2] = v;
    }
  }
  await sharp(raw, { raw: { width: W, height: H, channels: 3 } }).png().toFile(IMG);
}

const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
env.LUMEDIT_MCP_BRIDGE = '1';
env.LUMEDIT_MCP_PORT = String(BRIDGE);
const logFd = fs.openSync(path.join(USERDIR, 'app.log'), 'w');
let app = null;
let sock = null;

try {
  app = spawn(EXE, [
    `--user-data-dir=${USERDIR}`,
    '--use-gl=angle', '--use-angle=swiftshader',
    '--enable-unsafe-swiftshader', '--no-sandbox',
  ], { env, stdio: ['ignore', logFd, logFd] });

  let token = '';
  for (let i = 0; i < 90; i++) {
    const up = await new Promise((r) => {
      const s = net.connect({ host: '127.0.0.1', port: BRIDGE }, () => { s.destroy(); r(true); });
      s.on('error', () => r(false));
    });
    if (up) {
      try { token = JSON.parse(fs.readFileSync(CFG, 'utf8')).token; } catch { token = ''; }
      if (token) break;
    }
    await sleep(1000);
  }
  if (!token) throw new Error('桥接未起来');

  sock = net.connect({ host: '127.0.0.1', port: BRIDGE });
  sock.setEncoding('utf8');
  sock.on('error', () => {});
  let buf = ''; const pending = new Map(); let seq = 0; let authRes = null;
  sock.on('data', (c) => {
    buf += c;
    let nl;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const l = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!l) continue;
      let m;
      try { m = JSON.parse(l); } catch { continue; }
      if (m.authed !== undefined && authRes) { const r = authRes; authRes = null; r(m); continue; }
      const p = pending.get(m.id);
      if (p) { pending.delete(m.id); p(m); }
    }
  });
  const call = (method, args = {}, timeout = 120000) => {
    const id = String(++seq);
    return new Promise((res) => {
      const t = setTimeout(() => { pending.delete(id); res({ __timeout: method }); }, timeout);
      pending.set(id, (m) => { clearTimeout(t); res(m); });
      sock.write(JSON.stringify({ id, method, args }) + '\n');
    });
  };
  await new Promise((r) => sock.on('connect', r));
  sock.write(JSON.stringify({ token }) + '\n');
  await new Promise((r) => { authRes = r; setTimeout(() => r({ err: 'auth timeout' }), 15000); });

  await call('app.meta', {});
  await sleep(3000);
  let opened = false;
  for (let i = 0; i < 4 && !opened; i++) {
    const r = await call('image.open', { path: IMG }, 60000);
    opened = !!(r && r.result && r.result.ok);
    if (!opened) await sleep(3000);
  }
  if (!opened) throw new Error('测试图打开失败');
  for (let i = 0; i < 60; i++) {
    const h = await call('analyze.histogram', {});
    if (h.result && h.result.hasFrame) break;
    await sleep(500);
  }

  /** 导出并解码成灰度 raw；应用只回传字节，落盘由调用方负责 */
  async function grab(tag) {
    const r = await call('export.image', { format: 'png', path: `${tag}.png` });
    const res = r.result ?? r;
    if (!res || !res.base64) throw new Error('导出失败：' + JSON.stringify(res).slice(0, 120));
    const buf = Buffer.from(res.base64, 'base64');
    return await sharp(buf).greyscale().raw().toBuffer();
  }

  async function setPush(nVerts) {
    const pts = [];
    for (let i = 0; i < nVerts; i++) pts.push(0.30 + (0.40 * i) / (nVerts - 1), 0.50);
    await call('params.set', {
      patch: {
        liquify: {
          enabled: true, amount: 1,
          strokes: [{ mode: 'push', points: pts, size: 82, density: 50, strength: 0.6 }],
        },
      },
    });
    await sleep(2500);
  }

  const base = await grab('liq-base');

  // 1) 位移量与顶点密度无关
  await setPush(2);
  const p2 = await grab('liq-push2');
  await setPush(66);
  const p66 = await grab('liq-push66');

  const peak = (b) => {
    let mx = 0;
    for (let i = 0; i < b.length; i++) { const d = Math.abs(b[i] - base[i]); if (d > mx) mx = d; }
    return mx / SCALE; // 换算成像素
  };
  const d2 = peak(p2);
  const d66 = peak(p66);
  ok('push 有实际位移（2 顶点）', d2 > 40, `峰值 ${d2.toFixed(0)}px`);
  ok('push 位移不随顶点密度衰减（66 顶点）', d66 > 40, `峰值 ${d66.toFixed(0)}px`);
  ok('两种密度位移量一致', Math.abs(d2 - d66) / Math.max(d2, 1) < 0.1,
    `2顶点 ${d2.toFixed(0)}px vs 66顶点 ${d66.toFixed(0)}px`);

  // 2) 垂直方向平滑衰减（不是硬边）
  const dispAt = (b, x, y) => Math.abs(b[y * W + x] - base[y * W + x]) / SCALE;
  const prof = [0, 16, 32, 38, 46].map((dy) => (dispAt(p2, 256, 256 - dy) + dispAt(p2, 256, 256 + dy)) / 2);
  ok('位移沿垂直方向单调衰减', prof[0] > prof[1] && prof[1] > prof[2] && prof[2] > prof[3],
    prof.map((v) => v.toFixed(0) + 'px').join(' > '));
  ok('笔刷外侧无位移（无硬边外溢）', prof[4] < 1, `${prof[4].toFixed(1)}px`);

  // 3) 笔刷直径 = 文档像素：size=82 时 y 向影响跨度应约 82px（半径 41）
  {
    const thr = 0.05 * Math.max(...prof);
    let yTop = -1;
    let yBot = -1;
    for (let y = 0; y < H; y++) {
      if (dispAt(p2, 256, y) >= thr) {
        if (yTop < 0) yTop = y;
        yBot = y;
      }
    }
    const span = yBot - yTop + 1;
    ok('笔刷直径符合文档像素语义（size=82）', span > 55 && span < 115, `y 向实测跨度 ${span}px`);
  }
} catch (err) {
  ok('测试执行', false, String(err && err.message || err).slice(0, 200));
} finally {
  sock?.destroy();
  app?.kill();
  await sleep(2000);
  try { fs.rmSync(USERDIR, { recursive: true, force: true }); } catch { /* ignore */ }
  try { fs.rmSync(IMG, { force: true }); } catch { /* ignore */ }
}

console.log(results.join('\n'));
const failed = results.filter((r) => r.startsWith('FAIL')).length;
console.log(`\n${results.length - failed} 通过 / ${failed} 失败`);
process.exit(failed ? 1 : 0);
