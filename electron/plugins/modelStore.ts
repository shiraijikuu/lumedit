// AI 模型缓存（主进程，纯 Node，可无头冒烟）。
// 策略：总容量 2GB、单文件 500MB、LRU 清理、同功能仅留最新版、30 分钟内用过不删。
// 下载：HTTPS 流式 → .part（边下边算 sha256）→ 校验通过原子 rename；失败/取消删 .part。
import path from 'node:path';
import fs from 'node:fs/promises';
import fssync from 'node:fs';
import crypto from 'node:crypto';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';
import { parseSemver } from './pluginManager';

const INDEX_FILE = 'index.json';
export const TOTAL_CAP_BYTES = 2 * 1024 * 1024 * 1024; // 2GB
export const PER_FILE_CAP_BYTES = 500 * 1024 * 1024; // 500MB
const PROTECT_MS = 30 * 60 * 1000; // 30 分钟

export interface ModelDescriptor {
  featureId: string;
  version: string;
  /** models 目录内的文件名 */
  file: string;
  /** 下载地址（新字段 sourceUrl 优先，回退旧 url） */
  sourceUrl?: string;
  url?: string;
  /** 期望 sha256（小写 hex；新字段 sha256 优先，回退旧 hash；空表示不校验） */
  sha256?: string;
  hash?: string;
  sourceType?: string;
  size?: number;
  license?: string;
  licenseUrl?: string;
  licenseFile?: string;
  verified?: boolean;
}

export interface ModelRecord extends ModelDescriptor {
  downloadedAt: number;
  lastUsed: number;
  actualSize: number;
}

export interface ModelIndex {
  version: 1;
  models: Record<string, ModelRecord>;
}

export class ModelError extends Error {
  constructor(public code: string, message: string) {
    super(message);
    this.name = 'ModelError';
  }
}

export function buildModelKey(featureId: string, version: string, hash?: string): string {
  const short = hash ? hash.trim().toLowerCase().slice(0, 8) : 'nohash';
  return `${featureId}@${version}-${short}`;
}

function isHttps(u: string): boolean {
  try {
    return new URL(u).protocol === 'https:';
  } catch {
    return false;
  }
}

function assertSafeModelFile(file: string): void {
  if (
    typeof file !== 'string' ||
    !/^[A-Za-z0-9][A-Za-z0-9._-]{0,255}$/.test(file) ||
    path.basename(file) !== file
  ) {
    throw new ModelError('BAD_FILE', '模型文件名非法，必须是 models 目录内的单一文件名');
  }
}

export class ModelStore {
  /** 内置模型清单（key → 绝对路径记录），随安装包分发、无需下载；懒加载 */
  private bundled: Map<string, ModelRecord> | null = null;

  constructor(
    private modelsDir: string,
    private bundledDir?: string,
    private maxFileBytes: number = PER_FILE_CAP_BYTES
  ) {}

  private indexPath(): string {
    return path.join(this.modelsDir, INDEX_FILE);
  }

  /** 读取内置模型 manifest（resources/ai-models/manifest.json）；缺失/损坏时静默回退为空 */
  private async loadBundled(): Promise<Map<string, ModelRecord>> {
    if (this.bundled) return this.bundled;
    const map = new Map<string, ModelRecord>();
    if (this.bundledDir) {
      try {
        const j = JSON.parse(await fs.readFile(path.join(this.bundledDir, 'manifest.json'), 'utf-8')) as {
          models?: Array<{
            key: string;
            featureId: string;
            version: string;
            file: string;
            sha256?: string;
            size?: number;
            license?: string;
            licenseFile?: string;
          }>;
        };
        for (const m of j.models ?? []) {
          const abs = path.join(this.bundledDir, m.file);
          if (m.key && fssync.existsSync(abs)) {
            map.set(m.key, {
              featureId: m.featureId,
              version: m.version,
              // 内置记录的 file 直接存绝对路径，pathFor 命中内置时原样返回
              file: abs,
              sourceType: 'builtin',
              sourceUrl: '',
              sha256: m.sha256,
              hash: m.sha256,
              size: m.size,
              license: m.license,
              licenseFile: m.licenseFile,
              verified: true,
              actualSize: m.size ?? 0,
              downloadedAt: 0,
              lastUsed: 0,
            });
          }
        }
      } catch {
        /* 无内置清单 / 目录缺失：忽略，按纯下载模式运行 */
      }
    }
    this.bundled = map;
    return map;
  }

