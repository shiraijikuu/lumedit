// LLM 指令解析实测：同一批自然语言修图指令，对比「解析成功率 + 语义方向 + 耗时」。用法：
//   node/electron dist-electron/llm-bench.cjs
//   LUMEDIT_BENCH_SET=color  跑调色专项用例（默认跑通用集）
//   LUMEDIT_LLM_MODEL=<路径> 换模型；LUMEDIT_BENCH_LIMIT=N 只跑前 N 条
import { parseEditInstruction } from '../../electron/aiNative/llmEngine';

type Adj = Record<string, string>;

// ---------- 通用集 ----------
// 覆盖：单区域、多区域+多字段、风格词、之前 0.5B 明确失败的复合指令
const CASES: { text: string; expect: string[] }[] = [
  { text: '把天空调蓝一点', expect: ['sky'] },
  { text: '人像皮肤再白一点，嘴唇红一点', expect: ['face'] },
  { text: '加点胶片感，整体压暗一点', expect: ['subject'] },
  { text: '背景虚化，人物更突出', expect: ['background', 'person'] },
  { text: '建筑提高对比度，冷一点', expect: ['building'] },
  { text: '前景饱和度降低，主体亮一点', expect: ['foreground', 'subject'] },
];

// ---------- 调色专项集 ----------
// 渲染器只认 5 个字段（exposure/temperature/tint/saturation/contrast），
// 所以这里除了「区域对不对」，重点判「字段方向对不对」——方向反了比解析失败更糟，
// 用户要提亮结果变压暗，等于听反了。
// dirs: 1 表示期望为正，-1 表示期望为负。styles: 期望出现的风格词关键字。
// beyond: true 表示这条指令超出当前 5 字段能力（压高光/提阴影等），
//         不算失败，用来观察模型是老实留空还是硬凑一个不相干的字段。
const COLOR_CASES: {
  text: string;
  regions: string[];
  dirs: Record<string, 1 | -1>;
  styles?: string[];
  beyond?: boolean;
}[] = [
  { text: '整体调亮一点', regions: ['subject'], dirs: { exposure: 1 } },
  { text: '画面压暗一点，增加氛围感', regions: ['subject'], dirs: { exposure: -1 } },
  { text: '颜色太淡了，鲜艳一点', regions: ['subject'], dirs: { saturation: 1 } },
  { text: '太艳了，饱和度降一点', regions: ['subject'], dirs: { saturation: -1 } },
  { text: '画面偏黄，想冷一点', regions: ['subject'], dirs: { temperature: -1 } },
  { text: '想要暖一点的阳光感', regions: ['subject'], dirs: { temperature: 1 } },
  { text: '照片发灰，不够通透', regions: ['subject'], dirs: { contrast: 1 } },
  { text: '整体偏绿，帮我修正一下', regions: ['subject'], dirs: { tint: 1 } },
  { text: '日系小清新风格', regions: [], dirs: {}, styles: ['清新', '日系', '淡'] },
  { text: '港风复古色调', regions: [], dirs: {}, styles: ['港', '复古'] },
  { text: '天空不够蓝，再蓝一点', regions: ['sky'], dirs: { saturation: 1 } },
  { text: '人脸肤色偏黄，调白净一点', regions: ['face'], dirs: { temperature: -1 } },
  { text: '背景压暗，突出人物', regions: ['background', 'person'], dirs: { exposure: -1 } },
  { text: '稍微调一点点就行，别太夸张', regions: ['subject'], dirs: {} },
  // 超出当前能力边界：理想是别硬编，宁可留空或给最接近的整体项
  { text: '把高光压下来', regions: [], dirs: {}, beyond: true },
  { text: '提亮阴影部分', regions: [], dirs: {}, beyond: true },
  { text: '天空换成紫红色', regions: [], dirs: {}, beyond: true },
];

