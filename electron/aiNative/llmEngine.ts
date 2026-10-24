// llmEngine.ts：本地 LLM 推理引擎（Qwen2.5-1.5B-Instruct q4f16，KV cache 增量解码）
import * as ort from 'onnxruntime-node';
import os from 'node:os';
import path from 'node:path';
import { app } from 'electron';
import { loadTokenizer, tokenize, decode } from './llmTokenizer';
import { parsePlanText, dropUnrequestedActions } from './editPlanSchema';

// 模型路径：开发环境用 build/，打包后用 resources/。
// LUMEDIT_LLM_MODEL 可指向任意 .onnx（换模型/做 A/B 实测时用，不改代码）。
const MODEL_PATH =
  process.env.LUMEDIT_LLM_MODEL ||
  (app.isPackaged
    ? path.join(process.resourcesPath, 'ai-models', 'llm', 'model_q4f16.onnx')
    : path.join(__dirname, '../build/ai-models/llm/model_q4f16.onnx'));

/**
 * 结构参数从模型同目录的 config.json 读，不再写死。
 * 0.5B 是 24 层 / 2 KV 头 / 64 维，1.5B 是 28 层 / 2 KV 头 / 128 维——
 * 写死的话换模型直接算错（层数不对会取不到 present，头维不对 KV shape 直接不匹配）。
 */
interface ArchConfig {
  numLayers: number;
  numKvHeads: number;
  headDim: number;
}
function loadArch(): ArchConfig {
  const fallback: ArchConfig = { numLayers: 24, numKvHeads: 2, headDim: 64 };
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const fs = require('node:fs') as typeof import('node:fs');
    const cfgPath = path.join(path.dirname(MODEL_PATH), 'config.json');
    const j = JSON.parse(fs.readFileSync(cfgPath, 'utf-8')) as Record<string, number>;
    const numLayers = j.num_hidden_layers ?? fallback.numLayers;
    const numKvHeads = j.num_key_value_heads ?? fallback.numKvHeads;
    const hidden = j.hidden_size ?? 0;
    const heads = j.num_attention_heads ?? 0;
    const headDim = j.head_dim ?? (hidden && heads ? Math.round(hidden / heads) : fallback.headDim);
    return { numLayers, numKvHeads, headDim };
  } catch {
    return fallback;
  }
}
const ARCH = loadArch();
const NUM_LAYERS = ARCH.numLayers;
const NUM_KV_HEADS = ARCH.numKvHeads;
const HEAD_DIM = ARCH.headDim;

const EOS_IM_END = 151645; // <|im_end|>
const EOS_EOT = 151643; // <|endoftext|>
const MAX_NEW_TOKENS = 160;

// 推理线程数：自回归解码是逐 token 串行，吃不满所有核；但按默认吃满核会把主进程
// 占死（本引擎跑在主进程里），界面点不动、IPC 排队。所以默认让出一部分核，
// 可用 LUMEDIT_LLM_THREADS 覆盖。
const CPU_COUNT = os.availableParallelism?.() ?? os.cpus().length ?? 4;
function pickThreads(): number {
  const env = Number(process.env.LUMEDIT_LLM_THREADS ?? '');
  if (Number.isFinite(env) && env > 0) return Math.max(1, Math.floor(env));
  return Math.max(2, Math.min(6, CPU_COUNT - 2));
}

// 空闲自动释放：模型 1.22GB，会话创建后常驻（省 6.7 秒加载），但用完一直不释放
// 会让内存居高不下。闲置超过阈值就 dispose，内存还回去，下次用再加载一次。
// LUMEDIT_LLM_IDLE_MS=0 可关掉（保持常驻）。
const IDLE_RELEASE_MS = Number.isFinite(Number(process.env.LUMEDIT_LLM_IDLE_MS ?? ''))
  ? Number(process.env.LUMEDIT_LLM_IDLE_MS)
  : 180_000;

