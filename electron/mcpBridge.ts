// ============================================================
// MCP 桥接（主进程侧，纯管道）
//
// 目的：让外部智能体（MCP 客户端）接管本软件。这里**只做转发**，不含任何
// 编辑逻辑：请求经本地 TCP 进来 → 转发给渲染进程执行器 → 结果原路返回。
// 执行面在 src/core/mcp/executor.ts，与用户手动操作走同一条代码路径。
//
// 为什么是本地 TCP + 换行分隔 JSON，而不是 WebSocket / HTTP：
//   1. 两端都是我们自己，不需要握手与帧掩码，也不需要引入第三方依赖
//      （打包后 node_modules 不在包里，多一个依赖多一处分发风险）；
//   2. 只绑 127.0.0.1，不监听外网；再加一次性令牌做第一道门。
//
// 安全前提（三条，缺一不可）：
//   1. **默认关闭**。必须显式开启才监听；开启状态写在 userData 配置里。
//   2. **仅本机**。只绑回环地址，不对外暴露。
//   3. **令牌校验**。令牌存在 userData 下、600 权限，连接后第一条消息必须带它。
//   即便如此，开启后本机任意进程只要拿到令牌即可操作本软件——这是「接管」的
//   固有代价，所以默认关闭，而不是默认开启再想办法加固。
// ============================================================

import net from 'node:net';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { ipcMain, type BrowserWindow } from 'electron';

export interface McpBridgeConfig {
  enabled: boolean;
  port: number;
  token: string;
}

const DEFAULT_PORT = 17821;
const CALL_TIMEOUT_MS = 180_000;

let server: net.Server | null = null;
const sockets = new Set<net.Socket>();
let getWindow: (() => BrowserWindow | null) | null = null;
let configPath = '';
let current: McpBridgeConfig = { enabled: false, port: DEFAULT_PORT, token: '' };

function readConfig(): McpBridgeConfig {
  try {
    if (configPath && fs.existsSync(configPath)) {
      const raw = JSON.parse(fs.readFileSync(configPath, 'utf8')) as Partial<McpBridgeConfig>;
      return {
        enabled: raw.enabled === true,
        port: typeof raw.port === 'number' && raw.port > 0 ? raw.port : DEFAULT_PORT,
        token: typeof raw.token === 'string' ? raw.token : '',
      };
    }
  } catch {
    /* 配置损坏就当未开启，下面会重建 */
  }
  return { enabled: false, port: DEFAULT_PORT, token: '' };
}

function writeConfig(cfg: McpBridgeConfig): void {
  try {
    if (!configPath) return;
    fs.mkdirSync(path.dirname(configPath), { recursive: true });
    fs.writeFileSync(configPath, JSON.stringify(cfg, null, 2), { mode: 0o600 });
  } catch (e) {
    console.error('[mcp-bridge] 写入配置失败：', e);
  }
}

function ensureToken(cfg: McpBridgeConfig): McpBridgeConfig {
  if (cfg.token) return cfg;
  return { ...cfg, token: randomBytes(24).toString('hex') };
}

/** 应用启动时调用：按配置决定是否监听。返回是否真的在监听。 */
export function initMcpBridge(opts: {
  userData: string;
  getWindow: () => BrowserWindow | null;
}): boolean {
  configPath = path.join(opts.userData, 'mcp-bridge.json');
  getWindow = opts.getWindow;
  current = ensureToken(readConfig());
  // 令牌是首次生成时就落盘的，保证 MCP 服务与本机配置都能读到同一个值
  if (current.token && !readConfig().token) writeConfig(current);

  // 开发/自测旁路：显式给环境变量就临时开启，不动配置文件
  const envOn = process.env.LUMEDIT_MCP_BRIDGE === '1';
  const envPort = Number(process.env.LUMEDIT_MCP_PORT ?? '');
  if (envOn) current = { ...current, enabled: true, port: Number.isFinite(envPort) && envPort > 0 ? envPort : current.port };

  if (current.enabled) start();
  return current.enabled;
}

