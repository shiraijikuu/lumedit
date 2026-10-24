#!/usr/bin/env node
// 自检：以 MCP 客户端的身份，走完整的 initialize → tools/list → tools/call 流程。
// 这不是单元测试，是端到端验证「外部智能体真的能接管本软件」：
// 每条断言都跑在真实的 store / 渲染器 / 导出管线上。
//
// 用法： node mcp/selftest.mjs            （默认跑全部）
//        node mcp/selftest.mjs --only=参数  （只跑名字含该关键字的用例）
//
// 前提：应用已启动且桥接已开启（设置里打开，或用 LUMEDIT_MCP_BRIDGE=1 启动）。

import { spawn } from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SERVER = path.join(ROOT, 'mcp', 'server.mjs');
const SAMPLE = path.join(ROOT, 'docs', 'screenshots', 'app-main.png');
const OUT = path.join(os.tmpdir(), 'lumedit-mcp-selftest-export.png');

const only = (process.argv.find((a) => a.startsWith('--only=')) ?? '').slice(7);

const child = spawn(process.execPath, [SERVER], { stdio: ['pipe', 'pipe', 'pipe'] });
let buf = '';
const pending = new Map();
child.stdout.setEncoding('utf8');
child.stdout.on('data', (chunk) => {
  buf += chunk;
  let nl;
  while ((nl = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, nl).trim();
    buf = buf.slice(nl + 1);
    if (!line) continue;
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      continue;
    }
    const p = pending.get(msg.id);
    if (p) {
      pending.delete(msg.id);
      p(msg);
    }
  }
});
child.stderr.on('data', (d) => process.stderr.write('[server] ' + d));
child.on('exit', (c) => {
  if (c !== 0 && c !== null) console.log('[server] 退出码', c);
});

let seq = 0;
function rpc(method, params) {
  const id = ++seq;
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('RPC 超时：' + method)), 200000);
    pending.set(id, (m) => {
      clearTimeout(t);
      resolve(m);
    });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  });
}
function notify(method, params) {
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n');
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * 轮询等待示波器出数据（渲染器首帧就绪）后再继续。
 * 固定 sleep 在软件渲染 / 大图下会假失败，这里改成条件等待；超时由调用方的断言给出具体错误。
 */
const waitFrame = async (timeoutMs = 20000) => {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const { parsed } = await callTool('analyze_histogram', {});
    if (parsed?.hasFrame === true) return true;
    await sleep(500);
  }
  return false;
};

/** 直方图加权均值（analyze_histogram 只回 256 档计数，均值要自己算） */
function lumaMean(parsed) {
  const luma = parsed?.luma;
  if (!Array.isArray(luma) || luma.length < 2) return null;
  let sum = 0, w = 0;
  for (let i = 0; i < luma.length; i++) { sum += i * luma[i]; w += luma[i]; }
  return w > 0 ? sum / w : null;
}

async function callTool(name, args) {
  const r = await rpc('tools/call', { name, arguments: args ?? {} });
  const res = r.result ?? {};
  const text = (res.content?.[0]?.text ?? '').toString();
  let parsed = null;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = text;
  }
  return { isError: res.isError === true, parsed, text };
}

const results = [];
function step(title, fn) {
  results.push({ title, fn });
}

// ---------------------------------------------------------------- 用例

step('初始化握手', async () => {
  const r = await rpc('initialize', {
    protocolVersion: '2024-11-05',
    capabilities: {},
    clientInfo: { name: 'selftest', version: '1.0.0' },
  });
  notify('notifications/initialized', {});
  if (!r.result?.serverInfo?.name) throw new Error('缺少 serverInfo');
  return `协议 ${r.result.protocolVersion}`;
});

step('工具清单非空且来自应用', async () => {
  const r = await rpc('tools/list', {});
  const tools = r.result?.tools ?? [];
  if (!Array.isArray(tools) || tools.length === 0) throw new Error('工具清单为空（应用未连上？）');
  const names = tools.map((t) => t.name);
  for (const must of ['app_meta', 'image_open', 'params_set', 'export_image', 'analyze_histogram']) {
    if (!names.includes(must)) throw new Error('缺少工具 ' + must);
  }
  return `${tools.length} 个工具`;
});