  private async bundledRecord(key: string): Promise<ModelRecord | null> {
    const b = await this.loadBundled();
    const rec = b.get(key);
    return rec && fssync.existsSync(rec.file) ? rec : null;
  }

  async ensureDir(): Promise<void> {
    await fs.mkdir(this.modelsDir, { recursive: true });
  }

  async readIndex(): Promise<ModelIndex> {
    try {
      const j = JSON.parse(await fs.readFile(this.indexPath(), 'utf-8')) as ModelIndex;
      if (j && typeof j === 'object' && j.models) return j;
    } catch {
      /* 首次使用 */
    }
    return { version: 1, models: {} };
  }
  private async writeIndex(idx: ModelIndex): Promise<void> {
    await this.ensureDir();
    const tmp = this.indexPath() + '.tmp';
    await fs.writeFile(tmp, JSON.stringify(idx, null, 2), 'utf-8');
    await fs.rename(tmp, this.indexPath());
  }

  list(): Promise<ModelIndex> {
    return this.readIndex();
  }

  getRecord(key: string): Promise<ModelRecord | null> {
    return this.readIndex().then((i) => i.models[key] ?? null);
  }

  /** 模型文件是否可用：已下载到数据目录，或由安装包内置 */
  async isDownloaded(key: string): Promise<boolean> {
    const idx = await this.readIndex();
    const rec = idx.models[key];
    if (rec) return fssync.existsSync(path.join(this.modelsDir, rec.file));
    return (await this.bundledRecord(key)) !== null;
  }

  /** 模型字节路径：数据目录优先，回退内置资源（零拷贝，不复制进数据目录） */
  async pathFor(key: string): Promise<string | null> {
    const i = await this.readIndex();
    if (i.models[key]) return path.join(this.modelsDir, i.models[key].file);
    const b = await this.bundledRecord(key);
    return b ? b.file : null;
  }

  async touch(featureId: string): Promise<void> {
    const idx = await this.readIndex();
    let changed = false;
    for (const rec of Object.values(idx.models)) {
      if (rec.featureId === featureId) {
        rec.lastUsed = Date.now();
        changed = true;
      }
    }
    if (changed) await this.writeIndex(idx);
  }

  /** 下载并校验一个模型；onProgress(0..1)；signal 可取消 */
  async download(
    desc: ModelDescriptor,
    onProgress?: (ratio: number, received: number, total: number) => void,
    signal?: AbortSignal,
    fetchImpl: typeof fetch = fetch
  ): Promise<{ key: string; record: ModelRecord }> {
    assertSafeModelFile(desc.file);
    const url = desc.sourceUrl || desc.url;
    const expectedHash = (desc.sha256 || desc.hash || '').trim().toLowerCase();
    if (!url) throw new ModelError('NO_URL', `能力 ${desc.featureId} 未配置模型下载地址`);
    if (!isHttps(url)) throw new ModelError('BAD_URL', '模型下载地址必须是 https');
    if (desc.size && desc.size > this.maxFileBytes) {
      throw new ModelError('TOO_LARGE', `模型超过单文件 ${this.maxFileBytes} 字节上限`);
    }
    await this.ensureDir();

    const key = buildModelKey(desc.featureId, desc.version, desc.hash);
    const idx = await this.readIndex();
    const existing = idx.models[key];
    if (existing && fssync.existsSync(path.join(this.modelsDir, existing.file))) {
      existing.lastUsed = Date.now();
      await this.writeIndex(idx);
      return { key, record: existing };
    }

    // 磁盘可用空间预检（Node 18.15+ statfs；不可用则跳过）
    try {
      const stat = await fs.statfs(this.modelsDir);
      const free = Number(stat.bavail) * Number(stat.bsize);
      const need = (desc.size ?? 0) * 1.2;
      if (desc.size && free < need) {
        throw new ModelError('DISK_FULL', `磁盘空间不足（需要约 ${Math.round(need / 1048576)}MB）`);
      }
    } catch (e) {
      if (e instanceof ModelError) throw e;
    }

    const target = path.join(this.modelsDir, desc.file);
    const part = target + '.part';
    await fs.rm(part, { force: true }).catch(() => {});

    const res = await fetchImpl(url, { signal });
    if (!res.ok) throw new ModelError('FETCH_FAILED', `模型下载失败 HTTP ${res.status}`);
    const total = Number(res.headers.get('content-length')) || desc.size || 0;
    if (total > this.maxFileBytes) {
      throw new ModelError('TOO_LARGE', `模型超过单文件 ${this.maxFileBytes} 字节上限`);
    }
    if (!res.body) throw new ModelError('FETCH_FAILED', '响应没有 body');

    const hash = crypto.createHash('sha256');
    let received = 0;
    const maxFileBytes = this.maxFileBytes;
    const counter = new Transform({
      transform(chunk: Buffer, _enc, cb) {
        received += chunk.length;
        if (received > maxFileBytes) {
          cb(new ModelError('TOO_LARGE', `模型超过单文件 ${maxFileBytes} 字节上限`));
          return;
        }
        hash.update(chunk);
        if (total > 0) onProgress?.(Math.min(1, received / total), received, total);
        cb(null, chunk);
      },
    });

    try {
      await pipeline(Readable.fromWeb(res.body as never), counter, fssync.createWriteStream(part));
    } catch (err) {
      await fs.rm(part, { force: true }).catch(() => {});
      if ((err as Error).name === 'AbortError') throw new ModelError('ABORTED', '模型下载已取消');
      if (err instanceof ModelError) throw err;
      throw new ModelError('DOWNLOAD_FAILED', (err as Error).message);
    }

    const digest = hash.digest('hex').toLowerCase();
    if (expectedHash && digest !== expectedHash) {
      await fs.rm(part, { force: true }).catch(() => {});
      throw new ModelError('CHECKSUM_MISMATCH', '模型校验和不符，已删除残片');
    }

    await fs.rename(part, target);
    const st = await fs.stat(target);
    const rec: ModelRecord = {
      ...desc,
      sha256: expectedHash || digest,
      hash: expectedHash || digest,
      actualSize: st.size,
      downloadedAt: Date.now(),
      lastUsed: Date.now(),
    };
    idx.models[key] = rec;
    await this.writeIndex(idx);
    await this.enforceLru();
    return { key, record: rec };
  }

