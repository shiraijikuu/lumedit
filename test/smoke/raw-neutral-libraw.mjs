import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { promisify } from 'node:util';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const require = createRequire(import.meta.url);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
export async function runNeutralLibraw() {
  const librawDir = path.join(root, 'build/libraw');
  const source = path.join(root, 'test/fixtures/synth.dng');
  try { await fs.access(path.join(librawDir, 'dcraw_emu.exe')); await fs.access(source); }
  catch { console.log('RAW_NEUTRAL_LIBRAW_SKIP executable or synthetic DNG unavailable'); return; }
  const work = await fs.mkdtemp(path.join(os.tmpdir(), 'lumedit-neutral-real-'));
  try {
    const workerFile = path.join(work, 'rawWorker.cjs');
    await require('esbuild').build({ entryPoints: [path.join(root, 'electron/rawNative/rawWorker.ts')],
      bundle: true, platform: 'node', format: 'cjs', target: 'node20', outfile: workerFile, logLevel: 'silent' });
    const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
    const original = hash(await fs.readFile(source));
    const { stdout } = await promisify(execFile)(process.execPath,
      [path.join(root, 'test/smoke/raw-neutral-harness.cjs'), workerFile, source, librawDir, work],
      { windowsHide: true, timeout: 35000 });
    const result = JSON.parse(stdout.trim().split('\n').at(-1));
    assert.equal(result.width, 64); assert.equal(result.height, 48);
    assert.equal(result.tileCount, 1); assert.equal(result.maxPayload, 64 * 48 * 6);
    assert.ok(result.uniqueRed > 256, `preserves >8-bit gradation: ${result.uniqueRed}`);
    assert.equal(result.decode.workingSpace, 'linear-rec2020-d65');
    assert.equal(result.decode.whiteBalance.applications, 1);
    assert.equal(result.decode.cameraMatrix.applications, 1);
    assert.equal(result.bitDepth, 8);
    assert.ok(result.previewWidth <= 512 && result.previewHeight <= 512 && result.previewBytes < 1024 * 1024);
    assert.ok(!result.keys.includes('png') && !result.keys.includes('bytes'));
    assert.equal(hash(await fs.readFile(source)), original, 'original RAW is unchanged');
    assert.ok(!(await fs.readdir(work)).some((file) => file.endsWith('.dng')), 'no copied original in derived work directory');
    console.log(`RAW_NEUTRAL_LIBRAW_PASS real worker/LibRaw, ${result.uniqueRed} half-float gradations, bounded IPC`);
  } finally { await fs.rm(work, { recursive: true, force: true }); }
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runNeutralLibraw().catch((error) => { console.error('RAW_NEUTRAL_LIBRAW_FAIL', error); process.exitCode = 1; });
}
