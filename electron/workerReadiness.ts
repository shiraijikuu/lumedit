export interface WorkerReadiness {
  promise: Promise<void>;
  ready(): void;
  fail(error: Error): void;
}

/** Utility-process ready gate：ready、退出与超时只允许第一个结果结算。 */
export function createWorkerReadiness(timeoutMs: number = 30_000): WorkerReadiness {
  let resolveReady!: () => void;
  let rejectReady!: (error: Error) => void;
  let settled = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const promise = new Promise<void>((resolve, reject) => {
    resolveReady = resolve;
    rejectReady = reject;
  });
  const settle = (error?: Error): void => {
    if (settled) return;
    settled = true;
    if (timer) clearTimeout(timer);
    timer = null;
    if (error) rejectReady(error);
    else resolveReady();
  };
  timer = setTimeout(() => settle(new Error(`AI 进程初始化超时（${timeoutMs}ms）`)), timeoutMs);
  timer.unref?.();
  return {
    promise,
    ready: () => settle(),
    fail: (error) => settle(error),
  };
}
