// 主线程 AI 客户端（单例）：管理推理 Worker 生命周期、后端探测、模型按需下载与加载、推理调用。
// 模型字节经 IPC 从数据目录读取后 transfer 给 Worker；Worker 不直接访问文件系统。
import type { AiFeatureDef, AiModelSpec } from './registry';
import { getFeature } from './registry';
import type { Backend, BackendPreference, RunInputs, RunOutputs } from './ortRuntime';
import type { WorkerResponse } from './aiProtocol';
import type { AiFeatureId } from '@/types/EditParams';
import type { ModelDescriptorDTO } from '@/shared/pluginTypes';
import { getFeatureAdapter, type AiPromptPoint, type SegmentResult } from './features';

export interface EnsureProgress {
  phase: 'probe' | 'download' | 'load';
  modelFile?: string;
  ratio?: number;
}

function modelFeatureId(feature: AiFeatureDef, spec: AiModelSpec): string {
  return spec.role === 'single' ? feature.id : `${feature.id}-${spec.role}`;
}

class AiClient {
  private worker: Worker | null = null;
  private seq = 0;
  private readonly pending = new Map<string, { resolve: (v: WorkerResponse) => void; reject: (e: Error) => void }>();
  private readonly loadedKeys = new Set<string>();
  private webgpuAvailable: boolean | null = null;

  private ensureWorker(): Worker {
    if (this.worker) return this.worker;
    const w = new Worker(new URL('./aiWorker.ts', import.meta.url));
    w.onmessage = (ev: MessageEvent<WorkerResponse>) => this.onMessage(ev.data);
    w.onerror = (e) => this.failAll(new Error('AI Worker 错误：' + (e.message || 'unknown')));
    this.worker = w;
    return w;
  }

  private onMessage(m: WorkerResponse): void {
    if (m.type === 'error') {
      const rid = m.requestId;
      const p = rid ? this.pending.get(rid) : null;
      if (p) {
        p.reject(new Error(m.message));
        this.pending.delete(rid!);
      } else {
        console.error('[ai]', m.message);
      }
      return;
    }
    const rid = 'requestId' in m ? m.requestId : undefined;
    const p = rid ? this.pending.get(rid) : null;
    if (!p) return;
    this.pending.delete(rid!);
    p.resolve(m);
  }

  private failAll(err: Error): void {
    for (const p of this.pending.values()) p.reject(err);
    this.pending.clear();
  }

  private request(msg: Record<string, unknown>, transfer: Transferable[] = []): Promise<WorkerResponse> {
    const w = this.ensureWorker();
    const requestId = `r${++this.seq}`;
    return new Promise((resolve, reject) => {
      this.pending.set(requestId, { resolve: resolve as (v: WorkerResponse) => void, reject });
      w.postMessage({ ...msg, requestId }, transfer);
    });
  }

  /** 探测后端能力（不加载模型、不拉取 jsep wasm） */
  async probe(force = false): Promise<{ backendPreference: Backend; webgpuAvailable: boolean }> {
    if (!force && this.webgpuAvailable !== null) {
      return { backendPreference: this.webgpuAvailable ? 'webgpu' : 'wasm', webgpuAvailable: this.webgpuAvailable };
    }
    const r = (await this.request({ type: 'probe' })) as Extract<WorkerResponse, { type: 'probe-result' }>;
    this.webgpuAvailable = r.webgpuAvailable;
    return { backendPreference: r.webgpuAvailable ? 'webgpu' : 'wasm', webgpuAvailable: r.webgpuAvailable };
  }

  descriptorFor(feature: AiFeatureDef, spec: AiModelSpec): ModelDescriptorDTO {
    return {
      featureId: modelFeatureId(feature, spec),
      version: spec.version,
      file: spec.file,
      sourceType: spec.sourceType,
      sourceUrl: spec.sourceUrl || undefined,
      sha256: spec.sha256 || undefined,
      // 旧字段一并给出，兼容主进程下载链路
      url: spec.sourceUrl || undefined,
      hash: spec.sha256 || undefined,
      size: spec.size || undefined,
      license: spec.license || feature.license,
      licenseUrl: spec.licenseUrl || feature.licenseUrl,
      licenseFile: spec.licenseFile,
      verified: spec.verified,
    };
  }

  keyFor(feature: AiFeatureDef, spec: AiModelSpec): string {
    const d = this.descriptorFor(feature, spec);
    return `${d.featureId}@${d.version}-${(d.sha256 ?? d.hash ?? 'nohash').slice(0, 8)}`;
  }

