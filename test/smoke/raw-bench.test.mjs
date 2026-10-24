import assert from 'node:assert/strict';
import { evaluateRawBenchmark, RAW_BENCH_METRICS } from './raw-bench.mjs';

const fixture = { id: 'test-gradient', width: 512, height: 256, sha256: 'a'.repeat(64) };
const evidence = () => ({ schemaVersion: 1, kind: 'hardware', tierId: 'test-tier', fixture: { ...fixture },
  capturedAt: '2026-10-24T00:00:00Z', environment: { cpu: 'test CPU', gpu: 'test GPU',
    os: 'test OS', runtime: 'test Electron', renderer: 'ANGLE test GPU', acceleration: 'hardware' },
  metrics: Object.fromEntries(RAW_BENCH_METRICS.map(key => [key, { value: key === 'cacheBytesAfterCleanup' ? 0 : 10,
    samples: 3, method: 'test measurement', coverage: key === 'peakRamBytes' ? 'process-tree' : key === 'peakVramBytes' ? 'driver' : 'operation' }])) });
const budgets = () => ({ schemaVersion: 1, tierId: 'test-tier', fixture: { ...fixture },
  metrics: Object.fromEntries(RAW_BENCH_METRICS.map(key => [key, { max: key === 'cacheBytesAfterCleanup' ? 0 : 20, minSamples: 3 }])) });
function blocked(e, b, text) {
  const result = evaluateRawBenchmark(e, b, 'test-tier');
  assert.equal(result.ok, false); assert.match(result.errors.join('\n'), text);
}
assert.equal(evaluateRawBenchmark(evidence(), budgets(), 'test-tier').ok, true);
blocked(undefined, undefined, /telemetry|budget/);
for (const key of RAW_BENCH_METRICS) {
  const e = evidence(); delete e.metrics[key]; blocked(e, budgets(), new RegExp(key));
  const b = budgets(); delete b.metrics[key]; blocked(evidence(), b, new RegExp(key));
  const slow = evidence(); slow.metrics[key].value = 21; blocked(slow, budgets(), new RegExp(key));
  for (const value of [NaN, Infinity, -1, '10', null]) {
    const bad = evidence(); bad.metrics[key].value = value; blocked(bad, budgets(), new RegExp(key));
  }
  const sparse = evidence(); sparse.metrics[key].samples = 2; blocked(sparse, budgets(), /samples/);
  const undocumented = evidence(); undocumented.metrics[key].method = ''; blocked(undocumented, budgets(), /method/);
  for (const field of ['max', 'minSamples']) {
    const absent = budgets(); delete absent.metrics[key][field]; blocked(evidence(), absent, new RegExp(key));
  }
}
const local = evidence(); local.kind = 'local-synthetic'; blocked(local, budgets(), /hardware/);
const software = evidence(); software.environment.renderer = 'ANGLE SwiftShader'; blocked(software, budgets(), /software/);
const emulated = evidence(); emulated.environment.acceleration = 'software'; blocked(emulated, budgets(), /hardware/);
const mismatch = evidence(); mismatch.tierId = 'another'; blocked(mismatch, budgets(), /tier/);
const wrongFixture = evidence(); wrongFixture.fixture.sha256 = 'b'.repeat(64); blocked(wrongFixture, budgets(), /fixture/);
const noIdentity = evidence(); delete noIdentity.environment.gpu; blocked(noIdentity, budgets(), /gpu/);
const noDate = evidence(); noDate.capturedAt = 'not-a-date'; blocked(noDate, budgets(), /capturedAt/);
const poolOnly = evidence(); poolOnly.metrics.peakVramBytes.coverage = 'texture-pool'; blocked(poolOnly, budgets(), /driver/);
const rssOnly = evidence(); rssOnly.metrics.peakRamBytes.coverage = 'node-only'; blocked(rssOnly, budgets(), /process-tree/);
const emptyTier = evaluateRawBenchmark(evidence(), budgets(), ''); assert.equal(emptyTier.ok, false);
console.log('RAW_BENCH_TEST_PASS absent telemetry/budgets, provenance, identity, measurements, thresholds');
