// ONNX Runtime UMD 命名空间加载。
// 运行时（classic Worker 用 importScripts、主线程用 <script>）从特权协议
// lumedit://ort/ort.webgpu.min.js 加载（该 UMD 同时含 WebGPU EP 与 WASM 回退），
// 避免把数 MB 的 ORT 打进 worker / 主 bundle，wasm 资产统一走 lumedit://ort/
// （dev 指 node_modules，prod 指 dist/ort）。
/* eslint-disable @typescript-eslint/no-explicit-any */

export const ORT_BASE = 'lumedit://ort/';
const ORT_UMD = ORT_BASE + 'ort.webgpu.min.js';

// ONNX Runtime Web 的对外类型只做最小结构化描述（运行时为 UMD any，避免类型版本错配）
export interface OrtTensor {
  type: string;
  data: unknown;
  dims: number[];
}
export interface OrtInferenceSession {
  inputNames: string[];
  outputNames: string[];
  run(feeds: Record<string, OrtTensor>): Promise<Record<string, OrtTensor>>;
  release(): Promise<void>;
}
export interface OrtNamespace {
  env: {
    logLevel: string;
    wasm: { wasmPaths: string; numThreads: number; simd: boolean; proxy: boolean };
  };
  Tensor: new (type: string, data: unknown, dims: number[]) => OrtTensor;
  InferenceSession: {
    create(
      buffer: Uint8Array,
      options?: { executionProviders: string[] | Record<string, unknown>[] }
    ): Promise<OrtInferenceSession>;
  };
}

let cached: OrtNamespace | null = null;

function asGlobal(): any {
  return globalThis as any;
}

/** 加载 UMD ORT；Worker 与主线程均可调用，单例缓存 */
export async function loadOrtNamespace(): Promise<OrtNamespace> {
  if (cached) return cached;
  const g = asGlobal();

  if (typeof g.importScripts === 'function') {
    // classic DedicatedWorker
    g.importScripts(ORT_UMD);
    const ort = g.ort;
    if (!ort) throw new Error('ORT UMD 未在 Worker 全局暴露 ort');
    cached = ort as OrtNamespace;
    return cached;
  }

  if (typeof document !== 'undefined') {
    if (g.ort) {
      cached = g.ort as OrtNamespace;
      return cached;
    }
    await new Promise<void>((resolve, reject) => {
      const s = document.createElement('script');
      s.src = ORT_UMD;
      s.async = false;
      s.onload = () => (g.ort ? resolve() : reject(new Error('ORT UMD 未暴露全局 ort')));
      s.onerror = () => reject(new Error('ORT UMD 加载失败：' + ORT_UMD));
      document.head.appendChild(s);
    });
    cached = g.ort as OrtNamespace;
    return cached;
  }

  throw new Error('当前环境既无 importScripts 也无 document，无法加载 ORT');
}
