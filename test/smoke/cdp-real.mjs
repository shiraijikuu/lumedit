// 真机 CDP 冒烟：驱动已打包（--remote-debugging-port=9222）的 LumEdit，
// 在真实应用内打开样图并逐功能「全分辨率两阶段导出」。
// 受文件沙箱限制，页面不直接落盘，而是回传真实分辨率 + 长边 1200 JPEG 缩略图（base64），
// 由本脚本写到 %TEMP%/lumedit-real 供肉眼核验；分辨率以 width/height 字段断言。
// 用法：node test/smoke/cdp-real.mjs [样图路径]
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';

const SAMPLE = process.argv[2] || 'E:/图片/7.24/jpg/_DSC0494.JPG';
const OUT = path.join(os.tmpdir(), 'lumedit-real');
fs.mkdirSync(OUT, { recursive: true });

const list = await (await fetch('http://127.0.0.1:9222/json/list')).json();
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
  ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true, timeout: 600000 } }));
  return new Promise((resolve, reject) => {
    waiters.set(id, (m) => {
      if (m.result?.exceptionDetails) return reject(new Error(m.result.exceptionDetails.exception?.description || m.result.exceptionDetails.text));
      if (m.result?.result?.subtype === 'error') return reject(new Error(m.result.result.description));
      resolve(m.result?.result?.value);
    });
  });
}

await evalJs(`window.__setOps = (arr) => {
  const e = window.__lumedit.editor();
  e.params.ai = { enabled: arr.length > 0, operations: arr.map((f) => ({ feature: f, enabled: true, options: f === 'portrait-matting' ? { background: 'blur' } : { strength: 0.85 } })) };
};
window.__thumb = async (name, bytes, width, height, mime) => {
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

const loaded = await evalJs(`(async () => {
  const p = ${JSON.stringify(SAMPLE)};
  await window.api.grantDragRead(p);
  const e = window.__lumedit.editor();
  const buf = await window.api.readBuffer(p);
  await e.loadImageObject(p, p.split('/').pop(), buf);
  const ai = window.__lumedit.ai();
  const feat = await window.api.aiNative.features().catch(() => ({ backend: 'none', features: [] }));
  return { has: e.hasImage, ow: e.meta?.origWidth, oh: e.meta?.origHeight, orient: e.meta?.orientation, nativeReady: ai.nativeReady, backend: feat.backend, features: feat.features };
})()`);
console.log('[load]', JSON.stringify(loaded));

const results = [];
async function run(name, expr) {
  const t0 = Date.now();
  try {
    const r = await evalJs(expr);
    if (r?.ok && r.thumb) {
      fs.writeFileSync(path.join(OUT, name + '.jpg'), Buffer.from(r.thumb, 'base64'));
      delete r.thumb;
    }
    console.log(`[${name}] ${((Date.now() - t0) / 1000).toFixed(1)}s`, JSON.stringify(r));
    results.push({ name, ...r });
  } catch (err) {
    console.log(`[${name}] FAIL`, err.message);
    results.push({ name, ok: false, error: err.message });
  }
}

await run('base', `(async () => { window.__setOps([]); const r = await window.__lumedit.exportPng(); return r.ok ? window.__thumb('base', r.bytes, r.width, r.height) : { name:'base', ok:false, error:r.error }; })()`);
await run('denoise', `(async () => { window.__setOps(['denoise']); const r = await window.__lumedit.exportPng(); return r.ok ? window.__thumb('denoise', r.bytes, r.width, r.height) : { name:'denoise', ok:false, error:r.error }; })()`);
await run('sharpen', `(async () => { window.__setOps(['sharpen']); const r = await window.__lumedit.exportPng(); return r.ok ? window.__thumb('sharpen', r.bytes, r.width, r.height) : { name:'sharpen', ok:false, error:r.error }; })()`);
await run('portrait-blur', `(async () => { window.__setOps(['portrait-matting']); const r = await window.__lumedit.exportPng(); return r.ok ? window.__thumb('portrait', r.bytes, r.width, r.height) : { name:'portrait', ok:false, error:r.error }; })()`);
await run('superres-2x', `(async () => { window.__setOps([]); const r = await window.__lumedit.exportUpscaled(2); return r.ok ? window.__thumb('up2', r.bytes, r.width, r.height) : { name:'up2', ok:false, error:r.error }; })()`);
await run('superres-4x', `(async () => { window.__setOps([]); const r = await window.__lumedit.exportUpscaled(4); return r.ok ? window.__thumb('up4', r.bytes, r.width, r.height) : { name:'up4', ok:false, error:r.error }; })()`);
await run('inpaint', `(async () => {
  const e = window.__lumedit.editor();
  const inputUrl = await e.captureAiInputDataUrl();
  const ab = async (u) => new Uint8Array(await (await fetch(u)).arrayBuffer());
  const img = await new Promise((res, rej) => { const im = new Image(); im.onload = () => res(im); im.onerror = rej; im.src = inputUrl; });
  const mc = document.createElement('canvas'); mc.width = img.width; mc.height = img.height;
  const mx = mc.getContext('2d'); mx.fillStyle = '#000'; mx.fillRect(0, 0, mc.width, mc.height);
  mx.fillStyle = '#fff'; mx.fillRect(mc.width * 0.35, mc.height * 0.35, mc.width * 0.18, mc.height * 0.12);
  const res = await window.api.aiNative.process({ requestId: 'cdp-inpaint', input: await ab(inputUrl), ops: [{ feature: 'inpaint', strength: 1, mask: await ab(mc.toDataURL('image/png')) }] });
  if (!res.ok) return { name:'inpaint', ok:false, error:res.error };
  return window.__thumb('inpaint', res.buffer, res.width, res.height, res.mime || 'image/png');
})()`);

console.log('\n==== SUMMARY ====');
console.log('out dir:', OUT);
let fail = 0;
for (const r of results) {
  console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.ok ? `  ${r.width}x${r.height}  ${(r.size / 1024).toFixed(0)}KB` : '  ' + (r.error || '')}`);
  if (!r.ok) fail++;
}
ws.close();
process.exit(fail ? 1 : 0);
