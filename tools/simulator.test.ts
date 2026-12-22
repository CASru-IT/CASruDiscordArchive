import { afterEach, expect, it, vi } from "vitest";
import { listenMock, openSimulator } from "../packages/simulator/src/index.ts";

afterEach(() => {
  vi.useRealTimers();
});

// PostgreSQL drops notifications for listeners that have not resubscribed yet.
async function simulator() {
  vi.useFakeTimers();
  const receive = new Map<string, (payload: string) => void>();
  const offline = new Set<string>();
  const saved = vi.fn(async (_guild: string, _channel: string) => true);
  const notify = vi.fn(async (name: string, payload: string) => {
    if (!offline.has(name)) receive.get(name)?.(payload);
  });
  const sql = {
    listen: async (name: string, handler: (value: string) => void) => {
      receive.set(name, handler);
    },
    notify,
  } as unknown as Parameters<typeof openSimulator>[0];
  const send = await openSimulator(sql);
  await listenMock(sql, saved);
  const posts = () => notify.mock.calls.filter(([, data]) => data.endsWith("/1/102"));
  return { send, saved, notify, offline, posts, receive };
}

it.each(["mock_gateway", "mock_result"])(
  "%s の復帰までは投稿せず、復帰後は一度だけ保存する",
  async (path) => {
    const sim = await simulator();
    sim.offline.add(path);
    const result = sim.send("1", "102");
    await vi.advanceTimersByTimeAsync(1200);
    expect(sim.posts()).toHaveLength(0);
    expect(sim.saved).not.toHaveBeenCalled();
    sim.offline.delete(path);
    await vi.advanceTimersByTimeAsync(1000);
    await expect(result).resolves.toBe(true);
    expect(sim.saved.mock.calls).toEqual([["1", "102"]]);
    expect(sim.posts()).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
  },
);

it("受信が復帰しないときは投稿せずに終了する", async () => {
  const sim = await simulator();
  sim.offline.add("mock_gateway");
  const failure = sim.send("1", "102").catch((error: unknown) => error);
  await vi.advanceTimersByTimeAsync(26000);
  expect(sim.posts()).toHaveLength(0);
  expect(await failure).toBeInstanceOf(Error);
  expect(vi.getTimerCount()).toBe(0);
});

it("投稿の応答が届かなければ、遅れた疎通応答を受けても再送しない", async () => {
  const sim = await simulator();
  sim.saved.mockImplementationOnce(async () => {
    sim.offline.add("mock_result");
    return true;
  });
  let settled = false;
  const result = sim.send("1", "102").finally(() => {
    settled = true;
  });
  const failure = result.catch((error: unknown) => error);
  await vi.advanceTimersByTimeAsync(100);
  const pong = sim.notify.mock.calls.find(
    ([channel, data]) => channel === "mock_result" && data.endsWith("/pong"),
  );
  expect(pong).toBeDefined();
  if (pong) sim.receive.get(pong[0])?.(pong[1]);
  await vi.advanceTimersByTimeAsync(100);
  expect(settled).toBe(false);
  await vi.advanceTimersByTimeAsync(24000);
  expect(settled).toBe(false);
  await vi.advanceTimersByTimeAsync(1000);
  expect(await failure).toBeInstanceOf(Error);
  expect(sim.posts()).toHaveLength(1);
  expect(sim.saved).toHaveBeenCalledTimes(1);
  expect(vi.getTimerCount()).toBe(0);
});

it("疎通の直後にBotが切断されても投稿を再送しない", async () => {
  const sim = await simulator();
  const respond = sim.receive.get("mock_result");
  sim.receive.set("mock_result", (reply) => {
    respond?.(reply);
    sim.offline.add("mock_gateway");
  });
  const failure = sim.send("1", "102").catch((error: unknown) => error);
  await vi.advanceTimersByTimeAsync(25200);
  expect(sim.saved).not.toHaveBeenCalled();
  expect(await failure).toBeInstanceOf(Error);
  expect(sim.posts()).toHaveLength(1);
  expect(vi.getTimerCount()).toBe(0);
});

it("処理失敗と対象外を区別し、送信失敗後に再試行を残さない", async () => {
  const sim = await simulator();
  sim.saved.mockRejectedValueOnce(new Error("保存失敗")).mockResolvedValueOnce(false);
  await expect(sim.send("1", "102")).rejects.toThrow();
  await expect(sim.send("1", "102")).resolves.toBe(false);
  sim.notify.mockRejectedValueOnce(new Error("送信失敗"));
  await expect(sim.send("1", "102")).rejects.toThrow("送信失敗");
  expect(sim.posts()).toHaveLength(2);
  expect(vi.getTimerCount()).toBe(0);
});
