// editPlanSchema.ts：编辑计划的「schema + 解析 + 规范化」纯逻辑。
// 单独成文件的原因：llmEngine.ts 顶层就引用了 electron 的 app（取模型路径），
// 无法在纯 Node 冒烟里 import。把不依赖 Electron 的部分抽出来，才能真跑测试。

/** 可调用的 AI 操作（不是调色，是跑一个模型）。 */
export const OP_KEYS = ['denoise', 'super-res', 'sharpen', 'portrait-matting', 'inpaint'] as const;
export type OpKey = (typeof OP_KEYS)[number];

/** 换背景仅 portrait-matting 有意义。 */
export const OP_BACKGROUNDS = ['blur', 'white', 'black'] as const;

export interface EditOp {
  op: OpKey;
  /** 0.2~1，缺省由下游给默认值 */
  strength?: number;
  /** 仅 portrait-matting */
  background?: string;
}

export interface EditPlan {
  globalStyle: Record<string, string>;
  regions: Array<{
    description: string;
    adjustments: Record<string, string>;
  }>;
  /**
   * 要跑的 AI 功能。跟 regions 的区别：regions 是「把这块调成什么样」，
   * ops 是「对整张图跑一个模型」。两者可以同时出现（先跑降噪再局部调色）。
   */
  ops: EditOp[];
  /**
   * 确定性动作（不跑模型、不改像素，只是切开关/改参数/触发流程）：
   * 几何、一键优化、LUT、追色、导出、重置。跟 ops 的区别是 ops 要跑一个神经网络，
   * actions 只是调用已有的确定性能力，结果可预期、无推理开销。
   */
  actions: EditAction[];
}

/** 非调色的确定性动作。 */
export const ACTION_KEYS = [
  'rotate',
  'flip',
  'crop',
  'enhance',
  'lut',
  'color-match',
  'watermark',
  'batch',
  'export',
  'reset',
] as const;
export type ActionKey = (typeof ACTION_KEYS)[number];

/** crop 的合法比例，必须与 GeometryPanel 的 ratios 一致。 */
export const CROP_VALUES = ['free', '1:1', '3:2', '2:3', '4:3', '3:4', '16:9', '9:16'] as const;

/** enhance 的合法模板，必须与 AI_ENHANCE_TEMPLATES 一致；auto = 中性自动优化。 */
export const ENHANCE_VALUES = [
  'auto',
  'smart',
  'vivid',
  'fresh',
  'warm-film',
  'cinema',
  'portrait',
  'landscape',
  'mono',
] as const;

/** export 的合法格式。 */
export const EXPORT_FORMATS = ['jpeg', 'png', 'webp'] as const;

/** reset 的合法范围。 */
export const RESET_SCOPES = ['geometry', 'adjust', 'color', 'all'] as const;

export interface EditAction {
  action: ActionKey;
  /** 动作目标值：角度 / 方向 / 比例 / 模板 / LUT 名 / 导出格式 / 重置范围 */
  value?: string;
  /** 0~1，仅 enhance / lut / color-match 有意义 */
  strength?: number;
  /** 长边像素，仅 export 有意义 */
  size?: number;
}

/** 允许的区域关键字。 */
export const REGION_KEYS = [
  'sky',
  'face',
  'person',
  'background',
  'subject',
  'foreground',
  'building',
] as const;

/**
 * 允许的调整字段及其合法区间。
 * 必须与 GradationStage 真正支持的字段一致——加了渲染器不认的字段，
 * 模型会照着输出，落地时被静默丢弃，等于骗用户。
 */
export const FIELD_RANGE: Record<string, [number, number]> = {
  exposure: [-1, 1],
  temperature: [-1, 1],
  tint: [-1, 1],
  saturation: [-1, 1],
  contrast: [-1, 1],
};

/**
 * 从模型输出里抠出第一个完整的 JSON 对象。
 * 用「括号深度 + 字符串状态机」而不是 indexOf('{') 配 lastIndexOf('}')：
 * 后者在模型先输出一段解释、或 JSON 后面又跟了别的花括号时，会把无关内容
 * 一起圈进来，解析必然失败。
 */
