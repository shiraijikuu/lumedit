// LibRaw 只走 ANSI 代码页打开输入路径，含中文的路径必然失败。这个测试锁住三条决策分支：
// 原样直传 / 切工作目录传相对名 / 暂存成 ASCII 副本，以及暂存目录的清理。
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isAnsiSafePath, resolveDecodeSource } from '../../electron/rawNative/ansiSourcePath';

/** 测试自己的根目录也必须是纯 ASCII，否则「全 ASCII 路径」这条用例根本无法构造。 */
function asciiRoot(): string {
  const candidates = [os.tmpdir()];
  if (process.platform === 'win32') candidates.push('C:\\Temp', 'C:\\ProgramData', 'C:\\Windows\\Temp');
  else candidates.push('/tmp', '/var/tmp');
  for (const dir of candidates) {
    if (!isAnsiSafePath(dir)) continue;
    try { return fs.mkdtempSync(path.join(dir, 'lumedit-ansi-path-')); } catch { /* try next */ }
  }
  throw new Error('no ANSI-safe temporary directory available for this test');
}

const root = asciiRoot();
const hash = (file: string): string => createHash('sha256').update(fs.readFileSync(file)).digest('hex');

try {
  // 1. 全 ASCII 路径原样直传，不改工作目录。
  const ascii = path.join(root, 'plain.dng');
  fs.writeFileSync(ascii, 'raw-bytes');
  const direct = resolveDecodeSource(ascii, root);
  assert.equal(direct.argument, ascii);
  assert.equal(direct.cwd, root);
  assert.equal(direct.relative, false);
  assert.equal(direct.staged, false);

  // 2. 目录含中文、文件名是 ASCII：切工作目录，只传文件名。
  const cnDir = path.join(root, '图片 目录');
  fs.mkdirSync(cnDir);
  const inCnDir = path.join(cnDir, '_DSC0001.ARW');
  fs.writeFileSync(inCnDir, 'raw-bytes');
  const relative = resolveDecodeSource(inCnDir, root);
  assert.equal(relative.argument, '_DSC0001.ARW');
  assert.equal(relative.cwd, cnDir);
  assert.equal(relative.relative, true);
  assert.equal(relative.staged, false);
  assert.ok(!isAnsiSafePath(inCnDir) && isAnsiSafePath(relative.argument));
  relative.dispose();

  // 3. 以 '-' 开头的文件名会被当成选项，必须转成相对路径形式。
  const dashed = path.join(cnDir, '-weird.ARW');
  fs.writeFileSync(dashed, 'raw-bytes');
  const guarded = resolveDecodeSource(dashed, root);
  assert.ok(guarded.argument.startsWith('.') && guarded.argument.endsWith('-weird.ARW'), guarded.argument);
  assert.ok(!guarded.argument.startsWith('-'));

  // 4. 文件名也含非 ASCII：暂存成 ASCII 副本，内容一致，dispose 后连暂存目录一起消失。
  const cnName = path.join(cnDir, '样片 001.ARW');
  fs.writeFileSync(cnName, 'raw-bytes');
  const staged = resolveDecodeSource(cnName, root);
  const stagingDir = path.dirname(staged.argument);
  assert.equal(staged.staged, true);
  assert.ok(isAnsiSafePath(staged.argument), staged.argument);
  assert.notEqual(stagingDir, cnDir, 'staged copy must not land in the source directory');
  assert.equal(hash(staged.argument), hash(cnName), 'staged copy keeps the exact bytes');
  assert.ok(fs.existsSync(staged.argument));
  staged.dispose();
  assert.ok(!fs.existsSync(staged.argument), 'staged copy removed');
  assert.ok(!fs.existsSync(stagingDir), 'staging directory removed');
  staged.dispose(); // 重复调用必须安全

  console.log('RAW_ANSI_PATH_PASS direct/relative/staged resolution, staging cleaned up');
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
