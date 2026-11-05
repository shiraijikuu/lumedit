// LumEdit 主进程：窗口、文件 IPC、中文菜单、双轨检查更新
// （语义版本走 electron-updater；同版本 build 修订走远程 update.json，对齐 camera-watermark-windows）
import { app, BrowserWindow, clipboard, ClipboardItem, ipcMain, dialog, Menu, nativeImage, shell, protocol, screen, utilityProcess } from 'electron';
import type { UtilityProcess } from 'electron';
import { autoUpdater } from 'electron-updater';
import path from 'node:path';
import fs from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { protectConsoleStreams } from './processStreams';

protectConsoleStreams();

// 自定义特权协议：AI Worker（classic）经 lumedit://ort/* 以 fetch 语义加载 ONNX Runtime 的
// UMD 与 wasm 资产，规避 file:// 下 Worker 取 wasm 的限制；单线程 numThreads=1，无需 COOP/COEP。
// 必须在 app.ready 前注册。
protocol.registerSchemesAsPrivileged([
  {
    scheme: 'lumedit',
    privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true },
  },
]);
import { createFileAccessPolicy } from './fileAccess';
import { initMcpBridge, registerMcpBridgeIpc } from './mcpBridge';
import { mt, mtf, setMainLocale } from './i18n';
import { RawCacheSetup } from './rawCacheSetup';
import { RawCacheSettingsStore, DEFAULT_RAW_CACHE_QUOTA } from './rawCacheSettings';
import type { RawCacheConsent } from '../src/core/raw/rawWorkflow';
import { utilityProcess as rawUtilityProcess } from 'electron';
import { decodeRawHighBitDepth, decodeRawDraft, rawDraftAdmission, RawDevelopError, rawDevelopFailure } from './rawHighBitDepth';
import { RawLocatorService } from './rawLocator';
import type { RawDevelopmentRef } from '../src/core/raw/rawDevelopment';
import type { RawDraftDecodeRequest, RawHighBitDepthRequest } from '../src/core/raw/rawDecodeTypes';
import { DataDirManager } from './dataPaths';
import { PluginManager } from './plugins/pluginManager';
import { ModelStore, collectUsage, collectBuiltinUsage, collectAppUsage } from './plugins/modelStore';
import { createWorkerReadiness, type WorkerReadiness } from './workerReadiness';

/** app.getPath 在个别平台/早期调用会抛，包一层返回 undefined */
function safeGetPath(name: 'logs' | 'userData' | 'temp'): string | undefined {
  try {
    return app.getPath(name);
  } catch {
    return undefined;
  }
}
import type { ModelDescriptor } from './plugins/modelStore';
import type { StorePlugin } from '../src/shared/pluginTypes';
import type { NativeOp } from './aiNative/nativeAi';
import { decodeRawFull } from './rawDecoder';
import type { RawFrameRequest } from '../src/core/image/rawFrame';
// AI 相关模块仅在 AI 档动态加载（需要 onnxruntime-node，基础档没有）
let matchStyle: ((text: string) => Promise<unknown>) | undefined;
let matchStyleTopN: ((text: string, n: number) => Promise<unknown>) | undefined;
let initStyleEmbeddings: (() => Promise<void>) | undefined;
let parseEditPlan: ((text: string) => Promise<unknown>) | undefined;
let isComplexInstruction: ((text: string) => boolean) | undefined;
let parseEditInstruction: ((instruction: string) => Promise<unknown>) | undefined;

// 语义/LLM 模块的加载不再由编译期档位决定：模块本身只是 JS，真正的能力门禁在
// aiRuntimePresent()（包里有没有模型）与各 IPC 的 redistribution 过滤上。
// 缺失 ort / 模型时的失败由调用点的 catch 与门禁兜住。
Promise.all([
  import('./aiNative/styleEmbed'),
  import('./aiNative/aiEditAssistant'),
  import('./aiNative/llmEngine'),
]).then(([se, ae, le]) => {
  matchStyle = se.matchStyle;
  matchStyleTopN = se.matchStyleTopN;
  initStyleEmbeddings = se.initStyleEmbeddings;
  parseEditPlan = ae.parseEditPlan;
  isComplexInstruction = ae.isComplexInstruction;
  parseEditInstruction = le.parseEditInstruction;
}).catch(err => {
  console.warn('[AI] Failed to load AI modules:', err);
});

// 远程调试端口：无鉴权，任何能连到它的本机进程都能列页面、读存储、跑任意 JS。
// 打包版默认不开（与「隐私优先」冲突）；开发态保留，供 scripts/cdp-*.mjs 做真机
// 自检。确有需要时显式给 LUMEDIT_CDP=1，端口可用 LUMEDIT_CDP_PORT 覆盖。
if (!app.isPackaged || process.env.LUMEDIT_CDP === '1') {
  app.commandLine.appendSwitch('remote-debugging-port', process.env.LUMEDIT_CDP_PORT || '9223');
}
// 默认开启 DirectComposition；GDI CopyFromScreen 抓 DC 内容不可靠，真机验证一律用 DXGI(bettercam)

// ---------------- 文件访问授权（渲染层只能读写用户手势授权过的位置） ----------------
const fileAccess = createFileAccessPolicy();

// 外部链接只允许 http(s)（防 file:// / 任意协议被渲染层唤起）
function isSafeExternalUrl(url: unknown): url is string {
  return typeof url === 'string' && /^https?:\/\//i.test(url);
}

// ---------------- 数据目录 / 插件 / 模型（阶段：插件化 AI） ----------------
let dataDirs: DataDirManager | null = null;
let pluginManager: PluginManager | null = null;
let modelStore: ModelStore | null = null;
// 内置模型目录（打包后 resources/ai-models）。原生 AI（onnxruntime-node + sharp）在独立的
// utilityProcess 子进程中运行（独立 OS 进程，原生崩溃只杀 AI 进程、不闪退主程序），懒启动、单例常驻。
let bundledModelsDirPath = '';
interface AiWorkerResult {
  ok: boolean;
  buffer?: ArrayBuffer;
  mime?: string;
  width?: number;
  height?: number;
  channels?: number;
  score?: number;
  /** face-parsing：人脸几何与覆盖率（用于 UI 提示 + 着色器几何先验） */
  face?: {
    rect?: [number, number, number, number];
    skin: number;
    fine: number;
    face: number;
    cropped: boolean;
    detector: 'yunet' | 'centroid' | 'none';
    detectScore?: number;
    faceWidthRatio?: number;
    /** 5 关键点，归一化 0..1：右眼/左眼/鼻尖/右嘴角/左嘴角 */
    landmarks?: number[];
  };
  error?: string;
}
interface AiPendingRec {
  resolve: (r: AiWorkerResult) => void;
  reject: (e: Error) => void;
  sender: Electron.WebContents;
}
let aiWorker: UtilityProcess | null = null;
let aiWorkerReady: Promise<void> | null = null;
let aiWorkerReadiness: WorkerReadiness | null = null;
const aiPending = new Map<string, AiPendingRec>();

// ---------------- AI 设备选优缓存 ----------------
// benchmarkDmlDevices 会对每块显卡各跑一次真实推理，开销大，且落在启动路径上。
// 选出的 deviceId 只取决于硬件，持久化后后续启动直接复用、跳过基准（首启才测）。
// 需要重测：设 LUMEDIT_DML_RESCAN=1；强制指定：设 LUMEDIT_DML_DEVICE=<n>。
let cachedDmlDevice: number | null = null;

function aiDeviceFile(): string {
  return path.join(D().configDir(), 'ai-device.json');
}
async function readAiDevice(): Promise<number | null> {
  try {
    const j = JSON.parse(await fs.readFile(aiDeviceFile(), 'utf-8')) as { dmlDevice?: number };
    return Number.isInteger(j?.dmlDevice) && (j.dmlDevice as number) >= 0 ? (j.dmlDevice as number) : null;
  } catch {
    return null;
  }
}
async function writeAiDevice(deviceId: number): Promise<void> {
  try {
    await fs.mkdir(path.dirname(aiDeviceFile()), { recursive: true });
    await fs.writeFile(aiDeviceFile(), JSON.stringify({ dmlDevice: deviceId }, null, 2), 'utf-8');
  } catch {
    /* 缓存写失败不影响运行 */
  }
}

