// dcraw_emu（LibRaw）用本地 ANSI 代码页 fopen 输入路径，路径里只要有一个中文字符就必然失败：
//   Cannot open E:\图片\...\x.ARW: Input/output error   （退出码 2）
// 上层拿到的是非零退出码，只能映射成 RAW_UNSUPPORTED，用户看到的就是「载入失败」。
//
// 实测排除过的办法：8.3 短路径（多数卷已关闭 8dot3name，GetShortPathName 原样返回长名）；
// dcraw_emu 的 stdin 输入（不认识 "-"，报 Unknown option）。可用的只有下面两条，都不改源文件、
// 不产生长期残留：
//   1. 文件名本身是 ASCII：把子进程工作目录切到源目录，只传文件名。ANSI 打开的是相对名，
//      工作目录由 CreateProcess 以 Unicode 传递，所以目录名含中文不影响。
//   2. 文件名也含非 ASCII：在纯 ASCII 的临时根下建硬链接（同卷零拷贝），跨卷才退化成复制。
// 用完调用 dispose()。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ASCII_ONLY = /^[\x20-\x7e]+$/;

/** True when every character survives an ANSI codepage round trip unchanged. */
export function isAnsiSafePath(value: string): boolean {
  return ASCII_ONLY.test(value);
}

export interface DecodeSource {
  /** Argument for the decoder process; relative to `cwd` when `relative` is set. */
  argument: string;
  /** Working directory for the decoder process. */
  cwd: string;
  /** True when `argument` is a bare file name, so it must not be resolved against another cwd. */
  relative: boolean;
  /** Whether a temporary hard link/copy was created for this decode. */
  staged: boolean;
  /** Remove anything this resolution created. Safe to call more than once. */
  dispose(): void;
}

function stagingRoots(): string[] {
  const candidates = [os.tmpdir()];
  // C:\Windows\Temp is writable for normal users but not enumerable (readdir fails with EPERM),
  // so it is the last resort: a directory we cannot even list is a poor place to leave anything.
  if (process.platform === 'win32') candidates.push('C:\\Temp', 'C:\\ProgramData', 'C:\\Windows\\Temp');
  else candidates.push('/tmp', '/var/tmp');
  // The whole point is an ANSI-openable path, so a non-ASCII temp root is useless even when writable.
  return candidates.filter((root) => isAnsiSafePath(root));
}

function createStagingDir(): string {
  for (const root of stagingRoots()) {
    try { return fs.mkdtempSync(path.join(root, 'lumraw-')); }
    catch { /* not writable, try the next candidate */ }
  }
  throw new Error('no ANSI-safe temporary directory is available for RAW decoding');
}

function stageSource(rawPath: string): DecodeSource {
  const dir = createStagingDir();
  const target = path.join(dir, 'source' + (path.extname(rawPath) || '.raw'));
  try {
    try { fs.linkSync(rawPath, target); }
    catch { fs.copyFileSync(rawPath, target); }
  } catch (error) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
    throw error;
  }
  return {
    argument: target, cwd: dir, relative: false, staged: true,
    // Best effort: a lingering staging directory is harmless, a throw here would mask the decode result.
    dispose: () => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ } },
  };
}

/**
 * Resolve a path the bundled LibRaw build can actually open.
 * `fallbackCwd` is the directory used when the source path needs no adjustment.
 */
export function resolveDecodeSource(rawPath: string, fallbackCwd: string): DecodeSource {
  const plain = (): DecodeSource => ({ argument: rawPath, cwd: fallbackCwd, relative: false, staged: false, dispose: () => {} });
  if (isAnsiSafePath(rawPath)) return plain();
  const name = path.basename(rawPath);
  if (!isAnsiSafePath(name)) return stageSource(rawPath);
  // A leading '-' would be parsed as an option; '.\' keeps it an ordinary relative name.
  return {
    argument: name.startsWith('-') ? `.${path.sep}${name}` : name,
    cwd: path.dirname(rawPath), relative: true, staged: false,
    dispose: () => {},
  };
}
