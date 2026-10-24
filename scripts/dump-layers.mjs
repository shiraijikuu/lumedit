// 临时诊断：经 CDP LayerTree dump 合成层几何（窗口化 vs 全宽），定位 RightPanel 不绘制。
// 用法： node scripts/dump-layers.mjs [win|full]
const PORT = process.env.CDP_PORT || '9223';
const arg = process.argv[2];

async function getJson(path) {
  return await (await fetch(`http://127.0.0.1:${PORT}${path}`)).json();
}

function cdp(ws, method, params = {}) {
  return new Promise((resolve, reject) => {
    const id = ++cdp._id;
    const onMsg = (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id === id) {
        ws.removeEventListener('message', onMsg);
        if (msg.error) reject(new Error(method + ': ' + JSON.stringify(msg.error)));
        else resolve(msg.result);
      }
    };
    ws.addEventListener('message', onMsg);
    ws.send(JSON.stringify({ id, method, params }));
  });
}
cdp._id = 0;
const openWs = (ws) => new Promise((r) => ws.addEventListener('open', r, { once: true }));

async function setBounds(bws, targetId, width, height) {
  const { windowId } = await cdp(bws, 'Browser.getWindowForTarget', { targetId });
  await cdp(bws, 'Browser.setWindowBounds', {
    windowId,
    bounds: { left: 0, top: 0, width, height, windowState: 'normal' },
  });
}

async function dump(ws, label) {
  let latest = null;
  const handler = (ev) => {
    const m = JSON.parse(ev.data);
    if (m.method === 'LayerTree.layerTreeDidChange') latest = m.params;
  };
  ws.addEventListener('message', handler);
  await cdp(ws, 'LayerTree.enable');
  for (let i = 0; i < 14 && !latest; i++) {
    await cdp(ws, 'Runtime.evaluate', {
      expression:
        "(function(){document.documentElement.style.opacity='0.999';requestAnimationFrame(function(){requestAnimationFrame(function(){document.documentElement.style.opacity='';});});})()",
    });
    await new Promise((r) => setTimeout(r, 240));
  }
  ws.removeEventListener('message', handler);
  const layers = latest?.layers || [];
  const out = [];
  for (const L of layers) {
    let node = '';
    if (L.backendNodeId) {
      try {
        const d = await cdp(ws, 'DOM.describeNode', { backendNodeId: L.backendNodeId });
        const n = d.node;
        const attrs = n.attributes || [];
        const ci = attrs.indexOf('class');
        const cls = ci >= 0 ? '.' + attrs[ci + 1].split(/\s+/).slice(0, 2).join('.') : '';
        node = (n.nodeName || '').toLowerCase() + cls;
      } catch { /* ignore */ }
    }
    out.push({
      node: node || '-',
      off: [Math.round(L.offsetX), Math.round(L.offsetY)],
      size: [Math.round(L.width), Math.round(L.height)],
      quad: L.quad ? L.quad.map((q) => Math.round(q)) : null,
      draw: L.drawsContent ? 1 : 0,
      bg: L.backgroundColor || '',
      tiled: L.isTiled ? 1 : 0,
      mem: L.gpuMemoryUsage || 0,
    });
  }
  console.log(`=== ${label} (${layers.length} layers) ===`);
  console.log(out.map((o) => JSON.stringify(o)).join('\n'));
}

const pageList = await getJson('/json');
const pageTarget = pageList.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
if (!pageTarget) throw new Error('no page target');
const ver = await getJson('/json/version');

const bws = new WebSocket(ver.webSocketDebuggerUrl);
await openWs(bws);
try {
  if (arg === 'full') {
    await setBounds(bws, pageTarget.id, 2048, 1104);
    await new Promise((r) => setTimeout(r, 1300));
  }
  if (arg === 'win') {
    await setBounds(bws, pageTarget.id, 1360, 860);
    await new Promise((r) => setTimeout(r, 1100));
  }
} finally {
  bws.close();
}

const pws = new WebSocket(pageTarget.webSocketDebuggerUrl);
await openWs(pws);
try {
  if (arg === 'max' || arg === 'restore') {
    await cdp(pws, 'Runtime.evaluate', { expression: 'window.electronWindowCtrl.maximize()' });
    await new Promise((r) => setTimeout(r, 1600));
  }
  await dump(pws, arg || 'current');
} finally {
  pws.close();
}
