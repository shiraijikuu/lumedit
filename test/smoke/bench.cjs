// 临时：验证 GPU benchmark 自动选优（不设 LUMEDIT_DML_DEVICE），交付前删除
const path = require('node:path');
const { NativeAiService } = require('./nativeai.cjs');
(async () => {
  const svc = new NativeAiService(path.resolve('build/ai-models'));
  const t0 = Date.now();
  const r = await svc.benchmarkDmlDevices(1);
  console.log('BENCH_RESULT', JSON.stringify(r), 'selected=', r.deviceId, 'elapsedMs=', Date.now() - t0);
  svc.dispose();
  process.exit(0);
})().catch((e) => { console.error('FAIL', e); process.exit(1); });
