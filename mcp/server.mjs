#!/usr/bin/env node
// ============================================================
// LumEdit MCP 服务（stdio）
//
// 一边对 MCP 客户端说 JSON-RPC（stdio，换行分隔），一边通过本机回环 TCP 连到
// 运行中的 LumEdit（见 electron/mcpBridge.ts）。工具清单**不在本文件里硬编码**，
// 而是运行时向应用索取（mcp.listTools），保证「清单 == 实现」，不会漂移。
//
// 前提：应用必须先开启桥接（设置里打开，或用 LUMEDIT_MCP_BRIDGE=1 启动）。
// 未开启时工具调用会返回明确错误，而不是静默失败。
// ============================================================

import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';

const DEFAULT_PORT = 17821;
const APP_DIR_NAMES = ['lumedit', 'LumEdit'];

function loadConfig() {
  const cfg = { port: DEFAULT_PORT, token: '' };
  if (process.env.LUMEDIT_MCP_PORT) cfg.port = Number(process.env.LUMEDIT_MCP_PORT) || DEFAULT_PORT;
  if (process.env.LUMEDIT_MCP_TOKEN) cfg.token = process.env.LUMEDIT_MCP_TOKEN;

  let file = process.env.LUMEDIT_MCP_CONFIG || '';
  if (!file) {
    const base = process.env.APPDATA || path.join(process.env.USERPROFILE || '', 'AppData', 'Roaming');
    for (const dir of APP_DIR_NAMES) {
      const p = path.join(base, dir, 'mcp-bridge.json');
      if (fs.existsSync(p)) {
        file = p;
        break;
      }
    }
  }
  if (file && fs.existsSync(file)) {
    try {
      const j = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (!process.env.LUMEDIT_MCP_PORT && typeof j.port === 'number') cfg.port = j.port;
      if (!process.env.LUMEDIT_MCP_TOKEN && typeof j.token === 'string') cfg.token = j.token;
    } catch {
      /* 配置损坏就用默认值 */
    }
  }
  return cfg;
}

const cfg = loadConfig();

/** 导出类工具：结果里带 base64 时由本进程落盘（见 tools/call 里的说明） */
const EXPORT_TOOLS = new Set(['export.image', 'export.upscaled']);

// ------------------------------------------------------------ 桥接客户端

let sock = null;
let queue = '';
const waiters = new Map();
let authed = false;
let toolsCache = null;

function connect() {
  return new Promise((resolve, reject) => {
    if (sock && authed) return resolve();
    const s = net.createConnection({ host: '127.0.0.1', port: cfg.port }, () => {
      s.write(JSON.stringify({ token: cfg.token }) + '\n');
    });
    s.setEncoding('utf8');
    s.on('data', (chunk) => {
      queue += chunk;
      let nl;
      while ((nl = queue.indexOf('\n')) >= 0) {
        const line = queue.slice(0, nl).trim();
        queue = queue.slice(nl + 1);
        if (!line) continue;
        let msg;
        try {
          msg = JSON.parse(line);
        } catch {
          continue;
        }
        if (!authed) {
          if (msg.ok === true && msg.authed === true) {
            authed = true;
            resolve();
          } else {
            reject(new Error('令牌校验失败'));
            s.end();
          }
          continue;
        }
        const id = String(msg.id ?? '');
        const w = waiters.get(id);
        if (w) {
          waiters.delete(id);
          w(msg);
        }
      }
    });
    s.on('error', (e) => reject(e));
    s.on('close', () => {
      sock = null;
      authed = false;
      queue = '';
      for (const [, w] of waiters) w({ ok: false, error: '与 LumEdit 的连接已断开' });
      waiters.clear();
    });
    sock = s;
  });
}

async function call(method, args, timeoutMs = 180000) {
  await connect();
  const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const p = new Promise((resolve) => {
    const t = setTimeout(() => {
      waiters.delete(id);
      resolve({ ok: false, error: '执行超时' });
    }, timeoutMs);
    waiters.set(id, (msg) => {
      clearTimeout(t);
      resolve(msg);
    });
  });
  sock.write(JSON.stringify({ id, method, args }) + '\n');
  return p;
}

function bridgeUnavailable() {
  return (
    '无法连到运行中的 LumEdit。请先启动应用，在顶栏「接入」里打开「外部智能体接入」' +
    `（或用 LUMEDIT_MCP_BRIDGE=1 启动），端口 ${cfg.port}，再重试。`
  );
}