export function extractJsonObject(text: string): string | null {
  const start = text.indexOf('{');
  if (start === -1) return null;
  let depth = 0;
  let inStr = false;
  let escaped = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (inStr) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') inStr = true;
    else if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) return text.slice(start, i + 1);
    }
  }
  return null;
}

/** 把任意值收敛成区间内的有限数字；无法解析时返回 null（该字段丢弃）。 */
export function toNumberInRange(v: unknown, min: number, max: number): number | null {
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) return null;
    return Math.min(max, Math.max(min, v));
  }
  if (typeof v === 'string') {
    const s = v.trim();
    if (!s) return null;
    const n = Number(s);
    if (!Number.isFinite(n)) return null;
    return Math.min(max, Math.max(min, n));
  }
  return null;
}

/**
 * 校验并规范化模型输出：丢弃未知区域描述以外的垃圾、未知字段、越界数值。
 * 返回 null 表示这份输出完全不可用（调用方应重试或回退规则引擎）。
 */
/** 把模型给的 adjustments 对象筛成渲染器真支持的字段（未知字段丢、越界 clamp）。 */
function pickAdjustments(adjRaw: unknown): Record<string, string> {
  const adjustments: Record<string, string> = {};
  if (!adjRaw || typeof adjRaw !== 'object') return adjustments;
  for (const [field, value] of Object.entries(adjRaw as Record<string, unknown>)) {
    const range = FIELD_RANGE[field];
    if (!range) continue; // 渲染器不认的字段直接丢弃
    const n = toNumberInRange(value, range[0], range[1]);
    if (n === null) continue;
    adjustments[field] = String(n);
  }
  return adjustments;
}

/**
 * 层级错位救济。实测 1.5B 有个稳定的坏习惯：把 regions / adjustments / 裸字段
 * 塞进 globalStyle，例如
 *   {"globalStyle":{"adjustments":{"exposure":"0.3"}}}
 *   {"globalStyle":{"tint":"0.3"}}
 *   {"globalStyle":{"regions":[{"description":"sky",...}]}}
 * 语义是对的，只是放错层级；JSON 也完全合法，repairJson 救不了。
 * 直接判死等于白跑一次十几秒的推理，所以这里回收出来当全局调整用。
 */
function rescueFromGlobalStyle(gs: Record<string, unknown>): {
  regions: EditPlan['regions'];
  ops: EditOp[];
} {
  const rescued: EditPlan['regions'] = [];
  const rescuedOps: EditOp[] = [];
  const push = (description: string, adjRaw: unknown) => {
    const adjustments = pickAdjustments(adjRaw);
    // 一个可调整字段都没有的区域没有意义
    if (Object.keys(adjustments).length === 0) return;
    rescued.push({ description, adjustments });
  };

  // ① regions 数组被整体塞进 globalStyle
  const nested = gs.regions;
  if (Array.isArray(nested)) {
    for (const r of nested) {
      if (!r || typeof r !== 'object') continue;
      const rr = r as Record<string, unknown>;
      const description = typeof rr.description === 'string' ? rr.description.trim() : '';
      if (!description) continue;
      push(description, rr.adjustments);
    }
  }

  // ② adjustments 对象 / 裸字段写在 globalStyle 上 —— 调色字段合并为整体（subject）调整，
  //    功能名（denoise 等）单独收进 ops
  const merged: Record<string, unknown> = {};
  if (gs.adjustments && typeof gs.adjustments === 'object') {
    Object.assign(merged, gs.adjustments as Record<string, unknown>);
  }
  for (const [k, v] of Object.entries(gs)) {
    if (FIELD_RANGE[k]) merged[k] = v;
    else if ((OP_KEYS as readonly string[]).includes(k)) rescuedOps.push({ op: k as OpKey });
  }
  // 从 adjustments 里也要捞一遍功能名
  for (const k of Object.keys(merged)) {
    if ((OP_KEYS as readonly string[]).includes(k)) {
      const s = toNumberInRange(merged[k], 0, 1);
      rescuedOps.push(s !== null ? { op: k as OpKey, strength: s } : { op: k as OpKey });
      delete merged[k];
    }
  }
  if (Object.keys(merged).length > 0) push('subject', merged);

  return { regions: rescued, ops: rescuedOps };
}

