import { describe, expect, it, vi } from "vitest";
import type { ResolvedSearchQuery } from "../../index.js";
import * as opensearch from "./index.js";

const base = "http://search.invalid:9200";
const query: ResolvedSearchQuery = {
  places: [{ guildId: "1", channelId: "11" }],
  condition: { type: "text", value: "学祭" },
  includeHistory: false,
};
type Call = { method: string; path: string; params: URLSearchParams; body: unknown };
type Stall = "応答待ち" | "本文の途中";
type Reply = { status?: number; body: unknown } | Error | Stall;
const shards = { total: 1, successful: 1, skipped: 0, failed: 0 };
const found = (hits: unknown[], extra = {}) => ({
  body: { pit_id: "pit-2", timed_out: false, _shards: shards, hits: { hits }, ...extra },
});
const failure = (status: number, type: string): Reply => ({
  status,
  body: { error: { type, reason: "学祭を含む機密の条件" }, status },
});

// Never answers by itself. Only the signal given by the caller can end it.
function hang(at: Stall, signal: AbortSignal | null | undefined, stall: () => void) {
  if (!signal) {
    stall();
    throw Error("通信に時間の上限がありません");
  }
  const ended = (stop: (reason: unknown) => void) => {
    signal.addEventListener("abort", () => stop(signal.reason));
    stall();
  };
  if (at === "応答待ち") return new Promise<Response>((_, reject) => ended(reject));
  return new Response(new ReadableStream({ start: (body) => ended((why) => body.error(why)) }));
}

function prepare(...replies: Reply[]) {
  const calls: Call[] = [];
  let stall = () => {};
  const stalled = new Promise<void>((resolve) => {
    stall = resolve;
  });
  const request: typeof fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input);
    calls.push({
      method: init?.method ?? "GET",
      path: url.pathname,
      params: url.searchParams,
      body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
    });
    const reply = replies.shift();
    if (!reply) throw Error("想定外の通信です");
    if (reply instanceof Error) throw reply;
    if (typeof reply === "string") return hang(reply, init?.signal, stall);
    return Response.json(reply.body, { status: reply.status ?? 200 });
  };
  const index = opensearch.searchIndex(base, async () => "posts-v2", { request });
  return { calls, stalled, index };
}

describe("検索の読み取り位置", () => {
  it("反映済みの投稿を見えるようにしてから、参照中の索引を固定する", async () => {
    const { calls, index } = prepare(
      { body: { _shards: shards } },
      { body: { pit_id: "pit-1", _shards: shards } },
    );
    expect(await index.open()).toBe("pit-1");
    expect(calls.map((call) => [call.method, call.path])).toEqual([
      ["POST", "/posts-v2/_refresh"],
      ["POST", "/posts-v2/_search/point_in_time"],
    ]);
    expect(calls[1]?.params.get("keep_alive")).toMatch(/^[1-9]\d*[smh]$/);
  });

  it("更新や固定の応答に skipped がなくても成功したシャードを確認する", async () => {
    const complete = { total: 1, successful: 1, failed: 0 };
    const { index } = prepare(
      { body: { _shards: complete } },
      { body: { pit_id: "pit-1", _shards: complete } },
    );
    expect(await index.open()).toBe("pit-1");
  });

  it("一部しか更新・固定できないときは検索を始めない", async () => {
    const partial = { ...shards, successful: 0, failed: 1 };
    const refresh = prepare({ body: { _shards: partial } });
    await expect(refresh.index.open()).rejects.toMatchObject({ code: "unavailable" });
    const pit = prepare(
      { body: { _shards: shards } },
      { body: { pit_id: "pit-1", _shards: partial } },
    );
    await expect(pit.index.open()).rejects.toMatchObject({ code: "unavailable" });
  });

  it("使用中の索引がないときは、期限切れではなく障害とする", async () => {
    const { index } = prepare(failure(404, "index_not_found_exception"));
    await expect(index.open()).rejects.toMatchObject({ code: "unavailable" });
    const unknown = opensearch.searchIndex(
      base,
      async () => {
        throw Error("参照先が未設定です");
      },
      { request: async () => Response.error() },
    );
    await expect(unknown.open()).rejects.toMatchObject({ code: "unavailable" });
  });

  it("使い終えた読み取り位置を解放する", async () => {
    const { calls, index } = prepare({ body: { pits: [{ successful: true, pit_id: "pit-2" }] } });
    await index.close("pit-2");
    expect(calls).toMatchObject([
      { method: "DELETE", path: "/_search/point_in_time", body: { pit_id: ["pit-2"] } },
    ]);
  });
});

