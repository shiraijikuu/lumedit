// 最小 ZIP 读取器（仅支持插件包常见的 method 0 stored / method 8 deflate）。
// 不引第三方依赖：插件包是受控的小文件，自己解析便于安全审计与无头测试。
// 安全目标：Zip-Slip 拒绝、解压总大小/文件数上限（zip bomb）、拒绝符号链接与绝对路径。
import zlib from 'node:zlib';
import path from 'node:path';
import fs from 'node:fs/promises';

export const ZIP_SIG_EOCD = 0x06054b50;
export const ZIP_SIG_CENTRAL = 0x02014b50;

export interface ZipEntry {
  name: string;
  method: number;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
  isDirectory: boolean;
  isSymlink: boolean;
  data: Buffer;
}

export class ZipError extends Error {}

function u16(b: Buffer, o: number): number {
  return b.readUInt16LE(o);
}
function u32(b: Buffer, o: number): number {
  return b.readUInt32LE(o);
}

/** 定位 EOCD（End of Central Directory）；不含/含 comment 都支持 */
function findEocd(buf: Buffer): number {
  // EOCD 最小 22 字节，comment 最长 65535
  const min = Math.max(0, buf.length - 22 - 0xffff);
  for (let i = buf.length - 22; i >= min; i--) {
    if (buf.readUInt32LE(i) === ZIP_SIG_EOCD) return i;
  }
  throw new ZipError('不是有效的 zip（找不到 EOCD）');
}

