// 数据目录服务（纯 Node 逻辑，不 import electron，便于无头冒烟）。
//
// 目录优先级：
//   1) 便携模式：electron-builder portable 运行时注入 PORTABLE_EXECUTABLE_DIR → <exe目录>/LumEditData
//   2) 用户自定义：旧 userData/data-dir.json 指针（设置里可改）
//   3) 默认（2026-10-10 改）：跟随安装目录 → <安装目录>/LumEditData。
//      目的：装在 D/E 盘时数据不落 C 盘。旧默认 %LOCALAPPDATA%/<Product>/LumEditData
//      首次启动会自动迁移过来（见 planLegacyRootMigration）。
//   4) 兜底：userData/LumEditData（默认目录不可写且用户未选择时保底，保证可用）
//
// ⚠ 已知风险（用户明确选择接受）：NSIS 卸载 / 覆盖安装会清空安装目录，
//   LumEditData 里的下载模型（几百 MB）会一并被删，需要重新下载。
//   缓解：init() 会做可写性探测，装到 Program Files 这类不可写位置会自动回退并让用户自选。
import path from 'node:path';
import fs from 'node:fs/promises';
import fssync from 'node:fs';
import { randomUUID } from 'node:crypto';

export const DATA_DIR_NAME = 'LumEditData';
const BOOTSTRAP_FILE = 'data-dir.json';
const MIGRATE_MARK = '.migrated-v1';

/** 数据目录固定子目录 */
export const DATA_SUBDIRS = [
  'config',
  'plugins',
  'models',
  'presets',
  'projects',
  'logs',
  'cache',
  'user-luts',
] as const;
export type DataSubDir = (typeof DATA_SUBDIRS)[number];

/** 旧版散落在 userData 根下的数据项（首启迁移到数据目录） */
export const LEGACY_ITEMS = [
  { name: 'user-luts', type: 'dir' as const },
  { name: 'recent.json', type: 'file' as const },
  { name: 'session.json', type: 'file' as const },
  { name: 'presets.json', type: 'file' as const },
];

/** 旧版默认位置（改成「跟随安装目录」之前）：%LOCALAPPDATA%/<Product>/LumEditData */
export function legacyDefaultRoot(env: Pick<DataDirEnv, 'localAppData' | 'appProduct'>): string {
  return path.join(env.localAppData, env.appProduct ?? 'LumEdit', DATA_DIR_NAME);
}

/** 纯决策：旧数据目录 → 新数据目录的整目录迁移计划。
 *  只在新目录还是空（无迁移标记）、且旧目录确实存在时列出；按子目录/文件逐项复制。 */
export function planLegacyRootMigration(
  oldRoot: string,
  newRoot: string,
  alreadyMigrated: boolean,
  exists: (p: string) => boolean
): MigrationEntry[] {
  if (alreadyMigrated || !oldRoot || !newRoot) return [];
  if (path.resolve(oldRoot) === path.resolve(newRoot)) return [];
  const entries: MigrationEntry[] = [];
  for (const sub of DATA_SUBDIRS) {
    const from = path.join(oldRoot, sub);
    const to = path.join(newRoot, sub);
    if (exists(from) && !exists(to)) entries.push({ name: sub, type: 'dir', from, to });
  }
  for (const f of ['recent.json', 'session.json', 'presets.json']) {
    const from = path.join(oldRoot, f);
    const to = path.join(newRoot, f);
    if (exists(from) && !exists(to)) entries.push({ name: f, type: 'file', from, to });
  }
  return entries;
}

export type DataDirMode = 'portable' | 'custom' | 'default' | 'fallback';

export interface DataDirEnv {
  /** PORTABLE_EXECUTABLE_DIR（portable 包运行时存在） */
  portableDir?: string | null;
  /** 安装目录（path.dirname(app.getPath('exe'))）；未给则退回 localAppData 默认 */
  installDir?: string | null;
  /** app.getPath('localAppData') */
  localAppData: string;
  /** app.getPath('userData')：引导指针与旧数据所在地 */
  userData: string;
  /** 产品名（默认 LumEdit） */
  appProduct?: string;
  /** 默认/便携目录不可写时，弹窗让用户选目录（main 注入） */
  pickCustomDir?: () => Promise<string | null>;
}

export interface MigrationEntry {
  name: string;
  type: 'dir' | 'file';
  from: string;
  to: string;
}

