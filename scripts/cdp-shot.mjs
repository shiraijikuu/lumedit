// 后台截图：通过 CDP Page.captureScreenshot 保存当前页面渲染结果（不依赖窗口是否在前台）。
// 用法：node scripts/cdp-shot.mjs <输出路径> [clip=x,y,w,h]
import { writeFileSync } from 'node:fs';
const PORT = process.env.CDP_PORT || '9223';
const out = process.argv[2] || '__cdp.png';
const clipArg = process.argv[3];
const list = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json();
const t = list.find((x) => x.type === 'page');
const ws = new WebSocket(t.webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener('open', r, { once: true }));
let id = 0;
const send = (method, params = {}) => new Promise((res) => {
  const myId = ++id;
  const onMsg = (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id === myId) { ws.removeEventListener('message', onMsg); res(m.result); }
  };
  ws.addEventListener('message', onMsg);
  ws.send(JSON.stringify({ id: myId, method, params }));
});
await send('Page.enable');
const params = { format: 'png' };
if (clipArg && clipArg.startsWith('clip=')) {
  const [x, y, width, height, scale = 1] = clipArg.slice(5).split(',').map(Number);
  params.clip = { x, y, width, height, scale };
}
const shot = await send('Page.captureScreenshot', params);
writeFileSync(out, Buffer.from(shot.data, 'base64'));
console.log('saved', out);
ws.close();
