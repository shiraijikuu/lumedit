// Node harness for the production utility-process worker (no Electron mock API).
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const [workerFile, source, librawDir, workDir] = process.argv.slice(2);
const port = new EventEmitter();
let tileCount = 0;
let maxPayload = 0;
const words = new Set();
const timer = setTimeout(() => { console.error('neutral worker timeout'); process.exit(2); }, 30000);
port.postMessage = (m, transfer = []) => {
  if (m.type === 'ready') {
    setImmediate(() => port.emit('message', { data: { type: 'decode-neutral', requestId: 'neutral-real',
      rawPath: source, librawDir, quality: 'fast', workDir } }));
  } else if (m.type === 'neutral-tile') {
    if (m.bytes.byteLength > 393216 || transfer.length !== 1) throw new Error('unbounded pixel IPC');
    const bytes = Buffer.from(m.bytes);
    maxPayload = Math.max(maxPayload, bytes.length);
    for (let i = 0; i < bytes.length; i += 6) words.add(bytes.readUInt16LE(i));
    fs.writeFileSync(path.join(workDir, `received-${tileCount++}.bin`), bytes);
    setImmediate(() => port.emit('message', { data: { type: 'neutral-tile-ack', requestId: m.requestId, tileId: m.tile.id } }));
  } else if (m.type === 'neutral-result') {
    const png = Buffer.from(m.preview.png);
    console.log(JSON.stringify({ width: m.width, height: m.height, tileCount, maxPayload,
      uniqueRed: words.size, decode: m.decode, keys: Object.keys(m),
      previewWidth: png.readUInt32BE(16), previewHeight: png.readUInt32BE(20), bitDepth: png[24],
      previewBytes: png.length }));
    clearTimeout(timer);
    setImmediate(() => process.exit(0));
  } else if (m.type === 'fatal' || m.type === 'neutral-error') {
    console.error(m.error); clearTimeout(timer); process.exit(1);
  }
};
process.parentPort = port;
require(workerFile);