function getAiWorker(): UtilityProcess {
  if (aiWorker) return aiWorker;
  if (!bundledModelsDirPath) throw new Error('bundled models dir not ready');
  // 独立 utility 进程：onnxruntime-node / DirectML / Dawn 的原生崩溃被 OS 进程边界隔离，
  // 只会让 AI 子进程退出（exit 非 0），主程序与已打开的图片不受影响；下次调用自动重启子进程。
  const worker = utilityProcess.fork(path.join(__dirname, 'aiWorker.cjs'), [], {
    stdio: ['ignore', 'pipe', 'pipe'],
    serviceName: 'lumedit-ai',
  });
  aiWorker = worker;
  aiWorkerReadiness = createWorkerReadiness();
  aiWorkerReady = aiWorkerReadiness.promise;
  {
    let settled = false;
    worker.on('message', (m: {
      type?: string;
      requestId?: string;
      ok?: boolean;
      bench?: { deviceId: number; timings: Record<number, number> };
      phase?: string;
      feature?: string;
      ratio?: number;
      message?: string;
      error?: string;
    }) => {
      if (m.type === 'ready') {
        if (!settled) {
          settled = true;
          if (m.bench) {
            console.log('[ai] selected DML device', m.bench.deviceId, JSON.stringify(m.bench.timings));
            // 记住选优结果，后续启动不再重复跑基准
            cachedDmlDevice = m.bench.deviceId;
            void writeAiDevice(m.bench.deviceId);
          }
          aiWorkerReadiness?.ready();
        }
        return;
      }
      if (m.type === 'progress' && m.requestId) {
        const rec = aiPending.get(m.requestId);
        if (rec && !rec.sender.isDestroyed()) {
          rec.sender.send('aiNative:progress', {
            requestId: m.requestId,
            phase: m.phase,
            feature: m.feature,
            ratio: m.ratio,
            message: m.message,
          });
        }
        return;
      }
      if (m.type === 'result' && m.requestId) {
        const rec = aiPending.get(m.requestId);
        if (rec) {
          aiPending.delete(m.requestId);
          rec.resolve(m as AiWorkerResult);
        }
        return;
      }
      if (m.type === 'fatal') {
        const err = new Error(m.error || 'AI 进程初始化失败');
        aiWorkerReadiness?.fail(err);
        console.error('[ai worker fatal]', m.error);
      }
    });
    // utilityProcess 没有 worker_threads 的 'error' 事件：子进程内未捕获的 JS 异常由其
    // uncaughtException 回传 fatal；原生崩溃 / 加载失败统一走 'exit'（code 非 0）。
    worker.stderr?.on('data', (d: Buffer) => {
      const line = d.toString().trim();
      if (line) console.error('[ai stderr]', line);
    });
    worker.on('exit', (code) => {
      aiWorker = null;
      aiWorkerReady = null;
      const err = new Error(code === 0 ? 'AI 进程已停止' : `AI 进程异常退出 (${code})，已自动隔离，可重试`);
      aiWorkerReadiness?.fail(err);
      aiWorkerReadiness = null;
      for (const [id, rec] of aiPending) {
        rec.reject(err);
        aiPending.delete(id);
      }
    });
  }
  // 设备优先级：环境变量强制 > 上次基准缓存 > 现场基准（仅首次/显式重扫时才测）
  const envDevice = process.env.LUMEDIT_DML_DEVICE ? Number(process.env.LUMEDIT_DML_DEVICE) : null;
  const forced = envDevice != null && Number.isInteger(envDevice) ? envDevice : null;
  const rescan = process.env.LUMEDIT_DML_RESCAN === '1';
  const fixedDevice = forced != null ? forced : rescan ? null : cachedDmlDevice;
  worker.postMessage({
    type: 'init',
    modelsDir: bundledModelsDirPath,
    benchmark: aiRuntimePresent() && fixedDevice == null,
    fixedDevice,
  });
  return worker;
}
function D(): DataDirManager {
  if (!dataDirs) throw new Error('data directory not initialized');
  return dataDirs;
}
async function initDataLayer(): Promise<void> {
  dataDirs = new DataDirManager({
    // electron-builder portable 自解压运行时注入该变量；安装版不存在 → 走默认/自定义
    portableDir: process.env.PORTABLE_EXECUTABLE_DIR ?? null,
    // 默认改为跟随安装目录（装在 D/E 盘就不占 C 盘）。dev 下不注入——
    // 否则 app.getPath('exe') 指向 node_modules/electron，数据会写进仓库依赖目录。
    installDir: app.isPackaged ? path.dirname(app.getPath('exe')) : null,
    localAppData: process.env.LOCALAPPDATA ?? '', // Windows 可靠；为空时 dataPaths 用 appData/Local 兜底

    userData: app.getPath('userData'),
    appProduct: 'LumEdit',
    pickCustomDir: async () => {
      const r = await dialog.showOpenDialog({
        properties: ['openDirectory', 'createDirectory'],
        title: '选择 LumEdit 数据目录',
      });
      return r.canceled || !r.filePaths[0] ? null : r.filePaths[0];
    },
  });
  const info = await dataDirs.init();
  // 载入上次的 AI 设备选优结果（存在则本次启动跳过 DML 基准）
  cachedDmlDevice = await readAiDevice();
  pluginManager = new PluginManager(dataDirs.pluginsDir());
  // 内置模型：打包后在 resources/ai-models；开发态回退项目 build/ai-models
  bundledModelsDirPath = app.isPackaged
    ? path.join(process.resourcesPath, 'ai-models')
    : path.join(process.cwd(), 'build', 'ai-models');
  modelStore = new ModelStore(dataDirs.modelsDir(), bundledModelsDirPath);
  if (info.migrated.length) {
    console.log('[LumEdit] data dir:', info.root, '(' + info.mode + ')', 'migrated:', info.migrated.map((m) => m.name).join(','));
  } else {
    console.log('[LumEdit] data dir:', info.root, '(' + info.mode + ')');
  }
}

// ORT 静态资产协议：lumedit://ort/<file> → 磁盘上的 onnxruntime-web dist（仅白名单文件名）
function registerAssetProtocol(): void {
  const ortDir = process.env.VITE_DEV_SERVER_URL
    ? path.join(app.getAppPath(), 'node_modules', 'onnxruntime-web', 'dist')
    : path.join(__dirname, '..', 'dist', 'ort');
  protocol.handle('lumedit', async (request) => {
    try {
      const u = new URL(request.url);
      if (u.hostname !== 'ort') return new Response('not found', { status: 404 });
      const name = path.basename(decodeURIComponent(u.pathname));
      if (!/^[\w.\-]+$/.test(name) || name.includes('..')) {
        return new Response('bad request', { status: 400 });
      }
      const fp = path.join(ortDir, name);
      const data = await fs.readFile(fp);
      const ct = name.endsWith('.wasm') ? 'application/wasm' : 'text/javascript; charset=utf-8';
      return new Response(new Uint8Array(data), {
        status: 200,
        headers: {
          'content-type': ct,
          'access-control-allow-origin': '*',
          'cache-control': 'no-store',
        },
      });
    } catch (e) {
      return new Response('asset error: ' + ((e as Error)?.message ?? ''), { status: 500 });
    }
  });
}

// ---------------- 用户自建 LUT 库（持久化到数据目录 user-luts） ----------------
interface UserLutRecord {
  id: string;
  name: string;
  category: string;
  file: string;
  addedAt: number;
}
function userLutDir(): string {
  return D().userLutDir();
}
async function ensureUserLutDir(): Promise<string> {
  const dir = userLutDir();
  await fs.mkdir(dir, { recursive: true });
  return dir;
}
async function readUserLutLib(): Promise<UserLutRecord[]> {
  try {
    const raw = await fs.readFile(path.join(userLutDir(), 'index.json'), 'utf-8');
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? (arr as UserLutRecord[]) : [];
  } catch {
    return [];
  }
}
async function writeUserLutLib(lib: UserLutRecord[]): Promise<void> {
  const dir = await ensureUserLutDir();
  await fs.writeFile(path.join(dir, 'index.json'), JSON.stringify(lib, null, 2), 'utf-8');
}

// 版本 / 构建号 / 档位：构建期由 vite define 按 LUMEDIT_TIER 注入，dev 下回退。
const APP_TIER: string = typeof __APP_TIER__ !== 'undefined' ? __APP_TIER__ : 'ai';
const APP_VERSION: string =
  typeof __APP_VERSION__ !== 'undefined' ? __APP_VERSION__ : app.getVersion();
// 单调递增构建号：同版本内容修订时 +1（渲染层远程比对用）
const APP_BUILD: number = typeof __APP_BUILD__ !== 'undefined' ? __APP_BUILD__ : 25;
const IS_AI_TIER = APP_TIER !== 'basic';

/** 原生 AI 能力全集（自用档全开） */
const ALL_NATIVE_FEATURES = ['masking', 'portrait-matting', 'denoise', 'super-res', 'inpaint', 'sharpen'];

/** 内置模型目录（打包后 resources/ai-models；开发态 build/ai-models），与 initDataLayer 同源 */
function bundledModelsDir(): string {
  return app.isPackaged
    ? path.join(process.resourcesPath, 'ai-models')
    : path.join(process.cwd(), 'build', 'ai-models');
}

/**
 * AI 运行时是否随包存在：以「内置模型目录有 manifest.json」为准。
 * 这是运行时门禁，取代编译期档位的硬开关 —— Release 档经打包配置携带 allowed 模型后
 * 自动生效；未携带时（现状）行为与「无 AI」完全一致。
 */
let aiRuntimePresentCache: boolean | null = null;
function aiRuntimePresent(): boolean {
  if (aiRuntimePresentCache === null) {
    let present = false;
    try {
      present = existsSync(path.join(bundledModelsDir(), 'manifest.json'));
    } catch {
      present = false;
    }
    aiRuntimePresentCache = present;
  }
  return aiRuntimePresentCache;
}

