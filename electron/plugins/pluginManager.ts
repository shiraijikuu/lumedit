// 插件管理器（主进程，纯 Node，可无头冒烟）。
// 安全契约移植自 camera-watermark 2.0：HTTPS-only、sha256 校验（不符不落盘）、
// Zip-Slip/zip-bomb 拒绝、_staging → _bak → 原子 rename、失败回滚、semver 更新、单插件失败隔离。
import path from 'node:path';
import fs from 'node:fs/promises';
import fssync from 'node:fs';
import crypto from 'node:crypto';
import { safeExtractZip } from './zip';
import type {
  DiagnosticIssue,
  InstalledMeta,
  InstalledRecord,
  PluginManifest,
  ScannedPlugin,
  StoreManifest,
  StorePlugin,
} from '../../src/shared/pluginTypes';

const INSTALLED_META = '.installed.json';
export const MAX_PLUGIN_DOWNLOAD_BYTES = 200 * 1024 * 1024;

export class PluginError extends Error {
  constructor(public code: string, message: string) {
    super(message);
    this.name = 'PluginError';
  }
}

// ---------------- semver（容忍 v 前缀与缺段） ----------------
export function parseSemver(v: string): [number, number, number] | null {
  const m = /^v?(\d+)\.(\d+)(?:\.(\d+))?/.exec((v ?? '').trim());
  if (!m) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3] ?? 0)];
}
export function semverGt(a: string, b: string): boolean {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) return false;
  for (let i = 0; i < 3; i++) {
    if (pa[i] !== pb[i]) return pa[i] > pb[i];
  }
  return false;
}
/** version >= min（min 为空视为满足） */
export function semverSatisfiesMin(version: string, min?: string): boolean {
  if (!min) return true;
  const pv = parseSemver(version);
  const pm = parseSemver(min);
  if (!pv) return false;
  if (!pm) return true;
  for (let i = 0; i < 3; i++) {
    if (pv[i] !== pm[i]) return pv[i] > pm[i];
  }
  return true;
}

function sha256(buf: Buffer): string {
  return crypto.createHash('sha256').update(buf).digest('hex').toLowerCase();
}
function isHttps(u: string): boolean {
  try {
    return new URL(u).protocol === 'https:';
  } catch {
    return false;
  }
}

function assertSafePluginId(id: string): void {
  if (typeof id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(id)) {
    throw new PluginError('BAD_ID', '插件 id 只能包含字母、数字、点、下划线和连字符');
  }
}

async function readJsonFile<T>(p: string): Promise<T | null> {
  try {
    return JSON.parse(await fs.readFile(p, 'utf-8')) as T;
  } catch {
    return null;
  }
}

export class PluginManager {
  constructor(private pluginsDir: string) {}

  private metaPath(): string {
    return path.join(this.pluginsDir, INSTALLED_META);
  }

  async ensureDir(): Promise<void> {
    await fs.mkdir(this.pluginsDir, { recursive: true });
  }

  async readInstalledMeta(): Promise<InstalledMeta> {
    const m = await readJsonFile<InstalledMeta>(this.metaPath());
    return m ?? {};
  }
  private async writeInstalledMeta(meta: InstalledMeta): Promise<void> {
    await this.ensureDir();
    await fs.writeFile(this.metaPath(), JSON.stringify(meta, null, 2), 'utf-8');
  }

  /** 扫描插件目录，单个插件失败不影响其它（失败隔离） */
  async scan(appVersion: string): Promise<ScannedPlugin[]> {
    await this.ensureDir();
    const meta = await this.readInstalledMeta();
    let names: string[];
    try {
      names = await fs.readdir(this.pluginsDir, { withFileTypes: true }).then((ds) =>
        ds.filter((d) => d.isDirectory() && !d.name.startsWith('_')).map((d) => d.name)
      );
    } catch {
      return [];
    }

    const out: ScannedPlugin[] = [];
    for (const name of names) {
      const dir = path.join(this.pluginsDir, name);
      const mp = path.join(dir, 'manifest.json');
      const base: ScannedPlugin = {
        id: name,
        dir,
        status: 'manifest-missing',
        manifest: null,
        installed: meta[name] ?? null,
      };
      if (!fssync.existsSync(mp)) {
        out.push({ ...base, status: 'manifest-missing', error: 'manifest.json 缺失' });
        continue;
      }
      let manifest: PluginManifest | null = null;
      try {
        manifest = JSON.parse(await fs.readFile(mp, 'utf-8')) as PluginManifest;
        if (!manifest || typeof manifest.id !== 'string' || !manifest.id) {
          throw new Error('manifest.id 非法');
        }
        if (typeof manifest.version !== 'string' || !parseSemver(manifest.version)) {
          throw new Error('manifest.version 非法');
        }
      } catch (err) {
        out.push({ ...base, status: 'manifest-invalid', error: (err as Error).message });
        continue;
      }
      if (!semverSatisfiesMin(appVersion, manifest.minAppVersion)) {
        out.push({
          ...base,
          id: manifest.id,
          manifest,
          status: 'version-incompatible',
          error: `需要主程序 >= ${manifest.minAppVersion}`,
        });
        continue;
      }
      out.push({
        ...base,
        id: manifest.id,
        manifest,
        status: meta[manifest.id] ? 'ok' : 'unregistered',
      });
    }
    return out;
  }

