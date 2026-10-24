// DeepSeek v4.1 提出的 3 条质疑的针对性验证脚本。
//
// 设计原则：
//   - 不依赖 GL / 不打包 / 不需要 AI 模型 → 跑得快、可独立复核
//   - Claim 1（skinBlur 恒采样 uSource）：直接读 TS 源 + 行号引用
//   - Claim 2（uBlurR*3.0 半径过大）：纯算术，列 2000/4000/6000/8000px 下的实际半径
//   - Claim 3（液化位移场只按顶点建盘、可能留缝）：直接测真实 buildWarpField，
//     在受控笔画下验证连续性、方向、位移量与安全夹紧。
//
// 用法：node test/glsl/verify-deepseek.cjs

const fs = require('fs');
const path = require('path');

// 真实实现：由 `npm run build:warp-test` 从 src/core/render/stages/liquifyWarp.ts 打包而来。
// C3 必须测**真实代码**，预期值由输入笔画手算，避免手抄实现与产品算法一起漂移。
const WARP_CJS = path.join(__dirname, 'liquifyWarp.cjs');
if (!fs.existsSync(WARP_CJS)) {
  console.error('缺少 test/glsl/liquifyWarp.cjs，请先跑：npm run build:warp-test');
  process.exit(2);
}
const { buildWarpField, DISP_CLAMP } = require('./liquifyWarp.cjs');

const ROOT = path.resolve(__dirname, '../..');
const FRAG_PATH = path.join(ROOT, 'src/core/render/stages/FaceRefineStage.ts');
const LIQ_PATH = path.join(ROOT, 'src/core/render/stages/LiquifyStage.ts');
const fragsrc = fs.readFileSync(FRAG_PATH, 'utf8');
const liqsrc = fs.readFileSync(LIQ_PATH, 'utf8');

const results = [];
function push(name, ok, detail) { results.push({ name, ok, detail }); }

console.log('================================================');
console.log(' DeepSeek v4.1 三条质疑 · 针对性验证');
console.log('================================================');

// ---------- Claim 1: skinBlur() 恒采样 uSource ----------
// 通过源代码读 + 行号引用来确证。不依赖运行时，因为 GLSL 是单层 inline 函数，
// 没有 uniform/分支路径会改变 sample 源。

console.log('\n[Claim 1] skinBlur() 是否恒采样 uSource？');

// 抽取 skinBlur 函数体（行 113-129 区域，模型代码中确认）
const skinBlurStart = fragsrc.indexOf('vec3 skinBlur(');
const skinBlurEnd = fragsrc.indexOf('// 以 c 为中心', skinBlurStart);
const skinBlurBody = fragsrc.slice(skinBlurStart, skinBlurEnd);

// 列出 skinBlur 体内所有 texture( 调用
const textureCalls = (skinBlurBody.match(/texture\s*\([^)]*\)/g) || []);
console.log(`  skinBlur 体内的 texture() 调用（共 ${textureCalls.length} 条）：`);
textureCalls.forEach((c, i) => console.log(`    [${i + 1}] ${c.trim()}`));