/** 从一条记录里构建动作（名称已小写）；非法动作返回 null。 */
function buildAction(aa: Record<string, unknown>, name: string): EditAction | null {
  if (!(ACTION_KEYS as readonly string[]).includes(name)) return null;
  const action = name as ActionKey;
  const value = normalizeActionValue(action, aa.value ?? aa.target ?? aa.arg ?? aa.to);
  if (value === null) return null;

  const out: EditAction = { action };
  if (value !== '') out.value = value;
  const strength = toNumberInRange(aa.strength, 0, 1);
  if (strength !== null && (action === 'enhance' || action === 'lut' || action === 'color-match')) {
    out.strength = strength;
  }
  if (action === 'export') {
    const size = toNumberInRange(aa.size ?? aa.maxEdge ?? aa.longEdge, 64, 16384);
    if (size !== null) out.size = Math.round(size);
  }
  return out;
}

/**
 * 解析一个「操作 / 动作」数组，并按**名字**分流成 ops 与 actions。
 *
 * 为什么不按「数组挂在哪个键上」判定：1.5B 分不清这两个桶，两个方向都会写错——
 *   - 写进 ops 的：`{"ops":[{"op":"enhance"}]}`（一键优化）、`{"ops":[{"op":"lut",...}]}`（套滤镜）
 *   - 写进 actions 的：`{"actions":[{"action":"portrait-matting"}]}`（抠图，真机实测出现）
 * 所以这里只认名字：命中 OP_KEYS 的进 ops，命中 ACTION_KEYS 的进 actions，都不命中的丢弃
 * （模型偶尔会编 "upscale"、"beautify" 这类不存在的功能）。
 * 名字允许写在 op / name / feature / action / type 任一键上，大小写不敏感。
 */
function splitEntries(raw: unknown): { ops: EditOp[]; actions: EditAction[] } {
  const byOp = new Map<OpKey, EditOp>();
  const byAction = new Map<ActionKey, EditAction>();
  if (!Array.isArray(raw)) return { ops: [], actions: [] };

  for (const o of raw) {
    if (!o || typeof o !== 'object') continue;
    const oo = o as Record<string, unknown>;
    const nameRaw = oo.op ?? oo.name ?? oo.feature ?? oo.action ?? oo.type;
    const name = typeof nameRaw === 'string' ? nameRaw.trim().toLowerCase() : '';

    if ((OP_KEYS as readonly string[]).includes(name)) {
      const op = name as OpKey;
      const strength = toNumberInRange(oo.strength, 0, 1);
      const bgRaw = typeof oo.background === 'string' ? oo.background.trim().toLowerCase() : '';
      const background =
        op === 'portrait-matting' && (OP_BACKGROUNDS as readonly string[]).includes(bgRaw)
          ? bgRaw
          : undefined;

      const prev = byOp.get(op);
      const merged: EditOp = { op };
      const s = strength ?? prev?.strength;
      if (s !== null && s !== undefined) merged.strength = s;
      const bg = background ?? prev?.background;
      if (bg) merged.background = bg;
      byOp.set(op, merged);
      continue;
    }

    const a = buildAction(oo, name);
    if (a && !byAction.has(a.action)) byAction.set(a.action, a);
  }
  return { ops: [...byOp.values()], actions: [...byAction.values()] };
}

/**
 * 动作 value 归一化。返回 null = 该动作不合法（丢弃）；返回 '' = 合法但不需要 value
 * （仅 color-match）。1.5B 常把中文/口语直接当 value，这里统一收敛成规范取值。
 */