let session: ort.InferenceSession | null = null;
/** KV cache 的元素类型：fp32 还是 fp16，由模型决定，加载时探测一次 */
let kvDtype: 'float32' | 'float16' = 'float32';
let idleTimer: NodeJS.Timeout | null = null;
let lastUsedAt = 0;
/** 正在推理的次数。推理期间绝不释放会话——空闲计时只应该在没有推理在跑时推进。 */
let busy = 0;

/** 会话空闲多久没被用过（毫秒），未加载过返回 -1 */
export function llmIdleMs(): number {
  return lastUsedAt ? Date.now() - lastUsedAt : -1;
}

/** 释放会话（内存还回系统）。返回是否真的释放了一个会话。 */
export async function releaseLlmSession(reason = '手动'): Promise<boolean> {
  if (idleTimer) {
    clearTimeout(idleTimer);
    idleTimer = null;
  }
  const s = session;
  if (!s) return false;
  if (busy > 0) {
    // 推理途中被要求释放：不能照做，否则会话在脚下被抽走。顺延到推理结束再计时
    console.log(`[llm] 有推理在跑，跳过释放（${reason}）`);
    scheduleIdleRelease();
    return false;
  }
  session = null;
  try {
    await (s as unknown as { dispose?: () => unknown }).dispose?.();
  } catch {
    /* 释放失败就当它已经没了，下次重新建 */
  }
  console.log(`[llm] 会话已释放（${reason}），下次调用需重新加载模型`);
  return true;
}

/** 每次真正用到会话时重置空闲计时 */
function touchSession(): void {
  lastUsedAt = Date.now();
  if (idleTimer) {
    clearTimeout(idleTimer);
    idleTimer = null;
  }
  scheduleIdleRelease();
}

/**
 * 排一次空闲释放。一次推理动辄几十秒，比空闲阈值长的情况完全可能——若定时器在推理
 * 途中触发，就会把正在用的会话释放掉。所以触发时先看有没有推理在跑，有就顺延。
 */
function scheduleIdleRelease(): void {
  if (!session || !(IDLE_RELEASE_MS > 0)) return;
  idleTimer = setTimeout(() => {
    idleTimer = null;
    if (busy > 0) {
      scheduleIdleRelease();
      return;
    }
    if (!session) return;
    void releaseLlmSession('空闲超时');
  }, IDLE_RELEASE_MS);
  idleTimer.unref?.();
}

type KV = Record<string, ort.Tensor>;
type RunOutput = Awaited<ReturnType<ort.InferenceSession['run']>>;

/** 构造空 past_key_values（首次 prefill 用） */
function emptyPast(): KV {
  const feeds: KV = {};
  const empty =
    kvDtype === 'float16' ? (new Uint16Array(0) as unknown as Float32Array) : new Float32Array(0);
  for (let i = 0; i < NUM_LAYERS; i++) {
    feeds[`past_key_values.${i}.key`] = new ort.Tensor(kvDtype, empty, [1, NUM_KV_HEADS, 0, HEAD_DIM]);
    feeds[`past_key_values.${i}.value`] = new ort.Tensor(kvDtype, empty, [1, NUM_KV_HEADS, 0, HEAD_DIM]);
  }
  return feeds;
}

type KvDtype = 'float32' | 'float16';

/**
 * 1-token 探路跑：用某个 dtype 的空 past 试一次。
 * 空 past（长度 0）不会暴露类型错误——ORT 能吞下 fp32 空张量，但模型真实 KV 是 fp16 时
 * 结果会静默退化（DML 上的表现是复读 prompt 里的示例值）。
 * 所以顺带读输出 present 的 dtype，那才是模型真正的 KV 类型。
 */
async function probeKvDtype(
  sess: ort.InferenceSession,
  dt: KvDtype
): Promise<{ ok: boolean; real?: KvDtype }> {
  const prev = kvDtype;
  kvDtype = dt;
  try {
    const out = await sess.run({
      input_ids: new ort.Tensor('int64', BigInt64Array.from([0n]), [1, 1]),
      attention_mask: new ort.Tensor('int64', BigInt64Array.from([1n]), [1, 1]),
      position_ids: new ort.Tensor('int64', BigInt64Array.from([0n]), [1, 1]),
      ...emptyPast(),
    });
    const t = out['present.0.key'] as ort.Tensor | undefined;
    const real: KvDtype | undefined =
      t?.type === 'float16' ? 'float16' : t?.type === 'float32' ? 'float32' : undefined;
    return { ok: true, real };
  } catch {
    return { ok: false };
  } finally {
    kvDtype = prev;
  }
}

