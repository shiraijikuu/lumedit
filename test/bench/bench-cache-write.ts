// 量化 24MP 高位深草稿的落盘成本：532 个 393216 字节分块，逐块 writeTile。
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { RawCacheService } from '../../electron/rawCache';

const dir = 'C:/Temp/bench-cache';
fs.rmSync(dir, { recursive: true, force: true });
fs.mkdirSync(dir, { recursive: true });

const service = new RawCacheService({ cacheDir: dir, inspectVolume: async () => 'fixed' });
await service.configure({ enabled: true, quotaBytes: 8 * 1024 * 1024 * 1024 });
const entryId = await service.createEntry();

const payloads = new Map<number, { bytes: Buffer; sha: string }>();
const payloadFor = (size: number) => {
  let entry = payloads.get(size);
  if (!entry) {
    const bytes = Buffer.alloc(size, 7);
    entry = { bytes, sha: createHash('sha256').update(bytes).digest('hex') };
    payloads.set(size, entry);
  }
  return entry;
};
const COLUMNS = Math.ceil(7028 / 256); // 28
const ROWS = Math.ceil(4688 / 256); // 19
const total = COLUMNS * ROWS;

const started = Date.now();
let mark = started;
for (let y = 0; y < ROWS; y++) {
  for (let x = 0; x < COLUMNS; x++) {
    const w = Math.min(256, 7028 - x * 256);
    const h = Math.min(256, 4688 - y * 256);
    const { bytes, sha } = payloadFor(w * h * 6);
    await service.writeTile(entryId, { id: `tile_${x}_${y}`, x, y, width: w, height: h, byteLength: w * h * 6, sha256: sha }, bytes);
    if ((y * COLUMNS + x + 1) % 50 === 0) {
      const now = Date.now();
      console.log(`tiles ${y * COLUMNS + x + 1}/${total}  最近50块 ${now - mark}ms  累计 ${now - started}ms`);
      mark = now;
    }
  }
}
console.log('writeTile 总耗时', Date.now() - started, 'ms');
