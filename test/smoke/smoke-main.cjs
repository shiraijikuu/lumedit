// Electron 冒烟测试启动器：隐藏窗口 + SwiftShader 软渲染 WebGL2，
// 根据页面 document.title（SMOKE_PASS / SMOKE_FAIL）决定进程退出码。
const { app, BrowserWindow, protocol, ipcMain } = require('electron');
const path = require('path');
const fs = require('fs');

// 无独显/CI 环境下用 SwiftShader 提供 WebGL2
app.commandLine.appendSwitch('use-gl', 'angle');
app.commandLine.appendSwitch('use-angle', 'swiftshader');
app.commandLine.appendSwitch('enable-unsafe-swiftshader');
app.commandLine.appendSwitch('no-sandbox');
app.commandLine.appendSwitch('enable-unsafe-webgpu');

// AI 冒烟：注册 lumedit://ort 协议，指向 node_modules 内的 onnxruntime-web dist
protocol.registerSchemesAsPrivileged([
  {
    scheme: 'lumedit',
    privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true },
  },
]);

let finished = false;
// --tier=basic 时给 smoke.html 加 #basic，加载 basic 档 define 编译的 bundle
const tierArg = process.argv.find((a) => a.startsWith('--tier='));
const tier = tierArg ? tierArg.split('=')[1] : '';
function finish(code, msg) {
  if (finished) return;
  finished = true;
  console.log(msg);
  // 给日志一点时间刷出
  setTimeout(() => app.exit(code), 300);
}

app.whenReady().then(() => {
  const ortDir = path.join(__dirname, '../../node_modules/onnxruntime-web/dist');
  protocol.handle('lumedit', async (request) => {
    try {
      const u = new URL(request.url);
      if (u.hostname !== 'ort') return new Response('not found', { status: 404 });
      const name = path.basename(decodeURIComponent(u.pathname));
      if (!/^[\w.\-]+$/.test(name) || name.includes('..')) {
        return new Response('bad request', { status: 400 });
      }
      const data = await fs.promises.readFile(path.join(ortDir, name));
      const ct = name.endsWith('.wasm') ? 'application/wasm' : 'text/javascript; charset=utf-8';
      return new Response(new Uint8Array(data), {
        status: 200,
        headers: { 'content-type': ct, 'access-control-allow-origin': '*', 'cache-control': 'no-store' },
      });
    } catch (e) {
      return new Response('asset error: ' + (e && e.message ? e.message : String(e)), { status: 500 });
    }
  });

  // 内置模型直通：冒烟页面本来不挂 preload，render 侧拿不到模型字节，
  // 于是「浏览器内 inpaint」这类端到端断言只能跳过。这里按 key 直接读磁盘，
  // 让断言在冒烟里真跑（真跑过才知道模型在 ort-web 上能不能用）。
  const bundledDir = path.join(__dirname, '../../build/ai-models');
  const manifestPath = path.join(bundledDir, 'manifest.json');
  const readBundled = async (key) => {
    const j = JSON.parse(await fs.promises.readFile(manifestPath, 'utf-8'));
    const rec = (j.models || []).find((m) => m.key === key);
    if (!rec) throw new Error('冒烟：manifest 里没有该模型 key：' + key);
    const b = await fs.promises.readFile(path.join(bundledDir, rec.file));
    return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
  };
  ipcMain.handle('model:arrayBuffer', async (_e, key) => readBundled(key));
  ipcMain.handle('model:isDownloaded', async (_e, key) => {
    try {
      await readManifestEntry(key);
      return true;
    } catch {
      return false;
    }
  });
  async function readManifestEntry(key) {
    const j = JSON.parse(await fs.promises.readFile(manifestPath, 'utf-8'));
    const rec = (j.models || []).find((m) => m.key === key);
    if (!rec) throw new Error('missing');
    return rec;
  }
  ipcMain.handle('model:list', async () => ({ version: 1, models: {} }));

  const win = new BrowserWindow({
    show: false,
    width: 800,
    height: 600,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      preload: path.join(__dirname, '../../dist-electron/preload.cjs'),
    },
  });

  const timer = setTimeout(() => finish(1, 'SMOKE_TIMEOUT: 60s 内未得到结果'), 60000);

  win.webContents.on('page-title-updated', (e, title) => {
    e.preventDefault();
    if (title === 'SMOKE_PASS') {
      clearTimeout(timer);
      finish(0, title);
    } else if (title.startsWith('SMOKE_FAIL')) {
      clearTimeout(timer);
      finish(1, title);
    }
  });
  win.webContents.on('console-message', (_e, _level, message) => {
    console.log('[page]', message);
  });
  win.webContents.on('render-process-gone', (_e, details) => {
    clearTimeout(timer);
    finish(1, `SMOKE_CRASH: ${details.reason}`);
  });

  win.loadFile(path.join(__dirname, 'smoke.html'), tier ? { hash: tier } : {}).catch((err) => finish(1, `loadFile failed: ${err}`));
});
