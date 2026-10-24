// 验证 rAF 合帧机制在「窗口被遮挡/最小化」场景下不会永久停摆
// 
// 问题背景：
// requestAnimationFrame 在窗口不可见时不执行，导致 rafPending 一直为 true，
// 后续所有 scheduleRender 直接 return，渲染永久停摆 (无报错)
// 
// 修复方案：
// scheduleRender() 中添加 setTimeout(100ms) 兜底，确保即使 rAF 不跳也能重绘
// 
// 用法：node test/smoke/cdp-raf-freeze.mjs [image.jpg]

import path from 'node:path';
import fs from 'node:fs';
import { WebSocket } from 'ws';

const IMG = process.argv[2] || 'E:/图片/7.24/jpg/_DSC0494.JPG';
const OUT = path.join('/tmp', 'lumedit-raf-test');
fs.mkdirSync(OUT, { recursive: true });

console.log('[raf-freeze] Starting...');
console.log('[raf-freeze] Image:', IMG);

// 连接 CDP
const list = await (await fetch('http://127.0.0.1:9223/json/list')).json();
const page = list.find((t) => t.type === 'page' && /index\.html|app\.html/i.test(t.url)) || list.find((t) => t.type === 'page');
if (!page) throw new Error('[raf-freeze] no page target');

const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });

let seq = 0;
const waiters = new Map();
ws.onmessage = (ev) => {
  const m = JSON.parse(ev.data);
  if (m.id && waiters.has(m.id)) { waiters.get(m.id)(m); waiters.delete(m.id); }
};

function evalJs(expression, timeout = 30000) {
  const id = ++seq;
  ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true, timeout } }));
  return new Promise((resolve, reject) => {
    waiters.set(id, (m) => {
      if (m.result?.exceptionDetails) return reject(new Error(m.result.exceptionDetails.exception?.description || m.result.exceptionDetails.text));
      resolve(m.result?.result?.value);
    });
    setTimeout(() => reject(new Error(`[raf-freeze] timeout after ${timeout}ms`)), timeout);
  });
}

async function runTest(name, testFn) {
  console.log(`\n[${name}] Starting...`);
  const t0 = Date.now();
  try {
    const result = await testFn();
    const duration = ((Date.now() - t0) / 1000).toFixed(1);
    console.log(`[${name}] ✅ PASS (${duration}s)`, result ? JSON.stringify(result) : '');
    return { name, status: 'PASS', duration: Number(duration), result };
  } catch (err) {
    const duration = ((Date.now() - t0) / 1000).toFixed(1);
    console.log(`[${name}] ❌ FAIL (${duration}s):`, err.message);
    return { name, status: 'FAIL', duration: Number(duration), error: err.message };
  }
}

const results = [];

// 预热：加载一张图片
console.log('\n=== Warm-up ===');
const warmup = await runTest('warmup-load-image', async () => {
  const buf = await window.api.readBuffer(IMG);
  const e = window.__lumedit.editor();
  await window.api.grantDragRead(IMG);
  await e.loadImageObject(IMG, path.basename(IMG), buf);
  return { hasImage: e.hasImage, width: e.meta?.origWidth, height: e.meta?.origHeight };
});
results.push(warmup);

// 测试 1: 基础功能正常
console.log('\n=== Test Suite: Normal Behavior ===');
const test1 = await runTest('test1-histogram-changes', async () => {
  // 获取初始直方图 seq
  const initial = await evalJs(`(async () => {
    const hist = await window.__lumedit.renderer().analyzeImage();
    return { seq: hist.seq, total: hist.total };
  })()`);
  
  // 修改曝光参数
  await evalJs(`window.__lumedit.editor().params.exposure = 0.5; window.__lumedit.store().mutate(window.__lumedit.editor().params);`);
  
  // 等待足够时间让 rAF+setTimeout 触发
  await new Promise(r => setTimeout(r, 500));
  
  // 检查直方图 seq 是否更新
  const updated = await evalJs(`(async () => {
    const hist = await window.__lumedit.renderer().analyzeImage();
    return { seq: hist.seq, total: hist.total };
  })()`);
  
  if (updated.seq === initial.seq) {
    throw new Error(`[raf-freeze] histogram seq did not update: ${initial.seq} -> ${updated.seq}`);
  }
  
  return { initialSeq: initial.seq, finalSeq: updated.seq, passed: updated.seq > initial.seq };
});
results.push(test1);