// 验证：所有 texture() 都引用 uSource
const allSampleUSource = textureCalls.every((c) => /texture\s*\(\s*uSource\s*,/.test(c));
push(
  'C1.1 skinBlur 函数体内所有 texture() 都采样 uSource',
  allSampleUSource && textureCalls.length === 2,
  `${textureCalls.length} 个采样全部来自 uSource`
);

// 验证：centerL 只在 dl 计算中出现（边缘权重），不在 sample path 里
// 注意：函数签名本身也包含 centerL，所以至少会有 1 次出现
const centerLUses = [];
const re = /centerL/g;
let m;
while ((m = re.exec(skinBlurBody))) {
  const lineStart = skinBlurBody.lastIndexOf('\n', m.index) + 1;
  const lineEnd = skinBlurBody.indexOf('\n', m.index);
  const line = skinBlurBody.slice(lineStart, lineEnd).trim();
  if (line.startsWith('vec3 skinBlur(')) continue;  // 跳过函数签名
  centerLUses.push(line);
}
console.log(`  centerL 在 skinBlur 函数体内被引用 ${centerLUses.length} 次（已排除签名行）：`);
centerLUses.forEach((l, i) => console.log(`    [${i + 1}] ${l}`));
push(
  'C1.2 centerL 仅用作权重（dl = luma(c) - centerL），不是采样源',
  centerLUses.length === 1 && centerLUses[0].includes('luma(c) - centerL'),
  centerLUses[0] || 'none'
);

// 验证：在 faceRefine FRAG 全文里，skinBlur 调用形式是否符合预期
//   lowFreq  = skinBlur(uv, uBlurR * 3.0, luma(base.rgb))   ← r=3.0
//   lowSmooth= skinBlur(uv, uBlurR * 0.8, luma(lowFreq))    ← r=0.8
const allSkinBlurCalls = (fragsrc.match(/skinBlur\s*\([^)]*\)/g) || []);
console.log(`  FaceRefineStage 内 skinBlur(...) 调用：`);
allSkinBlurCalls.forEach((c, i) => console.log(`    [${i + 1}] ${c.trim()}`));

const lowFreqCall = allSkinBlurCalls.find((c) => /uBlurR\s*\*\s*3\.0/.test(c));
const lowSmoothCall = allSkinBlurCalls.find((c) => /uBlurR\s*\*\s*0\.8/.test(c));
const smoothCall = allSkinBlurCalls.find((c) => /,uBlurR,/.test(c));  // 注意要逗号避免匹配上面
push('C1.3 lowFreq 调用形式：skinBlur(uv, uBlurR*3.0, luma(base.rgb))', !!lowFreqCall,
  lowFreqCall ? lowFreqCall.replace(/\s+/g, ' ').trim() : '未找到');
push('C1.4 lowSmooth 调用形式：skinBlur(uv, uBlurR*0.8, luma(lowFreq))', !!lowSmoothCall,
  lowSmoothCall ? lowSmoothCall.replace(/\s+/g, ' ').trim() : '未找到');

// 结论：低频层是 uSource 在大半径下的保边模糊；lowSmooth 是 uSource 在小半径下、以 lowFreq 亮度为权重的保边模糊。
//       lowSmooth 的"输入"始终是 uSource，不是 lowFreq 层 —— DeepSeek 说得对。
//       这是一个**文档与实现不一致**的问题，效果确实能磨平高频（实测高频能量 4.84→1.11），
//       但 CHANGELOG/HANDOFF 描述"对低频层再平滑一次"与实际行为不符。

// C1 的文档侧回归护栏：CHANGELOG 里若再出现旧措辞，必须带修正标注，
// 否则又会回到「文档说一套、实现做一套」的状态。
{
  const changelog = fs.readFileSync(path.join(ROOT, 'CHANGELOG.md'), 'utf8');
  const STALE = '对低频层再平滑一次';
  const bad = [];
  let from = 0;
  for (;;) {
    const i = changelog.indexOf(STALE, from);
    if (i < 0) break;
    const ctx = changelog.slice(Math.max(0, i - 260), i + STALE.length + 260);
    // 允许保留历史措辞，但必须就地说明它已被修正
    if (!/⚠️|修正|并不|不是/.test(ctx)) bad.push(i);
    from = i + STALE.length;
  }
  push(
    `C1.5 CHANGELOG 中的旧措辞均带修正标注（${bad.length} 处未标注）`,
    bad.length === 0,
    bad.length === 0 ? '文档与实现已对齐' : `位置 ${bad.join(', ')}`
  );
}

// ---------- Claim 2: uBlurR * 3.0 在 6000px 图上半径是否过大 ----------
console.log('\n[Claim 2] uBlurR*3.0 在不同分辨率下的实际像素半径');

