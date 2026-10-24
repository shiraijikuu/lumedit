/**
 * 最小 TIFF 编码器：8bit、chunky（RGB/RGBA 交错）、可选 zlib deflate。
 *
 * 为什么不走 sharp：纯净版（basic）打包时把 `node_modules/sharp` 剔除了，
 * 依赖原生会让「AI 档能导出 TIFF、纯净版不能」——这正是之前 inpaint 踩过的坑
 * （随包了 26.8MB 权重却没有执行路径）。自己写是纯 TS、零第三方依赖：
 * 两档同码、行为一致，也没有新的许可要核（libheif / x265 那类麻烦见 HEIC 一节）。
 *
 * 只写必要的 tag，且严格按 tag 升序——TIFF 规范要求目录项按 tag 排序，
 * 乱序会被部分严格解析器直接判为坏文件。
 */

const TYPE_SHORT = 3;
const TYPE_LONG = 4;

/** 各 TIFF 数据类型的字节宽度（重基偏移时要算条目值长度） */
const TYPE_SIZE: Record<number, number> = {
  1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 6: 1, 7: 1, 8: 2, 9: 4, 10: 8, 11: 4, 12: 8,
};

/** 指向子 IFD 的标签（值为 LONG，内联存放，也要跟着重基） */
const SUB_IFD_TAGS = new Set([0x8769, 0x8825, 0xa005]);

/**
 * 把一个自洽的 TIFF 块内部所有偏移整体平移 delta，使其能原样嵌进另一个 TIFF。
 *
 * EXIF 块（rewriteTiffExif 的产物）是「Header 8 字节 + 各 IFD + 数据区」的独立
 * TIFF，里面的条带偏移、子 IFD 指针、next-IFD 全是**相对块首**的绝对值。
 * 直接按字节塞进我们的 TIFF，这些值就全指错地方了——文件看起来结构正常，
 * 但解析器一读 EXIF 就踩到图像数据上。所以必须逐条重写。
 *
 * 递归覆盖：外部值偏移、子 IFD 指针及其内部、next-IFD 链。
 * 返回 false 表示块结构异常（越界 / 成环），调用方应放弃回注而不是写出坏文件。
 */
function rebaseOffsets(
  dv: DataView,
  little: boolean,
  ifdOff: number,
  delta: number,
  seen: Set<number>,
  depth: number
): boolean {
  const len = dv.byteLength;
  if (depth > 8) return false;
  if (ifdOff <= 0 || ifdOff + 2 > len) return false;
  if (seen.has(ifdOff)) return false; // 成环：非法 TIFF
  seen.add(ifdOff);

  const count = dv.getUint16(ifdOff, little);
  if (!Number.isInteger(count) || count > 4096) return false;
  const end = ifdOff + 2 + count * 12 + 4;
  if (end > len) return false;

  for (let i = 0; i < count; i++) {
    const eo = ifdOff + 2 + i * 12;
    const tag = dv.getUint16(eo, little);
    const type = dv.getUint16(eo + 2, little);
    const num = dv.getUint32(eo + 4, little);
    const unit = TYPE_SIZE[type];
    if (!unit) continue; // 未知类型：不动它，仅不参与重基
    const byteLen = unit * num;
    if (byteLen > 4) {
      const dataOff = dv.getUint32(eo + 8, little);
      if (dataOff + byteLen <= len) dv.setUint32(eo + 8, dataOff + delta, little);
    } else if (byteLen === 4 && SUB_IFD_TAGS.has(tag)) {
      const sub = dv.getUint32(eo + 8, little);
      if (sub > 0) {
        dv.setUint32(eo + 8, sub + delta, little);
        // 递归用「索引」而非重基后的值：值是文件坐标，索引仍是块内坐标
        if (!rebaseOffsets(dv, little, sub, delta, seen, depth + 1)) return false;
      }
    }
  }
  const next = dv.getUint32(ifdOff + 2 + count * 12, little);
  if (next > 0) {
    dv.setUint32(ifdOff + 2 + count * 12, next + delta, little);
    if (!rebaseOffsets(dv, little, next, delta, seen, depth + 1)) return false;
  }
  return true;
}

