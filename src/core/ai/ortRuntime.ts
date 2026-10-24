// ONNX Runtime 推理封装（同构：可在 DedicatedWorker 与主线程实例化）。
// WebGPU 优先、单线程 WASM 回退；numThreads=1，不依赖 SharedArrayBuffer / COOP / COEP。
/* eslint-disable @typescript-eslint/no-explicit-any */
import { loadOrtNamespace, ORT_BASE, type OrtNamespace, type OrtInferenceSession } from './ortNamespace';

export type TensorDtype = 'float32' | 'float16' | 'int64' | 'int32' | 'uint8' | 'bool';

export interface TensorWire {
  dims: number[];
  type: TensorDtype;
  /** 底层 ArrayBuffer（可 transfer） */
  buffer: ArrayBuffer;
}
export type RunInputs = Record<string, TensorWire>;
export type RunOutputs = Record<string, TensorWire>;
export type Backend = 'webgpu' | 'wasm';
export type BackendPreference = 'auto' | 'webgpu' | 'wasm';

interface LoadedModel {
  session: OrtInferenceSession;
  backend: Backend;
}

function makeTypedArray(type: TensorDtype, buffer: ArrayBuffer): unknown {
  switch (type) {
    case 'float32':
      return new Float32Array(buffer);
    case 'float16':
      return new Uint16Array(buffer);
    case 'int64':
      return new BigInt64Array(buffer);
    case 'int32':
      return new Int32Array(buffer);
    case 'uint8':
      return new Uint8Array(buffer);
    case 'bool':
      return new Uint8Array(buffer);
    default:
      throw new Error('不支持的张量类型：' + type);
  }
}

export class OrtRuntime {
  private ort: OrtNamespace | null = null;
  private models = new Map<string, LoadedModel>();

  async init(): Promise<void> {
    if (this.ort) return;
    const ort = await loadOrtNamespace();
    // 单线程 WASM：无需跨源隔离头，避免与水印工作室（cwm/studio.html）冲突
    ort.env.logLevel = 'error';
    ort.env.wasm.wasmPaths = ORT_BASE;
    ort.env.wasm.numThreads = 1;
    ort.env.wasm.simd = true;
    ort.env.wasm.proxy = false;
    this.ort = ort;
  }

  /** 仅探测能力，不加载模型、不拉取 jsep wasm */
  detectBackend(): { webgpuAvailable: boolean } {
    return { webgpuAvailable: typeof (globalThis as any).navigator?.gpu !== 'undefined' };
  }

  private toTensor(w: TensorWire): any {
    const ort: any = this.ort;
    if (!ort) throw new Error('OrtRuntime 未 init');
    const data = makeTypedArray(w.type, w.buffer);
    return new ort.Tensor(w.type, data, w.dims.slice());
  }

  private static fromTensor(t: any): TensorWire {
    const td = t.data as { buffer: ArrayBuffer; byteOffset: number; byteLength: number };
    // 精确切片，避免 transfer 整个底层 buffer 越界
    const buffer = td.buffer.slice(td.byteOffset, td.byteOffset + td.byteLength);
    return { dims: Array.from(t.dims as number[]), type: t.type as TensorDtype, buffer };
  }

  /**
   * 加载模型。bytes 所有权转移给调用方语义（Worker 场景由 postMessage transfer）。
   * auto：有 navigator.gpu 先试 WebGPU，失败回退 WASM。
   */
  async load(
    key: string,
    bytes: ArrayBuffer,
    preference: BackendPreference = 'auto'
  ): Promise<Backend> {
    await this.init();
    const ort: any = this.ort;
    const u8 = new Uint8Array(bytes);
    const gpuAvailable = typeof (globalThis as any).navigator?.gpu !== 'undefined';
    const wantWebgpu = preference === 'webgpu' || (preference === 'auto' && gpuAvailable);
    const attempts: Backend[] = wantWebgpu ? ['webgpu', 'wasm'] : ['wasm'];

    let lastErr: unknown = null;
    for (const backend of attempts) {
      try {
        const options =
          backend === 'webgpu'
            ? { executionProviders: ['webgpu'] }
            : { executionProviders: [{ name: 'wasm' }] };
        const session: OrtInferenceSession = await ort.InferenceSession.create(u8, options);
        const old = this.models.get(key);
        if (old) await old.session.release().catch(() => {});
        this.models.set(key, { session, backend });
        return backend;
      } catch (err) {
        lastErr = err;
      }
    }
    throw new Error('模型加载失败（WebGPU / WASM 均不可用）：' + ((lastErr as Error)?.message ?? String(lastErr)));
  }

  async run(key: string, inputs: RunInputs): Promise<RunOutputs> {
    const m = this.models.get(key);
    if (!m) throw new Error('模型未加载：' + key);
    const feed: Record<string, any> = {};
    for (const [name, w] of Object.entries(inputs)) feed[name] = this.toTensor(w);
    const out = await m.session.run(feed);
    const res: RunOutputs = {};
    for (const [name, t] of Object.entries(out)) res[name] = OrtRuntime.fromTensor(t);
    return res;
  }

  modelBackend(key: string): Backend | null {
    return this.models.get(key)?.backend ?? null;
  }
  inputNames(key: string): string[] {
    return this.models.get(key)?.session.inputNames ?? [];
  }
  outputNames(key: string): string[] {
    return this.models.get(key)?.session.outputNames ?? [];
  }

  async dispose(key?: string): Promise<void> {
    if (key) {
      const m = this.models.get(key);
      if (m) await m.session.release().catch(() => {});
      this.models.delete(key);
      return;
    }
    for (const m of this.models.values()) await m.session.release().catch(() => {});
    this.models.clear();
  }
}
