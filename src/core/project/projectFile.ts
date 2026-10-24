// .lightedit: legacy path references or recoverable RAW IDs plus a bounded last preview.
import type { EditParams } from '@/types/EditParams';
import { cloneParams, ensureParams } from '@/types/EditParams';

export const PROJECT_EXT = 'lightedit';
const PROJECT_APP = 'lumedit';
const PROJECT_VERSION = 3;

export interface ProjectFile {
  app: 'lumedit';
  version: number;
  createdAt: string;
  source: { path: string | null; name: string } | null;
  params: EditParams;
  /** 外部 cube LUT 路径引用（内置 LUT 只存 id） */
  externalLut: { path: string; name: string } | null;
}

export class ProjectError extends Error {}

export function serializeProject(opts: {
  sourcePath: string | null;
  sourceName: string;
  params: EditParams;
  externalLut: { path: string; name: string } | null;
}): string {
  const params = cloneParams(opts.params);
  const file: ProjectFile = {
    app: PROJECT_APP,
    version: PROJECT_VERSION,
    createdAt: new Date().toISOString(),
    source: params.rawDevelopment
      ? { path: null, name: opts.sourceName || 'RAW' }
      : opts.sourcePath ? { path: opts.sourcePath, name: opts.sourceName } : null,
    params,
    externalLut: opts.externalLut,
  };
  return JSON.stringify(file, null, 2);
}

function mergeParams(incoming: Partial<EditParams>): EditParams {
  // 完整保留所有参数组（几何/调色/曲线/HSL/分级/蒙版/LUT/叠加/…），缺组由 ensureParams 补默认；
  // 仅对水印做合法性清洗（cwmState 必须是对象，否则视为无水印）。
  const clean: Partial<EditParams> = { ...incoming };
  if (
    incoming.watermark &&
    !(incoming.watermark.cwmState && typeof incoming.watermark.cwmState === 'object')
  ) {
    delete clean.watermark;
  }
  return ensureParams(clean);
}

export function parseProject(text: string): ProjectFile {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new ProjectError('工程文件不是合法 JSON');
  }
  const obj = raw as Partial<ProjectFile>;
  if (!obj || obj.app !== PROJECT_APP) {
    throw new ProjectError('不是 LumEdit .lightedit 工程文件');
  }
  if (typeof obj.version !== 'number' || obj.version > PROJECT_VERSION) {
    throw new ProjectError(`工程文件版本 ${obj.version} 高于当前支持版本 ${PROJECT_VERSION}`);
  }
  if (!obj.params || typeof obj.params !== 'object') {
    throw new ProjectError('工程文件缺少 params');
  }
  const params = mergeParams(obj.params as Partial<EditParams>);
  // v1 had no source-reference contract; metadata in old documents cannot grant consent.
  if (obj.version < 2) params.raw = { version: 1, enabled: false, source: null, fallbackReason: null };
  const profiles = obj.params as unknown as Record<string, unknown>;
  if (profiles.cameraProfile || profiles.lensProfile) {
    // This foundation ships no profile registry. Preserve edits using the generic source.
    params.raw = { version: 1, enabled: false, source: null, fallbackReason: 'raw-profile-unsupported' };
  }
  return {
    app: PROJECT_APP,
    version: obj.version,
    createdAt: typeof obj.createdAt === 'string' ? obj.createdAt : '',
    source: params.rawDevelopment
      ? { path: null, name: typeof obj.source?.name === 'string' && obj.source.name ? obj.source.name : 'RAW' }
      : obj.source ?? null,
    params,
    externalLut: obj.externalLut ?? null,
  };
}
