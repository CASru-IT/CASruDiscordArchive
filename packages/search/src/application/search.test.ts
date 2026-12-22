import { expect, it, vi } from "vitest";
import * as search from "../index.js";

const query: search.ResolvedSearchQuery = {
  places: [{ guildId: "1", channelId: "11" }],
  condition: { type: "text", value: "学祭" },
  includeHistory: false,
};
const criteria: search.SearchCriteria = {
  scope: { selection: [{ guildId: "1", nodeId: "11" }] },
  condition: query.condition,
};
type Fault = "guilds" | "pending" | "posts";
function prepare(change: Partial<search.SearchIndex> = {}, broken?: Fault | "second read") {
  const check = (name: Fault) => {
    if (name === broken) throw Error("DBに接続できません");
  };
  let issued = 0;
  const open = new Set<string>();
  const queries: search.ResolvedSearchQuery[] = [];
  // Newest first. The archive says that post 3 belongs to another channel.
  const ids = ["5", "4", "3", "2", "1"];
  const ports: search.SearchPorts = {
    guilds: async () => {
      check("guilds");
      const nodes = ["11", "12"].map((id) => ({
        id,
        name: "雑談",
        kind: "channel" as const,
        parentId: null,
        rule: "inherit" as const,
        accessible: true,
      }));
      return [{ id: "1", name: "合成", enabledSince: null, nodes }];
    },
    pending: async () => {
      check("pending");
      return false;
    },
    posts: async (wanted) => {
      check("posts");
      return wanted.map((id) => ({
        id,
        guildId: "1",
        channelId: id === "3" ? "12" : "11",
        author: "合成",
        content: "学祭",
        createdAt: new Date(Number(id)),
        deletedAt: null,
        edited: false,
      }));
    },
    index: {
      open: async () => {
        const snapshot = `snapshot-${++issued}`;
        open.add(snapshot);
        return snapshot;
      },
      read: async (snapshot, asked, after, size) => {
        queries.push(asked);
        if (after && broken === "second read") throw new search.SearchError("unavailable");
        // As OpenSearch may do, name the snapshot anew. Only the newest name can be read or closed.
        if (!open.delete(snapshot)) throw new search.SearchError("expired");
        const latest = `snapshot-${++issued}`;
        open.add(latest);
        const from = after ? ids.indexOf(after[1]) + 1 : 0;
        const candidates = ids
          .slice(from, from + size)
          .map((id) => ({ id, position: [Number(id), id] as const }));
        return { snapshot: latest, candidates };
      },
      close: async (snapshot) => {
        open.delete(snapshot);
      },
      ...change,
    },
  };
  return { open, queries, ports, service: search.createSearch(ports, { pageSize: 2 }) };
}
async function listed(service: search.SearchService) {
  const result = await service.list(query);
  if (!result.ok) throw Error(result.code);
  return result.ids;
}
const failed = (code: "timeout" | "unavailable") => async () => {
  throw new search.SearchError(code);
};

it("壊れた続きの位置では検索せず、無効と知らせる", async () => {
  const { service, queries, open } = prepare();
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  for (const cursor of ["", "壊れた値", "e30", encode(null), encode([]), encode({ snapshot: 1 })])
    expect(await service.page(criteria, cursor), cursor).toEqual({
      ok: false,
      code: "invalid_cursor",
    });
  expect(queries).toEqual([]);
  expect(open.size).toBe(0);
});

it("解決した範囲と履歴の指定を索引へ渡し、正本の場所が範囲外の候補は返さない", async () => {
  const { service, queries } = prepare();
  const first = await service.page(criteria);
  const history = await service.page({ ...criteria, includeHistory: true });
  expect(queries[0]).toEqual(query);
  expect(queries.at(-1)).toEqual({ ...query, includeHistory: true });
  expect(history.ok).toBe(true);
  if (!first.ok) throw Error(first.code);
  const second = await service.page(criteria, first.nextCursor);
  if (!second.ok) throw Error(second.code);
  expect([...first.hits, ...second.hits].map((post) => post.id)).toEqual(["5", "4", "2", "1"]);
});

it("最後まで読んだ検索と、途中でやめた全件の列挙は、索引の読み取り位置を解放する", async () => {
  const { service, open } = prepare();
  let cursor: string | null = null;
  do {
    const page: search.SearchPage | search.SearchFailure = await service.page(criteria, cursor);
    if (!page.ok) throw Error(page.code);
    cursor = page.nextCursor;
    expect(open.size).toBe(cursor === null ? 0 : 1);
  } while (cursor !== null);

  for await (const id of await listed(service)) {
    expect(id).toBe("5");
    expect(open.size).toBe(1);
    break;
  }
  expect(open.size).toBe(0);
  const ids: string[] = [];
  for await (const id of await listed(service)) ids.push(id);
  expect(ids).toEqual(["5", "4", "2", "1"]);
  expect(open.size).toBe(0);
});