/**
 * 执行后端。LLM 默认走 CPU，理由（实测，不是拍脑袋）：
 *  1) 自回归解码是逐 token 串行，GPU 的大并行优势吃不到多少；
 *  2) 显存留给真正吃 GPU 的图像处理（BiRefNet 抠图 490MB、RealESRGAN 等），
 *     6G 显存的机器不该让 LLM 再去抢；
 *  3) 实测 1.5B q4f16 在 DML 上数值不可靠——同一条指令 CPU 输出正确、
 *     DML 退化成复读 prompt 示例值（int4 算子在 DML 上支持不完整）。
 * LUMEDIT_LLM_EP=dml 仍可强制走 DirectML（排查/对比用）。
 */
function pickProviders(): ort.InferenceSession.ExecutionProviderConfig[] {
  const forced = (process.env.LUMEDIT_LLM_EP || '').toLowerCase();
  if (forced === 'dml') return [{ name: 'dml', deviceId: 0 }, 'cpu'];
  return ['cpu'];
}

async function loadModel(): Promise<ort.InferenceSession> {
  if (session) {
    touchSession();
    return session;
  }
  const eps = pickProviders();
  console.log('[llm] 加载模型:', MODEL_PATH, ' EP:', JSON.stringify(eps));
  const t0 = Date.now();
  // onnxruntime-node 标准 Windows 包内置 DirectML（不含 CUDA）；独显走 DML，失败回退 CPU。
  const threads = pickThreads();
  session = await ort.InferenceSession.create(MODEL_PATH, {
    executionProviders: eps,
    graphOptimizationLevel: 'all',
    intraOpNumThreads: threads,
    // CPU arena 会按峰值预留并长期持有：1.22GB 的模型实测吃出 5.1GB 常驻。
    // 实测关掉后峰值 2.5GB（砍半），推理 40.9s vs 36.6~43.7s（噪声内，没变慢），
    // 会话就绪还快了 1.4s。所以默认关，LUMEDIT_LLM_ARENA=1 可开回来。
    enableCpuMemArena: process.env.LUMEDIT_LLM_ARENA === '1',
  });
  console.log(`[llm] 推理线程数=${threads}（共 ${CPU_COUNT} 核，留余量给界面与系统）`);
  console.log(`[llm] 会话就绪 ${Date.now() - t0}ms  层数=${NUM_LAYERS} kv头=${NUM_KV_HEADS} head_dim=${HEAD_DIM}`);
  // 先试 fp32 空 past；跑不通（q4f16 会直接报错）再试 fp16。
  // 两种情况下都以输出 present 的实际 dtype 为准。
  const p32 = await probeKvDtype(session, 'float32');
  if (p32.ok) kvDtype = p32.real ?? 'float32';
  else {
    const p16 = await probeKvDtype(session, 'float16');
    kvDtype = p16.real ?? (p16.ok ? 'float16' : 'float32');
  }
  console.log('[llm] KV cache dtype =', kvDtype);
  touchSession();
  return session;
}

/** 从 run 输出的 present.* 提取为下一步的 past_key_values.* */
function extractPresent(results: RunOutput): KV {
  const feeds: KV = {};
  for (let i = 0; i < NUM_LAYERS; i++) {
    feeds[`past_key_values.${i}.key`] = results[`present.${i}.key`] as ort.Tensor;
    feeds[`past_key_values.${i}.value`] = results[`present.${i}.value`] as ort.Tensor;
  }
  return feeds;
}

/** Qwen Instruct chat template */
function buildChatPrompt(system: string, user: string): string {
  return (
    `<|im_start|>system\n${system}<|im_end|>\n` +
    `<|im_start|>user\n${user}<|im_end|>\n` +
    `<|im_start|>assistant\n`
  );
}

