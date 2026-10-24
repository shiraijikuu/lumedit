// AI 推理 Worker（classic / IIFE）。ORT 运行时经 lumedit://ort UMD 加载，所有推理在此线程，
// 不阻塞 UI。模型字节由主线程经 IPC 读取后 transfer 进来（Worker 无文件系统访问）。
import { OrtRuntime } from './ortRuntime';
import type { WorkerRequest, WorkerResponse } from './aiProtocol';

const rt = new OrtRuntime();
const g = globalThis as unknown as {
  postMessage(msg: WorkerResponse, transfer?: Transferable[]): void;
  onmessage: ((ev: MessageEvent<WorkerRequest>) => void) | null;
};

function post(msg: WorkerResponse, transfer: Transferable[] = []): void {
  g.postMessage(msg, transfer);
}

g.onmessage = async (ev: MessageEvent<WorkerRequest>) => {
  const m = ev.data;
  const reqId = 'requestId' in m ? m.requestId : undefined;
  try {
    switch (m.type) {
      case 'probe': {
        await rt.init();
        post({ type: 'probe-result', requestId: m.requestId, ...rt.detectBackend() });
        break;
      }
      case 'load': {
        const backend = await rt.load(m.modelKey, m.bytes, m.backend);
        post({ type: 'loaded', requestId: m.requestId, modelKey: m.modelKey, backend });
        break;
      }
      case 'run': {
        const outputs = await rt.run(m.modelKey, m.inputs);
        const transfer = Object.values(outputs).map((o) => o.buffer);
        post({ type: 'run-result', requestId: m.requestId, modelKey: m.modelKey, outputs }, transfer);
        break;
      }
      case 'dispose': {
        await rt.dispose(m.modelKey);
        post({ type: 'disposed', requestId: m.requestId });
        break;
      }
    }
  } catch (err) {
    post({ type: 'error', requestId: reqId, message: (err as Error)?.message ?? String(err) });
  }
};

export {};
