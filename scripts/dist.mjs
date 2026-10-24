// 双档打包脚本：
//   LUMEDIT_TIER=basic（默认）→ 基础版（electron-builder.basic.yml，对外/GitHub）
//   LUMEDIT_TIER=ai           → AI 自用版（electron-builder.yml，含模型/原生推理）
//
// 输出到工作区之外（规避编辑器文件监视锁住 app.asar）：
//   <根>/ai/win-unpacked、<根>/basic/win-unpacked ……根默认 E:/lumedit-dist，可用 LUMEDIT_DIST_OUT 覆盖。
// 打包后把可发布资产（setup / blockmap / portable / latest.yml）拷回 release/<tier>/。
import { spawnSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { resolveTier, TIER_META } from './tier-meta.mjs';
import { localNodeCli } from './tooling-io.mjs';

const root = path.resolve(import.meta.dirname, '..');

// tier 来源：命令行优先，其次环境变量；无参数时构建可公开发布的 Basic。
const tier = resolveTier();
const tierMeta = TIER_META[tier];

// 输出根目录：优先 E 盘固定位置，无 E 盘回退用户主目录；档位分子目录，互不污染
const outRoot =
  process.env.LUMEDIT_DIST_OUT ||
  (fs.existsSync('E:/') ? 'E:/lumedit-dist' : path.join(os.homedir(), 'lumedit-dist'));
const outDir = path.join(outRoot, tier);

const env = { ...process.env, LUMEDIT_TIER: tier };

function run(cmd, args) {
  console.log(`[dist:${tier}] $ ${cmd} ${args.join(' ')}`);
  const r = spawnSync(cmd, args, { stdio: 'inherit', env });
  if (r.status !== 0) {
    console.error(`[dist:${tier}] command failed with code ${r.status}`);
    process.exit(r.status ?? 1);
  }
}

fs.mkdirSync(outDir, { recursive: true });

// 0. AI 版内置模型让安装包超 2GB，electron-builder 自带的 NSIS 编译器做不了，
//    换成 NSISBI（幂等：已装则秒退，网络不通时给出手动指引）
if (tier === 'ai') run('node', ['scripts/setup-nsisbi.mjs']);

// 1. 构建渲染层 + 主进程 + preload（vite.config 按 LUMEDIT_TIER 注入版本/档位常量）
const viteCli = localNodeCli(root, 'vite');
run(viteCli.command, [...viteCli.args, 'build']);
// 2. electron-builder 打包，-c.version 覆盖产物版本（package.json 磁盘版本保持 0.6.0）
const builderCli = localNodeCli(root, 'electron-builder');
run(builderCli.command, [
  ...builderCli.args,
  '--config',
  tierMeta.config,
  // 覆盖产物/清单版本（package.json 磁盘版本保持 0.6.0）；build 号由 vite define 注入应用内
  '-c.extraMetadata.version=' + tierMeta.version,
  '-c.buildVersion=' + String(tierMeta.build),
  '-c.directories.output=' + outDir,
  // 直接用本地已安装的 electron 分发，不再让打包器去下载/解压缓存 zip
  '-c.electronDist=node_modules/electron/dist',
]);

// 3. 拷回可发布资产到 release/<tier>/
const relDir = path.join(root, 'release', tier);
fs.mkdirSync(relDir, { recursive: true });
const v = tierMeta.version;
let copied = 0;
for (const name of [
  `LumEdit-${v}-setup.exe`,
  `LumEdit-${v}-setup.exe.blockmap`,
  `LumEdit-${v}-portable.exe`,
  'latest.yml',
]) {
  const src = path.join(outDir, name);
  if (fs.existsSync(src)) {
    fs.copyFileSync(src, path.join(relDir, name));
    copied++;
  }
}
console.log(`[dist:${tier}] done -> ${outDir}（${copied} 个资产已拷回 release/${tier}/）`);
console.log(`[dist:${tier}] 免安装版：${path.join(outDir, 'win-unpacked', 'LumEdit.exe')}`);