function argmax(data: ArrayLike<number>, offset: number, len: number): number {
  let maxIdx = 0;
  let maxVal = -Infinity;
  for (let j = 0; j < len; j++) {
    const v = data[offset + j];
    if (v > maxVal) {
      maxVal = v;
      maxIdx = j;
    }
  }
  return maxIdx;
}

/** 带 KV cache 的对话生成，返回 assistant 文本（不含 prompt）。 */
export async function chatGenerate(
  system: string,
  user: string,
  maxNew = MAX_NEW_TOKENS,
  /** 早停：每生成几个 token 就问一次「已经够了吗」，够了立刻停，不把 maxNew 跑满 */
  earlyStop?: (partial: string) => boolean
): Promise<string> {
  busy += 1;
  try {
    loadTokenizer();
    const sess = await loadModel();

    const promptIds = tokenize(buildChatPrompt(system, user));
    const seqLen0 = promptIds.length;

    // ---- prefill：整段 prompt + 空 past ----
    const prefillFeeds: KV = {
      input_ids: new ort.Tensor('int64', BigInt64Array.from(promptIds.map(BigInt)), [1, seqLen0]),
      attention_mask: new ort.Tensor(
        'int64',
        BigInt64Array.from({ length: seqLen0 }, () => 1n),
        [1, seqLen0]
      ),
      position_ids: new ort.Tensor(
        'int64',
        BigInt64Array.from(promptIds.map((_, i) => BigInt(i))),
        [1, seqLen0]
      ),
      ...emptyPast(),
    };
    let results = await sess.run(prefillFeeds);

    let logits = results.logits.data as Float32Array;
    const vocab0 = logits.length / seqLen0;
    let nextId = argmax(logits, (seqLen0 - 1) * vocab0, vocab0);

    const outIds: number[] = [];
    let past: KV = extractPresent(results);
    let curLen = seqLen0;

    // ---- 增量解码：每步只输入一个新 token + past ----
    for (let step = 0; step < maxNew; step++) {
      if (nextId === EOS_IM_END || nextId === EOS_EOT) break;
      outIds.push(nextId);
      curLen += 1;

      const stepFeeds: KV = {
        input_ids: new ort.Tensor('int64', BigInt64Array.from([BigInt(nextId)]), [1, 1]),
        attention_mask: new ort.Tensor(
          'int64',
          BigInt64Array.from({ length: curLen }, () => 1n),
          [1, curLen]
        ),
        position_ids: new ort.Tensor('int64', new BigInt64Array([BigInt(curLen - 1)]), [1, 1]),
        ...past,
      };
      results = await sess.run(stepFeeds);
      past = extractPresent(results);
      logits = results.logits.data as Float32Array; // [1,1,vocab]
      nextId = argmax(logits, 0, logits.length);

      // JSON 已经闭合就停：原来无论如何都要跑满 160 步，后面那几十步全是空转，
      // 每条指令白等十几到几十秒
      if (earlyStop && (step & 3) === 3 && earlyStop(decode(outIds))) break;
    }

    return decode(outIds);
  } finally {
    busy -= 1;
    // 推理结束才是「空闲」的起点：不管成功失败都重新计时
    touchSession();
  }
}

import type { EditPlan } from './editPlanSchema';
export type { EditPlan } from './editPlanSchema';

