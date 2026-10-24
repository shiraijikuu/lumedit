// GLSL 着色器验证：直接从 TS 源文件抽取 VERT/FRAG，在真实 WebGL2 上下文里编译链接并做功能断言。
//
// 为什么需要它（冒烟测试覆盖不到的部分）：
//   1) 冒烟测试跑的是打包后的 JS bundle，看不到 uniform 是否被 GLSL 优化掉；
//      这里用 getActiveUniform 列真实生效的 uniform，只写代码不生效时立刻暴露。
//   2) RG32F 浮点纹理 / OES_texture_float_linear 的支持情况只能在真实 GL 上下文里探测。
//   3) 位移场、频率分离这类纯着色器行为，用受控输入做像素级断言比截图比对更稳。
//
// 用法：npm run smoke:glsl
// 退出码 0 = 全部通过；1 = 有断言失败或加载失败。
const { app, BrowserWindow } = require('electron');
const path = require('path');
const fs = require('fs');

app.commandLine.appendSwitch('use-gl', 'angle');
app.commandLine.appendSwitch('use-angle', 'swiftshader');
app.commandLine.appendSwitch('enable-unsafe-swiftshader');
app.commandLine.appendSwitch('no-sandbox');

const ROOT = path.resolve(__dirname, '../..');
// 着色器 chunk：`${NAME}` → 从哪个文件的哪个导出取
const CHUNKS = {
  SRGB_TRANSFER_GLSL: () => grabExport('src/core/render/chunks/colorSpace.glsl.ts', 'SRGB_TRANSFER_GLSL'),
};
function grabExport(rel, name) {
  const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
  const m = src.match(new RegExp('export const ' + name + ' = /\\* glsl \\*/ `([\\s\\S]*?)`;'));
  if (!m) throw new Error('无法从 ' + rel + ' 抽取 ' + name);
  return m[1];
}
const STAGES = {
  FaceRefine: 'src/core/render/stages/FaceRefineStage.ts',
  Liquify: 'src/core/render/stages/LiquifyStage.ts',
  SoftProof: 'src/core/render/stages/SoftProofStage.ts',
};

// stdout 可能被调用方的管道（head/tail）提前关闭 → EPIPE 会让 Electron 弹模态框。
function say(s) {
  try { process.stdout.write(String(s) + '\n'); } catch (_) { /* EPIPE: 忽略 */ }
}
process.stdout.on('error', () => {});

function extractShaders() {
  const out = {};
  for (const [key, rel] of Object.entries(STAGES)) {
    const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    const grab = (name) => {
      const re = new RegExp('const ' + name + ' = /\\* glsl \\*/ `([\\s\\S]*?)`;');
      const m = src.match(re);
      if (!m) throw new Error('无法从 ' + rel + ' 抽取 ' + name + '（模板字面量格式是否变了？）');
      return m[1];
    };
    // 着色器里的 ${XXX} 是 TS 模板插值，抽取到的是未展开的原始文本；
    // 这里把已知 chunk 从源文件里取出来代进去，保证编译的就是线上真正用的那一份
    const expand = (src) => {
      let out = src;
      const re = /\$\{([A-Za-z0-9_]+)\}/g;
      for (const m of [...src.matchAll(re)]) {
        const chunk = CHUNKS[m[1]];
        if (!chunk) throw new Error('未登记的着色器 chunk: ${' + m[1] + '}（请在 CHUNKS 里补上来源文件与导出名）');
        out = out.split(m[0]).join(chunk());
      }
      return out;
    };
    out[key] = { VERT: expand(grab('VERT')), FRAG: expand(grab('FRAG')) };
    say(`[glsl] ${key}: VERT ${out[key].VERT.length} chars, FRAG ${out[key].FRAG.length} chars`);
  }
  return out;
}

let finished = false;
function finish(code, msg) {
  if (finished) return;
  finished = true;
  say(msg);
  setTimeout(() => app.exit(code), 300);
}

process.on('uncaughtException', (e) => finish(1, 'GLSL_UNCAUGHT: ' + ((e && e.stack) || e)));

app.whenReady().then(async () => {
  let shaders;
  try {
    shaders = extractShaders();
  } catch (e) {
    return finish(1, 'GLSL_EXTRACT_FAIL: ' + ((e && e.message) || e));
  }

  const win = new BrowserWindow({ show: false, width: 400, height: 300 });
  const timer = setTimeout(() => finish(1, 'GLSL_TIMEOUT: 60s 内未得到结果'), 60000);
  win.webContents.on('render-process-gone', (_e, d) => {
    clearTimeout(timer);
    finish(1, 'GLSL_CRASH: ' + d.reason);
  });

  try {
    await win.loadFile(path.join(__dirname, 'index.html'));
    const r = await win.webContents.executeJavaScript(
      'window.__runTests(' + JSON.stringify(shaders) + ')'
    );
    clearTimeout(timer);
    say('');
    for (const s of r.steps) say(`  ${s.ok ? 'PASS' : 'FAIL'}  ${s.n}${s.detail ? '  [' + s.detail + ']' : ''}`);
    say('');
    for (const n of r.notes || []) say('[note] ' + n);
    const failedCount = r.steps.filter((s) => !s.ok).length;
    say(`\n===== ${r.steps.length - failedCount} passed, ${failedCount} failed =====`);
    if (r.error) say('ERROR: ' + r.error);
    finish(r.ok ? 0 : 1, r.ok ? 'GLSL_PASS' : 'GLSL_FAIL');
  } catch (e) {
    clearTimeout(timer);
    finish(1, 'GLSL_LOAD_FAIL: ' + ((e && e.message) || e));
  }
});