/** Release 档对外可用的原生 AI 功能：剔除 manifest 中 redistribution !== 'allowed' 的能力 */
function redistributableNativeFeatures(): string[] {
  try {
    const man = JSON.parse(readFileSync(path.join(bundledModelsDir(), 'manifest.json'), 'utf8')) as {
      models?: Array<{ featureId?: string; redistribution?: string }>;
    };
    const notAllowed = new Set(
      (man.models ?? []).filter((m) => m.redistribution !== 'allowed').map((m) => String(m.featureId))
    );
    return ALL_NATIVE_FEATURES.filter((id) => !notAllowed.has(id));
  } catch {
    return [];
  }
}
// 远程更新清单（jsdelivr 镜像 GitHub，防缓存参数由调用方追加）
const REMOTE_UPDATE_URL =
  'https://cdn.jsdelivr.net/gh/shiraijikuu/lumedit@main/update.json';

let mainWindow: BrowserWindow | null = null;
// 记住上次打开图片的文件夹，下次对话框默认定位到此处（持久化在 userData，见 loadUiState）
let lastImageDir = '';
/** 界面状态文件固定在 userData：数据目录随安装/覆盖打包会被清空，这里不会 */
function uiStateFile(): string {
  return path.join(app.getPath('userData'), 'ui-state.json');
}
async function loadUiState(): Promise<void> {
  try {
    const data = JSON.parse(await fs.readFile(uiStateFile(), 'utf-8')) as { lastImageDir?: string };
    if (typeof data.lastImageDir === 'string' && data.lastImageDir) lastImageDir = data.lastImageDir;
  } catch {
    /* 首次启动 / 文件损坏：忽略 */
  }
}
async function saveUiState(): Promise<void> {
  try {
    await fs.writeFile(uiStateFile(), JSON.stringify({ lastImageDir }), 'utf-8');
  } catch {
    /* 状态保存失败静默 */
  }
}
// camera-watermark 水印工作室：编辑子窗口
let wmWindow: BrowserWindow | null = null;
// 每个 studio 窗口（编辑/离屏合成）按 webContents.id 绑定的初始化数据
const studioInitByWc = new Map<number, unknown>();
// 离屏合成进行中的请求（resolve / 窗口 / 超时）
interface ComposeJob {
  resolve: (r: { buffer: ArrayBuffer; width: number; height: number }) => void;
  reject: (e: Error) => void;
  win: BrowserWindow;
  timer: NodeJS.Timeout;
}
const composeJobs = new Map<number, ComposeJob>();

function studioUrl(devUrl: string | undefined, file: string): { url?: string; file?: string } {
  if (devUrl) return { url: `${devUrl}/cwm/${file}` };
  return { file: path.join(__dirname, '../dist/cwm', file) };
}

const CWM_PRELOAD = path.join(__dirname, 'preload.cjs');
const CWM_WP = {
  preload: CWM_PRELOAD,
  contextIsolation: true,
  nodeIntegration: false,
  sandbox: true,
} as const;

// ---------------- 自动更新（语义版本） ----------------
function setupAutoUpdater(): void {
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;
  try {
    autoUpdater.setFeedURL({
      provider: 'github',
      owner: 'shiraijikuu',
      repo: 'lumedit',
    });
  } catch (e) {
    console.error('autoUpdater setFeedURL failed:', (e as Error).message);
  }

  const forward = (type: string, extra: Record<string, unknown> = {}) => {
    mainWindow?.webContents.send('updater:event', { type, ...extra });
  };

  autoUpdater.on('checking-for-update', () => forward('checking'));
  autoUpdater.on('update-available', (info) => forward('available', { version: info.version }));
  autoUpdater.on('update-not-available', () => forward('not-available'));
  autoUpdater.on('download-progress', (p) =>
    forward('downloading', { percent: Math.round(p.percent) })
  );
  autoUpdater.on('update-downloaded', (info) => {
    forward('downloaded', { version: info.version });
    dialog
      .showMessageBox({
        type: 'info',
        title: mt('updaterTitle'),
        message: mtf('updaterMsg', { v: info.version }),
        detail: mt('updaterDetail'),
        buttons: [mt('later'), mt('restartNow')],
        defaultId: 1,
        cancelId: 0,
      })
      .then(({ response }) => {
        if (response === 1) autoUpdater.quitAndInstall();
      })
      .catch(() => {});
  });
  autoUpdater.on('error', (err) =>
    forward('error', { message: err && err.message ? err.message : String(err) })
  );
}

// ---------------- 窗口 ----------------
// 透明无边框窗口在 Windows 上原生最大化会让布局视口大于屏幕（右侧面板被推出屏外），
// 改用「伪最大化」：拦截原生最大化，手动 setBounds 到显示器工作区，isMaximized 仍为 false。
let normalBounds: Electron.Rectangle | null = null;
let pseudoMax = false;

function pseudoMaximize(win: BrowserWindow): void {
  if (pseudoMax) return;
  normalBounds = win.getBounds();
  const wa = screen.getDisplayMatching(normalBounds).workArea;
  // 先设略小尺寸、下一事件循环再设回完整工作区：两次连续 setBounds 强制 Chromium 重建
  // present surface，绕过 viewporter 复用导致的右侧（rp 区）present 几何错误。
  win.setBounds({ x: wa.x, y: wa.y, width: wa.width - 2, height: wa.height - 2 });
  setTimeout(() => {
    win.setBounds(wa);
  }, 90);
  pseudoMax = true;
  win.webContents.send('win:maximized-changed', true);
}
function pseudoRestore(win: BrowserWindow): void {
  if (!pseudoMax) return;
  if (normalBounds) win.setBounds(normalBounds);
  pseudoMax = false;
  win.webContents.send('win:maximized-changed', false);
}
function togglePseudo(win: BrowserWindow): void {
  if (pseudoMax) pseudoRestore(win);
  else pseudoMaximize(win);
}

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1360,
    height: 860,
    minWidth: 1000,
    minHeight: 640,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    roundedCorners: false,
    title: mt('winTitle'),
    autoHideMenuBar: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  // 外部链接一律系统浏览器打开（仅 http/https）
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (isSafeExternalUrl(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });

  const devUrl = process.env.VITE_DEV_SERVER_URL;
  if (devUrl) {
    mainWindow.loadURL(devUrl);
  } else {
    mainWindow.loadFile(path.join(__dirname, '../dist/index.html'));
  }

  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  // 禁用原生最大化：transparent 无边框窗口在 Windows 上一旦原生最大化，Electron 的
  // unmaximize()/setBounds() 会失效（窗口卡死在最大化）。setMaximizable(false) 移除原生
  // 最大化能力（同时屏蔽 Win+Up / 拖顶 Aero Snap 最大化），全部改由伪最大化接管。
  mainWindow.setMaximizable(false);

  // 伪最大化下拖拽标题栏：先还原到 normalBounds，再让系统接管移动（等同原生最大化拖下还原）
  mainWindow.on('will-move', () => {
    if (pseudoMax && mainWindow) pseudoRestore(mainWindow);
  });
}

function sendMenuAction(action: string): void {
  mainWindow?.webContents.send('menu:action', action);
}

  // ---------------- 会话恢复 / 最近打开（userData，主进程直管） ----------------

interface RecentItem {
  path: string;
  name: string;
  at: number;
}

function recentFile(): string {
  return D().recentFile();
}
async function readRecent(): Promise<RecentItem[]> {
  try {
    const arr = JSON.parse(await fs.readFile(recentFile(), 'utf-8'));
    return Array.isArray(arr) ? (arr as RecentItem[]) : [];
  } catch {
    return [];
  }
}
async function writeRecent(list: RecentItem[]): Promise<void> {
  await fs.writeFile(recentFile(), JSON.stringify(list, null, 2), 'utf-8');
}


function buildMenu(recent: { path: string; name: string }[] = []): Menu {
  const template: Electron.MenuItemConstructorOptions[] = [
    {
      label: mt('file'),
      submenu: [
        { label: mt('openImage'), accelerator: 'CmdOrCtrl+O', click: () => sendMenuAction('open-image') },
        { label: mt('importLut'), click: () => sendMenuAction('open-lut') },
        { type: 'separator' },
        { label: mt('saveProject'), accelerator: 'CmdOrCtrl+S', click: () => sendMenuAction('save-project') },
        { label: mt('openProject'), accelerator: 'CmdOrCtrl+Shift+O', click: () => sendMenuAction('open-project') },
        ...(recent.length
          ? [
              {
                label: mt('recentOpen'),
                submenu: recent.slice(0, 10).map((r, i) => ({
                  label: r.name.length > 46 ? r.name.slice(0, 46) + '…' : r.name,
                  click: () => sendMenuAction('recent:' + i),
                })),
              },
            ]
          : []),
        { type: 'separator' },
        { label: mt('export'), accelerator: 'CmdOrCtrl+E', click: () => sendMenuAction('export') },
        { type: 'separator' },
        { role: 'quit', label: mt('quit') },
      ],
    },
    {
      label: mt('edit'),
      submenu: [
        { label: mt('undo'), accelerator: 'CmdOrCtrl+Z', click: () => sendMenuAction('undo') },
        { label: mt('redo'), accelerator: 'CmdOrCtrl+Y', click: () => sendMenuAction('redo') },
      ],
    },
    {
      label: mt('view'),
      submenu: [
        // 缩放键位对齐 Photoshop：Ctrl+0 适配、Ctrl+= 放大、Ctrl+- 缩小。
        // 这里只挂 Ctrl 组合，裸 0 / + / - 由渲染层 App.vue 处理。
        // 两边都挂会双触发：Electron 的菜单加速键不会吃掉键盘事件，渲染层还会再收一次，
        // 表现为按一下放大两档（1.44 倍而不是 1.2 倍）。
        { label: mt('fit'), accelerator: 'CommandOrControl+0', click: () => sendMenuAction('fit-view') },
        { label: mt('zoomIn'), accelerator: 'CommandOrControl+=', click: () => sendMenuAction('zoom-in') },
        { label: mt('zoomOut'), accelerator: 'CommandOrControl+-', click: () => sendMenuAction('zoom-out') },
        // 开发者工具不在菜单可见，但必须显式注册：自定义菜单会替换 Electron 默认菜单，
        // 不显式加 role 则 Ctrl+Shift+I 失效。visible:false 不显示但快捷键仍生效。
        { role: 'toggleDevTools', visible: false },
        {
          label: 'DevTools (F12)',
          visible: false,
          accelerator: 'F12',
          click: () => BrowserWindow.getFocusedWindow()?.webContents.toggleDevTools(),
        },
        { role: 'reload', visible: false },
        { role: 'forceReload', visible: false },
      ],
    },
    {
      label: mt('help'),
      submenu: [
        { label: mt('shortcuts'), accelerator: 'F1', click: () => sendMenuAction('shortcuts') },
        { type: 'separator' },
        { label: mt('checkUpdate'), click: () => sendMenuAction('check-update') },
        {
          label: mt('download'),
          click: () => shell.openExternal('https://github.com/shiraijikuu/lumedit/releases/latest'),
        },
        { type: 'separator' },
        { label: mt('about'), click: () => sendMenuAction('about') },
      ],
    },
  ];
  return Menu.buildFromTemplate(template);
}