const SYSTEM_PROMPT = `你是一个图像编辑助手。把用户的修图指令翻译成 JSON 编辑计划。只输出 JSON，不要解释、不要 markdown 代码块。

输出格式（四个键都要有，没有内容就写空对象或空数组）：
{"globalStyle":{},"regions":[],"ops":[],"actions":[]}

一、调色（regions）——把某个区域调成什么样
可用区域（只能用这些英文关键字）：
sky 天空 / face 人脸 / person 人物 / background 背景 / subject 主体 / foreground 前景 / building 建筑

可用调整字段（数值 -1 到 1，负号表示减弱）：
exposure 曝光 / temperature 色温（-1 偏冷 +1 偏暖）/ tint 色调（-1 偏绿 +1 偏洋红）/ saturation 饱和度 / contrast 对比度

二、AI 功能（ops）——对整张图跑一个模型，和调色是两回事
denoise 降噪 / super-res 提升画质与清晰度 / sharpen 锐化 / portrait-matting 抠图（背景虚化）/ inpaint 移除物体（你自己定位不了，写了只会提示用户手动涂抹）

三、动作（actions）——几何、优化、滤镜、导出这类确定性操作，不跑模型
每个动作写成 {"action":"名字","value":"值"}：
rotate 旋转 "90"/"270"/"180" ｜ flip 翻转 "h"水平/"v"垂直 ｜ crop 裁剪比例 "1:1"/"3:2"/"2:3"/"4:3"/"3:4"/"16:9"/"9:16"/"free"
enhance 一键优化 "auto"，或模板 smart/vivid/fresh/warm-film/cinema/portrait/landscape/mono（可带 "strength":"0.8"）
lut 滤镜（value 照抄用户说的滤镜名，如 "经典黑白"、"日系淡彩"、"青橙电影"、"Kodak 2383"；可带 "strength":"1"）
color-match 追色（会弹窗让用户选参考图）
export 导出 "jpeg"/"png"/"webp"（可带 "size":2000 表示长边像素） ｜ reset 重置 "geometry"/"adjust"/"color"/"all"

规则：
1. 只输出上面格式的 JSON，键名必须完全一致，顺序为 globalStyle、regions、ops、actions。
2. 调色数值写成带引号的字符串，如 "0.3"、"-0.2"。
3. 用户没提到的区域不要编造；只调整用户明确提到的部分。
4. 整体风格（globalStyle）用简短中文词，没有就写 {}。
5. ops 只写用户明确要求的功能，判断依据：噪点/降噪→denoise；模糊/糊/不清晰/变清晰→super-res；
   锐/锐化→sharpen；抠图/抠出人物→portrait-matting；去掉/移除某物→inpaint。
   功能名必须用英文，可带 "strength":"0.8"。
   **凡是只涉及亮暗、浓淡、冷暖、对比、风格（例如"整体调亮一点""颜色鲜艳些""加点胶片感"），
   ops 必须是 []，一个功能都不许加。   ops 不是调色字段，绝不能写进 adjustments 里。**
   **反过来：指令里既说了调色又说了功能（"提亮并降噪""压暗再锐化""调蓝同时抠图"），
   regions 和 ops 都要写，不许只写 regions 把功能漏掉——功能常出现在后半句，别漏。**
6. actions 只在用户明确要求下面这些时才写，其余情况必须是 []：
   旋转/翻转/裁剪比例 → rotate/flip/crop；"一键优化""自动优化""智能优化" → enhance；
   套滤镜/用什么滤镜 → lut；追色/模仿某张图的色调 → color-match；导出 → export；恢复原图/重置 → reset。
   **"整体调亮一点""颜色鲜艳些""压暗一点""加对比""偏冷一点"这类全是调色，
   必须写进 regions，绝不许写 enhance，也绝不许把 regions 留空。**

示例：
指令：把天空调蓝一点，人脸提亮
{"globalStyle":{},"regions":[{"description":"sky","adjustments":{"temperature":"-0.4","saturation":"0.3"}},{"description":"face","adjustments":{"exposure":"0.3"}}],"ops":[],"actions":[]}

指令：整体调亮一点
{"globalStyle":{},"regions":[{"description":"subject","adjustments":{"exposure":"0.3"}}],"ops":[],"actions":[]}

指令：加点胶片感，整体压暗一点
{"globalStyle":{"style":"胶片"},"regions":[{"description":"subject","adjustments":{"exposure":"-0.2","contrast":"0.3"}}],"ops":[],"actions":[]}

指令：照片噪点太多，降个噪再整体提亮
{"globalStyle":{},"regions":[{"description":"subject","adjustments":{"exposure":"0.2"}}],"ops":[{"op":"denoise"}],"actions":[]}

指令：太暗了，提亮并降噪
{"globalStyle":{},"regions":[{"description":"subject","adjustments":{"exposure":"0.3"}}],"ops":[{"op":"denoise"}],"actions":[]}

指令：这张图有点糊，帮我变清晰
{"globalStyle":{},"regions":[],"ops":[{"op":"super-res"}],"actions":[]}

指令：把人物抠出来
{"globalStyle":{},"regions":[],"ops":[{"op":"portrait-matting"}],"actions":[]}

指令：把图顺时针转90度
{"globalStyle":{},"regions":[],"ops":[],"actions":[{"action":"rotate","value":"90"}]}

指令：裁成正方形
{"globalStyle":{},"regions":[],"ops":[],"actions":[{"action":"crop","value":"1:1"}]}

指令：水平翻转一下
{"globalStyle":{},"regions":[],"ops":[],"actions":[{"action":"flip","value":"h"}]}

指令：一键优化一下
{"globalStyle":{},"regions":[],"ops":[],"actions":[{"action":"enhance","value":"auto"}]}

指令：套个经典黑白的滤镜
{"globalStyle":{},"regions":[],"ops":[],"actions":[{"action":"lut","value":"经典黑白"}]}

指令：导出成JPG
{"globalStyle":{},"regions":[],"ops":[],"actions":[{"action":"export","value":"jpeg"}]}

指令：恢复原图
{"globalStyle":{},"regions":[],"ops":[],"actions":[{"action":"reset","value":"all"}]}

指令：人像一键优化，再降个噪
{"globalStyle":{},"regions":[],"ops":[{"op":"denoise"}],"actions":[{"action":"enhance","value":"portrait"}]}

指令：`;