step('读取应用元信息', async () => {
  const { isError, parsed } = await callTool('app_meta', {});
  if (isError || !parsed?.version) throw new Error('未拿到版本：' + JSON.stringify(parsed));
  return `v${parsed.version} build${parsed.build} ${parsed.tier}`;
});

step('打开一张真实图片', async () => {
  if (!fs.existsSync(SAMPLE)) throw new Error('样例图不存在：' + SAMPLE);
  const { isError, parsed } = await callTool('image_open', { path: SAMPLE });
  if (isError || parsed?.ok !== true) throw new Error(JSON.stringify(parsed));
  const { isError: e2, parsed: p2 } = await callTool('image_hasImage', {});
  if (e2 || p2?.hasImage !== true) throw new Error('打开后仍无图');
  await waitFrame(); // 等渲染器出图，示波器要有数据（软件渲染下首次出图可能要数秒）
  return path.basename(SAMPLE);
});

let histBefore = null;
step('读取直方图（调色前）', async () => {
  const { isError, parsed } = await callTool('analyze_histogram', {});
  if (isError || parsed?.hasFrame !== true) throw new Error('示波器无数据：' + JSON.stringify(parsed));
  histBefore = parsed.luma;
  return `luma 256 档，均值 ${(parsed.luma.reduce((a, b) => a + b, 0) / 256).toFixed(0)}`;
});

step('改参数：曝光 +0.5', async () => {
  const { isError, parsed } = await callTool('params_set', { patch: { adjust: { exposure: 0.5 } } });
  if (isError || parsed?.ok !== true) throw new Error(JSON.stringify(parsed));
  const { parsed: p2 } = await callTool('params_get', {});
  const v = p2?.adjust?.exposure;
  if (typeof v !== 'number' || Math.abs(v - 0.5) > 1e-6) throw new Error('曝光未生效，实际 ' + v);
  return `exposure=${v}`;
});

step('调色后直方图确实变了（证明示波器跟随）', async () => {
  // 轮询而非死等：软件渲染/大图下预览刷新可能远超 1 秒；超时仍按"没变化"报错，断言强度不变
  const deadline = Date.now() + 10000;
  let after = null;
  let diff = 0;
  let last = null;
  while (Date.now() < deadline) {
    await sleep(400);
    const { parsed } = await callTool('analyze_histogram', {});
    last = parsed;
    if (parsed?.hasFrame !== true) continue;
    after = parsed.luma;
    diff = 0;
    for (let i = 0; i < 256; i++) diff += Math.abs((after[i] ?? 0) - (histBefore?.[i] ?? 0));
    if (diff > 0) break;
  }
  if (last?.hasFrame !== true) throw new Error('示波器无数据');
  if (diff <= 0) throw new Error('直方图没有变化，示波器数据源可能又接回原图了');
  return `Σ|Δ|=${diff}`;
});

step('撤销回到改前', async () => {
  const { isError, parsed } = await callTool('history_undo', {});
  if (isError || parsed?.ok !== true) throw new Error(JSON.stringify(parsed));
  const { parsed: p2 } = await callTool('params_get', {});
  if (Math.abs((p2?.adjust?.exposure ?? 1) - 0.5) < 1e-6) throw new Error('撤销无效，曝光仍是 0.5');
  return `exposure=${p2?.adjust?.exposure}`;
});

step('预设：保存 → 应用 → 删除', async () => {
  const name = 'mcp-selftest-' + Date.now().toString(36);
  const s = await callTool('preset_save', { name });
  if (s.isError) throw new Error(JSON.stringify(s.parsed));
  const list = await callTool('preset_list', {});
  if (list.isError) throw new Error(JSON.stringify(list.parsed));
  const arr = Array.isArray(list.parsed) ? list.parsed : list.parsed?.items ?? [];
  const hit = arr.find((x) => String(x?.name ?? '') === name);
  if (!hit) throw new Error('保存后列表里找不到该预设');
  const ap = await callTool('preset_apply', { name });
  if (ap.isError || ap.parsed?.ok !== true) throw new Error(JSON.stringify(ap.parsed));
  const rm = await callTool('preset_remove', { id: String(hit.id ?? hit.name), confirm: true });
  if (rm.isError) throw new Error(JSON.stringify(rm.parsed));
  return `预设 ${name} 完整走通`;
});

