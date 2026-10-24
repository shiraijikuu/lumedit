// AI Worker <-> 主线程消息协议
import type { Backend, BackendPreference, RunInputs, RunOutputs } from './ortRuntime';

export type WorkerRequest =
  | { type: 'probe'; requestId: string }
  | {
      type: 'load';
      requestId: string;
      modelKey: string;
      bytes: ArrayBuffer;
      backend: BackendPreference;
    }
  | { type: 'run'; requestId: string; modelKey: string; inputs: RunInputs }
  | { type: 'dispose'; requestId?: string; modelKey?: string };

export type WorkerResponse =
  | { type: 'probe-result'; requestId: string; webgpuAvailable: boolean }
  | { type: 'loaded'; requestId: string; modelKey: string; backend: Backend }
  | { type: 'run-result'; requestId: string; modelKey: string; outputs: RunOutputs }
  | { type: 'disposed'; requestId?: string }
  | { type: 'error'; requestId?: string; message: string };
