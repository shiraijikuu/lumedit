// 内置 8bit PNG 编码器（Node 自带 zlib，零原生依赖）。
//
// 背景：RAW 全分辨率解拜耳进程此前用 sharp 把解出的 RGB 编码成 PNG，但 sharp 在纯净版
// （basic tier）不打包，导致「打开 RAW 自动载入全分辨率原片」直接报 Cannot find module 'sharp'。
// 这里用 zlib + 手写 PNG chunk（IHDR/IDAT/IEND，CRC32）替代，两档通用、无外部依赖。
import zlib from 'node:zlib';

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

export function crc32(buf: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Uint8Array): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), Buffer.from(data)]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([len, body, crc]);
}

/** 8bit RGB（每像素 3 字节、自上而下）→ PNG 字节流（异步 deflate，不阻塞 worker 消息循环） */
export async function encodePng8(rgb: Uint8Array, width: number, height: number): Promise<Buffer> {
  const stride = width * 3;
  // 每行前置一个 filter 字节（0 = None）
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    const o = y * (stride + 1);
    raw[o] = 0;
    raw.set(rgb.subarray(y * stride, (y + 1) * stride), o + 1);
  }
  const idat = await new Promise<Buffer>((resolve, reject) => {
    zlib.deflate(raw, { level: 6 }, (err, buf) => (err ? reject(err) : resolve(buf)));
  });
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // color type: truecolor RGB
  ihdr[10] = 0; // compression: deflate
  ihdr[11] = 0; // filter method
  ihdr[12] = 0; // interlace: none
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return Buffer.concat([
    sig,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', new Uint8Array(0)),
  ]);
}