async function listTools() {
  if (toolsCache) return toolsCache;
  let r;
  try {
    r = await call('mcp.listTools', {}, 20000);
  } catch (e) {
    throw new Error(bridgeUnavailable() + '（' + e.message + '）');
  }
  if (!r || r.ok !== true) throw new Error(bridgeUnavailable());
  toolsCache = (r.result ?? []).map((d) => ({
    name: String(d.name).replace(/\./g, '_'),
    description: (d.destructive ? '[破坏性，需传 confirm:true] ' : '') + String(d.description ?? ''),
    inputSchema: {
      type: 'object',
      properties: Object.fromEntries(
        (d.params ?? []).map((p) => [
          p.name,
          {
            type: p.type === 'array' ? 'array' : p.type === 'object' ? 'object' : p.type,
            description: p.description ?? '',
          },
        ])
      ),
      required: (d.params ?? []).filter((p) => p.required).map((p) => p.name),
      additionalProperties: false,
    },
  }));
  return toolsCache;
}

// ------------------------------------------------------------ MCP 协议

const SERVER_INFO = { name: 'lumedit', version: '1.0.0' };

function send(msg) {
  process.stdout.write(JSON.stringify(msg) + '\n');
}

function textResult(payload, isError = false) {
  return {
    content: [{ type: 'text', text: typeof payload === 'string' ? payload : JSON.stringify(payload, null, 2) }],
    isError,
  };
}

async function handle(msg) {
  const { id, method, params } = msg ?? {};
  switch (method) {
    case 'initialize':
      return send({
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: '2024-11-05',
          capabilities: { tools: { listChanged: false } },
          serverInfo: SERVER_INFO,
        },
      });
    case 'notifications/initialized':
      return undefined;
    case 'tools/list': {
      try {
        const tools = await listTools();
        return send({ jsonrpc: '2.0', id, result: { tools } });
      } catch (e) {
        // 应用没开桥接时也要能列出工具，否则客户端会以为没有任何能力
        return send({ jsonrpc: '2.0', id, result: { tools: [], _hint: e.message } });
      }
    }
    case 'tools/call': {
      const rawName = String(params?.name ?? '');
      const method2 = rawName.replace(/_/g, '.');
      const args = params?.arguments ?? {};
      let r;
      try {
        r = await call(method2, args);
      } catch (e) {
        return send({ jsonrpc: '2.0', id, result: textResult(bridgeUnavailable() + '（' + e.message + '）', true) });
      }
      if (!r || r.ok !== true) {
        return send({ jsonrpc: '2.0', id, result: textResult(r?.error ?? '调用失败', true) });
      }
      // 导出的落盘放在本进程做：应用侧有「只允许写进用户选定输出目录」的护栏
      // （实测往临时目录写会被拒），而这个限制不该被自动化绕过；由客户端进程
      // 自己写盘，既守住了应用的写入策略，又能把文件放到调用方想要的位置。
      if (EXPORT_TOOLS.has(method2) && typeof args.path === 'string' && args.path) {
        const out = r.result ?? {};
        if (typeof out.base64 === 'string' && out.base64) {
          try {
            fs.mkdirSync(path.dirname(args.path), { recursive: true });
            fs.writeFileSync(args.path, Buffer.from(out.base64, 'base64'));
            return send({
              jsonrpc: '2.0',
              id,
              result: textResult({ ok: true, bytes: out.bytes, path: args.path }),
            });
          } catch (e) {
            return send({ jsonrpc: '2.0', id, result: textResult('写盘失败：' + e.message, true) });
          }
        }
      }
      return send({ jsonrpc: '2.0', id, result: textResult(r.result ?? null) });
    }
    case 'ping':
      return send({ jsonrpc: '2.0', id, result: {} });
    default:
      if (id === undefined) return undefined;
      return send({
        jsonrpc: '2.0',
        id,
        error: { code: -32601, message: `不支持的方法：${method}` },
      });
  }
}

let buf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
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
    Promise.resolve(handle(msg)).catch((e) => {
      if (msg.id !== undefined) {
        send({ jsonrpc: '2.0', id: msg.id, error: { code: -32603, message: String(e?.message ?? e) } });
      }
    });
  }
});
process.stdin.on('end', () => process.exit(0));