// ---------------- IPC ----------------
const RAW_EXTENSIONS = [
  'arw', 'dng', 'nef', 'cr2', 'cr3', 'raf', 'orf', 'rw2', 'pef',
  'srw', 'mrw', 'erf', 'rwl', 'nrw', 'raw', 'kdc', 'dcr', 'mos', 'iiq', '3fr',
];
// 过滤器名称随当前语言在打开对话框时求值
function imageFilters(): Electron.FileFilter[] {
  return [
    {
      name: mt('allImages'),
      extensions: ['jpg', 'jpeg', 'png', 'webp', ...RAW_EXTENSIONS],
    },
    { name: mt('rawImages'), extensions: RAW_EXTENSIONS },
    { name: mt('allFiles'), extensions: ['*'] },
  ];
}

// A lazy service has no disk side effects; the first decode is the opt-in gate.
// The location is no longer a question we ask: it follows LumEditData/raw and
// only moves when the user deliberately changes it from the RAW panel.
let rawCacheSetup: RawCacheSetup | undefined;
let rawCacheSettings: RawCacheSettingsStore | undefined;
function rawSettings(): RawCacheSettingsStore {
  return rawCacheSettings ??= new RawCacheSettingsStore(path.join(app.getPath('userData'), 'raw-cache-settings.json'));
}
function rawSetup(): RawCacheSetup {
  return rawCacheSetup ??= new RawCacheSetup({
    forbiddenRoots: [process.resourcesPath, app.getAppPath()],
    defaultDir: path.join(D().getRoot(), 'raw'),
  }, rawSettings());
}
function rawCache() {
  const service = rawSetup().service;
  if (!service) throw new RawDevelopError('RAW_CACHE_DISABLED');
  return service;
}
let rawLocatorService: RawLocatorService | undefined;
function rawLocator(): RawLocatorService {
  return rawLocatorService ??= new RawLocatorService({
    policy: fileAccess, registryFile: path.join(app.getPath('userData'), 'raw-source-locators-v1.json'),
    pick: async () => {
      const result = await dialog.showOpenDialog(mainWindow!, { properties: ['openFile'],
        filters: [{ name: mt('rawImages'), extensions: RAW_EXTENSIONS }] });
      return result.canceled ? null : result.filePaths[0] ?? null;
    },
  });
}
function registerRawCacheIpc(): void {
  // A closed or crashed renderer leaves lease refcounts behind. Without this the
  // quota would wedge on pins nobody holds and every later decode would fail closed.
  const cacheOwner = mainWindow?.webContents;
  cacheOwner?.once('destroyed', () => { rawSetup().service?.clearPins(); });
  cacheOwner?.on('render-process-gone', () => { rawSetup().service?.clearPins(); });
  const decodeJobs = new Map<string, AbortController>();
  const editor = (event: Electron.IpcMainInvokeEvent): boolean =>
    event.sender.id === mainWindow?.webContents.id;
  const sourceRequest = async <T>(event: Electron.IpcMainInvokeEvent, work: () => Promise<T>) => {
    if (!editor(event)) return rawDevelopFailure(new RawDevelopError('RAW_DECODE_UNAUTHORIZED'));
    try { return { ok: true, locator: await work() }; } catch (error) { return rawDevelopFailure(error); }
  };
  ipcMain.handle('rawSource:select', event => sourceRequest(event, () => rawLocator().selectRawSource()));
  ipcMain.handle('rawSource:authorize', (event, authorizedPath: string) =>
    sourceRequest(event, () => rawLocator().fromAuthorizedPath(authorizedPath)));
  ipcMain.handle('rawSource:resolve', (event, ref: RawDevelopmentRef) =>
    sourceRequest(event, () => rawLocator().resolveRawLocator(ref)));
  ipcMain.handle('rawSource:relocate', (event, ref: RawDevelopmentRef) =>
    sourceRequest(event, () => rawLocator().relocateRawSource(ref)));
  ipcMain.handle('raw:decodeDraft', async (event, jobId: string, input: RawDraftDecodeRequest) => {
    const refusal = rawDraftAdmission(editor(event), jobId, decodeJobs.size > 0);
    if (refusal) return refusal;
    const controller = new AbortController();
    decodeJobs.set(jobId, controller);
    const destroyed = (): void => controller.abort();
    event.sender.once('destroyed', destroyed);
    try {
      return await decodeRawDraft(input, {
        resolve: ref => rawLocator().resolveRawPath(ref), cache: rawCache, signal: controller.signal,
        workerFile: path.join(__dirname, 'rawWorker.cjs'),
        librawDir: app.isPackaged ? path.join(process.resourcesPath, 'libraw') : path.join(process.cwd(), 'build', 'libraw'),
        createWorker: () => rawUtilityProcess.fork(path.join(__dirname, 'rawWorker.cjs'), [], {
          stdio: ['ignore', 'ignore', 'ignore'], serviceName: 'lumedit-raw-draft',
        }),
        onProgress: (phase, ratio) => {
          if (!event.sender.isDestroyed()) event.sender.send('raw:highBitDepthProgress', { jobId, phase, ratio });
        },
      });
    } finally {
      event.sender.removeListener('destroyed', destroyed);
      decodeJobs.delete(jobId);
    }
  });
  ipcMain.handle('raw:decodeHighBitDepth', async (event, jobId: string, input: RawHighBitDepthRequest) => {
    if (!editor(event)) return { ok: false, error: 'RAW_DECODE_UNAUTHORIZED' };
    if (typeof jobId !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(jobId) ||
        !input || input.enabled !== true || typeof input.rawPath !== 'string' ||
        !fileAccess.isReadAllowed(input.rawPath) || decodeJobs.size > 0)
      return { ok: false, error: 'RAW_DECODE_INVALID_REQUEST' };
    const controller = new AbortController();
    decodeJobs.set(jobId, controller);
    const destroyed = (): void => controller.abort();
    event.sender.once('destroyed', destroyed);
    try {
      const result = await decodeRawHighBitDepth(input, {
        cache: rawCache(), signal: controller.signal,
        librawDir: app.isPackaged ? path.join(process.resourcesPath, 'libraw') : path.join(process.cwd(), 'build', 'libraw'),
        createWorker: () => rawUtilityProcess.fork(path.join(__dirname, 'rawWorker.cjs'), [], {
          stdio: ['ignore', 'ignore', 'ignore'], serviceName: 'lumedit-raw-neutral',
        }),
        onProgress: (phase, ratio) => {
          if (!event.sender.isDestroyed()) event.sender.send('raw:highBitDepthProgress', { jobId, phase, ratio });
        },
      });
      return { ok: true, ...result };
    } catch (error) {
      return { ok: false, error: rawDevelopFailure(error).error.code };
    } finally {
      event.sender.removeListener('destroyed', destroyed);
      decodeJobs.delete(jobId);
    }
  });
  ipcMain.handle('raw:cancelHighBitDepth', (event, jobId: string) => {
    if (!editor(event)) return false;
    const job = decodeJobs.get(jobId);
    job?.abort();
    return !!job;
  });
  // Only the editor can configure/read this main-owned namespace; no IPC accepts cache paths.
  const request = async <T>(event: Electron.IpcMainInvokeEvent, work: () => Promise<T>): Promise<T> => {
    if (event.sender.id !== mainWindow?.webContents.id) throw new Error('RAW_CACHE_UNAUTHORIZED');
    try { return await work(); } catch (error) {
      // Native filesystem errors contain absolute paths; never send those to the renderer.
      const message = (error as Error).message;
      // Keep the real reason in the main-process log only, otherwise every cache
      // failure shows up in the UI as the same opaque UNAVAILABLE.
      console.error('[raw cache]', message);
      const reason = /checksum/i.test(message) ? 'CORRUPT' : /disabled|not configured/i.test(message) ? 'DISABLED'
        : /space|quota/i.test(message) ? 'CAPACITY' : 'UNAVAILABLE';
      throw new Error(`RAW_CACHE_${reason}`);
    }
  };
  ipcMain.handle('rawCache:select', (event) => request(event, () => rawSetup().select(async () => {
    if (decodeJobs.size) throw new Error('RAW decode active');
    const selected = await dialog.showOpenDialog(mainWindow!, { title: 'RAW cache location', properties: ['openDirectory', 'createDirectory'] });
    return selected.canceled ? null : selected.filePaths[0] ?? null;
  })));
  ipcMain.handle('rawCache:configure', (event, config: RawCacheConsent) => request(event, async () => {
    if (config?.enabled === false) for (const job of decodeJobs.values()) job.abort();
    if (config?.enabled === true && decodeJobs.size) throw new Error('RAW decode active');
    return rawSetup().configure(config);
  }));
  ipcMain.handle('rawCache:usage', (event) => request(event, () => rawSetup().usage()));
  // Default-location path: no picker, no token. This is what an ordinary RAW open uses.
  ipcMain.handle('rawCache:enableDefault', (event, quotaBytes?: number) => request(event, async () => {
    if (decodeJobs.size) throw new Error('RAW decode active');
    return rawSetup().enableDefault(typeof quotaBytes === 'number' ? quotaBytes : undefined);
  }));
  ipcMain.handle('rawCache:setQuota', (event, quotaBytes: number) => request(event, () => {
    if (!Number.isSafeInteger(quotaBytes) || quotaBytes <= 0) throw new Error('invalid quota');
    return rawSetup().setQuota(quotaBytes);
  }));
  ipcMain.handle('rawCache:resetLocation', (event) => request(event, async () => {
    for (const job of decodeJobs.values()) job.abort();
    return rawSetup().resetLocation();
  }));
  // Read-only view of the cache settings for the RAW panel. The location is the
  // one path the renderer is allowed to see, because the user asked to manage it.
  ipcMain.handle('rawCache:settings', (event) => request(event, async () => {
    const settings = rawSettings().read();
    const setup = rawSetup();
    return {
      quotaBytes: settings.quotaBytes,
      location: setup.resolvedLocation,
      builtIn: !settings.location,
      defaultQuotaBytes: DEFAULT_RAW_CACHE_QUOTA,
      usage: await setup.usage(),
    };
  }));
  ipcMain.handle('rawCache:purge', (event) => request(event, async () => {
    for (const job of decodeJobs.values()) job.abort();
    await rawSetup().configure({ enabled: false });
    return rawSetup().purge();
  }));
  ipcMain.handle('rawCache:readTile', (event, entryId: string, tileId: string) =>
    request(event, () => rawCache().readTile(entryId, tileId)));
  // Lease/pin surface for atomic RAW adoption: quota eviction must never reclaim
  // the active or prospective source while a re-development is in flight.
  ipcMain.handle('rawCache:pin', (event, entryId: string) =>
    request(event, () => rawCache().pinEntry(entryId)));
  ipcMain.handle('rawCache:unpin', (event, lease: string) =>
    request(event, () => rawCache().unpinEntry(lease)));
  // Project reopen needs the tile descriptors to re-adopt a cached source without decoding.
  ipcMain.handle('rawCache:manifest', (event, entryId: string) =>
    request(event, () => rawCache().manifestFor(entryId)));
}

