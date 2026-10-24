// ============================================================
// MCP 工具执行器（渲染进程侧）
//
// 定位：这是「让外部智能体接管本软件」的唯一执行面。所有工具都通过
// 编辑器 store / AI store / window.api 三条既有通路完成，**不新增业务逻辑**，
// 因此智能体操作与用户手动操作走的是完全同一条代码路径（包括撤销快照、
// 授权门禁、档位限制），不存在「自动化能做人不能做的事」的旁路。
//
// 为什么放在渲染进程：
//   编辑器参数、蒙版、笔刷、示波器都活在渲染进程的 store 与渲染器里；
//   主进程只做中转（见 electron/mcpBridge.ts），不持有任何编辑状态。
//   这样桥接层是纯管道，重放/审计/断连都不会污染编辑状态。
//
// 工具清单本身也是单一数据源：MCP 服务的 tools/list 通过桥接向这里取，
// 不在服务器里复制一份，避免「清单与实现两处漂移」。
// ============================================================

import type { Pinia } from 'pinia';
import { useEditorStore } from '../../stores/editor';
import { useAiEditStore } from '../../stores/aiEdit';
import { cloneParams } from '../../types/EditParams';
import { scopeFrame } from '../analysis/scopeBus';
import { isRawFileName } from '../image/rawExtractor';
import { runExport } from '../export/exporter';

export interface McpParamDef {
  name: string;
  type: 'string' | 'number' | 'boolean' | 'object' | 'array';
  required?: boolean;
  description: string;
}

export interface McpToolDef {
  name: string;
  group: string;
  description: string;
  /** 破坏性工具：必须显式传 confirm:true 才会执行（删模型 / 清数据 / 卸载插件） */
  destructive?: boolean;
  params?: McpParamDef[];
}

// ---------------------------------------------------------------- 工具清单

