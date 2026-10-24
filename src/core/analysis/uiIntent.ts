// uiIntent.ts：「加水印 / 批量」这类纯 UI 动作的关键词直连。
//
// 为什么不交给本地 LLM：
//   这两条写进 SYSTEM_PROMPT 后，实测把「照片噪点太多，降个噪」的判断带偏成了
//   exposure -0.2（Qwen2.5-1.5B 的 prompt 余量已经用满，多两行就会串味）。
//   而它们本来就是「打开某个面板 / 弹个文件选择框」，关键词匹配既省掉一次十几秒的
//   推理，又比 1.5B 模型可靠。
//
// 带调色诉求的（「批量调亮一点」）不拦，交回 LLM 正常走调色流程。

/** 带这些词说明用户还要调色，不能只当 UI 动作处理。 */
const COLOR_ASK = /亮|暗|鲜艳|饱和|对比|冷|暖|色温|色调|曝光|胶片|风格|调色/;

/**
 * 返回命中的 UI 动作；没有命中返回 null。
 * - `watermark`：加水印（「去掉水印」这类否定说法不算，那属于清除水印）
 * - `batch`：批量处理
 */
export function matchUiAction(text: string): 'watermark' | 'batch' | null {
  const t = text.trim();
  if (!t) return null;
  if (COLOR_ASK.test(t)) return null;
  if (/水印/.test(t) && !/去|移除|删|清除|取消/.test(t)) return 'watermark';
  if (/批量|批处理/.test(t)) return 'batch';
  return null;
}