function registerIpc(): void {
  registerRawCacheIpc();
  ipcMain.handle('dialog:openImages', async (_e, _multi: boolean) => {
    const r = await dialog.showOpenDialog(mainWindow!, {
      properties: _multi ? ['openFile', 'multiSelections'] : ['openFile'],
      filters: imageFilters(),
      defaultPath: lastImageDir || undefined,
    });
    if (r.canceled) return null;
    // 记住本次选择的文件夹，下次对话框默认打开此处（跨重启持久化）
    if (r.filePaths.length > 0) {
      lastImageDir = path.dirname(r.filePaths[0]);
      void saveUiState();
    }
    // 只授权并返回路径：不在选择时把整批文件字节读进内存（批量几十张 RAW 会爆内存）。
    // 需要字节的调用方（打开主图 / 批量处理 / 叠加层）在用到时再按路径走 fs:readBuffer。
    for (const p of r.filePaths) fileAccess.grantRead(p);
    return r.filePaths.map((p) => ({ path: p, name: path.basename(p) }));
  });

  // AI 风格匹配：用语义向量匹配用户输入到最接近的风格（仅 AI 档）
  ipcMain.handle('style:match', async (_e, text: string) => {
    if (!matchStyle || !initStyleEmbeddings) return null;
    try {
      await initStyleEmbeddings();
      const result = await matchStyle(text);
      return result;
    } catch (err) {
      console.error('[style:match] error:', err);
      return null;
    }
  });

  // AI 风格匹配 Top-N（仅 AI 档）
  ipcMain.handle('style:matchTopN', async (_e, text: string, n: number) => {
    if (!matchStyleTopN || !initStyleEmbeddings) return [];
    try {
      await initStyleEmbeddings();
      const results = await matchStyleTopN(text, n);
      return results;
    } catch (err) {
      console.error('[style:matchTopN] error:', err);
      return [];
    }
  });

  // AI 修图助手：解析复杂指令（仅 AI 档）
  ipcMain.handle('ai:parseEditPlan', async (_e, text: string) => {
    if (!parseEditPlan) return null;
    try {
      const plan = await parseEditPlan(text);
      return plan;
    } catch (err) {
      console.error('[ai:parseEditPlan] error:', err);
      return null;
    }
  });

  // AI 修图助手：检测是否为复杂指令（仅 AI 档）
  ipcMain.handle('ai:isComplexInstruction', async (_e, text: string) => {
    if (!isComplexInstruction) return false;
    return isComplexInstruction(text);
  });

  // LLM 修图助手：用本地大模型理解任意指令（仅 AI 档）
  ipcMain.handle('llm:parseEditInstruction', async (_e, instruction: string) => {
    if (!parseEditInstruction) {
      console.warn('[LLM] Not available in basic tier');
      return null;
    }
    try {
      const plan = await parseEditInstruction(instruction);
      return plan;
    } catch (err) {
      console.error('[llm:parseEditInstruction] error:', err);
      return null;
    }
  });

  // RAW 全分辨率 demosaic（LibRaw），在独立 utilityProcess 内执行，转发进度；返回 sRGB RGB 的 ArrayBuffer
  ipcMain.handle(
    'raw:decodeFull',
    async (e, rawPath: string, quality?: 'fast' | 'high', frame?: RawFrameRequest | null) => {
      const sender = e.sender;
      try {
        const r = await decodeRawFull(
          rawPath,
          quality === 'high' ? 'high' : 'fast',
          frame ?? null,
          (phase, ratio) => {
            if (!sender.isDestroyed()) sender.send('raw:progress', { phase, ratio });
          }
        );
        const b = r.png;
        return {
          ok: true,
          png: b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength),
          width: r.width,
          height: r.height,
        };
      } catch (err) {
        console.error('[raw:decodeFull] error:', err);
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    }
  );

  // 用户主动把文件拖进窗口 = 明确手势，等价于在对话框选中：授权该路径供后续按路径重读（会话恢复 / 叠加层 / 导出）
  ipcMain.handle('file:grantFromDrag', (_e, p: string) => {
    if (typeof p === 'string' && p) fileAccess.grantRead(p);
    return true;
  });

  ipcMain.handle('dialog:openCube', async () => {
    const r = await dialog.showOpenDialog(mainWindow!, {
      properties: ['openFile'],
      filters: [
        { name: '3D LUT', extensions: ['cube'] },
        { name: mt('allFiles'), extensions: ['*'] },
      ],
    });
    if (r.canceled || !r.filePaths[0]) return null;
    const p = r.filePaths[0];
    fileAccess.grantRead(p);
    return { path: p, name: path.basename(p), text: await fs.readFile(p, 'utf-8') };
  });

  // 列出用户 LUT 库
  ipcMain.handle('lut:list', async () => readUserLutLib());

  // 导入一个或多个 .cube 到用户库（复制进 userData，写入索引），返回最新列表
  ipcMain.handle('lut:import', async () => {
    const r = await dialog.showOpenDialog(mainWindow!, {
      properties: ['openFile', 'multiSelections'],
      filters: [
        { name: '3D LUT', extensions: ['cube'] },
        { name: mt('allFiles'), extensions: ['*'] },
      ],
    });
    if (r.canceled || r.filePaths.length === 0) return null;
    const dir = await ensureUserLutDir();
    const lib = await readUserLutLib();
    const imported: UserLutRecord[] = [];
    for (const src of r.filePaths) {
      const base = path.basename(src);
      const name = base.replace(/\.cube$/i, '');
      const stat = await fs.stat(src);
      // 同名且同大小视为已存在，避免重复导入
      const dup = lib.find((x) => x.name === name);
      if (dup) {
        imported.push(dup);
        continue;
      }
      const id = randomUUID();
      const file = `${id}.cube`;
      await fs.copyFile(src, path.join(dir, file));
      const rec: UserLutRecord = {
        id,
        name,
        category: '未分类',
        file,
        addedAt: Date.now(),
      };
      // 记录大小仅用于去重判断（不持久化）
      void stat;
      lib.push(rec);
      imported.push(rec);
    }
    lib.sort((a, b) => a.addedAt - b.addedAt);
    await writeUserLutLib(lib);
    return { lib, imported };
  });

  // 读取某个用户 LUT 的 cube 文本
  ipcMain.handle('lut:read', async (_e, id: string) => {
    const lib = await readUserLutLib();
    const rec = lib.find((x) => x.id === id);
    if (!rec) return null;
    const text = await fs.readFile(path.join(userLutDir(), rec.file), 'utf-8');
    return { record: rec, text };
  });

  // 重命名 / 改分类
  ipcMain.handle(
    'lut:update',
    async (_e, args: { id: string; name?: string; category?: string }) => {
      const lib = await readUserLutLib();
      const rec = lib.find((x) => x.id === args.id);
      if (!rec) return lib;
      if (typeof args.name === 'string' && args.name.trim()) rec.name = args.name.trim();
      if (typeof args.category === 'string' && args.category.trim())
        rec.category = args.category.trim();
      await writeUserLutLib(lib);
      return lib;
    }
  );

  // 从库中删除（同时删除 cube 文件）
  ipcMain.handle('lut:delete', async (_e, id: string) => {
    const lib = await readUserLutLib();
    const idx = lib.findIndex((x) => x.id === id);
    if (idx >= 0) {
      const rec = lib[idx];
      lib.splice(idx, 1);
      await fs.rm(path.join(userLutDir(), rec.file), { force: true }).catch(() => {});
      await writeUserLutLib(lib);
    }
    return lib;
  });

  ipcMain.handle('recent:list', () => readRecent());

  ipcMain.handle('recent:push', async (_e, p: string, name: string) => {
    let list: RecentItem[] = [];
    if (typeof p === 'string' && p) {
      list = await readRecent();
      const filtered = list.filter((x) => x.path !== p);
      filtered.unshift({ path: p, name: typeof name === 'string' ? name : path.basename(p), at: Date.now() });
      list = filtered.slice(0, 10);
      await writeRecent(list);
    }
    Menu.setApplicationMenu(buildMenu(list));
    return list;
  });

  // 用户点「最近打开」菜单 = 用户手势：主进程直接读文件并授予会话读权限
  ipcMain.handle('recent:open', async (_e, index: number) => {
    const list = await readRecent();
    const item = list[index];
    if (!item) return null;
    const buf = await fs.readFile(item.path);
    fileAccess.grantRead(item.path);
    return { path: item.path, name: item.name, buffer: buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) };
  });

  // 会话文件固定在 userData：数据目录默认跟随安装目录，覆盖安装/重新打包会被清空，
  // 导致「记不住上次打开的图」。session 是轻量 JSON，放这里不占空间且永不丢。
  function sessionFile(): string {
    return path.join(app.getPath('userData'), 'session.json');
  }
  /** 旧位置（数据目录根）：仅用于读取历史会话做兼容 */
  function legacySessionFile(): string {
    return D().sessionFile();
  }
  /** 依次尝试新/旧会话文件，返回第一个可读内容 */
  async function readSessionRaw(): Promise<string | null> {
    for (const f of [sessionFile(), legacySessionFile()]) {
      try {
        return await fs.readFile(f, 'utf-8');
      } catch {
        /* 尝试下一个位置 */
      }
    }
    return null;
  }
  ipcMain.handle('session:save', async (_e, payload: unknown) => {
    if (payload && typeof payload === 'object') {
      await fs.writeFile(sessionFile(), JSON.stringify(payload), 'utf-8');
    }
  });
  ipcMain.handle('session:load', async () => {
    try {
      const raw = await readSessionRaw();
      if (!raw) return null;
      const data = JSON.parse(raw) as {
        imagePath?: string;
        imageName?: string;
        params?: unknown;
      };
      if (typeof data.imagePath === 'string' && data.imagePath) {
        const buf = await fs.readFile(data.imagePath);
        fileAccess.grantRead(data.imagePath);
        return {
          path: data.imagePath,
          name: data.imageName ?? path.basename(data.imagePath),
          buffer: buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength),
          params: data.params ?? null,
        };
      }
    } catch {
      /* 无会话/文件丢失：静默 */
    }
    return null;
  });
  // 轻量探查：只读会话 JSON 的文件名，不读图片二进制。
  // 启动时先 peek，弹窗问用户是否恢复，避免「用户想新建却先白读一次大图」。
  ipcMain.handle('session:peek', async () => {
    try {
      const raw = await readSessionRaw();
      if (!raw) return null;
      const data = JSON.parse(raw) as {
        imagePath?: string;
        imageName?: string;
      };
      if (typeof data.imagePath === 'string' && data.imagePath) {
        // 图片已被移动/删除就别再问了，否则用户点「继续编辑」只会静默失败
        try {
          await fs.access(data.imagePath);
        } catch {
          return null;
        }
        return {
          path: data.imagePath,
          name: data.imageName ?? path.basename(data.imagePath),
        };
      }
    } catch {
      /* 无会话/文件丢失：静默 */
    }
    return null;
  });
  // 清除会话：用户选择「不恢复」或主动关闭图片时调用，
  // 保证下次启动是干净的空画布（只清内存的话 restoreSession 仍会读回旧图）。
  ipcMain.handle('session:clear', async () => {
    try {
      await fs.rm(sessionFile(), { force: true });
      await fs.rm(legacySessionFile(), { force: true });
    } catch {
      /* 清除失败静默 */
    }
  });

  // ---------------- 调色预设（userData/presets.json，主进程直管，无需路径授权） ----------------
  interface PresetRecord {
    id: string;
    name: string;
    createdAt: number;
    params: unknown;
  }
  function presetsFile(): string {
    return D().presetsFile();
  }
  async function readPresets(): Promise<PresetRecord[]> {
    try {
      const arr = JSON.parse(await fs.readFile(presetsFile(), 'utf-8'));
      return Array.isArray(arr) ? (arr as PresetRecord[]) : [];
    } catch {
      return [];
    }
  }
  async function writePresets(list: PresetRecord[]): Promise<void> {
    await fs.writeFile(presetsFile(), JSON.stringify(list, null, 2), 'utf-8');
  }

  ipcMain.handle('presets:list', () => readPresets());

  ipcMain.handle('presets:save', async (_e, name: string, params: unknown) => {
    const list = await readPresets();
    if (typeof name === 'string' && name.trim() && params && typeof params === 'object') {
      list.push({
        id: randomUUID(),
        name: name.trim().slice(0, 40),
        createdAt: Date.now(),
        params,
      });
      await writePresets(list);
    }
    return list;
  });

  ipcMain.handle('presets:delete', async (_e, id: string) => {
    const list = await readPresets();
    const idx = list.findIndex((x) => x.id === id);
    if (idx >= 0) {
      list.splice(idx, 1);
      await writePresets(list);
    }
    return list;
  });

  // 把导出的位图写入系统剪贴板（修完图直接贴进聊天/文档）
  ipcMain.handle('clipboard:writeImage', async (_e, bytes: ArrayBuffer | Uint8Array) => {
    const buf = bytes instanceof Uint8Array ? Buffer.from(bytes) : Buffer.from(new Uint8Array(bytes));
    const image = nativeImage.createFromBuffer(buf);
    if (image.isEmpty()) throw new Error('clipboard image decode failed');
    const png = image.toPNG();
    const blob = new Blob([png], { type: 'image/png' });
    await clipboard.write([new ClipboardItem({ 'image/png': blob })]);
    return { ok: true };
  });

  ipcMain.handle('fs:readBuffer', async (_e, p: string) => {
    if (!fileAccess.isReadAllowed(p)) {
      throw new Error(mtf('errReadDeny', { v: p }));
    }
    const b = await fs.readFile(p);
    return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
  });

  ipcMain.handle(
    'dialog:saveBuffer',
    async (_e, args: { defaultName: string; filters: Electron.FileFilter[]; bytes: ArrayBuffer | Uint8Array }) => {
      const r = await dialog.showSaveDialog(mainWindow!, {
        defaultPath: args.defaultName,
        filters: args.filters,
      });
      if (r.canceled || !r.filePath) return null;
      const buf = args.bytes instanceof Uint8Array ? args.bytes : new Uint8Array(args.bytes);
      await fs.writeFile(r.filePath, buf);
      return r.filePath;
    }
  );

  // 通用文本保存（如导出 .cube LUT）
  ipcMain.handle(
    'dialog:saveText',
    async (_e, args: { defaultName: string; filters: Electron.FileFilter[]; text: string }) => {
      const r = await dialog.showSaveDialog(mainWindow!, {
        defaultPath: args.defaultName,
        filters: args.filters,
      });
      if (r.canceled || !r.filePath) return null;
      await fs.writeFile(r.filePath, args.text, 'utf-8');
      fileAccess.grantRead(r.filePath);
      return r.filePath;
    }
  );

  ipcMain.handle('dialog:saveProject', async (_e, args: { defaultName: string; text: string }) => {
    const r = await dialog.showSaveDialog(mainWindow!, {
      defaultPath: args.defaultName,
      filters: [{ name: mt('projectFile'), extensions: ['lightedit'] }],
    });
    if (r.canceled || !r.filePath) return null;
    await fs.writeFile(r.filePath, args.text, 'utf-8');
    return r.filePath;
  });

  ipcMain.handle('dialog:openProject', async () => {
    const r = await dialog.showOpenDialog(mainWindow!, {
      properties: ['openFile'],
      filters: [{ name: mt('projectFile'), extensions: ['lightedit', 'json'] }],
    });
    if (r.canceled || !r.filePaths[0]) return null;
    const p = r.filePaths[0];
    const text = await fs.readFile(p, 'utf-8');
    // 用户显式打开工程：授权读工程本身 + 其引用的外部文件（源图 / 外部 LUT）
    fileAccess.grantRead(p);
    fileAccess.grantProjectReferences(text);
    await rawLocator().reauthorizeProject(text);
    return { path: p, text };
  });

  ipcMain.handle('dialog:pickDir', async () => {
    const r = await dialog.showOpenDialog(mainWindow!, { properties: ['openDirectory', 'createDirectory'] });
    if (r.canceled || !r.filePaths[0]) return null;
    fileAccess.grantWriteDir(r.filePaths[0]);
    return r.filePaths[0];
  });

  ipcMain.handle('fs:writeFile', async (_e, absPath: string, bytes: ArrayBuffer | Uint8Array) => {
    if (!fileAccess.isWriteAllowed(absPath)) {
      throw new Error(mtf('errWriteDeny', { v: absPath }));
    }
    const buf = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    await fs.mkdir(path.dirname(absPath), { recursive: true });
    await fs.writeFile(absPath, buf);
  });

  ipcMain.handle('app:meta', () => ({ version: APP_VERSION, build: APP_BUILD, tier: APP_TIER }));

  // 界面语言切换：同步主进程并重建原生菜单
  ipcMain.handle('app:setLocale', (_e, locale: 'zh-CN' | 'en') => {
    // IPC 不信任渲染层类型标注：非法值一律忽略，保持当前语言
    if (locale !== 'zh-CN' && locale !== 'en') return;
    setMainLocale(locale);
    Menu.setApplicationMenu(buildMenu());
  });

  ipcMain.handle('shell:openExternal', (_e, url: string) => {
    if (!isSafeExternalUrl(url)) {
      return Promise.reject(new Error(mtf('errProto', { v: String(url) })));
    }
    return shell.openExternal(url);
  });

  // 手动触发 electron-updater
  ipcMain.handle('updater:check', async () => {
    try {
      await autoUpdater.checkForUpdates();
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e as Error).message };
    }
  });
  ipcMain.handle('updater:install', () => autoUpdater.quitAndInstall());

  // 远程 update.json（主进程发起，绕开渲染端 CSP / 跨域）
  ipcMain.handle('update:fetchRemote', async () => {
    // 离线 / 404（清单尚未发布）是常态：吞掉异常返回 null，由渲染层走 error 分支，避免主进程噪音
    try {
      const r = await fetch(`${REMOTE_UPDATE_URL}?t=${Date.now()}`, { cache: 'no-store' });
      if (!r.ok) return null;
      return await r.json();
    } catch {
      return null;
    }
  });

  // ---------------- camera-watermark 水印工作室（整体加载原始编辑器） ----------------
  ipcMain.handle('cwm:open', async (_e, payload: unknown) => {
    if (wmWindow && !wmWindow.isDestroyed()) {
      studioInitByWc.set(wmWindow.webContents.id, payload);
      wmWindow.focus();
      return true;
    }
    wmWindow = new BrowserWindow({
      width: 1320,
      height: 860,
      minWidth: 1040,
      minHeight: 640,
      parent: mainWindow ?? undefined,
      modal: true,
      backgroundColor: '#0b0c0f',
      title: mt('studioTitle'),
      autoHideMenuBar: true,
      webPreferences: CWM_WP,
    });
    studioInitByWc.set(wmWindow.webContents.id, payload);
    const target = studioUrl(process.env.VITE_DEV_SERVER_URL, 'studio.html');
    if (target.url) await wmWindow.loadURL(target.url);
    else await wmWindow.loadFile(target.file!);
    const wcId = wmWindow.webContents.id;
    wmWindow.on('closed', () => {
      studioInitByWc.delete(wcId);
      wmWindow = null;
    });
    return true;
  });

  // studio 页面拉取自己的初始化数据（编辑窗 / 离屏合成窗各自绑定）
  ipcMain.handle('cwm:requestInit', (e) => studioInitByWc.get(e.sender.id) ?? null);

  ipcMain.handle('cwm:apply', (e, result: unknown) => {
    mainWindow?.webContents.send('cwm:applied', result);
    const win = BrowserWindow.fromWebContents(e.sender);
    win?.close();
  });

  ipcMain.handle('cwm:cancel', (e) => {
    BrowserWindow.fromWebContents(e.sender)?.close();
  });

  // 离屏全分辨率合成：隐藏窗口复用同一 camera-watermark 渲染器
  ipcMain.handle(
    'cwm:compose',
    (
      _e,
      payload: {
        baseDataUrl: string;
        state: unknown;
        meta: unknown;
        format: string;
        quality: number;
      }
    ) =>
      new Promise((resolve, reject) => {
        const win = new BrowserWindow({
          show: false,
          width: 800,
          height: 600,
          webPreferences: CWM_WP,
        });
        const wcId = win.webContents.id;
        studioInitByWc.set(wcId, { compose: true, ...payload });
        const timer = setTimeout(() => {
          if (composeJobs.has(wcId)) {
            composeJobs.delete(wcId);
            if (!win.isDestroyed()) win.destroy();
            reject(new Error(mt('errWmTimeout')));
          }
        }, 120000);
        composeJobs.set(wcId, {
          resolve: resolve as ComposeJob['resolve'],
          reject,
          win,
          timer,
        });
        win.webContents.on('render-process-gone', () => {
          clearTimeout(timer);
          composeJobs.delete(wcId);
          reject(new Error(mt('errWmCrash')));
        });
        const target = studioUrl(process.env.VITE_DEV_SERVER_URL, 'studio.html');
        (target.url ? win.loadURL(target.url) : win.loadFile(target.file!)).catch(reject);
      })
  );

  ipcMain.handle('cwm:composeResult', (e, result: { buffer: ArrayBuffer; width: number; height: number }) => {
    const job = composeJobs.get(e.sender.id);
    if (!job) return;
    clearTimeout(job.timer);
    composeJobs.delete(e.sender.id);
    job.resolve(result);
    if (!job.win.isDestroyed()) job.win.destroy();
  });

  // ========= 无边框窗口控制 IPC：通过 e.sender 自动匹配目标窗口 =========
  ipcMain.on('win:minimize', (e) => {
    BrowserWindow.fromWebContents(e.sender)?.minimize();
  });
  ipcMain.on('win:maximize', (e) => {
    const win = BrowserWindow.fromWebContents(e.sender);
    if (!win) return;
    if (win === mainWindow) togglePseudo(win);
    else if (win.isMaximized()) win.unmaximize();
    else win.maximize();
  });
  ipcMain.on('win:close', (e) => {
    BrowserWindow.fromWebContents(e.sender)?.close();
  });
  ipcMain.handle('win:isMaximized', (e) => {
    const win = BrowserWindow.fromWebContents(e.sender);
    if (win === mainWindow) return pseudoMax;
    return win?.isMaximized() ?? false;
  });

  // 受控窗口尺寸（调试 / present 修复用）：居中于当前显示器；伪最大化态先还原
  ipcMain.handle('win:set-size', (e, w, h) => {
    const win = BrowserWindow.fromWebContents(e.sender);
    if (!win) return;
    if (win === mainWindow && pseudoMax) pseudoRestore(win);
    const ww = Math.max(960, Math.floor(Number(w)));
    const wh = Math.max(600, Math.floor(Number(h)));
    const wa = screen.getDisplayMatching(win.getBounds()).workArea;
    const x = Math.round(wa.x + (wa.width - ww) / 2);
    const y = Math.round(wa.y + (wa.height - wh) / 2);
    win.setBounds({ x, y, width: ww, height: wh });
  });

  ipcMain.handle('win:get-bounds', (e) => {
    const win = BrowserWindow.fromWebContents(e.sender);
    return win ? win.getBounds() : null;
  });

  // 自定义标题栏菜单动作中转：渲染端 → 主进程 → 回发 menu:action 给该窗口（App.vue 统一处理）
  ipcMain.on('menu:relay', (e, action: unknown) => {
    if (typeof action === 'string' && action) {
      BrowserWindow.fromWebContents(e.sender)?.webContents.send('menu:action', action);
    }
  });
}