describe("検索候補の読み出し", () => {
  it("新しい順に続きから読み、次に使う読み取り位置と各候補の位置を返す", async () => {
    const hit = (id: string, at: number) => ({ _id: id, _score: null, sort: [at, id] });
    const { calls, index } = prepare(found([hit("9", 2000), hit("10", 2000)]));
    expect(await index.read("pit-1", query, [3000, "8"], 2)).toEqual({
      snapshot: "pit-2",
      candidates: [
        { id: "9", position: [2000, "9"] },
        { id: "10", position: [2000, "10"] },
      ],
    });
    // Naming an index here would make OpenSearch reject the fixed snapshot.
    expect(calls).toMatchObject([
      {
        method: "POST",
        path: "/_search",
        body: {
          pit: { id: "pit-1", keep_alive: expect.stringMatching(/^[1-9]\d*[smh]$/) },
          size: 2,
          sort: [{ createdAt: "desc" }, { id: "desc" }],
          search_after: [3000, "8"],
          timeout: expect.stringMatching(/^[1-9]\d*(?:ms|s)$/),
          _source: false,
        },
      },
    ]);
    const built = opensearch.buildVersionQuery(query);
    if (!built.ok) throw Error("条件を組み立てられません");
    expect(calls[0]?.body).toHaveProperty("query", built.body.query);
  });

  it("最初のページでは続きの位置を指定しない", async () => {
    const { calls, index } = prepare(found([]));
    expect((await index.read("pit-1", query, null, 2)).candidates).toEqual([]);
    expect(calls[0]?.body).not.toHaveProperty("search_after");
  });

  it.each<[string, Reply, string]>([
    ["検索側の時間切れ", found([], { timed_out: true }), "timeout"],
    ["通信の時間切れ", new DOMException("timed out", "TimeoutError"), "timeout"],
    ["一部の失敗", found([], { _shards: { ...shards, failed: 1 } }), "unavailable"],
    ["停止", new TypeError("fetch failed"), "unavailable"],
    ["混雑", failure(429, "rejected_execution_exception"), "unavailable"],
    ["内部障害", failure(500, "search_phase_execution_exception"), "unavailable"],
    ["応答の欠落", { body: {} }, "unavailable"],
    ["位置の期限切れ", failure(404, "search_phase_execution_exception"), "expired"],
    ["切り替え後の索引の片付け", failure(404, "index_not_found_exception"), "expired"],
  ])("%sを該当なしにせず、条件の内容も漏らさない", async (_, reply, code) => {
    const { index } = prepare(reply);
    const error: unknown = await index.read("pit-1", query, null, 2).catch((reason) => reason);
    expect(error).toMatchObject({ code });
    expect(String((error as Error).stack)).not.toContain("学祭");
  });
});

