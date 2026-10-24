// AI 档综合真机 CDP（端口 9222）：
//  1) 取消「进行中」的 4× 超分导出（必须在远小于完整耗时内返回，且标记取消）
//  2) 取消后应用仍可正常导出（会话/Worker 已清理，不卡死）
//  3) JPEG / WebP / PNG 编码魔数正确
//  4) AI 一键调色（纯算法）会改变 adjust 参数并成功导出
// 用法：node test/smoke/cdp-misc.mjs [样图]
const SAMPLE = process.argv[2] || 'E:/图片/7.24/jpg/_DSC0494.JPG';
const PORT = process.argv[3] || '9222';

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
      if (m.result?.exceptionDetails) return resolve({ __threw: true, message: m.result.exceptionDetails.exception?.description || m.result.exceptionDetails.text });
      resolve(m.result?.result?.value);
    });
  });
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
const check = (cond, msg, extra) => { console.log((cond ? 'PASS' : 'FAIL') + '  ' + msg + (extra ? '  ' + extra : '')); if (!cond) failures++; };

// 加载
const load = await evalJs(`(async () => {
  const p = ${JSON.stringify(SAMPLE)};
  await window.api.grantDragRead(p);
  const e = window.__lumedit.editor();
  const buf = await window.api.readBuffer(p);
  await e.loadImageObject(p, p.split('/').pop(), buf);
  return { has: e.hasImage, w: e.meta?.origWidth, h: e.meta?.origHeight };
})()`);
console.log('[load]', JSON.stringify(load));
check(load?.has, '样图加载成功', JSON.stringify(load));

// 1) 取消进行中的 4× 超分
const cancel = await evalJs(`(async () => {
  window.__up4 = window.__lumedit.exportUpscaled(4).then((r) => ({ kind:'resolved', r }), (err) => ({ kind:'rejected', message: String(err && err.message || err) }));
  await new Promise(r=>setTimeout(r,12000));
  const t0 = Date.now();
  await window.__lumedit.cancelExport();
  const out = await window.__up4;
  out.cancelMs = Date.now() - t0 + 12000; // 从启动算起的总耗时近似
  out.afterCancelMs = Date.now() - t0;
  return out;
})()`);
console.log('[cancel]', JSON.stringify(cancel));
const cancelledFlag = cancel?.kind === 'rejected'
  ? /cancel|取消/i.test(cancel.message || '')
  : (cancel?.r && (cancel.r.cancelled === true || (cancel.r.ok === false && /cancel|取消/i.test(String(cancel.r.error || '')))));
check(cancelledFlag, '4× 超分在进行中被取消（返回取消标记）', JSON.stringify(cancel?.r || cancel?.message));
check((cancel?.cancelMs ?? 999) < 45000, '取消在 45s 内返回（完整需 ~122s）', `total≈${cancel?.cancelMs}ms`);

// 2) 取消后仍可导出
const after = await evalJs(`(async () => { const r = await window.__lumedit.exportPng(); return { ok:r.ok, w:r.width, h:r.height, size:r.buffer?.byteLength ?? r.buffer?.length, err:r.error }; })()`);
console.log('[after-cancel export]', JSON.stringify(after));
check(after?.ok && after.w > 0, '取消后再次导出成功（应用未卡死）', JSON.stringify(after));

// 3) 格式编码魔数
const magic = await evalJs(`(async () => {
  const out = {};
  for (const f of ['png','jpeg','webp']) {
    const r = await window.__lumedit.exportPng(f);
    if (!r.ok) { out[f] = { ok:false, err:r.error }; continue; }
    // runExport 返回 bytes(Uint8Array)；魔数/长度必须在页面内读取（不能跨 CDP 传二进制）
    const b = r.bytes instanceof Uint8Array ? r.bytes : new Uint8Array(r.bytes);
    let m = '';
    if (b[0]===0x89 && b[1]===0x50) m='png';
    else if (b[0]===0xFF && b[1]===0xD8) m='jpeg';
    else if (b[0]===0x52 && b[1]===0x49 && b[8]===0x57 && b[9]===0x45) m='webp';
    out[f] = { ok:true, magic:m, size:b.length, w:r.width, h:r.height };
  }
  return out;
})()`);
console.log('[formats]', JSON.stringify(magic));
for (const f of ['png','jpeg','webp']) check(magic?.[f]?.ok && magic[f].magic === f, `${f.toUpperCase()} 编码魔数正确`, JSON.stringify(magic?.[f]));

// 4) 一键调色
const auto = await evalJs(`(async () => {
  const e = window.__lumedit.editor();
  const before = JSON.stringify(e.params.adjust);
  let ok = false;
  try { ok = await e.applyAutoEnhance(); } catch (err) { return { threw: (err && err.message) || String(err) }; }
  const after = JSON.stringify(e.params.adjust);
  const r = await window.__lumedit.exportPng();
  return { ok, changed: before !== after, before: JSON.parse(before), after: JSON.parse(after), exportOk: r.ok, err: r.error };
})()`);
console.log('[auto-enhance]', JSON.stringify(auto));
check(auto?.ok === true && auto?.changed, '一键调色执行并改变了 adjust 参数', JSON.stringify({ before: auto?.before, after: auto?.after }));
check(auto?.exportOk, '一键调色后导出成功', '');

console.log('\n==== MISC ' + (failures ? 'FAIL' : 'PASS') + ' ====');
ws.close();
process.exit(failures ? 1 : 0);
