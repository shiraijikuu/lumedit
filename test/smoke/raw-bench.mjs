// Release gate only. Local synthetic collectors cannot satisfy this gate.
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const RAW_BENCH_METRICS = Object.freeze([
  'firstLegacyPreviewMs', 'highBitDepthReadyMs', 'sliderP95FrameMs', 'peakRamBytes',
  'peakVramBytes', 'cacheWriteBytes', 'cacheReadBytes', 'cacheIoMs', 'png16ExportMs',
  'cacheCleanupMs', 'cacheBytesAfterCleanup',
]);
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const text = value => typeof value === 'string' && value.trim().length > 0;
const finite = value => typeof value === 'number' && Number.isFinite(value) && value >= 0;
const count = value => Number.isSafeInteger(value) && value > 0;
function fixtureValid(f) {
  return object(f) && text(f.id) && count(f.width) && count(f.height) && /^[a-f0-9]{64}$/.test(f.sha256);
}
export function evaluateRawBenchmark(telemetry, budgets, tierId) {
  const errors = [], comparisons = [];
  if (!text(tierId)) errors.push('explicit selected hardware tier required');
  for (const [name, data] of [['telemetry', telemetry], ['budgets', budgets]]) {
    if (!object(data) || data.schemaVersion !== 1) errors.push(`${name}: schemaVersion 1 required`);
    if (!text(data?.tierId) || data.tierId !== tierId) errors.push(`${name}: selected tier mismatch or absent`);
    if (!fixtureValid(data?.fixture)) errors.push(`${name}: fixture id/dimensions/SHA-256 required`);
  }
  if (fixtureValid(telemetry?.fixture) && fixtureValid(budgets?.fixture) &&
      ['id', 'width', 'height', 'sha256'].some(k => telemetry.fixture[k] !== budgets.fixture[k])) errors.push('fixture mismatch');
  if (telemetry?.kind !== 'hardware') errors.push('telemetry: hardware evidence required; local/synthetic runs are diagnostic only');
  if (!text(telemetry?.capturedAt) || !Number.isFinite(Date.parse(telemetry.capturedAt))) errors.push('telemetry: capturedAt timestamp required');
  const env = telemetry?.environment;
  for (const key of ['cpu', 'gpu', 'os', 'runtime', 'renderer']) if (!text(env?.[key])) errors.push(`environment.${key} required`);
  if (env?.acceleration !== 'hardware') errors.push('environment: hardware acceleration evidence required');
  if (/swiftshader|llvmpipe|software|microsoft basic render|\bwarp\b/i.test(`${env?.renderer ?? ''} ${env?.gpu ?? ''}`)) {
    errors.push('software renderer is not hardware-tier evidence');
  }
  for (const key of RAW_BENCH_METRICS) {
    const m = telemetry?.metrics?.[key], b = budgets?.metrics?.[key];
    if (!object(m) || !finite(m.value) || !count(m.samples) || !text(m.method) || !text(m.coverage)) {
      errors.push(`${key}: finite nonnegative measurement, positive samples, method and coverage required`); continue;
    }
    if ((key.endsWith('Ms') || key === 'peakRamBytes' || key === 'peakVramBytes') && m.value === 0) {
      errors.push(`${key}: zero is not measured elapsed time or peak memory`);
    }
    const coverage = key === 'peakRamBytes' ? 'process-tree' : key === 'peakVramBytes' ? 'driver' : 'operation';
    if (m.coverage !== coverage) errors.push(`${key}: ${coverage} coverage required`);
    if (!object(b) || !finite(b.max) || !count(b.minSamples)) {
      errors.push(`${key}: explicit finite budget max and positive minSamples required`); continue;
    }
    if (key === 'cacheBytesAfterCleanup' && b.max !== 0) errors.push(`${key}: cleanup budget must be zero`);
    if (m.samples < b.minSamples) errors.push(`${key}: ${m.samples} samples below required ${b.minSamples}`);
    if (m.value > b.max) errors.push(`${key}: measured ${m.value} exceeds budget ${b.max}`);
    comparisons.push({ metric: key, measured: m.value, max: b.max, samples: m.samples });
  }
  return { schemaVersion: 1, ok: errors.length === 0, tierId, errors, comparisons };
}

async function main() {
  const args = process.argv.slice(2), options = {};
  for (let i = 0; i < args.length; i += 2) {
    if (!['--telemetry', '--budgets', '--tier'].includes(args[i]) || !args[i + 1] || args[i + 1].startsWith('--') || options[args[i]]) {
      throw new Error('usage: node test/smoke/raw-bench.mjs --tier NAME --telemetry FILE --budgets FILE');
    }
    options[args[i]] = args[i + 1];
  }
  const read = async key => options[key] ? JSON.parse(await fs.readFile(options[key], 'utf8')) : undefined;
  const result = evaluateRawBenchmark(await read('--telemetry'), await read('--budgets'), options['--tier']);
  console.log(JSON.stringify(result, null, 2));
  if (!result.ok) { console.error('RAW_BENCH_BLOCKED required hardware telemetry/budgets missing, invalid or over budget'); process.exitCode = 1; }
  else console.log('RAW_BENCH_PASS hardware-tier budgets satisfied');
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => { console.error('RAW_BENCH_BLOCKED', error.message); process.exitCode = 1; });
}