it("続きを渡せずに失敗した検索も索引の読み取り位置を解放する", async () => {
  const { service, open } = prepare({ read: failed("timeout") });
  expect(await service.page(criteria)).toEqual({ ok: false, code: "timeout" });
  expect(open.size).toBe(0);
  await expect(
    (async () => {
      for await (const _ of await listed(service)) throw Error("結果はないはず");
    })(),
  ).rejects.toMatchObject({ code: "timeout" });
  expect(open.size).toBe(0);
});

it("読み取り位置を解放できなくても、見つかった投稿を失わない", async () => {
  const { service } = prepare({ close: failed("unavailable") });
  const ids: string[] = [];
  for await (const id of await listed(service)) ids.push(id);
  expect(ids).toEqual(["5", "4", "2", "1"]);
});

it("全件の列挙を始められないときは、1件も読まずに失敗を値で返す", async () => {
  for (const code of ["timeout", "unavailable"] as const) {
    const { service, queries } = prepare({ open: failed(code) });
    expect(await service.list(query)).toEqual({ ok: false, code });
    expect(queries).toEqual([]);
  }
});

it("1ページ分を渡した後の失敗は例外で知らせ、最新の読み取り位置を解放する", async () => {
  const { service, open } = prepare({}, "second read");
  const ids: string[] = [];
  const reading = (async () => {
    for await (const id of await listed(service)) ids.push(id);
  })();
  await expect(reading).rejects.toBeInstanceOf(search.SearchError);
  await expect(reading).rejects.toMatchObject({ code: "unavailable" });
  expect(ids).toEqual(["5", "4"]);
  expect(open.size).toBe(0);
});

it.each<Fault>(["guilds", "pending", "posts"])(
  "正本の%sを読めないときは、該当なしにせず障害と知らせる",
  async (fault) => {
    const { service, open } = prepare({}, fault);
    expect(await service.page(criteria)).toEqual({ ok: false, code: "unavailable" });
    expect(open.size).toBe(0);
  },
);

it("全件の列挙でも、正本の障害を開始前は値、開始後は例外で知らせる", async () => {
  expect(await prepare({}, "pending").service.list(query)).toEqual({
    ok: false,
    code: "unavailable",
  });
  const { service, open } = prepare({}, "posts");
  const error: unknown = await (async () => {
    for await (const _ of await listed(service)) throw Error("結果はないはず");
  })().catch((reason: unknown) => reason);
  expect(error).toBeInstanceOf(search.SearchError);
  expect(error).toMatchObject({ code: "unavailable" });
  expect(open.size).toBe(0);
});

it("Discord側の削除済み投稿は管理者消去と区別して返す", async () => {
  const { ports } = prepare();
  const original = ports.posts;
  ports.posts = async (ids) => (await original(ids)).map((p) => ({ ...p, deletedAt: new Date(1) }));
  const service = search.createSearch(ports, { pageSize: 2 });
  const result = await service.page(criteria);
  expect(result.ok && result.hits.map((p) => p.id)).toEqual(["5", "4"]);
  const all: string[] = [];
  for await (const id of await listed(service)) all.push(id);
  expect(all).toEqual(["5", "4", "2", "1"]);
});

it("列挙を開始前に閉じてもPITを解放する", async () => {
  const { service, open } = prepare();
  const result = await service.list(query);
  if (!result.ok) throw Error(result.code);
  const iterator = result.ids[Symbol.asyncIterator]();
  await iterator.return?.();
  expect(open.size).toBe(0);
});

it.each(["unknown", "empty"] as const)(
  "続きの範囲が%sに変われば期限切れとして解放する",
  async (change) => {
    const { ports, open } = prepare();
    const service = search.createSearch(ports, { pageSize: 2 });
    const first = await service.page(criteria);
    if (!first.ok || !first.nextCursor) throw Error("続きがありません");
    ports.guilds = async () =>
      change === "unknown"
        ? []
        : [
            {
              id: "1",
              name: "合成",
              enabledSince: null,
              nodes: [
                {
                  id: "11",
                  name: "分類",
                  kind: "category",
                  parentId: null,
                  rule: "inherit",
                  accessible: true,
                },
              ],
            },
          ];
    expect(await service.page(criteria, first.nextCursor)).toEqual({ ok: false, code: "expired" });
    expect(open.size).toBe(0);
  },
);

