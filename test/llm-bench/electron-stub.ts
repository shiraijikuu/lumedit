// 仅供 bench-rules 在纯 node 下运行：styleEmbed 会读 electron.app.isPackaged 定位模型目录，
// 而 ELECTRON_RUN_AS_NODE 下 require('electron') 返回的是可执行文件路径而不是 app 对象。
// 这里打一个最小桩，让模型目录解析走 dev 分支（build/ai-models/...）。
export const app = {
  isPackaged: false,
  getName: () => 'lumedit',
  getAppPath: () => process.cwd(),
  getPath: (_name: string) => process.cwd(),
  on: () => undefined,
  whenReady: () => Promise.resolve(),
};

export const ipcMain = { handle: () => undefined, on: () => undefined };
export const ipcRenderer = { invoke: () => Promise.resolve(null), on: () => undefined, send: () => undefined };