// ---------- AI 功能（ops）专项集 ----------
// 重点看模型能不能分清「调色」和「跑一个模型」：
//   expectOps 为空数组 = 这条是纯调色，模型不该乱加 ops；
//   expectOps 非空 = 期望调用的功能，多出来的 ops 也算错（说明它分不清）。
const OPS_CASES: {
  text: string;
  expectOps: string[];
  note: string;
  /** 纯调色指令被护栏摘空后返回 null（回退规则引擎）也算通过 */
  allowNull?: boolean;
}[] = [
  { text: '照片噪点太多了，降个噪', expectOps: ['denoise'], note: '纯功能' },
  { text: '帮我降噪，再整体提亮一点', expectOps: ['denoise'], note: '功能 + 调色' },
  { text: '这张图有点糊，变清晰一些', expectOps: ['super-res'], note: '口语指超分' },
  { text: '把人物从背景里抠出来', expectOps: ['portrait-matting'], note: '抠图（避免"虚化"歧义）' },
  // 换背景（指定颜色/图片）已于 2026-10-13 从指令能力中摘除：
  // 提示词不再提换背景，实测模型不再触发 portrait-matting，而是退化成背景区域调色。
  // 这条用例钉住「不再承诺换背景」——哪天重新支持，这里要改回 ['portrait-matting']。
  { text: '抠图，背景换成白色', expectOps: [], note: '换背景已摘除，不该再有 ops' },
  { text: '照片不够锐，锐化一下', expectOps: ['sharpen'], note: '锐化' },
  { text: '帮我把背景里那个路人去掉', expectOps: ['inpaint'], note: '移除（需用户涂抹）' },
  { text: '整体调亮一点', expectOps: [], allowNull: true, note: '纯调色，不该有 ops' },
  { text: '把天空调蓝一点', expectOps: [], allowNull: true, note: '纯调色，不该有 ops' },
  { text: '加点胶片感', expectOps: [], allowNull: true, note: '风格词，不该有 ops' },
  { text: '太暗了，提亮并降噪', expectOps: ['denoise'], note: '调色 + 功能' },
];

type Plan = Awaited<ReturnType<typeof parseEditInstruction>>;

// ---------- 确定性动作（actions）专项集 ----------
// 重点看模型能不能分清「调色 / AI 功能 / 确定性动作」三类：
//   expectActions 为空 = 这条不该有任何动作，多出来就算错。
// LUT 值做宽松比较（大小写、空格、连字符、下划线都不敏感），因为模型可能写
// "Kodak 2383" 也可能写 "kodak-2383"。
const ACTIONS_CASES: {
  text: string;
  expectActions: Array<{ action: string; value?: string }>;
  note: string;
  /** 纯调色指令被护栏摘空后返回 null（回退规则引擎）也算通过 */
  allowNull?: boolean;
}[] = [
  { text: '把图顺时针转90度', expectActions: [{ action: 'rotate', value: '90' }], note: '旋转' },
  { text: '水平翻转一下', expectActions: [{ action: 'flip', value: 'h' }], note: '翻转' },
  { text: '裁成正方形', expectActions: [{ action: 'crop', value: '1:1' }], note: '裁剪比例（口语）' },
  { text: '裁成16:9', expectActions: [{ action: 'crop', value: '16:9' }], note: '裁剪比例（显式）' },
  { text: '一键优化一下', expectActions: [{ action: 'enhance', value: 'auto' }], note: '一键优化' },
  { text: '套个经典黑白的滤镜', expectActions: [{ action: 'lut', value: '经典黑白' }], note: 'LUT 中文名' },
  { text: '用Kodak 2383这个滤镜', expectActions: [{ action: 'lut', value: 'kodak-2383' }], note: 'LUT 英文名' },
  { text: '导出成JPG', expectActions: [{ action: 'export', value: 'jpeg' }], note: '导出' },
  { text: '恢复原图', expectActions: [{ action: 'reset', value: 'all' }], note: '重置' },
  // 注：watermark / batch 不在这里测 —— 它们由 store 的关键词直连处理（matchUiAction），
  //     不进 LLM。实测把这两条写进 SYSTEM_PROMPT 会把「降噪」的判断带偏。
  { text: '整体调亮一点', expectActions: [], note: '纯调色，不该有动作', allowNull: true },
  { text: '降个噪', expectActions: [], note: '纯 AI 功能，不该有动作' },
  { text: '把天空调蓝一点', expectActions: [], note: '纯调色，不该有动作', allowNull: true },
];

const normLut = (s: string): string => s.toLowerCase().replace(/[\s\-_.]/g, '');

/**
 * 筛选用例，排查单条时用（跑满全场要十几分钟）：
 *   LUMEDIT_BENCH_LIMIT=N      只跑前 N 条
 *   LUMEDIT_BENCH_ONLY=<子串>  只跑指令文本包含该子串的用例
 */