/** 解析 zip 中央目录并解压每个条目到内存（调用方随后做安全落盘）。 */
export function unzip(buf: Buffer, opts: SafeExtractOptions = {}): ZipEntry[] {
  const eocd = findEocd(buf);
  const total = u16(buf, eocd + 10);
  const maxTotal = opts.maxTotalBytes ?? Number.POSITIVE_INFINITY;
  const maxFiles = opts.maxFiles ?? Number.POSITIVE_INFINITY;
  let cdOffset = u32(buf, eocd + 16);
  // zip64（0x06064b50）插件包不会出现；出现则明确报错而非静默截断
  if (cdOffset === 0xffffffff || total === 0xffff) {
    throw new ZipError('不支持 zip64 格式的插件包');
  }

  const entries: ZipEntry[] = [];
  let declaredTotal = 0;
  let actualTotal = 0;
  let fileCount = 0;
  let p = cdOffset;
  for (let i = 0; i < total; i++) {
    if (u32(buf, p) !== ZIP_SIG_CENTRAL) {
      throw new ZipError('中央目录结构损坏');
    }
    const method = u16(buf, p + 10);
    const flags = u16(buf, p + 8);
    const compressedSize = u32(buf, p + 20);
    const uncompressedSize = u32(buf, p + 24);
    const nameLen = u16(buf, p + 28);
    const extraLen = u16(buf, p + 30);
    const commentLen = u16(buf, p + 32);
    const localOffset = u32(buf, p + 42);
    const externalAttr = u32(buf, p + 38);
    const rawName = buf.subarray(p + 46, p + 46 + nameLen);
    // bit 11 = UTF-8 文件名；我们的插件条目名均为 ascii，统一 utf-8 解码
    const name = rawName.toString(flags & 0x800 ? 'utf8' : 'utf8');
    const unixMode = (externalAttr >>> 16) & 0xffff;
    const isSymlink = (unixMode & 0xf000) === 0xa000;
    const isDirectory = name.endsWith('/') || (unixMode & 0xf000) === 0x4000;

    if (!isDirectory) {
      fileCount += 1;
      declaredTotal += uncompressedSize;
      if (fileCount > maxFiles) throw new ZipError(`解压文件数超过上限 ${maxFiles}`);
      if (declaredTotal > maxTotal) {
        throw new ZipError(`解压总大小超过上限 ${maxTotal} 字节（疑似 zip bomb）`);
      }
    }

    // 读 local header 定位数据起点（local 的 extra 可能与 central 不同）
    const lhNameLen = u16(buf, localOffset + 26);
    const lhExtraLen = u16(buf, localOffset + 28);
    const dataStart = localOffset + 30 + lhNameLen + lhExtraLen;
    const raw = buf.subarray(dataStart, dataStart + compressedSize);

    let data: Buffer;
    if (isDirectory) {
      data = Buffer.alloc(0);
    } else if (method === 0) {
      data = Buffer.from(raw);
    } else if (method === 8) {
      const remaining = Number.isFinite(maxTotal) ? Math.max(1, maxTotal - actualTotal + 1) : uncompressedSize + 16;
      data = zlib.inflateRawSync(raw, { maxOutputLength: Math.min(uncompressedSize + 16, remaining) });
    } else {
      throw new ZipError(`不支持的压缩方式 method=${method}（${name}）`);
    }
    if (!isDirectory) {
      actualTotal += data.length;
      if (actualTotal > maxTotal) {
        throw new ZipError(`解压总大小超过上限 ${maxTotal} 字节（疑似 zip bomb）`);
      }
    }

    entries.push({
      name,
      method,
      compressedSize,
      uncompressedSize: isDirectory ? 0 : data.length,
      localHeaderOffset: localOffset,
      isDirectory,
      isSymlink,
      data,
    });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

export interface SafeExtractOptions {
  /** 解压后总字节上限（防 zip bomb） */
  maxTotalBytes?: number;
  /** 文件条目数上限 */
  maxFiles?: number;
}

export const DEFAULT_MAX_EXTRACT_BYTES = 200 * 1024 * 1024; // 200MB
export const DEFAULT_MAX_EXTRACT_FILES = 2000;

/** 判断 zip 内路径是否会逃逸出 dest（Zip-Slip） */
export function isUnsafePath(entryName: string, dest: string): boolean {
  // 统一分隔符
  const n = entryName.replace(/\\/g, '/');
  // 绝对路径 / Windows 盘符 / UNC / 根路径
  if (/^([a-zA-Z]:[\\/]|\/\/|\/)/.test(n)) return true;
  const parts = n.split('/').filter((s) => s.length > 0);
  if (parts.some((s) => s === '..')) return true;
  const resolved = path.resolve(dest, ...parts);
  const rel = path.relative(dest, resolved);
  if (rel.startsWith('..') || path.isAbsolute(rel)) return true;
  return false;
}

/**
 * 安全解压到 dest：先做完全部安全校验，再落盘。
 * 返回写入的文件相对路径（相对 dest）。
 */
export async function safeExtractZip(
  buf: Buffer,
  dest: string,
  opts: SafeExtractOptions = {}
): Promise<string[]> {
  const maxTotal = opts.maxTotalBytes ?? DEFAULT_MAX_EXTRACT_BYTES;
  const maxFiles = opts.maxFiles ?? DEFAULT_MAX_EXTRACT_FILES;
  const entries = unzip(buf, { maxTotalBytes: maxTotal, maxFiles });

  let total = 0;
  let fileCount = 0;
  for (const e of entries) {
    if (e.isSymlink) throw new ZipError(`拒绝符号链接条目：${e.name}`);
    if (isUnsafePath(e.name, dest)) throw new ZipError(`拒绝非法路径（Zip-Slip）：${e.name}`);
    if (!e.isDirectory) {
      total += e.uncompressedSize;
      fileCount += 1;
      if (total > maxTotal) throw new ZipError(`解压总大小超过上限 ${maxTotal} 字节（疑似 zip bomb）`);
      if (fileCount > maxFiles) throw new ZipError(`解压文件数超过上限 ${maxFiles}`);
    }
  }

  const written: string[] = [];
  await fs.mkdir(dest, { recursive: true });
  for (const e of entries) {
    const rel = e.name.replace(/\\/g, '/').split('/').filter(Boolean).join(path.sep);
    if (!rel) continue;
    const target = path.join(dest, rel);
    if (e.isDirectory) {
      await fs.mkdir(target, { recursive: true });
    } else {
      await fs.mkdir(path.dirname(target), { recursive: true });
      await fs.writeFile(target, e.data);
      written.push(rel);
    }
  }
  return written;
}