step('LUT 库可读', async () => {
  const { isError, parsed } = await callTool('lut_list', {});
  if (isError) throw new Error(JSON.stringify(parsed));
  const n = Array.isArray(parsed) ? parsed.length : 0;
  return `${n} 个用户 LUT`;
});

step('说人话修图（规则 / 语义 / LLM 链路）', async () => {
  const { isError, parsed } = await callTool('prompt_apply', { text: '整体调亮一点' });
  if (isError) throw new Error(JSON.stringify(parsed));
  return `返回 ${JSON.stringify(parsed)}`;
});

step('导出到磁盘', async () => {
  try {
    fs.rmSync(OUT, { force: true });
  } catch {
    /* 忽略 */
  }
  const { isError, parsed } = await callTool('export_image', { format: 'png', path: OUT });
  if (isError || parsed?.ok !== true) throw new Error(JSON.stringify(parsed));
  if (!fs.existsSync(OUT)) throw new Error('文件未落盘：' + OUT);
  const size = fs.statSync(OUT).size;
  if (size < 1000) throw new Error('导出文件过小，可能失败：' + size);
  return `${(size / 1024).toFixed(0)} KB → ${OUT}`;
});

step('导出 TIFF（自写编码器，验证真的是 TIFF 而不是换了个后缀）', async () => {
  const outTiff = path.join(os.tmpdir(), 'lumedit-mcp-selftest-export.tif');
  try {
    fs.rmSync(outTiff, { force: true });
  } catch {
    /* 忽略 */
  }
  const { isError, parsed } = await callTool('export_image', { format: 'tiff', path: outTiff });
  if (isError || parsed?.ok !== true) throw new Error(JSON.stringify(parsed));
  if (!fs.existsSync(outTiff)) throw new Error('文件未落盘：' + outTiff);
  const buf = fs.readFileSync(outTiff);
  const little = buf[0] === 0x49 && buf[1] === 0x49;
  const big = buf[0] === 0x4d && buf[1] === 0x4d;
  if (!little && !big) throw new Error('不是 TIFF 魔数：' + buf.subarray(0, 4).toString('hex'));
  // 魔数必须是 42，且 IFD0 偏移必须是 8（我们自己的布局）
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  if (dv.getUint16(2, little) !== 42 || dv.getUint32(4, little) !== 8) {
    throw new Error('TIFF 头部不合法');
  }
  const size = buf.length;
  fs.rmSync(outTiff, { force: true });
  return `${(size / 1024).toFixed(0)} KB，字节序 ${little ? 'II' : big ? 'MM' : '?'}`;
});

step('导出到剪贴板', async () => {
  const { isError, parsed } = await callTool('export_clipboard', {});
  if (isError || parsed?.ok !== true) throw new Error(JSON.stringify(parsed));
  return `${parsed.bytes} 字节`;
});

step('修饰·污点修复：落笔后可列出笔画', async () => {
  const before = await callTool('retouch_list', {});
  if (before.isError) throw new Error(JSON.stringify(before.parsed));
  const { isError, parsed } = await callTool('retouch_heal', {
    path: [{ x: 0.5, y: 0.5 }],
    radius: 0.02,
  });
  if (isError || parsed?.ok !== true) throw new Error(JSON.stringify(parsed));
  const after = await callTool('retouch_list', {});
  const n = Array.isArray(after.parsed?.strokes) ? after.parsed.strokes.length : 0;
  if (n !== 1) throw new Error('应有 1 笔，实际 ' + n);
  if (after.parsed.strokes[0].kind !== 'heal') throw new Error('笔画类型应为 heal');
  return `1 笔 heal，半径 ${after.parsed.strokes[0].radius}`;
});

