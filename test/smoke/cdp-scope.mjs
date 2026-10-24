// 真机 CDP 验证：直方图 / 示波器必须跟随调色实时变化。
//
// 为什么不只靠 smoke.ts 里的 testScopeFollowsGrading：那条走的是
// readOutputPixels → analyzePixels / analyzeScopes 的数据通路，**绕过了 scopeBus 与
// 两个 Vue 组件**。这里读的是页面上真实绘制出来的 canvas 像素，闭合最后一环。
//
// 前置：electron/main.ts 已无条件 appendSwitch('remote-debugging-port','9223')，
// 所以 `npm run dev` 起来后直接跑本脚本即可。
// 用法：node test/smoke/cdp-scope.mjs [图片路径]
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';

const IMG = process.argv[2] || 'E:/图片/7.24/jpg/_DSC0494.JPG';
const PORT = process.env.CDP_PORT || '9223';
const OUT = path.join(os.tmpdir(), 'lumedit-scope');
fs.mkdirSync(OUT, { recursive: true });

const list = await (await fetch('http://127.0.0.1:' + PORT + '/json/list')).json();
const page =
  list.find((t) => t.type === 'page' && /index\.html|app\.html|localhost:5173/i.test(t.url)) ||
  list.find((t) => t.type === 'page');