export function mcpToolDefs(): McpToolDef[] {
  return [
    // ---- 应用与窗口 ----
    { name: 'app.meta', group: '应用', description: '应用版本、构建号、档位' },
    {
      name: 'app.setLocale',
      group: '应用',
      description: '切换界面语言（zh-CN / en）',
      params: [{ name: 'locale', type: 'string', required: true, description: 'zh-CN 或 en' }],
    },
    {
      name: 'window.control',
      group: '应用',
      description: '窗口控制：最小化 / 最大化 / 关闭',
      params: [{ name: 'action', type: 'string', required: true, description: 'minimize | maximize | close' }],
    },
    {
      name: 'window.setSize',
      group: '应用',
      description: '设置窗口尺寸',
      params: [
        { name: 'width', type: 'number', required: true, description: '宽度' },
        { name: 'height', type: 'number', required: true, description: '高度' },
      ],
    },
    { name: 'window.getBounds', group: '应用', description: '读取窗口位置与尺寸' },
    {
      name: 'menu.relay',
      group: '应用',
      description: '触发主菜单动作（与点击菜单等价）',
      params: [{ name: 'action', type: 'string', required: true, description: '菜单动作名' }],
    },
    { name: 'updater.check', group: '应用', description: '检查更新' },
    { name: 'updater.install', group: '应用', description: '安装已下载的更新', destructive: true },

    // ---- 文件与会话 ----
    {
      name: 'image.open',
      group: '文件',
      description: '按绝对路径打开一张图片（等价于拖入文件，会为该路径授予读权限）',
      params: [{ name: 'path', type: 'string', required: true, description: '图片绝对路径' }],
    },
    { name: 'image.meta', group: '文件', description: '当前图片的尺寸、色彩等元信息' },
    { name: 'image.hasImage', group: '文件', description: '当前是否已载入图片' },
    { name: 'session.peek', group: '文件', description: '探查上次未恢复的会话（不载入图片）' },
    {
      name: 'session.save',
      group: '文件',
      description: '保存当前会话（下次启动可恢复）',
      params: [{ name: 'params', type: 'object', description: '可选，覆盖写入的参数；默认用当前参数' }],
    },
    { name: 'session.clear', group: '文件', description: '清除已保存的会话', destructive: true },
    { name: 'recent.list', group: '文件', description: '最近打开的文件列表' },
    {
      name: 'recent.open',
      group: '文件',
      description: '按序号打开最近文件',
      params: [{ name: 'index', type: 'number', required: true, description: '列表序号，从 0 开始' }],
    },
    {
      name: 'file.read',
      group: '文件',
      description: '读取文件的字节数（不回传内容，避免大文件撑爆通道）',
      params: [{ name: 'path', type: 'string', required: true, description: '绝对路径' }],
    },
    {
      name: 'file.write',
      group: '文件',
      description: '把 base64 内容写入指定路径（覆盖）',
      params: [
        { name: 'path', type: 'string', required: true, description: '绝对路径' },
        { name: 'base64', type: 'string', required: true, description: 'Base64 编码的字节内容' },
      ],
    },
    { name: 'file.pickDir', group: '文件', description: '弹出目录选择对话框（需人工操作）' },
    {
      name: 'raw.decode',
      group: '文件',
      description: '用 LibRaw 全分辨率解码 RAW 文件',
      params: [
        { name: 'path', type: 'string', required: true, description: 'RAW 文件绝对路径' },
        { name: 'quality', type: 'string', description: 'fast 或 high，默认 fast' },
      ],
    },

    // ---- 参数与历史 ----
    { name: 'params.get', group: '参数', description: '读取当前全部调色参数' },
    {
      name: 'params.set',
      group: '参数',
      description: '按补丁合并修改调色参数（深层合并，未知字段被忽略；会记一次撤销点）',
      params: [{ name: 'patch', type: 'object', required: true, description: '参数补丁，结构同 params.get 的子树' }],
    },
    {
      name: 'params.reset',
      group: '参数',
      description: '重置参数范围',
      params: [{ name: 'scope', type: 'string', required: true, description: 'color | adjust | geometry | all' }],
    },
    {
      name: 'softproof.set',
      group: '参数',
      description: '软打样（只影响预览，不进导出）：开关、目标色彩空间、色域外高亮',
      params: [
        { name: 'enabled', type: 'boolean', description: '是否启用模拟（false 关闭）' },
        { name: 'target', type: 'string', description: 'srgb | adobe-rgb | display-p3 | cmyk' },
        { name: 'gamutWarning', type: 'boolean', description: '是否把目标色域外的像素高亮成洋红' },
      ],
    },
    { name: 'history.undo', group: '参数', description: '撤销' },
    { name: 'history.redo', group: '参数', description: '重做' },
    {
      name: 'view.original',
      group: '参数',
      description: '按住看原图（对比开关）',
      params: [{ name: 'on', type: 'boolean', required: true, description: 'true 显示原图' }],
    },
    { name: 'view.reset', group: '参数', description: '重置视图缩放与平移' },

    // ---- 预设 / LUT / 追色 ----
    { name: 'preset.list', group: '预设', description: '列出用户调色预设' },
    {
      name: 'preset.apply',
      group: '预设',
      description: '按名字应用用户预设',
      params: [{ name: 'name', type: 'string', required: true, description: '预设名' }],
    },
    {
      name: 'preset.save',
      group: '预设',
      description: '把当前参数保存为预设',
      params: [{ name: 'name', type: 'string', required: true, description: '预设名' }],
    },
    {
      name: 'preset.remove',
      group: '预设',
      description: '删除预设',
      params: [{ name: 'id', type: 'string', required: true, description: '预设 id' }],
      destructive: true,
    },
    { name: 'lut.list', group: 'LUT', description: '列出用户 LUT 库' },
    {
      name: 'lut.apply',
      group: 'LUT',
      description: '应用 LUT（先查用户库，再查内置）',
      params: [{ name: 'id', type: 'string', required: true, description: 'LUT id' }],
    },
    {
      name: 'lut.strength',
      group: 'LUT',
      description: '设置 LUT 强度',
      params: [{ name: 'value', type: 'number', required: true, description: '0~1' }],
    },
    { name: 'lut.remove', group: 'LUT', description: '移除当前 LUT' },
    { name: 'lut.import', group: 'LUT', description: '导入 .cube（弹出对话框，需人工操作）' },
    { name: 'colormatch.apply', group: '追色', description: '应用追色' },
    {
      name: 'colormatch.strength',
      group: '追色',
      description: '设置追色强度',
      params: [{ name: 'value', type: 'number', required: true, description: '0~1' }],
    },
    { name: 'colormatch.clear', group: '追色', description: '清除追色' },

    // ---- 调色动作 ----
    { name: 'enhance.auto', group: '调色', description: '一键自动优化' },
    {
      name: 'enhance.ai',
      group: '调色',
      description: '应用 AI 增强模板',
      params: [{ name: 'templateId', type: 'string', required: true, description: '模板 id' }],
    },
    {
      name: 'enhance.strength',
      group: '调色',
      description: '设置自动增强强度',
      params: [{ name: 'value', type: 'number', required: true, description: '0~1' }],
    },
    {
      name: 'prompt.apply',
      group: '调色',
      description: '说人话修图：把自然语言指令交给本地解析链（规则引擎 / 语义 / 本地 LLM）执行',
      params: [{ name: 'text', type: 'string', required: true, description: '自然语言指令' }],
    },
    {
      name: 'prompt.strength',
      group: '调色',
      description: '设置指令修图强度',
      params: [{ name: 'value', type: 'number', required: true, description: '0~1' }],
    },
    { name: 'prompt.reset', group: '调色', description: '清除指令修图结果' },
    {
      name: 'gradation.add',
      group: '调色',
      description: '新增一层局部蒙版（渐变 / 亮度 / 颜色 / 多边形 / 天空 / 皮肤 / 矩形选框 / 椭圆选框）',
      params: [
        { name: 'type', type: 'string', description: 'linear | radial | brush | luminance | color | polygon | sky | skin | rect | ellipse，默认 linear' },
        { name: 'x1', type: 'number', description: '起点 x（归一化 0~1，左上原点）' },
        { name: 'y1', type: 'number', description: '起点 y' },
        { name: 'x2', type: 'number', description: '终点 x' },
        { name: 'y2', type: 'number', description: '终点 y' },
        { name: 'feather', type: 'number', description: '羽化 0~0.3（仅 rect / ellipse，0 为硬边）' },
        { name: 'exposure', type: 'number', description: '蒙版内曝光（EV，-2~2）' },
        { name: 'invert', type: 'boolean', description: '反选：true 则只调这块之外（与差集同时开启会相互抵消）' },
      ],
    },
    {
      name: 'tone.set',
      group: '调色',
      description: '设置参数化色调曲线（四段分区；阴影/暗部/亮部/高光各 -100~100）',
      params: [
        { name: 'shadows', type: 'number', description: '阴影段提压 -100 ~ 100' },
        { name: 'darks', type: 'number', description: '暗部段提压 -100 ~ 100' },
        { name: 'lights', type: 'number', description: '亮部段提压 -100 ~ 100' },
        { name: 'highlights', type: 'number', description: '高光段提压 -100 ~ 100' },
        { name: 'split1', type: 'number', description: '阴影/暗部边界 0.05 ~ 0.9' },
        { name: 'split2', type: 'number', description: '暗部/亮部边界 0.1 ~ 0.9' },
        { name: 'split3', type: 'number', description: '亮部/高光边界 0.15 ~ 0.95' },
        { name: 'enabled', type: 'boolean', description: '是否启用（给了非零分区值则默认启用）' },
      ],
    },
    { name: 'tone.reset', group: '调色', description: '参数化色调曲线复位（四段归零，边界保留）' },
    { name: 'raw.convert', group: '调色', description: '一键转档：直方图定黑白场 + 曝光归位 + 四段分区归位（可撤销）' },
    { name: 'geometry.flipH', group: '几何', description: '水平翻转' },
    { name: 'geometry.flipV', group: '几何', description: '垂直翻转' },
    {
      name: 'crop.set',
      group: '几何',
      description: '设置裁剪框',
      params: [
        { name: 'x', type: 'number', required: true, description: '左' },
        { name: 'y', type: 'number', required: true, description: '上' },
        { name: 'width', type: 'number', required: true, description: '宽' },
        { name: 'height', type: 'number', required: true, description: '高' },
      ],
    },
    { name: 'crop.reset', group: '几何', description: '重置裁剪' },

    // ---- 修饰：仿制图章 / 污点修复（纯算法，两档均可用） ----
    {
      name: 'retouch.stamp',
      group: '修饰',
      description:
        '仿制图章：从 from 处取样，沿 to 路径把像素搬过去。坐标一律归一化 0..1（y 向下）',
      params: [
        { name: 'from', type: 'object', required: true, description: '取样点 {x,y}' },
        { name: 'to', type: 'array', required: true, description: '落笔路径 [{x,y}, ...]，至少一个点' },
        { name: 'radius', type: 'number', description: '笔刷半径（相对长边），默认 0.02' },
        { name: 'hardness', type: 'number', description: '边缘硬度 0..1，默认 0.4' },
        { name: 'opacity', type: 'number', description: '不透明度 0..1，默认 1' },
      ],
    },
    {
      name: 'retouch.heal',
      group: '修饰',
      description: '污点修复：沿 path 抹掉瑕疵，自动从周边挑最像的补丁回填。适合痘印/噪点等小瑕疵',
      params: [
        { name: 'path', type: 'array', required: true, description: '路径 [{x,y}, ...]，至少一个点' },
        { name: 'radius', type: 'number', description: '笔刷半径（相对长边，上限 0.06），默认 0.012' },
      ],
    },
    { name: 'retouch.undo', group: '修饰', description: '撤销最后一笔修饰' },
    { name: 'retouch.clear', group: '修饰', description: '清空全部修饰笔画' },
    { name: 'retouch.list', group: '修饰', description: '列出当前修饰笔画摘要' },

    // ---- AI ----
    { name: 'ai.features', group: 'AI', description: '查询可用原生 AI 能力与后端' },
    {
      name: 'ai.nativeProcess',
      group: 'AI',
      description: '跑原生 AI 推理（抠图 / 降噪 / 超分 / 锐化 / 蒙版 / 修复）；结果可写入 outPath',
      params: [
        { name: 'inputPath', type: 'string', required: true, description: '输入图片绝对路径' },
        { name: 'ops', type: 'array', required: true, description: '操作数组，元素形如 {feature,strength,scale,background}' },
        { name: 'outPath', type: 'string', description: '可选，把结果写入该路径' },
      ],
    },
    { name: 'ai.cancel', group: 'AI', description: '取消正在进行的原生 AI 推理' },
    {
      name: 'ai.mask',
      group: 'AI',
      description: '生成 AI 区域蒙版（depth 深度 / subject 主体）',
      params: [{ name: 'feature', type: 'string', required: true, description: 'depth 或 subject' }],
    },
    { name: 'ai.relight.start', group: 'AI', description: '启动 AI 重照明' },
    {
      name: 'ai.relight.field',
      group: 'AI',
      description: '设置重照明参数字段',
      params: [
        { name: 'key', type: 'string', required: true, description: '字段名' },
        { name: 'value', type: 'number', required: true, description: '数值' },
      ],
    },
    {
      name: 'ai.relight.enable',
      group: 'AI',
      description: '开关重照明',
      params: [{ name: 'on', type: 'boolean', required: true, description: 'true 启用' }],
    },
    { name: 'ai.faceRefine.start', group: 'AI', description: '启动 AI 人脸精修' },
    {
      name: 'ai.pixel.toggle',
      group: 'AI',
      description: '开关像素级 AI 操作（portrait-matting / denoise / super-res / sharpen 等）',
      params: [
        { name: 'feature', type: 'string', required: true, description: '功能名' },
        { name: 'on', type: 'boolean', required: true, description: 'true 开启' },
        { name: 'strength', type: 'number', description: '可选强度' },
      ],
    },
    { name: 'ai.pixel.list', group: 'AI', description: '列出已启用的像素级 AI 操作' },
    {
      name: 'ai.parsePlan',
      group: 'AI',
      description: '把自然语言解析为编辑计划（不走本地 LLM）',
      params: [{ name: 'text', type: 'string', required: true, description: '指令文本' }],
    },
    {
      name: 'ai.llmParse',
      group: 'AI',
      description: '用本地 LLM 解析任意修图指令为编辑计划',
      params: [{ name: 'text', type: 'string', required: true, description: '指令文本' }],
    },
    {
      name: 'ai.styleMatch',
      group: 'AI',
      description: '语义风格匹配（可返回 TopN）',
      params: [
        { name: 'text', type: 'string', required: true, description: '风格描述' },
        { name: 'topN', type: 'number', description: '返回前 N 个' },
      ],
    },

    // ---- 分析 ----
    { name: 'analyze.scopes', group: '分析', description: '读取当前画面的直方图指标与波形/矢量示波器摘要（数据源为调色后的管线末端）' },
    { name: 'analyze.histogram', group: '分析', description: '读取亮度与 RGB 直方图（各 256 档）' },

    // ---- 导出 ----
    {
      name: 'export.image',
      group: '导出',
      description: '导出当前结果；给 path 则落盘，否则只回传字节数',
      params: [
        // 格式清单必须与实现同步：加过 tiff 之后这里还写着「png | jpeg | webp」，
        // 客户端只看得到描述，于是永远不会去用 tiff（外部智能体实测因此判它为「不支持」）。
        { name: 'format', type: 'string', description: 'png | jpeg | webp | tiff，默认 png' },
        { name: 'path', type: 'string', description: '可选输出绝对路径' },
      ],
    },
    {
      name: 'export.upscaled',
      group: '导出',
      description: '按倍率走全分辨率导出（1/2/4）',
      params: [
        { name: 'scale', type: 'number', description: '1 | 2 | 4，默认 2' },
        { name: 'path', type: 'string', description: '可选输出绝对路径' },
      ],
    },
    {
      name: 'export.clipboard',
      group: '导出',
      description: '把当前结果写入系统剪贴板',
    },
    { name: 'export.cancel', group: '导出', description: '取消正在进行的导出' },

    // ---- 数据 / 模型 / 插件 ----
    { name: 'data.info', group: '数据', description: '数据目录信息' },
    { name: 'data.usage', group: '数据', description: '磁盘占用统计' },
    { name: 'data.clearModels', group: '数据', description: '清空已下载模型（不可撤销）', destructive: true },
    { name: 'models.list', group: '模型', description: '列出 AI 模型及下载状态' },
    {
      name: 'models.isDownloaded',
      group: '模型',
      description: '查询某模型是否已下载',
      params: [{ name: 'key', type: 'string', required: true, description: '模型 key' }],
    },
    {
      name: 'models.download',
      group: '模型',
      description: '下载模型',
      params: [{ name: 'desc', type: 'object', required: true, description: '模型描述对象（取自 models.list）' }],
    },
    {
      name: 'models.remove',
      group: '模型',
      description: '删除模型',
      params: [{ name: 'key', type: 'string', required: true, description: '模型 key' }],
      destructive: true,
    },
    { name: 'plugins.scan', group: '插件', description: '扫描已安装插件' },
    { name: 'plugins.diagnose', group: '插件', description: '插件诊断' },
    {
      name: 'plugins.fetchStore',
      group: '插件',
      description: '拉取插件商店列表',
      params: [{ name: 'url', type: 'string', required: true, description: '商店地址' }],
    },
    {
      name: 'plugins.install',
      group: '插件',
      description: '安装插件',
      params: [{ name: 'remote', type: 'object', required: true, description: '商店条目对象' }],
      destructive: true,
    },
    {
      name: 'plugins.uninstall',
      group: '插件',
      description: '卸载插件',
      params: [{ name: 'id', type: 'string', required: true, description: '插件 id' }],
      destructive: true,
    },
    {
      name: 'plugins.repair',
      group: '插件',
      description: '修复插件',
      params: [{ name: 'remote', type: 'object', required: true, description: '商店条目对象' }],
    },

    // ---- 桥接自身 ----
    { name: 'mcp.listTools', group: '元', description: '列出全部可用工具（与 tools/list 同源）' },
  ];
}

