// 临时诊断：在 page target 执行一段 JS（argv[2]，若是 .js 文件则读取其内容）。
import { readFileSync } from 'node:fs';
const PORT = process.env.CDP_PORT || '9223';
let expr = process.argv[2];
if (!expr) throw new Error('need expression');
if (expr.endsWith('.js')) { try { expr = readFileSync(expr, 'utf8'); } catch {} }
const list = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json();
const t = list.find((x) => x.type === 'page');
const ws = new WebSocket(t.webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener('open', r, { once: true }));
ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression: expr, returnByValue: true, awaitPromise: true } }));
ws.addEventListener('message', (ev) => {
  const m = JSON.parse(ev.data);
  if (m.id === 1) {
    console.log(JSON.stringify(m.result));
    ws.close();
  }
});
