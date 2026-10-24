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
  const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
  try {
    const workerFile = path.join(work, 'rawWorker.cjs');
    await require('esbuild').build({ entryPoints: [path.join(root, 'electron/rawNative/rawWorker.ts')],
      bundle: true, platform: 'node', format: 'cjs', target: 'node20', outfile: workerFile, logLevel: 'silent' });
    /** 跑一次真实 worker，并返回解码结果与逐块像素的哈希。 */
    const run = async (rawPath, label) => {
      const caseWork = path.join(work, label);
      await fs.mkdir(caseWork, { recursive: true });
      const { stdout } = await promisify(execFile)(process.execPath,
        [path.join(root, 'test/smoke/raw-neutral-harness.cjs'), workerFile, rawPath, librawDir, caseWork],
        { windowsHide: true, timeout: 35000 });
      const result = JSON.parse(stdout.trim().split('\n').at(-1));
      const tiles = [];
      for (let i = 0; i < result.tileCount; i++) tiles.push(hash(await fs.readFile(path.join(caseWork, `received-${i}.bin`))));
      return { result, tiles };
    };

    const original = hash(await fs.readFile(source));
    const baseline = await run(source, 'ascii-path');
    const { result } = baseline;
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

    // LibRaw 用 ANSI 代码页打开输入路径，含中文的路径曾经直接报 Input/output error。
    // 两条兜底路径都要覆盖：切工作目录传相对名（文件名 ASCII）、暂存成 ASCII 副本（文件名也含中文）。
    const cnDir = path.join(work, '图片 目录');
    await fs.mkdir(cnDir, { recursive: true });
    const cases = [
      ['中文目录 ASCII 文件名', path.join(cnDir, 'synth.dng')],
      ['中文目录 中文文件名', path.join(cnDir, '样片 001.dng')],
    ];
    for (const [label, target] of cases) {
      await fs.copyFile(source, target);
      const decoded = await run(target, label.replace(/[^\w]+/g, '-'));
      assert.equal(decoded.result.width, result.width, `${label}: width`);
      assert.equal(decoded.result.height, result.height, `${label}: height`);
      assert.equal(decoded.result.uniqueRed, result.uniqueRed, `${label}: gradation`);
      assert.deepEqual(decoded.tiles, baseline.tiles, `${label}: identical pixels`);
      assert.equal(hash(await fs.readFile(target)), original, `${label}: source unchanged`);
    }
    assert.deepEqual((await fs.readdir(cnDir)).sort(), ['synth.dng', '样片 001.dng'].sort(),
      'nothing staged next to the source files');

    console.log(`RAW_NEUTRAL_LIBRAW_PASS real worker/LibRaw, ${result.uniqueRed} half-float gradations, bounded IPC, non-ASCII paths`);
  } finally { await fs.rm(work, { recursive: true, force: true }); }
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runNeutralLibraw().catch((error) => { console.error('RAW_NEUTRAL_LIBRAW_FAIL', error); process.exitCode = 1; });
}