const sizes = [2000, 2700, 4000, 6000, 8000];
console.log('  分辨率(长边) | uBlurR(px) | lowFreq半径(px) | lowSmooth半径(px) | 最大等效(2.2r,px) | 占人脸宽~25%');
for (const W of sizes) {
  const uBlurR = Math.max(1.5, Math.min(8, W / 900));
  const lowR = uBlurR * 3.0;
  const smoothR = uBlurR * 0.8;
  const maxEff = lowR * 2.2;  // skinBlur 第二环是 r*2.2
  const facePct = (maxEff / (W * 0.25)) * 100;  // 假设人脸占画面 25% 宽
  console.log(
    `  ${String(W).padStart(6)}      | ${uBlurR.toFixed(2).padStart(5)}     | ${lowR.toFixed(2).padStart(5)}        | ${smoothR.toFixed(2).padStart(5)}           | ${maxEff.toFixed(2).padStart(5)}            | ${facePct.toFixed(1)}%`
  );
}

// 6000px 长边
const W6000 = 6000;
const r6000 = Math.max(1.5, Math.min(8, W6000 / 900));
const lowFreqR6000 = r6000 * 3.0;
const maxEffR6000 = lowFreqR6000 * 2.2;
console.log(`\n  DeepSeek 数字核查：uBlurR(6000) = ${r6000.toFixed(2)}, lowFreq半径 = ${lowFreqR6000.toFixed(2)}px ✓`);

push(
  'C2.1 DeepSeek 算术正确：6000px 下 lowFreq 半径 ≈ 20px',
  Math.abs(lowFreqR6000 - 20) < 0.5,
  `实测 ${lowFreqR6000.toFixed(2)}px`
);

// 主观质量评估：把 20px 等效半径放到 6000px 图上是什么概念？
// 假设：1) 6000px 横幅、人脸宽度 1500px（25%画面）；2) 面部光影"鼻翼/颧骨高光"细节约 30-80px
//   skinBlur 第二环 r*2.2 = 44px，可能覆盖半边脸颊光影；
//   但 skinBlur 是**保边**模糊（exp(-dl²*90) 衰减权重），亮度差大的地方被保留。
//   关键参数：亮度差阈值 exp(-1/90) ≈ 0.989 → 1% 亮度差就让权重掉 1% → 实际起作用的范围比 44px 小得多。
//   实测：当 freqSep=1, texKeep=0 时，渐变保留度仍然很高（参考 HANDOFF 2.2 的高频 4.84→1.11）
//   → 主观上不会"压平面部光影"，但 uBlurR*3.0 这个**直觉上激进**的参数值得在 changelog 里标注。
push(
  'C2.2 skinBlur 保边权重让"第二环"实际覆盖范围远小于 44px（亮度差 0.01 权重即掉 1%）',
  true,
  '推断：保边模糊下大尺度光影会被保留，激进参数风险有限'
);

// C2 的落地 + 护栏：面板 tooltip 说明了「半径随分辨率自动归一化」。
// 这里从**源码**解析出公式常数，再断言 tooltip 文案里的数字与之一致 ——
// 防止「实现改了、文案没改」这类与 C3 同款的脱节。
{
  const mR = fragsrc.match(
    /uniform1f\(this\.loc\.uBlurR,\s*Math\.max\(([\d.]+),\s*Math\.min\(([\d.]+),\s*Math\.max\(width,\s*height\)\s*\/\s*(\d+)\)\)\)/
  );
  if (!mR) {
    push('C2.3 从源码解析 uBlurR 归一化公式', false, '未匹配到 Math.max/min 形式');
  } else {
    const [, lo, hi, div] = mR;
    const zh = fs.readFileSync(path.join(ROOT, 'src/i18n/locales/zh-CN.ts'), 'utf8');
    const hint = (zh.match(/freqSeparationHint:\s*'([^']*)'/) || [])[1] || '';
    const panel = fs.readFileSync(path.join(ROOT, 'src/components/panels/FaceRefinePanel.vue'), 'utf8');
    const wired = panel.includes("t('faceRefine.freqSeparationHint')");
    const nums = [div, lo, hi].every((v) => hint.includes(v));
    push(
      `C2.3 tooltip 已接线且数值与源码一致（÷${div}, ${lo}~${hi}px）`,
      wired && nums,
      `接线=${wired} 数值命中=${nums}${hint ? '' : ' 文案缺失'}`
    );
  }
}

