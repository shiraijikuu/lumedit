// styleEmbed.ts：用 multilingual-e5-small ONNX 模型做风格语义匹配。
// 启动时预计算 25 种风格的向量，用户输入实时编码后做余弦相似度匹配。
import * as ort from 'onnxruntime-node';
import path from 'node:path';
import fs from 'node:fs';

// ---------------- 配置 ----------------
// 模型路径：开发环境用 build/，打包后用 resources/
import { app } from 'electron';
const MODEL_DIR = app.isPackaged
  ? path.join(process.resourcesPath, 'ai-models', 'style-embed')
  : path.join(__dirname, '../build/ai-models/style-embed');
const MODEL_PATH = path.join(MODEL_DIR, 'model_quantized.onnx');
const TOKENIZER_PATH = path.join(MODEL_DIR, 'tokenizer.json');

// E5 模型要求输入加 "query: " 前缀（检索场景）
const QUERY_PREFIX = 'query: ';
const MAX_SEQ_LEN = 128;
const EMBED_DIM = 384;

// ---------------- 简易 WordPiece Tokenizer ----------------
// 从 tokenizer.json 加载词表，做基础分词（简化版，覆盖中英文常见场景）
interface TokenizerData {
  vocab: Map<string, number>;
  specialTokens: Set<number>;
  unkToken: string;
  unkId: number;
}

let tokenizer: TokenizerData | null = null;

function loadTokenizer(): TokenizerData {
  if (tokenizer) return tokenizer;
  const raw = JSON.parse(fs.readFileSync(TOKENIZER_PATH, 'utf-8'));
  const vocab = new Map<string, number>();
  const model = raw.model;
  if (model.vocab) {
    for (const [token, id] of Object.entries(model.vocab)) {
      vocab.set(token, id as number);
    }
  }
  const specialTokens = new Set<number>();
  if (raw.added_tokens) {
    for (const t of raw.added_tokens) {
      specialTokens.add(t.id);
    }
  }
  const unkToken = model.unk_token || '[UNK]';
  const unkId = vocab.get(unkToken) ?? 0;
  tokenizer = { vocab, specialTokens, unkToken, unkId };
  return tokenizer;
}

