import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createSqlAutoSaveScheduler } from "../externalSqlAutoSave";

describe("createSqlAutoSaveScheduler", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("debounces repeated edits on the same tab", async () => {
    const save = vi.fn(async () => {});
    const scheduler = createSqlAutoSaveScheduler(save, 1500);
    scheduler.schedule("a");
    scheduler.schedule("a");
    scheduler.schedule("a");
    await vi.advanceTimersByTimeAsync(1499);
    expect(save).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(save).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledWith("a");
  });

  it("keeps different tabs independent", async () => {
    const save = vi.fn(async () => {});
    const scheduler = createSqlAutoSaveScheduler(save, 500);
    scheduler.schedule("a");
    scheduler.schedule("b");
    await vi.advanceTimersByTimeAsync(500);
    expect(save.mock.calls.map((call) => call[0]).sort()).toEqual(["a", "b"]);
  });

  it("cancel stops a pending save and cancelAll clears everything", async () => {
    const save = vi.fn(async () => {});
    const scheduler = createSqlAutoSaveScheduler(save, 500);
    scheduler.schedule("a");
    scheduler.schedule("b");
    scheduler.cancel("a");
    expect(scheduler.pendingCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(500);
    expect(save).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledWith("b");
    scheduler.schedule("a");
    scheduler.cancelAll();
    expect(scheduler.pendingCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(500);
    expect(save).toHaveBeenCalledTimes(1);
  });

  it("swallows save failures and keeps working", async () => {
    const save = vi.fn(async () => {}).mockRejectedValueOnce(new Error("disk full"));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const scheduler = createSqlAutoSaveScheduler(save, 100);
    scheduler.schedule("a");
    await vi.advanceTimersByTimeAsync(100);
    expect(warn).toHaveBeenCalled();
    scheduler.schedule("a");
    await vi.advanceTimersByTimeAsync(100);
    expect(save).toHaveBeenCalledTimes(2);
    warn.mockRestore();
  });
});