describe("通信の時間の上限", () => {
  type Index = ReturnType<typeof opensearch.searchIndex>;
  const operations: [string, Reply[], (index: Index) => Promise<unknown>][] = [
    ["索引の更新", [], (index) => index.open()],
    ["読み取り位置の固定", [{ body: { _shards: shards } }], (index) => index.open()],
    ["候補の読み出し", [], (index) => index.read("pit-1", query, null, 2)],
    ["読み取り位置の解放", [], (index) => index.close("pit-1")],
  ];
  // Nothing in the answer to a release is needed, so only the wait for it has to end.
  const cases = operations.flatMap(([name, before, run]) =>
    (["応答待ち", "本文の途中"] as const)
      .filter((at) => at === "応答待ち" || name !== "読み取り位置の解放")
      .map((at) => ({ name, before, run, at })),
  );
  it.each(cases)("$nameが$atで止まったら、上限で打ち切って時間切れにする", async (row) => {
    // The clock is replaced: the limit passes when the test says so.
    const limit = new AbortController();
    const timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValue(limit.signal);
    try {
      const { calls, stalled, index } = prepare(...row.before, row.at);
      const result = row.run(index).catch((reason: unknown) => reason);
      await stalled;
      limit.abort(new DOMException("timed out", "TimeoutError"));
      expect(await result).toMatchObject({ code: "timeout" });
      expect(calls).toHaveLength(row.before.length + 1);
      const milliseconds = Number(timeout.mock.calls.at(-1)?.[0]);
      expect(milliseconds).toBeGreaterThan(0);
      expect(Number.isFinite(milliseconds)).toBe(true);
    } finally {
      timeout.mockRestore();
    }
  });

  it("OpenSearchが先に打ち切れるよう、通信の上限を検索の上限より長くする", async () => {
    const timeout = vi.spyOn(AbortSignal, "timeout");
    try {
      const { calls, index } = prepare(found([]));
      await index.read("pit-1", query, null, 2);
      const body = calls[0]?.body as { timeout: string };
      const [, amount, unit] = /^(\d+)(ms|s)$/.exec(body.timeout) ?? [];
      const server = Number(amount) * (unit === "s" ? 1000 : 1);
      expect(server).toBeGreaterThan(0);
      expect(timeout.mock.calls.at(-1)?.[0]).toBeGreaterThan(server);
    } finally {
      timeout.mockRestore();
    }
  });
});

it("部分固定のPITと、時間切れ・部分失敗の最新PITを解放する", async () => {
  const partial = { total: 2, successful: 1, skipped: 0, failed: 1 };
  const release = { body: { pits: [{ successful: true }] } };
  const opened = prepare(
    { body: { _shards: shards } },
    { body: { pit_id: "partial", _shards: partial } },
    release,
  );
  await expect(opened.index.open()).rejects.toMatchObject({ code: "unavailable" });
  expect(opened.calls.at(-1)).toMatchObject({ method: "DELETE", body: { pit_id: ["partial"] } });
  for (const extra of [{ timed_out: true }, { _shards: partial }]) {
    const reading = prepare(found([], extra), release);
    await expect(reading.index.read("pit-1", query, null, 2)).rejects.toMatchObject({
      code: "timed_out" in extra ? "timeout" : "unavailable",
    });
    expect(reading.calls.at(-1)).toMatchObject({ method: "DELETE", body: { pit_id: ["pit-2"] } });
  }
});

it("skippedはsuccessfulに含まれ、未割当は成功扱いしない", async () => {
  const skipped = prepare(
    found([], { _shards: { total: 2, successful: 2, skipped: 1, failed: 0 } }),
  );
  expect((await skipped.index.read("pit-1", query, null, 2)).candidates).toEqual([]);
  const missing = prepare(
    found([], { _shards: { total: 2, successful: 1, skipped: 1, failed: 0 } }),
    { body: {} },
  );
  await expect(missing.index.read("pit-1", query, null, 2)).rejects.toMatchObject({
    code: "unavailable",
  });
});

it.each([
  { failed: 0 },
  { total: 1, failed: 0 },
  { successful: 1, failed: 0 },
  { total: "1", successful: "1", failed: 0 },
  { total: -1, successful: -1, failed: 0 },
  { total: 1.5, successful: 1.5, failed: 0 },
  { total: 1, successful: 1, failed: 0, skipped: -1 },
])("シャード数が欠落または不正なら障害を返す: %j", async (invalid) => {
  const { index } = prepare(found([], { _shards: invalid }), { body: {} });
  await expect(index.read("pit-1", query, null, 2)).rejects.toMatchObject({ code: "unavailable" });
});