  /** 确保功能的全部模型已下载并加载到 Worker，返回实际使用的后端（可能已回退） */
  async ensureFeature(
    featureId: AiFeatureId,
    onProgress?: (p: EnsureProgress) => void,
    backend: BackendPreference = 'auto'
  ): Promise<{ backend: Backend }> {
    const feature = getFeature(featureId);
    if (!feature) throw new Error('未知 AI 功能：' + featureId);
    if (!feature.ready) throw new Error('该 AI 功能模型尚未发布，当前为框架就绪状态');
    if (!feature.licenseVerified) throw new Error('该模型许可证尚未复核，暂不可用');

    const api = (window as unknown as { api: any }).api;
    let usedBackend: Backend = 'wasm';

    for (const spec of feature.models) {
      const desc = this.descriptorFor(feature, spec);
      const key = this.keyFor(feature, spec);

      const downloaded: boolean = await api.models.isDownloaded(key);
      if (!downloaded) {
        onProgress?.({ phase: 'download', modelFile: spec.file, ratio: 0 });
        const unsub = api.models.onProgress((ev: { featureId: string; ratio: number }) => {
          if (ev.featureId === desc.featureId) {
            onProgress?.({ phase: 'download', modelFile: spec.file, ratio: ev.ratio });
          }
        });
        try {
          await api.models.download(desc);
        } finally {
          unsub?.();
        }
      }

      if (!this.loadedKeys.has(key)) {
        onProgress?.({ phase: 'load', modelFile: spec.file });
        const buf: ArrayBuffer = await api.models.arrayBuffer(key);
        const r = (await this.request(
          { type: 'load', modelKey: key, bytes: buf, backend },
          [buf]
        )) as Extract<WorkerResponse, { type: 'loaded' }>;
        usedBackend = r.backend;
        this.loadedKeys.add(key);
      }
    }
    return { backend: usedBackend };
  }

  async run(modelKey: string, inputs: RunInputs): Promise<RunOutputs> {
    const transfer = Object.values(inputs).map((t) => t.buffer);
    const r = (await this.request({ type: 'run', modelKey, inputs }, transfer)) as Extract<
      WorkerResponse,
      { type: 'run-result' }
    >;
    return r.outputs;
  }

  /** 冒烟 / 自测：直接用内存模型字节加载（不经下载流程） */
  async loadBytes(key: string, bytes: ArrayBuffer, backend: BackendPreference = 'auto'): Promise<Backend> {
    const r = (await this.request({ type: 'load', modelKey: key, bytes, backend }, [bytes])) as Extract<
      WorkerResponse,
      { type: 'loaded' }
    >;
    this.loadedKeys.add(key);
    return r.backend;
  }

  isLoaded(key: string): boolean {
    return this.loadedKeys.has(key);
  }

  /**
   * 分割 / 抠图类能力的一次性编排：下载加载模型 → 主线程预处理 → Worker 推理 → 解释为掩膜。
   * @param featureId masking（EfficientSAM，需提示点）或 portrait-matting（BiRefNet，无需提示）
   * @param bitmap 已做方向校正的正向图像（建议预览降采样尺寸）
   * @param points 提示点（仅 masking；原图像素坐标，1 前景 / 0 背景）
   * @returns 1024² 单通道掩膜（0..255）
   */
  async runSegmentation(
    featureId: AiFeatureId,
    bitmap: ImageBitmap,
    points?: AiPromptPoint[],
    onProgress?: (p: EnsureProgress) => void
  ): Promise<SegmentResult> {
    const def = getFeature(featureId);
    if (!def) throw new Error(`未知 AI 能力：${featureId}`);
    const adapter = getFeatureAdapter(featureId);
    if (!adapter) throw new Error(`能力 ${featureId} 尚未提供适配器`);

    await this.ensureFeature(def.id, onProgress);

    const spec = def.models.find((m) => m.role === 'single') ?? def.models[0];
    const modelKey = this.keyFor(def, spec);
    const inputs = adapter.buildInputs(bitmap, points);
    const outputs = await this.run(modelKey, inputs);
    return adapter.interpret(outputs);
  }

  async shutdown(): Promise<void> {
    try {
      await this.request({ type: 'dispose' });
    } catch {
      /* ignore */
    }
    this.worker?.terminate();
    this.worker = null;
    this.loadedKeys.clear();
    this.pending.clear();
    this.webgpuAvailable = null;
  }
}

export const aiClient = new AiClient();