/** 图像描述类标签：块的 IFD0 里若带着这些，绝不能并进我们的图像 IFD0（会打架） */
const IMAGE_TAGS = new Set([
  256, 257, 258, 259, 262, 273, 277, 278, 279, 284, 338, // 尺寸/压缩/条带/平面配置/附加样本
  0x8769, 0x8825, 0xa005, // 子 IFD 指针（单独重建）
]);

/** 从块内某 IFD 读出全部条目（值已拷出，与偏移无关） */
function readIfdEntries(
  dv: DataView,
  little: boolean,
  ifdOff: number
): Entry[] | null {
  const len = dv.byteLength;
  if (ifdOff <= 0 || ifdOff + 2 > len) return null;
  const count = dv.getUint16(ifdOff, little);
  if (count > 4096) return null;
  if (ifdOff + 2 + count * 12 + 4 > len) return null;
  const out: Entry[] = [];
  for (let i = 0; i < count; i++) {
    const eo = ifdOff + 2 + i * 12;
    const tag = dv.getUint16(eo, little);
    const type = dv.getUint16(eo + 2, little);
    const num = dv.getUint32(eo + 4, little);
    const unit = TYPE_SIZE[type];
    if (!unit) continue; // 未知类型：丢弃，避免写出坏条目
    const byteLen = unit * num;
    if (byteLen > len) continue;
    let data: Uint8Array;
    if (byteLen <= 4) {
      data = new Uint8Array(dv.buffer, dv.byteOffset + eo + 8, byteLen).slice();
    } else {
      const off = dv.getUint32(eo + 8, little);
      if (off + byteLen > len) continue;
      data = new Uint8Array(dv.buffer, dv.byteOffset + off, byteLen).slice();
    }
    out.push({ tag, type, count: num, data });
  }
  return out;
}

interface ExifPrep {
  little: boolean;
  /** 未重基的完整块副本（重基要等布局定下来才知道 delta） */
  copy: Uint8Array;
  /** 块内 Exif IFD 偏移；0 表示该块没有 Exif 子目录 */
  subOff: number;
  /** 块 IFD0 中可并进图像 IFD0 的条目（Make/Model/Orientation/Software…） */
  merge: Entry[];
}

/**
 * 解析 EXIF 块，拆成「并入图像 IFD0 的条目」+「真正的 Exif 子目录」。
 *
 * 为什么要拆：EXIF 块（rewriteTiffExif 产物）自己是「IFD0 + Exif IFD」两层，
 * 而 IFD0 里放的是 Make/Model/Orientation/Software 这类**图像级**标签。
 * 把整块当 ExifIFD 塞进去，这些标签就会落进 ExifIFD（非标准），还会多套一层
 * 0x8769 指针。按规范：图像级标签归图像 IFD0，只有 Exif 专属标签进 ExifIFD。
 */
function prepareExif(block: Uint8Array): ExifPrep | null {
  if (block.length < 16) return null;
  const little = block[0] === 0x49 && block[1] === 0x49;
  if (!little && !(block[0] === 0x4d && block[1] === 0x4d)) return null;
  const copy = block.slice(); // 独立副本：绝不改动调用方传入的字节
  const dv = new DataView(copy.buffer, copy.byteOffset, copy.byteLength);
  const ifd0 = dv.getUint32(4, little);
  const ifd0Entries = readIfdEntries(dv, little, ifd0);
  if (!ifd0Entries) return null;
  let subOff = 0;
  for (const e of ifd0Entries) {
    if (e.tag === 0x8769 && e.data.length === 4) {
      subOff = new DataView(e.data.buffer, e.data.byteOffset, 4).getUint32(0, little);
      break;
    }
  }
  const merge = ifd0Entries.filter((e) => !IMAGE_TAGS.has(e.tag));
  return { little, copy, subOff, merge };
}

interface ExifPlaced {
  /** 裁掉 8 字节头的裸块体 */
  bytes: Uint8Array;
  /** Exif 子目录在最终文件中的绝对偏移（写进图像 IFD0 的 0x8769） */
  offset: number;
}