step('修饰·仿制图章：取样偏移随取样点固定', async () => {
  const { isError, parsed } = await callTool('retouch_stamp', {
    from: { x: 0.2, y: 0.2 },
    to: [{ x: 0.6, y: 0.6 }, { x: 0.62, y: 0.6 }],
    radius: 0.03,
    opacity: 0.8,
  });
  if (isError || parsed?.ok !== true) throw new Error(JSON.stringify(parsed));
  const { parsed: l } = await callTool('retouch_list', {});
  const st = (l?.strokes ?? []).find((s) => s.kind === 'clone');
  if (!st) throw new Error('找不到 clone 笔画');
  // dx/dy = 取样点 - 落笔点 = (0.2-0.6, 0.2-0.6)
  if (Math.abs(st.dx - -0.4) > 1e-6 || Math.abs(st.dy - -0.4) > 1e-6) {
    throw new Error(`偏移不对：dx=${st.dx} dy=${st.dy}，应为 -0.4/-0.4`);
  }
  if (Math.abs(st.opacity - 0.8) > 1e-6) throw new Error('不透明度未生效：' + st.opacity);
  return `dx=${st.dx} dy=${st.dy} opacity=${st.opacity}`;
});

step('修饰确实改变了导出像素（证明进了渲染管线，不只是存进参数）', async () => {
  const a = path.join(os.tmpdir(), 'lumedit-mcp-selftest-retouch-a.png');
  const b = path.join(os.tmpdir(), 'lumedit-mcp-selftest-retouch-b.png');
  for (const f of [a, b]) {
    try {
      fs.rmSync(f, { force: true });
    } catch {
      /* 忽略 */
    }
  }
  const r1 = await callTool('export_image', { format: 'png', path: a });
  if (r1.isError) throw new Error(JSON.stringify(r1.parsed));
  const r2 = await callTool('retouch_stamp', {
    from: { x: 0.1, y: 0.1 },
    to: [{ x: 0.5, y: 0.5 }],
    radius: 0.06,
    opacity: 1,
  });
  if (r2.isError) throw new Error(JSON.stringify(r2.parsed));
  await sleep(800); // 等预览管线跑完，导出跟预览同一套 Stage
  const r3 = await callTool('export_image', { format: 'png', path: b });
  if (r3.isError) throw new Error(JSON.stringify(r3.parsed));
  const ba = fs.readFileSync(a);
  const bb = fs.readFileSync(b);
  if (ba.length === bb.length && ba.equals(bb)) {
    throw new Error('两次导出字节完全一致，修饰没有进渲染管线');
  }
  return `${(ba.length / 1024).toFixed(0)}KB → ${(bb.length / 1024).toFixed(0)}KB，字节有差异`;
});

step('修饰·清空', async () => {
  const { isError, parsed } = await callTool('retouch_clear', {});
  if (isError || parsed?.ok !== true) throw new Error(JSON.stringify(parsed));
  const { parsed: l } = await callTool('retouch_list', {});
  const n = Array.isArray(l?.strokes) ? l.strokes.length : -1;
  if (n !== 0) throw new Error('清空后仍有 ' + n + ' 笔');
  return '已清空';
});

