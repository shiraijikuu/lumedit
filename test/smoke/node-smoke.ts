// 主进程 Node 无头冒烟：数据目录迁移 / ZIP 安全 / 插件原子安装与回滚 / semver / 模型下载与 LRU。
// 纯 Node（不依赖 electron），esbuild platform=node 打包后 `node node-smoke.cjs` 运行。
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import {
  DataDirManager,
  chooseDataDir,
  planMigration,
  planLegacyRootMigration,
  legacyDefaultRoot,
  DATA_SUBDIRS,
} from '../../electron/dataPaths';
import { unzip, safeExtractZip, isUnsafePath } from '../../electron/plugins/zip';
import {
  PluginManager,
  semverGt,
  semverSatisfiesMin,
  parseSemver,
} from '../../electron/plugins/pluginManager';
import { ModelStore, buildModelKey, collectUsage } from '../../electron/plugins/modelStore';
import { createFileAccessPolicy } from '../../electron/fileAccess';
import { ensureParams } from '../../src/types/EditParams';
import * as colorMatch from '../../src/core/analysis/colorMatch';
import * as detailSource from '../../src/core/image/detailSource';
import { buildGradientRamp, psBlackWhite, applyColorBalance } from '../../src/core/render/gradientRamp';
import { encodePng8, crc32 } from '../../electron/rawNative/pngEncode';
import { rawFrameCrop } from '../../src/core/image/rawFrame';
import { __aiTestUtils } from '../../electron/aiNative/nativeAi';
import {
  parsePlanText,
  dropUnrequestedActions,
  isPureColorInstruction,
} from '../../electron/aiNative/editPlanSchema';
import { parseStylePrompt } from '../../src/core/analysis/PromptStyleEngine';
import { matchUiAction } from '../../src/core/analysis/uiIntent';
import { encodeTiff } from '../../src/core/export/tiffCodec';
import { rewriteTiffExif } from '../../src/core/metadata/exifRewriter';
import { computeRawToneConvert } from '../../src/core/analysis/AutoEnhanceEngine';
import type { AnalysisResult } from '../../src/core/analysis/HistogramAnalyzer';

let passed = 0;
function ok(name: string, cond: boolean): void {
  assert.ok(cond, name);
  passed++;
  console.log('  ✓', name);
}
async function tmpRoot(label: string): Promise<string> {
  const d = await fsp.mkdtemp(path.join(os.tmpdir(), `lumedit-node-${label}-`));
  return d;
}