/** 重基并裁头。delta 依赖最终布局，故必须与解析分开。 */
function placeExif(prep: ExifPrep, exifStart: number): ExifPlaced | null {
  const dv = new DataView(prep.copy.buffer, prep.copy.byteOffset, prep.copy.byteLength);
  const little = prep.little;
  const delta = exifStart - 8; // 块内偏移 x → 文件偏移 E + (x - 8)
  const ifd0 = dv.getUint32(4, little);
  dv.setUint32(4, ifd0 + delta, little);
  if (!rebaseOffsets(dv, little, ifd0, delta, new Set(), 0)) return null;
  return {
    bytes: prep.copy.subarray(8),
    offset: prep.subOff > 0 ? exifStart + (prep.subOff - 8) : 0,
  };
}

/** TIFF 要求外部值对齐到 2 字节边界 */
function align2(n: number): number {
  return n + (n & 1);
}

/** 字节序由调用方决定：整份 TIFF 必须统一，见 encodeTiff 中 EXIF 字节序的说明 */
function le16(v: number, little: boolean): Uint8Array {
  const b = new Uint8Array(2);
  new DataView(b.buffer).setUint16(0, v, little);
  return b;
}

function le32(v: number, little: boolean): Uint8Array {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setUint32(0, v, little);
  return b;
}

function le16a(vals: number[], little: boolean): Uint8Array {
  const b = new Uint8Array(vals.length * 2);
  const dv = new DataView(b.buffer);
  for (let i = 0; i < vals.length; i++) dv.setUint16(i * 2, vals[i], little);
  return b;
}

function le32a(vals: number[], little: boolean): Uint8Array {
  const b = new Uint8Array(vals.length * 4);
  const dv = new DataView(b.buffer);
  for (let i = 0; i < vals.length; i++) dv.setUint32(i * 4, vals[i], little);
  return b;
}

interface Entry {
  tag: number;
  type: number;
  count: number;
  /** 值的原始字节（小端），长度恒为 count * 类型宽度 */
  data: Uint8Array;
}

interface IfdPlan {
  dirLen: number;
  poolLen: number;
  /** 每个 entry 的外部值在 pool 中的偏移，-1 表示内联 */
  outs: number[];
  total: number;
}

function planIfd(entries: Entry[]): IfdPlan {
  let poolLen = 0;
  const outs: number[] = [];
  for (const e of entries) {
    if (e.data.length > 4) {
      outs.push(poolLen);
      poolLen += align2(e.data.length);
    } else {
      outs.push(-1);
    }
  }
  const dirLen = 2 + entries.length * 12 + 4;
  return { dirLen, poolLen, outs, total: dirLen + poolLen };
}

function writeIfd(
  entries: Entry[],
  plan: IfdPlan,
  ifdOffset: number,
  little: boolean
): Uint8Array {
  const buf = new Uint8Array(plan.total);
  const dv = new DataView(buf.buffer);
  dv.setUint16(0, entries.length, little);
  let p = 2;
  entries.forEach((e, i) => {
    dv.setUint16(p, e.tag, little);
    dv.setUint16(p + 2, e.type, little);
    dv.setUint32(p + 4, e.count, little);
    if (e.data.length <= 4) {
      const v = new Uint8Array(4);
      v.set(e.data, 0);
      buf.set(v, p + 8);
    } else {
      const rel = plan.outs[i];
      buf.set(e.data, plan.dirLen + rel);
      dv.setUint32(p + 8, ifdOffset + plan.dirLen + rel, little);
    }
    p += 12;
  });
  dv.setUint32(p, 0, little); // 下一个 IFD：无
  return buf;
}

/**
 * zlib 压缩（TIFF compression=8，即 Adobe Deflate）。
 * `CompressionStream('deflate')` 产出的是带 zlib 头的 RFC1950 流，正是 tag 8 要求的格式。
 * 不可用时返回 null，调用方退回未压缩（compression=1），保证任何环境都能出文件。
 */