function normalizeActionValue(action: ActionKey, raw: unknown): string | null {
  const s =
    typeof raw === 'string'
      ? raw.trim().toLowerCase()
      : typeof raw === 'number' && Number.isFinite(raw)
        ? String(raw)
        : '';
  switch (action) {
    case 'rotate': {
      const n = Number(s);
      if (Number.isFinite(n)) {
        return String(((Math.round(n / 90) * 90) % 360 + 360) % 360);
      }
      if (/逆|ccw|counter/.test(s)) return '270';
      if (/顺|cw|clock/.test(s)) return '90';
      return null;
    }
    case 'flip': {
      if (/^(h|horizontal|水平|左右|镜像)$/.test(s)) return 'h';
      if (/^(v|vertical|垂直|上下)$/.test(s)) return 'v';
      if (/both|都|同时/.test(s)) return 'both';
      return null;
    }
    case 'crop': {
      const norm = s.replace(/\s/g, '').replace(/[：]/g, ':').replace(/[×xX*]/g, ':');
      if (!norm || norm === 'free' || /自由|原比例|不裁|取消裁/.test(norm)) return 'free';
      const m = norm.match(/^(\d+(?:\.\d+)?):(\d+(?:\.\d+)?)$/);
      if (!m) return null;
      const want = Number(m[1]) / Number(m[2]);
      // 收敛到最近的预设比例（模型可能给 3:4.02 或 1.78 这类近似值）
      let best: string | null = null;
      let bestDiff = Infinity;
      for (const c of CROP_VALUES) {
        if (c === 'free') continue;
        const [x, y] = c.split(':').map(Number);
        const d = Math.abs(want - x / y);
        if (d < bestDiff) {
          bestDiff = d;
          best = c;
        }
      }
      return best !== null && bestDiff <= 0.08 ? best : null;
    }
    case 'enhance': {
      if (!s || s === 'auto' || /自动|智能优化|一键优化|优化一下/.test(s)) return 'auto';
      const alias: Record<string, string> = {
        smart: 'smart',
        智能: 'smart',
        通用: 'smart',
        vivid: 'vivid',
        鲜艳: 'vivid',
        浓郁: 'vivid',
        fresh: 'fresh',
        清新: 'fresh',
        日系: 'fresh',
        'warm-film': 'warm-film',
        暖调: 'warm-film',
        胶片: 'warm-film',
        cinema: 'cinema',
        电影: 'cinema',
        电影感: 'cinema',
        portrait: 'portrait',
        人像: 'portrait',
        landscape: 'landscape',
        风光: 'landscape',
        风景: 'landscape',
        mono: 'mono',
        黑白: 'mono',
      };
      return alias[s] ?? null;
    }
    case 'lut':
      // LUT 名交给渲染层按 id / 名称模糊匹配（那里才有完整清单），这里只要求非空
      return s || null;
    case 'export': {
      if (!s || /^(jpe?g|jpg)$/.test(s)) return 'jpeg';
      if (/^png/.test(s)) return 'png';
      if (/^webp$/.test(s)) return 'webp';
      return null;
    }
    case 'reset': {
      if (!s || /all|全部|所有|一切/.test(s)) return 'all';
      if (/geometry|几何|裁剪|旋转|翻转|构图/.test(s)) return 'geometry';
      if (/adjust|影调|调色|曝光|参数/.test(s)) return 'adjust';
      if (/color|色彩|颜色/.test(s)) return 'color';
      return null;
    }
    case 'color-match':
      return ''; // 需要用户在弹窗里选参考图，不需要 value
    case 'watermark':
      return ''; // 水印文案/样式在工作室里配，动作本身不带 value
    case 'batch':
      return ''; // 批量要选文件与输出目录，动作本身不带 value
  }
}

/**
 * 层级错位救济（动作版）。1.5B 会把动作名当普通字段写在 globalStyle / adjustments 上，
 * 例如 {"globalStyle":{"rotate":"90"}}、{"adjustments":{"crop":"1:1"}}。
 * 语义对、层级错，直接丢等于白跑一次推理，这里捞出来转成 actions。
 */
function harvestActionFields(src: unknown): EditAction[] {
  if (!src || typeof src !== 'object') return [];
  const out: EditAction[] = [];
  for (const [k, v] of Object.entries(src as Record<string, unknown>)) {
    const key = k.trim().toLowerCase();
    if (!(ACTION_KEYS as readonly string[]).includes(key)) continue;
    const action = key as ActionKey;
    const value = normalizeActionValue(action, v);
    if (value === null) continue;
    const a: EditAction = { action };
    if (value !== '') a.value = value;
    out.push(a);
  }
  return out;
}