export interface DataDirInfo {
  root: string;
  mode: DataDirMode;
  migrated: MigrationEntry[];
}

/** 纯决策：按优先级选数据目录（不碰文件系统，便于单测） */
export function chooseDataDir(env: DataDirEnv & { customDir?: string | null }): {
  root: string;
  mode: DataDirMode;
} {
  const product = env.appProduct ?? 'LumEdit';
  if (env.portableDir && env.portableDir.trim()) {
    return { root: path.join(env.portableDir, DATA_DIR_NAME), mode: 'portable' };
  }
  if (env.customDir && env.customDir.trim()) {
    return { root: env.customDir, mode: 'custom' };
  }
  // 默认改为「跟随安装目录」：装在 D/E 盘就不占 C 盘。
  // 注意：见文件头约束——NSIS 卸载会清空安装目录，这里的兜底是下面 init() 的可写性探测。
  const installDir = env.installDir?.trim();
  if (installDir) {
    return { root: path.join(installDir, DATA_DIR_NAME), mode: 'portable' };
  }
  return { root: path.join(env.localAppData, product, DATA_DIR_NAME), mode: 'default' };
}

/** 纯决策：列出需要从旧 userData 迁移、且目标尚不存在的项 */
export function planMigration(
  legacyRoot: string,
  newRoot: string,
  alreadyMigrated: boolean,
  exists: (p: string) => boolean
): MigrationEntry[] {
  if (alreadyMigrated) return [];
  const entries: MigrationEntry[] = [];
  for (const it of LEGACY_ITEMS) {
    const from = path.join(legacyRoot, it.name);
    const to = path.join(newRoot, it.name);
    if (exists(from) && !exists(to)) entries.push({ name: it.name, type: it.type, from, to });
  }
  return entries;
}

async function exists(p: string): Promise<boolean> {
  try {
    await fs.access(p);
    return true;
  } catch {
    return false;
  }
}

function existsSync(p: string): boolean {
  return fssync.existsSync(p);
}

/** 探测目录可写：mkdir + 写探针文件 + 删除 */
async function probeWritable(root: string): Promise<boolean> {
  try {
    await fs.mkdir(root, { recursive: true });
    const probe = path.join(root, `.write-probe-${randomUUID()}`);
    await fs.writeFile(probe, 'ok', 'utf-8');
    await fs.rm(probe, { force: true });
    return true;
  } catch {
    return false;
  }
}

export class DataDirManager {
  private root = '';
  private mode: DataDirMode = 'default';
  private migrated: MigrationEntry[] = [];
  private readonly env: DataDirEnv;

  constructor(env: DataDirEnv) {
    this.env = env;
  }

  get bootstrapFile(): string {
    return path.join(this.env.userData, BOOTSTRAP_FILE);
  }

  private async readBootstrap(): Promise<{ dir?: string } | null> {
    try {
      const raw = await fs.readFile(this.bootstrapFile, 'utf-8');
      const j = JSON.parse(raw) as { dir?: unknown };
      if (j && typeof j.dir === 'string' && j.dir.trim()) return { dir: j.dir };
      return null;
    } catch {
      return null;
    }
  }

  private async writeBootstrap(dir: string): Promise<void> {
    await fs.mkdir(this.env.userData, { recursive: true });
    await fs.writeFile(this.bootstrapFile, JSON.stringify({ dir }, null, 2), 'utf-8');
  }