// ---------------------------------------------------------------- 实现

type Args = Record<string, unknown>;

function toArrayBuffer(v: unknown): ArrayBuffer | null {
  if (v instanceof ArrayBuffer) return v;
  if (v instanceof Uint8Array) return v.buffer.slice(v.byteOffset, v.byteOffset + v.byteLength);
  if (Array.isArray(v)) return new Uint8Array(v as number[]).buffer;
  return null;
}

function bytesOf(v: unknown): Uint8Array | null {
  if (v instanceof Uint8Array) return v;
  const ab = toArrayBuffer(v);
  return ab ? new Uint8Array(ab) : null;
}

function toBase64(v: unknown): string {
  const u8 = bytesOf(v);
  if (!u8) return '';
  let s = '';
  const CH = 0x8000;
  for (let i = 0; i < u8.length; i += CH) s += String.fromCharCode(...u8.subarray(i, i + CH));
  // 用 Buffer 更稳，但渲染进程无 Buffer；btoa 足够
  return btoa(s);
}

function fromBase64(b64: string): Uint8Array {
  const bin = atob(b64);
  const u8 = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
  return u8;
}

/** 深层合并补丁到目标对象；只覆盖已存在的同类型叶子，遇数组/标量整体替换。 */
/** 归一化路径点数组 → 扁平 [x0,y0,x1,y1,...] */
function pointPath(v: unknown): number[] {
  const arr = Array.isArray(v) ? v : [v];
  const out: number[] = [];
  for (const p of arr) {
    const q = p as { x?: number; y?: number } | undefined;
    if (!q || typeof q.x !== 'number' || typeof q.y !== 'number') {
      throw new Error('路径点必须是 { x, y }');
    }
    out.push(q.x, q.y);
  }
  if (out.length < 2) throw new Error('路径至少需要一个点');
  return out;
}

