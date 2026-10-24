// asar 打包自检：确认渲染层构建产物真的被打进安装包
// 用法： node scripts/check-asar.mjs [asar路径] [--tier=basic|ai]
// 默认检查 release/win-unpacked/resources/app.asar；档位默认按 resources/ai-models/llm 自动判定。
//
// 两档的真实差异（2026-10-13 起）：**不再是**「basic 不带 ORT / 不带模型」。
// 对外档同样随包 ORT 与 redistribution=allowed 的模型，唯一的区别是自用档多带
// llm/（1.2GB 本地 LLM，对外档永不包含）且允许携带 redistribution=pending 的模型。
// 因此逐项 sha256 / 许可证校验两档都跑，只有「redistribution 门禁」按档位区分。
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import asar from '@electron/asar';
import { sha256File } from './tooling-io.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const candidates = [
  process.env.LUMEDIT_DIST_OUT
    ? resolve(process.env.LUMEDIT_DIST_OUT, 'win-unpacked/resources/app.asar')
    : null,
  'E:/lumedit-dist/win-unpacked/resources/app.asar',
  resolve(root, 'release/win-unpacked/resources/app.asar'),
].filter(Boolean);
const target = process.argv[2]
  ? resolve(process.argv[2])
  : candidates.find((candidate) => existsSync(candidate)) ?? candidates[candidates.length - 1];

if (!existsSync(target)) {
  console.error('[check-asar] 找不到 asar：' + target);
  console.error('[check-asar] 请先运行 npm run dist');
  process.exit(1);
}

const list = asar.listPackage(target).map((p) => String(p).split('\\').join('/'));
const hasHtml = list.includes('/dist/index.html');
const assetCount = list.filter((p) => p.startsWith('/dist/assets/')).length;
const hasMain = list.includes('/dist-electron/main.cjs');
const cwmPresetCount = list.filter((p) => p.startsWith('/dist/cwm/presets/')).length;
const hasCwmLogo = list.includes('/dist/cwm/cwm-logo.png');
const hasOrtUmd = list.includes('/dist/ort/ort.min.js');
const hasOrtWebgpu = list.includes('/dist/ort/ort.webgpu.min.js');
const hasOrtWasm = list.includes('/dist/ort/ort-wasm-simd-threaded.wasm');
const hasOrtJsep = list.includes('/dist/ort/ort-wasm-simd-threaded.jsep.wasm');
const ortCount = list.filter((p) => p.startsWith('/dist/ort/')).length;

// 档位：曾用「asar 内是否有 dist/ort」判定，2026-10-13 起对外档也带 ORT，该判据失效
// （会把对外档误判成自用档，从而**跳过 redistribution 门禁** —— 静默放过违规模型，最危险）。
// 改用 llm/ 判定，可用 --tier=basic|ai 显式覆盖。
const tierArg = (process.argv.find((a) => a.startsWith('--tier=')) ?? '').split('=')[1];
// 自动判定不能再看 dist/ort：对外档自 2026-10-13 起也携带 ORT 与 allowed 模型。
// 自用档的唯一特征是携带 llm/（1.2GB 本地 LLM，对外档永不包含）。
const aiModelsDirForDetect = resolve(dirname(target), 'ai-models');
const tier =
  tierArg === 'basic' || tierArg === 'ai'
    ? tierArg
    : existsSync(join(aiModelsDirForDetect, 'llm'))
      ? 'ai'
      : 'basic';
const isAi = tier === 'ai';

console.log('[check-asar] ' + target);
console.log('  档位：' + tier + (tierArg ? '（显式指定）' : '（按 ai-models/llm 自动判定）'));
console.log('  条目总数：' + list.length);
console.log('  /dist/index.html   ：' + (hasHtml ? 'OK' : '缺失'));
console.log('  /dist/assets/*     ：' + assetCount + ' 个');
console.log('  /dist-electron/main.cjs：' + (hasMain ? 'OK' : '缺失'));
console.log('  /dist/cwm/presets/*  ：' + cwmPresetCount + ' 个');
console.log('  /dist/cwm/cwm-logo.png：' + (hasCwmLogo ? 'OK' : '缺失'));
// 带了一半的 ORT 比不带更危险（能加载却跑不动），所以只要随包了就要求四个关键文件齐备。
const ortRequired = isAi || ortCount > 0;
const ortMark = (has) => (has ? 'OK' : ortRequired ? '缺失' : '未随包');
console.log('  /dist/ort/*        ：' + ortCount + ' 个（WebGPU UMD ' + ortMark(hasOrtWebgpu) + '，WASM UMD ' + ortMark(hasOrtUmd) + '，WASM ' + ortMark(hasOrtWasm) + '，JSEP ' + ortMark(hasOrtJsep) + '）');

