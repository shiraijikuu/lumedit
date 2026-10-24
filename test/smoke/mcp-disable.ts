import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import {
  initMcpBridge,
  mcpBridgeToken,
  setMcpBridgeEnabled,
} from '../../electron/mcpBridge';

async function freePort(): Promise<number> {
  const probe = net.createServer();
  probe.listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const address = probe.address();
  assert.ok(address && typeof address === 'object');
  const port = address.port;
  await new Promise<void>((resolve) => probe.close(() => resolve()));
  return port;
}

async function main(): Promise<void> {
  const userData = await fs.mkdtemp(path.join(os.tmpdir(), 'lumedit-mcp-disable-'));
  const port = await freePort();
  await fs.writeFile(
    path.join(userData, 'mcp-bridge.json'),
    JSON.stringify({ enabled: true, port, token: 'test-token' })
  );
  initMcpBridge({ userData, getWindow: () => null });

  const sock = net.createConnection({ host: '127.0.0.1', port });
  await once(sock, 'connect');
  sock.setEncoding('utf8');
  sock.write(JSON.stringify({ token: mcpBridgeToken() }) + '\n');
  await once(sock, 'data');

  const closed = once(sock, 'close');
  setMcpBridgeEnabled(false);
  await Promise.race([
    closed,
    new Promise((_, reject) => setTimeout(() => reject(new Error('authenticated MCP socket stayed open')), 500)),
  ]);
  assert.equal(sock.destroyed, true);
  console.log('  ✓ disabling MCP closes authenticated sockets');
}

void main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