  /** LRU：超总容量时删最久未用；保护 30min 内用过的、每个功能最新版 */
  async enforceLru(now: number = Date.now()): Promise<{ removed: string[]; stillOver: boolean }> {
    const idx = await this.readIndex();
    const recs = Object.entries(idx.models);
    let total = recs.reduce((s, [, r]) => s + (r.actualSize || 0), 0);
    const removed: string[] = [];
    if (total <= TOTAL_CAP_BYTES) return { removed, stillOver: false };

    // 每个 featureId 的最新版 key（按 semver，退回 downloadedAt）
    const latestByFeature = new Map<string, string>();
    for (const [k, r] of recs) {
      const cur = latestByFeature.get(r.featureId);
      if (!cur) {
        latestByFeature.set(r.featureId, k);
      } else {
        const curR = idx.models[cur];
        const a = parseSemver(r.version);
        const b = parseSemver(curR.version);
        const newer =
          a && b
            ? a[0] !== b[0]
              ? a[0] > b[0]
              : a[1] !== b[1]
                ? a[1] > b[1]
                : a[2] > b[2]
            : r.downloadedAt > curR.downloadedAt;
        if (newer) latestByFeature.set(r.featureId, k);
      }
    }

    const protected_ = new Set<string>(latestByFeature.values());
    const candidates = recs
      .filter(([k, r]) => !protected_.has(k) && r.lastUsed + PROTECT_MS <= now)
      .sort((a, b) => a[1].lastUsed - b[1].lastUsed);

    for (const [k, r] of candidates) {
      if (total <= TOTAL_CAP_BYTES) break;
      await fs.rm(path.join(this.modelsDir, r.file), { force: true }).catch(() => {});
      delete idx.models[k];
      total -= r.actualSize || 0;
      removed.push(k);
    }
    if (removed.length) await this.writeIndex(idx);
    return { removed, stillOver: total > TOTAL_CAP_BYTES };
  }

  async removeModel(key: string): Promise<void> {
    if (await this.bundledRecord(key)) {
      throw new ModelError('BUILTIN', '内置模型随应用分发，不可删除');
    }
    const idx = await this.readIndex();
    const rec = idx.models[key];
    if (!rec) return;
    await fs.rm(path.join(this.modelsDir, rec.file), { force: true }).catch(() => {});
    delete idx.models[key];
    await this.writeIndex(idx);
  }

  async clearAll(): Promise<number> {
    const idx = await this.readIndex();
    let bytes = 0;
    for (const r of Object.values(idx.models)) {
      bytes += r.actualSize || 0;
      await fs.rm(path.join(this.modelsDir, r.file), { force: true }).catch(() => {});
    }
    await this.writeIndex({ version: 1, models: {} });
    return bytes;
  }
}