/** 落笔 + 续点 + 收笔：与画布上拖动完全同一条 store 通路（撤销栈只压一次快照） */
function applyRetouchPath(
  s: ReturnType<typeof useEditorStore>,
  pts: number[]
): void {
  s.retouchBeginStroke(pts[0], pts[1]);
  for (let i = 2; i + 1 < pts.length; i += 2) s.retouchAddPoint(pts[i], pts[i + 1]);
  s.retouchEndStroke();
}

function deepMerge(target: Record<string, unknown>, patch: Record<string, unknown>): void {
  for (const [k, v] of Object.entries(patch)) {
    const cur = target[k];
    if (v && typeof v === 'object' && !Array.isArray(v) && cur && typeof cur === 'object' && !Array.isArray(cur)) {
      deepMerge(cur as Record<string, unknown>, v as Record<string, unknown>);
    } else {
      target[k] = v;
    }
  }
}

/**
 * 脱敏成纯 JSON 对象。
 *
 * 必须：store 里的参数是 Vue 响应式 Proxy，**structuredClone 直接抛
 * DataCloneError**（实测每个子对象都失败），跨 IPC 与跨 Worker 都会炸。
 * 所以凡是离开渲染进程的参数，一律先过这里。
 */
function plain<T>(v: T): T {
  return JSON.parse(JSON.stringify(v)) as T;
}

function plainNumbers(u: unknown): number[] {
  if (u instanceof Uint32Array) return Array.from(u);
  if (Array.isArray(u)) return u.map((x) => Number(x) || 0);
  return [];
}

export interface McpInvokeResult {
  ok: boolean;
  result?: unknown;
  error?: string;
}