export function normalizePlan(raw: unknown): EditPlan | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;

  const globalStyle: Record<string, string> = {};
  const gsObj = obj.globalStyle;
  const gs: Record<string, unknown> =
    gsObj && typeof gsObj === 'object' ? (gsObj as Record<string, unknown>) : {};
  const style = gs.style;
  if (typeof style === 'string' && style.trim()) globalStyle.style = style.trim();

  const rawRegions = Array.isArray(obj.regions) ? obj.regions : [];
  const regions: EditPlan['regions'] = [];
  // 模型另一个坏习惯：把功能名当调色字段写，如 {"adjustments":{"super-res":"0.8"}}。
  // 这些字段本来会被当「渲染器不认的字段」丢掉，连带整条计划作废——捞出来转成 ops。
  const opsFromFields = new Map<OpKey, EditOp>();
  const harvestOpFields = (adjRaw: unknown): void => {
    if (!adjRaw || typeof adjRaw !== 'object') return;
    for (const [k, v] of Object.entries(adjRaw as Record<string, unknown>)) {
      if (!(OP_KEYS as readonly string[]).includes(k)) continue;
      const op = k as OpKey;
      if (opsFromFields.has(op)) continue;
      const s = toNumberInRange(v, 0, 1);
      opsFromFields.set(op, s !== null ? { op, strength: s } : { op });
    }
  };

  // 动作的错位回收：模型常把动作名当普通字段塞进 adjustments / globalStyle
  const actionsFromFields: EditAction[] = [];
  const harvestActions = (src: unknown): void => {
    for (const a of harvestActionFields(src)) {
      if (!actionsFromFields.some((x) => x.action === a.action)) actionsFromFields.push(a);
    }
  };

  for (const r of rawRegions) {
    if (!r || typeof r !== 'object') continue;
    const rr = r as Record<string, unknown>;
    // 区域允许模型写中文描述（下游 mapRegionDescription 会再映射一次）
    const description = typeof rr.description === 'string' ? rr.description.trim() : '';
    if (!description) continue;
    harvestOpFields(rr.adjustments);
    harvestActions(rr.adjustments);
    const adjustments = pickAdjustments(rr.adjustments);
    if (Object.keys(adjustments).length === 0) continue;
    regions.push({ description, adjustments });
  }

  // 正常层级一个区域都没拿到时，才去 globalStyle 里回收（不覆盖正常结果）
  const rescued = regions.length === 0 ? rescueFromGlobalStyle(gs) : { regions: [], ops: [] };
  for (const r of rescued.regions) regions.push(r);

  // globalStyle 上的动作字段：无论 regions 是否为空都回收（两者互不影响）
  harvestActions(gs);

  // 两个数组键都按名字分流（模型会把 op 写进 actions、把 action 写进 ops），
  // 再合并字段里捞到的、以及 globalStyle 救济出来的，同名只留一个
  const fromOps = splitEntries(obj.ops);
  const fromActions = splitEntries(obj.actions);

  const byOp = new Map<OpKey, EditOp>();
  for (const o of [...fromOps.ops, ...fromActions.ops, ...opsFromFields.values(), ...rescued.ops]) {
    const prev = byOp.get(o.op);
    if (!prev) {
      byOp.set(o.op, o);
      continue;
    }
    // 同一个功能只保留一份，但把「后出现那份才带的」参数补上——
    // 例如 ops 里写了 {"op":"inpaint"}、adjustments 里写了 {"inpaint":"0.8"}，
    // 先到先得会把 0.8 丢掉，用户设的强度就没了。
    if (prev.strength === undefined && o.strength !== undefined) prev.strength = o.strength;
    if (prev.background === undefined && o.background !== undefined) prev.background = o.background;
  }
  const ops = [...byOp.values()];

  // 动作：显式 actions 键优先，其次从 ops 键分流出来的，最后错位回收，同名只留一个
  const byAction = new Map<ActionKey, EditAction>();
  for (const a of [...fromActions.actions, ...fromOps.actions, ...actionsFromFields]) {
    if (!byAction.has(a.action)) byAction.set(a.action, a);
  }
  const actions = [...byAction.values()];

  if (
    !globalStyle.style &&
    regions.length === 0 &&
    ops.length === 0 &&
    actions.length === 0
  ) {
    return null;
  }
  return { globalStyle, regions, ops, actions };
}

