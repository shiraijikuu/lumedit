// llmTokenizer.ts：Qwen2.5 Tokenizer（BPE with Byte-Level encoding）
import fs from 'node:fs';
import path from 'node:path';
import { app } from 'electron';

// 分词器路径：跟随模型所在目录（换模型时 LUMEDIT_LLM_MODEL 指向别处，分词器要跟着走），
// 否则 1.5B 会误用 0.5B 目录下的 tokenizer.json。
const TOKENIZER_PATH = process.env.LUMEDIT_LLM_MODEL
  ? path.join(path.dirname(process.env.LUMEDIT_LLM_MODEL), 'tokenizer.json')
  : app.isPackaged
    ? path.join(process.resourcesPath, 'ai-models', 'llm', 'tokenizer.json')
    : path.join(__dirname, '../build/ai-models/llm/tokenizer.json');

// ---------- Byte ↔ Unicode mapping (standard GPT-2 / Qwen2.5) ----------

function bytesToUnicode(): { b2u: Map<number, string>; u2b: Map<string, number> } {
  // Printable bytes that map to their own codepoints
  const bs: number[] = [
    ...range(33, 126),   // ! .. ~
    ...range(161, 172),  // ¡ .. ¬
    ...range(174, 255),  // ® .. ÿ
  ];
  // Non-printable bytes (0-32, 127-160, 173) map to codepoints 256+
  const remaining: number[] = [];
  const bsSet = new Set(bs);
  for (let i = 0; i < 256; i++) {
    if (!bsSet.has(i)) remaining.push(i);
  }
  const cs: number[] = [...bs, ...remaining.map((_, i) => 256 + i)];

  const b2u = new Map<number, string>();
  const u2b = new Map<string, number>();
  for (let i = 0; i < 256; i++) {
    const byte = i < bs.length ? bs[i] : remaining[i - bs.length];
    const ch = String.fromCodePoint(cs[i]);
    b2u.set(byte, ch);
    u2b.set(ch, byte);
  }
  return { b2u, u2b };
}

function range(start: number, end: number): number[] {
  const arr: number[] = [];
  for (let i = start; i <= end; i++) arr.push(i);
  return arr;
}

