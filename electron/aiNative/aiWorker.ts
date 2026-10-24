// 原生 AI 推理进程（Electron utilityProcess，独立 OS 进程）：onnxruntime-node + sharp 的会话创建、
// 推理与海量同步像素循环都在本进程执行，绝不阻塞 Electron 主进程（菜单/IPC/窗口）与渲染层 UI。
//
// 为什么不用 worker_threads：worker_threads 与主进程共享同一地址空间，onnxruntime-node / DirectML
// 在原生层崩溃（如某模型算子在某 EP 上 abort / 访问违规）会直接杀死整个 Electron 主进程，try/catch
// 无法捕获，表现为「软件整个闪退」。utilityProcess.fork 是独立进程，原生崩溃只杀本子进程，主进程收到
// exit 非 0 后拒绝当前任务并可在下次调用时重启，主程序与已打开的图片不丢失。
//
// 主进程经消息驱动：init（含 GPU 基准选优）→ process（可多次）→ cancel/dispose。
// onnxruntime-node / sharp 标记为 external，运行时从解包的 node_modules require（与主进程一致）。
import { NativeAiService } from './nativeAi';
import type { NativeOp, NativeResult, ProgressCb } from './nativeAi';

// utilityProcess 子进程通过全局 process.parentPort 与主进程通信（这里不 import electron，
// 用最小结构声明，避免把 utility 进程类型耦合进打包）。
interface ParentPort {
  postMessage(message: unknown): void;
  on(event: 'message', listener: (ev: { data: unknown }) => void): void;
}
const port = (process as unknown as { parentPort?: ParentPort }).parentPort;
if (!port) throw new Error('aiWorker 必须在 utilityProcess 子进程内运行');

// ORT 1.30 仅提供 N-API v6 原生绑定，不识别 V8 原生 Float16Array（Electron 44 新 V8 自带）。
// 若保留，onnxruntime-common 会把 float16 张量数据转成 Float16Array，napi-v6 读取其数据长度为 0，
// 报 "not enough space: expected ..., got 0"（超分/锐化等所有 float16 模型，CPU/DML 均受影响）。
// 我们手动做 f32<->f16 位转换、不依赖原生 Float16Array，故在 ORT 懒检测前移除它，强制 float16 走 Uint16Array。
{
  const g = globalThis as typeof globalThis & { Float16Array?: unknown };
  try { delete g.Float16Array; } catch { g.Float16Array = undefined; }
}

let svc: NativeAiService | null = null;

type InMessage =
  | { type: 'init'; modelsDir: string; benchmark: boolean; fixedDevice?: number | null }
  | { type: 'process'; requestId: string; input: ArrayBuffer; ops: NativeOp[] }
  | { type: 'cancel' }
  | { type: 'dispose' };

// 未捕获的 JS 异常回传 fatal（不主动退出，主进程据此 reject；原生崩溃由主进程 exit 兜底）
process.on('uncaughtException', (err) => {
  try {
    port.postMessage({ type: 'fatal', error: err?.message ?? String(err) });
  } catch {
    /* ignore */
  }
});

port.on('message', async (ev) => {
  const msg = ev.data as InMessage;
  try {
    if (msg.type === 'init') {
      svc = new NativeAiService(msg.modelsDir);
      let bench: { deviceId: number; timings: Record<number, number> } | null = null;
      if (msg.fixedDevice != null && Number.isInteger(msg.fixedDevice)) {
        svc.setDmlDevice(msg.fixedDevice);
      } else if (msg.benchmark) {
        bench = await svc.benchmarkDmlDevices();
      }
      port.postMessage({ type: 'ready', bench });
      return;
    }

    if (msg.type === 'cancel') {
      svc?.abortRunning();
      return;
    }

    if (msg.type === 'dispose') {
      svc?.dispose();
      svc = null;
      return;
    }

    if (msg.type === 'process') {
      if (!svc) {
        port.postMessage({ type: 'result', requestId: msg.requestId, ok: false, error: 'AI 进程尚未初始化' });
        return;
      }
      const inputBuf = Buffer.from(msg.input);
      const ops: NativeOp[] = msg.ops.map((op) => ({
        ...op,
        mask: op.mask ? Buffer.from(op.mask) : undefined,
      }));
      const onProgress: ProgressCb = (p) =>
        port.postMessage({ type: 'progress', requestId: msg.requestId, ...p });
      try {
        const r: NativeResult = await svc.processOps(inputBuf, ops, onProgress);
        const ab = r.buffer.buffer.slice(
          r.buffer.byteOffset,
          r.buffer.byteOffset + r.buffer.byteLength
        ) as ArrayBuffer;
        // utilityProcess 的 MessagePort 对 ArrayBuffer 走结构化克隆（跨进程，无法零拷贝转移），直接传副本
        port.postMessage({
          type: 'result',
          requestId: msg.requestId,
          ok: true,
          buffer: ab,
          mime: r.mime,
          width: r.width,
          height: r.height,
          channels: r.channels,
          score: r.score,
          face: r.face,
        });
      } catch (err) {
        port.postMessage({
          type: 'result',
          requestId: msg.requestId,
          ok: false,
          error: (err as Error)?.message ?? String(err),
        });
      }
    }
  } catch (err) {
    port.postMessage({ type: 'fatal', error: (err as Error)?.message ?? String(err) });
  }
});
