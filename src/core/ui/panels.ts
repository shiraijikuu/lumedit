// 右栏面板清单的唯一数据源。
// 拆出来是因为命令面板也要列这 18 个面板：两处各写一份必然会漂，
// 漂了的表现是「搜得到但点了没反应」或者「面板存在但搜不到」，两种都很难查。
export interface PanelTab {
  v: string;
  labelKey: string;
}

/** 全部 18 个 tab。v 是旧 tab 名，v-show 条件与 lumedit:tab 事件都用它。 */
export const ALL_PANEL_TABS: PanelTab[] = [
  { v: 'geometry', labelKey: 'tabs.geometry' },
  { v: 'lens', labelKey: 'tabs.lens' },
  { v: 'raw', labelKey: 'tabs.raw' },
  { v: 'adjust', labelKey: 'tabs.adjust' },
  { v: 'primary', labelKey: 'tabs.primary' },
  { v: 'colorPad', labelKey: 'tabs.colorPad' },
  { v: 'lut', labelKey: 'tabs.lut' },
  { v: 'match', labelKey: 'tabs.match' },
  { v: 'colorWarp', labelKey: 'tabs.colorWarp' },
  { v: 'filter', labelKey: 'tabs.filter' },
  { v: 'effectsPlus', labelKey: 'tabs.effectsPlus' },
  { v: 'library', labelKey: 'tabs.library' },
  { v: 'blend', labelKey: 'tabs.blend' },
  { v: 'watermark', labelKey: 'tabs.watermark' },
  { v: 'ai', labelKey: 'tabs.ai' },
  { v: 'export', labelKey: 'tabs.exportTab' },
  { v: 'batch', labelKey: 'tabs.batch' },
  { v: 'plugins', labelKey: 'tabs.plugins' },
];

/** 5 大类分组。每个大类下的 tabs 沿用旧 tab 名，事件 / store 跳转 / 历史 URL 都不用改。 */
export const PANEL_CATS: { id: string; tabs: string[] }[] = [
  { id: 'color', tabs: ['adjust', 'primary', 'colorPad', 'lut', 'match', 'colorWarp'] },
  { id: 'effects', tabs: ['filter', 'effectsPlus'] },
  { id: 'correct', tabs: ['geometry', 'lens', 'raw'] },
  { id: 'compose', tabs: ['blend', 'watermark'] },
  // AI 单独成大类：原版 18 tab 里 ai 就是独立入口，塞进「输出」会让它看起来像消失。
  { id: 'ai', tabs: ['ai'] },
  { id: 'output', tabs: ['export', 'batch', 'plugins', 'library'] },
];
