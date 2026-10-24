// 「载入全分辨率原片」应用层端到端断言（需一个已启动并开了 CDP 的 LumEdit 实例）。
//
// 为什么需要它：test/smoke/raw-e2e.mjs 只测 rawWorker 进程内部（dcraw → 裁剪 → PNG）。
// 但从按钮到结果还有三段从未被断言过 —— IPC raw:decodeFull、store 的 upgradeRawToFull、
// 以及 UI 状态机（rawBusy / rawDemosaiced / rawError）。用户报的「点了没反应」
// 就出在这一段：worker 没问题，应用层却可能静默早退或永远停在 busy。
//
// 用法：node test/smoke/cdp-raw-full.mjs [RAW 路径] [CDP 端口]
//   默认素材为 test/fixtures/synth-full.dng（CFA 原始帧 + 内嵌 JPEG 预览，
//   由 make-raw-fixture.mjs 生成；只有 CFA 没有内嵌 JPEG 的 synth.dng 打不开）。
//   传入真实 .ARW/.NEF 等可覆盖真机路径。
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const RAW = process.argv[2] || path.join(root, 'test/fixtures/synth-full.dng');
const PORT = process.argv[3] || '9222';

const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
const page =
  list.find((t) => t.type === 'page' && /index\.html|app\.html/i.test(t.url)) ||
  list.find((t) => t.type === 'page');
if (!page) throw new Error('no page target');
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((r, j) => {
  ws.onopen = r;
  ws.onerror = j;
});
let seq = 0;
const waiters = new Map();
ws.onmessage = (ev) => {
  const m = JSON.parse(ev.data);
  if (m.id && waiters.has(m.id)) {
    waiters.get(m.id)(m);
    waiters.delete(m.id);
  }
};
function evalJs(expression) {
  const id = ++seq;
  ws.send(
    JSON.stringify({
      id,
      method: 'Runtime.evaluate',
      params: { expression, awaitPromise: true, returnByValue: true, timeout: 180000 },
    })
  );
  return new Promise((resolve, reject) => {
    waiters.set(id, (m) => {
      if (m.result?.exceptionDetails)
        return reject(
          new Error(
            m.result.exceptionDetails.exception?.description || m.result.exceptionDetails.text
          )
        );
      resolve(m.result?.result?.value);
    });
  });
}
let fail = 0;
const check = (c, m, x) => {
  console.log((c ? 'PASS' : 'FAIL') + '  ' + m + (x ? '  ' + x : ''));
  if (!c) fail++;
};
const P = JSON.stringify(RAW);

// 1) 打开（关掉自动载入，确保接下来走的是「手动点按钮」这条路径）
const load = await evalJs(`(async () => {
  const e = window.__lumedit.editor();
  e.setAutoRawFull(false);
  await window.api.grantDragRead(${P});
  const buf = await window.api.readBuffer(${P});
  await e.loadImageObject(${P}, 'raw-test', buf);
  return { fmt: e.meta?.sourceFormat, ow: e.meta?.origWidth, oh: e.meta?.origHeight,
           demosaiced: e.meta?.rawDemosaiced === true, err: e.rawError };
})()`);
console.log('[load]', JSON.stringify(load));
check(load?.fmt === 'raw', '文件被识别为 RAW（内嵌 JPEG 提取成功）', JSON.stringify(load));
check(load?.demosaiced === false, '关闭自动载入后停留在内嵌预览（按钮应当可见）');
check(!load?.err, '打开阶段无 RAW 错误', load?.err ?? '');

// 2) 手动触发，等价于点「载入全分辨率原片」；同时验证 busy 会归位（不挂死）
const run = await evalJs(`(async () => {
  const e = window.__lumedit.editor();
  const t0 = Date.now();
  const p = e.upgradeRawToFull('fast');
  const seen = new Set();
  const iv = setInterval(() => { const s = window.__lumedit.editor(); if (s.rawPhase) seen.add(s.rawPhase); }, 100);
  await p; clearInterval(iv);
  const s = window.__lumedit.editor();
  return { ms: Date.now() - t0, demosaiced: s.meta?.rawDemosaiced === true, busy: s.rawBusy,
           err: s.rawError, w: s.meta?.origWidth, h: s.meta?.origHeight, phases: [...seen] };
})()`);
console.log('[upgrade]', JSON.stringify(run));
check(run?.demosaiced === true, '手动载入后标记为已解拜耳');
check(run?.busy === false, '载入结束回到非 busy（没有卡在载入中）');
check(!run?.err, '成功后 rawError 为空（按钮下不会出现报错块）', run?.err ?? '');
check(run?.w === load?.ow && run?.h === load?.oh, '尺寸与内嵌预览一致（机身标准画幅）', `${run?.w}x${run?.h} vs ${load?.ow}x${load?.oh}`);
check((run?.phases?.length ?? 0) >= 2, '回传了多个阶段（进度条能看到在跑哪一步）', JSON.stringify(run?.phases));

// 3) 失败路径必须留下可见原因：换成一个 LibRaw 打不开的文件（PNG 冒充 RAW 路径）
const bad = await evalJs(`(async () => {
  const e = window.__lumedit.editor();
  const P2 = ${JSON.stringify(path.join(root, 'test/fixtures/synth.dng'))};
  await window.api.grantDragRead(P2);
  const buf = await window.api.readBuffer(P2);
  let loaded = false;
  try { await e.loadImageObject(P2, 'bad.dng', buf); loaded = true; } catch (err) { loaded = false; }
  return { loaded };
})()`);
console.log('[negative]', JSON.stringify(bad));
// synth.dng 无内嵌 JPEG → 打不开；这里只确认失败时不会把 UI 卡在 busy
const state = await evalJs(`(() => { const s = window.__lumedit.editor(); return { busy: s.rawBusy, err: s.rawError }; })()`);
check(state?.busy === false, '失败后不残留 busy', JSON.stringify(state));

ws.close();
process.exit(fail ? 1 : 0);