// 内置 AI 模型（extraResources → resources/ai-models，asar 外）：清单、文件、sha256、许可证必须齐备。
//
// 两档共用同一套逐项校验。早先只在自用档跑、对外档直接跳过，结果核对安装包时
// 屏幕上只有「对外档未携带内置模型」一类结论、看不到任何明细 —— 而现在对外档
// 恰恰带着 6 个模型，最容易出错的 sha256 / 许可证那一环是留白的。
const aiDir = resolve(dirname(target), 'ai-models');
const aiMsgs = [];
let aiFail = false;
const manifestPath = join(aiDir, 'manifest.json');
/** 真的随包的模型条目（用于末尾汇总） */
const packedModels = [];

if (!existsSync(aiDir)) {
  if (isAi) {
    aiFail = true;
    aiMsgs.push('resources/ai-models 缺失');
  } else {
    aiMsgs.push('对外档未携带内置模型');
  }
} else if (!existsSync(manifestPath)) {
  // 随包了模型目录却没有清单 = 门禁对它完全失效，两档都算失败
  aiFail = true;
  aiMsgs.push('manifest.json 缺失（有模型目录却无清单，门禁对它失效）');
} else {
  try {
    const man = JSON.parse(readFileSync(manifestPath, 'utf8'));
    const total = (man.models ?? []).length;
    for (const m of man.models ?? []) {
      const fp = join(aiDir, m.file);
      if (!existsSync(fp)) {
        // 对外档可以只带 allowed 的子集；自用档应当齐备，缺了就是打包漏文件
        if (isAi) {
          aiFail = true;
          aiMsgs.push(`${m.featureId}: ${m.file} 缺失`);
        } else {
          aiMsgs.push(`${m.featureId}: 未随包（对外档可选，redistribution=${m.redistribution ?? '未标注'}）`);
        }
        continue;
      }
      packedModels.push(m);
      const digest = await sha256File(fp);
      const shaOK = digest === m.sha256;
      if (!shaOK) {
        aiFail = true;
        aiMsgs.push(`${m.featureId}: ${m.file} 校验和不符`);
      }
      const licOK = !m.licenseFile || existsSync(join(aiDir, m.licenseFile));
      if (!licOK) {
        aiFail = true;
        aiMsgs.push(`${m.featureId}: 许可证 ${m.licenseFile} 缺失`);
      }
      // ONNX 外部权重（.onnx.data / .data）：必须与主文件同目录、文件名不变、sha256 相符
      let dataOK = true;
      let dataSize = 0;
      for (const df of m.dataFiles ?? []) {
        const dfp = join(aiDir, df.file);
        if (!existsSync(dfp)) {
          aiFail = true;
          dataOK = false;
          aiMsgs.push(`${m.featureId}: 外部权重 ${df.file} 缺失`);
          continue;
        }
        const dfDigest = await sha256File(dfp);
        if (dfDigest !== df.sha256) {
          aiFail = true;
          dataOK = false;
          aiMsgs.push(`${m.featureId}: 外部权重 ${df.file} 校验和不符`);
        } else {
          dataSize += df.size ?? 0;
        }
      }
      // 一行说全：文件名 + 体积 + sha256 + 许可证 + 外部权重 + redistribution
      const parts = [
        `${((m.size ?? 0) + dataSize) / 1048576 >= 1 ? (((m.size ?? 0) + dataSize) / 1048576).toFixed(1) + 'MB' : Math.round(((m.size ?? 0) + dataSize) / 1024) + 'KB'}`,
        `sha256 ${shaOK ? 'OK' : 'BAD'}`,
        // licenseFile 是可选项（SPDX 与链接登记在 registry 的 license / licenseUrl 里），
        // 没填不等于不合规，措辞要写清楚，免得核对时误读成「许可证缺失」。
        m.licenseFile ? `随包 LICENSE ${licOK ? 'OK' : '缺失'}` : '无随包 LICENSE 文本（可选项；SPDX 见 registry）',
        (m.dataFiles ?? []).length ? `外部权重 ${dataOK ? 'OK' : 'BAD'}` : null,
        `redistribution=${m.redistribution ?? '未标注'}`,
      ].filter(Boolean);
      aiMsgs.push(`${m.featureId}: ${m.file} — ${parts.join(' · ')}`);
    }
    aiMsgs.push(`manifest 登记 ${total} 个模型，其中随包 ${packedModels.length} 个`);
  } catch (e) {
    aiFail = true;
    aiMsgs.push('manifest.json 解析失败：' + e.message);
  }
}
// ---- 档位不变量：对外 Release 档不得携带任何未获再分发授权的模型 ----
// 冒烟测试管源码层的 redistribution 标记，这里管**实际产物**，两道门互相独立。
// 引擎级模型目录（llm / style-embed）不在 manifest.json 的 models 里，单独列黑名单。
const ENGINE_DIRS_PENDING = ['llm', 'style-embed'];
if (!isAi && existsSync(aiDir)) {
  // 只有真的被打进包才算违规（Release 档可以只带 allowed 的子集）
  for (const m of packedModels) {
    if (m.redistribution !== 'allowed') {
      aiFail = true;
      aiMsgs.push(`档位违规：${m.featureId}（redistribution=${m.redistribution}）不应出现在对外档`);
    }
  }
  for (const d of ENGINE_DIRS_PENDING) {
    if (existsSync(join(aiDir, d))) {
      aiFail = true;
      aiMsgs.push(`档位违规：引擎模型目录 ${d}/ 不应出现在对外档（redistribution=pending）`);
    }
  }
  // 汇总一行，让「包里到底有没有 blocked/pending」不必靠人眼扫明细
  const risky = packedModels.filter((m) => m.redistribution !== 'allowed');
  const enginePacked = ENGINE_DIRS_PENDING.filter((d) => existsSync(join(aiDir, d)));
  aiMsgs.push(
    `汇总：随包 ${packedModels.length} 个模型，redistribution=allowed ${packedModels.length - risky.length} 个` +
      (risky.length ? `，非 allowed ${risky.length} 个（${risky.map((m) => m.featureId).join('、')}）` : '，无 blocked/pending') +
      (enginePacked.length ? `；引擎目录泄漏：${enginePacked.join('、')}` : '；无引擎模型目录泄漏')
  );
}
// 两档通用：磁盘上的模型文件必须全部登记在 manifest —— 防止「随包了但门禁不知道」的脱节
if (existsSync(aiDir) && existsSync(manifestPath)) {
  try {
    const man3 = JSON.parse(readFileSync(manifestPath, 'utf8'));
    const listed = new Set();
    for (const m of man3.models ?? []) {
      listed.add(m.file);
      for (const df of m.dataFiles ?? []) listed.add(df.file);
    }
    for (const f of readdirSync(aiDir)) {
      if (!/\.(onnx|data)$/i.test(f)) continue;
      if (!statSync(join(aiDir, f)).isFile()) continue;
      if (!listed.has(f)) {
        aiFail = true;
        aiMsgs.push(`未登记模型：${f} 在磁盘上但不在 manifest.json（门禁对它失效）`);
      }
    }
  } catch {
    /* manifest 解析失败已在上面报过 */
  }
}

