// 液化 / 修饰的撤销与旧工程迁移回归测试。
//
// 背景：ensureParams 原先完全没有 liquify / retouch 分支，它从 defaultEditParams 克隆，
// 而默认值是空笔画 —— 于是任何走 restoreParams 的路径（撤销、重做、预设、会话恢复、
// 打开工程）都会把液化/修饰的全部笔画清空。restoreParams 也只恢复了调色分组。
//
// 断言：
//   1. 撤销一笔修饰真的生效
//   2. 撤销后液化笔画仍在（没被清空）
//   3. 旧工程的归一化 radius 被迁移成文档像素直径 size（= radius × 图像长边 × 2）
//   4. 迁移补 density 默认 50、移除旧字段 radius
//   5. 重做把修饰笔画还回来，且液化仍在
//
// 用法：node test/smoke/cdp-liquify-undo.mjs [打包版 LumEdit.exe 路径]
import { spawn } from 'node:child_process';
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';

const EXE = process.argv[2] || 'E:/lumedit-dist/basic/win-unpacked/LumEdit.exe';
const USERDIR = 'E:/codex/lumedit/test/fixtures/_liq-undo-userdata';
const IMG = 'E:/codex/lumedit/docs/screenshots/app-main.png';
const BRIDGE = 17955;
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
  if (!opened) throw new Error('开图失败');
  await sleep(4000);

  const meta = (await call('image.meta', {})).result || {};
  const longPx = Math.max(meta.width || 0, meta.height || 0, meta.origWidth || 0, meta.origHeight || 0);

  const get = async () => (await call('params.get', {})).result || {};
  const dump = async (tag) => {
    const r = await get();
    const lq = r.liquify || {};
    const st0 = (lq.strokes || [])[0];
    console.log(
      `[${tag}] 液化=${(lq.strokes || []).length}笔 修饰=${(r.retouch?.strokes || []).length}笔 exposure=${r.adjust?.exposure} ` +
      `st0=${JSON.stringify(st0 && { size: st0.size, radius: st0.radius, density: st0.density })}`
    );
    return r;
  };

  // ---- A：旧格式液化笔画（只有归一化 radius）----
  const legacyStroke = { mode: 'push', points: [0.40, 0.5, 0.55, 0.5], radius: 0.1, strength: 0.6 };
  await call('params.set', { patch: { liquify: { enabled: true, amount: 1, strokes: [legacyStroke] } } });
  await sleep(1200);
  await dump('A 旧格式液化后');

  // ---- B：再压一次栈（修饰笔画），制造可撤销的一步 ----
  await call('params.set', {
    patch: { retouch: { enabled: true, strokes: [{ kind: 'heal', points: [0.5, 0.5], radius: 0.02, hardness: 0.5, opacity: 1, dx: 0, dy: 0 }] } },
  });
  await sleep(1200);
  const before = await dump('B 加修饰后');

  ok('写入后 params 里是旧格式（只有 radius，没有 size）',
    (before.liquify?.strokes || []).length === 1 &&
    before.liquify.strokes[0].radius === 0.1 &&
    before.liquify.strokes[0].size === undefined,
    JSON.stringify({ radius: before.liquify?.strokes?.[0]?.radius, size: before.liquify?.strokes?.[0]?.size }));

  // ---- C：撤销 → 回到 A 之后（应保留液化 1 笔、修饰 0 笔），并完成迁移 ----
  await call('history.undo', {});
  await sleep(2000);
  const after = await dump('undo 后');

  const afterStrokes = after.liquify?.strokes || [];
  const st = afterStrokes[0] || {};
  const expectSize = 0.1 * longPx * 2;

  ok('撤销生效：修饰笔画被撤销掉', (after.retouch?.strokes || []).length === 0,
    `修饰 ${(after.retouch?.strokes || []).length} 笔`);
  ok('撤销后液化笔画仍在（没被 ensureParams 清空）', afterStrokes.length === 1,
    `液化 ${afterStrokes.length} 笔`);
  ok('旧归一化 radius 迁移为文档像素直径 size',
    typeof st.size === 'number' && Math.abs(st.size - expectSize) / expectSize < 0.02,
    `size=${st.size} 期望≈${expectSize.toFixed(0)}（长边 ${longPx}）`);
  ok('迁移后 density 补默认 50', st.density === 50, `density=${st.density}`);
  ok('迁移后旧字段 radius 已移除', st.radius === undefined, `radius=${st.radius}`);

  // ---- D：重做 → 回到 B（修饰 1 笔 + 液化 1 笔）----
  await call('history.redo', {});
  await sleep(2000);
  const redone = await dump('redo 后');
  ok('重做生效：修饰笔画回来了', (redone.retouch?.strokes || []).length === 1,
    `修饰 ${(redone.retouch?.strokes || []).length} 笔`);
  ok('重做后液化笔画仍在', (redone.liquify?.strokes || []).length === 1,
    `液化 ${(redone.liquify?.strokes || []).length} 笔`);
} catch (err) {
  ok('测试执行', false, String((err && err.message) || err).slice(0, 200));
} finally {
  sock?.destroy();
  app?.kill();
  await sleep(2000);
  try { fs.rmSync(USERDIR, { recursive: true, force: true }); } catch { /* ignore */ }
}

console.log(results.join('\n'));
const failed = results.filter((r) => r.startsWith('FAIL')).length;
console.log(`\n${results.length - failed} 通过 / ${failed} 失败`);
process.exit(failed ? 1 : 0);