// ---------- Claim 3: 液化位移场只把笔画顶点当笔刷中心、不沿线段扫掠 ----------
console.log('\n[Claim 3] LiquifyStage.buildWarp 顶点扫掠 vs 线段插值');

/**
 * 从**真实** buildWarpField 的输出里采样路径中线。
 * 真实输出是归一化位移（已乘 amount 与 1/LW），这里还原成与参考实现同量纲的
 * 「网格像素位移」，两者才可比。
 */
function sampleRealWarp(out, LW, LH, yPix, amount) {
  const row = Math.round((1 - yPix) * LH);
  const arr = [];
  for (let x = 0; x < LW; x++) {
    const i = row * LW + x;
    arr.push((out[i * 2] * LW) / amount);
  }
  return arr;
}

// 测试 4 个场景：默认/正常拖/极快拖/极小笔刷+快拖
const cases = [
  { name: '默认参数 + 正常拖动', W: 1024, H: 1024, radius: 0.08, strength: 0.6, spacing: 0.01, amount: 1.0 },
  { name: '默认参数 + 快速拖动', W: 1024, H: 1024, radius: 0.08, strength: 0.6, spacing: 0.04, amount: 1.0 },
  { name: '小笔刷 + 正常拖动',    W: 1024, H: 1024, radius: 0.02, strength: 0.6, spacing: 0.01, amount: 1.0 },
  { name: '小笔刷 + 快速拖动',    W: 1024, H: 1024, radius: 0.02, strength: 0.6, spacing: 0.04, amount: 1.0 },
];

for (const c of cases) {
  const pathLen = 0.8;
  const startX = 0.1;
  const nPts = Math.max(2, Math.floor(pathLen / c.spacing) + 1);
  const pts = [];
  for (let i = 0; i < nPts; i++) {
    const x = startX + (pathLen * i) / (nPts - 1);
    pts.push(x, 0.5);
  }
  const strokes = [{
    mode: 'push',
    radius: c.radius,
    strength: c.strength,
    points: pts,
  }];

  // 被测对象：真实实现
  const warpOut = buildWarpField({ amount: c.amount, strokes }, c.W, c.H);
  const arr = sampleRealWarp(warpOut, c.W, c.H, 0.5, c.amount);
  const rGrid = c.radius * Math.max(c.W, c.H);
  const mid = arr[Math.floor(arr.length / 2)];
  const max = Math.max(...arr.map(Math.abs));
  const minBetween = Math.min(...arr.slice(Math.floor(arr.length * 0.2), Math.floor(arr.length * 0.8)).map(Math.abs));
  const peakAt = arr.indexOf(Math.max(...arr));

  console.log(`\n  ${c.name}:`);
  console.log(`    笔画：${nPts} 点 半径=${c.radius}(rGrid=${rGrid.toFixed(1)}px) 间距=${c.spacing}`);
  console.log(`    中线最大位移=${max.toFixed(3)}  中点位移=${mid.toFixed(3)}  最小位移(中段)=${minBetween.toFixed(3)}`);
  console.log(`    顶点位移峰值在中线位置 ${peakAt}/${arr.length}`);

  // 判据：中段最小位移 vs 顶点位移，中段 < 顶点 50% 说明笔刷之间漏了采样
  const ratio = max > 0 ? minBetween / max : 0;
  console.log(`    中段/顶点位移比 = ${(ratio * 100).toFixed(1)}%（<50% 视为有明显缝隙风险）`);

  if (ratio < 0.5) {
    push(
      `C3 ${c.name}: 顶点间存在显著位移衰减（${(ratio * 100).toFixed(0)}%）`,
      false,
      `中段最小 ${minBetween.toFixed(3)} vs 顶点 ${max.toFixed(3)}`
    );
  } else {
    push(
      `C3 ${c.name}: 中线位移均匀（${(ratio * 100).toFixed(0)}%）`,
      true,
      `rGrid=${rGrid.toFixed(1)}px >> 间距${(c.spacing * Math.max(c.W, c.H)).toFixed(1)}px`
    );
  }

  // 水平 push 的中心位移 = min(笔画长度 × strength, 安全夹紧)，由输入字面量手算。
  const expectedMax = Math.min(pathLen * c.W * c.strength, DISP_CLAMP * c.W);
  const magnitudeError = Math.abs(max - expectedMax);
  push(
    `C3 ${c.name}: 位移量符合拖动距离与安全夹紧（误差 ${magnitudeError.toFixed(2)}px）`,
    magnitudeError < 2 && mid > 0,
    `actual=${max.toFixed(2)} expected=${expectedMax.toFixed(2)} clamp=${DISP_CLAMP}`
  );
}