it("展開範囲が増えても続きは短く、同じ範囲を照合する", async () => {
  const { ports } = prepare();
  const original = ports.guilds;
  ports.guilds = async () =>
    (await original()).map((g) => ({
      ...g,
      nodes: [
        ...g.nodes,
        ...Array.from({ length: 12000 }, (_, i) => ({
          id: String(i + 100),
          name: "合成",
          kind: "channel" as const,
          parentId: null,
          rule: "inherit" as const,
          accessible: true,
        })),
      ],
    }));
  const service = search.createSearch(ports, { pageSize: 2 });
  const all = { ...criteria, scope: { selection: [{ guildId: "1", nodeId: null }] } };
  const first = await service.page(all);
  if (!first.ok || !first.nextCursor) throw Error("続きがありません");
  expect(first.nextCursor.length).toBeLessThan(2048);
  expect((await service.page(all, first.nextCursor)).ok).toBe(true);
});
it("版履歴は正規表現を含む検索でのみ正本から取得する", async () => {
  const { ports } = prepare();
  const calls: (boolean | undefined)[] = [];
  const original = ports.posts;
  ports.posts = async (ids, includeVersions) => {
    calls.push(includeVersions);
    return original(ids, includeVersions);
  };
  const service = search.createSearch(ports, { pageSize: 2 });
  await service.page(criteria);
  expect(calls.every((value) => value === false)).toBe(true);
  calls.length = 0;
  await service.page({
    ...criteria,
    condition: { type: "not", clause: { type: "regex", value: "学祭" } },
  });
  expect(calls.length).toBeGreaterThan(0);
  expect(calls.every((value) => value === true)).toBe(true);
});
it("正本の正規表現照合が共有期限を超えたらpageとlistで時間切れを返す", async () => {
  const at = new Date("2026-01-01T00:00:00Z");
  let now = 0;
  const clock = vi.spyOn(Date, "now").mockImplementation(() => now);
  try {
    const { ports } = prepare();
    const original = ports.posts;
    ports.posts = async (ids, includeVersions) => {
      const rows = await original(ids, includeVersions);
      now = 1000;
      return rows.map((row) => ({
        ...row,
        source: {
          id: row.id,
          guildId: row.guildId,
          channelId: row.channelId,
          author: row.author,
          createdAt: at,
          deletedAt: null,
          current: 1,
          versions: [{ revision: 1, at, content: "学祭", files: [] }],
        },
      }));
    };
    const service = search.createSearch(ports, { pageSize: 2 });
    const condition = { type: "regex" as const, value: "学祭" };
    expect(await service.page({ ...criteria, condition })).toEqual({ ok: false, code: "timeout" });
    now = 0;
    const listed = await service.list({ ...query, condition });
    if (!listed.ok) throw Error("一覧の開始に失敗しました");
    await expect(listed.ids[Symbol.asyncIterator]().next()).rejects.toMatchObject({
      code: "timeout",
    });
  } finally {
    clock.mockRestore();
  }
});
it.each(["empty", "erased"] as const)(
  "期限を超えた正本取得が%sでもpageとlistを完了させない",
  async (kind) => {
    let now = 0;
    const clock = vi.spyOn(Date, "now").mockImplementation(() => now);
    try {
      const { ports } = prepare();
      const original = ports.posts;
      ports.posts = async (ids, includeVersions) => {
        const rows = await original(ids, includeVersions);
        now = 1000;
        return kind === "empty"
          ? []
          : rows.map((row) => ({ ...row, source: { id: row.id, erased: true as const } }));
      };
      const service = search.createSearch(ports, { pageSize: 2 });
      const condition = { type: "regex" as const, value: "学祭" };
      expect(await service.page({ ...criteria, condition })).toEqual({
        ok: false,
        code: "timeout",
      });
      now = 0;
      const result = await service.list({ ...query, condition });
      if (!result.ok) throw Error("一覧の開始に失敗しました");
      await expect(result.ids[Symbol.asyncIterator]().next()).rejects.toMatchObject({
        code: "timeout",
      });
    } finally {
      clock.mockRestore();
    }
  },
);

