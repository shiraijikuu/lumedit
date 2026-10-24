import { normalizeRawDevelopment, type RawDevelopedSource } from './rawDevelopment';

/** Main-issued opaque lease. It never contains a cache or filesystem path. */
export type RawCacheLease = string;

export interface RawAdoptionDependencies {
  acquireLease(manifestId: string): Promise<RawCacheLease>;
  releaseLease(lease: RawCacheLease): Promise<void>;
  /**
   * Bounded renderer warm-up before any editor state changes. It may inspect the
   * manifest and a limited tile/sample; it must never decode the full RAW or send
   * filesystem paths from the renderer.
   */
  preflight(candidate: RawDevelopedSource): Promise<void>;
  /**
   * Synchronous commit. It runs only after preflight succeeded and it must be
   * uninterruptible: no await inside, and no throw after mutating renderer state.
   * Keeping it synchronous is what removes the cancel/adopt race window.
   */
  adopt(candidate: RawDevelopedSource): void;
}

export class RawAdoptionCancelled extends Error {
  constructor() {
    super('RAW adoption cancelled');
    this.name = 'RawAdoptionCancelled';
  }
}

function committedManifestId(candidate: RawDevelopedSource): string | null {
  const ref = normalizeRawDevelopment(candidate.ref);
  if (!ref || ref.state !== 'ready' || !ref.manifest || !candidate.source) return null;
  return candidate.source.manifest.cacheEntryId === ref.manifest.id ? ref.manifest.id : null;
}

/**
 * Serializes source replacement without coupling the draft UI to the editor store.
 *
 * Invariants:
 * - The active source and its lease change only on a fully preflighted commit.
 * - A failed or cancelled candidate releases only its own temporary lease.
 * - `cancelPending()` never touches the active source; only `release()` does.
 * - Generation numbers, not booleans, guard re-entrancy: a cancelled run can never
 *   clear the in-flight marker of the run that replaced it.
 */
export function createRawAdoptionCoordinator(deps: RawAdoptionDependencies) {
  let activeSource: RawDevelopedSource | null = null;
  let activeLease: RawCacheLease | null = null;
  let generation = 0;
  let activeRun = 0;

  async function adopt(candidate: RawDevelopedSource, beforeCommit?: () => void): Promise<void> {
    if (activeRun !== 0) throw new Error('RAW adoption already in progress');
    const ref = normalizeRawDevelopment(candidate.ref);
    if (!ref || ref.state === 'stale') throw new Error('RAW adoption requires recoverable source');
    const manifestId = committedManifestId(candidate);
    if (ref.state === 'ready' && !manifestId) throw new Error('RAW source manifest mismatch');
    if (ref.state === 'compatibility' && candidate.source !== null) {
      throw new Error('compatibility source cannot carry cache tiles');
    }

    const run = ++generation;
    activeRun = run;
    let nextLease: RawCacheLease | null = null;
    try {
      if (manifestId) nextLease = await deps.acquireLease(manifestId);
      if (run !== generation) throw new RawAdoptionCancelled();
      await deps.preflight(candidate);
      if (run !== generation) throw new RawAdoptionCancelled();

      // Uninterruptible from here on: preflight already warmed the renderer.
      beforeCommit?.();
      deps.adopt(candidate);
      const previousLease = activeLease;
      activeSource = candidate;
      activeLease = nextLease;
      nextLease = null;
      // Commit already succeeded. A stale-lease cleanup failure must not turn a
      // successful editor replacement into a reported adoption failure.
      if (previousLease) await deps.releaseLease(previousLease).catch(() => {});
    } finally {
      if (nextLease) await deps.releaseLease(nextLease);
      if (activeRun === run) activeRun = 0;
    }
  }

  function active(): RawDevelopedSource | null {
    return activeSource;
  }

  /** Draft seed for re-development. Returns the active source without touching it. */
  function returnToDraft(): RawDevelopedSource | null {
    return activeSource;
  }

  /** Aborts an in-flight adoption. The active source and its lease stay untouched. */
  function cancelPending(): void {
    generation++;
    activeRun = 0;
  }

  /** Leaves RAW development entirely: drops the active source and releases its lease. */
  async function release(): Promise<void> {
    generation++;
    activeRun = 0;
    const lease = activeLease;
    activeLease = null;
    activeSource = null;
    if (lease) await deps.releaseLease(lease);
  }

  return { adopt, active, returnToDraft, cancelPending, release, inFlight: () => activeRun !== 0 };
}