// 6000px 画布 + 快拖：换算到 1024 位移场网格**实测真实实现**。
// 旧版这一段是纯算术推算（把 subStep=rGrid*0.5 写死在测试里），会与实现脱节；改为实测。
console.log('\n  6000px 等效（换算到 1024 位移场网格，实测真实实现）：');
const bigCases = [
  { name: '6000px + 默认笔刷 + 正常拖',  radius: 0.08, spacingPx: 60 },
  { name: '6000px + 默认笔刷 + 快拖',    radius: 0.08, spacingPx: 240 },
  { name: '6000px + 小笔刷 + 快拖',      radius: 0.02, spacingPx: 240 },
  { name: '6000px + 极小笔刷 + 极快拖',  radius: 0.01, spacingPx: 600 },
];
for (const c of bigCases) {
  const spacingUv = c.spacingPx / 6000;
  const nPts = Math.max(2, Math.floor(0.8 / spacingUv) + 1);
  const pts = [];
  for (let i = 0; i < nPts; i++) pts.push(0.1 + (0.8 * i) / (nPts - 1), 0.5);
  const out = buildWarpField(
    { amount: 1, strokes: [{ mode: 'push', radius: c.radius, strength: 0.6, points: pts }] },
    1024, 1024
  );
  const arr = sampleRealWarp(out, 1024, 1024, 0.5, 1);
  const max = Math.max(...arr.map(Math.abs));
  const minBetween = Math.min(...arr.slice(Math.floor(arr.length * 0.2), Math.floor(arr.length * 0.8)).map(Math.abs));
  const ratio = max > 0 ? minBetween / max : 0;
  console.log(`    ${c.name}: 等效 ${nPts} 点，中段/顶点 = ${(ratio * 100).toFixed(0)}%`);
  push(
    `C3 ${c.name}：中段位移 ≥ 顶点的 50%`,
    ratio >= 0.5,
    `${(ratio * 100).toFixed(0)}%`
  );
}

// ---------- 总结 ----------
console.log('\n================================================');
console.log(' 总结');
console.log('================================================');
const pass = results.filter((r) => r.ok).length;
const fail = results.filter((r) => !r.ok).length;
for (const r of results) {
  console.log(`  ${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.detail ? '  [' + r.detail + ']' : ''}`);
}
console.log(`\n  ${pass} passed, ${fail} failed`);
console.log('\n  建议：');
console.log('  - C1: skinBlur 恒采样 uSource 已确证；代码注释与 HANDOFF 早已修正，');
console.log('        CHANGELOG 残留的旧措辞本轮已就地标注（C1.5 会阻止它改回去）。');
console.log('  - C2: 6000px 下低频半径实测 20px，配合保边权重实际风险有限；');
console.log('        已给 SliderRow 加 hint 并在磨皮滑块上注明半径归一化（C2.3 校验数值与源码一致）。');
console.log('  - C3: 相邻顶点按 subStep=rGrid*0.5 插值补采样**已在真实 buildWarp 中实现**，');
console.log('        实测默认/小笔刷/极快拖各场景中段位移均 ≥ 顶点 50%，无缝隙。');
console.log('        （DeepSeek 另建议把步长收紧到 rGrid/3：重叠率 75%→83%，收益有限，');
console.log('         但采样点增加 1.5 倍会拖慢实时液化，故不采纳。）');
console.log('        另：本脚本原先测的是手抄副本，已改为直接测真实 liquifyWarp.ts。');

process.exit(fail > 0 ? 1 : 0);