export function mcpBridgeStatus(): { enabled: boolean; port: number; listening: boolean; configPath: string } {
  return { enabled: current.enabled, port: current.port, listening: !!server, configPath };
}

export function setMcpBridgeEnabled(on: boolean): { enabled: boolean; port: number; token: string } {
  current = ensureToken({ ...current, enabled: !!on });
  writeConfig(current);
  if (current.enabled) start();
  else stop();
  return { enabled: current.enabled, port: current.port, token: current.token };
}

export function mcpBridgeToken(): string {
  return current.token;
}

function start(): void {
  if (server) return;
  const srv = net.createServer((sock) => {
    sockets.add(sock);
    let authed = false;
    let buf = '';
    sock.setEncoding('utf8');
    sock.on('data', (chunk: string) => {
      buf += chunk;
      let nl: number;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) continue;
        let msg: Record<string, unknown>;
        try {
          msg = JSON.parse(line) as Record<string, unknown>;
        } catch {
          sock.write(JSON.stringify({ ok: false, error: '非法 JSON' }) + '\n');
          continue;
        }
        if (!authed) {
          if (typeof msg.token === 'string' && msg.token === current.token) {
            authed = true;
            sock.write(JSON.stringify({ ok: true, authed: true, tier: 'lumedit' }) + '\n');
          } else {
            sock.write(JSON.stringify({ ok: false, error: '令牌不匹配' }) + '\n');
            sock.end();
          }
          continue;
        }
        void handleCall(msg).then((res) => {
          try {
            sock.write(JSON.stringify(res) + '\n');
          } catch {
            /* 连接已断开 */
          }
        });
      }
    });
    sock.on('close', () => sockets.delete(sock));
    sock.on('error', () => undefined);
  });
  srv.on('error', (e) => console.error('[mcp-bridge] 监听失败：', e));
  srv.listen(current.port, '127.0.0.1');
  server = srv;
  console.log(`[mcp-bridge] 已在本机 ${current.port} 端口监听（仅回环地址）`);
}

function stop(): void {
  if (server) {
    try {
      server.close();
    } catch {
      /* 忽略 */
    }
    server = null;
  }
  for (const sock of sockets) sock.destroy();
  sockets.clear();
  console.log('[mcp-bridge] 已停止监听');
}

async function handleCall(msg: Record<string, unknown>): Promise<Record<string, unknown>> {
  const id = String(msg.id ?? '');
  if (!current.enabled) return { id, ok: false, error: '智能体接管已关闭' };
  const method = String(msg.method ?? '');
  const args = (msg.args ?? {}) as Record<string, unknown>;
  const win = getWindow?.() ?? null;
  if (!win || win.isDestroyed()) return { id, ok: false, error: '应用窗口不可用' };
  if (!method) return { id, ok: false, error: '缺少 method' };

  const listener = ipcMain as unknown as {
    on: (ch: string, cb: (e: unknown, p: unknown) => void) => void;
    off: (ch: string, cb: (e: unknown, p: unknown) => void) => void;
  };

  return await new Promise<Record<string, unknown>>((resolve) => {
    let timer: NodeJS.Timeout | null = null;
    const handler = (_e: unknown, payload: unknown): void => {
      const p = (payload ?? {}) as { id?: string; ok?: boolean; result?: unknown; error?: string };
      if (String(p.id ?? '') !== id) return;
      if (timer) clearTimeout(timer);
      listener.off('mcp:result', handler);
      resolve({ id, ok: p.ok === true, result: p.result, error: p.error });
    };
    timer = setTimeout(() => {
      listener.off('mcp:result', handler);
      resolve({ id, ok: false, error: '执行超时（180s）' });
    }, CALL_TIMEOUT_MS);
    listener.on('mcp:result', handler);
    win.webContents.send('mcp:invoke', { id, method, args });
  });
}

/** 注册开关用的 IPC：状态查询与启用/停用（供设置界面调用） */
export function registerMcpBridgeIpc(): void {
  ipcMain.handle('mcp:status', () => mcpBridgeStatus());
  ipcMain.handle('mcp:setEnabled', (_e, on: boolean) => setMcpBridgeEnabled(!!on));
}