  /** 远程清单：是否需要更新（未装由调用方据 scan 判断；同版本异 checksum 或更新版本才更新） */
  updateAvailable(installed: InstalledRecord | undefined, remote: StorePlugin): boolean {
    if (!installed) return true;
    if (semverGt(remote.version, installed.version)) return true;
    if (remote.version === installed.version) {
      return remote.checksum.trim().toLowerCase() !== installed.checksum.trim().toLowerCase();
    }
    return false;
  }

  async fetchStore(storeUrl: string, fetchImpl: typeof fetch = fetch): Promise<StoreManifest> {
    if (!isHttps(storeUrl)) throw new PluginError('BAD_URL', '商店清单地址必须是 https');
    const r = await fetchImpl(`${storeUrl}${storeUrl.includes('?') ? '&' : '?'}t=${Date.now()}`, {
      cache: 'no-store',
    });
    if (!r.ok) throw new PluginError('FETCH_FAILED', `商店清单请求失败 HTTP ${r.status}`);
    const j = (await r.json()) as StoreManifest;
    if (!j || typeof j !== 'object' || !Array.isArray(j.plugins)) {
      throw new PluginError('BAD_MANIFEST', '商店清单格式非法');
    }
    for (const p of j.plugins) {
      if (!p.id || !p.version || !isHttps(p.install_url) || !p.checksum) {
        throw new PluginError('BAD_MANIFEST', `商店条目 ${p.id ?? '?'} 字段不完整或非 https`);
      }
    }
    return j;
  }

  async downloadZip(url: string, fetchImpl: typeof fetch = fetch): Promise<Buffer> {
    if (!isHttps(url)) throw new PluginError('BAD_URL', '插件下载地址必须是 https');
    const r = await fetchImpl(url);
    if (!r.ok) throw new PluginError('FETCH_FAILED', `插件下载失败 HTTP ${r.status}`);
    const ab = await r.arrayBuffer();
    if (ab.byteLength > MAX_PLUGIN_DOWNLOAD_BYTES) {
      throw new PluginError('TOO_LARGE', `插件包超过 ${MAX_PLUGIN_DOWNLOAD_BYTES} 字节上限`);
    }
    return Buffer.from(ab);
  }