// ---------------- 测试用最小 ZIP 打包器（stored / deflate） ----------------
interface ZipSeed {
  name: string;
  data?: Buffer;
  method?: 0 | 8;
  externalAttr?: number;
}
function makeZip(entries: ZipSeed[]): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const e of entries) {
    const nameBuf = Buffer.from(e.name, 'utf8');
    const isDir = e.name.endsWith('/');
    let comp = Buffer.alloc(0);
    let method = 0;
    if (!isDir) {
      if (e.method === 8) {
        comp = zlib.deflateRawSync(e.data ?? Buffer.alloc(0));
        method = 8;
      } else {
        comp = e.data ?? Buffer.alloc(0);
        method = 0;
      }
    }
    const flags = 0x800;
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(flags, 6);
    lh.writeUInt16LE(method, 8);
    lh.writeUInt32LE(comp.length, 18);
    lh.writeUInt32LE(isDir ? 0 : (e.data?.length ?? 0), 22);
    lh.writeUInt16LE(nameBuf.length, 26);
    locals.push(lh, nameBuf, comp);

    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(20, 4);
    ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(flags, 8);
    ch.writeUInt16LE(method, 10);
    ch.writeUInt32LE(comp.length, 20);
    ch.writeUInt32LE(isDir ? 0 : (e.data?.length ?? 0), 24);
    ch.writeUInt16LE(nameBuf.length, 28);
    const mode = e.externalAttr ?? (isDir ? 0o40755 << 16 : 0o100644 << 16);
    ch.writeUInt32LE(mode >>> 0, 38);
    ch.writeUInt32LE(offset, 42);
    centrals.push(ch, nameBuf);
    offset += lh.length + nameBuf.length + comp.length;
  }
  const central = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(central.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, central, eocd]);
}
function sha(buf: Buffer): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}
function manifestZip(id: string, version: string, extra: Record<string, unknown> = {}): Buffer {
  const manifest = JSON.stringify({
    id,
    name: id,
    version,
    minAppVersion: '0.5.0',
    license: 'MIT',
    ...extra,
  });
  return makeZip([
    { name: `${id}/`, },
    { name: `${id}/manifest.json`, data: Buffer.from(manifest) },
    { name: `${id}/ai-worker.js`, data: Buffer.from('// worker') },
  ]);
}
function fakeFetch(buf: Buffer, opts: { aborted?: boolean; status?: number } = {}): typeof fetch {
  return (async () => {
    if (opts.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' });
    return {
      ok: (opts.status ?? 200) < 400,
      status: opts.status ?? 200,
      headers: { get: (k: string) => (k === 'content-length' ? String(buf.length) : null) },
      body: new ReadableStream({
        start(c) {
          c.enqueue(new Uint8Array(buf));
          c.close();
        },
      }),
    } as unknown as Response;
  }) as typeof fetch;
}
function fakeFetchWithoutLength(buf: Buffer): typeof fetch {
  return (async () => ({
    ok: true,
    status: 200,
    headers: { get: () => null },
    body: new ReadableStream({
      start(c) {
        c.enqueue(new Uint8Array(buf));
        c.close();
      },
    }),
  }) as unknown as Response) as typeof fetch;
}

async function main(): Promise<void> {
  // ============ 1. 数据目录选择优先级 ============
  console.log('[dataPaths] 选择优先级');
  const base = { localAppData: 'C:/local', userData: 'C:/roam', appProduct: 'LumEdit' };
  ok('portable 优先', chooseDataDir({ ...base, portableDir: 'U:/' }).root === path.join('U:/', 'LumEditData'));
  ok('custom 次之', chooseDataDir({ ...base, customDir: 'D:/mydata' }).root === 'D:/mydata');
  ok(
    '默认 LocalAppData',
    chooseDataDir(base).root === path.join('C:/local', 'LumEdit', 'LumEditData')
  );
  ok('portable 覆盖 custom', chooseDataDir({ ...base, portableDir: 'U:/', customDir: 'D:/x' }).mode === 'portable');
  ok(
    '默认跟随安装目录',
    chooseDataDir({ ...base, installDir: 'D:/Software/LumEdit' }).root ===
      path.join('D:/Software/LumEdit', 'LumEditData')
  );
  ok(
    '安装目录默认模式为 portable',
    chooseDataDir({ ...base, installDir: 'D:/Software/LumEdit' }).mode === 'portable'
  );
  ok('有 installDir 时不再落 C 盘', !chooseDataDir({ ...base, installDir: 'D:/Software/LumEdit' }).root.startsWith('C:'));
  ok('custom 仍优先于安装目录', chooseDataDir({ ...base, installDir: 'D:/Software/LumEdit', customDir: 'E:/mine' }).root === 'E:/mine');

  // ============ 1b. 旧默认目录整目录迁移计划 ============
  console.log('[dataPaths] 旧默认目录迁移');
  ok(
    '旧默认位置公式',
    legacyDefaultRoot(base) === path.join('C:/local', 'LumEdit', 'LumEditData')
  );
  {
    const oldRoot = '/old';
    const newRoot = '/new';
    // 只认旧目录存在、新目录缺失的项（Windows 下 path.join 出反斜杠，统一成正斜杠比较）
    const norm = (p: string) => p.replace(/\\/g, '/');
    const ex = (p: string) => norm(p).startsWith(oldRoot);
    const p1 = planLegacyRootMigration(oldRoot, newRoot, false, ex);
    ok('列出全部子目录+散落文件', p1.length === DATA_SUBDIRS.length + 3);
    ok('已迁移后为空', planLegacyRootMigration(oldRoot, newRoot, true, ex).length === 0);
    ok('新旧同路径不迁移', planLegacyRootMigration(oldRoot, oldRoot, false, ex).length === 0);
  }

  // ============ 2. 迁移计划纯逻辑 ============
  console.log('[dataPaths] 迁移计划');
  const exist = (p: string) => p.includes('legacy') && !p.includes('new');
  const plan = planMigration('legacy', 'new', false, exist);
  ok('列出旧存在新缺失项', plan.length === 4);
  ok('已迁移标记后为空', planMigration('legacy', 'new', true, exist).length === 0);

  // ============ 3. DataDirManager 端到端 ============
  console.log('[dataPaths] 端到端');
  {
    const tmp = await tmpRoot('data');
    const roaming = path.join(tmp, 'roaming');
    const local = path.join(tmp, 'local');
    await fsp.mkdir(roaming, { recursive: true });
    // 旧数据
    await fsp.mkdir(path.join(roaming, 'user-luts'), { recursive: true });
    await fsp.writeFile(path.join(roaming, 'user-luts', 'index.json'), '[{"id":"x"}]');
    await fsp.writeFile(path.join(roaming, 'recent.json'), '[]');
    await fsp.writeFile(path.join(roaming, 'presets.json'), '[]');

    const mgr = new DataDirManager({ localAppData: local, userData: roaming, appProduct: 'LumEdit' });
    const info = await mgr.init();
    ok('默认模式', info.mode === 'default');
    ok('根在 LocalAppData', info.root === path.join(local, 'LumEdit', 'LumEditData'));
    ok('迁移 3 项（无 session）', info.migrated.length === 3);
    for (const sub of ['plugins', 'models', 'presets', 'projects', 'logs', 'cache', 'config', 'user-luts']) {
      ok(`子目录 ${sub}`, fs.existsSync(path.join(info.root, sub)));
    }
    ok('user-luts 内容已复制', fs.existsSync(path.join(info.root, 'user-luts', 'index.json')));
    ok('旧文件保留（零删除）', fs.existsSync(path.join(roaming, 'recent.json')));

    // 幂等：第二次 init 不再迁移、不覆盖
    const info2 = await mgr.init();
    ok('二次 init 幂等无迁移', info2.migrated.length === 0);

    // 自定义目录搬迁
    const custom = path.join(tmp, 'custom');
    const r = await mgr.setCustomDir(custom);
    ok('setCustomDir 成功', r.ok === true);
    const boot = JSON.parse(await fsp.readFile(path.join(roaming, 'data-dir.json'), 'utf-8'));
    ok('引导指针已写', boot.dir === custom);
    const mgr2 = new DataDirManager({ localAppData: local, userData: roaming, appProduct: 'LumEdit' });
    const info3 = await mgr2.init();
    ok('重启后走 custom', info3.mode === 'custom' && info3.root === custom);
    ok('custom 中保留 user-luts', fs.existsSync(path.join(custom, 'user-luts', 'index.json')));

    // 拒绝嵌套目录
    const nested = await mgr2.setCustomDir(path.join(custom, 'sub'));
    ok('拒绝设为子目录', nested.ok === false);
  }
  {
    // 便携模式
    const tmp = await tmpRoot('portable');
    const usb = path.join(tmp, 'usb');
    await fsp.mkdir(usb, { recursive: true });
    const mgr = new DataDirManager({
      portableDir: usb,
      localAppData: path.join(tmp, 'local'),
      userData: path.join(tmp, 'roam'),
    });
    const info = await mgr.init();
    ok('便携模式跟 exe 走', info.mode === 'portable' && info.root === path.join(usb, 'LumEditData'));
  }
  {
    // 默认目录不可写（localAppData 指向一个文件）且用户取消 → 兜底 userData
    const tmp = await tmpRoot('fallback');
    const roaming = path.join(tmp, 'roam');
    const blocker = path.join(tmp, 'afile');
    await fsp.writeFile(blocker, 'x');
    const mgr = new DataDirManager({
      localAppData: blocker, // join 后 mkdir 必失败
      userData: roaming,
      pickCustomDir: async () => null,
    });
    const info = await mgr.init();
    ok('不可写且取消 → fallback', info.mode === 'fallback' && info.root === path.join(roaming, 'LumEditData'));
  }

  // ============ 4. ZIP 解析与安全 ============
  console.log('[zip] 解析 / 安全');
  {
    const zip = makeZip([
      { name: 'pkg/' },
      { name: 'pkg/a.txt', data: Buffer.from('hello-stored') },
      { name: 'pkg/b.txt', data: Buffer.from('hello-deflate'.repeat(50)), method: 8 },
    ]);
    const entries = unzip(zip);
    ok('解析 3 条目', entries.length === 3);
    const a = entries.find((e) => e.name === 'pkg/a.txt')!;
    const b = entries.find((e) => e.name === 'pkg/b.txt')!;
    ok('stored 内容正确', a.data.toString() === 'hello-stored');
    ok('deflate 内容正确', b.data.toString() === 'hello-deflate'.repeat(50));

    const dest = path.join(await tmpRoot('zip'), 'out');
    const written = await safeExtractZip(zip, dest);
    ok('安全解包落盘', written.length === 2 && fs.existsSync(path.join(dest, 'pkg', 'a.txt')));
  }
  {
    for (const bad of ['../evil.txt', 'a/../../evil.txt', '/abs/x.txt', 'C:/evil.txt', 'C:\\evil.txt']) {
      ok(`拒绝 Zip-Slip ${bad}`, isUnsafePath(bad, 'D:/dest') === true);
    }
    const dest = path.join(await tmpRoot('zipslip'), 'out');
    const evil = makeZip([{ name: '../evil.txt', data: Buffer.from('x') }]);
    await assert.rejects(() => safeExtractZip(evil, dest), /Zip-Slip/);
    ok('Zip-Slip 未落盘', !fs.existsSync(path.join(path.dirname(dest), 'evil.txt')));

    // 符号链接拒绝
    const sym = makeZip([{ name: 'link', data: Buffer.from('../x'), externalAttr: (0o120777 << 16) >>> 0 }]);
    await assert.rejects(() => safeExtractZip(sym, dest), /符号链接/);

    // zip bomb（极小上限）
    const bomb = makeZip([{ name: 'big.bin', data: Buffer.alloc(1024 * 100) }]);
    await assert.rejects(() => safeExtractZip(bomb, dest, { maxTotalBytes: 1024 }), /上限/);

    // 中央目录已经声明超限时，必须在 inflate 前拒绝，不能先把内容展开到内存。
    const declaredBomb = makeZip([{ name: 'declared.bin', data: Buffer.from('tiny'), method: 8 }]);
    const eocd = declaredBomb.length - 22;
    const centralOffset = declaredBomb.readUInt32LE(eocd + 16);
    declaredBomb.writeUInt32LE(10 * 1024, centralOffset + 24);
    await assert.rejects(() => safeExtractZip(declaredBomb, dest, { maxTotalBytes: 1024 }), /上限/);
  }

  // ============ 5. 插件管理器 ============
  console.log('[plugin] semver / 安装 / 回滚 / 扫描');
  ok('parseSemver', JSON.stringify(parseSemver('v1.2.3')) === '[1,2,3]');
  ok('semverGt', semverGt('1.1.0', '1.0.9') && !semverGt('1.0.0', '1.0.0'));
  ok('satisfiesMin 空', semverSatisfiesMin('0.5.0'));
  ok('satisfiesMin 满足', semverSatisfiesMin('0.6.0', '0.5.0') && !semverSatisfiesMin('0.4.0', '0.5.0'));
  {
    const pluginsDir = path.join(await tmpRoot('plugin'), 'plugins');
    const pm = new PluginManager(pluginsDir);
    const appVersion = '0.5.0';

    // 正常安装（zip 带一层顶层目录）
    const buf = manifestZip('lumedit-ai', '1.0.0');
    const remote = {
      id: 'lumedit-ai',
      name: 'AI',
      version: '1.0.0',
      install_url: 'https://example.com/a.zip',
      checksum: sha(buf),
    };
    const r = await pm.install(remote, buf, appVersion);
    ok('安装成功', r.manifest.id === 'lumedit-ai');
    ok('manifest 落盘', fs.existsSync(path.join(pluginsDir, 'lumedit-ai', 'manifest.json')));
    const meta = JSON.parse(await fsp.readFile(path.join(pluginsDir, '.installed.json'), 'utf-8'));
    ok('installed 元信息', meta['lumedit-ai'].version === '1.0.0');
    ok('无 staging/bak 残留', !fs.existsSync(path.join(pluginsDir, '_staging_lumedit-ai')) && !fs.existsSync(path.join(pluginsDir, '_bak_lumedit-ai')));

    // checksum 不符拒绝
    const bad = await pm
      .install({ ...remote, checksum: 'deadbeef' }, buf, appVersion)
      .then(() => 'SHOULD_FAIL')
      .catch((e) => e.code);
    ok('checksum 不符拒绝', bad === 'CHECKSUM_MISMATCH');
    ok('checksum 失败不破坏已装', fs.existsSync(path.join(pluginsDir, 'lumedit-ai', 'manifest.json')));

    // 更新判定
    ok('未装需更新', pm.updateAvailable(undefined, remote));
    ok('同版本同 checksum 不更新', pm.updateAvailable(meta['lumedit-ai'], remote) === false);
    ok('同版本异 checksum 更新', pm.updateAvailable(meta['lumedit-ai'], { ...remote, checksum: 'abc' }) === true);
    ok('更新版本更新', pm.updateAvailable(meta['lumedit-ai'], { ...remote, version: '1.1.0' }) === true);
    ok('旧版本不更新', pm.updateAvailable(meta['lumedit-ai'], { ...remote, version: '0.9.0' }) === false);

    // 升级失败回滚：v2 包内无 manifest
    const broken = makeZip([{ name: 'wrong/', }, { name: 'wrong/x.txt', data: Buffer.from('x') }]);
    const code = await pm
      .install({ ...remote, version: '2.0.0', checksum: sha(broken) }, broken, appVersion)
      .then(() => 'SHOULD_FAIL')
      .catch((e) => e.code);
    ok('坏包安装失败', code === 'NO_MANIFEST');
    const stillV1 = JSON.parse(
      await fsp.readFile(path.join(pluginsDir, 'lumedit-ai', 'manifest.json'), 'utf-8')
    );
    ok('失败后旧版回滚仍在', stillV1.version === '1.0.0');
    ok('回滚后无 bak 残留', !fs.existsSync(path.join(pluginsDir, '_bak_lumedit-ai')));

    // 升级成功
    const v2 = manifestZip('lumedit-ai', '1.1.0');
    await pm.install({ ...remote, version: '1.1.0', checksum: sha(v2) }, v2, appVersion);
    const upgraded = JSON.parse(
      await fsp.readFile(path.join(pluginsDir, 'lumedit-ai', 'manifest.json'), 'utf-8')
    );
    ok('升级到 1.1.0', upgraded.version === '1.1.0');

    // 扫描：ok / 版本不兼容 / manifest 缺失
    await fsp.mkdir(path.join(pluginsDir, 'ghost'), { recursive: true });
    // 模拟“旧版主程序装过、升级后 minAppVersion 不再满足”：直接落盘 manifest（不走 install）
    {
      const nd = path.join(pluginsDir, 'needs-new');
      await fsp.mkdir(nd, { recursive: true });
      await fsp.writeFile(
        path.join(nd, 'manifest.json'),
        JSON.stringify({ id: 'needs-new', name: 'n', version: '1.0.0', minAppVersion: '9.0.0' })
      );
    }
    const scanned = await pm.scan(appVersion);
    const byId = Object.fromEntries(scanned.map((s) => [s.manifest?.id ?? s.id, s.status]));
    ok('扫描 ok', byId['lumedit-ai'] === 'ok');
    ok('扫描版本不兼容', byId['needs-new'] === 'version-incompatible');
    ok('扫描 manifest 缺失', byId['ghost'] === 'manifest-missing');

    const issues = await pm.diagnose(appVersion);
    ok('诊断含 MANIFEST_MISSING', issues.some((i) => i.code === 'MANIFEST_MISSING' && i.id === 'ghost'));
    ok('诊断含 VERSION_INCOMPATIBLE', issues.some((i) => i.code === 'VERSION_INCOMPATIBLE'));

    // 卸载
    await pm.uninstall('lumedit-ai');
    ok('卸载删目录', !fs.existsSync(path.join(pluginsDir, 'lumedit-ai')));
    const meta2 = JSON.parse(await fsp.readFile(path.join(pluginsDir, '.installed.json'), 'utf-8'));
    ok('卸载清 meta', !meta2['lumedit-ai']);

    // IPC 输入不能逃逸 pluginsDir；即使传入 .. 也不能删除相邻资料。
    const sentinel = path.join(path.dirname(pluginsDir), 'keep.txt');
    await fsp.writeFile(sentinel, 'keep');
    await assert.rejects(
      () => pm.uninstall('..'),
      (err: unknown) => (err as { code?: string }).code === 'BAD_ID'
    );
    ok('非法插件 id 不会越界删除', fs.existsSync(sentinel));

    // fetchStore：非 https 拒绝；合法清单通过（注入 fetch）
    await assert.rejects(() => pm.fetchStore('http://example.com/plugins.json'), /https/);
    const store = { schema_version: 1, plugins: [remote] };
    const goodFetch = (async () => ({ ok: true, status: 200, json: async () => store }) as unknown as Response) as typeof fetch;
    const got = await pm.fetchStore('https://example.com/plugins.json', goodFetch);
    ok('拉取商店清单', got.plugins.length === 1);
    const badStoreFetch = (async () => ({ ok: true, status: 200, json: async () => ({ nope: true }) }) as unknown as Response) as typeof fetch;
    await assert.rejects(() => pm.fetchStore('https://example.com/p.json', badStoreFetch), /格式非法/);
  }

  // ============ 6. 模型缓存 ============
  console.log('[model] 下载 / 校验 / LRU');
  {
    const modelsDir = path.join(await tmpRoot('model'), 'models');
    const ms = new ModelStore(modelsDir);
    const payload = Buffer.from('model-bytes-0123456789'.repeat(100));
    const desc = {
      featureId: 'masking',
      version: '1.0.0',
      hash: sha(payload),
      file: 'masking.bin',
      url: 'https://example.com/m.bin',
      size: payload.length,
    };
    let lastRatio = 0;
    const { key, record } = await ms.download(desc, (r) => (lastRatio = r), undefined, fakeFetch(payload));
    ok('下载完成 key', key === buildModelKey('masking', '1.0.0', desc.hash));
    ok('进度到 1', lastRatio >= 1);
    ok('文件落盘', fs.existsSync(path.join(modelsDir, 'masking.bin')));
    ok('index 记录大小', record.actualSize === payload.length);
    ok('isDownloaded', await ms.isDownloaded(key));
    const pf = await ms.pathFor(key);
    ok('pathFor 非空', !!pf && pf.endsWith('masking.bin'));
    // 幂等：再次下载不重复
    const again = await ms.download(desc, undefined, undefined, fakeFetch(payload));
    ok('重复下载幂等', again.key === key);

    // checksum 错（独立 version 制造新 key，避免命中上面的幂等缓存）
    const corrupt = Buffer.from('different');
    await assert.rejects(
      () => ms.download({ ...desc, version: '9.9.9', file: 'c.bin' }, undefined, undefined, fakeFetch(corrupt)),
      /CHECKSUM|MISMATCH|校验/
    );
    ok('校验失败无残片', !fs.existsSync(path.join(modelsDir, 'c.bin')) && !fs.existsSync(path.join(modelsDir, 'c.bin.part')));

    // 非 https
    await assert.rejects(() => ms.download({ ...desc, file: 'd.bin', url: 'http://e.com/d' }), /https/);

    // IPC 描述中的文件名不能逃逸 modelsDir。
    const outsideModel = path.join(path.dirname(modelsDir), 'outside.bin');
    await assert.rejects(
      () => ms.download({ ...desc, version: '7.7.7', file: '../outside.bin' }, undefined, undefined, fakeFetch(payload)),
      (err: unknown) => (err as { code?: string }).code === 'BAD_FILE'
    );
    ok('非法模型文件名不会越界写入', !fs.existsSync(outsideModel));

    // 单文件上限
    await assert.rejects(
      () => ms.download({ ...desc, file: 'e.bin', size: 600 * 1024 * 1024 }),
      /上限/
    );

    // 取消（独立 version 制造新 key，避免命中幂等缓存）
    const ac = new AbortController();
    ac.abort();
    await assert.rejects(
      () => ms.download({ ...desc, version: '8.8.8', file: 'f.bin' }, undefined, ac.signal, fakeFetch(payload, { aborted: true })),
      /abort|取消|ABORTED/i
    );
    ok('取消无残片', !fs.existsSync(path.join(modelsDir, 'f.bin.part')));

    // 没有 Content-Length 的 chunked 响应也必须按实际接收字节中止。
    const TinyCapStore = ModelStore as unknown as new (dir: string, bundled?: string, maxBytes?: number) => ModelStore;
    const tiny = new TinyCapStore(path.join(await tmpRoot('model-cap'), 'models'), undefined, 16);
    await assert.rejects(
      () => tiny.download(
        { featureId: 'cap', version: '1.0.0', file: 'cap.bin', url: 'https://example.com/cap.bin' },
        undefined,
        undefined,
        fakeFetchWithoutLength(Buffer.alloc(32))
      ),
      /上限|TOO_LARGE/
    );

    // 删除 / 清空
    await ms.removeModel(key);
    ok('removeModel', !(await ms.isDownloaded(key)));
    await ms.download(desc, undefined, undefined, fakeFetch(payload));
    const cleared = await ms.clearAll();
    ok('clearAll 回收字节', cleared >= payload.length);
  }

  // ============ 6b. 文件授权 / 参数迁移 ============
  console.log('[policy/params] XMP sidecar / Levels 通道');
  {
    const policy = createFileAccessPolicy();
    policy.grantRead('E:\\photos\\a.jpg');
    ok('已授权照片可读取同名 XMP sidecar', policy.isReadAllowed('E:\\photos\\a.xmp'));
    ok('不会授权不同文件名的 XMP', !policy.isReadAllowed('E:\\photos\\b.xmp'));

    const p = ensureParams({
      levels: {
        enabled: true,
        inputBlack: 5,
        inputWhite: 250,
        gamma: 1.1,
        outputBlack: 2,
        outputWhite: 252,
        channel: 'red',
        red: { inputBlack: 10, inputWhite: 240, gamma: 0.9, outputBlack: 3, outputWhite: 245 },
      } as never,
    });
    ok('Levels 保留当前通道', (p.levels as unknown as { channel?: string }).channel === 'red');
    ok(
      'Levels 保留红通道参数',
      (p.levels as unknown as { red?: { inputBlack?: number } }).red?.inputBlack === 10
    );
  }
  {
    // LRU：伪造大模型记录（文件为占位，actualSize 伪造触发容量）
    const root = await tmpRoot('lru');
    const modelsDir = path.join(root, 'models');
    await fsp.mkdir(modelsDir, { recursive: true });
    const GB = 1024 * 1024 * 1024;
    const now = Date.now();
    const seed = [
      { featureId: 'A', version: '1.0.0', file: 'a1.bin', lastUsed: now - 10 * 864e5, actualSize: 0.8 * GB },
      { featureId: 'A', version: '2.0.0', file: 'a2.bin', lastUsed: now - 10 * 864e5, actualSize: 0.8 * GB },
      { featureId: 'B', version: '1.0.0', file: 'b1.bin', lastUsed: now - 10 * 864e5, actualSize: 0.8 * GB },
      { featureId: 'F', version: '1.0.0', file: 'f1.bin', lastUsed: now - 10 * 60e3, actualSize: 0.8 * GB },
      { featureId: 'F', version: '2.0.0', file: 'f2.bin', lastUsed: now - 10 * 60e3, actualSize: 0.8 * GB },
    ];
    const models: Record<string, unknown> = {};
    for (const s of seed) {
      await fsp.writeFile(path.join(modelsDir, s.file), Buffer.alloc(8));
      models[buildModelKey(s.featureId, s.version, 'h' + s.file)] = {
        ...s,
        hash: 'h' + s.file,
        downloadedAt: now - 20 * 864e5,
      };
    }
    await fsp.writeFile(path.join(modelsDir, 'index.json'), JSON.stringify({ version: 1, models }));
    const ms = new ModelStore(modelsDir);
    const res = await ms.enforceLru(now);
    ok('LRU 删除旧非最新 A v1', res.removed.some((k) => k.startsWith('A@1.0.0')));
    ok('LRU 保留 A 最新版', fs.existsSync(path.join(modelsDir, 'a2.bin')));
    ok('LRU 保留 B 唯一(最新)版', fs.existsSync(path.join(modelsDir, 'b1.bin')));
    ok('LRU 保护 30min 内 F v1', fs.existsSync(path.join(modelsDir, 'f1.bin')));
    ok('LRU 全保护后仍超限 stillOver', res.stillOver === true);
  }
  {
    // 占用统计
    const root = await tmpRoot('usage');
    await fsp.mkdir(path.join(root, 'models'), { recursive: true });
    await fsp.writeFile(path.join(root, 'models', 'x.bin'), Buffer.alloc(2048));
    const usage = await collectUsage(root);
    ok('占用统计 models ≥ 2048', (usage.byDir.models?.bytes ?? 0) >= 2048 && usage.total >= 2048);
  }

  // ============ 7. 生成式移除几何纯函数（膨胀 / 高斯羽化 / 连通域） ============
  console.log('[inpaint geometry] 膨胀 / 高斯羽化 / 连通域');
  {
    const dilate = __aiTestUtils.dilateMaskU8;
    const gauss = __aiTestUtils.gaussianBlurMaskU8;
    const label = __aiTestUtils.labelComponents;
    // 单点 r=1 膨胀为 3×3
    {
      const m = new Uint8Array(5 * 5);
      m[2 * 5 + 2] = 255;
      const d = dilate(m, 5, 5, 1);
      let n = 0;
      for (const v of d) if (v) n++;
      ok('膨胀 r=1：单点→9 像素（实际 ' + n + '）', n === 9);
      ok(
        '膨胀覆盖中心 3×3 且不外溢',
        d[1 * 5 + 1] === 255 && d[3 * 5 + 3] === 255 && d[0] === 0
      );
    }
    // r=0 原样返回
    {
      const m = new Uint8Array(4 * 4);
      m[5] = 255;
      const d = dilate(m, 4, 4, 0);
      ok('膨胀 r=0：原样', d[5] === 255 && d[6] === 0);
    }
    // 膨胀可填补笔画缝隙：间隔 1px 的两段在 r=1 后连通
    {
      const W = 7;
      const m = new Uint8Array(W * 3);
      m[1 * W + 1] = 255;
      m[1 * W + 3] = 255; // 与左点隔 1 像素
      ok('膨胀前两点不连通（域数 ' + label(m, W, 3).count + '）', label(m, W, 3).count === 2);
      const d = dilate(m, W, 3, 1);
      ok('膨胀 r=1 后缝隙合并为单域（域数 ' + label(d, W, 3).count + '）', label(d, W, 3).count === 1);
    }
    // 高斯羽化：峰值下降、能量扩散、左右对称、值域合法
    {
      const m = new Uint8Array(17 * 17);
      m[8 * 17 + 8] = 255;
      const g = gauss(m, 17, 17, 3);
      ok('高斯峰值<255 且中心仍最亮', g[8 * 17 + 8] < 255 && g[8 * 17 + 8] > g[8 * 17 + 7]);
      ok('高斯左右对称（差 ' + Math.abs(g[8 * 17 + 6] - g[8 * 17 + 10]) + '）', Math.abs(g[8 * 17 + 6] - g[8 * 17 + 10]) <= 1);
      ok('高斯扩散到邻近像素', g[8 * 17 + 5] > 0);
      ok('高斯值域 0..255', g.every((v) => v >= 0 && v <= 255));
    }
    // 连通域：两个分离 2×2 方块 → 2 域，面积/bbox 正确
    {
      const W = 10;
      const H = 8;
      const m = new Uint8Array(W * H);
      for (let y = 1; y <= 2; y++) for (let x = 1; x <= 2; x++) m[y * W + x] = 255;
      for (let y = 5; y <= 6; y++) for (let x = 7; x <= 8; x++) m[y * W + x] = 255;
      const c = label(m, W, H);
      ok('连通域数量=2（实际 ' + c.count + '）', c.count === 2);
      ok('两域面积均为 4（实际 ' + c.areas[1] + ',' + c.areas[2] + '）', c.areas[1] === 4 && c.areas[2] === 4);
      const b1 = JSON.stringify([...c.boxes[1]]);
      const b2 = JSON.stringify([...c.boxes[2]]);
      const matched =
        (b1 === '[1,1,2,2]' && b2 === '[7,5,8,6]') || (b2 === '[1,1,2,2]' && b1 === '[7,5,8,6]');
      ok('连通域 bbox 正确（' + b1 + ' ' + b2 + '）', matched);
    }
    // 8 邻域：对角相接像素属于同一域
    {
      const W = 5;
      const m = new Uint8Array(W * 5);
      m[2 * W + 2] = 255;
      m[3 * W + 3] = 255;
      const c = label(m, W, 5);
      ok('8 邻域对角连通（域数 ' + c.count + '，面积 ' + c.areas[1] + '）', c.count === 1 && c.areas[1] === 2);
    }
  }

  // ============ 8. 参考图追色（Lab 色彩迁移 → 3D LUT） ============
  console.log('[color match] Lab 往返 / 追色 LUT / 串联');
  {
    const { rgbToLab, labToRgb, buildColorMatchLut, chainLuts, sampleLut } = colorMatch;
    // Lab 往返：中性灰与饱和色都应回到原值（色域内 1 级误差内）
    {
      let worst = 0;
      for (const c of [[0, 0, 0], [128, 128, 128], [255, 255, 255], [200, 60, 40], [30, 120, 210]]) {
        const lab = rgbToLab(c[0], c[1], c[2]);
        const back = labToRgb(lab[0], lab[1], lab[2]);
        worst = Math.max(worst, Math.abs(back[0] - c[0]), Math.abs(back[1] - c[1]), Math.abs(back[2] - c[2]));
      }
      ok('Lab 往返误差 ≤ 1（实际 ' + worst.toFixed(2) + '）', worst <= 1);
    }
    // 恒等：强度 0 时 LUT 不改动任何颜色
    {
      const stats = { mean: [50, 0, 0] as [number, number, number], std: [20, 10, 10] as [number, number, number], count: 100 };
      const lut = buildColorMatchLut(stats, stats, 0, 17);
      let worst = 0;
      for (let i = 0; i < lut.data.length; i += 3) {
        const idx = i / 3;
        const r = (idx % 17) * (255 / 16);
        const g = (Math.floor(idx / 17) % 17) * (255 / 16);
        const b = Math.floor(idx / (17 * 17)) * (255 / 16);
        worst = Math.max(worst, Math.abs(lut.data[i] - r), Math.abs(lut.data[i + 1] - g), Math.abs(lut.data[i + 2] - b));
      }
      ok('强度 0 = 恒等 LUT（最大偏差 ' + worst.toFixed(2) + '）', worst <= 1);
    }
    // 迁移方向：当前图偏暗偏冷，参考图偏亮偏暖 → 输出应变亮、变红、变黄
    {
      const src = { mean: [40, -5, -10] as [number, number, number], std: [12, 6, 6] as [number, number, number], count: 100 };
      const ref = { mean: [65, 8, 18] as [number, number, number], std: [18, 10, 12] as [number, number, number], count: 100 };
      const lut = buildColorMatchLut(src, ref, 1, 17);
      const mid = sampleLut(lut, 128, 128, 128);
      ok('追色后中灰变亮（L 上升，' + mid[0].toFixed(0) + '）', mid[0] > 128);
      ok('追色后偏暖（R>B，' + mid[0].toFixed(0) + '/' + mid[2].toFixed(0) + '）', mid[0] > mid[2]);
      ok('输出仍在色域内（≤255）', mid[0] <= 255 && mid[1] <= 255 && mid[2] <= 255);
    }
    // 串联：先追色再套一层恒等 LUT，结果应与只追色一致（容差 1）
    {
      const src = { mean: [40, 0, 0] as [number, number, number], std: [12, 6, 6] as [number, number, number], count: 100 };
      const ref = { mean: [70, 5, 10] as [number, number, number], std: [16, 8, 8] as [number, number, number], count: 100 };
      const match = buildColorMatchLut(src, ref, 1, 17);
      const size = 17;
      const ident = new Uint8ClampedArray(size * size * size * 3);
      let o = 0;
      for (let b = 0; b < size; b++)
        for (let g = 0; g < size; g++)
          for (let r = 0; r < size; r++) {
            ident[o++] = (r * 255) / (size - 1);
            ident[o++] = (g * 255) / (size - 1);
            ident[o++] = (b * 255) / (size - 1);
          }
      const chained = chainLuts(match, { size, data: ident });
      let worst = 0;
      for (let i = 0; i < match.data.length; i++) {
        worst = Math.max(worst, Math.abs(chained.data[i] - match.data[i]));
      }
      ok('串联恒等 LUT 结果不变（偏差 ' + worst.toFixed(2) + '）', worst <= 1);
      ok('串联后尺寸一致', chained.size === size && chained.data.length === match.data.length);
    }
  }

  // ============ 9. 图片端到端：追色是否真的把画面推向参考图 ============
  // 使用入库的确定性宽色域 JPEG fixture（由 test/fixtures/color-match/generate.mjs
  // 生成），避免 CI 依赖仓外照片或开发者本机目录；仍经过真实 JPEG 解码、LUT 逐像素
  // 处理和统计复测，而不是只验证纯函数。
  console.log('[color match] 图片 fixture 端到端（sharp 解码 → 追色 → 复测）');
  {
    const sharp = (await import('sharp')).default;
    const root = path.resolve(__dirname, '../fixtures/color-match');
    const srcFile = path.join(root, 'before.jpg');
    const refFile = path.join(root, 'after.jpg');
    const hasFixture = fs.existsSync(srcFile) && fs.existsSync(refFile);
    ok('找到追色 fixture（before/after.jpg）', hasFixture);
    if (hasFixture) {
      const read = async (p: string): Promise<Uint8ClampedArray> => {
        const { data, info } = await sharp(p).resize(160, 160, { fit: 'inside' }).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
        void info;
        return new Uint8ClampedArray(data);
      };
      const srcPx = await read(srcFile);
      const refPx = await read(refFile);
      const { labStatsFromPixels, buildColorMatchLut, sampleLut } = colorMatch;
      const srcStats = labStatsFromPixels(srcPx);
      const refStats = labStatsFromPixels(refPx);
      ok('fixture 统计到足够像素（' + srcStats.count + '/' + refStats.count + '）', srcStats.count > 1000 && refStats.count > 1000);

      const lut = buildColorMatchLut(srcStats, refStats, 1, 33);
      // 把 LUT 逐像素打到原图上
      const out = new Uint8ClampedArray(srcPx.length);
      let bad = 0;
      for (let i = 0; i < srcPx.length; i += 4) {
        const c = sampleLut(lut, srcPx[i], srcPx[i + 1], srcPx[i + 2]);
        if (!Number.isFinite(c[0]) || !Number.isFinite(c[1]) || !Number.isFinite(c[2])) bad++;
        out[i] = c[0];
        out[i + 1] = c[1];
        out[i + 2] = c[2];
        out[i + 3] = 255;
      }
      ok('逐像素无 NaN / Infinity（异常 ' + bad + '）', bad === 0);
      const outStats = labStatsFromPixels(out);

      // 关键断言：追色后与参考图的距离必须显著小于追色前
      const dist = (a: { mean: number[]; std: number[] }, b: { mean: number[]; std: number[] }): number => {
        let d = 0;
        for (let c = 0; c < 3; c++) {
          d += Math.abs(a.mean[c] - b.mean[c]) + Math.abs(a.std[c] - b.std[c]);
        }
        return d;
      };
      const before = dist(srcStats as unknown as { mean: number[]; std: number[] }, refStats as unknown as { mean: number[]; std: number[] });
      const after = dist(outStats as unknown as { mean: number[]; std: number[] }, refStats as unknown as { mean: number[]; std: number[] });
      ok(
        '追色后更接近参考图（' + before.toFixed(1) + ' → ' + after.toFixed(1) + '）',
        after < before * 0.75 && after > 0
      );
      // 不能为了对齐把画面推爆：输出平均亮度不得偏离参考图 12 个 Lab 单位以上
      const dl = Math.abs(outStats.mean[0] - refStats.mean[0]);
      ok('输出亮度不溢出（ΔL=' + dl.toFixed(1) + '）', dl <= 12);
      // 输出必须仍是合法 8bit 像素
      let clipped = 0;
      for (let i = 0; i < out.length; i += 4) {
        if (out[i] === 255 && out[i + 1] === 255 && out[i + 2] === 255) clipped++;
      }
      ok('纯白像素占比 < 15%（实际 ' + ((clipped / (out.length / 4)) * 100).toFixed(1) + '%）', clipped / (out.length / 4) < 0.15);
    }
  }

  // ============ 10. 按需高清分级档位（放大清晰度） ============
  console.log('[detail levels] 分级档位与像素预算');
  {
    const { configureDetailSource, detailMaxEdge, detailLevels, pickDetailLevel } = detailSource;
    const metaLike = (w: number, h: number) => ({ origWidth: w, origHeight: h, sourceFormat: 'jpeg' }) as never;
    const buf = new ArrayBuffer(16);
    // 24MP 常见机型：可直接上到原尺寸 6000
    configureDetailSource(buf, metaLike(6000, 4000), 'a.jpg');
    ok('24MP 可到原尺寸（' + detailMaxEdge() + '）', detailMaxEdge() === 6000);
    ok('档位含 2000/4096/6000', detailLevels().join(',') === '2000,4096,6000');
    ok('需要 3000 时选 4096 档', pickDetailLevel(3000) === 4096);
    ok('需要 200 时选 2000 档', pickDetailLevel(200) === 2000);
    // 33MP 全画幅（索尼 A7C II 等）：预算须覆盖原尺寸，否则放大到 100% 会比相机/PS 少一截细节
    configureDetailSource(buf, metaLike(7008, 4672), 'c.jpg');
    ok('33MP 可到原尺寸 7008（' + detailMaxEdge() + '）', detailMaxEdge() === 7008);
    ok('33MP 档位含原尺寸', detailLevels().join(',') === '2000,4096,7008');
    // 45MP 中画幅：仍受像素预算限制，不能硬上 8192
    configureDetailSource(buf, metaLike(8192, 5464), 'b.jpg');
    const max45 = detailMaxEdge();
    ok('45MP 受像素预算限制（' + max45 + ' < 8192）', max45 < 8192 && max45 > 4096);
    const budgetPx = (8192 * (max45 / 8192)) * (5464 * (max45 / 8192));
    ok('预算后像素 ≤ 33MP（' + Math.round(budgetPx / 1e6) + 'MP）', budgetPx <= 33.1e6);
    ok('超出上限时取最高档（' + pickDetailLevel(99999) + '）', pickDetailLevel(99999) === max45);
    configureDetailSource(null, null);
    ok('清空源后无档位', detailMaxEdge() === 0 && detailLevels().length === 0);
  }

  // ============ 11. Compositor 移植算法（渐变映射 / 黑白 / 色彩平衡） ============
  console.log('[compositor] 渐变映射色带');
  {
    const r1 = buildGradientRamp([
      { pos: 0, color: '#000000' },
      { pos: 1, color: '#ffffff' },
    ]);
    ok('长度 256×4', r1.length === 1024);
    ok('索引 0 为黑', r1[0] === 0 && r1[1] === 0 && r1[2] === 0);
    ok('索引 255 为白', r1[1020] === 255 && r1[1021] === 255 && r1[1022] === 255);
    ok('中点约 128（实际 ' + r1[512] + '）', Math.abs(r1[512] - 128) <= 2);
    ok('alpha 恒为 255', r1[3] === 255 && r1[1023] === 255);

    const r2 = buildGradientRamp([
      { pos: 0, color: '#000000' },
      { pos: 0.5, color: '#ff0000' },
      { pos: 1, color: '#ffffff' },
    ]);
    ok('中点取红（' + r2[512] + ',' + r2[513] + ',' + r2[514] + '）', r2[512] > 240 && r2[513] < 15 && r2[514] < 15);
    ok('1/4 处为暗红（' + r2[256] + '）', r2[256] > 100 && r2[256] < 145);

    const r3 = buildGradientRamp([
      { pos: 1, color: '#ffffff' },
      { pos: 0, color: '#000000' },
    ]);
    ok('色标乱序自动排序', r3[0] === 0 && r3[1020] === 255);

    const r4 = buildGradientRamp([
      { pos: 0, color: 'nonsense' },
      { pos: 1, color: '#000000' },
    ]);
    ok('非法 hex 回落白色（' + r4[0] + '）', r4[0] > 200);
  }

  console.log('[compositor] Photoshop 式黑白');
  {
    const W = [0.4, 0.6, 0.4, 0.6, 0.2, 0.8]; // PS 默认 40/60/40/60/20/80
    const red = psBlackWhite(1, 0, 0, W);
    // Compositor AdjustPixels.h 明确：纯红在默认 40% 权重下输出 40% 灰
    ok('纯红 → 40% 灰（实际 ' + red.toFixed(3) + '）', Math.abs(red - 0.4) < 0.01);
    const blue = psBlackWhite(0, 0, 1, W);
    ok('纯蓝 → 20% 灰（实际 ' + blue.toFixed(3) + '）', Math.abs(blue - 0.2) < 0.01);
    const green = psBlackWhite(0, 1, 0, W);
    ok('纯绿 → 40% 灰（实际 ' + green.toFixed(3) + '）', Math.abs(green - 0.4) < 0.01);
    const gray = psBlackWhite(0.5, 0.5, 0.5, W);
    ok('中性灰保持原值（' + gray.toFixed(3) + '）', Math.abs(gray - 0.5) < 0.01);
    const wHigh = [1, 0.6, 0.4, 0.6, 0.2, 0.8];
    const redHigh = psBlackWhite(1, 0, 0, wHigh);
    ok('拉满红权重后纯红更亮（' + redHigh.toFixed(2) + '）', redHigh > 0.9);
  }

  console.log('[compositor] 色彩平衡');
  {
    const lum = (c: number[]) => c[0] * 0.2126 + c[1] * 0.7152 + c[2] * 0.0722;
    const mid: [number, number, number] = [0.5, 0.5, 0.5];
    const id = applyColorBalance(mid, [0, 0, 0], [0, 0, 0], [0, 0, 0], true);
    ok(
      '全 0 恒等（' + id.map((v) => v.toFixed(2)).join(',') + '）',
      Math.abs(id[0] - 0.5) < 0.01 && Math.abs(id[1] - 0.5) < 0.01 && Math.abs(id[2] - 0.5) < 0.01
    );
    const warmer = applyColorBalance(mid, [0, 0, 0], [0.5, 0, 0], [0, 0, 0], true);
    ok('中间调加红后 R 上升（' + warmer[0].toFixed(3) + '）', warmer[0] > 0.5);
    ok('加红后 G/B 下降（' + warmer[1].toFixed(3) + ',' + warmer[2].toFixed(3) + '）', warmer[1] < 0.5 && warmer[2] < 0.5);
    const dPres = Math.abs(lum(warmer) - lum(mid));
    ok('保持明度时亮度基本不变（Δ' + dPres.toFixed(4) + '）', dPres < 0.01);
    const nopres = applyColorBalance(mid, [0, 0, 0], [0.5, 0, 0], [0, 0, 0], false);
    ok('关闭保持明度后亮度改变', Math.abs(lum(nopres) - lum(mid)) > 0.001);

    // 阴影偏移应主要作用于暗部，而非均匀影响全图
    const sh = [0.5, 0, 0];
    const onDark = applyColorBalance([0.1, 0.1, 0.1], sh, [0, 0, 0], [0, 0, 0], false);
    const onBright = applyColorBalance([0.9, 0.9, 0.9], sh, [0, 0, 0], [0, 0, 0], false);
    ok('阴影偏移对暗部作用更强', Math.abs(onDark[0] - 0.1) > Math.abs(onBright[0] - 0.9));
  }

  console.log('[raw] 内置 PNG 编码器（替代 sharp，两档通用）');
  {
    const W = 4;
    const H = 3;
    const rgb = new Uint8Array(W * H * 3);
    for (let i = 0; i < rgb.length; i++) rgb[i] = (i * 7 + 3) % 256;
    const png = await encodePng8(rgb, W, H);

    const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
    ok('PNG 签名正确', sig.every((b, i) => png[i] === b));

    interface Chunk {
      type: string;
      data: Buffer;
      crc: number;
      calc: number;
    }
    const chunks: Chunk[] = [];
    let off = 8;
    while (off + 12 <= png.length) {
      const len = png.readUInt32BE(off);
      const type = png.toString('ascii', off + 4, off + 8);
      chunks.push({
        type,
        data: png.subarray(off + 8, off + 8 + len),
        crc: png.readUInt32BE(off + 8 + len),
        calc: crc32(png.subarray(off + 4, off + 8 + len)),
      });
      off += 12 + len;
    }
    ok('chunk 序列为 IHDR,IDAT,IEND（' + chunks.map((c) => c.type).join(',') + '）',
      chunks.map((c) => c.type).join(',') === 'IHDR,IDAT,IEND');
    ok('chunk 总长度与文件一致', off === png.length);
    ok('全部 chunk CRC 校验通过', chunks.every((c) => c.crc === c.calc));

    const ihdr = chunks[0]!.data;
    ok('IHDR 宽高正确（' + ihdr.readUInt32BE(0) + 'x' + ihdr.readUInt32BE(4) + '）',
      ihdr.readUInt32BE(0) === W && ihdr.readUInt32BE(4) === H);
    ok('IHDR 8bit / truecolor RGB / 无隔行',
      ihdr[8] === 8 && ihdr[9] === 2 && ihdr[10] === 0 && ihdr[11] === 0 && ihdr[12] === 0);

    // IDAT 可被标准 zlib 还原，且逐像素与输入完全一致（无损）
    const inflated = zlib.inflateSync(chunks[1]!.data);
    const stride = W * 3 + 1;
    ok('IDAT 解压后长度正确（' + inflated.length + '）', inflated.length === stride * H);
    let lossless = true;
    for (let y = 0; y < H; y++) {
      const ro = y * stride;
      if (inflated[ro] !== 0) lossless = false; // filter byte = None
      for (let x = 0; x < W * 3; x++) if (inflated[ro + 1 + x] !== rgb[y * W * 3 + x]) lossless = false;
    }
    ok('像素数据无损还原', lossless);

    // 真实尺寸：1000x600 也能正确编码（RAW 全分辨率路径的规模量级）
    const bigW = 1000;
    const bigH = 600;
    const big = new Uint8Array(bigW * bigH * 3);
    for (let i = 0; i < big.length; i += 997) big[i] = (i >> 3) % 256;
    const bigPng = await encodePng8(big, bigW, bigH);
    const bigIhdr = bigPng.subarray(16, 24);
    ok('大图 IHDR 尺寸正确',
      bigIhdr.readUInt32BE(0) === bigW && bigIhdr.readUInt32BE(4) === bigH);
    const bigIdatOff = 8 + 12 + 13;
    const bigIdatLen = bigPng.readUInt32BE(bigIdatOff);
    const bigRaw = zlib.inflateSync(bigPng.subarray(bigIdatOff + 8, bigIdatOff + 8 + bigIdatLen));
    ok('大图 IDAT 可解压且长度正确', bigRaw.length === (bigW * 3 + 1) * bigH);
  }

  console.log('[raw] 机身标准画幅裁剪（解码器输出 → 相机声明的画幅）');
  {
    // 索尼 A7C II 真实几何：dcraw 输出 7028×4688，机身标准画幅 7008×4672（EXIF 声明、内嵌 JPEG、PS 一致）
    const c = rawFrameCrop(7028, 4688, { w: 7008, h: 4672, model: 'ILCE-7CM2' });
    ok('A7C II 命中实测偏移表', !!c);
    ok('裁剪矩形为 (12,8) 7008x4672（实测值，非对称取中的 10,8）',
      !!c && c.x === 12 && c.y === 8 && c.w === 7008 && c.h === 4672);
    ok('裁剪后宽高比与机身画幅一致',
      !!c && Math.abs(c.w / c.h - 7008 / 4672) < 1e-12);
    ok('裁剪后完全落在解码输出内', !!c && c.x + c.w <= 7028 && c.y + c.h <= 4688);

    // 转正尺寸：dcraw 会按 EXIF 旋转输出（竖拍实测解出 4688×7028），预览位图也已转正，
    // 两者同为「显示方向」，故目标画幅直接取 origWidth/origHeight，不做宽高交换。
    // 这里断言竖拍真机几何能正确裁出 (8,8) —— 若还按旧的「交换宽高」处理，
    // 目标会变成 7008×4672 而解码输出是 4688×7028（宽 4688 < 7008），直接不裁。
    const p = rawFrameCrop(4688, 7028, { w: 4672, h: 7008, model: 'ILCE-7CM2', orientation: 8 });
    ok('竖拍（o8）裁到 4672x7008', !!p && p.w === 4672 && p.h === 7008);
    ok('竖拍（o8）原点为 (8,8)（实测值，非对称取中的 (8,10)）',
      !!p && p.x === 8 && p.y === 8);
    ok('竖拍裁剪后完全落在解码输出内', !!p && p.x + p.w <= 4688 && p.y + p.h <= 7028);

    // 未传 orientation 时按 1 处理（旧工程/未知容器），不应影响横拍结果
    const noOri = rawFrameCrop(7028, 4688, { w: 7008, h: 4672, model: 'ILCE-7CM2' });
    ok('未传 orientation 等价于 o1', !!noOri && noOri.x === 12 && noOri.y === 8);

    // 模型一致性不变量：同一套原生余量（left=12 top=8，总量 20×16）在 8 个方向下
    // 都应映射回同一个原生裁剪矩形。做法：把显示方向的裁剪原点换算回原生坐标后比对。
    {
      const geo: Record<number, [number, number, number, number]> = {
        // o: [srcW, srcH, fw, fh]（均为显示方向）
        1: [7028, 4688, 7008, 4672],
        3: [7028, 4688, 7008, 4672],
        5: [4688, 7028, 4672, 7008],
        6: [4688, 7028, 4672, 7008],
        7: [4688, 7028, 4672, 7008],
        8: [4688, 7028, 4672, 7008],
      };
      // 把显示方向原点换算回原生左上边距（mapOrigin 的逆映射）
      const back = (o: number, x: number, y: number, mxD: number, myD: number): [number, number] => {
        switch (o) {
          case 3: return [mxD - x, myD - y];
          case 5: return [y, x];
          case 6: return [y, mxD - x];
          case 7: return [myD - y, mxD - x];
          case 8: return [myD - y, x];
          default: return [x, y];
        }
      };
      let allMatch = true;
      for (const o of [1, 3, 5, 6, 7, 8]) {
        const [sw, sh, fw, fh] = geo[o];
        const r = rawFrameCrop(sw, sh, { w: fw, h: fh, model: 'ILCE-7CM2', orientation: o });
        if (!r) { allMatch = false; break; }
        const mxD = sw - fw;
        const myD = sh - fh;
        const [nl, nt] = back(o, r.x, r.y, mxD, myD);
        // 原生坐标系下的边距应恒为 left=12, top=8
        if (nl !== 12 || nt !== 8) allMatch = false;
      }
      ok('8 方向原点均映射回同一原生余量 (12,8)', allMatch);
    }

    // 未知机型：对称取中兜底（有偏差但安全，不裁出边界）
    const u = rawFrameCrop(7028, 4688, { w: 7008, h: 4672, model: 'ILCE-7RM5' });
    ok('未知机型走对称兜底 (10,8)', !!u && u.x === 10 && u.y === 8 && u.w === 7008 && u.h === 4672);
    const u8 = rawFrameCrop(4688, 7028, { w: 4672, h: 7008, model: 'ILCE-7RM5', orientation: 8 });
    ok('未知机型竖拍走对称兜底 (8,10)', !!u8 && u8.x === 8 && u8.y === 10 && u8.w === 4672 && u8.h === 7008);

    // 机型匹配大小写不敏感
    const lc = rawFrameCrop(7028, 4688, { w: 7008, h: 4672, model: 'ilce-7cm2' });
    ok('机型匹配大小写不敏感', !!lc && lc.x === 12);

    // 尺寸已一致 / 输出更小 / 未传目标：一律不裁（返回 null），避免把非标准容器裁坏
    ok('尺寸已一致时不裁', rawFrameCrop(7008, 4672, { w: 7008, h: 4672, model: 'ILCE-7CM2' }) === null);
    ok('输出比目标小则不裁', rawFrameCrop(6000, 4000, { w: 7008, h: 4672, model: 'ILCE-7CM2' }) === null);
    ok('未传目标则不裁', rawFrameCrop(7028, 4688, null) === null);
    ok('未传目标则不裁（undefined）', rawFrameCrop(7028, 4688, undefined) === null);
    ok('目标非法（0）则不裁', rawFrameCrop(7028, 4688, { w: 0, h: 0 }) === null);
    ok('目标非法（NaN）则不裁', rawFrameCrop(7028, 4688, { w: NaN, h: 4672 }) === null);

    // 偏差不得越界：极小差值时被夹回 [0, 差]
    const tiny = rawFrameCrop(7009, 4672, { w: 7008, h: 4672, model: 'ILCE-7CM2' });
    ok('差值小于偏差时夹回边界（x 不得 > 1）', !!tiny && tiny.x >= 0 && tiny.x <= 1 && tiny.x + tiny.w <= 7009);

    // 奇数差值：四舍五入，且始终落在 [0, 差值]（8 个方向全覆盖）
    for (const o of [1, 3, 5, 6, 7, 8]) {
      const rot = o >= 5;
      const [sw, sh] = rot ? [4689, 7029] : [7029, 4689];
      const [fw, fh] = rot ? [4672, 7008] : [7008, 4672];
      const r = rawFrameCrop(sw, sh, { w: fw, h: fh, model: 'ILCE-7CM2', orientation: o });
      ok(`o${o} 奇数差值时偏移合法`,
        !!r && r.x >= 0 && r.x <= sw - fw && r.y >= 0 && r.y <= sh - fh);
    }
  }

  // ============ 12. LLM 编辑计划解析（纯逻辑，不加载 1.9GB 模型） ============
  {
    // 干净 JSON
    const clean = '{"globalStyle":{"style":"胶片"},"regions":[{"description":"sky","adjustments":{"temperature":"-0.4","saturation":"0.3"}}]}';
    const p1 = parsePlanText(clean);
    ok('干净 JSON 解析成功', !!p1 && p1.globalStyle.style === '胶片' && p1.regions.length === 1);
    ok('字段值原样保留', !!p1 && p1.regions[0].adjustments.temperature === '-0.4');

    // 模型先吐一段废话。注意：这里旧实现（indexOf + lastIndexOf）其实也能过，
    // 因为前后都没有花括号——下面的 12b 才是旧实现真正崩的场景。
    const noisy = '好的，我来帮你处理。\n' + clean + '\n希望对你有帮助！';
    const p2 = parsePlanText(noisy);
    ok('前置废话后仍能抠出 JSON', !!p2 && p2.globalStyle.style === '胶片');

    // 后面还跟着别的内容
    const trailing = clean + '\n说明：以上为本次编辑计划。';
    ok('后置文本不影响解析', !!parsePlanText(trailing));

    // 关键回归：JSON 之后又出现第二个花括号对象。
    // 旧实现 lastIndexOf('}') 会吃到后面那个对象，拼出的字符串 JSON.parse 必失败。
    const twoObjects = clean + '\n另外补充说明 {"hint":"done"}';
    const p2b = parsePlanText(twoObjects);
    ok('JSON 之后另有花括号对象时仍取第一个完整 JSON',
      !!p2b && p2b.globalStyle.style === '胶片' && p2b.regions.length === 1);

    // 字符串里含花括号不会被误判为嵌套
    const braces = '{"globalStyle":{"style":"a{b}c"},"regions":[]}';
    const p3 = parsePlanText(braces);
    ok('字符串内的花括号不破坏深度计数', !!p3 && p3.globalStyle.style === 'a{b}c');

    // 未知字段丢弃（渲染器不认的字段不能骗用户）
    const unknown = '{"globalStyle":{},"regions":[{"description":"sky","adjustments":{"clarity":"0.5","exposure":"0.3"}}]}';
    const p4 = parsePlanText(unknown);
    ok('渲染器不支持的字段被丢弃',
      !!p4 && p4.regions[0].adjustments.clarity === undefined && p4.regions[0].adjustments.exposure === '0.3');

    // 越界 clamp
    const oob = '{"globalStyle":{},"regions":[{"description":"face","adjustments":{"exposure":"5","contrast":"-9"}}]}';
    const p5 = parsePlanText(oob);
    ok('越界数值被 clamp 到 ±1',
      !!p5 && p5.regions[0].adjustments.exposure === '1' && p5.regions[0].adjustments.contrast === '-1');

    // 数字（非字符串）也要能收
    const numeric = '{"globalStyle":{},"regions":[{"description":"person","adjustments":{"exposure":0.25}}]}';
    const p6 = parsePlanText(numeric);
    ok('数字类型数值可解析', !!p6 && p6.regions[0].adjustments.exposure === '0.25');

    // 垃圾值丢弃
    const junk = '{"globalStyle":{},"regions":[{"description":"sky","adjustments":{"exposure":"abc"}}]}';
    ok('无法解析的数值丢弃后整条区域作废', parsePlanText(junk) === null);

    // 完全无 JSON
    ok('无 JSON 返回 null', parsePlanText('我无法理解这条指令') === null);
    ok('空对象返回 null', parsePlanText('{}') === null);

    // 只有风格、没有区域也算有效
    const styleOnly = '{"globalStyle":{"style":"日系清新"},"regions":[]}';
    const p7 = parsePlanText(styleOnly);
    ok('仅有全局风格仍有效', !!p7 && p7.globalStyle.style === '日系清新' && p7.regions.length === 0);

    // ---- 真机实测回归：Qwen2.5-0.5B 的 6 条真实输出 ----
    // 这些字符串是从本地模型实际生成结果里原样抄下来的，不是构造的。
    // 实测 6 条指令只有 1 条能严格解析成功，其余 5 条失败——
    // 但其中 4 条只是多写了一个 `}`，语义是错的吗？不是，是括号不配。
    {
      // 「加点胶片感，整体压暗一点」：每个 region 后多一个 }
      const r1 = '{"globalStyle":{"style":"胶片"},"regions":[{"description":"sky","adjustments":{"temperature":"-0.4","saturation":"0.3"}}},{"description":"face","adjustments":{"exposure":"-0.2","contrast":"0.3"}}]}';
      const q1 = parsePlanText(r1);
      ok('实测①：多余闭括号可被修复且区域不丢', !!q1 && q1.globalStyle.style === '胶片' && q1.regions.length === 2);
      ok('实测①：修复后字段值正确',
        !!q1 && q1.regions[0].adjustments.temperature === '-0.4' && q1.regions[1].adjustments.exposure === '-0.2');

      // 「背景虚化，人物更突出」
      const r2 = '{"globalStyle":{"style":"虚化"},"regions":[{"description":"background","adjustments":{"contrast":"-0.3","saturation":"-0.2"}}},{"description":"person","adjustments":{"exposure":"0.2"}}]}';
      const q2 = parsePlanText(r2);
      ok('实测②：多余闭括号可被修复',
        !!q2 && q2.regions.length === 2 && q2.regions[0].description === 'background');

      // 「这张照片太灰了，想要通透一点，颜色鲜艳些」
      const r3 = '{"globalStyle":{"style":"通透"},"regions":[{"description":"background","adjustments":{"contrast":"-0.1","saturation":"-0.1"}}},{"description":"face","adjustments":{"exposure":"0.1","saturation":"0.3"}}]}';
      ok('实测③：多余闭括号可被修复', !!parsePlanText(r3));

      // 「日系小清新风格」
      const r4 = '{"globalStyle":{"style":"小清新"},"regions":[{"description":"background","adjustments":{"contrast":"0.5","saturation":"0.5"}}},{"description":"face","adjustments":{"exposure":"-0.1","contrast":"0.5"}}]}';
      ok('实测④：多余闭括号可被修复', !!parsePlanText(r4));

      // 被 max_new_tokens 截断：结尾缺 ]}
      const truncated = '{"globalStyle":{},"regions":[{"description":"sky","adjustments":{"exposure":"0.2"}';
      const q5 = parsePlanText(truncated);
      ok('实测⑤：截断输出可补全', !!q5 && q5.regions.length === 1 && q5.regions[0].adjustments.exposure === '0.2');

      // 「人像皮肤再白一点，嘴唇红一点」：globalStyle 后面又开了个没有键名的对象
      const r6 = '{"globalStyle":{"style":"无"},{"regions":[{"description":"face","adjustments":{"exposure":"-0.1","contrast":"0.3","saturation":"0.5"}}]}}';
      const q6 = parsePlanText(r6);
      ok('实测⑥：无键对象可被剥掉后解析',
        !!q6 && q6.regions.length === 1 && q6.regions[0].description === 'face' &&
          q6.regions[0].adjustments.saturation === '0.5');

      // 真·结构性错误（不是多括号，是字段名都写错）必须老实返回 null，不能硬凑
      const r6b = '{"风格":{"名称":"胶片"},"区域":[{"名字":"sky"}]}';
      ok('实测⑥b：字段名全错时不硬凑，返回 null', parsePlanText(r6b) === null);

      // 模型完全没按格式来（输出自然语言步骤）→ null，交给规则引擎兜底
      const r7 = '{"指令":"把天空调蓝","步骤":[{"步骤":"打开图像编辑软件"}]}';
      ok('实测⑦：纯自然语言输出返回 null（回退规则引擎）', parsePlanText(r7) === null);

      // 层级错位：1.5B 常把 adjustments 塞进 globalStyle（「整体调亮一点」实测输出）
      const r8 = '{"globalStyle":{"adjustments":{"exposure":"0.3"}}}';
      const q8 = parsePlanText(r8);
      ok('实测⑧：globalStyle 里的 adjustments 可回收为整体调整',
        !!q8 && q8.regions.length === 1 && q8.regions[0].description === 'subject' &&
          q8.regions[0].adjustments.exposure === '0.3');

      // 层级错位：裸字段直接写在 globalStyle 上（「整体偏绿，帮我修正一下」实测输出）
      const r9 = '{"globalStyle":{"tint":"0.3"}}';
      const q9 = parsePlanText(r9);
      ok('实测⑨：globalStyle 里的裸字段可回收为整体调整',
        !!q9 && q9.regions.length === 1 && q9.regions[0].adjustments.tint === '0.3');

      // 层级错位：regions 数组被整体塞进 globalStyle（「天空不够蓝」实测输出）
      const r10 = '{"globalStyle":{"regions":[{"description":"sky","adjustments":{"temperature":"-0.4"}}]}}';
      const q10 = parsePlanText(r10);
      ok('实测⑩：globalStyle 里的 regions 可回收',
        !!q10 && q10.regions.length === 1 && q10.regions[0].description === 'sky' &&
          q10.regions[0].adjustments.temperature === '-0.4');

      // 正常层级有内容时，不能被救济逻辑覆盖
      const r11 = '{"globalStyle":{"tint":"0.9"},"regions":[{"description":"face","adjustments":{"exposure":"0.2"}}]}';
      const q11 = parsePlanText(r11);
      ok('实测⑪：正常层级已有区域时不走救济，避免污染',
        !!q11 && q11.regions.length === 1 && q11.regions[0].description === 'face');

      // ---- AI 功能（ops）----
      // 「照片噪点太多，降个噪再整体提亮」：调色 + 功能同时出现
      const r12 = '{"globalStyle":{},"regions":[{"description":"subject","adjustments":{"exposure":"0.2"}}],"ops":[{"op":"denoise"}]}';
      const q12 = parsePlanText(r12);
      ok('实测⑫：调色与 AI 功能可同时解析',
        !!q12 && q12.regions.length === 1 && q12.ops.length === 1 && q12.ops[0].op === 'denoise');

      // 「把人物抠出来，背景虚化」：只有 ops、没有区域，不能被判死
      const r13 = '{"globalStyle":{},"regions":[],"ops":[{"op":"portrait-matting","background":"blur"}]}';
      const q13 = parsePlanText(r13);
      ok('实测⑬：只有 AI 功能时不被判为无效',
        !!q13 && q13.regions.length === 0 && q13.ops.length === 1 &&
          q13.ops[0].op === 'portrait-matting' && q13.ops[0].background === 'blur');

      // 模型编出来的不存在功能必须丢弃，不能透传给下游
      const r14 = '{"globalStyle":{},"regions":[],"ops":[{"op":"beautify"},{"op":"upscale"},{"op":"sharpen","strength":"0.5"}]}';
      const q14 = parsePlanText(r14);
      ok('实测⑭：不存在的 AI 功能被丢弃，保留合法项',
        !!q14 && q14.ops.length === 1 && q14.ops[0].op === 'sharpen' &&
          q14.ops[0].strength === 0.5);

      // 操作名写在 name 键上、大小写混用也要认
      const r15 = '{"globalStyle":{},"regions":[],"ops":[{"name":"Denoise"}]}';
      const q15 = parsePlanText(r15);
      ok('实测⑮：操作名容错（name 键 + 大小写）',
        !!q15 && q15.ops.length === 1 && q15.ops[0].op === 'denoise');

      // 换背景只对抠图有意义，其它功能带 background 必须丢掉
      const r16 = '{"globalStyle":{},"regions":[],"ops":[{"op":"denoise","background":"white"}]}';
      const q16 = parsePlanText(r16);
      ok('实测⑯：非抠图功能的 background 参数被丢弃',
        !!q16 && q16.ops.length === 1 && q16.ops[0].background === undefined);

      // ---- 确定性动作（actions）----
      // 「顺时针转90度 + 裁成正方形 + 一键优化」：三个动作同时解析
      const r17 = '{"globalStyle":{},"regions":[],"ops":[],"actions":[{"action":"rotate","value":"90"},{"action":"crop","value":"1:1"},{"action":"enhance","value":"auto"}]}';
      const q17 = parsePlanText(r17);
      ok('实测⑰：多个确定性动作可同时解析',
        !!q17 && q17.actions.length === 3 &&
          q17.actions.find((a) => a.action === 'rotate')?.value === '90' &&
          q17.actions.find((a) => a.action === 'crop')?.value === '1:1' &&
          q17.actions.find((a) => a.action === 'enhance')?.value === 'auto');

      // 「导出成JPG」：只有 actions、没有调色/功能，不能被判死
      const r18 = '{"globalStyle":{},"regions":[],"ops":[],"actions":[{"action":"export","value":"jpeg"}]}';
      const q18 = parsePlanText(r18);
      ok('实测⑱：只有动作时不被判为无效',
        !!q18 && q18.regions.length === 0 && q18.ops.length === 0 && q18.actions.length === 1 &&
          q18.actions[0].action === 'export' && q18.actions[0].value === 'jpeg');

      // 模型编出来的不存在动作必须丢弃，不能透传给下游
      const r19 = '{"globalStyle":{},"regions":[],"ops":[],"actions":[{"action":"beautify"},{"action":"upscale"},{"action":"sticker"},{"action":"rotate","value":"180"}]}';
      const q19 = parsePlanText(r19);
      ok('实测⑲：不存在的动作被丢弃，保留合法项',
        !!q19 && q19.actions.length === 1 && q19.actions[0].action === 'rotate' &&
          q19.actions[0].value === '180');

      // 角度归一化：-90 等价 270；中文「逆时针」也要认
      const r20 = '{"globalStyle":{},"regions":[],"ops":[],"actions":[{"action":"rotate","value":"-90"}]}';
      const q20 = parsePlanText(r20);
      const r20b = '{"globalStyle":{},"regions":[],"ops":[],"actions":[{"action":"rotate","value":"逆时针"}]}';
      const q20b = parsePlanText(r20b);
      ok('实测⑳：角度与中文方向都能归一化',
        !!q20 && q20.actions[0].value === '270' &&
          !!q20b && q20b.actions[0].value === '270');

      // 近似比例收敛到预设：1.78:1 → 16:9；3:4.02 → 3:4
      const r21 = '{"globalStyle":{},"regions":[],"ops":[],"actions":[{"action":"crop","value":"1.78:1"}]}';
      const q21 = parsePlanText(r21);
      const r21b = '{"globalStyle":{},"regions":[],"ops":[],"actions":[{"action":"crop","value":"3:4.02"}]}';
      const q21b = parsePlanText(r21b);
      ok('实测㉑：近似裁剪比例收敛到预设值',
        !!q21 && q21.actions[0].value === '16:9' &&
          !!q21b && q21b.actions[0].value === '3:4');

      // 一键优化的中文别名：「人像」→ portrait、「自动」→ auto
      const r22 = '{"globalStyle":{},"regions":[],"ops":[],"actions":[{"action":"enhance","value":"人像"}]}';
      const q22 = parsePlanText(r22);
      const r22b = '{"globalStyle":{},"regions":[],"ops":[],"actions":[{"action":"enhance","value":"自动优化"}]}';
      const q22b = parsePlanText(r22b);
      ok('实测㉒：一键优化的中文别名可识别',
        !!q22 && q22.actions[0].value === 'portrait' &&
          !!q22b && q22b.actions[0].value === 'auto');

      // 导出：格式非法则整条动作丢弃；size 越界要 clamp
      const r23 = '{"globalStyle":{},"regions":[],"ops":[],"actions":[{"action":"export","value":"tiff"}]}';
      const q23 = parsePlanText(r23);
      const r23b = '{"globalStyle":{},"regions":[],"ops":[],"actions":[{"action":"export","value":"png","size":"99999"}]}';
      const q23b = parsePlanText(r23b);
      ok('实测㉓：非法导出格式丢弃，size 越界被 clamp',
        q23 === null && !!q23b && q23b.actions[0].size === 16384);

      // 动作名错位写在 globalStyle 上，也要回收成 actions
      const r24 = '{"globalStyle":{"rotate":"90"},"regions":[],"ops":[],"actions":[]}';
      const q24 = parsePlanText(r24);
      ok('实测㉔：globalStyle 里的动作字段可回收',
        !!q24 && q24.actions.length === 1 && q24.actions[0].action === 'rotate' &&
          q24.actions[0].value === '90');

      // 动作名错位写在 adjustments 里：调色字段保留、动作名转成 action
      const r25 = '{"globalStyle":{},"regions":[{"description":"sky","adjustments":{"crop":"1:1","temperature":"-0.3"}}],"ops":[],"actions":[]}';
      const q25 = parsePlanText(r25);
      ok('实测㉕：adjustments 里的动作字段可回收，且不污染调色',
        !!q25 && q25.regions.length === 1 &&
          q25.regions[0].adjustments.temperature === '-0.3' &&
          q25.regions[0].adjustments.crop === undefined &&
          q25.actions.length === 1 && q25.actions[0].action === 'crop');

      // 同名动作重复出现只保留第一个；reset 范围可归一化
      const r26 = '{"globalStyle":{},"regions":[],"ops":[],"actions":[{"action":"reset","value":"全部"},{"action":"reset","value":"geometry"}]}';
      const q26 = parsePlanText(r26);
      ok('实测㉖：同名动作去重且 reset 范围归一化',
        !!q26 && q26.actions.length === 1 && q26.actions[0].value === 'all');

      // 调色 / AI 功能 / 动作三者可同时出现，互不干扰
      const r27 = '{"globalStyle":{"style":"胶片"},"regions":[{"description":"face","adjustments":{"exposure":"0.3"}}],"ops":[{"op":"denoise"}],"actions":[{"action":"lut","value":"经典黑白","strength":"0.8"}]}';
      const q27 = parsePlanText(r27);
      ok('实测㉗：调色 + AI 功能 + 动作可同时解析',
        !!q27 && q27.regions.length === 1 && q27.ops.length === 1 && q27.actions.length === 1 &&
          q27.actions[0].action === 'lut' && q27.actions[0].value === '经典黑白' &&
          q27.actions[0].strength === 0.8);

      // 层级错位救济（ops 版）：模型把「一键优化」写进 ops 桶
      const r28 = '{"globalStyle":{},"regions":[],"ops":[{"op":"enhance"}],"actions":[]}';
      const q28 = parsePlanText(r28);
      // 「套滤镜」也常被写进 ops
      const r28b = '{"globalStyle":{},"regions":[],"ops":[{"op":"lut","value":"经典黑白"}],"actions":[]}';
      const q28b = parsePlanText(r28b);
      ok('实测㉘：误写进 ops 的动作可分流成 actions',
        !!q28 && q28.ops.length === 0 && q28.actions.length === 1 &&
          q28.actions[0].action === 'enhance' &&
          !!q28b && q28b.ops.length === 0 && q28b.actions.length === 1 &&
          q28b.actions[0].action === 'lut' && q28b.actions[0].value === '经典黑白');

      // 分流时 enhance 缺 value 要落到默认 auto（模型只写 {"op":"enhance"}）
      ok('实测㉙：ops 分流的 enhance 缺值默认 auto',
        !!q28 && q28.actions[0].value === 'auto');

      // 分流不能误伤真正的 AI 功能：denoise 仍在 ops
      const r30 = '{"globalStyle":{},"regions":[],"ops":[{"op":"denoise"},{"op":"enhance","value":"portrait"}],"actions":[]}';
      const q30 = parsePlanText(r30);
      ok('实测㉚：ops 分流不误伤真正的 AI 功能',
        !!q30 && q30.ops.length === 1 && q30.ops[0].op === 'denoise' &&
          q30.actions.length === 1 && q30.actions[0].action === 'enhance' &&
          q30.actions[0].value === 'portrait');

      // 纯调色护栏：指令无动作触发词时抑制误加的 enhance/lut/color-match
      const purePlan = parsePlanText(
        '{"globalStyle":{},"regions":[],"ops":[],"actions":[{"action":"enhance","value":"auto"}]}'
      );
      ok('实测㉛：纯调色指令被识别，动作护栏生效',
        isPureColorInstruction('整体调亮一点') &&
          !isPureColorInstruction('一键优化一下') &&
          !isPureColorInstruction('套个经典黑白的滤镜') &&
          !isPureColorInstruction('降个噪') &&
          !!purePlan && dropUnrequestedActions(purePlan, '整体调亮一点') === null);

      // 护栏不能误伤：带明确触发词的指令原样保留
      const enhPlan = parsePlanText(
        '{"globalStyle":{},"regions":[],"ops":[],"actions":[{"action":"enhance","value":"auto"}]}'
      );
      const kept = enhPlan ? dropUnrequestedActions(enhPlan, '一键优化一下') : null;
      ok('实测㉜：护栏不误伤带触发词的动作',
        !!kept && kept.actions.length === 1 && kept.actions[0].action === 'enhance');

      // 护栏摘空后由规则引擎兜底：纯调色指令必须能落到一个方向正确的调色增量
      const bright = parseStylePrompt('整体调亮一点');
      const dark = parseStylePrompt('画面压暗一点，增加氛围感');
      ok('实测㉝：护栏摘空后规则引擎能兜住纯调色指令',
        bright.matched.length > 0 && (bright.adjust.exposure ?? 0) > 0 &&
          dark.matched.length > 0 && (dark.adjust.exposure ?? 0) < 0);

      // 水印 / 批量：不带 value 的动作也要能解析出来
      const r34 = '{"globalStyle":{},"regions":[],"ops":[],"actions":[{"action":"watermark"},{"action":"batch"}]}';
      const q34 = parsePlanText(r34);
      ok('实测㉞：水印与批量动作可解析（无需 value）',
        !!q34 && q34.actions.length === 2 &&
          q34.actions.some((a) => a.action === 'watermark' && a.value === undefined) &&
          q34.actions.some((a) => a.action === 'batch' && a.value === undefined));

      // 「加水印」带触发词，不该被纯调色护栏摘掉
      const wm = parsePlanText('{"globalStyle":{},"regions":[],"ops":[],"actions":[{"action":"watermark"}]}');
      const wmKept = wm ? dropUnrequestedActions(wm, '给这张图加个水印') : null;
      ok('实测㉟：水印指令不被纯调色护栏误伤',
        !!wmKept && wmKept.actions.length === 1 && wmKept.actions[0].action === 'watermark');

      // 坏 JSON：值位置又开了一个键值对（少写 `{`），实测「去掉路人」那条
      const r36 =
        '{"globalStyle":{},"regions":[{"description":"background","adjustments":{"inpaint":"strength":"0.8"}}],"ops":[{"op":"inpaint"}]}';
      const q36 = parsePlanText(r36);
      ok('实测㊱：值位置重复键的坏 JSON 可修复（inpaint 保住）',
        !!q36 && q36.ops.length === 1 && q36.ops[0].op === 'inpaint' &&
          q36.ops[0].strength === 0.8);

      // 该修复不能误伤合法 JSON：正常的多个键值对要原样保留
      const r37 = '{"globalStyle":{},"regions":[{"description":"sky","adjustments":{"temperature":"-0.4","saturation":"0.3"}}],"ops":[],"actions":[]}';
      const q37 = parsePlanText(r37);
      ok('实测㊲：重复键修复不误伤合法 JSON',
        !!q37 && q37.regions.length === 1 &&
          q37.regions[0].adjustments.temperature === '-0.4' &&
          q37.regions[0].adjustments.saturation === '0.3');

      // 「加水印 / 批量」走关键词直连，不经过 LLM
      ok('实测㊳：UI 动作关键词直连（水印 / 批量）',
        matchUiAction('加个水印') === 'watermark' &&
          matchUiAction('批量处理一批图') === 'batch' &&
          matchUiAction('批处理') === 'batch');
      // 不该被误拦：否定说法、带调色诉求的、以及普通调色指令
      ok('实测㊴：UI 动作直连不误拦',
        matchUiAction('去掉水印') === null &&
          matchUiAction('批量调亮一点') === null &&
          matchUiAction('整体调亮一点') === null &&
          matchUiAction('给照片加水印然后整体压暗') === null);

      // 反向错位：模型把 AI 功能（portrait-matting）写进了 actions 桶 —— 真机实测
      const r40 =
        '{"globalStyle":{},"regions":[],"ops":[],"actions":[{"action":"portrait-matting","background":"white"}]}';
      const q40 = parsePlanText(r40);
      ok('实测㊵：误写进 actions 的 AI 功能可反向分流回 ops',
        !!q40 && q40.actions.length === 0 && q40.ops.length === 1 &&
          q40.ops[0].op === 'portrait-matting' && q40.ops[0].background === 'white');

      // 反向分流不能把真动作也搬走：rotate 仍在 actions
      const r41 =
        '{"globalStyle":{},"regions":[],"ops":[{"op":"denoise"}],"actions":[{"action":"rotate","value":"90"}]}';
      const q41 = parsePlanText(r41);
      ok('实测㊶：双向分流各归各位（op 留 ops、action 留 actions）',
        !!q41 && q41.ops.length === 1 && q41.ops[0].op === 'denoise' &&
          q41.actions.length === 1 && q41.actions[0].action === 'rotate');
    }
  }

  // ============ TIFF 编码器（自写，第三方库回读验证） ============
  // 关键点：文件能被 sharp 正常解码、EXIF 能被 exifr 正常解析，
  // 才算真的有效。只校验自己写的字节，等于用自己的实现证明自己。
  console.log('[tiff] 自写编码器 + 第三方回读');
  {
    const sharp = (await import('sharp')).default;
    const exifr = (await import('exifr')).default;

    /** 从 JPEG 里取出 APP1 的 EXIF 块（去掉 "Exif\0\0" 前缀） */
    const extractApp1 = (jpeg: Buffer): Uint8Array | null => {
      let p = 2;
      while (p + 4 <= jpeg.length) {
        if (jpeg[p] !== 0xff) { p++; continue; }
        const marker = jpeg[p + 1];
        if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { p += 2; continue; }
        const len = jpeg.readUInt16BE(p + 2);
        if (len < 2) break;
        if (marker === 0xe1) {
          const seg = jpeg.subarray(p + 4, p + 2 + len);
          if (seg.length > 6 && seg.toString('latin1', 0, 4) === 'Exif') return new Uint8Array(seg.subarray(6));
        }
        if (marker === 0xda) break;
        p += 2 + len;
      }
      return null;
    };

    // 用第三方（sharp）写一份带 EXIF 的 JPEG，再取其 EXIF 块作为我们编码器的输入，
    // 这样测的是「真实世界产生的 EXIF」，不是为测试量身定做的。
    // 必须造出「含 Exif 子目录」的 EXIF：子 IFD 偏移重基正是最容易写错的地方，
    // 只有 IFD0 的块会让 subOff=0，那条路径根本不会被测到。
    // sharp 的类型只声明了 IFD0~IFD3，运行时其实支持 ExifIFD（已实测），故断言绕过。
    const exifSeed = {
      IFD0: { Make: 'LumTest', Model: 'M1', Software: 'LumEdit' },
      ExifIFD: { ExposureTime: '0.008', ISO: '200' },
    };
    const jpeg = await sharp({ create: { width: 16, height: 16, channels: 3, background: '#808080' } })
      .withExif(exifSeed as unknown as never)
      .jpeg()
      .toBuffer();
    const app1 = extractApp1(jpeg);
    ok('从第三方 JPEG 取出 APP1 EXIF 块', !!app1 && app1!.length > 16);

    // 多色带：宽 2000 → rowBytes 6000 → 每行带 87 行，300 高即 4 条带
    const W = 2000;
    const H = 300;
    const rgba = new Uint8ClampedArray(W * H * 4);
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const i = (y * W + x) * 4;
        rgba[i] = (x * 3 + y) & 0xff;
        rgba[i + 1] = (y * 5) & 0xff;
        rgba[i + 2] = (x ^ y) & 0xff;
        rgba[i + 3] = 255;
      }
    }

    const exifBlock = app1 ? rewriteTiffExif(app1, true, { width: W, height: H }) : null;
    ok('EXIF 块重建成功', !!exifBlock);

    const enc = await encodeTiff(rgba, W, H, exifBlock ?? undefined);
    // 字节序跟随 EXIF 块（JPEG 的 EXIF 惯例是大端），故不能直接断言 II
    const encLittle = enc.bytes[0] === 0x49 && enc.bytes[1] === 0x49;
    ok('魔数与字节序自洽（II/MM + 42）',
      (encLittle || (enc.bytes[0] === 0x4d && enc.bytes[1] === 0x4d)) &&
        new DataView(enc.bytes.buffer, enc.bytes.byteOffset, enc.bytes.byteLength).getUint16(2, encLittle) === 42);
    ok('不透明图走 3 样本 RGB', enc.samples === 3);
    ok('deflate 生效（无损压缩）', enc.deflated);

    // 第三方解码：结构
    const buf = Buffer.from(enc.bytes.buffer, enc.bytes.byteOffset, enc.bytes.byteLength);
    const meta = await sharp(buf).metadata();
    ok('sharp 识别为 TIFF 且尺寸正确',
      meta.format === 'tiff' && meta.width === W && meta.height === H && meta.channels === 3);

    // 第三方解码：像素（证明条带偏移/条带数全部算对，而不只是头部写得像）
    const raw = await sharp(buf).raw().toBuffer();
    let maxDelta = 0;
    for (const [x, y] of [[0, 0], [1, 0], [W - 1, 0], [0, H - 1], [W - 1, H - 1], [777, 123], [1000, 150]]) {
      const si = (y * W + x) * 4;
      const di = (y * W + x) * 3;
      for (let c = 0; c < 3; c++) maxDelta = Math.max(maxDelta, Math.abs(raw[di + c] - rgba[si + c]));
    }
    ok('第三方解码像素与原像素一致（含跨条带取样 777,123 与 1000,150）', maxDelta === 0);

    // 第三方解析 EXIF：重基若算错，这里必然读不到或读到乱码
    const parsed: Record<string, unknown> = (await exifr.parse(buf)) as Record<string, unknown>;
    ok('exifr 能解析出 EXIF（证明子 IFD 偏移重基正确）',
      !!parsed && (parsed.ExposureTime === 0.008 || parsed.ISO === 200 || parsed.ExifVersion === '2.1'));
    // 图像级标签（Make/Software）应落在图像 IFD0，而不是被塞进 ExifIFD
    ok('图像级 EXIF 标签并入图像 IFD0', parsed.Make === 'LumTest' && parsed.Software === 'LumEdit');
    // exifr 对 0xA002/0xA003 用 ExifImageWidth/Height 的名字暴露
    ok('重写的像素尺寸写入 EXIF（0xA002/0xA003）',
      parsed.ExifImageWidth === W && parsed.ExifImageHeight === H);

    // 带 alpha：4 样本 + ExtraSamples，第三方应读到 4 通道且 alpha 保留
    const rgbaA = rgba.slice();
    rgbaA[(10 * W + 20) * 4 + 3] = 0;
    const encA = await encodeTiff(rgbaA, W, H);
    ok('含透明像素走 4 样本 RGBA', encA.samples === 4);
    const metaA = await sharp(Buffer.from(encA.bytes.buffer, encA.bytes.byteOffset, encA.bytes.byteLength)).metadata();
    ok('sharp 读到 4 通道（alpha 未丢）', metaA.channels === 4 && metaA.format === 'tiff');
    const rawA = await sharp(Buffer.from(encA.bytes.buffer, encA.bytes.byteOffset, encA.bytes.byteLength)).raw().toBuffer();
    ok('透明像素的 alpha 真的为 0', rawA[(10 * W + 20) * 4 + 3] === 0);

    // 几何校验：条带偏移必须落在文件内，且条带数 = ceil(H / rowsPerStrip)
    const dv = new DataView(enc.bytes.buffer, enc.bytes.byteOffset, enc.bytes.byteLength);
    const n = dv.getUint16(8, encLittle);
    let stripOffs = 0;
    let rowsPerStrip = 0;
    for (let i = 0; i < n; i++) {
      const eo = 10 + i * 12;
      const tag = dv.getUint16(eo, encLittle);
      if (tag === 273) stripOffs = dv.getUint32(eo + 4, encLittle);
      if (tag === 278) rowsPerStrip = dv.getUint32(eo + 8, encLittle);
    }
    ok('条带数与尺寸一致', stripOffs > 0 && rowsPerStrip > 0 && stripOffs === Math.ceil(H / rowsPerStrip));
  }

  console.log('\n[raw convert] 一键转档（直方图 → 黑白场 + 参数化曲线）');
  {
    /** 造一份直方图：luma 落在 [lo,hi] 的均匀分布（模拟发灰的直出） */
    const flatHist = (lo: number, hi: number): Uint32Array => {
      const h = new Uint32Array(256);
      for (let i = lo; i <= hi; i++) h[i] = 100;
      return h;
    };
    const mkResult = (h: Uint32Array): AnalysisResult => {
      let total = 0;
      let sum = 0;
      for (let i = 0; i < 256; i++) {
        total += h[i];
        sum += (i / 255) * h[i];
      }
      return {
        histogram: { luma: h, r: h, g: h, b: h },
        blackPoint: { r: 0, g: 0, b: 0 },
        whitePoint: { r: 255, g: 255, b: 255 },
        averageColor: { r: 0.5, g: 0.5, b: 0.5 },
        contrastScore: 0.4,
        isLowContrast: true,
        meanLuma: total ? sum / total : 0,
        meanSaturation: 0.3,
        lumaStats: { mean: total ? (sum / total) * 255 : 0, stdDev: 0, median: 128, p5: 5, p95: 250 },
        clip: { shadow: 0, highlight: 0 },
      };
    };

    // 空直方图：不能除零、不能产出 NaN
    const empty = computeRawToneConvert(mkResult(new Uint32Array(256)));
    ok('空直方图：安全返回且不启用曲线', empty.toneCurve.enabled === false &&
      Object.keys(empty.adjust).length === 0);

    // 发灰直出（色阶挤在 40~200）：应压黑、提白、并给出去灰的 S 形分区
    const gray = computeRawToneConvert(mkResult(flatHist(40, 200)));
    console.log('  发灰片:', JSON.stringify(gray.adjust), JSON.stringify(gray.toneCurve));
    ok('发灰片：压黑（blacks 为负）', (gray.adjust.blacks ?? 0) < 0);
    ok('发灰片：提白（whites 为正）', (gray.adjust.whites ?? 0) > 0);
    ok('发灰片：启用参数化曲线', gray.toneCurve.enabled === true);
    ok('发灰片：阴影压、高光提（去灰 S 形）',
      gray.toneCurve.shadows < 0 && gray.toneCurve.highlights > 0);
    ok('发灰片：分区值都在 ±100 内',
      [gray.toneCurve.shadows, gray.toneCurve.darks, gray.toneCurve.lights, gray.toneCurve.highlights]
        .every((v) => v >= -100 && v <= 100));

    // 曝光过暗：应正向补曝光
    const dark = computeRawToneConvert(mkResult(flatHist(0, 90)));
    ok('偏暗片：曝光正向补偿', (dark.adjust.exposure ?? 0) > 0);

    // 已铺满色阶的正常片：不应再大幅拉扯黑白场
    const full = computeRawToneConvert(mkResult(flatHist(2, 253)));
    ok('已铺满色阶：黑白场几乎不动',
      Math.abs(full.adjust.blacks ?? 0) < 0.02 && Math.abs(full.adjust.whites ?? 0) < 0.02);

    // 输出必须是可 JSON 序列化的纯数值（要进工程文件与撤销栈）
    const roundTrip = JSON.parse(JSON.stringify(gray)) as typeof gray;
    ok('输出可 JSON 往返（进工程/撤销栈）',
      roundTrip.toneCurve.shadows === gray.toneCurve.shadows &&
        roundTrip.adjust.exposure === gray.adjust.exposure);
  }

  console.log(`\nNODE_SMOKE_PASS ${passed}`);
}

main().catch((e) => {
  console.error('NODE_SMOKE_FAIL', e);
  process.exit(1);
});