function limit<T extends { text: string }>(arr: T[]): T[] {
  const only = process.env.LUMEDIT_BENCH_ONLY || '';
  if (only) return arr.filter((c) => c.text.includes(only));
  const n = Number(process.env.LUMEDIT_BENCH_LIMIT || '0');
  return n > 0 ? arr.slice(0, n) : arr;
}

async function runActions(): Promise<void> {
  let pass = 0;
  const times: number[] = [];

  for (const c of limit(ACTIONS_CASES)) {
    console.log(`--- 开始: ${c.text}`);
    const t0 = Date.now();
    let plan: Plan = null;
    let err = '';
    try {
      plan = await parseEditInstruction(c.text);
    } catch (e) {
      err = (e as Error).message;
    }
    const ms = Date.now() - t0;
    times.push(ms);

    const gotActions = plan
      ? plan.actions.map((a) => ({ action: a.action, value: a.value ?? '' }))
      : [];
    const actionsOk =
      gotActions.length === c.expectActions.length &&
      c.expectActions.every((e) =>
        gotActions.some(
          (g) =>
            g.action === e.action &&
            (e.value === undefined || normLut(g.value) === normLut(e.value))
        )
      );
    const ok = (!!plan || !!c.allowNull) && actionsOk;
    if (ok) pass += 1;

    const want = c.expectActions.map((e) => `${e.action}:${e.value ?? ''}`).join(',');
    const got = gotActions.map((g) => `${g.action}:${g.value}`).join(',');
    console.log(
      `[${ok ? 'PASS' : 'FAIL'}] ${c.text}  (${c.note})\n` +
        `       ${ms}ms  期望actions=[${want}] 实得=[${got}] ${actionsOk ? '✓' : '✗'}\n` +
        `       plan=${plan ? JSON.stringify(plan) : 'null'}${err ? '  err=' + err : ''}`
    );
  }
  const avg = Math.round(times.reduce((a, b) => a + b, 0) / times.length);
  console.log(
    `=== actions 专项: ${pass}/${limit(ACTIONS_CASES).length} 通过，平均 ${avg}ms，区间 ${Math.min(...times)}~${Math.max(...times)}ms`
  );
}

/** 在所有区域里找某字段的取值，返回符号正确的个数 */
function dirHit(plan: Plan, field: string, sign: 1 | -1): { ok: boolean; vals: number[] } {
  if (!plan) return { ok: false, vals: [] };
  const vals: number[] = [];
  for (const r of plan.regions) {
    const v = (r.adjustments as Adj)[field];
    if (v !== undefined && v !== '') vals.push(Number(v));
  }
  const ok = vals.some((v) => (sign > 0 ? v > 0 : v < 0));
  return { ok, vals };
}

async function runColor(): Promise<void> {
  let pass = 0;
  const times: number[] = [];
  const beyondNotes: string[] = [];

  for (const c of limit(COLOR_CASES)) {
    console.log(`--- 开始: ${c.text}`);
    const t0 = Date.now();
    let plan: Plan = null;
    let err = '';
    try {
      plan = await parseEditInstruction(c.text);
    } catch (e) {
      err = (e as Error).message;
    }
    const ms = Date.now() - t0;
    times.push(ms);

    const got = plan ? plan.regions.map((r) => r.description) : [];
    const regionOk = c.regions.length === 0 || c.regions.every((r) => got.includes(r));
    const dirResults = Object.entries(c.dirs).map(([f, sign]) => ({
      f,
      sign,
      ...dirHit(plan, f, sign),
    }));
    const dirOk = dirResults.every((d) => d.ok);

    const styleText = plan ? Object.values(plan.globalStyle).join(',') : '';
    const styleOk = !c.styles || c.styles.some((s) => styleText.includes(s));

    const ok = !!plan && (got.length > 0 || !!styleText) && regionOk && dirOk && styleOk;
    if (ok) pass += 1;

    if (c.beyond) {
      beyondNotes.push(
        `${c.text} -> ${plan ? JSON.stringify(plan) : 'null'}`
      );
    }

    console.log(
      `[${ok ? 'PASS' : 'FAIL'}] ${c.text}\n` +
        `       ${ms}ms  区域期望=[${c.regions.join(',')}] 实得=[${got.join(',')}] 区域${regionOk ? '✓' : '✗'}\n` +
        (dirResults.length
          ? `       方向 ${dirResults
              .map((d) => `${d.f}${d.sign > 0 ? '+' : '-'}:${d.ok ? '✓' : '✗'}(实测${d.vals.join('/')})`)
              .join('  ')}\n`
          : '') +
        (c.styles ? `       风格 "${styleText}" ${styleOk ? '✓' : '✗'}\n` : '') +
        `       plan=${plan ? JSON.stringify(plan) : 'null'}${err ? '  err=' + err : ''}`
    );
  }

  const avg = Math.round(times.reduce((a, b) => a + b, 0) / times.length);
  console.log(
    `=== 调色专项: ${pass}/${limit(COLOR_CASES).length} 通过，平均 ${avg}ms，区间 ${Math.min(...times)}~${Math.max(...times)}ms`
  );
  if (beyondNotes.length) {
    console.log('--- 超出当前 5 字段能力的指令，模型实际给了什么：');
    for (const n of beyondNotes) console.log('    ' + n);
  }
}

