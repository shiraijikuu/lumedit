import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import path from 'node:path';

export async function sha256File(filePath) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(filePath)) hash.update(chunk);
  return hash.digest('hex');
}

export async function sha512FileBase64(filePath) {
  const hash = createHash('sha512');
  for await (const chunk of createReadStream(filePath)) hash.update(chunk);
  return hash.digest('base64');
}

export function openUploadStream(filePath) {
  return createReadStream(filePath);
}

export function localNodeCli(root, name) {
  const relative = {
    vite: ['node_modules', 'vite', 'bin', 'vite.js'],
    'electron-builder': ['node_modules', 'electron-builder', 'cli.js'],
  }[name];
  if (!relative) throw new Error(`未知本地 CLI：${name}`);
  return { command: process.execPath, args: [path.join(root, ...relative)] };
}
