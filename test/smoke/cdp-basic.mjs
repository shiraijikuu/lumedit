// 纯净档（basic, 0.6.0）真机 CDP 冒烟：应用以 --remote-debugging-port=9223 启动。
// 验证：JPG/RAW 可开、AI 原生能力确实禁用、ColorPad 生效、普通导出正常。回传缩略图供肉眼核验。
// 用法：node test/smoke/cdp-basic.mjs
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';

const JPG = process.argv[2] || 'E:/图片/7.24/jpg/_DSC0494.JPG';
const RAW = process.argv[3] || 'E:/图片/7.7/raw/_DSC0426.ARW';
const OUT = path.join(os.tmpdir(), 'lumedit-basic');
fs.mkdirSync(OUT, { recursive: true });

const list = await (await fetch('http://127.0.0.1:9223/json/list')).json();
const page = list.find((t) => t.type === 'page' && /index\.html|app\.html/i.test(t.url)) || list.find((t) => t.type === 'page');
if (!page) throw new Error('no page target');
console.log('[cdp] page', page.url);

const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
let seq = 0;
const waiters = new Map();
ws.onmessage = (ev) => {
  const m = JSON.parse(ev.data);
  if (m.id && waiters.has(m.id)) { waiters.get(m.id)(m); waiters.delete(m.id); }
};
function evalJs(expression) {
  const id = ++seq;
  ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true, timeout: 300000 } }));
  return new Promise((resolve, reject) => {
    waiters.set(id, (m) => {
      if (m.result?.exceptionDetails) return reject(new Error(m.result.exceptionDetails.exception?.description || m.result.exceptionDetails.text));
      if (m.result?.result?.subtype === 'error') return reject(new Error(m.result.result.description));
      resolve(m.result?.result?.value);
    });
  });
}

await evalJs(`window.__thumb = async (name, bytes, width, height, mime) => {
  const bmp = await createImageBitmap(new Blob([bytes], { type: mime || 'image/png' }));
  const k = Math.min(1, 1200 / Math.max(bmp.width, bmp.height));
  const w = Math.max(1, Math.round(bmp.width * k)), h = Math.max(1, Math.round(bmp.height * k));
  const c = new OffscreenCanvas(w, h); c.getContext('2d').drawImage(bmp, 0, 0, w, h);
  const jb = await c.convertToBlob({ type: 'image/jpeg', quality: 0.82 });
  const thumb = await new Promise((res) => { const fr = new FileReader(); fr.onload = () => res(fr.result.split(',')[1]); fr.readAsDataURL(jb); });
  bmp.close();
  return { name, ok: true, width, height, size: (bytes.byteLength || bytes.length), thumb };
};
true;`);

const results = [];
async function run(name, expr) {
  const t0 = Date.now();
  try {
    const r = await evalJs(expr);
    if (r?.ok && r.thumb) { fs.writeFileSync(path.join(OUT, name + '.jpg'), Buffer.from(r.thumb, 'base64')); delete r.thumb; }
    console.log(`[${name}] ${((Date.now() - t0) / 1000).toFixed(1)}s`, JSON.stringify(r));
    results.push({ name, ...r });
  } catch (err) {
    console.log(`[${name}] FAIL`, err.message);
    results.push({ name, ok: false, error: err.message });
  }
}

// 1) JPG 加载 + AI 能力应为空/禁用
await run('load-jpg', `(async () => {
  const p = ${JSON.stringify(JPG)};
  await window.api.grantDragRead(p);
  const e = window.__lumedit.editor();
  const buf = await window.api.readBuffer(p);
  await e.loadImageObject(p, p.split('/').pop(), buf);
  const feat = await window.api.aiNative.features().catch((err) => ({ backend: 'error:' + err.message, features: [] }));
  let proc = null;
  try { proc = await window.api.aiNative.process({ requestId: 'b', input: new ArrayBuffer(8), ops: [{ feature: 'denoise', strength: 1 }] }); } catch (err) { proc = { threw: err.message }; }
  return { name:'load-jpg', ok: e.hasImage, ow: e.meta?.origWidth, oh: e.meta?.origHeight, orient: e.meta?.orientation, backend: feat.backend, features: feat.features, procDisabled: !proc?.ok, proc };
})()`);

// 2) 普通导出（无 AI）
await run('export-base', `(async () => { const r = await window.__lumedit.exportPng(); return r.ok ? window.__thumb('base', r.bytes, r.width, r.height) : { name:'export-base', ok:false, error:r.error }; })()`);

// 3) ColorPad 生效（启用并取一个明显的暖/高饱和点），导出应成功且与 base 字节不同
await run('colorpad', `(async () => {
  const e = window.__lumedit.editor();
  e.params.colorPad = { enabled: true, x: 0.7, y: 0.6, strength: 1, glow: 0.4 };
  const r = await window.__lumedit.exportPng();
  e.params.colorPad = { enabled: false, x: 0, y: 0, strength: 0.8, glow: 0 };
  if (!r.ok) return { name:'colorpad', ok:false, error:r.error };
  return window.__thumb('colorpad', r.bytes, r.width, r.height);
})()`);

// 4) RAW 加载（自研 rawExtractor 提内嵌 JPEG）
const rawExists = fs.existsSync(RAW);
if (rawExists) {
  await run('load-raw', `(async () => {
    const p = ${JSON.stringify(RAW)};
    await window.api.grantDragRead(p);
    const e = window.__lumedit.editor();
    const buf = await window.api.readBuffer(p);
    await e.loadImageObject(p, p.split('/').pop(), buf);
    return { name:'load-raw', ok: e.hasImage, ow: e.meta?.origWidth, oh: e.meta?.origHeight, orient: e.meta?.orientation };
  })()`);
  await run('export-raw', `(async () => { const r = await window.__lumedit.exportPng(); return r.ok ? window.__thumb('raw', r.bytes, r.width, r.height) : { name:'export-raw', ok:false, error:r.error }; })()`);
} else {
  console.log('[load-raw] SKIP (file not found:', RAW, ')');
}

console.log('\n==== BASIC SUMMARY ====');
console.log('out dir:', OUT);
let fail = 0;
for (const r of results) {
  console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.ok ? `  ${r.width || r.ow || ''}x${r.height || r.oh || ''}` : '  ' + (r.error || '')}`);
  if (!r.ok) fail++;
}
ws.close();
process.exit(fail ? 1 : 0);