  /**
   * 原子安装：校验 checksum → 解压 staging → 校验 manifest → 旧版改名 bak → rename → 失败回滚。
   * checksum 不符直接抛错，绝不落盘插件文件。
   */
  async install(
    remote: Pick<StorePlugin, 'id' | 'version' | 'checksum'>,
    zipBuf: Buffer,
    appVersion: string
  ): Promise<{ manifest: PluginManifest; dir: string }> {
    assertSafePluginId(remote.id);
    await this.ensureDir();
    const expected = remote.checksum.trim().toLowerCase();
    if (sha256(zipBuf) !== expected) {
      throw new PluginError('CHECKSUM_MISMATCH', '插件包校验和不符，已拒绝安装');
    }

    const target = path.join(this.pluginsDir, remote.id);
    const staging = path.join(this.pluginsDir, `_staging_${remote.id}`);
    const bak = path.join(this.pluginsDir, `_bak_${remote.id}`);

    // 清掉上次失败残留
    await fs.rm(staging, { recursive: true, force: true });
    await fs.rm(bak, { recursive: true, force: true });

    let hadOld = false;
    try {
      await safeExtractZip(zipBuf, staging);

      // 定位插件根：staging/manifest.json 或 staging/<唯一顶层目录>/manifest.json
      let pluginRoot = staging;
      if (!fssync.existsSync(path.join(staging, 'manifest.json'))) {
        const tops = (await fs.readdir(staging, { withFileTypes: true })).filter((d) => d.isDirectory());
        const withManifest = tops.filter((d) =>
          fssync.existsSync(path.join(staging, d.name, 'manifest.json'))
        );
        if (withManifest.length !== 1) {
          throw new PluginError('NO_MANIFEST', '插件包内找不到唯一的 manifest.json');
        }
        pluginRoot = path.join(staging, withManifest[0].name);
      }

      const manifest = JSON.parse(
        await fs.readFile(path.join(pluginRoot, 'manifest.json'), 'utf-8')
      ) as PluginManifest;
      if (!manifest?.id || manifest.id !== remote.id) {
        throw new PluginError('ID_MISMATCH', '插件 manifest.id 与商店条目不一致');
      }
      if (!semverSatisfiesMin(appVersion, manifest.minAppVersion)) {
        throw new PluginError(
          'VERSION_INCOMPATIBLE',
          `该插件需要主程序 >= ${manifest.minAppVersion ?? '?'}`
        );
      }

      // 旧版先改名备份
      if (fssync.existsSync(target)) {
        await fs.rename(target, bak);
        hadOld = true;
      }
      try {
        await fs.rename(pluginRoot, target);
      } catch (err) {
        // rename 失败：尝试回滚旧版
        if (hadOld && fssync.existsSync(bak)) {
          await fs.rename(bak, target).catch(() => {});
        }
        throw err;
      }

      // 成功：清备份与 staging，写元信息
      await fs.rm(bak, { recursive: true, force: true }).catch(() => {});
      await fs.rm(staging, { recursive: true, force: true }).catch(() => {});
      const meta = await this.readInstalledMeta();
      const rec: InstalledRecord = {
        version: manifest.version,
        checksum: expected,
        installedAt: Date.now(),
      };
      meta[manifest.id] = rec;
      await this.writeInstalledMeta(meta);
      return { manifest, dir: target };
    } catch (err) {
      // 任何失败：清 staging；若 target 已被挪走且 bak 还在，还原
      await fs.rm(staging, { recursive: true, force: true }).catch(() => {});
      if (hadOld && !fssync.existsSync(target) && fssync.existsSync(bak)) {
        await fs.rename(bak, target).catch(() => {});
      }
      if (err instanceof PluginError) throw err;
      throw new PluginError('INSTALL_FAILED', (err as Error).message);
    }
  }

  /** 便捷：从商店条目下载并安装（checksum 在 install 内校验） */
  async installFromStore(remote: StorePlugin, appVersion: string, fetchImpl: typeof fetch = fetch) {
    const buf = await this.downloadZip(remote.install_url, fetchImpl);
    return this.install(remote, buf, appVersion);
  }

  async uninstall(id: string): Promise<void> {
    assertSafePluginId(id);
    const target = path.join(this.pluginsDir, id);
    await fs.rm(target, { recursive: true, force: true });
    const meta = await this.readInstalledMeta();
    if (meta[id]) {
      delete meta[id];
      await this.writeInstalledMeta(meta);
    }
  }

  /** 目录可写性探测 */
  async isWritable(): Promise<boolean> {
    try {
      await this.ensureDir();
      const probe = path.join(this.pluginsDir, `.probe-${crypto.randomUUID()}`);
      await fs.writeFile(probe, 'ok');
      await fs.rm(probe, { force: true });
      return true;
    } catch {
      return false;
    }
  }

  /** 诊断：返回可机读问题列表；repairable 表示能否通过重装/重下修复 */
  async diagnose(appVersion: string): Promise<DiagnosticIssue[]> {
    const issues: DiagnosticIssue[] = [];
    if (!(await this.isWritable())) {
      issues.push({ code: 'DIR_NOT_WRITABLE', id: 'plugins', message: '插件目录不可写', repairable: false });
    }
    const scanned = await this.scan(appVersion);
    const meta = await this.readInstalledMeta();
    for (const s of scanned) {
      if (s.status === 'manifest-missing')
        issues.push({ code: 'MANIFEST_MISSING', id: s.id, repairable: true, message: s.error });
      else if (s.status === 'manifest-invalid')
        issues.push({ code: 'MANIFEST_INVALID', id: s.id, repairable: true, message: s.error });
      else if (s.status === 'version-incompatible')
        issues.push({ code: 'VERSION_INCOMPATIBLE', id: s.id, repairable: false, message: s.error });
    }
    // meta 登记了但磁盘缺失
    for (const id of Object.keys(meta)) {
      if (!scanned.some((s) => s.manifest?.id === id || s.id === id)) {
        issues.push({ code: 'DIR_MISSING', id, repairable: true, message: '插件目录缺失' });
      }
    }
    return issues;
  }
}
