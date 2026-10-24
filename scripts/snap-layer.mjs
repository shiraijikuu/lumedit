// 临时诊断：对最大的 drawsContent 合成层做 paintSnapshot，看主层光栅化内容是否含 rp。
const PORT = process.env.CDP_PORT || '9223';
const list = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json();
const t = list.find((x) => x.type === 'page');
const ws = new WebSocket(t.webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener('open', r, { once: true }));
let id = 0;
function cdp(method, params = {}) {
  return new Promise((res, rej) => {
    const my = ++id;
    const h = (ev) => {
      const m = JSON.parse(ev.data);
      if (m.id === my) {
        ws.removeEventListener('message', h);
        m.error ? rej(new Error(JSON.stringify(m.error))) : res(m.result);
      }
    };
    ws.addEventListener('message', h);
    ws.send(JSON.stringify({ id: my, method, params }));
  });
}
let latest = null;
const handler = (ev) => {
  const m = JSON.parse(ev.data);
  if (m.method === 'LayerTree.layerTreeDidChange') latest = m.params;
};
ws.addEventListener('message', handler);
await cdp('LayerTree.enable');
for (let i = 0; i < 14 && !latest; i++) {
  await cdp('Runtime.evaluate', {
    expression:
      "(function(){document.documentElement.style.opacity='0.999';requestAnimationFrame(function(){requestAnimationFrame(function(){document.documentElement.style.opacity='';});});})()",
  });
  await new Promise((r) => setTimeout(r, 240));
}
ws.removeEventListener('message', handler);
const layers = latest.layers;
const cand = layers.filter((l) => l.drawsContent).sort((a, b) => b.width * b.height - a.width * a.height);
const L = cand[0];
console.log('layer', L.width, L.height);
const { snapshotId } = await cdp('LayerTree.makeSnapshot', { layerId: L.layerId });
const img = await cdp('LayerTree.paintSnapshot', {
  snapshotId,
  width: Math.round(L.width),
  height: Math.round(L.height),
});
const fs = await import('node:fs');
fs.writeFileSync('E:/codex/lumedit/__diag_snap.png', Buffer.from(img.dataURL.split(',')[1], 'base64'));
console.log('saved');
ws.close();