async function zlibDeflate(data: Uint8Array): Promise<Uint8Array | null> {
  try {
    if (typeof CompressionStream === 'undefined') return null;
    const cs = new CompressionStream('deflate');
    const w = cs.writable.getWriter();
    const pending = new Response(cs.readable).arrayBuffer();
    await w.write(data);
    await w.close();
    return new Uint8Array(await pending);
  } catch {
    return null;
  }
}

export interface TiffEncodeResult {
  bytes: Uint8Array;
  /** 实际写入的每像素样本数：3=RGB，4=RGBA */
  samples: number;
  /** 是否用上了 deflate（false 表示未压缩） */
  deflated: boolean;
}

/**
 * 把 RGBA 像素编码为 TIFF。
 *
 * 全不透明时只写 3 样本 RGB：文件小 25%，且 RGB 的兼容性远好于带 ExtraSamples 的
 * RGBA（部分印前/排版流程遇到 4 样本会直接拒收）。
 * 有透明像素时写 4 样本 + ExtraSamples=2（非预乘 alpha，与 canvas getImageData 一致）。
 *
 * @param rgba 交错的 RGBA 像素，长度 = width * height * 4
 * @param exifBlock 可选的 EXIF 块（`rewriteTiffExif` 的产物，含 8 字节 TIFF 头）。
 *                  作为 ExifIFD（0x8769）子目录嵌入；结构异常时静默不写，绝不产出坏文件。
 */
