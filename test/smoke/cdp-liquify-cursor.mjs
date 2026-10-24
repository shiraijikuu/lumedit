// 液化笔刷光圈回归测试。
//
// 背景：液化此前完全没有画布光标（修饰工具有），用户根本看不见笔刷多大；
// 而且笔刷大小当时是归一化半径，无法对照 PS 的像素值。
//
// 断言：
//   1. 液化模式下画布出现光圈
//   2. 光圈直径 = 文档像素换算的舞台百分比（size / 图像长边）
//   3. 笔刷值翻倍时光圈跟着翻倍
//   4. 退出液化模式后光圈消失
//
// 用法：node test/smoke/cdp-liquify-cursor.mjs [打包版 LumEdit.exe 路径]
import { spawn } from 'node:child_process';
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';

const EXE = process.argv[2] || 'E:/lumedit-dist/basic/win-unpacked/LumEdit.exe';
const USERDIR = 'E:/codex/lumedit/test/fixtures/_liq-cursor-userdata';
const IMG = 'E:/codex/lumedit/docs/screenshots/app-main.png';
const BRIDGE = 17962;
const CDP = 9223;
const CFG = path.join(USERDIR, 'mcp-bridge.json');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const results = [];
const ok = (name, pass, extra = '') =>
  results.push(`${pass ? 'PASS' : 'FAIL'}  ${name}${extra ? '  ' + extra : ''}`);

fs.rmSync(USERDIR, { recursive: true, force: true });
fs.mkdirSync(USERDIR, { recursive: true });

const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
env.LUMEDIT_MCP_BRIDGE = '1';
env.LUMEDIT_MCP_PORT = String(BRIDGE);
env.LUMEDIT_CDP = '1';
const logFd = fs.openSync(path.join(USERDIR, 'app.log'), 'w');

const app = spawn(EXE, [
  `--user-data-dir=${USERDIR}`,
  '--use-gl=angle', '--use-angle=swiftshader',
  '--enable-unsafe-swiftshader', '--no-sandbox',
  `--remote-debugging-port=${CDP}`,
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

const sock = net.connect({ host: '127.0.0.1', port: BRIDGE });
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
    let m; try { m = JSON.parse(l); } catch { continue; }
    if (m.authed !== undefined && authRes) { const r = authRes; authRes = null; r(m); continue; }
    const p = pending.get(m.id); if (p) { pending.delete(m.id); p(m); }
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

let ws = null;
for (let i = 0; i < 60; i++) {
  try {
    const list = await (await fetch(`http://127.0.0.1:${CDP}/json`)).json();
    const page = list.filter((t) => t.type === 'page' && !t.url.startsWith('devtools://')).pop();
    if (page) {
      ws = new WebSocket(page.webSocketDebuggerUrl);
      await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
      break;
    }
  } catch { /* retry */ }
  await sleep(1000);
}
if (!ws) { console.log('CDP 连不上'); app.kill(); process.exit(1); }

let cid = 0; const cp = new Map();
ws.onmessage = (ev) => {
  const m = JSON.parse(ev.data);
  const p = cp.get(m.id); if (p) { cp.delete(m.id); p(m); }
};
const evalJs = (expr) => new Promise((res) => {
  const i = ++cid;
  cp.set(i, (m) => res(m.result?.result?.value));
  ws.send(JSON.stringify({ id: i, method: 'Runtime.evaluate', params: { expression: expr, returnByValue: true, awaitPromise: true } }));
});

try {
  await call('app.meta', {});
  await sleep(3000);
  for (let i = 0; i < 4; i++) {
    const r = await call('image.open', { path: IMG }, 60000);
    if (r?.result?.ok) break;
    await sleep(3000);
  }
  await sleep(4000);

  const meta = (await call('image.meta', {})).result || {};
  const longPx = Math.max(meta.width || 0, meta.height || 0, meta.origWidth || 0, meta.origHeight || 0);
  console.log('图像长边 =', longPx);

  // 进入液化模式 + 设笔刷 100px，再把指针移到画布中心
  const enter = await evalJs(`(() => {
    const a = document.querySelector('#app')?.__vue_app__;
    const st = a?.config?.globalProperties?.$pinia?._s?.get('editor');
    if (!st) return 'NO_STORE';
    st.setLiquifyEnabled(true);
    st.setLiquifyBrushSize(100);
    if (!st.liquifyActive) st.toggleLiquifyActive();
    const vp = document.querySelector('.canvas-viewport');
    const c = document.querySelector('.canvas-viewport canvas');
    if (!vp || !c) return 'NO_CANVAS';
    const r = c.getBoundingClientRect();
    vp.dispatchEvent(new PointerEvent('pointermove', {
      clientX: r.left + r.width / 2, clientY: r.top + r.height / 2, bubbles: true,
    }));
    return 'OK';
  })()`);
  console.log('进入液化:', enter);
  await sleep(800);

  const read = async () => evalJs(`(() => {
    const el = document.querySelector('.liquify-brush');
    if (!el) return null;
    return JSON.stringify({ w: parseFloat(el.style.width), h: parseFloat(el.style.height) });
  })()`);

  const b100 = await read();
  const w100 = b100 ? JSON.parse(b100).w : 0;
  const expect100 = (100 / longPx) * 100;
  ok('液化模式下画布出现笔刷光圈', !!b100, b100 || '未找到 .liquify-brush');
  ok('光圈直径 = 文档像素换算的舞台百分比（size=100）',
    b100 && Math.abs(w100 - expect100) / expect100 < 0.02,
    `实测 ${w100?.toFixed(2)}% 期望 ${expect100.toFixed(2)}%`);

  // 改成 200px，光圈应翻倍
  await evalJs(`(() => {
    const st = document.querySelector('#app').__vue_app__.config.globalProperties.$pinia._s.get('editor');
    st.setLiquifyBrushSize(200);
  })()`);
  await sleep(600);
  const b200 = await read();
  const w200 = b200 ? JSON.parse(b200).w : 0;
  ok('笔刷改成 200px 后光圈翻倍', w200 > 0 && Math.abs(w200 / w100 - 2) < 0.05,
    `${w100?.toFixed(2)}% → ${w200?.toFixed(2)}%`);

  // 退出液化模式，光圈应消失
  await evalJs(`(() => {
    const st = document.querySelector('#app').__vue_app__.config.globalProperties.$pinia._s.get('editor');
    if (st.liquifyActive) st.toggleLiquifyActive();
  })()`);
  await sleep(600);
  const gone = await read();
  ok('退出液化模式后光圈消失', gone === null, String(gone));
} catch (err) {
  ok('测试执行', false, String((err && err.message) || err).slice(0, 200));
} finally {
  ws?.close();
  sock?.destroy();
  app?.kill();
  await sleep(2000);
  try { fs.rmSync(USERDIR, { recursive: true, force: true }); } catch { /* ignore */ }
}

console.log(results.join('\n'));
const failed = results.filter((r) => r.startsWith('FAIL')).length;
console.log(`\n${results.length - failed} 通过 / ${failed} 失败`);
process.exit(failed ? 1 : 0);