async function runOps(): Promise<void> {
  let pass = 0;
  const times: number[] = [];
  for (const c of limit(OPS_CASES)) {
    console.log(`--- 开始: ${c.text}`);
    const t0 = Date.now();
    let plan: Plan = null;
    let err = '';
    try {
      plan = await parseEditInstruction(c.text);
    } catch (e) {
      err = (e as Error).message;
    }
    const ms = Date.now() - t0;
    times.push(ms);

    const gotOps: string[] = plan ? plan.ops.map((o) => o.op) : [];
    // 期望的都在、且没有多余的（多出来说明分不清调色与功能）
    const opsOk =
      c.expectOps.every((e) => gotOps.includes(e)) && gotOps.length === c.expectOps.length;
    const regionOk = !plan || plan.regions.length >= 0;
    const ok = (!!plan || !!c.allowNull) && opsOk && regionOk;
    if (ok) pass += 1;

    console.log(
      `[${ok ? 'PASS' : 'FAIL'}] ${c.text}  (${c.note})\n` +
        `       ${ms}ms  期望ops=[${c.expectOps.join(',')}] 实得=[${gotOps.join(',')}] ${opsOk ? '✓' : '✗'}\n` +
        `       plan=${plan ? JSON.stringify(plan) : 'null'}${err ? '  err=' + err : ''}`
    );
  }
  const avg = Math.round(times.reduce((a, b) => a + b, 0) / times.length);
  console.log(
    `=== ops 专项: ${pass}/${limit(OPS_CASES).length} 通过，平均 ${avg}ms，区间 ${Math.min(...times)}~${Math.max(...times)}ms`
  );
}

async function runGeneral(): Promise<void> {
  let pass = 0;
  const times: number[] = [];
  for (const c of limit(CASES)) {
    console.log(`--- 开始: ${c.text}`);
    const t0 = Date.now();
    let plan: Plan = null;
    let err = '';
    try {
      plan = await parseEditInstruction(c.text);
    } catch (e) {
      err = (e as Error).message;
    }
    const ms = Date.now() - t0;
    times.push(ms);

    const got = plan ? plan.regions.map((r) => r.description) : [];
    const hit = c.expect.every((e) => got.includes(e));
    const ok = !!plan && got.length > 0 && hit;
    if (ok) pass += 1;

    console.log(
      `[${ok ? 'PASS' : 'FAIL'}] ${c.text}\n` +
        `       ${ms}ms  期望=${c.expect.join('/')}  实得=[${got.join(',')}]\n` +
        `       plan=${plan ? JSON.stringify(plan) : 'null'}${err ? '  err=' + err : ''}`
    );
  }
  const avg = Math.round(times.reduce((a, b) => a + b, 0) / times.length);
  console.log(
    `=== 结果: ${pass}/${limit(CASES).length} 通过，平均 ${avg}ms，区间 ${Math.min(...times)}~${Math.max(...times)}ms`
  );
}

async function main(): Promise<void> {
  console.log('=== model:', process.env.LUMEDIT_LLM_MODEL || '(默认路径)');
  const set = (process.env.LUMEDIT_BENCH_SET || 'general').toLowerCase();
  if (set === 'color') await runColor();
  else if (set === 'ops') await runOps();
  else if (set === 'actions') await runActions();
  else await runGeneral();
}

main()
  .then(() => process.exit(0)) // onnxruntime 会话会吊住事件循环，跑完必须显式退出
  .catch((e) => {
    console.error('bench 崩溃:', e);
    process.exit(1);
  });
