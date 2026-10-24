import { isRawFileName } from '../image/rawExtractor';
import {
  normalizeRawDevelopment,
  type RawDevelopmentPreview,
  type RawDevelopmentRef,
} from './rawDevelopment';

/** Every place an image can enter the editor. Routing must not drift per call site. */
export type OpenOrigin = 'picker' | 'drop' | 'recent' | 'session' | 'project' | 'batch';

export interface SourceRouteDeps {
  /** Opens the RAW development window. Resolves false when the user cancels. */
  openDraft(origin: OpenOrigin, path: string, name: string): Promise<boolean>;
  /** Loads a non-RAW image straight into the editor, as before. */
  openDirect(origin: OpenOrigin, path: string, name: string): Promise<boolean>;
}

function looksRaw(name: string, path: string): boolean {
  return isRawFileName(name) || isRawFileName(path);
}

/**
 * Single funnel for picker, drop, recent, session, project and batch entries.
 * RAW detection is by name only; content sniffing still happens later, inside the
 * draft flow, so a misnamed file fails with a typed error instead of loading wrong.
 */
export function createSourceRouter(deps: SourceRouteDeps) {
  async function open(path: string, name: string, origin: OpenOrigin): Promise<boolean> {
    return looksRaw(name, path)
      ? deps.openDraft(origin, path, name)
      : deps.openDirect(origin, path, name);
  }
  return { open };
}

/**
 * What reopening a project should do with its source.
 * `adopt` reuses the stored development reference and never starts a decode;
 * `recover` falls back to the bounded preview plus an explicit relocate action.
 */
export type ProjectRawPlan =
  | { kind: 'direct' }
  | { kind: 'adopt'; ref: RawDevelopmentRef }
  | { kind: 'recover'; ref: RawDevelopmentRef | null; preview: RawDevelopmentPreview | null; reason: string };

export function planProjectRawOpen(input: { name: string; path: string; ref: unknown }): ProjectRawPlan {
  if (!looksRaw(input.name, input.path)) return { kind: 'direct' };
  const ref = normalizeRawDevelopment(input.ref);
  if (!ref) {
    return { kind: 'recover', ref: null, preview: null, reason: 'raw-development-missing' };
  }
  if (ref.state === 'stale') {
    return { kind: 'recover', ref, preview: ref.lastPreview, reason: ref.fallbackReason ?? 'raw-development-stale' };
  }
  if (!ref.lastPreview) {
    // A non-stale reference without its bounded preview cannot be shown before the
    // source is re-resolved, so treat it as recoverable rather than adopting blind.
    return { kind: 'recover', ref, preview: null, reason: 'raw-preview-missing' };
  }
  return { kind: 'adopt', ref };
}
