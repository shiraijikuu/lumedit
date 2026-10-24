// 多重叠加真机 CDP：RAW 底图上叠加图层，验证「新加图层 + 调整参数（不透明度/位置/混合模式）」
// 在预览/导出同一管线里确实生效，且多图层不黑图。端口默认 9223（basic），可 argv[4] 覆盖。
// 用法：node test/smoke/cdp-blend.mjs [raw] [layer1] [layer2] [port]
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';

const RAW = process.argv[2] || 'E:/图片/7.7/raw/_DSC0426.ARW';
const L1 = process.argv[3] || 'E:/图片/7.24/jpg/_DSC0494.JPG';
const L2 = process.argv[4] || 'E:/图片/7.24/jpg/_DSC0488.JPG';
const PORT = process.argv[5] || '9223';
const OUT = path.join(os.tmpdir(), 'lumedit-blend');
fs.mkdirSync(OUT, { recursive: true });

const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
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

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];
async function run(name, expr) {
  try {
    const r = await evalJs(expr);
    if (r?.ok && r.thumb) { fs.writeFileSync(path.join(OUT, name + '.jpg'), Buffer.from(r.thumb, 'base64')); delete r.thumb; }
    console.log(`[${name}]`, JSON.stringify(r));
    results.push({ ...r, name });
  } catch (err) { console.log(`[${name}] FAIL`, err.message); results.push({ name, ok: false, error: err.message }); }
}

// 加载 RAW 底图 + 授权图层
await run('load-raw', `(async () => {
  await window.api.grantDragRead(${JSON.stringify(RAW)});
  await window.api.grantDragRead(${JSON.stringify(L1)});
  await window.api.grantDragRead(${JSON.stringify(L2)});
  const e = window.__lumedit.editor();
  const buf = await window.api.readBuffer(${JSON.stringify(RAW)});
  await e.loadImageObject(${JSON.stringify(RAW)}, 'raw.ARW', buf);
  return { name:'load-raw', ok: e.hasImage, ow: e.meta?.origWidth, oh: e.meta?.origHeight };
})()`);

// 无叠加基线
await run('base', `(async () => { const e = window.__lumedit.editor(); e.params.blend = { enabled:false, layers:[], position:'after-lut' }; await new Promise(r=>setTimeout(r,400)); const r = await window.__lumedit.exportPng(); return r.ok ? window.__thumb('base', r.bytes, r.width, r.height) : {ok:false,error:r.error}; })()`);

// 新加第 1 个图层（normal, opacity .35, 左半）
await run('layer1-low', `(async () => {
  const e = window.__lumedit.editor();
  e.params.blend = { enabled:true, position:'after-lut', layers:[
    { id:'L1', name:'l1', imagePath:${JSON.stringify(L1)}, mode:'normal', opacity:0.35, x:0.32, y:0.5, scale:0.6, rotation:0, flipH:false, flipV:false, visible:true } ] };
  await new Promise(r=>setTimeout(r,3000));
  const r = await window.__lumedit.exportPng();
  return r.ok ? window.__thumb('l1low', r.bytes, r.width, r.height) : {ok:false,error:r.error};
})()`);

// 调参：L1 全不透明 + 新加第 2 个图层（screen, 右侧）——若调参/新层生效，结果必须变化
await run('layer1-full-add2', `(async () => {
  const e = window.__lumedit.editor();
  e.params.blend = { enabled:true, position:'after-lut', layers:[
    { id:'L1', name:'l1', imagePath:${JSON.stringify(L1)}, mode:'normal', opacity:1, x:0.3, y:0.5, scale:0.6, rotation:0, flipH:false, flipV:false, visible:true },
    { id:'L2', name:'l2', imagePath:${JSON.stringify(L2)}, mode:'screen', opacity:0.8, x:0.72, y:0.5, scale:0.55, rotation:0, flipH:false, flipV:false, visible:true } ] };
  await new Promise(r=>setTimeout(r,3500));
  const r = await window.__lumedit.exportPng();
  return r.ok ? window.__thumb('l1full2', r.bytes, r.width, r.height) : {ok:false,error:r.error};
})()`);

// 断言
const base = results.find((r) => r.name === 'base');
const low = results.find((r) => r.name === 'layer1-low');
const full = results.find((r) => r.name === 'layer1-full-add2');
let fail = 0;
const check = (cond, msg) => { console.log((cond ? 'PASS' : 'FAIL') + '  ' + msg); if (!cond) fail++; };
check(base?.ok && base.width === 7008, 'RAW 基线导出 7008 宽');
check(low?.ok && Math.abs((low.size ?? 0) - (base?.size ?? 0)) > 200000, '新加图层 1 后输出变化（>200KB）');
check(full?.ok && Math.abs((full.size ?? 0) - (low?.size ?? 0)) > 200000, '调整不透明度+新加图层 2 后输出再次变化（调参生效）');
check(full?.ok && full.width === base?.width && full.height === base?.height, '多图层导出尺寸与底图一致（不黑图/不裁切）');
console.log('\nout dir:', OUT);
ws.close();
process.exit(fail ? 1 : 0);