// ---- 随附许可：随包了模型就必须随附许可原文与归属声明 ----
// Apache-2.0 §4 与 MIT 都把「随附许可文本 + 保留归属声明」作为再分发的条件。
// 曾经两档都只带模型、不带这些文件 —— 等于不满足许可条款，不能对外发布。
const resDir = dirname(target);
const noticesPath = join(resDir, 'THIRD_PARTY_NOTICES.md');
const licensesDir = join(resDir, 'licenses');
const hasNotices = existsSync(noticesPath);
const noticesText = hasNotices ? readFileSync(noticesPath, 'utf8') : '';
if (packedModels.length > 0) {
  if (!hasNotices) {
    aiFail = true;
    aiMsgs.push('随附文件缺失：THIRD_PARTY_NOTICES.md 不在包内（再分发须带归属声明）');
  }
  if (!existsSync(licensesDir)) {
    aiFail = true;
    aiMsgs.push('随附文件缺失：licenses/ 不在包内（再分发须带许可原文）');
  } else {
    aiMsgs.push(`随附许可：licenses/ ${readdirSync(licensesDir).length} 份`);
  }
  // 每个随包模型都要能在 NOTICES 里按文件名找到归属条目 —— 防止「模型进了包、声明没跟上」
  for (const m of packedModels) {
    if (!noticesText.includes(m.file)) {
      aiFail = true;
      aiMsgs.push(`归属缺失：${m.file} 随包，但 THIRD_PARTY_NOTICES.md 里没有它的条目`);
    }
  }
}

