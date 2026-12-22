import { expect, it, vi } from "vitest";
import * as search from "../index.js";

it("初期化失敗時は依頼を取らず、復帰後は空のキューを待つ", async () => {
  const prepare = vi.fn(async () => {}).mockRejectedValueOnce(Error("not ready"));
  const claim = vi.fn(async () => undefined);
  const step = search.indexStep({
    prepare,
    claim,
    read: vi.fn(),
    write: vi.fn(),
    complete: vi.fn(),
    retry: vi.fn(),
  });
  await expect(step()).rejects.toThrow();
  expect(claim).not.toHaveBeenCalled();
  expect(await step()).toBe("idle");
  expect(await step()).toBe("idle");
  expect(prepare).toHaveBeenCalledTimes(2);
});
it("DB障害後は待機し、停止指示後に取得を再開しない", async () => {
  vi.useFakeTimers();
  const warn = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    const step = vi.fn(async () => "idle" as const).mockRejectedValueOnce(Error("機密"));
    const stop = search.startIndexing(step);
    await vi.advanceTimersByTimeAsync(900);
    expect(step).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(150);
    expect(step).toHaveBeenCalledTimes(2);
    stop();
    await vi.advanceTimersByTimeAsync(2000);
    expect(step).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(warn.mock.calls)).not.toContain("機密");
  } finally {
    warn.mockRestore();
    vi.useRealTimers();
  }
});
