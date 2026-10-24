// 临时探针：量本地大模型的内存账——加载后涨多少、空闲释放后掉多少、再次加载要多久。
// 用法：LUMEDIT_LLM_IDLE_MS=15000 node dist-electron/llm-mem-probe.cjs
import { parseEditInstruction, releaseLlmSession } from '../../electron/aiNative/llmEngine';

const MB = 1048576;
const rss = (): number => Math.round(process.memoryUsage().rss / MB);
const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

async function main(): Promise<void> {
  const idleMs = Number(process.env.LUMEDIT_LLM_IDLE_MS || 0);
  console.log(`RSS 起始: ${rss()} MB   空闲释放阈值=${idleMs}ms`);

  let t = Date.now();
  const p1 = await parseEditInstruction('照片噪点太多了，降个噪');
  console.log(`第一条 ${Date.now() - t}ms  plan=${JSON.stringify(p1)}`);
  console.log(`RSS 加载并推理后: ${rss()} MB`);

  if (idleMs > 0) {
    await wait(idleMs + 3000);
    console.log(`RSS 空闲释放后: ${rss()} MB`);

    t = Date.now();
    const p2 = await parseEditInstruction('把天空调蓝一点');
    console.log(`第二条（需重新加载）${Date.now() - t}ms  plan=${JSON.stringify(p2)}`);
    console.log(`RSS 再次加载后: ${rss()} MB`);
  }

  await releaseLlmSession('探针结束');
  // 内存归还需要时间：dispose 后立刻读 RSS 会读到没降的假象，多等一会儿
  await wait(25000);
  console.log(`RSS 显式释放后（等待 25s）: ${rss()} MB`);
}

main()
  .then(() => process.exit(0))
  .catch((e) => {
    console.error('探针崩溃:', e);
    process.exit(1);
  });