export interface DirStat {
  bytes: number;
  count: number;
}

/** 递归统计目录：字节数 + 文件数（跳过 index.json 元数据） */
async function du(dir: string): Promise<DirStat> {
  let bytes = 0;
  let count = 0;
  let entries: fssync.Dirent[];
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return { bytes: 0, count: 0 };
  }
  for (const e of entries) {
    if (e.name === INDEX_FILE) continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) {
      const sub = await du(full);
      bytes += sub.bytes;
      count += sub.count;
    } else {
      try {
        bytes += (await fs.stat(full)).size;
        count++;
      } catch {
        /* ignore */
      }
    }
  }
  return { bytes, count };
}

export interface StorageUsage {
  total: number;
  /** 数据目录本身（8 个分类 + 根目录散落文件）的占用；由 main 在并入其它来源前回填 */
  dataRoot: number;
  byDir: Record<string, DirStat>;
}

/** 统计内置 AI 模型目录（resources/ai-models）的真实磁盘占用。
 *  走真实磁盘 stat，不读 manifest：manifest 的 size 只含主文件（dataFiles 另算），
 *  且 llm/ 子目录完全不在 manifest 里，累加会严重少算（实测 896 MB vs 真实 3.0 GB）。
 *  dev 模式（无 build/ai-models）或目录不存在时返回空统计。 */
export async function collectBuiltinUsage(bundledDir: string | undefined): Promise<DirStat> {
  if (!bundledDir) return { bytes: 0, count: 0 };
  return await du(bundledDir);
}

/** Electron userData / logs 里的运行期数据。
 *  这部分**不属于数据目录**，但确实是 LumEdit 占用的磁盘——Chromium 的
 *  Cache / Code Cache / GPUCache、以及 Preferences / Local Storage 等界面状态。
 *  之前只统计数据目录，导致「缓存 / 日志 / 配置」永远显示 0 B，是个假象。 */
export async function collectAppUsage(userData: string, logsDir?: string): Promise<Record<'cache' | 'logs' | 'config', DirStat>> {
  const CACHE_PARTS = [
    'Cache',
    'Code Cache',
    'GPUCache',
    'DawnGraphiteCache',
    'DawnWebGPUCache',
    'Network',
    'blob_storage',
    'Shared Dictionary',
    'Service Worker',
  ];
  const CONFIG_PARTS = [
    'Preferences',
    'Local State',
    'DIPS',
    'DIPS-wal',
    'SharedStorage',
    'SharedStorage-wal',
    'IndexedDB',
    'Local Storage',
    'Session Storage',
    'WebStorage',
    'declarative_performance_observer.db',
    'declarative_performance_observer.db-journal',
    '.updaterId',
    'lockfile',
    'DevToolsActivePort',
  ];
  const sum = async (parts: string[]): Promise<DirStat> => {
    let bytes = 0;
    let count = 0;
    for (const p of parts) {
      const s = await du(path.join(userData, p));
      bytes += s.bytes;
      count += s.count;
    }
    return { bytes, count };
  };
  const cache = await sum(CACHE_PARTS);
  const config = await sum(CONFIG_PARTS);
  // 日志：Electron 的 logs 目录；同时兼容数据目录约定之外的 userData/logs
  let logs: DirStat = { bytes: 0, count: 0 };
  for (const d of [logsDir, path.join(userData, 'logs'), path.join(userData, 'Logs')]) {
    if (!d) continue;
    const s = await du(d);
    if (s.bytes > 0) {
      logs = s;
      break;
    }
  }
  return { cache, logs, config };
}

export async function collectUsage(dataRoot: string): Promise<StorageUsage> {
  const parts = ['models', 'plugins', 'presets', 'projects', 'cache', 'logs', 'config', 'user-luts'];
  const byDir: Record<string, DirStat> = {};
  let total = 0;
  for (const p of parts) {
    const s = await du(path.join(dataRoot, p));
    byDir[p] = s;
    total += s.bytes;
  }
  // 根目录散落文件（recent/session/presets.json 等）
  try {
    const roots = await fs.readdir(dataRoot, { withFileTypes: true });
    for (const e of roots) {
      if (e.isFile()) {
        try {
          total += (await fs.stat(path.join(dataRoot, e.name))).size;
        } catch {
          /* ignore */
        }
      }
    }
  } catch {
    /* ignore */
  }
  // dataRoot 就是此刻的 total（尚未并入内置模型与运行期数据）；main 会再回填一次
  return { total, dataRoot: total, byDir };
}
