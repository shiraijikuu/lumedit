// Reproducible diagnostic collection. Deliberately never emits RAW_BENCH_PASS.
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
const require = createRequire(import.meta.url), run = promisify(execFile);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const args = process.argv.slice(2);
if (args.length !== 2 || args[0] !== '--output') throw new Error('usage: node test/smoke/raw-bench-local.mjs --output FILE');
const output = path.resolve(args[1]), work = await fs.mkdtemp(path.join(os.tmpdir(), 'lumedit-raw-bench-build-'));
try {
  const build = require('esbuild').build;
  await build({ entryPoints: [path.join(root, 'test/smoke/raw-bench-node.ts')], bundle: true,
    platform: 'node', format: 'cjs', outfile: path.join(work, 'node.cjs'), logLevel: 'silent' });
  const local = await run(process.execPath, [path.join(work, 'node.cjs')], { windowsHide: true, timeout: 60000, maxBuffer: 1024 * 1024 });
  const cacheAndCpu = JSON.parse(local.stdout.trim().split('\n').at(-1));
  await build({ entryPoints: [path.join(root, 'test/smoke/raw-bench-browser.ts')], bundle: true,
    format: 'esm', outfile: path.join(work, 'browser.js'), logLevel: 'silent' });
  const html = path.join(work, 'browser.html');
  await fs.writeFile(html, '<!doctype html><html><head><meta charset="utf-8"><title>RAW_BENCH_LOCAL_RUNNING</title></head><body><script type="module" src="browser.js"></script></body></html>');
  const electron = await run(require('electron'), [path.join(root, 'test/smoke/raw-bench-main.cjs'), html],
    { cwd: root, windowsHide: true, timeout: 70000, maxBuffer: 2 * 1024 * 1024 });
  const line = electron.stdout.split('\n').find(s => s.startsWith('RAW_BENCH_LOCAL_JSON '));
  if (!line) throw new Error('SwiftShader collector returned no telemetry');
  const swiftshader = JSON.parse(line.slice('RAW_BENCH_LOCAL_JSON '.length));
  if (JSON.stringify(swiftshader.fixture) !== JSON.stringify(cacheAndCpu.fixture)) throw new Error('collector fixture mismatch');
  const source = path.join(root, 'test/fixtures/synth.dng'), worker = path.join(work, 'rawWorker.cjs');
  const sha = bytes => createHash('sha256').update(bytes).digest('hex');
  const originalSha = sha(await fs.readFile(source));
  await build({ entryPoints: [path.join(root, 'electron/rawNative/rawWorker.ts')], bundle: true,
    platform: 'node', format: 'cjs', outfile: worker, logLevel: 'silent' });
  const librawTrials = [];
  for (let trial = 0; trial < 3; trial++) {
    const dir = path.join(work, `libraw-${trial}`); await fs.mkdir(dir);
    const start = performance.now();
    const { stdout } = await run(process.execPath, [path.join(root, 'test/smoke/raw-neutral-harness.cjs'), worker,
      source, path.join(root, 'build/libraw'), dir], { cwd: root, windowsHide: true, timeout: 35000, maxBuffer: 1024 * 1024 });
    const workerProcessAndDecodeMs = performance.now() - start, result = JSON.parse(stdout.trim().split('\n').at(-1));
    if (result.width !== 64 || result.height !== 48 || result.uniqueRed <= 256 || result.maxPayload !== 64 * 48 * 6) throw new Error('invalid real LibRaw output');
    librawTrials.push({ workerProcessAndDecodeMs, ...result });
  }
  if (sha(await fs.readFile(source)) !== originalSha) throw new Error('source fixture changed');
  const report = { schemaVersion: 1, kind: 'local-synthetic', capturedAt: new Date().toISOString(),
    environment: { cpu: os.cpus()[0]?.model, logicalProcessors: os.cpus().length, os: `${os.platform()} ${os.release()} ${os.arch()}`,
      node: process.version, electron: require('electron/package.json').version,
      acceleration: 'software-forced', renderer: swiftshader.renderer },
    fixture: cacheAndCpu.fixture, cacheAndCpu, swiftshader,
    libraw: { fixture: { id: 'synth.dng', width: 64, height: 48, sha256: originalSha }, trials: librawTrials,
      coverage: 'Node worker + real LibRaw subprocess + synthetic DNG; elapsed includes worker startup and test harness file writes, excludes app IPC/UI/cache commit; not highBitDepthReadyMs' },
    unavailable: { hardwareTier: 'No named target hardware tier or approved budgets supplied',
      firstLegacyPreviewMs: 'No full-app file-open-to-present measurement', highBitDepthReadyMs: 'No full-app opt-in decode/cache/upload-to-present measurement',
      sliderP95FrameMs: 'Synchronous SwiftShader timings exclude UI input and actual presentation',
      peakRamBytes: 'No all-process-tree RAM capture during real-camera workload', peakVramBytes: 'No GPU-driver peak VRAM capture',
      realCameraWorkloads: 'No named camera fixture/hardware-tier benchmark' },
    releaseVerdict: 'BLOCKED: diagnostic collection is not hardware-tier acceptance' };
  await fs.mkdir(path.dirname(output), { recursive: true }); await fs.writeFile(output, `${JSON.stringify(report, null, 2)}\n`);
  console.log(`RAW_BENCH_LOCAL_COLLECTED ${output}`);
  console.log('RAW_BENCH_RELEASE_BLOCKED synthetic/SwiftShader diagnostics cannot establish hardware budgets');
} finally { await fs.rm(work, { recursive: true, force: true }); }