// ---------------- 数据目录 / 插件 / 模型 IPC（应用私有数据，不经 fileAccess） ----------------
const OPENABLE_SUBDIRS = ['models', 'plugins', 'presets', 'projects', 'logs', 'cache', 'user-luts'];
function registerDataIpc(): void {
  // 数据目录
  ipcMain.handle('data:info', () => ({ root: D().getRoot(), mode: D().getMode() }));
  ipcMain.handle('data:usage', async () => {
    const usage = await collectUsage(D().getRoot());
    // 内置 AI 模型（resources/ai-models）：递归统计真实占用（不读 manifest，
    // 因其漏算 dataFiles 与 llm/ 子目录）。basic 档不分发该目录，故跳过。
    // collectUsage 的 total 此刻正好等于「数据目录本身」，先留一份再并入其它来源
    usage.dataRoot = usage.total;
    const builtin = aiRuntimePresent() ? await collectBuiltinUsage(bundledModelsDirPath) : { bytes: 0, count: 0 };
    if (builtin.bytes > 0) {
      usage.byDir.bundled = builtin;
      usage.total += builtin.bytes;
    }
    // 运行期数据（Chromium 缓存 / 界面状态 / 日志）在 Electron 的 userData 下，
    // 不在数据目录里——不并入的话「缓存 / 配置」永远显示 0 B。
    const appUsage = await collectAppUsage(app.getPath('userData'), safeGetPath('logs'));
    for (const k of ['cache', 'logs', 'config'] as const) {
      const a = appUsage[k];
      if (a.bytes <= 0) continue;
      const cur = usage.byDir[k] ?? { bytes: 0, count: 0 };
      usage.byDir[k] = { bytes: cur.bytes + a.bytes, count: cur.count + a.count };
      usage.total += a.bytes;
    }
    return usage;
  });
  ipcMain.handle('data:openDir', async (_e, sub?: string) => {
    const root = D().getRoot();
    let target = root;
    if (typeof sub === 'string' && OPENABLE_SUBDIRS.includes(sub)) {
      target = path.join(root, sub);
    }
    await fs.mkdir(target, { recursive: true });
    await shell.openPath(target);
    return { ok: true };
  });
  ipcMain.handle('data:pickCustom', async () => {
    const r = await dialog.showOpenDialog(mainWindow!, {
      properties: ['openDirectory', 'createDirectory'],
      title: '选择 LumEdit 数据目录',
    });
    return r.canceled || !r.filePaths[0] ? null : r.filePaths[0];
  });
  ipcMain.handle('data:setCustom', async (_e, dir: string) => {
    if (typeof dir !== 'string' || !dir.trim()) return { ok: false, error: '目录无效' };
    const root = path.resolve(D().getRoot());
    const target = path.resolve(dir.trim());
    const rel = path.relative(root, target);
    if (target === root || (rel && !rel.startsWith('..') && !path.isAbsolute(rel))) {
      return { ok: false, error: '不能把数据目录设为当前目录或其子目录' };
    }
    return D().setCustomDir(target);
  });
  ipcMain.handle('data:clearModels', () => modelStore?.clearAll() ?? 0);

  // 插件
  ipcMain.handle('plugin:scan', () => pluginManager?.scan(app.getVersion()) ?? []);
  ipcMain.handle('plugin:diagnose', () => pluginManager?.diagnose(app.getVersion()) ?? []);
  ipcMain.handle('plugin:fetchStore', (_e, url: string) => pluginManager?.fetchStore(url));
  ipcMain.handle('plugin:install', async (_e, remote: StorePlugin) => {
    const res = await pluginManager!.installFromStore(remote, app.getVersion());
    return { ok: true, manifest: res.manifest, dir: res.dir };
  });
  ipcMain.handle('plugin:uninstall', async (_e, id: string) => {
    await pluginManager?.uninstall(id);
    return { ok: true };
  });
  ipcMain.handle('plugin:repair', async (_e, remote: StorePlugin) => {
    const issues = (await pluginManager?.diagnose(app.getVersion())) ?? [];
    const mine = issues.filter((i) => i.id === remote.id);
    if (mine.length === 0) return { ok: true, repaired: false, issues: [] };
    if (!mine.some((i) => i.repairable)) return { ok: false, repaired: false, issues: mine };
    const res = await pluginManager!.installFromStore(remote, app.getVersion());
    return { ok: true, repaired: true, manifest: res.manifest, issues: [] };
  });

  // 模型
  ipcMain.handle('model:list', () => modelStore?.list() ?? { version: 1, models: {} });
  ipcMain.handle('model:isDownloaded', (_e, key: string) => modelStore?.isDownloaded(key) ?? false);
  ipcMain.handle('model:download', async (_e, desc: ModelDescriptor) => {
    const res = await modelStore!.download(
      desc,
      (ratio, received, total) =>
        mainWindow?.webContents.send('model:progress', { featureId: desc.featureId, ratio, received, total }),
      undefined
    );
    return res;
  });
  ipcMain.handle('model:remove', async (_e, key: string) => {
    await modelStore?.removeModel(key);
    return { ok: true };
  });
  ipcMain.handle('model:arrayBuffer', async (_e, key: string) => {
    const p = await modelStore?.pathFor(key);
    if (!p) throw new Error('模型未下载');
    const b = await fs.readFile(p);
    return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
  });

  // ---------------- 原生像素 AI（转发给独立 utility 进程，推理不阻塞主进程/不连坐崩溃） ----------------
  ipcMain.handle(
    'aiNative:process',
    async (
      e,
      payload: { requestId?: string; input: ArrayBuffer | Uint8Array; ops: NativeOp[] }
    ) => {
      try {
        if (!aiRuntimePresent()) return { ok: false, error: 'AI_DISABLED' };
        if (!payload || !Array.isArray(payload.ops) || payload.ops.length === 0) {
          return { ok: false, error: 'AI 参数无效' };
        }
        const toAb = (u: ArrayBuffer | Uint8Array | null | undefined): ArrayBuffer => {
          if (!u) return new ArrayBuffer(0);
          if (u instanceof Uint8Array) {
            return u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength) as ArrayBuffer;
          }
          return u;
        };
        const inputAb = toAb(payload.input);
        // utilityProcess 跨进程走结构化克隆（不支持 worker_threads 那样的 ArrayBuffer 所有权转移），
        // 位图仅几 MB、克隆为毫秒级，直接传副本即可。
        const ops: NativeOp[] = payload.ops.map((op) => {
          const maskAb = op.mask ? toAb(op.mask as ArrayBuffer | Uint8Array) : undefined;
          return { ...op, mask: maskAb && maskAb.byteLength ? maskAb : undefined };
        });
        const worker = getAiWorker();
        await aiWorkerReady;
        const requestId = payload.requestId ?? randomUUID();
        const result = await new Promise<AiWorkerResult>((resolve, reject) => {
          aiPending.set(requestId, { resolve, reject, sender: e.sender });
          worker.postMessage({ type: 'process', requestId, input: inputAb, ops });
        });
        return result;
      } catch (err) {
        return { ok: false, error: (err as Error)?.message ?? String(err) };
      }
    }
  );
  ipcMain.handle('aiNative:cancel', () => {
    if (aiWorker) aiWorker.postMessage({ type: 'cancel' });
    return { ok: true };
  });
  // 内置原生 AI 可用功能（渲染层据此启用入口，不依赖远程清单）。
  // 自用档全开；Release 档只暴露 redistribution=allowed 的能力；包里无模型则不可用。
  ipcMain.handle('aiNative:features', () => {
    if (!aiRuntimePresent()) return { backend: 'unavailable', features: [] as string[] };
    return {
      backend: 'onnxruntime-node',
      features: IS_AI_TIER ? ALL_NATIVE_FEATURES : redistributableNativeFeatures(),
    };
  });
}