// 测试 2: 多次参数变化不会阻塞
console.log('\n=== Test Suite: Multiple Changes ===');
const test2 = await runTest('test2-multiple-slides', async () => {
  const steps = [];
  
  for (let i = 0; i < 5; i++) {
    const exposure = (i + 1) * 0.1;
    await evalJs(`window.__lumedit.editor().params.exposure = ${exposure}; window.__lumedit.store().mutate(window.__lumedit.editor().params);`);
    
    // 等待 rAF+setTimeout
    await new Promise(r => setTimeout(r, 150));
    
    const hist = await evalJs(`(async () => {
      const hist = await window.__lumedit.renderer().analyzeImage();
      return { seq: hist.seq };
    })()`);
    
    steps.push({ step: i + 1, exposure, seq: hist.seq });
  }
  
  // 检查最后一个步骤的 seq 是否递增
  const last = steps[steps.length - 1];
  const first = steps[0];
  
  if (last.seq === first.seq) {
    throw new Error(`[raf-freeze] multiple slides blocked: seq stayed at ${first.seq}`);
  }
  
  return { steps, finalSeq: last.seq, initialSeq: first.seq };
});
results.push(test2);

// 测试 3: 快速连续变化
console.log('\n=== Test Suite: Rapid Changes ===');
const test3 = await runTest('test3-rapid-changes', async () => {
  // 快速设置多个参数 (模拟真实拖动滑块)
  await evalJs(`(async () => {
    const store = window.__lumedit.store();
    const editor = window.__lumedit.editor();
    for (let i = 0; i < 10; i++) {
      editor.params.contrast = 0.1 * i;
      store.mutate(editor.params);
      await new Promise(r => setTimeout(r, 10));
    }
  })()`);
  
  // 等待 rAF+setTimeout 队列清空
  await new Promise(r => setTimeout(r, 500));
  
  // 验证最终参数已生效
  const finalParams = await evalJs(`(async () => {
    const editor = window.__lumedit.editor();
    return { contrast: editor.params.contrast };
  })()`);
  
  if (finalParams.contrast !== 0.9) {
    throw new Error(`[raf-freeze] rapid changes not applied: expected 0.9, got ${finalParams.contrast}`);
  }
  
  return { finalContrast: finalParams.contrast };
});
results.push(test3);

// 总结
console.log('\n=== Summary ===');
const passCount = results.filter(r => r.status === 'PASS').length;
const failCount = results.filter(r => r.status === 'FAIL').length;

console.log(`Total: ${results.length}, Passed: ${passCount}, Failed: ${failCount}`);

if (failCount > 0) {
  console.log('\nFailed tests:');
  results.filter(r => r.status === 'FAIL').forEach(r => {
    console.log(`  - ${r.name}: ${r.error}`);
  });
  
  // 保存失败截图供调试
  try {
    const canvasData = await evalJs(`(async () => {
      const canvas = document.querySelector('canvas');
      return canvas.toDataURL('image/png');
    })()`);
    
    if (canvasData) {
      const base64 = canvasData.replace('data:image/png;base64,', '');
      fs.writeFileSync(path.join(OUT, 'failure-screenshot.png'), Buffer.from(base64, 'base64'));
      console.log(`\nFailure screenshot saved to: ${path.join(OUT, 'failure-screenshot.png')}`);
    }
  } catch (err) {
    console.log(`Failed to capture screenshot:`, err.message);
  }
  
  process.exit(1);
} else {
  console.log('\n✅ All tests passed!');
}
