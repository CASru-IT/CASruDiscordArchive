import { expect } from "@playwright/test";
import { GenerationError } from "../../packages/search/src/adapters/generation/index.js";
import * as search from "../../packages/search/src/index.js";
import { Then } from "../fixtures.ts";

const place = { guildId: "1", channelId: "11" };
const scope = { selection: [{ guildId: "1", nodeId: null }] };
const range = (start: number, n = 10) => Array.from({ length: n }, (_, i) => start + i);
function ref(i: number, role: "primary" | "reply" | "image" = "primary", attachmentId?: string) {
  const createdAt = new Date(Date.UTC(2026, 3, 1, i - 1));
  return {
    role,
    attachmentId,
    post: {
      ...place,
      id: String(i),
      createdAt,
      deletedAt: null,
      author: i === 0 || i === 3 ? "佐藤" : "鈴木",
      content: "会話",
      edited: false,
      files: [
        { name: "a.png", id: "a", size: 1 },
        { name: "b.jpg", id: "b", size: 1 },
      ],
    },
  };
}
const talk = (id: string, ids: number[], replies: number[] = []) => ({
  id,
  refs: [...ids.map((i) => ref(i)), ...replies.map((i) => ref(i, "reply"))],
});
function setup(units: ReturnType<typeof talk>[]) {
  const sent: string[] = [];
  const removed = new Set<string>();
  const ports = {
    guilds: async () => [
      {
        id: "1",
        name: "合成",
        enabledSince: null,
        nodes: [
          {
            id: "11",
            kind: "channel" as const,
            parentId: null,
            name: "雑談",
            rule: "exclude" as const,
            accessible: false,
          },
        ],
      },
    ],
    model: {
      profile: () => "a".repeat(64),
      dimensions: () => 2,
      query: async (kind: string, text: string) => {
        sent.push(kind + ":" + text);
        return [1, 0];
      },
    },
    candidateIds: async () => units.map((u) => u.id),
    erasureCount: async () => BigInt(removed.size),
    candidates: async (_place: search.SearchPlace, _space: unknown, ids?: string[]) =>
      units.filter((u) => (!ids || ids.includes(u.id)) && !removed.has(u.id)),
    scores: async () => new Map(units.map((u, i) => [u.id, 1 / (i + 1)])),
  };
  const run = (params: Partial<search.VectorCriteria> = {}) =>
    search.vectorResults(ports, { scope, kind: "conversation", text: "海", ...params });
  const hits = async (params: Partial<search.VectorCriteria> = {}) => {
    const result = await run(params);
    if (!result.ok) throw Error(result.code);
    return result.hits;
  };
  return { run, hits, ports, sent, removed };
}
Then("後続の照合中に先頭の会話を消去すると本文を返さない", async () => {
  const { ports, run, removed } = setup(range(1, 501).map((i) => talk(String(i), [i])));
  const read = ports.candidates;
  ports.candidates = async (p, s, ids) => {
    if (ids?.includes("501")) removed.add("1");
    return read(p, s, ids);
  };
  expect(await run({ limit: 1 })).toEqual({ ok: false, code: "unavailable" });
});
Then("検索語の生成が時間切れなら時間切れを返す", async () => {
  const { ports, run } = setup([]);
  ports.model.query = async () => {
    throw new GenerationError("timeout");
  };
  expect(await run()).toEqual({ ok: false, code: "timeout" });
});
Then("101位の重なる会話で両端を補い、上位2件だけを日時順にできる", async () => {
  const { hits } = setup([
    talk("A", range(1)),
    ...range(0, 99).map((i) => talk(String(i), range(20 + i * 10))),
    talk("Z", range(2)),
  ]);
  for (const order of ["relevance", "oldest", "newest"] as const) {
    const rows = await hits({ limit: 2, order });
    expect(rows.map((r) => r.id)).toEqual(order === "newest" ? ["0", "A"] : ["A", "0"]);
    expect(rows.find((r) => r.id === "A")?.posts.map((p) => p.id)).toEqual(
      range(1, 11).map(String),
    );
  }
});
Then("半分の重なりや返信元だけでは統合せず既定で20件に絞る", async () => {
  const { hits } = setup([
    talk("A", range(1), [0]),
    talk("B", range(6), [0]),
    ...range(0, 22).map((i) => talk(String(i), range(20 + i * 10), [0])),
  ]);
  expect((await hits()).map((r) => r.id)).toEqual(["A", "B", ...range(0, 18).map(String)]);
});
Then("同じ発言で投稿者と期間を満たす返信元は採用し、別々の発言なら除外する", async () => {
  const { hits, sent } = setup([talk("X", [1, 2], [0]), talk("Y", [4, 5], [3])]);
  const rows = await hits({
    condition: {
      type: "and",
      clauses: [
        { type: "author", value: "佐藤" },
        { type: "createdAt", from: "2026-04-01T00:00:00Z" },
      ],
    },
  });
  expect(rows.map((r) => r.posts.map((p) => p.id))).toEqual([["3", "4", "5"]]);
  expect(sent).toEqual(["conversation:海"]);
});
Then("同じ投稿の画像は独立した結果になり拡張子で対象の画像だけを残す", async () => {
  const { hits, sent } = setup(["a", "b"].map((id) => ({ id, refs: [ref(1, "image", id)] })));
  expect((await hits({ kind: "image" })).map((r) => r.attachmentId)).toEqual(["a", "b"]);
  expect(
    (await hits({ kind: "image", condition: { type: "attachmentExtension", value: "png" } })).map(
      (r) => r.attachmentId,
    ),
  ).toEqual(["a"]);
  expect(
    (await hits({ kind: "image", condition: { type: "attachmentName", value: "b.jpg" } })).map(
      (r) => r.attachmentId,
    ),
  ).toEqual(["b"]);
  expect(sent).toEqual(["image:海", "image:海", "image:海"]);
});
Then(
  "採点中に消えた会話を除いて補い、無効な場所なら生成せず、索引障害を該当なしにしない",
  async () => {
    const { ports, run, hits, removed, sent } = setup([talk("A", [1, 2]), talk("B", [4, 5])]);
    expect(await run({ scope: { selection: [] } })).toMatchObject({
      ok: false,
      code: "invalid_scope",
    });
    expect(sent).toEqual([]);
    ports.scores = async () => {
      removed.add("A");
      return new Map([
        ["A", 2],
        ["B", 1],
      ]);
    };
    expect((await hits({ limit: 1 })).map((r) => r.id)).toEqual(["B"]);
    ports.scores = async () => new Map();
    expect(await run()).toMatchObject({ ok: false, code: "unavailable" });
    ports.scores = async () => {
      throw new DOMException("timeout", "TimeoutError");
    };
    expect(await run()).toMatchObject({ ok: false, code: "timeout" });
    ports.scores = async () => {
      throw Error("offline");
    };
    expect(await run()).toMatchObject({ ok: false, code: "unavailable" });
    ports.model.query = async () => {
      throw Error("offline");
    };
    expect(await run()).toMatchObject({ ok: false, code: "unavailable" });
  },
);

