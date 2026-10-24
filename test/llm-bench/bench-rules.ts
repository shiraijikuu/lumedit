// 临时实测：同一批指令，只走「规则 / 语义」链路（parseEditPlan），看能接住多少条。
// 目的：量化关掉本地 LLM 之后还剩多少，即 LLM 的边际价值。
// 判据只看「有没有接住」（给出区域调整或全局风格），不判方向对错——
// 这两个链路返回的 plan 结构不同，无法直接套用 bench.ts 的严格判据。
import { parseEditPlan } from '../../electron/aiNative/aiEditAssistant';

type Case = { text: string; group: 'area' | 'color' | 'ops' | 'actions' };

// 指令文本与 bench.ts 的四组用例一一对应（46 条）
const CASES: Case[] = [
  // ---- 通用集（区域）----
  { text: '把天空调蓝一点', group: 'area' },
  { text: '人像皮肤再白一点，嘴唇红一点', group: 'area' },
  { text: '加点胶片感，整体压暗一点', group: 'area' },
  { text: '背景虚化，人物更突出', group: 'area' },
  { text: '建筑提高对比度，冷一点', group: 'area' },
  { text: '前景饱和度降低，主体亮一点', group: 'area' },
  // ---- 调色专项 ----
  { text: '整体调亮一点', group: 'color' },
  { text: '画面压暗一点，增加氛围感', group: 'color' },
  { text: '颜色太淡了，鲜艳一点', group: 'color' },
  { text: '太艳了，饱和度降一点', group: 'color' },
  { text: '画面偏黄，想冷一点', group: 'color' },
  { text: '想要暖一点的阳光感', group: 'color' },
  { text: '照片发灰，不够通透', group: 'color' },
  { text: '整体偏绿，帮我修正一下', group: 'color' },
  { text: '日系小清新风格', group: 'color' },
  { text: '港风复古色调', group: 'color' },
  { text: '天空不够蓝，再蓝一点', group: 'color' },
  { text: '人脸肤色偏黄，调白净一点', group: 'color' },
  { text: '背景压暗，突出人物', group: 'color' },
  { text: '稍微调一点点就行，别太夸张', group: 'color' },
  { text: '把高光压下来', group: 'color' },
  { text: '提亮阴影部分', group: 'color' },
  { text: '天空换成紫红色', group: 'color' },
  // ---- AI 功能（ops）----
  { text: '照片噪点太多了，降个噪', group: 'ops' },
  { text: '帮我降噪，再整体提亮一点', group: 'ops' },
  { text: '这张图有点糊，变清晰一些', group: 'ops' },
  { text: '把人物从背景里抠出来', group: 'ops' },
  { text: '抠图，背景换成白色', group: 'ops' },
  { text: '照片不够锐，锐化一下', group: 'ops' },
  { text: '帮我把背景里那个路人去掉', group: 'ops' },
  { text: '整体调亮一点', group: 'ops' },
  { text: '把天空调蓝一点', group: 'ops' },
  { text: '加点胶片感', group: 'ops' },
  { text: '太暗了，提亮并降噪', group: 'ops' },
  // ---- 确定性动作（actions）----
  { text: '把图顺时针转90度', group: 'actions' },
  { text: '水平翻转一下', group: 'actions' },
  { text: '裁成正方形', group: 'actions' },
  { text: '裁成16:9', group: 'actions' },
  { text: '一键优化一下', group: 'actions' },
  { text: '套个经典黑白的滤镜', group: 'actions' },
  { text: '用Kodak 2383这个滤镜', group: 'actions' },
  { text: '导出成JPG', group: 'actions' },
  { text: '恢复原图', group: 'actions' },
  { text: '整体调亮一点', group: 'actions' },
  { text: '降个噪', group: 'actions' },
  { text: '把天空调蓝一点', group: 'actions' },
];

async function main(): Promise<void> {
  const stat: Record<string, { hit: number; total: number }> = {
    area: { hit: 0, total: 0 },
    color: { hit: 0, total: 0 },
    ops: { hit: 0, total: 0 },
    actions: { hit: 0, total: 0 },
  };

  for (const c of CASES) {
    let hit = false;
    let detail = '';
    try {
      const plan = (await parseEditPlan(c.text)) as unknown as {
        globalStyle?: string | null;
        regionalAdjusts?: Array<{ region?: { key?: string }; adjustments?: unknown[] }>;
      } | null;
      const regions = (plan?.regionalAdjusts ?? []).map((r) => r.region?.key ?? '?');
      const style = plan?.globalStyle ?? '';
      hit = !!plan && (regions.length > 0 || !!style);
      detail = `区域=[${regions.join(',')}] 风格=${style || '(无)'}`;
    } catch (e) {
      detail = 'err=' + (e as Error).message;
    }
    stat[c.group].total += 1;
    if (hit) stat[c.group].hit += 1;
    console.log(`[${hit ? '接住' : '没接住'}] (${c.group}) ${c.text}  ->  ${detail}`);
  }

  console.log('\n=== 只走规则/语义链路（无 LLM）===');
  let hit = 0;
  let total = 0;
  for (const [g, s] of Object.entries(stat)) {
    console.log(`  ${g}: ${s.hit}/${s.total}`);
    hit += s.hit;
    total += s.total;
  }
  console.log(`  合计: ${hit}/${total}`);
}

main()
  .then(() => process.exit(0))
  .catch((e) => {
    console.error('bench-rules 崩溃:', e);
    process.exit(1);
  });