  /** 初始化：选目录 → 可写探测/回退 → 建子目录 → 迁移旧数据。幂等。 */
  async init(): Promise<DataDirInfo> {
    const boot = await this.readBootstrap();
    let chosen = chooseDataDir({ ...this.env, customDir: boot?.dir ?? null });

    // 可写性：默认/便携/自定义目录都探测；不可写则弹窗让用户选，再不行兜底 userData
    if (!(await probeWritable(chosen.root))) {
      const picked = this.env.pickCustomDir ? await this.env.pickCustomDir() : null;
      if (picked && (await probeWritable(picked))) {
        chosen = { root: picked, mode: 'custom' };
        await this.writeBootstrap(picked).catch(() => {});
      } else {
        const fb = path.join(this.env.userData, DATA_DIR_NAME);
        await fs.mkdir(fb, { recursive: true });
        chosen = { root: fb, mode: 'fallback' };
      }
    }

    this.root = chosen.root;
    this.mode = chosen.mode;

    // 先迁移旧 userData 数据（必须在预建子目录之前：否则空的 user-luts 目录会让迁移误判“目标已存在”）。
    // 只复制不删除，零数据丢失风险；目标已存在则跳过。
    const mark = path.join(this.root, MIGRATE_MARK);
    this.migrated = planMigration(
      this.env.userData,
      this.root,
      await exists(mark),
      (p) => existsSync(p)
    );
    // 旧默认目录（%LOCALAPPDATA%/.../LumEditData）→ 新目录：只复制不删除，零丢失风险
    const legacyEntries = planLegacyRootMigration(
      legacyDefaultRoot(this.env),
      this.root,
      await exists(mark),
      (p) => existsSync(p)
    );
    for (const e of [...this.migrated, ...legacyEntries]) {
      try {
        await fs.cp(e.from, e.to, { recursive: true, force: false, errorOnExist: false });
      } catch (err) {
        // 单项迁移失败不阻断启动：记录在 migrated 结果里由上层日志呈现
        (e as MigrationEntry & { error?: string }).error = (err as Error).message;
      }
    }
    if (legacyEntries.length) {
      this.migrated = [...this.migrated, ...legacyEntries];
    }
    await fs.writeFile(mark, new Date().toISOString(), 'utf-8').catch(() => {});

    // 迁移完成后再确保固定子目录齐全（recursive 对已存在目录幂等）
    for (const sub of DATA_SUBDIRS) {
      await fs.mkdir(path.join(this.root, sub), { recursive: true });
    }

    return { root: this.root, mode: this.mode, migrated: this.migrated };
  }

  getRoot(): string {
    return this.root;
  }
  getMode(): DataDirMode {
    return this.mode;
  }
  dir(sub: DataSubDir): string {
    return path.join(this.root, sub);
  }

  // 兼容现有主进程的 4 类数据路径
  userLutDir(): string {
    return this.dir('user-luts');
  }
  presetsFile(): string {
    return path.join(this.root, 'presets.json');
  }
  recentFile(): string {
    return path.join(this.root, 'recent.json');
  }
  sessionFile(): string {
    return path.join(this.root, 'session.json');
  }
  pluginsDir(): string {
    return this.dir('plugins');
  }
  modelsDir(): string {
    return this.dir('models');
  }
  projectsDir(): string {
    return this.dir('projects');
  }
  cacheDir(): string {
    return this.dir('cache');
  }
  logsDir(): string {
    return this.dir('logs');
  }
  configDir(): string {
    return this.dir('config');
  }

  /**
   * 用户在设置里改数据目录：探测可写 → 写引导指针 → 把当前数据搬到新目录（rename 优先，跨盘回退复制）。
   * 调用方应提示用户重启生效。
   */
  async setCustomDir(target: string): Promise<{ ok: boolean; error?: string }> {
    const oldRoot = path.resolve(this.root);
    const resolved = path.resolve(target.trim());
    const rel = path.relative(oldRoot, resolved);
    if (resolved === oldRoot || (rel && !rel.startsWith('..') && !path.isAbsolute(rel))) {
      return { ok: false, error: '不能把数据目录设为当前目录或其子目录' };
    }
    if (!(await probeWritable(resolved))) {
      return { ok: false, error: '目标目录不可写' };
    }
    try {
      // 逐项搬迁（含 models 大目录）；目标已存在时合并
      for (const sub of DATA_SUBDIRS) {
        const from = path.join(oldRoot, sub);
        const to = path.join(target, sub);
        if (!(await exists(from))) continue;
        try {
          await fs.rename(from, to);
        } catch {
          await fs.mkdir(to, { recursive: true });
          await fs.cp(from, to, { recursive: true, force: true });
        }
      }
      for (const f of ['presets.json', 'recent.json', 'session.json', MIGRATE_MARK]) {
        const from = path.join(oldRoot, f);
        if (await exists(from)) {
          try {
            await fs.rename(from, path.join(target, f));
          } catch {
            await fs.cp(from, path.join(target, f), { force: true });
          }
        }
      }
      await this.writeBootstrap(target);
      return { ok: true };
    } catch (err) {
      return { ok: false, error: (err as Error).message };
    }
  }
}
