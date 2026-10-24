import assert from 'node:assert/strict';

const port = process.argv[2] || '9331';
const endpoint = `http://127.0.0.1:${port}`;

async function waitForPage() {
  const deadline = Date.now() + 20_000;
  while (Date.now() < deadline) {
    try {
      const targets = await (await fetch(`${endpoint}/json/list`)).json();
      const page = targets.find((target) => target.type === 'page');
      if (page) return page;
    } catch {
      // Electron may still be starting.
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(`no Electron page target on ${endpoint}`);
}

const page = await waitForPage();
const socket = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((resolve, reject) => {
  socket.addEventListener('open', resolve, { once: true });
  socket.addEventListener('error', reject, { once: true });
});

let sequence = 0;
const pending = new Map();
socket.addEventListener('message', (event) => {
  const message = JSON.parse(event.data);
  const resolve = pending.get(message.id);
  if (resolve) {
    pending.delete(message.id);
    resolve(message);
  }
});

function evaluate(expression) {
  const id = ++sequence;
  socket.send(JSON.stringify({
    id,
    method: 'Runtime.evaluate',
    params: { expression, awaitPromise: true, returnByValue: true },
  }));
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('CDP evaluation timed out')), 10_000);
    pending.set(id, (message) => {
      clearTimeout(timer);
      if (message.result?.exceptionDetails) {
        reject(new Error(message.result.exceptionDetails.text));
      } else {
        resolve(message.result?.result?.value);
      }
    });
  });
}

await evaluate(`localStorage.setItem('lumedit.locale', 'en'); location.reload(); true`);
await new Promise((resolve) => setTimeout(resolve, 1_000));

const layout = await evaluate(`(() => {
  const topbar = document.querySelector('.topbar');
  const brand = document.querySelector('.brand');
  const subtitle = document.querySelector('.brand-sub');
  const buttons = [...document.querySelectorAll('.topbar button')];
  if (!topbar || !brand || !subtitle || buttons.length === 0) return null;
  const rect = (element) => {
    const value = element.getBoundingClientRect();
    return { left: value.left, right: value.right, top: value.top, bottom: value.bottom, width: value.width, height: value.height };
  };
  return {
    viewportWidth: innerWidth,
    topbar: rect(topbar),
    brand: rect(brand),
    subtitle: rect(subtitle),
    buttons: buttons.map(rect),
  };
})()`);

socket.close();
assert.ok(layout, 'top bar must render');
console.log(JSON.stringify(layout));
assert.ok(layout.subtitle.height <= 16,
  `English brand subtitle must stay on one line (height ${layout.subtitle.height})`);
assert.ok(layout.buttons.every((button) => button.top >= layout.topbar.top && button.bottom <= layout.topbar.bottom),
  'every top-bar button must remain vertically inside the bar');

console.log(`TOPBAR_LAYOUT_PASS ${layout.viewportWidth}px English layout stays on one line`);