step('矩形选框：类型 / 区域 / 羽化经 MCP 落地，且真的进渲染管线', async () => {
  const a = path.join(os.tmpdir(), 'lumedit-mcp-selftest-marquee-a.png');
  const b = path.join(os.tmpdir(), 'lumedit-mcp-selftest-marquee-b.png');
  for (const f of [a, b]) {
    try {
      fs.rmSync(f, { force: true });
    } catch {
      /* 忽略 */
    }
  }
  const g = await callTool('gradation_add', {
    type: 'rect', x1: 0.2, y1: 0.2, x2: 0.8, y2: 0.8, feather: 0.05,
  });
  if (g.isError || g.parsed?.ok !== true) throw new Error(JSON.stringify(g.parsed));

  // 回读：类型、区域、羽化必须原样落进参数（只存进内存不算数）
  const { parsed: pg } = await callTool('params_get', {});
  const list = Array.isArray(pg?.gradations) ? pg.gradations : null;
  if (!list || !list.length) throw new Error('gradations 为空，参数未落盘');
  const last = list[list.length - 1];
  if (last.type !== 'rect') throw new Error('类型不是 rect：' + last.type);
  if (Math.abs(last.x1 - 0.2) > 1e-6 || Math.abs(last.y2 - 0.8) > 1e-6) {
    throw new Error(`区域未落地：${last.x1},${last.y1},${last.x2},${last.y2}`);
  }
  if (Math.abs((last.feather ?? 0) - 0.05) > 1e-6) {
    throw new Error('羽化未落地：' + last.feather);
  }

  // 给这一层加曝光后导出，字节必须变化（证明选框进了渲染管线而非只写参数）
  const r1 = await callTool('export_image', { format: 'png', path: a });
  if (r1.isError) throw new Error(JSON.stringify(r1.parsed));
  const patched = list.map((x) => (x.id === last.id ? { ...x, exposure: 1.2 } : x));
  const sp = await callTool('params_set', { patch: { gradations: patched } });
  if (sp.isError) throw new Error(JSON.stringify(sp.parsed));
  await sleep(600);
  const r2 = await callTool('export_image', { format: 'png', path: b });
  if (r2.isError) throw new Error(JSON.stringify(r2.parsed));
  const ba = fs.readFileSync(a);
  const bb = fs.readFileSync(b);
  if (ba.length === bb.length && ba.equals(bb)) {
    throw new Error('两次导出字节一致，矩形选框没有进渲染管线');
  }
  return `rect 已落地（feather=${last.feather}），导出 ${(ba.length / 1024).toFixed(0)}KB → ${(bb.length / 1024).toFixed(0)}KB`;
});

step('矩形选框·清空（避免污染后续用例）', async () => {
  const { parsed: pg } = await callTool('params_get', {});
  const list = Array.isArray(pg?.gradations) ? pg.gradations : [];
  const kept = list.filter((x) => x.type !== 'rect' && x.type !== 'ellipse');
  const sp = await callTool('params_set', { patch: { gradations: kept } });
  if (sp.isError) throw new Error(JSON.stringify(sp.parsed));
  return `剩余蒙版 ${kept.length} 层`;
});

step('影调：参数化曲线经 MCP 落地且真的进渲染管线', async () => {
  const a = path.join(os.tmpdir(), 'lumedit-mcp-selftest-tone-a.png');
  const b = path.join(os.tmpdir(), 'lumedit-mcp-selftest-tone-b.png');
  for (const f of [a, b]) {
    try {
      fs.rmSync(f, { force: true });
    } catch {
      /* 忽略 */
    }
  }
  const r1 = await callTool('export_image', { format: 'png', path: a });
  if (r1.isError) throw new Error(JSON.stringify(r1.parsed));
  const r2 = await callTool('tone_set', { shadows: 80, highlights: -60 });
  if (r2.isError) throw new Error(JSON.stringify(r2.parsed));
  // 参数必须真的落进去（enabled 应因给了非零分区值而自动打开）
  const { parsed: pg } = await callTool('params_get', {});
  const tc = pg?.toneCurve;
  if (!tc || tc.shadows !== 80 || tc.highlights !== -60 || tc.enabled !== true) {
    throw new Error('参数化曲线未落地：' + JSON.stringify(tc));
  }
  await sleep(800);
  const r3 = await callTool('export_image', { format: 'png', path: b });
  if (r3.isError) throw new Error(JSON.stringify(r3.parsed));
  const ba = fs.readFileSync(a);
  const bb = fs.readFileSync(b);
  if (ba.length === bb.length && ba.equals(bb)) {
    throw new Error('两次导出字节完全一致，参数化曲线没有进渲染管线');
  }
  return `阴影+80 / 高光-60，导出 ${(ba.length / 1024).toFixed(0)}KB → ${(bb.length / 1024).toFixed(0)}KB`;
});