/**
 * 指令里出现这些词，说明用户明确要一个「动作 / AI 功能」，不是单纯调色。
 * 命中任一个 → 不认为是纯调色，不做动作抑制。
 */
const ACTION_TRIGGER =
  /优化|增强|一键|滤镜|lut|旋转|翻转|裁剪|裁成|裁切|裁个|导出|保存|下载|重置|恢复|还原|追色|水印|批量|降噪|噪|锐化|清晰|抠图|抠出|换背景|移除|去掉|删除|涂抹|磨皮|瘦脸|风格/;

/** 调色意图词。没有这些词时即便模型写了动作也先留着（避免过度抑制）。 */
const COLOR_INTENT =
  /亮|暗|鲜艳|浓郁|饱和|对比|冷暖|偏暖|偏冷|色温|色调|曝光|通透|胶片|氛围|质感|黑白|灰|褪|青|橙|绿|黄|蓝|红|紫|粉|调色|修色/;

/** 是否为「纯调色」指令：没有任何动作/功能触发词，且带明显调色意图。 */
export function isPureColorInstruction(text: string): boolean {
  const t = text.trim();
  if (!t) return false;
  if (ACTION_TRIGGER.test(t)) return false;
  return COLOR_INTENT.test(t);
}

/**
 * 「纯调色」护栏。实测 1.5B 分不清「整体调亮一点」和「一键优化」，两条都吐 enhance。
 * 后果不只是分类错：store 会直接跑自动优化，用户想要"亮一点"却得到整张图重调色。
 * 这里做确定性抑制——指令是纯调色时，丢掉模型误加的 enhance / lut / color-match
 * （几何 / 导出 / 重置都有明确触发词，不会误伤）。
 *
 * 抑制后若计划变空则返回 null，上层会回退规则引擎（PromptStyleEngine 认得
 * "调亮 / 压暗 / 鲜艳 / 冷暖"这些词，落地反而更贴合用户意图）。
 */
export function dropUnrequestedActions(plan: EditPlan, instruction: string): EditPlan | null {
  if (!isPureColorInstruction(instruction)) return plan;
  if (plan.actions.length === 0) return plan;
  if (!plan.globalStyle.style && plan.regions.length === 0 && plan.ops.length === 0) {
    return null;
  }
  return { ...plan, actions: [] };
}

/**
 * 修「值位置又开了一个键值对（少写 `{`）」这种坏法。实测「帮我把背景里那个路人去掉」：
 *   {"adjustments":{"inpaint":"strength":"0.8"}}
 * 「字符串-冒号-字符串-冒号」在合法 JSON 里不可能出现（合法写法中间必有 `,` 或 `{`），
 * 所以这个替换只会命中坏 JSON，不会误伤好 JSON。
 * 保留外层键（通常才是语义名，如 inpaint），丢掉内层属性名，得到 {"inpaint":"0.8"}：
 * 括号依然平衡，语义也没丢（inpaint 会被 harvestOpFields 收进 ops，0.8 当强度）。
 */
function fixDoubledKey(text: string): string {
  return text.replace(
    /"([^"\\]+)":"[^"\\]+":("(?:[^"\\]|\\.)*"|-?\d+(?:\.\d+)?|true|false|null)/g,
    '"$1":$2'
  );
}

/**
 * JSON 容错修复。实测 Qwen2.5-0.5B 生成编辑计划时最常见的错误是**多写一个 `}`**
 * （`"adjustments":{...}}}` 这种），偶尔还会被 max_new_tokens 截断。
 * 6 条真实指令实测里 5 条失败，其中 4 条都属于这两类——语义是对的，只是括号不配。
 *
 * 策略：
 *   - 遇到与栈顶不匹配的闭括号 → 直接丢弃（多写的）
 *   - 结尾栈没弹空（被截断）→ 按栈倒序补回 `}` / `]`
 *   - 闭括号前的尾逗号 → 去掉（`{"a":1,}` 非法）
 */