// 简易分词：按空格/标点切分，然后匹配词表
function tokenize(text: string): number[] {
  const tok = loadTokenizer();
  const tokens: number[] = [];
  // 简单按字符切分（对中文有效），英文按单词
  const words = text.split(/(\s+|[.,!?;:(){}[\]"'`~@#$%^&*+=<>\\/|])/);
  for (const word of words) {
    if (!word || /^\s+$/.test(word)) continue;
    const lower = word.toLowerCase();
    // 直接匹配
    if (tok.vocab.has(lower)) {
      tokens.push(tok.vocab.get(lower)!);
    } else if (tok.vocab.has(word)) {
      tokens.push(tok.vocab.get(word)!);
    } else {
      // 逐字符匹配（中文）
      for (const ch of word) {
        if (tok.vocab.has(ch)) {
          tokens.push(tok.vocab.get(ch)!);
        } else {
          tokens.push(tok.unkId);
        }
      }
    }
  }
  return tokens;
}

// ---------------- ONNX 推理 ----------------
let session: ort.InferenceSession | null = null;

async function loadModel(): Promise<ort.InferenceSession> {
  if (session) return session;
  session = await ort.InferenceSession.create(MODEL_PATH, {
    executionProviders: ['cpu'],
    graphOptimizationLevel: 'all',
  });
  return session;
}

// 文本 → 向量（L2 归一化）
export async function embedText(text: string): Promise<Float32Array> {
  const sess = await loadModel();
  const rawIds = tokenize(text).slice(0, MAX_SEQ_LEN);
  const validLen = Math.max(1, rawIds.length);
  // 截断/填充
  const inputIds = new BigInt64Array(MAX_SEQ_LEN);
  const attentionMask = new BigInt64Array(MAX_SEQ_LEN);
  const tokenTypeIds = new BigInt64Array(MAX_SEQ_LEN); // 单 segment，全 0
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
    input_ids: new ort.Tensor('int64', inputIds, [1, MAX_SEQ_LEN]),
    attention_mask: new ort.Tensor('int64', attentionMask, [1, MAX_SEQ_LEN]),
    token_type_ids: new ort.Tensor('int64', tokenTypeIds, [1, MAX_SEQ_LEN]),
  };
  const results = await sess.run(feeds);
  // 输出通常是 last_hidden_state，取 mean pooling（仅对非 padding 位置）
  const output = results[Object.keys(results)[0]];
  const data = output.data as Float32Array;
  const pooled = new Float32Array(EMBED_DIM);
  for (let i = 0; i < validLen; i++) {
    for (let d = 0; d < EMBED_DIM; d++) {
      pooled[d] += data[i * EMBED_DIM + d];
    }
  }
  for (let d = 0; d < EMBED_DIM; d++) {
    pooled[d] /= validLen;
  }
  // L2 归一化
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

// ---------------- 风格匹配 ----------------
interface StyleEntry {
  key: string;
  label: string;
  labelEn: string;
  vector: Float32Array;
}

let styleEntries: StyleEntry[] = [];

const STYLE_LABELS: { key: string; label: string; labelEn: string }[] = [
  { key: 'polaroid', label: '拍立得', labelEn: 'polaroid instant photo, faded colors, white border feel' },
  { key: 'film', label: '胶片', labelEn: 'film photography, kodak, grainy, warm tones' },
  { key: 'negative', label: '负片', labelEn: 'film negative, high contrast, saturated colors' },
  { key: 'teal-orange', label: '青橙', labelEn: 'teal and orange, cinematic color grading' },
  { key: 'cinema', label: '电影感', labelEn: 'cinematic, movie look, dramatic, dark shadows' },
  { key: 'retro', label: '复古', labelEn: 'retro, vintage, old photo, warm faded' },
  { key: 'japanese', label: '日系', labelEn: 'japanese style, soft,清新, light, airy' },
  { key: 'fresh', label: '清新', labelEn: 'fresh, clean, bright, natural colors' },
  { key: 'cyber', label: '赛博朋克', labelEn: 'cyberpunk, neon, futuristic, high contrast' },
  { key: 'mono', label: '黑白', labelEn: 'black and white, monochrome, grayscale' },
  { key: 'portrait', label: '人像', labelEn: 'portrait, skin tone, soft, flattering' },
  { key: 'landscape', label: '风光', labelEn: 'landscape, scenery, vivid, sharp, clear' },
  { key: 'hdr', label: 'HDR', labelEn: 'HDR, high dynamic range, detailed shadows and highlights' },
  { key: 'vivid', label: '鲜艳', labelEn: 'vivid, saturated, colorful, rich' },
  { key: 'faded', label: '褪色', labelEn: 'faded, washed out, low contrast, muted' },
  { key: 'soft', label: '柔和', labelEn: 'soft, gentle, smooth, low contrast' },
  { key: 'dreamy', label: '梦幻', labelEn: 'dreamy, ethereal, soft glow, magical' },
  { key: 'moody', label: '情绪暗调', labelEn: 'moody, dark, dramatic, oppressive, heavy, somber' },
  { key: 'highkey', label: '高调', labelEn: 'high key, bright, light, airy, minimal shadows' },
  { key: 'lowkey', label: '低调', labelEn: 'low key, dark, minimal light, dramatic shadows' },
  { key: 'warm', label: '暖调', labelEn: 'warm tones, orange, yellow, cozy' },
  { key: 'cold', label: '冷调', labelEn: 'cold tones, blue, cool, icy' },
  { key: 'leak', label: '漏光', labelEn: 'light leak, film light leak, warm glow' },
  { key: 'grain', label: '颗粒', labelEn: 'film grain, noise, textured' },
  { key: 'vignette', label: '暗角', labelEn: 'vignette, dark corners, focused center' },
];

// 预计算风格向量
export async function initStyleEmbeddings(): Promise<void> {
  if (styleEntries.length > 0) return;
  // 为每个风格生成向量（用英文描述，E5 对英文理解更好）
  const promises = STYLE_LABELS.map(async (s) => {
    const vector = await embedText(QUERY_PREFIX + s.labelEn);
    return { ...s, vector };
  });
  styleEntries = await Promise.all(promises);
}

// 余弦相似度
function cosineSimilarity(a: Float32Array, b: Float32Array): number {
  let dot = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
  }
  return dot; // 已归一化，点积=余弦相似度
}

export interface StyleMatchResult {
  key: string;
  label: string;
  score: number;
}

// 匹配用户输入到最接近的风格
export async function matchStyle(userInput: string): Promise<StyleMatchResult | null> {
  if (styleEntries.length === 0) {
    await initStyleEmbeddings();
  }
  const inputVector = await embedText(QUERY_PREFIX + userInput);
  let bestMatch: StyleMatchResult | null = null;
  let bestScore = -1;
  for (const entry of styleEntries) {
    const score = cosineSimilarity(inputVector, entry.vector);
    if (score > bestScore) {
      bestScore = score;
      bestMatch = { key: entry.key, label: entry.label, score };
    }
  }
  // 阈值过滤：相似度太低则不匹配
  if (bestScore < 0.3) return null;
  return bestMatch;
}

// 获取 top-N 匹配
export async function matchStyleTopN(userInput: string, n = 3): Promise<StyleMatchResult[]> {
  if (styleEntries.length === 0) {
    await initStyleEmbeddings();
  }
  const inputVector = await embedText(QUERY_PREFIX + userInput);
  const results: StyleMatchResult[] = [];
  for (const entry of styleEntries) {
    const score = cosineSimilarity(inputVector, entry.vector);
    results.push({ key: entry.key, label: entry.label, score });
  }
  results.sort((a, b) => b.score - a.score);
  return results.slice(0, n);
}