step('影调·分区边界被夹成递增（脏输入不给渲染端）', async () => {
  const r = await callTool('tone_set', { split1: 0.8, split2: 0.2, split3: 0.9 });
  if (r.isError) throw new Error(JSON.stringify(r.parsed));
  const { parsed: pg } = await callTool('params_get', {});
  const tc = pg?.toneCurve;
  if (!tc) throw new Error('拿不到 toneCurve');
  if (!(tc.split1 < tc.split2 && tc.split2 < tc.split3)) {
    throw new Error('边界未递增：' + JSON.stringify([tc.split1, tc.split2, tc.split3]));
  }
  return `${tc.split1.toFixed(2)} < ${tc.split2.toFixed(2)} < ${tc.split3.toFixed(2)}`;
});

step('影调·一键转档（直方图驱动，产出可解释的分区值）', async () => {
  const r = await callTool('raw_convert', {});
  if (r.isError) throw new Error(JSON.stringify(r.parsed));
  const tc = r.parsed?.toneCurve;
  if (!tc) throw new Error('转档未回传 toneCurve');
  const segs = [tc.shadows, tc.darks, tc.lights, tc.highlights];
  if (!segs.every((v) => typeof v === 'number' && v >= -100 && v <= 100)) {
    throw new Error('分区值越界：' + JSON.stringify(segs));
  }
  return `阴影 ${tc.shadows} / 暗部 ${tc.darks} / 亮部 ${tc.lights} / 高光 ${tc.highlights}`;
});

step('影调·复位', async () => {
  const r = await callTool('tone_reset', {});
  if (r.isError) throw new Error(JSON.stringify(r.parsed));
  const { parsed: pg } = await callTool('params_get', {});
  const tc = pg?.toneCurve;
  if (!tc || tc.enabled !== false || tc.shadows !== 0 || tc.highlights !== 0) {
    throw new Error('复位不彻底：' + JSON.stringify(tc));
  }
  return '四段归零、已停用';
});

step('AI 能力查询', async () => {
  const { isError, parsed } = await callTool('ai_features', {});
  // 未打包原生运行时时不算失败，只要求通道本身通
  if (isError) throw new Error(JSON.stringify(parsed));
  return JSON.stringify(parsed).slice(0, 120);
});

step('模型清单可读', async () => {
  const { isError, parsed } = await callTool('models_list', {});
  if (isError) throw new Error(JSON.stringify(parsed));
  const n = Array.isArray(parsed) ? parsed.length : Object.keys(parsed ?? {}).length;
  return `${n} 项`;
});

step('数据目录信息', async () => {
  const { isError, parsed } = await callTool('data_info', {});
  if (isError) throw new Error(JSON.stringify(parsed));
  return JSON.stringify(parsed).slice(0, 120);
});

step('破坏性工具有护栏（不给 confirm 必须拒绝）', async () => {
  const { isError, text } = await callTool('data_clearModels', {});
  if (!isError) throw new Error('没有 confirm 竟然执行了，护栏失效');
  if (!/confirm/.test(text)) throw new Error('错误信息没有说明原因：' + text);
  return '已拒绝并说明原因';
});

