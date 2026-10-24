// Packaged-app RAW-window smoke test. It drives the real UI through CDP and a
// real camera RAW, including compatibility confirm, return-to-development and
// high-bit decode. Usage: node ... <RAW path> <CDP port>
const RAW = process.argv[2];
const PORT = process.argv[3];
if (!RAW || !PORT) throw new Error('usage: cdp-raw-window-packaged.mjs <RAW path> <port>');

const deadline = Date.now() + 30000;
let list;
while (Date.now() < deadline) {
  try { list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json(); break; }
  catch { await new Promise(resolve => setTimeout(resolve, 250)); }
}
const page = list?.find(t => t.type === 'page' && /index\.html/i.test(t.url)) ?? list?.find(t => t.type === 'page');
if (!page) throw new Error('no packaged app page target');
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
let seq = 0;
const pending = new Map();
ws.onmessage = event => {
  const message = JSON.parse(event.data);
  if (message.id && pending.has(message.id)) { pending.get(message.id)(message); pending.delete(message.id); }
};
function evaluate(expression, timeout = 240000) {
  const id = ++seq;
  ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: {
    expression, awaitPromise: true, returnByValue: true, timeout,
  } }));
  return new Promise((resolve, reject) => pending.set(id, message => {
    if (message.result?.exceptionDetails) reject(new Error(message.result.exceptionDetails.exception?.description ?? message.result.exceptionDetails.text));
    else resolve(message.result?.result?.value);
  }));
}

const result = await evaluate(`(async () => {
  const rawPath = ${JSON.stringify(RAW)};
  const e = window.__lumedit.editor();
  const waitFor = async (test, ms = 210000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) { const value = test(); if (value) return value; await new Promise(r => setTimeout(r, 100)); }
    throw new Error('timed out waiting for RAW UI state');
  };
  const before = { hasImage: e.hasImage, params: JSON.stringify(e.params), canUndo: e.canUndo };
  await window.api.grantDragRead(rawPath);
  const opened = await e.openSource(rawPath, rawPath.split(/[\\\\/]/).pop(), 'drop');
  const dialog = await waitFor(() => document.querySelector('.raw-develop-dialog'));
  const background = getComputedStyle(dialog).backgroundColor;
  const cache = await window.api.rawCache.settings();
  const confirm = await waitFor(() => document.querySelector('[data-testid="raw-draft-confirm"]'));
  confirm.click();
  await waitFor(() => e.hasImage && !document.querySelector('.raw-develop-dialog'));
  const compatibility = { state: e.params.rawDevelopment?.state, sourceFormat: e.meta?.sourceFormat };

  const beforeRedevelop = { params: JSON.stringify(e.params), canUndo: e.canUndo, name: e.imageName };
  const returned = e.openCurrentRawDevelopment();
  await waitFor(() => document.querySelector('[data-testid="raw-draft-cancel"]'));
  document.querySelector('[data-testid="raw-draft-cancel"]').click();
  await waitFor(() => !document.querySelector('.raw-develop-dialog'));
  const cancelPreserved = beforeRedevelop.params === JSON.stringify(e.params) && beforeRedevelop.canUndo === e.canUndo && beforeRedevelop.name === e.imageName;

  e.openCurrentRawDevelopment();
  const highBit = await waitFor(() => document.querySelector('[data-testid="raw-draft-high-bit"]'));
  highBit.click();
  const decode = await waitFor(() => document.querySelector('[data-testid="raw-draft-decode"]'));
  decode.click();
  await waitFor(() => document.querySelector('[data-testid="raw-draft-confirm"]'), 210000);
  document.querySelector('[data-testid="raw-draft-confirm"]').click();
  await waitFor(() => !document.querySelector('.raw-develop-dialog'));
  return {
    opened,
    before,
    opaque: !/rgba?\\(0, 0, 0, 0\\)/.test(background) && background !== 'transparent',
    background,
    cacheLocation: cache.location,
    compatibility,
    returned,
    cancelPreserved,
    highBitState: e.params.rawDevelopment?.state,
    tileCount: e.rawSource?.manifest?.tiles?.length ?? 0,
    width: e.rawSource?.manifest?.width ?? 0,
    height: e.rawSource?.manifest?.height ?? 0,
  };
})()`);
ws.close();
const ok = result?.opened && !result.before.hasImage && result.opaque &&
  /LumEditData[\\\\/]raw[\\\\/]raw-v1/i.test(result.cacheLocation ?? '') &&
  result.compatibility?.state === 'compatibility' && result.compatibility?.sourceFormat === 'raw' &&
  result.returned && result.cancelPreserved && result.highBitState === 'ready' && result.tileCount > 0;
console.log(JSON.stringify(result, null, 2));
console.log(ok ? 'PACKAGED_RAW_WINDOW_PASS' : 'PACKAGED_RAW_WINDOW_FAIL');
process.exit(ok ? 0 : 1);