export function repairJson(text: string): string {
  text = fixDoubledKey(text);
  let out = '';
  const stack: string[] = [];
  let inStr = false;
  let escaped = false;
  const dropTrailingComma = () => {
    let i = out.length - 1;
    while (i >= 0 && (out[i] === ',' || out[i] === ' ' || out[i] === '\n' || out[i] === '\t')) i--;
    out = out.slice(0, i + 1);
  };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inStr) {
      out += ch;
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') {
      inStr = true;
      out += ch;
      continue;
    }
    if (ch === '{') {
      stack.push('}');
      out += ch;
      continue;
    }
    if (ch === '[') {
      stack.push(']');
      out += ch;
      continue;
    }
    if (ch === '}' || ch === ']') {
      // 只有与栈顶匹配的闭括号才保留，多写的一律丢弃
      if (stack.length > 0 && stack[stack.length - 1] === ch) {
        stack.pop();
        dropTrailingComma();
        out += ch;
      }
      continue;
    }
    out += ch;
  }
  // 被截断：按未闭合的顺序补回来
  while (stack.length > 0) {
    dropTrailingComma();
    out += stack.pop();
  }
  return out;
}

/** 找到 openAt 处 `{` 的配对 `}`（跳字符串）；找不到返回 -1。 */
function matchBrace(text: string, openAt: number): number {
  let depth = 0;
  let inStr = false;
  let escaped = false;
  for (let i = openAt; i < text.length; i++) {
    const ch = text[i];
    if (inStr) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') inStr = true;
    else if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/**
 * 去掉「值后面又开了一个没有键的对象」。
 * 实测「人像皮肤再白一点，嘴唇红一点」时模型吐的是
 *   {"globalStyle":{"style":"无"},{"regions":[ ... ]}}
 *                                  ↑ 这里多包了一层、且没有键名
 * 抽掉这一对括号就变成合法的 {"globalStyle":{...},"regions":[ ... ]}。
 *
 * 只在前面所有候选都解析失败后才尝试，所以最坏情况也就是继续返回 null。
 */
function stripBareObjects(text: string): string[] {
  const out: string[] = [];
  let from = 0;
  for (;;) {
    const i = text.indexOf('},{', from);
    if (i === -1) break;
    const openAt = i + 2;
    const closeAt = matchBrace(text, openAt);
    if (closeAt !== -1) {
      out.push(text.slice(0, openAt) + text.slice(openAt + 1, closeAt) + text.slice(closeAt + 1));
    }
    from = i + 1;
  }
  return out;
}

/**
 * 取「首个 `{` → 最后一个闭括号」的整段，供容错修复使用。
 * 不能复用 extractJsonObject：模型多写一个 `}` 时它会在多余的括号处提前判定
 * 深度归零并返回，把后面的 regions 全截掉（实测「胶片」那条就丢了第二个区域）。
 */
function sliceForRepair(text: string): string | null {
  const start = text.indexOf('{');
  if (start === -1) return null;
  const lastObj = text.lastIndexOf('}');
  const lastArr = text.lastIndexOf(']');
  const end = Math.max(lastObj, lastArr);
  if (end <= start) return null;
  return text.slice(start, end + 1);
}

/** 一步到位：文本 → 规范化计划（失败返回 null）。 */
export function parsePlanText(text: string): EditPlan | null {
  // 注意：extractJsonObject 在「输出被截断」时返回 null，
  // 但那种情况恰恰是 repairJson 能救的，所以不能在这里提前 return。
  const jsonStr = extractJsonObject(text);
  const raw = sliceForRepair(text);
  // 先严格解析；失败再用容错修复重试（模型多写/截断括号时靠这步救回来）
  const candidates: string[] = [];
  if (jsonStr) candidates.push(jsonStr);
  if (raw) {
    const repaired = repairJson(raw);
    candidates.push(repaired);
    // 最后一层兜底：去掉无键对象（实测「皮肤再白一点」那条就靠这步）
    candidates.push(...stripBareObjects(repaired));
  }
  for (const candidate of candidates) {
    try {
      const plan = normalizePlan(JSON.parse(candidate));
      if (plan) return plan;
    } catch {
      /* 换下一个候选 */
    }
  }
  return null;
}