// ---------------- 生命周期 ----------------
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.whenReady().then(async () => {
    setupAutoUpdater();
    await initDataLayer();
    // 恢复界面状态（上次打开图片的文件夹），不阻塞启动
    void loadUiState();
    registerAssetProtocol();
    registerIpc();
    registerDataIpc();
    registerMcpBridgeIpc();
    // MCP 桥接：默认不监听（见 mcpBridge.ts 的三条安全前提），配置开启或显式
    // 给 LUMEDIT_MCP_BRIDGE=1 时才在本机回环地址上起端口。
    try {
      initMcpBridge({
        userData: safeGetPath('userData') ?? '',
        getWindow: () => mainWindow,
      });
    } catch (err) {
      console.error('[mcp-bridge] 初始化失败', err);
    }
    const recent = await readRecent().catch(() => []);
    Menu.setApplicationMenu(buildMenu(recent));
    createWindow();
    // 启动 5 秒后后台检查语义版本更新（不抢启动资源）
    setTimeout(() => {
      autoUpdater.checkForUpdates().catch(() => {});
    }, 5000);
    // 包里带 AI 运行时才预热：启动后静默预热推理 Worker（含 GPU 基准选优），首次使用时无需等待初始化
    if (aiRuntimePresent()) {
      setTimeout(() => {
        try {
          getAiWorker();
        } catch (err) {
          console.error('[ai] prewarm failed', err);
        }
      }, 6000);
    }

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });

  // utilityProcess 是独立 OS 进程，主进程退出前必须显式结束，避免 AI 子进程残留
  app.on('before-quit', () => {
    // 销毁所有窗口（包括水印工作室子窗口）
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) win.destroy();
    }
    // 结束 AI worker 子进程
    try {
      aiWorker?.kill();
    } catch {
      /* ignore */
    }
    aiWorker = null;
    aiWorkerReady = null;
    aiWorkerReadiness = null;
  });

  // 最终安全网：确保退出时没有残留
  app.on('will-quit', () => {
    try {
      aiWorker?.kill();
    } catch {
      /* ignore */
    }
  });
}