// 软打样是「只看不改」的辅助：开与关必须导出出**完全一样**的字节。
// 这是它最容易坏的地方——一旦被接进管线（而不是只在上屏那一步跑），
// 导出的图就会被模拟值和洋红高亮污染，而这个错误在界面上几乎看不出来。
step('蒙版反选（矩形内 → 矩形外，方向正确）', async () => {
  // 小矩形（约 2.5% 面积）+ 提亮 1.5EV：正选只亮一小块，反选亮其余全部。
  // 断言取「反选后画面均值明显更高」，而不是只看字节不同——字节不同只能证明
  // 参数生效，证明不了翻转的**方向**是对的。
  //
  // 时序：hasFrame 一直为 true，waitFrame 会立刻返回，读到的可能还是上一帧。
  // 所以这里轮询到均值真的动为止（软渲染下出帧慢，给 15s）。
  const box = { type: 'rect', x1: 0.42, y1: 0.42, x2: 0.58, y2: 0.58, feather: 0, exposure: 1.5 };
  const meanNow = async () => {
    const h = await callTool('analyze_histogram', {});
    const m = lumaMean(h.parsed);
    if (m == null) throw new Error('拿不到直方图：' + JSON.stringify(h.parsed));
    return m;
  };
  const waitMeanAwayFrom = async (from, ms = 15000) => {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) {
      const m = await meanNow();
      // 阈值不能按「肉眼可见」定：2.5% 面积的小矩形在暗素材上只让均值 +0.5 左右，
      // 卡严了会把正常行为判成没生效。这里只要求「确实动了」。
      if (Math.abs(m - from) > 0.08) return m;
      await sleep(300);
    }
    throw new Error(`等不到均值变化（一直 ${from.toFixed(1)}）`);
  };
  const reset = async () => {
    await callTool('params_reset', { scope: 'color' });
    await sleep(400);
    return meanNow();
  };

  const base = await reset();
  let add = await callTool('gradation_add', { ...box, invert: false });
  if (add.isError || add.parsed?.ok !== true) throw new Error(JSON.stringify(add.parsed));
  const meanNormal = await waitMeanAwayFrom(base);

  const base2 = await reset();
  add = await callTool('gradation_add', { ...box, invert: true });
  if (add.isError || add.parsed?.ok !== true) throw new Error(JSON.stringify(add.parsed));
  const meanInvert = await waitMeanAwayFrom(base2);

  if (!(meanInvert > meanNormal + 1)) {
    throw new Error(`反选后应明显更亮（矩形仅占约 2.5%）：正选 ${meanNormal.toFixed(1)} → 反选 ${meanInvert.toFixed(1)}`);
  }
  await callTool('params_reset', { scope: 'color' });
  await sleep(300);
  return `基准 ${base.toFixed(1)} → 正选 ${meanNormal.toFixed(1)} / 反选 ${meanInvert.toFixed(1)}`;
});

step('软打样不进导出（开 / 关两次导出字节一致）', async () => {
  const a = path.join(os.tmpdir(), 'lumedit-mcp-selftest-proof-off.png');
  const b = path.join(os.tmpdir(), 'lumedit-mcp-selftest-proof-on.png');
  for (const f of [a, b]) {
    try {
      fs.rmSync(f, { force: true });
    } catch {
      /* 忽略 */
    }
  }
  const off = await callTool('softproof_set', { enabled: false });
  if (off.isError) throw new Error(JSON.stringify(off.parsed));
  const r1 = await callTool('export_image', { format: 'png', path: a });
  if (r1.isError || r1.parsed?.ok !== true) throw new Error(JSON.stringify(r1.parsed));
  const on = await callTool('softproof_set', { enabled: true, target: 'cmyk', gamutWarning: true });
  if (on.isError) throw new Error(JSON.stringify(on.parsed));
  if (on.parsed?.softProof?.target !== 'cmyk') throw new Error('目标空间没落地：' + JSON.stringify(on.parsed));
  const r2 = await callTool('export_image', { format: 'png', path: b });
  if (r2.isError || r2.parsed?.ok !== true) throw new Error(JSON.stringify(r2.parsed));
  const ba = fs.readFileSync(a);
  const bb = fs.readFileSync(b);
  if (!ba.equals(bb)) throw new Error(`开软打样后导出字节变了：${ba.length} vs ${bb.length}`);
  // 收尾：别把软打样开着留给后面的用例
  await callTool('softproof_set', { enabled: false });
  return `两次导出 ${(ba.length / 1024).toFixed(0)} KB，逐字节一致`;
});

step('未知工具应报错', async () => {
  const { isError } = await callTool('mcp_this_tool_does_not_exist', {});
  if (!isError) throw new Error('未知工具居然成功了');
  return '已报错';
});

// ---------------------------------------------------------------- 执行

const list = only ? results.filter((r) => r.title.includes(only)) : results;
let pass = 0;
let fail = 0;
console.log('=== LumEdit MCP 端到端自检 ===');
for (const s of list) {
  const t0 = Date.now();
  try {
    const info = await s.fn();
    pass++;
    console.log(`  PASS  ${s.title}  (${Date.now() - t0}ms)  ${info ?? ''}`);
  } catch (e) {
    fail++;
    console.log(`  FAIL  ${s.title}  (${Date.now() - t0}ms)  ${e.message}`);
  }
}
console.log(`=== ${pass} 通过 / ${fail} 失败 ===`);
child.kill();
process.exit(fail === 0 ? 0 : 1);