// ---------- Pre-tokenization regex ----------
// Matches the Split pattern from tokenizer.json
const PRE_TOKENIZER_RE =
  /(?:'s|'t|'re|'ve|'m|'ll|'d)|[^\r\n\p{L}\p{N}]?\p{L}+|\p{N}| ?[^\s\p{L}\p{N}]+[\r\n]*|\s*[\r\n]+|\s+(?!\S)|\s+/gui;

// ---------- State ----------

let vocab: Map<string, number> | null = null;
let idToToken: Map<number, string> | null = null;
let b2u: Map<number, string> | null = null;
let u2b: Map<string, number> | null = null;
/** merge rank: "left right" → rank (lower = higher priority) */
let mergeRanks: Map<string, number> | null = null;
/** special token content → id */
let specialTokens: Map<string, number> | null = null;
/** Regex that matches any special token (longest first) */
let specialTokenRe: RegExp | null = null;

export function loadTokenizer(): void {
  if (vocab) return;
  const raw = JSON.parse(fs.readFileSync(TOKENIZER_PATH, 'utf-8'));

  // Vocab
  vocab = new Map(Object.entries(raw.model.vocab));
  idToToken = new Map();
  for (const [token, id] of Object.entries(raw.model.vocab)) {
    idToToken.set(id as number, token);
  }

  // Byte ↔ Unicode
  const mapping = bytesToUnicode();
  b2u = mapping.b2u;
  u2b = mapping.u2b;

  // Merge ranks
  mergeRanks = new Map();
  const merges: string[] = raw.model.merges;
  for (let i = 0; i < merges.length; i++) {
    mergeRanks.set(merges[i], i);
  }

  // Special / added tokens
  specialTokens = new Map();
  const addedTokens: Array<{ id: number; content: string; special: boolean }> = raw.added_tokens ?? [];
  const specialContents: string[] = [];
  for (const t of addedTokens) {
    specialTokens.set(t.content, t.id);
    if (t.special) specialContents.push(escapeRegex(t.content));
  }
  if (specialContents.length > 0) {
    specialTokenRe = new RegExp(specialContents.join('|'), 'g');
  }
}

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// ---------- BPE encoding ----------

/**
 * Apply BPE merges to a sequence of tokens (strings).
 * Returns the merged token sequence.
 * Uses efficient algorithm: find best merge, apply all occurrences, repeat.
 */
function bpeMerge(tokens: string[]): string[] {
  if (!mergeRanks || tokens.length <= 1) return tokens;

  while (tokens.length > 1) {
    // Find the pair with the lowest (best) merge rank
    let bestRank = Infinity;
    let bestLeft = '';
    let bestRight = '';

    for (let i = 0; i < tokens.length - 1; i++) {
      const key = tokens[i] + ' ' + tokens[i + 1];
      const rank = mergeRanks.get(key);
      if (rank !== undefined && rank < bestRank) {
        bestRank = rank;
        bestLeft = tokens[i];
        bestRight = tokens[i + 1];
        if (rank === 0) break; // can't do better
      }
    }

    if (bestRank === Infinity) break; // no more merges possible

    // Merge all occurrences of this pair
    const mergedToken = bestLeft + bestRight;
    const newTokens: string[] = [];
    let i = 0;

    while (i < tokens.length) {
      if (i < tokens.length - 1 && tokens[i] === bestLeft && tokens[i + 1] === bestRight) {
        newTokens.push(mergedToken);
        i += 2;
      } else {
        newTokens.push(tokens[i]);
        i += 1;
      }
    }

    tokens = newTokens;
  }

  return tokens;
}

/**
 * Encode a single pre-token (no special tokens) into BPE token IDs.
 */
function encodePreToken(text: string): number[] {
  if (!b2u || !vocab) return [];

  // Convert text to UTF-8 bytes, then map each byte to its unicode character
  const bytes = Buffer.from(text, 'utf-8');
  const chars: string[] = [];
  for (const byte of bytes) {
    chars.push(b2u.get(byte)!);
  }

  // Apply BPE merges
  const merged = bpeMerge(chars);

  // Map to IDs
  const ids: number[] = [];
  for (const token of merged) {
    const id = vocab.get(token);
    if (id !== undefined) {
      ids.push(id);
    } else {
      // Byte fallback: split into individual characters
      for (const ch of token) {
        const cid = vocab.get(ch);
        if (cid !== undefined) {
          ids.push(cid);
        }
        // If still not found, skip (shouldn't happen with byte-level vocab)
      }
    }
  }
  return ids;
}

// ---------- Public API ----------

/**
 * Tokenize text into an array of token IDs using proper BPE tokenization.
 */
export function tokenize(text: string): number[] {
  loadTokenizer();

  const ids: number[] = [];

  // Split text by special tokens, preserving them
  const segments = splitBySpecialTokens(text);

  for (const segment of segments) {
    if (specialTokens!.has(segment)) {
      // Special token → single ID
      ids.push(specialTokens!.get(segment)!);
    } else {
      // Pre-tokenize with the regex pattern
      const preTokens = preTokenize(segment);
      for (const pt of preTokens) {
        const tokenIds = encodePreToken(pt);
        ids.push(...tokenIds);
      }
    }
  }

  return ids;
}

/**
 * Split text by special tokens, returning alternating [text, special, text, ...] segments.
 */
function splitBySpecialTokens(text: string): string[] {
  if (!specialTokenRe) return [text];

  const segments: string[] = [];
  let lastIndex = 0;

  // Reset regex state
  specialTokenRe.lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = specialTokenRe.exec(text)) !== null) {
    if (match.index > lastIndex) {
      segments.push(text.slice(lastIndex, match.index));
    }
    segments.push(match[0]);
    lastIndex = match.index + match[0].length;
  }

  if (lastIndex < text.length) {
    segments.push(text.slice(lastIndex));
  }

  return segments;
}

/**
 * Pre-tokenize text using the GPT-2 / Qwen2.5 regex pattern.
 */
function preTokenize(text: string): string[] {
  const tokens: string[] = [];
  PRE_TOKENIZER_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = PRE_TOKENIZER_RE.exec(text)) !== null) {
    tokens.push(match[0]);
  }
  return tokens;
}

/**
 * Decode an array of token IDs back into a string.
 * Reverses byte-level encoding to recover the original text.
 */
export function decode(ids: number[]): string {
  loadTokenizer();
  if (!idToToken || !u2b) return '';

  // Map IDs to token strings
  const tokenStrs: string[] = [];
  for (const id of ids) {
    const token = idToToken.get(id);
    if (token !== undefined) {
      tokenStrs.push(token);
    }
  }

  // Join all token strings, then reverse the byte-to-unicode mapping
  const joined = tokenStrs.join('');

  // Convert unicode characters back to bytes
  const byteArr: number[] = [];
  for (const ch of joined) {
    const byte = u2b.get(ch);
    if (byte !== undefined) {
      byteArr.push(byte);
    }
    // Characters not in the u2b map are special tokens that were already handled
    // or multi-byte sequences that were split into individual byte-mapped chars
  }

  // Decode UTF-8 bytes to string
  return Buffer.from(byteArr).toString('utf-8');
}