Then("先頭500件が消去済みでも後続から補い、補完した発言から別の会話へ連鎖しない", async () => {
  const { hits, ports, removed, run } = setup([
    ...range(0, 500).map((i) => talk(String(i), range(50 + i * 10))),
    talk("A", range(3)),
    talk("B", [1, 13]),
    talk("left", range(1)),
    talk("right", range(7)),
    talk("next", range(11)),
    talk("short", [1, 2, 3]),
  ]);
  const read = ports.candidates;
  const sizes: number[] = [];
  ports.candidates = async (place, space, ids) => {
    sizes.push(ids?.length ?? Infinity);
    return read(place, space, ids);
  };
  for (const i of range(0, 500)) removed.add(String(i));
  const rows = await hits({ order: "newest", limit: 100 });
  expect(rows.map((r) => r.id)).toEqual(["next", "A", "B", "short"]);
  expect(rows[1]?.posts.map((p) => p.id)).toEqual(range(1, 16).map(String));
  expect(Math.max(...sizes)).toBeLessThanOrEqual(500);
  expect(await run({ limit: 101 })).toMatchObject({ ok: false, code: "invalid_query" });
});

Then("画像の採用枠が埋まれば次の本文取得は不要で、会話では条件外の末尾を取り込まない", async () => {
  const { ports, hits } = setup(
    range(1, 501).map((i) => ({ id: String(i), refs: [ref(i, "image", "a")] })),
  );
  const read = ports.candidates;
  ports.candidates = async (p, s, ids) => {
    if (ids?.includes("501")) throw Error("不要な後続ページの取得");
    return read(p, s, ids);
  };
  expect((await hits({ kind: "image", limit: 1 })).map((h) => h.id)).toEqual(["1"]);
  const talks = setup([
    talk("A", range(1)),
    ...range(0, 499).map((i) => talk(String(i), range(20 + i * 10))),
    talk("Z", range(2)),
  ]);
  expect((await talks.hits({ limit: 1 }))[0]?.posts.map((p) => p.id)).toEqual(
    range(1, 11).map(String),
  );
  expect(
    (await talks.hits({ limit: 1, condition: { type: "messageId", value: "1" } }))[0]?.posts.map(
      (p) => p.id,
    ),
  ).toEqual(range(1).map(String));
});