export async function encodeTiff(
  rgba: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number,
  exifBlock?: Uint8Array
): Promise<TiffEncodeResult> {
  if (width <= 0 || height <= 0) throw new Error('encodeTiff: 尺寸非法');
  if (rgba.length < width * height * 4) throw new Error('encodeTiff: 像素数据不足');

  let opaque = true;
  for (let i = 3; i < rgba.length; i += 4) {
    if (rgba[i] !== 255) {
      opaque = false;
      break;
    }
  }
  const samples = opaque ? 3 : 4;
  const rowBytes = width * samples;

  // 每条带原始约 512KB：兼顾压缩率与峰值内存（24MP 约 140 条带）
  const rowsPerStrip = Math.max(1, Math.floor(524288 / rowBytes));
  const numStrips = Math.ceil(height / rowsPerStrip);

  // 先拆出原始条带（未压缩），再决定整批压不压
  const rawStrips: Uint8Array[] = [];
  for (let s = 0; s < numStrips; s++) {
    const y0 = s * rowsPerStrip;
    const y1 = Math.min(height, y0 + rowsPerStrip);
    const raw = new Uint8Array((y1 - y0) * rowBytes);
    let o = 0;
    for (let y = y0; y < y1; y++) {
      let si = y * width * 4;
      for (let x = 0; x < width; x++) {
        raw[o++] = rgba[si];
        raw[o++] = rgba[si + 1];
        raw[o++] = rgba[si + 2];
        if (!opaque) raw[o++] = rgba[si + 3];
        si += 4;
      }
    }
    rawStrips.push(raw);
  }

  // 压缩必须整批成功才用：混压（部分条带 deflate、部分原始）是坏文件，
  // 而 CompressionStream 一旦不可用就是全局不可用，宁可整体退回未压缩。
  const packedStrips: Array<Uint8Array | null> = [];
  for (const raw of rawStrips) packedStrips.push(await zlibDeflate(raw));
  const deflated = packedStrips.every((x): x is Uint8Array => x !== null);

  const stripData: Uint8Array[] = deflated ? packedStrips as Uint8Array[] : rawStrips;
  const stripCounts: number[] = stripData.map((d) => d.length);

  const headerLen = 8;
  const offsets: number[] = [];
  let cursor: number;

  // EXIF 块：先解析（拆出可并入图像 IFD0 的条目），重基要等布局定下来
  const prep = exifBlock ? prepareExif(exifBlock) : null;

  // 字节序必须全文件统一：JPEG 里的 EXIF 块惯例是大端（MM），而 TIFF 不允许
  // 同一个文件里混用两种字节序。与其把 EXIF 块逐条做端序转换（RATIONAL/DOUBLE
  // 之类还要区分类型，容易转错数据），不如让整份 TIFF 跟随 EXIF 块的字节序——
  // 零数据重解释。无 EXIF 时用小端。
  const little = prep ? prep.little : true;

  const entries: Entry[] = [
    { tag: 256, type: TYPE_LONG, count: 1, data: le32(width, little) },
    { tag: 257, type: TYPE_LONG, count: 1, data: le32(height, little) },
    {
      tag: 258,
      type: TYPE_SHORT,
      count: samples,
      data: le16a(new Array(samples).fill(8), little),
    },
    { tag: 259, type: TYPE_SHORT, count: 1, data: le16(deflated ? 8 : 1, little) },
    { tag: 262, type: TYPE_SHORT, count: 1, data: le16(2, little) }, // PhotometricInterpretation = RGB
    { tag: 273, type: TYPE_LONG, count: numStrips, data: le32a(new Array(numStrips).fill(0), little) },
    { tag: 277, type: TYPE_SHORT, count: 1, data: le16(samples, little) },
    { tag: 278, type: TYPE_LONG, count: 1, data: le32(rowsPerStrip, little) },
    { tag: 279, type: TYPE_LONG, count: numStrips, data: le32a(stripCounts, little) },
    { tag: 284, type: TYPE_SHORT, count: 1, data: le16(1, little) }, // PlanarConfiguration = chunky
  ];
  if (!opaque) {
    entries.push({ tag: 338, type: TYPE_SHORT, count: 1, data: le16(2, little) }); // ExtraSamples = 非预乘 alpha
  }
  // 图像级 EXIF 标签（Make/Model/Orientation/Software…）并入图像 IFD0；
  // 同名标签以图像自身的为准（已存在的 tag 不再写入）
  if (prep) {
    const own = new Set(entries.map((e) => e.tag));
    for (const e of prep.merge) if (!own.has(e.tag)) entries.push({ ...e });
  }
  // ExifIFD 指针（0x8769）值恒 4 字节内联，不影响外部值池布局
  if (prep && prep.subOff > 0) {
    entries.push({ tag: 0x8769, type: TYPE_LONG, count: 1, data: le32(0, little) });
  }
  entries.sort((a, b) => a.tag - b.tag);

  const plan = planIfd(entries);
  // 块体紧跟 IFD0（含其外部值池）之后；条带数据再跟在块体之后
  const exifAt = align2(headerLen + plan.total);
  const exif = prep ? placeExif(prep, exifAt) : null;
  cursor = exif ? exifAt + align2(exif.bytes.length) : headerLen + plan.total;
  for (const d of stripData) {
    offsets.push(cursor);
    cursor += d.length;
  }
  // StripOffsets 必须在知道 IFD 与 EXIF 实际尺寸后才能填
  const stripOffsetsEntry = entries.find((e) => e.tag === 273)!;
  stripOffsetsEntry.data = le32a(offsets, little);
  // 长度不变（都是 numStrips 个 LONG），故 plan 仍然有效
  if (exif && exif.offset > 0) {
    entries.find((e) => e.tag === 0x8769)!.data = le32(exif.offset, little);
  }

  const header = new Uint8Array(headerLen);
  const hv = new DataView(header.buffer);
  hv.setUint8(0, little ? 0x49 : 0x4d); // 'II' 小端 / 'MM' 大端
  hv.setUint8(1, little ? 0x49 : 0x4d);
  hv.setUint16(2, 42, little);
  hv.setUint32(4, headerLen, little); // IFD0 紧跟头部

  const ifdBytes = writeIfd(entries, plan, headerLen, little);

  const out = new Uint8Array(cursor);
  out.set(header, 0);
  out.set(ifdBytes, headerLen);
  let p = exif ? exifAt + align2(exif.bytes.length) : headerLen + plan.total;
  if (exif) out.set(exif.bytes, exifAt);
  for (const d of stripData) {
    out.set(d, p);
    p += d.length;
  }
  return { bytes: out, samples, deflated };
}