export function createMcpInvoker(pinia: Pinia) {
  const ed = () => useEditorStore(pinia);
  const aiSt = () => useAiEditStore(pinia);
  const api = () => (window as unknown as { api?: Record<string, unknown> }).api;
  const winCtrl = () => (window as unknown as { electronWindowCtrl?: Record<string, unknown> }).electronWindowCtrl;

  async function invoke(method: string, args: Args = {}): Promise<McpInvokeResult> {
    const a = args || {};
    const def = mcpToolDefs().find((d) => d.name === method);
    if (def?.destructive && a.confirm !== true) {
      return { ok: false, error: `工具 ${method} 具有破坏性，需显式传 confirm:true 才会执行` };
    }
    try {
      const r = await run(method, a);
      return { ok: true, result: r };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  }

  async function run(method: string, a: Args): Promise<unknown> {
    const A = api();
    const require = (k: string): unknown => {
      if (a[k] === undefined || a[k] === null) throw new Error(`缺少参数 ${k}`);
      return a[k];
    };

    switch (method) {
      // ---- 应用与窗口 ----
      case 'app.meta': {
        const fn = A?.appMeta as (() => Promise<unknown>) | undefined;
        return fn ? await fn() : { error: 'appMeta 不可用' };
      }
      case 'app.setLocale': {
        const fn = A?.setLocale as ((l: string) => Promise<unknown>) | undefined;
        const locale = String(require('locale'));
        if (locale !== 'zh-CN' && locale !== 'en') throw new Error('locale 只能是 zh-CN 或 en');
        return fn ? await fn(locale) : null;
      }
      case 'window.control': {
        const c = winCtrl() as Record<string, () => void> | undefined;
        const act = String(require('action'));
        if (act === 'minimize') c?.minimize?.();
        else if (act === 'maximize') c?.maximize?.();
        else if (act === 'close') c?.close?.();
        else throw new Error('action 只能是 minimize | maximize | close');
        return { ok: true, action: act };
      }
      case 'window.setSize': {
        const c = winCtrl() as { setSize?: (w: number, h: number) => Promise<unknown> } | undefined;
        return await c?.setSize?.(Number(require('width')), Number(require('height')));
      }
      case 'window.getBounds': {
        const c = winCtrl() as { getBounds?: () => Promise<unknown> } | undefined;
        return await c?.getBounds?.();
      }
      case 'menu.relay': {
        const fn = A?.relayMenuAction as ((x: string) => void) | undefined;
        fn?.(String(require('action')));
        return { ok: true };
      }
      case 'updater.check': {
        const fn = A?.checkAutoUpdater as (() => Promise<unknown>) | undefined;
        return await fn?.();
      }
      case 'updater.install': {
        const fn = A?.installUpdate as (() => Promise<unknown>) | undefined;
        return await fn?.();
      }

      // ---- 文件与会话 ----
      case 'image.open': {
        const p = String(require('path'));
        const grant = A?.grantDragRead as ((x: string) => Promise<unknown>) | undefined;
        await grant?.(p);
        const read = A?.readBuffer as ((x: string) => Promise<unknown>) | undefined;
        if (!read) throw new Error('readBuffer 不可用');
        const buf = await read(p);
        const ab = toArrayBuffer(buf);
        if (!ab) throw new Error('读取失败或路径无授权：' + p);
        const name = p.split(/[\\/]/).pop() || p;
        // MCP 是自动化通道，不能卡在需要用户点确认的开发窗口上：
        // RAW 按内嵌预览直接打开，高位深仍由用户在 RAW 面板显式启用。
        await ed().loadImageObject(p, name, ab);
        return { ok: true, path: p, name, rawDraftBypassed: isRawFileName(name) };
      }
      case 'image.meta': {
        const m = ed().meta;
        return m ? JSON.parse(JSON.stringify(m)) : null;
      }
      case 'image.hasImage': {
        const e = ed();
        return { hasImage: !!(e.sourceBuffer && e.meta) };
      }
      case 'session.peek': {
        const s = A?.session as { peek?: () => Promise<unknown> } | undefined;
        return await s?.peek?.();
      }
      case 'session.save': {
        const s = A?.session as { save?: (p: unknown) => Promise<unknown> } | undefined;
        const e = ed();
        const payload = {
          imagePath: String(e.imagePath ?? ''),
          imageName: String(e.imageName ?? ''),
          params: (a.params as unknown) ?? plain(cloneParams(e.params)),
        };
        return await s?.save?.(payload);
      }
      case 'session.clear': {
        const s = A?.session as { clear?: () => Promise<unknown> } | undefined;
        return await s?.clear?.();
      }
      case 'recent.list': {
        const r = A?.recent as { list?: () => Promise<unknown> } | undefined;
        return await r?.list?.();
      }
      case 'recent.open': {
        const r = A?.recent as { open?: (i: number) => Promise<unknown> } | undefined;
        return await r?.open?.(Number(require('index')));
      }
      case 'file.read': {
        const read = A?.readBuffer as ((x: string) => Promise<unknown>) | undefined;
        const buf = await read?.(String(require('path')));
        const u8 = bytesOf(buf);
        return { bytes: u8 ? u8.length : 0 };
      }
      case 'file.write': {
        const write = A?.writeFile as ((p: string, b: ArrayBuffer | Uint8Array) => Promise<unknown>) | undefined;
        if (!write) throw new Error('writeFile 不可用');
        return await write(String(require('path')), fromBase64(String(require('base64'))));
      }
      case 'file.pickDir': {
        const fn = A?.pickDir as (() => Promise<unknown>) | undefined;
        return await fn?.();
      }
      case 'raw.decode': {
        const fn = A?.decodeRawFull as ((p: string, q?: string, f?: null) => Promise<unknown>) | undefined;
        const q = a.quality === 'high' ? 'high' : 'fast';
        return await fn?.(String(require('path')), q, null);
      }

      // ---- 参数与历史 ----
      case 'params.get':
        return JSON.parse(JSON.stringify(cloneParams(ed().params)));
      case 'params.set': {
        const patch = a.patch as Record<string, unknown> | undefined;
        if (!patch || typeof patch !== 'object') throw new Error('patch 必须是对象');
        // 走 store 的 mutate：它会压撤销快照并在改后触发重渲染。
        // 自己 saveSnapshot 改字段会让撤销栈错位、且渲染不一定刷新。
        ed().mutate((p) => {
          deepMerge(p as unknown as Record<string, unknown>, patch);
        });
        return { ok: true };
      }
      case 'params.reset': {
        const scope = String(require('scope'));
        const e = ed();
        if (scope === 'color') e.resetColorAll();
        else if (scope === 'adjust') e.resetAdjust();
        else if (scope === 'geometry') e.resetGeometryAll();
        else if (scope === 'all') {
          e.resetColorAll();
          e.resetAdjust();
          e.resetGeometryAll();
        } else throw new Error('scope 只能是 color | adjust | geometry | all');
        return { ok: true, scope };
      }
      case 'softproof.set': {
        const e = ed();
        const patch: Record<string, unknown> = {};
        if (a.enabled !== undefined) patch.enabled = !!a.enabled;
        if (a.gamutWarning !== undefined) patch.gamutWarning = !!a.gamutWarning;
        if (a.target !== undefined) {
          const tg = String(a.target);
          if (!['srgb', 'adobe-rgb', 'display-p3', 'cmyk'].includes(tg)) {
            throw new Error('target 只能是 srgb | adobe-rgb | display-p3 | cmyk');
          }
          patch.target = tg;
        }
        e.setSoftProof(patch);
        return { ok: true, softProof: JSON.parse(JSON.stringify(e.params.softProof)) };
      }
      case 'history.undo':
        ed().undoEdit();
        return { ok: true };
      case 'history.redo':
        ed().redoEdit();
        return { ok: true };
      case 'view.original':
        ed().setShowOriginal(Boolean(require('on')));
        return { ok: true };
      case 'view.reset':
        ed().resetView();
        return { ok: true };

      // ---- 预设 / LUT / 追色 ----
      case 'preset.list': {
        const p = A?.presets as { list?: () => Promise<unknown> } | undefined;
        return await p?.list?.();
      }
      case 'preset.apply': {
        const name = String(require('name'));
        const p = A?.presets as { list?: () => Promise<unknown[]> } | undefined;
        const list = (await p?.list?.()) ?? [];
        const hit = (list as Array<Record<string, unknown>>).find((x) => String(x.name ?? '') === name);
        if (!hit) throw new Error('未找到预设：' + name);
        await ed().applyPreset(name, hit.params as never);
        return { ok: true, name };
      }
      case 'preset.save': {
        const p = A?.presets as { save?: (n: string, params: unknown) => Promise<unknown> } | undefined;
        const name = String(require('name'));
        return await p?.save?.(name, plain(cloneParams(ed().params)));
      }
      case 'preset.remove': {
        const p = A?.presets as { remove?: (id: string) => Promise<unknown> } | undefined;
        return await p?.remove?.(String(require('id')));
      }
      case 'lut.list': {
        const l = A?.lutLib as { list?: () => Promise<unknown> } | undefined;
        return await l?.list?.();
      }
      case 'lut.apply': {
        const id = String(require('id'));
        const l = A?.lutLib as { list?: () => Promise<unknown[]> } | undefined;
        const list = (await l?.list?.()) ?? [];
        const isUser = (list as Array<Record<string, unknown>>).some((x) => String(x.id ?? '') === id);
        if (isUser) await ed().selectUserLut(id);
        else await ed().selectBuiltin(id);
        return { ok: true, id, scope: isUser ? 'user' : 'builtin' };
      }
      case 'lut.strength':
        ed().setLutStrength(Number(require('value')));
        return { ok: true };
      case 'lut.remove':
        ed().removeLut();
        return { ok: true };
      case 'lut.import': {
        const l = A?.lutLib as { import?: () => Promise<unknown> } | undefined;
        return await l?.import?.();
      }
      case 'colormatch.apply':
        return await ed().applyColorMatch();
      case 'colormatch.strength':
        ed().setMatchStrength(Number(require('value')));
        return { ok: true };
      case 'colormatch.clear':
        ed().clearColorMatch();
        return { ok: true };

      // ---- 调色动作 ----
      case 'enhance.auto':
        return await ed().applyAutoEnhance();
      case 'enhance.ai':
        return await ed().applyAiEnhance(String(require('templateId')) as never);
      case 'enhance.strength':
        ed().setAutoEnhanceStrength(Number(require('value')));
        return { ok: true };
      case 'prompt.apply':
        return await ed().applyPromptStyle(String(require('text')));
      case 'prompt.strength':
        ed().setPromptStrength(Number(require('value')));
        return { ok: true };
      case 'prompt.reset':
        ed().resetPromptStyle();
        return { ok: true };
      case 'gradation.add': {
        const s = ed();
        const raw = String(a.type ?? 'linear');
        // 白名单：未知类型退回 linear，绝不把脏字符串透传给渲染端
        const kinds = [
          'linear', 'radial', 'brush', 'luminance', 'color',
          'polygon', 'sky', 'skin', 'rect', 'ellipse',
        ];
        s.addGradation((kinds.includes(raw) ? raw : 'linear') as never);
        // 可选：一步到位给出区域与羽化（矩形/椭圆选框常用）
        const box = [a.x1, a.y1, a.x2, a.y2];
        const hasBox = box.every((v) => typeof v === 'number');
        const feather = typeof a.feather === 'number' ? Number(a.feather) : null;
        // 蒙版内的调色量 + 反选：一步给出，避免调用方去 params.set 里整段替换
        // gradations 数组（deepMerge 对数组是整体替换，会把 id / type 一起抹掉）
        const expo = typeof a.exposure === 'number' ? Math.max(-2, Math.min(2, Number(a.exposure))) : null;
        const wantInvert = typeof a.invert === 'boolean' ? a.invert : null;
        if (hasBox || feather !== null || expo !== null || wantInvert !== null) {
          const id = s.selectedGradId;
          if (id) {
            s.mutateGrad(id, (g) => {
              if (hasBox) {
                g.x1 = Number(a.x1);
                g.y1 = Number(a.y1);
                g.x2 = Number(a.x2);
                g.y2 = Number(a.y2);
              }
              if (feather !== null) g.feather = Math.min(0.3, Math.max(0, feather));
              if (expo !== null) g.exposure = expo;
              if (wantInvert !== null) g.invert = wantInvert;
            });
          }
        }
        return { ok: true, id: s.selectedGradId ?? null };
      }
      // ---- 参数化色调曲线 / 一键转档 ----
      case 'tone.set': {
        const seg = (v: unknown): number | null =>
          typeof v === 'number' && Number.isFinite(v) ? Math.max(-100, Math.min(100, v)) : null;
        const sp = (v: unknown, lo: number, hi: number): number | null =>
          typeof v === 'number' && Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : null;
        const s1 = sp(a.split1, 0.05, 0.9);
        const s2 = sp(a.split2, 0.1, 0.9);
        const s3 = sp(a.split3, 0.15, 0.95);
        ed().mutateToneCurve((c) => {
          // 边界按「先外后内」夹取，保证写进去的一定递增
          if (s1 !== null) c.split1 = s1;
          if (s3 !== null) c.split3 = s3;
          if (s2 !== null) c.split2 = Math.min(Math.max(s2, c.split1 + 0.05), c.split3 - 0.05);
          if (s2 !== null && c.split3 < c.split2 + 0.05) c.split3 = Math.min(0.95, c.split2 + 0.05);
          const sh = seg(a.shadows);
          const dk = seg(a.darks);
          const lt = seg(a.lights);
          const hl = seg(a.highlights);
          if (sh !== null) c.shadows = sh;
          if (dk !== null) c.darks = dk;
          if (lt !== null) c.lights = lt;
          if (hl !== null) c.highlights = hl;
          const any = c.shadows || c.darks || c.lights || c.highlights;
          if (typeof a.enabled === 'boolean') c.enabled = a.enabled;
          else if (any) c.enabled = true;
        });
        return { ok: true, toneCurve: { ...ed().params.toneCurve } };
      }
      case 'tone.reset':
        ed().resetToneCurve();
        return { ok: true };
      case 'raw.convert': {
        const ok = await ed().applyRawToneConvert();
        if (!ok) throw new Error('一键转档失败（未打开图片或正在处理中）');
        return { ok: true, toneCurve: { ...ed().params.toneCurve } };
      }
      case 'geometry.flipH':
        ed().toggleFlipH();
        return { ok: true };
      case 'geometry.flipV':
        ed().toggleFlipV();
        return { ok: true };
      case 'crop.set':
        ed().setCrop({
          x: Number(require('x')),
          y: Number(require('y')),
          width: Number(require('width')),
          height: Number(require('height')),
        });
        return { ok: true };
      case 'crop.reset':
        ed().resetCrop();
        return { ok: true };

      // ---- 修饰 ----
      case 'retouch.stamp': {
        const s = ed();
        const from = a.from as { x?: number; y?: number } | undefined;
        if (!from || typeof from.x !== 'number' || typeof from.y !== 'number') {
          throw new Error('from 必须是 { x, y }');
        }
        const pts = pointPath(a.to);
        if (a.radius !== undefined) s.setRetouchRadius(Number(a.radius));
        if (a.hardness !== undefined) s.setRetouchHardness(Number(a.hardness));
        if (a.opacity !== undefined) s.setRetouchOpacity(Number(a.opacity));
        s.setRetouchKind('clone');
        // 取样点决定整笔的偏移：必须在落笔前设置，否则 dx/dy 会是 0
        s.setRetouchAnchor(from.x, from.y);
        applyRetouchPath(s, pts);
        return { ok: true, strokes: s.params.retouch.strokes.length };
      }
      case 'retouch.heal': {
        const s = ed();
        const pts = pointPath(a.path);
        if (a.radius !== undefined) s.setRetouchRadius(Number(a.radius));
        s.setRetouchKind('heal');
        applyRetouchPath(s, pts);
        return { ok: true, strokes: s.params.retouch.strokes.length };
      }
      case 'retouch.undo':
        ed().undoRetouchStroke();
        return { ok: true };
      case 'retouch.clear':
        ed().clearRetouch();
        return { ok: true };
      case 'retouch.list': {
        const r = ed().params.retouch;
        return {
          enabled: r.enabled,
          strokes: r.strokes.map((s) => ({
            kind: s.kind,
            radius: s.radius,
            hardness: s.hardness,
            opacity: s.opacity,
            dx: s.dx,
            dy: s.dy,
            points: s.points.length >> 1,
          })),
        };
      }

      // ---- AI ----
      case 'ai.features': {
        const n = A?.aiNative as { features?: () => Promise<unknown> } | undefined;
        return await n?.features?.();
      }
      case 'ai.nativeProcess': {
        const n = A?.aiNative as
          | { process?: (p: Record<string, unknown>) => Promise<Record<string, unknown>> }
          | undefined;
        if (!n?.process) throw new Error('原生 AI 不可用');
        const read = A?.readBuffer as ((x: string) => Promise<unknown>) | undefined;
        const inputPath = String(require('inputPath'));
        const buf = await read?.(inputPath);
        const ab = toArrayBuffer(buf);
        if (!ab) throw new Error('读取输入失败：' + inputPath);
        const out = await n.process({ input: ab, ops: (a.ops as unknown[]) ?? [] });
        if (!out || out.ok !== true) return out ?? { ok: false, error: '无返回' };
        const outPath = a.outPath ? String(a.outPath) : '';
        if (outPath) {
          const write = A?.writeFile as ((p: string, b: ArrayBuffer | Uint8Array) => Promise<unknown>) | undefined;
          await write?.(outPath, (out.buffer as ArrayBuffer) ?? new Uint8Array());
          return { ok: true, width: out.width, height: out.height, channels: out.channels, path: outPath };
        }
        return {
          ok: true,
          width: out.width,
          height: out.height,
          channels: out.channels,
          mime: out.mime,
          score: out.score,
          base64: toBase64(out.buffer),
        };
      }
      case 'ai.cancel': {
        const n = A?.aiNative as { cancel?: () => Promise<unknown> } | undefined;
        return await n?.cancel?.();
      }
      case 'ai.mask': {
        const f = String(require('feature'));
        if (f !== 'depth' && f !== 'subject') throw new Error('feature 只能是 depth 或 subject');
        await ed().generateMaskByAi(f);
        return { ok: true, feature: f };
      }
      case 'ai.relight.start':
        await ed().startRelight();
        return { ok: true };
      case 'ai.relight.field':
        ed().setRelightField(String(require('key')) as never, Number(require('value')));
        return { ok: true };
      case 'ai.relight.enable':
        ed().setRelightEnabled(Boolean(require('on')));
        return { ok: true };
      case 'ai.faceRefine.start':
        await ed().startFaceRefine();
        return { ok: true };
      case 'ai.pixel.toggle': {
        await aiSt().togglePixel(String(require('feature')) as never, Boolean(require('on')), a.strength as number | undefined);
        return { ok: true };
      }
      case 'ai.pixel.list':
        // 直接读参数里的真相（ai store 的 enabledPixelOps 未对外暴露），
        // 与 UI 面板显示的是同一份数据
        return JSON.parse(JSON.stringify(ed().params?.ai ?? { enabled: false, operations: [] }));
      case 'ai.parsePlan': {
        const fn = A?.parseEditPlan as ((t: string) => Promise<unknown>) | undefined;
        return await fn?.(String(require('text')));
      }
      case 'ai.llmParse': {
        const fn = A?.llmParseEditInstruction as ((t: string) => Promise<unknown>) | undefined;
        return await fn?.(String(require('text')));
      }
      case 'ai.styleMatch': {
        const text = String(require('text'));
        const n = Number(a.topN ?? 0);
        if (n > 1) {
          const fn = A?.styleMatchTopN as ((t: string, n: number) => Promise<unknown>) | undefined;
          return await fn?.(text, n);
        }
        const fn = A?.styleMatch as ((t: string) => Promise<unknown>) | undefined;
        return await fn?.(text);
      }

      // ---- 分析 ----
      case 'analyze.scopes': {
        const f = scopeFrame.value;
        if (!f) return { hasFrame: false, seq: 0, note: '尚无画面数据：未载入图片或渲染器尚未出图' };
        const wave = f.scopes.wave;
        // 只回传摘要：每通道按列取峰值（采样到 64 列），避免把整张网格塞进通道
        const step = Math.max(1, Math.floor(wave.cols / 64));
        const peaks = { r: [] as number[], g: [] as number[], b: [] as number[] };
        for (let c = 0; c < wave.cols; c += step) {
          for (const ch of ['r', 'g', 'b'] as const) {
            const arr = wave[ch];
            let peak = 0;
            for (let row = 0; row < wave.rows; row++) peak = Math.max(peak, arr[row * wave.cols + c] ?? 0);
            peaks[ch].push(peak);
          }
        }
        return {
          hasFrame: true,
          seq: f.seq,
          analysis: {
            blackPoint: f.analysis.blackPoint,
            whitePoint: f.analysis.whitePoint,
            averageColor: f.analysis.averageColor,
            contrastScore: f.analysis.contrastScore,
            isLowContrast: f.analysis.isLowContrast,
            meanLuma: f.analysis.meanLuma,
            meanSaturation: f.analysis.meanSaturation,
          },
          waveCols: wave.cols,
          waveRows: wave.rows,
          wavePeaks: peaks,
          vecSize: f.scopes.vec.n,
        };
      }
      case 'analyze.histogram': {
        const f = scopeFrame.value;
        if (!f) return { hasFrame: false };
        const h = f.analysis.histogram;
        return {
          hasFrame: true,
          seq: f.seq,
          luma: plainNumbers(h.luma),
          r: plainNumbers(h.r),
          g: plainNumbers(h.g),
          b: plainNumbers(h.b),
        };
      }

      // ---- 导出 ----
      case 'export.image': {
        const format = (
          a.format === 'jpeg' || a.format === 'webp' || a.format === 'tiff' ? a.format : 'png'
        ) as 'png' | 'jpeg' | 'webp' | 'tiff';
        const e = ed();
        if (!e.sourceBuffer || !e.meta) throw new Error('尚未载入图片');
        const res = await runExport(
          {
            buffer: e.sourceBuffer.slice(0),
            meta: e.meta,
            params: plain(cloneParams(e.params)),
            lut: e.lutData,
            format,
            quality: format === 'png' ? 1 : 0.92,
            keepExif: false,
            stripGps: true,
            scale: 1,
            nativePixel: e.buildNativePixel(1),
          },
          { isCancelled: () => false }
        );
        // 落盘一律交给 MCP 服务进程做（应用侧有「只允许写进用户选定输出目录」
        // 的护栏，不该被自动化绕过），这里只回传字节
        return await settleExport(res, '');
      }
      case 'export.upscaled': {
        const scale = (a.scale === 1 || a.scale === 4 ? a.scale : 2) as 1 | 2 | 4;
        const e = ed();
        if (!e.sourceBuffer || !e.meta) throw new Error('尚未载入图片');
        const res = await runExport(
          {
            buffer: e.sourceBuffer.slice(0),
            meta: e.meta,
            params: plain(cloneParams(e.params)),
            lut: e.lutData,
            format: 'png',
            quality: 1,
            keepExif: false,
            stripGps: true,
            scale: 1,
            nativePixel: e.buildNativePixel(scale),
          },
          { isCancelled: () => false }
        );
        return await settleExport(res, '');
      }
      case 'export.clipboard': {
        const e = ed();
        if (!e.sourceBuffer || !e.meta) throw new Error('尚未载入图片');
        const res = await runExport(
          {
            buffer: e.sourceBuffer.slice(0),
            meta: e.meta,
            params: plain(cloneParams(e.params)),
            lut: e.lutData,
            format: 'png',
            quality: 1,
            keepExif: false,
            stripGps: true,
            scale: 1,
            nativePixel: e.buildNativePixel(1),
          },
          { isCancelled: () => false }
        );
        const u8 = pickBytes(res);
        if (!u8) return { ok: false, error: '导出未产出字节' };
        const fn = A?.writeClipboardImage as ((b: ArrayBuffer | Uint8Array) => Promise<unknown>) | undefined;
        await fn?.(u8);
        return { ok: true, bytes: u8.length };
      }
      case 'export.cancel':
        ed().cancelExport();
        return { ok: true };

      // ---- 数据 / 模型 / 插件 ----
      case 'data.info': {
        const d = A?.data as { info?: () => Promise<unknown> } | undefined;
        return await d?.info?.();
      }
      case 'data.usage': {
        const d = A?.data as { usage?: () => Promise<unknown> } | undefined;
        return await d?.usage?.();
      }
      case 'data.clearModels': {
        const d = A?.data as { clearModels?: () => Promise<unknown> } | undefined;
        return await d?.clearModels?.();
      }
      case 'models.list': {
        const m = A?.models as { list?: () => Promise<unknown> } | undefined;
        return await m?.list?.();
      }
      case 'models.isDownloaded': {
        const m = A?.models as { isDownloaded?: (k: string) => Promise<unknown> } | undefined;
        return await m?.isDownloaded?.(String(require('key')));
      }
      case 'models.download': {
        const m = A?.models as { download?: (d: unknown) => Promise<unknown> } | undefined;
        return await m?.download?.(require('desc'));
      }
      case 'models.remove': {
        const m = A?.models as { remove?: (k: string) => Promise<unknown> } | undefined;
        return await m?.remove?.(String(require('key')));
      }
      case 'plugins.scan': {
        const p = A?.plugins as { scan?: () => Promise<unknown> } | undefined;
        return await p?.scan?.();
      }
      case 'plugins.diagnose': {
        const p = A?.plugins as { diagnose?: () => Promise<unknown> } | undefined;
        return await p?.diagnose?.();
      }
      case 'plugins.fetchStore': {
        const p = A?.plugins as { fetchStore?: (u: string) => Promise<unknown> } | undefined;
        return await p?.fetchStore?.(String(require('url')));
      }
      case 'plugins.install': {
        const p = A?.plugins as { install?: (r: unknown) => Promise<unknown> } | undefined;
        return await p?.install?.(require('remote'));
      }
      case 'plugins.uninstall': {
        const p = A?.plugins as { uninstall?: (id: string) => Promise<unknown> } | undefined;
        return await p?.uninstall?.(String(require('id')));
      }
      case 'plugins.repair': {
        const p = A?.plugins as { repair?: (r: unknown) => Promise<unknown> } | undefined;
        return await p?.repair?.(require('remote'));
      }

      case 'mcp.listTools':
        return mcpToolDefs();

      default:
        throw new Error('未知工具：' + method);
    }
  }

  function pickBytes(res: unknown): Uint8Array | null {
    if (!res || typeof res !== 'object') return null;
    const r = res as Record<string, unknown>;
    if (r.ok === false) return null;
    return bytesOf(r.buffer ?? r.bytes ?? r.data);
  }

  async function settleExport(res: unknown, path: string): Promise<unknown> {
    const r = (res ?? {}) as Record<string, unknown>;
    const u8 = pickBytes(res);
    if (!u8) return { ok: false, error: '导出未产出字节', detail: r };
    if (path) {
      const write = api()?.writeFile as
        | ((p: string, b: ArrayBuffer | Uint8Array) => Promise<unknown>)
        | undefined;
      if (!write) throw new Error('writeFile 不可用');
      await write(path, u8);
      return { ok: true, bytes: u8.length, path };
    }
    return { ok: true, bytes: u8.length, base64: toBase64(u8) };
  }

  return { invoke };
}
