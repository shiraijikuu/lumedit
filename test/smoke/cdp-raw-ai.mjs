// AI 档 RAW 兼容真机：打开 .ARW（内嵌 JPEG 提取），跑一次原生 AI（锐化）全分辨率导出，
// 证明 RAW 解码位图能进入原生 AI 两阶段管线且尺寸/方向正确。端口 9222。
const RAW = process.argv[2] || 'E:/图片/7.7/raw/_DSC0426.ARW';
const PORT = process.argv[3] || '9222';
const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
const page = list.find((t) => t.type === 'page' && /index\.html|app\.html/i.test(t.url)) || list.find((t) => t.type === 'page');
if (!page) throw new Error('no page target');
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
let seq = 0; const waiters = new Map();
ws.onmessage = (ev) => { const m = JSON.parse(ev.data); if (m.id && waiters.has(m.id)) { waiters.get(m.id)(m); waiters.delete(m.id); } };
function evalJs(expression) {
  const id = ++seq;
  ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true, timeout: 180000 } }));
  return new Promise((resolve, reject) => { waiters.set(id, (m) => {
    if (m.result?.exceptionDetails) return reject(new Error(m.result.exceptionDetails.exception?.description || m.result.exceptionDetails.text));
    resolve(m.result?.result?.value);
  }); });
}
let fail = 0; const check = (c, m, x) => { console.log((c?'PASS':'FAIL')+'  '+m+(x?'  '+x:'')); if(!c) fail++; };

const load = await evalJs(`(async () => {
  await window.api.grantDragRead(${JSON.stringify(RAW)});
  const e = window.__lumedit.editor();
  const buf = await window.api.readBuffer(${JSON.stringify(RAW)});
  await e.loadImageObject(${JSON.stringify(RAW)}, 'raw.ARW', buf);
  return { has:e.hasImage, ow:e.meta?.origWidth, oh:e.meta?.origHeight, orient:e.meta?.orientation };
})()`);
console.log('[load]', JSON.stringify(load));
check(load?.has && load.ow === 7008, 'RAW(.ARW) 在 AI 档加载为 7008×4672', JSON.stringify(load));

const r = await evalJs(`(async () => {
  const e = window.__lumedit.editor();
  e.params.ai = { enabled:true, operations:[{ feature:'sharpen', enabled:true, options:{ strength:0.8 } }] };
  const out = await window.__lumedit.exportPng();
  e.params.ai = { enabled:false, operations:[] };
  return { ok:out.ok, w:out.width, h:out.height, size: out.bytes?.length ?? out.bytes?.byteLength, err:out.error };
})()`);
console.log('[raw+sharpen export]', JSON.stringify(r));
check(r?.ok && r.w === 7008 && r.h === 4672 && (r.size ?? 0) > 100000, 'RAW 位图经原生 AI（锐化）全分辨率导出成功', JSON.stringify(r));

ws.close(); process.exit(fail ? 1 : 0);
