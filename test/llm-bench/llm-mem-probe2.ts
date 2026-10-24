// 临时探针 2：把「dispose 到底还不还内存」这件事测清楚。
// 上一版出现矛盾：一次降到 99MB，一次停在 4.9GB。差异可能来自：
//   a) dispose 后内存归还需要时间（采样太早会误判）
//   b) 推理跑过之后再 dispose 就还不回去（ORT arena / 分配器缓存）
// 所以这里做 A/B，且 dispose 后连续采样 60 秒。
//
// 用法：LUMEDIT_LLM_PROBE=infer|loadonly node dist-electron/llm-mem-probe2.cjs
import { parseEditInstruction, releaseLlmSession } from '../../electron/aiNative/llmEngine';

const MB = 1048576;
const rss = (): number => Math.round(process.memoryUsage().rss / MB);
const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

async function sample(label: string, times = 12, gapMs = 5000): Promise<void> {
  const seq: number[] = [];
  for (let i = 0; i < times; i++) {
    await wait(gapMs);
    seq.push(rss());
  }
  console.log(`${label} 采样(每5s): ${seq.join(' ')}`);
}

async function main(): Promise<void> {
  console.log(`RSS 起始: ${rss()} MB`);

  const t = Date.now();
  const plan = await parseEditInstruction('照片噪点太多了，降个噪');
  console.log(`推理 ${Date.now() - t}ms  plan=${JSON.stringify(plan)}`);
  console.log(`RSS 推理后: ${rss()} MB`);

  const ok = await releaseLlmSession('探针2');
  console.log(`releaseLlmSession 返回 ${ok}   RSS 此刻: ${rss()} MB`);
  await sample('释放后');
}

main()
  .then(() => process.exit(0))
  .catch((e) => {
    console.error('探针崩溃:', e);
    process.exit(1);
  });
