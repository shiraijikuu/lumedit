"use strict";
var __create = Object.create;
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __getProtoOf = Object.getPrototypeOf;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toESM = (mod, isNodeMode, target) => (target = mod != null ? __create(__getProtoOf(mod)) : {}, __copyProps(
  // If the importer is in node compatibility mode or this is not an ESM
  // file that has been converted to a CommonJS file using a Babel-
  // compatible transform (i.e. "__esModule" has not been set), then set
  // "default" to the CommonJS "module.exports" for node compatibility.
  isNodeMode || !mod || !mod.__esModule ? __defProp(target, "default", { value: mod, enumerable: true }) : target,
  mod
));

// electron/aiNative/styleEmbed.ts
var ort = __toESM(require("onnxruntime-node"), 1);
var import_node_path = __toESM(require("node:path"), 1);
var import_node_fs = __toESM(require("node:fs"), 1);
var import_electron = require("electron");
var MODEL_DIR = import_electron.app.isPackaged ? import_node_path.default.join(process.resourcesPath, "ai-models", "style-embed") : import_node_path.default.join(__dirname, "../build/ai-models/style-embed");
var MODEL_PATH = import_node_path.default.join(MODEL_DIR, "model_quantized.onnx");
var TOKENIZER_PATH = import_node_path.default.join(MODEL_DIR, "tokenizer.json");
var QUERY_PREFIX = "query: ";
var MAX_SEQ_LEN = 128;
var EMBED_DIM = 384;
var tokenizer = null;
function loadTokenizer() {
  if (tokenizer) return tokenizer;
  const raw = JSON.parse(import_node_fs.default.readFileSync(TOKENIZER_PATH, "utf-8"));
  const vocab = /* @__PURE__ */ new Map();
  const model = raw.model;
  if (model.vocab) {
    for (const [token, id] of Object.entries(model.vocab)) {
      vocab.set(token, id);
    }
  }
  const specialTokens = /* @__PURE__ */ new Set();
  if (raw.added_tokens) {
    for (const t of raw.added_tokens) {
      specialTokens.add(t.id);
    }
  }
  const unkToken = model.unk_token || "[UNK]";
  const unkId = vocab.get(unkToken) ?? 0;
  tokenizer = { vocab, specialTokens, unkToken, unkId };
  return tokenizer;
}
function tokenize(text) {
  const tok = loadTokenizer();
  const tokens = [];
  const words = text.split(/(\s+|[.,!?;:(){}[\]"'`~@#$%^&*+=<>\\/|])/);
  for (const word of words) {
    if (!word || /^\s+$/.test(word)) continue;
    const lower = word.toLowerCase();
    if (tok.vocab.has(lower)) {
      tokens.push(tok.vocab.get(lower));
    } else if (tok.vocab.has(word)) {
      tokens.push(tok.vocab.get(word));
    } else {
      for (const ch of word) {
        if (tok.vocab.has(ch)) {
          tokens.push(tok.vocab.get(ch));
        } else {
          tokens.push(tok.unkId);
        }
      }
    }
  }
  return tokens;
}
var session = null;
async function loadModel() {
  if (session) return session;
  session = await ort.InferenceSession.create(MODEL_PATH, {
    executionProviders: ["cpu"],
    graphOptimizationLevel: "all"
  });
  return session;
}
async function embedText(text) {
  const sess = await loadModel();
  const rawIds = tokenize(text).slice(0, MAX_SEQ_LEN);
  const validLen = Math.max(1, rawIds.length);
  const inputIds = new BigInt64Array(MAX_SEQ_LEN);
  const attentionMask = new BigInt64Array(MAX_SEQ_LEN);
  const tokenTypeIds = new BigInt64Array(MAX_SEQ_LEN);
  for (let i = 0; i < MAX_SEQ_LEN; i++) {
    if (i < rawIds.length) {
      inputIds[i] = BigInt(rawIds[i]);
      attentionMask[i] = 1n;
    } else {
      inputIds[i] = 0n;
      attentionMask[i] = 0n;
    }
  }
  const feeds = {
    input_ids: new ort.Tensor("int64", inputIds, [1, MAX_SEQ_LEN]),
    attention_mask: new ort.Tensor("int64", attentionMask, [1, MAX_SEQ_LEN]),
    token_type_ids: new ort.Tensor("int64", tokenTypeIds, [1, MAX_SEQ_LEN])
  };
  const results = await sess.run(feeds);
  const output = results[Object.keys(results)[0]];
  const data = output.data;
  const pooled = new Float32Array(EMBED_DIM);
  for (let i = 0; i < validLen; i++) {
    for (let d = 0; d < EMBED_DIM; d++) {
      pooled[d] += data[i * EMBED_DIM + d];
    }
  }
  for (let d = 0; d < EMBED_DIM; d++) {
    pooled[d] /= validLen;
  }
  let norm = 0;
  for (let d = 0; d < EMBED_DIM; d++) {
    norm += pooled[d] * pooled[d];
  }
  norm = Math.sqrt(norm);
  for (let d = 0; d < EMBED_DIM; d++) {
    pooled[d] /= norm;
  }
  return pooled;
}
var styleEntries = [];
var STYLE_LABELS = [
  { key: "polaroid", label: "\u62CD\u7ACB\u5F97", labelEn: "polaroid instant photo, faded colors, white border feel" },
  { key: "film", label: "\u80F6\u7247", labelEn: "film photography, kodak, grainy, warm tones" },
  { key: "negative", label: "\u8D1F\u7247", labelEn: "film negative, high contrast, saturated colors" },
  { key: "teal-orange", label: "\u9752\u6A59", labelEn: "teal and orange, cinematic color grading" },
  { key: "cinema", label: "\u7535\u5F71\u611F", labelEn: "cinematic, movie look, dramatic, dark shadows" },
  { key: "retro", label: "\u590D\u53E4", labelEn: "retro, vintage, old photo, warm faded" },
  { key: "japanese", label: "\u65E5\u7CFB", labelEn: "japanese style, soft,\u6E05\u65B0, light, airy" },
  { key: "fresh", label: "\u6E05\u65B0", labelEn: "fresh, clean, bright, natural colors" },
  { key: "cyber", label: "\u8D5B\u535A\u670B\u514B", labelEn: "cyberpunk, neon, futuristic, high contrast" },
  { key: "mono", label: "\u9ED1\u767D", labelEn: "black and white, monochrome, grayscale" },
  { key: "portrait", label: "\u4EBA\u50CF", labelEn: "portrait, skin tone, soft, flattering" },
  { key: "landscape", label: "\u98CE\u5149", labelEn: "landscape, scenery, vivid, sharp, clear" },
  { key: "hdr", label: "HDR", labelEn: "HDR, high dynamic range, detailed shadows and highlights" },
  { key: "vivid", label: "\u9C9C\u8273", labelEn: "vivid, saturated, colorful, rich" },
  { key: "faded", label: "\u892A\u8272", labelEn: "faded, washed out, low contrast, muted" },
  { key: "soft", label: "\u67D4\u548C", labelEn: "soft, gentle, smooth, low contrast" },
  { key: "dreamy", label: "\u68A6\u5E7B", labelEn: "dreamy, ethereal, soft glow, magical" },
  { key: "moody", label: "\u60C5\u7EEA\u6697\u8C03", labelEn: "moody, dark, dramatic, oppressive, heavy, somber" },
  { key: "highkey", label: "\u9AD8\u8C03", labelEn: "high key, bright, light, airy, minimal shadows" },
  { key: "lowkey", label: "\u4F4E\u8C03", labelEn: "low key, dark, minimal light, dramatic shadows" },
  { key: "warm", label: "\u6696\u8C03", labelEn: "warm tones, orange, yellow, cozy" },
  { key: "cold", label: "\u51B7\u8C03", labelEn: "cold tones, blue, cool, icy" },
  { key: "leak", label: "\u6F0F\u5149", labelEn: "light leak, film light leak, warm glow" },
  { key: "grain", label: "\u9897\u7C92", labelEn: "film grain, noise, textured" },
  { key: "vignette", label: "\u6697\u89D2", labelEn: "vignette, dark corners, focused center" }
];
async function initStyleEmbeddings() {
  if (styleEntries.length > 0) return;
  const promises = STYLE_LABELS.map(async (s) => {
    const vector = await embedText(QUERY_PREFIX + s.labelEn);
    return { ...s, vector };
  });
  styleEntries = await Promise.all(promises);
}
function cosineSimilarity(a, b) {
  let dot = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
  }
  return dot;
}
async function matchStyle(userInput) {
  if (styleEntries.length === 0) {
    await initStyleEmbeddings();
  }
  const inputVector = await embedText(QUERY_PREFIX + userInput);
  let bestMatch = null;
  let bestScore = -1;
  for (const entry of styleEntries) {
    const score = cosineSimilarity(inputVector, entry.vector);
    if (score > bestScore) {
      bestScore = score;
      bestMatch = { key: entry.key, label: entry.label, score };
    }
  }
  if (bestScore < 0.3) return null;
  return bestMatch;
}

// electron/aiNative/aiEditAssistant.ts
var REGIONS = [
  {
    key: "sky",
    label: "\u5929\u7A7A",
    labelEn: "sky",
    description: "sky, clouds, heaven, upper part of image, atmosphere",
    point: { x: 0.5, y: 0.1 }
  },
  {
    key: "face",
    label: "\u4EBA\u8138",
    labelEn: "face",
    description: "face, portrait, person face, human face, facial features",
    point: { x: 0.5, y: 0.35 }
  },
  {
    key: "person",
    label: "\u4EBA\u7269",
    labelEn: "person",
    description: "person, human, body, figure, people",
    point: { x: 0.5, y: 0.5 }
  },
  {
    key: "background",
    label: "\u80CC\u666F",
    labelEn: "background",
    description: "background, backdrop, behind subject, surroundings",
    point: { x: 0.5, y: 0.5 },
    inverse: true
  },
  {
    key: "subject",
    label: "\u4E3B\u4F53",
    labelEn: "subject",
    description: "subject, main object, focal point, center of interest",
    point: { x: 0.5, y: 0.45 }
  },
  {
    key: "foreground",
    label: "\u524D\u666F",
    labelEn: "foreground",
    description: "foreground, front, closer to viewer, bottom of image",
    point: { x: 0.5, y: 0.75 }
  }
];
var regionVectors = /* @__PURE__ */ new Map();
async function initRegionVectors() {
  if (regionVectors.size > 0) return;
  await initStyleEmbeddings();
  for (const region of REGIONS) {
    const vector = await embedText(region.description);
    regionVectors.set(region.key, vector);
  }
}
var ADJUSTMENT_TYPES = [
  {
    field: "exposure",
    label: "\u66DD\u5149",
    description: "brightness, exposure, light, dark, bright, luminance",
    positiveValue: 0.3,
    negativeValue: -0.3
  },
  {
    field: "temperature",
    label: "\u8272\u6E29",
    description: "warm, cool, temperature, orange, blue, cold, hot",
    positiveValue: 0.3,
    negativeValue: -0.3
  },
  {
    field: "tint",
    label: "\u8272\u8C03",
    description: "tint, magenta, green, greenish, pinkish, hue shift, magenta cast",
    positiveValue: 0.3,
    negativeValue: -0.3
  },
  {
    field: "saturation",
    label: "\u9971\u548C\u5EA6",
    description: "saturation, vivid, colorful, muted, desaturated, intense",
    positiveValue: 0.3,
    negativeValue: -0.3
  },
  {
    field: "contrast",
    label: "\u5BF9\u6BD4\u5EA6",
    description: "contrast, dramatic, flat, punchy, soft contrast",
    positiveValue: 0.3,
    negativeValue: -0.2
  },
  {
    field: "clarity",
    label: "\u6E05\u6670\u5EA6",
    description: "clarity, sharp, crisp, soft, smooth, detailed",
    positiveValue: 0.3,
    negativeValue: -0.2
  },
  {
    field: "highlights",
    label: "\u9AD8\u5149",
    description: "highlights, bright areas, specular, whites",
    positiveValue: 0.3,
    negativeValue: -0.3
  },
  {
    field: "shadows",
    label: "\u9634\u5F71",
    description: "shadows, dark areas, blacks, deep tones",
    positiveValue: 0.3,
    negativeValue: -0.3
  }
];
var adjustmentVectors = /* @__PURE__ */ new Map();
async function initAdjustmentVectors() {
  if (adjustmentVectors.size > 0) return;
  await initStyleEmbeddings();
  for (const adj of ADJUSTMENT_TYPES) {
    const positive = await embedText(`increase ${adj.description.split(",")[0]}`);
    const negative = await embedText(`decrease ${adj.description.split(",")[0]}`);
    adjustmentVectors.set(adj.field, { positive, negative });
  }
}
function cosineSimilarity2(a, b) {
  let dot = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
  }
  return dot;
}
var REGION_RULES_ZH = [
  { key: "face", words: ["\u4EBA\u8138", "\u9762\u90E8", "\u8138"] },
  { key: "sky", words: ["\u5929\u7A7A", "\u5929\u4E0A", "\u4E91\u5C42", "\u84DD\u5929"] },
  { key: "foreground", words: ["\u524D\u666F", "\u5730\u9762"] },
  { key: "background", words: ["\u80CC\u666F", "\u540E\u9762"] },
  { key: "person", words: ["\u4EBA\u7269", "\u4EBA\u50CF", "\u5168\u8EAB", "\u4EBA"] },
  { key: "subject", words: ["\u4E3B\u4F53", "\u4E3B\u89D2", "\u5EFA\u7B51", "\u6559\u5802", "\u623F\u5B50", "\u7269\u4F53"] }
];
function detectRegionZH(text) {
  for (const r of REGION_RULES_ZH) {
    if (r.words.some((w) => text.includes(w))) {
      return REGIONS.find((x) => x.key === r.key) ?? null;
    }
  }
  return null;
}
var ADJUST_RULES_ZH = [
  { field: "temperature", pos: ["\u8C03\u6696", "\u504F\u6696", "\u6696\u4E00\u70B9", "\u6696\u4E9B", "\u52A0\u6696"], neg: ["\u8C03\u84DD", "\u504F\u84DD", "\u84DD\u4E00\u70B9", "\u51B7\u4E00\u70B9", "\u51B7\u4E9B", "\u8C03\u51B7"] },
  { field: "exposure", pos: ["\u63D0\u4EAE", "\u53D8\u4EAE", "\u4EAE\u4E00\u70B9", "\u4EAE\u4E9B", "\u8C03\u4EAE", "\u52A0\u66DD\u5149"], neg: ["\u538B\u6697", "\u53D8\u6697", "\u6697\u4E00\u70B9", "\u6697\u4E9B", "\u8C03\u6697", "\u538B\u4E00\u70B9", "\u51CF\u66DD\u5149"] },
  { field: "saturation", pos: ["\u9C9C\u8273", "\u52A0\u9971\u548C", "\u9971\u548C\u70B9", "\u8273\u4E00\u70B9"], neg: ["\u892A\u8272", "\u964D\u9971\u548C", "\u6DE1\u4E00\u70B9", "\u53BB\u9971\u548C", "\u53D1\u7070"] },
  { field: "contrast", pos: ["\u52A0\u5BF9\u6BD4", "\u5BF9\u6BD4\u5F3A", "\u66F4\u901A\u900F", "\u901A\u900F"], neg: ["\u964D\u5BF9\u6BD4", "\u5BF9\u6BD4\u4F4E"] },
  { field: "clarity", pos: ["\u66F4\u6E05\u6670", "\u6E05\u6670\u4E00\u70B9", "\u9510\u5316", "\u52A0\u9510", "\u9510\u4E00\u70B9"], neg: ["\u6A21\u7CCA", "\u67D4\u5316", "\u865A\u5316", "\u53D8\u7CCA"] },
  { field: "highlights", pos: ["\u9AD8\u5149\u63D0\u4EAE", "\u63D0\u4EAE\u9AD8\u5149"], neg: ["\u538B\u9AD8\u5149", "\u9AD8\u5149\u538B\u6697"] },
  { field: "shadows", pos: ["\u9634\u5F71\u63D0\u4EAE", "\u6697\u90E8\u63D0\u4EAE", "\u63D0\u4EAE\u6697\u90E8"], neg: ["\u538B\u6697\u9634\u5F71", "\u6697\u90E8\u538B\u6697"] }
];
function detectAdjustmentZH(text) {
  for (const rule of ADJUST_RULES_ZH) {
    const isPos = rule.pos.some((w) => text.includes(w));
    const isNeg = rule.neg.some((w) => text.includes(w));
    if (isPos || isNeg) {
      const t = ADJUSTMENT_TYPES.find((a) => a.field === rule.field);
      if (!t) continue;
      return { field: rule.field, value: isPos ? t.positiveValue : t.negativeValue };
    }
  }
  return null;
}
async function detectRegion(text) {
  const zh = detectRegionZH(text);
  if (zh) return zh;
  await initRegionVectors();
  const textVector = await embedText(text);
  let bestMatch = null;
  let bestScore = 0.3;
  for (const region of REGIONS) {
    const vector = regionVectors.get(region.key);
    if (!vector) continue;
    const score = cosineSimilarity2(textVector, vector);
    if (score > bestScore) {
      bestScore = score;
      bestMatch = region;
    }
  }
  return bestMatch;
}
async function detectAdjustment(text) {
  const zh = detectAdjustmentZH(text);
  if (zh) return zh;
  await initAdjustmentVectors();
  const textVector = await embedText(text);
  let bestMatch = null;
  let bestScore = 0.2;
  for (const adj of ADJUSTMENT_TYPES) {
    const vectors = adjustmentVectors.get(adj.field);
    if (!vectors) continue;
    const posScore = cosineSimilarity2(textVector, vectors.positive);
    const negScore = cosineSimilarity2(textVector, vectors.negative);
    if (posScore > bestScore && posScore > negScore) {
      bestScore = posScore;
      bestMatch = { field: adj.field, value: adj.positiveValue };
    } else if (negScore > bestScore && negScore > posScore) {
      bestScore = negScore;
      bestMatch = { field: adj.field, value: adj.negativeValue };
    }
  }
  return bestMatch;
}
function splitClauses(text) {
  return text.split(/[，,、;；]/).map((s) => s.trim()).filter((s) => s.length > 0);
}
async function parseEditPlan(text) {
  await initStyleEmbeddings();
  const clauses = splitClauses(text);
  const regionalAdjusts = [];
  let globalStyle = null;
  for (const clause of clauses) {
    const region = await detectRegion(clause);
    if (region) {
      const adjustment = await detectAdjustment(clause);
      if (adjustment) {
        const existing = regionalAdjusts.find((r) => r.region.key === region.key);
        if (existing) {
          existing.adjustments.push(adjustment);
        } else {
          regionalAdjusts.push({ region, adjustments: [adjustment] });
        }
      }
    } else {
      try {
        const styleMatch = await matchStyle(clause);
        if (styleMatch) {
          globalStyle = styleMatch.key;
        }
      } catch {
      }
    }
  }
  return {
    globalStyle,
    regionalAdjusts,
    rawInput: text
  };
}

// test/llm-bench/bench-rules.ts
var CASES = [
  // ---- 通用集（区域）----
  { text: "\u628A\u5929\u7A7A\u8C03\u84DD\u4E00\u70B9", group: "area" },
  { text: "\u4EBA\u50CF\u76AE\u80A4\u518D\u767D\u4E00\u70B9\uFF0C\u5634\u5507\u7EA2\u4E00\u70B9", group: "area" },
  { text: "\u52A0\u70B9\u80F6\u7247\u611F\uFF0C\u6574\u4F53\u538B\u6697\u4E00\u70B9", group: "area" },
  { text: "\u80CC\u666F\u865A\u5316\uFF0C\u4EBA\u7269\u66F4\u7A81\u51FA", group: "area" },
  { text: "\u5EFA\u7B51\u63D0\u9AD8\u5BF9\u6BD4\u5EA6\uFF0C\u51B7\u4E00\u70B9", group: "area" },
  { text: "\u524D\u666F\u9971\u548C\u5EA6\u964D\u4F4E\uFF0C\u4E3B\u4F53\u4EAE\u4E00\u70B9", group: "area" },
  // ---- 调色专项 ----
  { text: "\u6574\u4F53\u8C03\u4EAE\u4E00\u70B9", group: "color" },
  { text: "\u753B\u9762\u538B\u6697\u4E00\u70B9\uFF0C\u589E\u52A0\u6C1B\u56F4\u611F", group: "color" },
  { text: "\u989C\u8272\u592A\u6DE1\u4E86\uFF0C\u9C9C\u8273\u4E00\u70B9", group: "color" },
  { text: "\u592A\u8273\u4E86\uFF0C\u9971\u548C\u5EA6\u964D\u4E00\u70B9", group: "color" },
  { text: "\u753B\u9762\u504F\u9EC4\uFF0C\u60F3\u51B7\u4E00\u70B9", group: "color" },
  { text: "\u60F3\u8981\u6696\u4E00\u70B9\u7684\u9633\u5149\u611F", group: "color" },
  { text: "\u7167\u7247\u53D1\u7070\uFF0C\u4E0D\u591F\u901A\u900F", group: "color" },
  { text: "\u6574\u4F53\u504F\u7EFF\uFF0C\u5E2E\u6211\u4FEE\u6B63\u4E00\u4E0B", group: "color" },
  { text: "\u65E5\u7CFB\u5C0F\u6E05\u65B0\u98CE\u683C", group: "color" },
  { text: "\u6E2F\u98CE\u590D\u53E4\u8272\u8C03", group: "color" },
  { text: "\u5929\u7A7A\u4E0D\u591F\u84DD\uFF0C\u518D\u84DD\u4E00\u70B9", group: "color" },
  { text: "\u4EBA\u8138\u80A4\u8272\u504F\u9EC4\uFF0C\u8C03\u767D\u51C0\u4E00\u70B9", group: "color" },
  { text: "\u80CC\u666F\u538B\u6697\uFF0C\u7A81\u51FA\u4EBA\u7269", group: "color" },
  { text: "\u7A0D\u5FAE\u8C03\u4E00\u70B9\u70B9\u5C31\u884C\uFF0C\u522B\u592A\u5938\u5F20", group: "color" },
  { text: "\u628A\u9AD8\u5149\u538B\u4E0B\u6765", group: "color" },
  { text: "\u63D0\u4EAE\u9634\u5F71\u90E8\u5206", group: "color" },
  { text: "\u5929\u7A7A\u6362\u6210\u7D2B\u7EA2\u8272", group: "color" },
  // ---- AI 功能（ops）----
  { text: "\u7167\u7247\u566A\u70B9\u592A\u591A\u4E86\uFF0C\u964D\u4E2A\u566A", group: "ops" },
  { text: "\u5E2E\u6211\u964D\u566A\uFF0C\u518D\u6574\u4F53\u63D0\u4EAE\u4E00\u70B9", group: "ops" },
  { text: "\u8FD9\u5F20\u56FE\u6709\u70B9\u7CCA\uFF0C\u53D8\u6E05\u6670\u4E00\u4E9B", group: "ops" },
  { text: "\u628A\u4EBA\u7269\u4ECE\u80CC\u666F\u91CC\u62A0\u51FA\u6765", group: "ops" },
  { text: "\u62A0\u56FE\uFF0C\u80CC\u666F\u6362\u6210\u767D\u8272", group: "ops" },
  { text: "\u7167\u7247\u4E0D\u591F\u9510\uFF0C\u9510\u5316\u4E00\u4E0B", group: "ops" },
  { text: "\u5E2E\u6211\u628A\u80CC\u666F\u91CC\u90A3\u4E2A\u8DEF\u4EBA\u53BB\u6389", group: "ops" },
  { text: "\u6574\u4F53\u8C03\u4EAE\u4E00\u70B9", group: "ops" },
  { text: "\u628A\u5929\u7A7A\u8C03\u84DD\u4E00\u70B9", group: "ops" },
  { text: "\u52A0\u70B9\u80F6\u7247\u611F", group: "ops" },
  { text: "\u592A\u6697\u4E86\uFF0C\u63D0\u4EAE\u5E76\u964D\u566A", group: "ops" },
  // ---- 确定性动作（actions）----
  { text: "\u628A\u56FE\u987A\u65F6\u9488\u8F6C90\u5EA6", group: "actions" },
  { text: "\u6C34\u5E73\u7FFB\u8F6C\u4E00\u4E0B", group: "actions" },
  { text: "\u88C1\u6210\u6B63\u65B9\u5F62", group: "actions" },
  { text: "\u88C1\u621016:9", group: "actions" },
  { text: "\u4E00\u952E\u4F18\u5316\u4E00\u4E0B", group: "actions" },
  { text: "\u5957\u4E2A\u7ECF\u5178\u9ED1\u767D\u7684\u6EE4\u955C", group: "actions" },
  { text: "\u7528Kodak 2383\u8FD9\u4E2A\u6EE4\u955C", group: "actions" },
  { text: "\u5BFC\u51FA\u6210JPG", group: "actions" },
  { text: "\u6062\u590D\u539F\u56FE", group: "actions" },
  { text: "\u6574\u4F53\u8C03\u4EAE\u4E00\u70B9", group: "actions" },
  { text: "\u964D\u4E2A\u566A", group: "actions" },
  { text: "\u628A\u5929\u7A7A\u8C03\u84DD\u4E00\u70B9", group: "actions" }
];
async function main() {
  const stat = {
    area: { hit: 0, total: 0 },
    color: { hit: 0, total: 0 },
    ops: { hit: 0, total: 0 },
    actions: { hit: 0, total: 0 }
  };
  for (const c of CASES) {
    let hit2 = false;
    let detail = "";
    try {
      const plan = await parseEditPlan(c.text);
      const regions = (plan?.regionalAdjusts ?? []).map((r) => r.region?.key ?? "?");
      const style = plan?.globalStyle ?? "";
      hit2 = !!plan && (regions.length > 0 || !!style);
      detail = `\u533A\u57DF=[${regions.join(",")}] \u98CE\u683C=${style || "(\u65E0)"}`;
    } catch (e) {
      detail = "err=" + e.message;
    }
    stat[c.group].total += 1;
    if (hit2) stat[c.group].hit += 1;
    console.log(`[${hit2 ? "\u63A5\u4F4F" : "\u6CA1\u63A5\u4F4F"}] (${c.group}) ${c.text}  ->  ${detail}`);
  }
  console.log("\n=== \u53EA\u8D70\u89C4\u5219/\u8BED\u4E49\u94FE\u8DEF\uFF08\u65E0 LLM\uFF09===");
  let hit = 0;
  let total = 0;
  for (const [g, s] of Object.entries(stat)) {
    console.log(`  ${g}: ${s.hit}/${s.total}`);
    hit += s.hit;
    total += s.total;
  }
  console.log(`  \u5408\u8BA1: ${hit}/${total}`);
}
main().then(() => process.exit(0)).catch((e) => {
  console.error("bench-rules \u5D29\u6E83:", e);
  process.exit(1);
});