if (!page) throw new Error('no page target');
console.log('[cdp] page', page.url);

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
function send(method, params = {}) {
  const id = ++seq;
  ws.send(JSON.stringify({ id, method, params }));
  return new Promise((resolve, reject) => {
    waiters.set(id, (m) => {
      if (m.error) return reject(new Error(JSON.stringify(m.error)));
      resolve(m.result);
    });
  });
}
async function evalJs(expression) {
  const r = await send('Runtime.evaluate', {
    expression,
    awaitPromise: true,
    returnByValue: true,
    timeout: 300000,
  });
  if (r.exceptionDetails) {
    throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
  }
  if (r.result?.subtype === 'error') throw new Error(r.result.description);
  return r.result?.value;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function shot(name) {
  const r = await send('Page.captureScreenshot', { format: 'png' });
  const f = path.join(OUT, name + '.png');
  fs.writeFileSync(f, Buffer.from(r.data, 'base64'));
  console.log('[shot]', f);
  return f;
}

// canvas 签名。示波器画布有不透明 #0a0a0c 底，整幅统计会被背景淹没，
// 所以额外只对「亮像素」(v > 60) 统计重心与上三分之一占比：
//   直方图 x 轴 = bin（0..255），画面变亮 → 质量右移 → cx 增大；
//   波形经 translate+scale(1,-1) 翻转，亮在顶部 → 变亮 → topShare 增大、bcy 减小。
// 注意波形是逐列归一化的，削顶后会出现顶/底双带，整幅重心对曝光不单调，
// 因此方向断言只建立在亮像素上，整幅重心仅作日志。
await evalJs(`window.__sig = (sel) => {
  const cv = document.querySelector(sel);
  if (!cv) return null;
  const w = cv.width, h = cv.height;
  if (!w || !h) return { sel: sel, w: w, h: h, unmounted: true };
  const d = cv.getContext('2d').getImageData(0, 0, w, h).data;
  let lit = 0, sum = 0, sx = 0, sy = 0;
  let bLit = 0, bsx = 0, bsy = 0, bTop = 0;
  const cut = Math.floor(h / 3);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      if (d[i + 3] <= 8) continue;
      const v = (d[i] + d[i + 1] + d[i + 2]) / 3;
      lit++; sum += v; sx += v * x; sy += v * y;
      if (v > 60) {
        bLit++; bsx += x; bsy += y;
        if (y < cut) bTop++;
      }
    }
  }
  return {
    sel: sel, w: w, h: h, lit: lit,
    mean: lit ? sum / lit : 0,
    cx: sum > 0 ? sx / sum : 0,
    cy: sum > 0 ? sy / sum : 0,
    bLit: bLit,
    bcx: bLit ? bsx / bLit : 0,
    bcy: bLit ? bsy / bLit : 0,
    topShare: bLit ? bTop / bLit : 0
  };
};
true;`);

const results = [];
function check(name, cond, extra = '') {
  results.push({ name, ok: !!cond });
  console.log((cond ? '  PASS  ' : '  FAIL  ') + name + (extra ? '  ' + extra : ''));
}

const HIST = 'canvas.histogram';
const SCOPE = 'canvas.scope-canvas';
const readSigs = () =>
  evalJs(
    '(function(){ return { hist: window.__sig(' +
      JSON.stringify(HIST) +
      '), scope: window.__sig(' +
      JSON.stringify(SCOPE) +
      ') }; })()'
  );

try {
  // 0) 展开折叠面板，否则 canvas 是 v-show 隐藏态、只能拿到兜底尺寸
  const opened = await evalJs(`(function(){
    const wanted = ['专业示波器', '色调曲线'];
    const clicked = [];
    for (const h of Array.from(document.querySelectorAll('.collapse-head'))) {
      const t = h.querySelector('.collapse-title');
      const txt = (t && t.textContent || '').trim();
      if (!wanted.some((w) => txt.indexOf(w) >= 0)) continue;
      const sec = h.closest('.collapse-section');
      if (sec && !sec.classList.contains('open')) { h.click(); clicked.push(txt); }
    }
    return clicked;
  })()`);
  console.log('[ui] 展开的面板:', JSON.stringify(opened));

  // 1) 载入真实照片
  const loaded = await evalJs(`(async () => {
    const p = ${JSON.stringify(IMG)};
    await window.api.grantDragRead(p);
    const e = window.__lumedit.editor();
    const buf = await window.api.readBuffer(p);
    await e.loadImageObject(p, p.split('/').pop(), buf);
    return { ok: e.hasImage, w: e.meta && e.meta.origWidth, h: e.meta && e.meta.origHeight };
  })()`);
  check('载入测试图', loaded && loaded.ok, loaded ? loaded.w + 'x' + loaded.h : 'no result');
  if (!loaded || !loaded.ok) throw new Error('图片载入失败，后续断言无意义');

  // 首帧渲染 + 分析节流（100ms）+ rAF + nextTick + 展开后的 ResizeObserver，留足余量
  await sleep(2500);
  const before = await readSigs();
  await shot('01-before');

  check('直方图 canvas 存在且已绘制', !!(before.hist && before.hist.lit > 0), before.hist ? 'lit=' + before.hist.lit + ' ' + before.hist.w + 'x' + before.hist.h : 'null');
  check('示波器 canvas 存在且已绘制', !!(before.scope && before.scope.bLit > 0), before.scope ? 'bLit=' + before.scope.bLit + ' ' + before.scope.w + 'x' + before.scope.h : 'null');
  check('面板展开后 canvas 拿到真实尺寸', !!(before.hist && before.hist.w > 300), before.hist ? before.hist.w + 'px' : '');

  // 2) 推高曝光：两个组件都必须跟着变
  await evalJs(`(function(){ window.__lumedit.editor().params.adjust.exposure = 1.5; return true; })()`);
  await sleep(900);
  const after = await readSigs();
  await shot('02-exposure+1.5');

  if (before.hist && after.hist) {
    check(
      '曝光 +1.5EV 后直方图重心右移',
      after.hist.cx > before.hist.cx + 1,
      'cx ' + before.hist.cx.toFixed(1) + ' → ' + after.hist.cx.toFixed(1)
    );
    check(
      '曝光 +1.5EV 后直方图形态改变',
      after.hist.lit !== before.hist.lit || Math.abs(after.hist.cx - before.hist.cx) > 0.5,
      'lit ' + before.hist.lit + ' → ' + after.hist.lit
    );
  }
  if (before.scope && after.scope && before.scope.bLit > 0) {
    check(
      '曝光 +1.5EV 后波形亮像素上移（topShare 增大）',
      after.scope.topShare > before.scope.topShare + 0.02,
      'topShare ' + before.scope.topShare.toFixed(3) + ' → ' + after.scope.topShare.toFixed(3)
    );
    // bcy 只作日志：波形逐列归一化，暗部在自己的列里也画成全亮，一旦跨过亮度阈值
    // 就会在画布底部新增亮带，因此「亮像素重心随曝光单调上移」不是有效不变量。
    console.log(
      '  info  波形亮像素重心 bcy ' +
        before.scope.bcy.toFixed(1) +
        ' → ' +
        after.scope.bcy.toFixed(1) +
        '（逐列归一化下不单调，不作断言）'
    );
  }

  // 3) 复位：必须精确回到起始状态，证明读的是实时管线输出而非缓存快照
  await evalJs(`(function(){ window.__lumedit.editor().params.adjust.exposure = 0; return true; })()`);
  await sleep(900);
  const restored = await readSigs();
  await shot('03-restored');

  if (before.hist && restored.hist) {
    check(
      '复位后直方图重心回到起点',
      Math.abs(restored.hist.cx - before.hist.cx) < 0.5,
      'cx ' + before.hist.cx.toFixed(1) + ' → ' + restored.hist.cx.toFixed(1)
    );
  }
  if (before.scope && restored.scope) {
    check(
      '复位后波形 topShare 回到起点',
      Math.abs(restored.scope.topShare - before.scope.topShare) < 0.02,
      'topShare ' + before.scope.topShare.toFixed(3) + ' → ' + restored.scope.topShare.toFixed(3)
    );
  }
} catch (err) {
  results.push({ name: 'FATAL', ok: false });
  console.log('  FATAL  ' + (err && err.message ? err.message : String(err)));
}

console.log('\n==== SCOPE CDP SUMMARY ====');
console.log('截图目录:', OUT);
const fail = results.filter((r) => !r.ok).length;
console.log(results.length - fail + ' passed, ' + fail + ' failed');
ws.close();
process.exit(fail ? 1 : 0);
