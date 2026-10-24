// setup-nsisbi.mjs：把 electron-builder 自带的 NSIS 编译器换成 NSISBI。
//
// 为什么需要：AI 版内置了 1.22GB 的本地 LLM（int4 量化，几乎不可压缩），
// 整个应用压出来 2.17GB，超过 electron-builder 自带 makensis（32 位，基于 NSIS 3.0.4.1）
// 的 2GB 上限，打包会在两个地方失败：
//   failed creating mmap of "...nsis.7z"
//   Internal compiler error #12345: error mmapping datablock to ...
// 换 NSISBI（NSIS Big Installer，3.10.3）即可，它专门为大安装包设计（上限 8EB，
// 超过 4GB 时会自动拆成 exe + .nsisbi 两个文件，我们的包在 4GB 以内，仍是单文件）。
//
// 本脚本做的事：下载官方适配 electron-builder 的 NSISBI 包 → 校验 sha512 → 解压 →
// 替换 electron-builder 缓存里的 nsis-3.0.4.1（原目录备份为 .orig，可回滚）。
// 幂等：装过就直接跳过。网络不通时会明确提示，不影响 basic 版打包（它不需要）。
import { spawnSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const URL =
  'https://github.com/SoundSafari/NSISBI-ElectronBuilder/releases/download/1.0.0/nsisbi-electronbuilder-3.10.3.7z';
const SHA512_B64 =
  'WRmZUsACjIc2s7bvsFGFRofK31hfS7riPlcfI1V9uFB2Q8s7tidgI/9U16+X0I9X2ZhNxi8N7Z3gKvm6ojvLvg==';
const MARK = '.nsisbi-3.10.3';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cacheRoot =
  process.env.ELECTRON_BUILDER_CACHE ||
  path.join(os.homedir(), 'AppData', 'Local', 'electron-builder', 'Cache');
const nsisDir = path.join(cacheRoot, 'nsis', 'nsis-3.0.4.1');

function log(...a) {
  console.log('[nsisbi]', ...a);
}

if (fs.existsSync(path.join(nsisDir, MARK))) {
  log('已是 NSISBI，跳过');
  process.exit(0);
}

// 7za 由 electron-builder 依赖的 7zip-bin 提供
const sevenZip = [
  path.join(root, 'node_modules', '7zip-bin', 'win', 'x64', '7za.exe'),
  path.join(root, 'node_modules', '7zip-bin', 'win', 'ia32', '7za.exe'),
].find((p) => fs.existsSync(p));
if (!sevenZip) {
  console.error('[nsisbi] 找不到 7zip-bin 的 7za.exe，请先 npm install');
  process.exit(1);
}

const tmpDir = path.join(os.tmpdir(), 'lumedit-nsisbi');
fs.rmSync(tmpDir, { recursive: true, force: true });
fs.mkdirSync(tmpDir, { recursive: true });
const archive = path.join(tmpDir, 'nsisbi.7z');

log('下载', URL);
// 优先用系统 curl：Node 的 fetch 在某些 Windows 环境会因 TLS/代理设置直接 fetch failed，
// 而系统 curl（Win10+ 自带）走的是系统证书链，实测更稳。
let downloaded = false;
const curl = spawnSync('curl', ['-sL', '--max-time', '300', '-o', archive, URL], {
  stdio: 'ignore',
});
if (curl.status === 0 && fs.existsSync(archive) && fs.statSync(archive).size > 1024) {
  downloaded = true;
} else {
  try {
    const res = await fetch(URL, { redirect: 'follow' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    fs.writeFileSync(archive, Buffer.from(await res.arrayBuffer()));
    downloaded = true;
  } catch (e) {
    log('fetch 也失败：', e.message);
  }
}
if (!downloaded) {
  console.error(
    `[nsisbi] 下载失败。若网络无法访问 GitHub，可手动下载：\n  ${URL}\n` +
      `  解压后把内容覆盖到：\n  ${nsisDir}\n` +
      `  然后在该目录新建空文件 ${MARK} 表示已安装。`
  );
  process.exit(1);
}

const got = crypto.createHash('sha512').update(fs.readFileSync(archive)).digest('base64');
if (got !== SHA512_B64) {
  console.error(`[nsisbi] 校验失败，期望 ${SHA512_B64}，实际 ${got}`);
  process.exit(1);
}
log('sha512 校验通过');

const extractDir = path.join(tmpDir, 'x');
fs.mkdirSync(extractDir, { recursive: true });
const r = spawnSync(sevenZip, ['x', '-y', `-o${extractDir}`, archive], { stdio: 'ignore' });
if (r.status !== 0) {
  console.error('[nsisbi] 解压失败');
  process.exit(1);
}

// 备份原编译器后替换（只备份一次，避免反复打包把 NSISBI 自己备份掉）
const orig = `${nsisDir}.orig`;
if (fs.existsSync(nsisDir) && !fs.existsSync(orig)) {
  fs.renameSync(nsisDir, orig);
  log('原 NSIS 已备份为', orig);
} else if (fs.existsSync(nsisDir)) {
  fs.rmSync(nsisDir, { recursive: true, force: true });
}
fs.cpSync(extractDir, nsisDir, { recursive: true });
fs.writeFileSync(path.join(nsisDir, MARK), '');
log('NSISBI 3.10.3 已就位 ->', nsisDir);
