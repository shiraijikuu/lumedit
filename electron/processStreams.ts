type ErrorStream = {
  on(event: 'error', listener: (error: Error) => void): unknown;
};

/**
 * Electron is a GUI application, so stdout/stderr are diagnostic-only. A test
 * runner, terminal, or launcher may close either pipe while the app is still
 * alive; Node otherwise treats the stream's `error` event as an uncaught
 * exception and terminates the main process.
 */
export function protectConsoleStreams(
  stdout: ErrorStream | undefined = process.stdout,
  stderr: ErrorStream | undefined = process.stderr,
): void {
  stdout?.on('error', () => {});
  stderr?.on('error', () => {});
}
