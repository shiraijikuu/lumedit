// 临时探针 3：验证「空闲超时自动释放」这条路径（用户实际会走的那条）真的能把内存还回去。
// 上一版证明显式 dispose 后约 5 秒 RSS 从 5.1GB 降到 100MB，
// 但空闲路径是定时器触发的，必须单独确认。
//
// 用法：LUMEDIT_LLM_IDLE_MS=5000 node dist-electron/llm-mem-probe3.cjs
import { parseEditInstruction } from '../../electron/aiNative/llmEngine';

const MB = 1048576;
const rss = (): number => Math.round(process.memoryUsage().rss / MB);
const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

async function main(): Promise<void> {
  console.log(`RSS 起始: ${rss()} MB   空闲阈值=${process.env.LUMEDIT_LLM_IDLE_MS}ms`);
  const t = Date.now();
  const plan = await parseEditInstruction('照片噪点太多了，降个噪');
  console.log(`推理 ${Date.now() - t}ms  plan=${JSON.stringify(plan)}`);
  console.log(`RSS 推理刚结束: ${rss()} MB`);

  const seq: number[] = [];
  for (let i = 0; i < 14; i++) {
    await wait(5000);
    seq.push(rss());
  }
  console.log(`空闲后采样(每5s，共70s): ${seq.join(' ')}`);
}

main()
  .then(() => process.exit(0))
  .catch((e) => {
    console.error('探针崩溃:', e);
    process.exit(1);
  });