/**
 * 解析一条自然语言修图指令。
 * 小模型 JSON 稳定性有限，因此：
 *   1) 用括号深度法提取 JSON（模型带前缀废话时也能救回来）
 *   2) 校验后规范化（未知字段丢弃、数值 clamp）—— 见 editPlanSchema.ts
 *   3) 失败重试一次，仍失败返回 null（由上层回退规则引擎，功能不会中断）
 */
export async function parseEditInstruction(
  instruction: string,
  attempts = 2
): Promise<EditPlan | null> {
  for (let i = 0; i < attempts; i++) {
    let output = '';
    try {
      // 早停（earlyStop）实测会造成回归：模型会把 JSON 分几段吐出来，中途某个片段
      // 本身就是合法 JSON，一停就把后面的 ops / actions 截没了（ops 专项 11/11 掉到 1/3）。
      // 解析正确率比省那几秒重要，这里不传早停，跑满 maxNew 由 EOS 自然结束。
      output = await chatGenerate(SYSTEM_PROMPT, instruction, MAX_NEW_TOKENS);
      if (process.env.LUMEDIT_LLM_DEBUG === '1') {
        console.log(`[llm] attempt ${i + 1} raw:`, JSON.stringify(output));
      }
      const parsed = parsePlanText(output);
      if (parsed) {
        // 纯调色指令里模型爱乱加 enhance / lut —— 这层护栏把它摘掉，
        // 摘空就返回 null，交给上层规则引擎（见 editPlanSchema.dropUnrequestedActions）
        const plan = dropUnrequestedActions(parsed, instruction);
        if (plan) return plan;
        // JSON 本身合法、只是被护栏摘空：这是「把纯调色当动作」的稳定误判，
        // 重试必然还是同样结果，直接放弃、省一次十几秒的推理
        console.warn('[llm] 计划被纯调色护栏摘空，回退规则引擎:', JSON.stringify(output.slice(0, 200)));
        return null;
      }
      console.warn(
        `[llm] 第 ${i + 1} 次输出无有效 JSON/字段:`,
        JSON.stringify(output.slice(0, 200))
      );
    } catch (e) {
      console.warn(
        `[llm] 第 ${i + 1} 次解析失败:`,
        (e as Error).message,
        JSON.stringify(output.slice(0, 200))
      );
    }
  }
  return null;
}
