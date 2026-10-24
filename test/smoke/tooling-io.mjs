import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

let tooling = {};
try {
  tooling = await import('../../scripts/tooling-io.mjs');
} catch {
  // The assertions below produce a focused RED result until the module exists.
}

assert.equal(typeof tooling.sha256File, 'function', 'tooling must expose streaming sha256File');
assert.equal(typeof tooling.openUploadStream, 'function', 'tooling must expose openUploadStream');
assert.equal(typeof tooling.localNodeCli, 'function', 'tooling must expose localNodeCli');

const tempDir = mkdtempSync(path.join(os.tmpdir(), 'lumedit-tooling-'));
try {
  const fixture = path.join(tempDir, 'fixture.bin');
  writeFileSync(fixture, 'abc');

  assert.equal(
    await tooling.sha256File(fixture),
    'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
  );

  const stream = tooling.openUploadStream(fixture);
  assert.equal(Buffer.isBuffer(stream), false, 'upload source must not buffer the whole file');
  let received = '';
  for await (const chunk of stream) received += chunk.toString('utf8');
  assert.equal(received, 'abc');

  const vite = tooling.localNodeCli(process.cwd(), 'vite');
  assert.equal(vite.command, process.execPath);
  assert.equal(vite.args[0], path.join(process.cwd(), 'node_modules', 'vite', 'bin', 'vite.js'));
  const probe = spawnSync(vite.command, [...vite.args, '--version'], { encoding: 'utf8' });
  assert.equal(probe.status, 0, probe.error?.message || probe.stderr);
  assert.match(probe.stdout, /vite\//i);

  const builder = tooling.localNodeCli(process.cwd(), 'electron-builder');
  const builderProbe = spawnSync(builder.command, [...builder.args, '--version'], { encoding: 'utf8' });
  assert.equal(builderProbe.status, 0, builderProbe.error?.message || builderProbe.stderr);
  assert.match(builderProbe.stdout, /\d+\.\d+\.\d+/);
} finally {
  rmSync(tempDir, { recursive: true, force: true });
}

console.log('  ✓ tooling streams files and launches local Node CLIs without a shell');