it("ZIPの対象固定には全ページの生候補を順序どおり渡し、正本照合は呼び出し側で行う", async () => {
  const { service, open, ports } = prepare();
  let reads = 0;
  const wrapped = search.createSearch(
    {
      ...ports,
      posts: async (ids) => {
        reads++;
        return ports.posts(ids);
      },
    },
    { pageSize: 2 },
  );
  const candidates = (
    wrapped as unknown as {
      candidates?: (
        query: search.ResolvedSearchQuery,
      ) => Promise<{ ok: true; ids: AsyncIterable<string>; indexPending: boolean }>;
    }
  ).candidates;
  expect(candidates).toEqual(expect.any(Function));
  if (!candidates) throw Error("候補列挙がありません");
  const result = await candidates(query);
  expect(result.ok).toBe(true);
  const ids: string[] = [];
  for await (const id of result.ids) ids.push(id);
  expect(ids).toEqual(["5", "4", "3", "2", "1"]);
  expect(reads).toBe(0);
  expect(open.size).toBe(0);
  void service;
});

it("PIT取得中の切断を伝え、取得が完了したPITを閉じる", async () => {
  const controller = new AbortController();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let started!: () => void;
  const waiting = new Promise<void>((resolve) => {
    started = resolve;
  });
  let observed: AbortSignal | undefined;
  const closed: string[] = [];
  const { ports } = prepare();
  const index = {
    ...ports.index,
    open: async (_regex?: boolean, signal?: AbortSignal) => {
      observed = signal;
      started();
      await gate;
      return "opened";
    },
    close: async (id: string) => {
      closed.push(id);
    },
  };
  const service = search.createSearch({ ...ports, index } as search.SearchPorts);
  const candidates = (
    service as unknown as {
      candidates: (q: search.ResolvedSearchQuery, signal?: AbortSignal) => Promise<{ ok: boolean }>;
    }
  ).candidates;
  const pending = candidates(query, controller.signal);
  await waiting;
  controller.abort();
  release();
  expect((await pending).ok).toBe(false);
  expect(observed).toBe(controller.signal);
  expect(closed).toEqual(["opened"]);
});

it("PITの次ページ待ちで切断されたら後続を読まず最新のPITを閉じる", async () => {
  const controller = new AbortController();
  let release!: () => void;
  let started!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const waiting = new Promise<void>((resolve) => {
    started = resolve;
  });
  let observed: AbortSignal | undefined;
  const closed: string[] = [];
  let reads = 0;
  const { ports } = prepare();
  const index = {
    ...ports.index,
    open: async () => "old",
    read: async (
      _snapshot: string,
      _query: search.ResolvedSearchQuery,
      _after: unknown,
      _size: number,
      _deadline?: number,
      signal?: AbortSignal,
    ) => {
      reads++;
      if (reads === 1)
        return { snapshot: "latest", candidates: [{ id: "5", position: [5, "5"] as const }] };
      observed = signal;
      started();
      await gate;
      if (signal?.aborted) throw Error("cancelled");
      return { snapshot: "later", candidates: [] };
    },
    close: async (id: string) => {
      closed.push(id);
    },
  };
  const service = search.createSearch({ ...ports, index } as search.SearchPorts, { pageSize: 1 });
  const candidates = (
    service as unknown as {
      candidates: (
        q: search.ResolvedSearchQuery,
        signal?: AbortSignal,
      ) => Promise<{ ok: true; ids: AsyncIterable<string> }>;
    }
  ).candidates;
  const result = await candidates(query, controller.signal);
  const iterator = result.ids[Symbol.asyncIterator]();
  expect((await iterator.next()).value).toBe("5");
  const pending = iterator.next();
  await waiting;
  controller.abort();
  release();
  await expect(pending).rejects.toBeInstanceOf(Error);
  expect(observed).toBe(controller.signal);
  expect(reads).toBe(2);
  expect(closed).toEqual(["latest"]);
});

it("正規表現を含むZIP候補は通常検索と同じ正本版の条件に一致した投稿だけを返す", async () => {
  const { ports } = prepare();
  const original = ports.posts;
  ports.posts = async (ids, includeVersions) => {
    const rows = await original(ids, includeVersions);
    return rows.map((row) => ({
      ...row,
      source: {
        id: row.id,
        guildId: row.guildId,
        channelId: row.channelId,
        author: row.author,
        createdAt: row.createdAt,
        deletedAt: null,
        current: 1,
        versions: [
          { revision: 1, at: row.createdAt, content: row.id === "5" ? "学祭" : "合成", files: [] },
        ],
      },
    }));
  };
  const service = search.createSearch(ports, { pageSize: 2 });
  const result = await service.candidates({
    ...query,
    condition: { type: "regex", value: "学祭" },
  });
  if (!result.ok) throw Error(result.code);
  const ids = [];
  for await (const id of result.ids) ids.push(id);
  expect(ids).toEqual(["5"]);
});
