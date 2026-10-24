import assert from 'node:assert/strict';
import { createWorkerReadiness } from '../../electron/workerReadiness';

async function mustSettle(promise: Promise<void>, ms = 100): Promise<void> {
  await Promise.race([
    promise,
    new Promise<never>((_, reject) => setTimeout(() => reject(new Error('readiness promise stayed pending')), ms)),
  ]);
}

async function main(): Promise<void> {
  const exited = createWorkerReadiness(1_000);
  exited.fail(new Error('worker exited before ready'));
  await assert.rejects(() => mustSettle(exited.promise), /worker exited before ready/);

  const timedOut = createWorkerReadiness(10);
  await assert.rejects(() => mustSettle(timedOut.promise), /初始化超时/);
  console.log('  ✓ AI readiness rejects on exit and timeout');
}

void main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