console.log('  resources/ai-models（内置模型）：');
for (const line of aiMsgs) console.log('    ' + line);

// RAW worker 零原生依赖自检：历史 bug —— rawWorker 用 sharp 编码 PNG，而纯净版（basic tier）
// 不打包 sharp，导致打开 RAW 自动载入原片时报 Cannot find module 'sharp'（模块加载期即崩）。
// 这里直接读 asar 内的产物断言，把问题拦在发布前。
let rawWorkerMsg = '缺失';
let rawWorkerFail = false;
if (list.includes('/dist-electron/rawWorker.cjs')) {
  try {
    const src = asar.extractFile(target, 'dist-electron/rawWorker.cjs').toString('utf8');
    const sharpRefs = (src.match(/require\(\s*["']sharp["']\s*\)/g) ?? []).length;
    rawWorkerFail = sharpRefs > 0;
    rawWorkerMsg = sharpRefs > 0 ? `含 ${sharpRefs} 处 sharp 引用（纯净版会崩）` : '无 sharp 引用 OK';
  } catch (e) {
    rawWorkerFail = true;
    rawWorkerMsg = '读取失败：' + e.message;
  }
} else {
  rawWorkerFail = true;
}
console.log('  /dist-electron/rawWorker.cjs：' + rawWorkerMsg);

// 渲染层 / 水印工作室：两档都必须齐备
const coreMissing = [];
if (!hasHtml) coreMissing.push('/dist/index.html');
if (assetCount === 0) coreMissing.push('/dist/assets/*');
if (!hasMain) coreMissing.push('/dist-electron/main.cjs');
if (cwmPresetCount === 0) coreMissing.push('/dist/cwm/presets/*');
if (!hasCwmLogo) coreMissing.push('/dist/cwm/cwm-logo.png');
// ONNX Runtime：两档现在都随包，故只要带了一半就要求齐备（判据见上文 ortRequired）
if (ortRequired) {
  if (!hasOrtUmd) coreMissing.push('/dist/ort/ort.min.js');
  if (!hasOrtWebgpu) coreMissing.push('/dist/ort/ort.webgpu.min.js');
  if (!hasOrtWasm) coreMissing.push('/dist/ort/ort-wasm-simd-threaded.wasm');
  if (!hasOrtJsep) coreMissing.push('/dist/ort/ort-wasm-simd-threaded.jsep.wasm');
}
if (coreMissing.length > 0) {
  console.error('[check-asar] 失败：以下资源未打进 asar —— ' + coreMissing.join('、'));
  console.error('[check-asar] 常见原因：electron-builder 未读取对应档位的配置文件，');
  console.error('[check-asar] 导致输出目录落在 Vite 的 dist/ 下而被自动排除。');
  process.exit(1);
}
if (aiFail) {
  console.error('[check-asar] 失败：内置 AI 模型资源缺失或校验不符。');
  process.exit(1);
}
if (rawWorkerFail) {
  console.error('[check-asar] 失败：rawWorker 仍依赖 sharp —— 纯净版（basic tier）会报 Cannot find module。');
  process.exit(1);
}
console.log(
  '[check-asar] 通过：渲染层、主进程、RAW worker 已打包' +
    (isAi
      ? `，内置 AI 模型 ${packedModels.length} 个校验一致。`
      : packedModels.length
        ? `（对外档：ORT 随包，${packedModels.length} 个模型逐个核对 sha256 / 许可证 / redistribution，全部 allowed）。`
        : '（对外档：未携带内置模型）。')
);
