/**
 * Debounced, per-tab scheduler for auto-saving external SQL files.
 * Repeated edits on the same tab reset its timer; different tabs are
 * independent. Concurrent writes to the same tab are serialized by retrying.
 */
export interface SqlAutoSaveScheduler {
  schedule(tabId: string): void;
  cancel(tabId: string): void;
  cancelAll(): void;
  pendingCount(): number;
}

export function createSqlAutoSaveScheduler(
  save: (tabId: string) => Promise<void>,
  delayMs = 1500,
): SqlAutoSaveScheduler {
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  const running = new Set<string>();

  function clear(tabId: string) {
    const handle = timers.get(tabId);
    if (handle !== undefined) clearTimeout(handle);
    timers.delete(tabId);
  }

  async function run(tabId: string) {
    timers.delete(tabId);
    if (running.has(tabId)) {
      timers.set(tabId, setTimeout(() => void run(tabId), delayMs));
      return;
    }
    running.add(tabId);
    try {
      await save(tabId);
    } catch (error) {
      console.warn("[dbx] sql auto-save callback failed", error);
    } finally {
      running.delete(tabId);
    }
  }

  return {
    schedule(tabId: string) {
      clear(tabId);
      timers.set(tabId, setTimeout(() => void run(tabId), delayMs));
    },
    cancel: clear,
    cancelAll() {
      for (const id of [...timers.keys()]) clear(id);
    },
    pendingCount() {
      return timers.size;
    },
  };
}
