type Listener = (event: unknown, payload: unknown) => void;
const listeners = new Map<string, Set<Listener>>();

export const ipcMain = {
  on(channel: string, listener: Listener): void {
    const set = listeners.get(channel) ?? new Set<Listener>();
    set.add(listener);
    listeners.set(channel, set);
  },
  off(channel: string, listener: Listener): void {
    listeners.get(channel)?.delete(listener);
  },
};
