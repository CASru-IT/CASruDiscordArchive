import { expect } from "@playwright/test";
import { buildApp } from "../../apps/api/src/app.js";
import * as search from "../../packages/search/src/index.js";
import { Then, When } from "../fixtures.ts";
import { adminRequest, asAdministrator } from "./administrator.ts";

type Reply = { status: number; body: unknown };
type State = { replies: Reply[]; calls: unknown[][] };
const states = new WeakMap<object, State>();
const stateOf = (key: object) => {
  const state = states.get(key) ?? { replies: [], calls: [] };
  states.set(key, state);
  return state;
};
const route = {
  method: "POST",
  headers: { ...adminRequest.headers, "x-casru-content": "1" },
  url: "/api/search",
} as const;
const text = { type: "text", value: "学祭" };
const payload = { scope: { selection: [{ guildId: "1", nodeId: "11" }] }, condition: text };

async function send(
  state: State,
  body: unknown,
  outcome: unknown,
  searchPosts = async (...args: unknown[]) => {
    state.calls.push(args);
    return outcome;
  },
) {
  const app = await asAdministrator({ searchPosts });
  try {
    const reply = await app.inject({ ...adminRequest, ...route, payload: body as object });
    state.replies.push({ status: reply.statusCode, body: reply.json() });
  } finally {
    await app.close();
  }
}

When("未ログインの検索と、変更用ヘッダーのない検索を送る", async ({ search: key }) => {
  const state = stateOf(key);
  const app = await buildApp({
    searchPosts: async (...args: unknown[]) => {
      state.calls.push(args);
    },
  } as unknown as Parameters<typeof buildApp>[0]);
  try {
    // The guard also answers unknown routes, so the route itself has to exist.
    expect(app.hasRoute(route)).toBe(true);
    const { host } = adminRequest.headers;
    for (const headers of [adminRequest.headers, { host }]) {
      const reply = await app.inject({ ...route, headers, payload });
      state.replies.push({ status: reply.statusCode, body: reply.json() });
    }
  } finally {
    await app.close();
  }
});
Then("それぞれ401と403で断り、検索を実行しない", ({ search: key }) => {
  const { replies, calls } = stateOf(key);
  expect(replies).toEqual([
    { status: 401, body: { ok: false } },
    { status: 403, body: { ok: false } },
  ]);
  expect(calls).toEqual([]);
});

const scope = {
  selection: Array.from({ length: 300 }, (_, i) => ({ guildId: "1", nodeId: String(1000 + i) })),
  includeThreads: false,
};
const condition = {
  type: "and",
  clauses: [text, { type: "not", clause: { type: "attachmentExtension", value: "pdf" } }],
};
const post = {
  id: "1000000000000000001",
  guildId: "1",
  channelId: "11",
  author: "合成",
  content: "学祭の写真",
  deletedAt: null,
  edited: true,
};
When("管理者が300か所の階層と履歴を含む条件で検索の続きを依頼する", async ({ search: key }) => {
  const createdAt = new Date("2026-05-01T09:00:00.000Z");
  await send(
    stateOf(key),
    { scope, condition, includeHistory: true, cursor: "synthetic-cursor" },
    { ok: true, hits: [{ ...post, createdAt }], nextCursor: "next-cursor", indexPending: true },
  );
});
Then("依頼した範囲と条件と続きの位置がそのまま検索に渡る", ({ search: key }) => {
  expect(stateOf(key).calls).toEqual([
    [{ scope, condition, includeHistory: true }, "synthetic-cursor"],
  ]);
});
Then(
  "投稿の場所・投稿者・本文・日時・状態と、続きの位置と反映待ちの有無が返る",
  ({ search: key }) => {
    expect(stateOf(key).replies).toEqual([
      {
        status: 200,
        body: {
          ok: true,
          hits: [{ ...post, createdAt: "2026-05-01T09:00:00.000Z" }],
          nextCursor: "next-cursor",
          indexPending: true,
        },
      },
    ]);
  },
);

const empty = { ok: true as const, hits: [], nextCursor: null };
const issue = {
  code: "empty_clauses",
  path: "$",
  message: "条件を1つ以上指定してください",
} as const;
const outcomes: Record<string, search.SearchPage | search.SearchFailure> = {
  該当なし: { ...empty, indexPending: false },
  反映待ち: { ...empty, indexPending: true },
  条件が不正: { ok: false, code: "invalid_condition", issues: [issue] },
  語句が長い: {
    ok: false,
    code: "invalid_condition",
    issues: [
      { code: "max_total_text_exceeded", path: "condition", message: "語句が合計で長すぎます" },
    ],
  },
  範囲が空: { ok: false, code: "invalid_scope", reason: "empty", unknown: [] },
  不明な場所: {
    ok: false,
    code: "invalid_scope",
    reason: "unknown",
    unknown: [{ guildId: "1", nodeId: "99" }],
  },
  続きが無効: { ok: false, code: "invalid_cursor" },
  期限切れ: { ok: false, code: "expired" },
  障害: { ok: false, code: "unavailable" },
  時間切れ: { ok: false, code: "timeout" },
};
// The search itself judges conditions and scopes, so that the reply can say what is wrong.
const bodies: Record<string, unknown> = {
  条件が不正: { ...payload, condition: { type: "and", clauses: [] } },
  語句が長い: {
    ...payload,
    condition: {
      type: "or",
      clauses: Array.from({ length: 5 }, () => ({ type: "text", value: "鬱".repeat(200) })),
    },
  },
  範囲が空: { ...payload, scope: { selection: [] } },
};
When("管理者の検索が「{word}」で終わる", async ({ search: key }, name: string) => {
  const outcome = outcomes[name];
  if (!outcome) throw Error(`不明な結果: ${name}`);
  await send(stateOf(key), bodies[name] ?? payload, outcome);
});
Then("{int}の応答で「{word}」と分かる", ({ search: key }, status: number, name: string) => {
  const { replies, calls } = stateOf(key);
  expect(replies).toEqual([{ status, body: outcomes[name] }]);
  expect(calls).toHaveLength(1);
});

When(
  /^正本の(階層|投稿|反映待ちの有無)を読めない間に管理者が検索する$/,
  async ({ search: key }, target: string) => {
    const read = async <T>(name: string, value: T) => {
      if (name === target) throw Error("postgres://archive:synthetic@db に接続できません");
      return value;
    };
    const node = { id: "11", name: "雑談", kind: "channel" as const, parentId: null };
    const nodes = [{ ...node, rule: "inherit" as const, accessible: true }];
    // The real search runs behind the route: only its archive is broken.
    const service = search.createSearch({
      guilds: () => read("階層", [{ id: "1", name: "合成", enabledSince: null, nodes }]),
      pending: () => read("反映待ちの有無", false),
      posts: () => read("投稿", []),
      index: {
        open: async () => "snapshot",
        read: async () => ({ snapshot: "snapshot", candidates: [{ id: "9", position: [1, "9"] }] }),
        close: async () => {},
      },
    });
    await send(stateOf(key), payload, undefined, (criteria, cursor) =>
      service.page(criteria as search.SearchCriteria, cursor as string | null),
    );
  },
);
Then("503の応答で「障害」とだけ分かり、内部の情報は含まれない", ({ search: key }) => {
  expect(stateOf(key).replies).toEqual([{ status: 503, body: { ok: false, code: "unavailable" } }]);
});

When("管理者が大きな検索依頼にnullの続き位置を添えて送る", async ({ search: key }) => {
  await send(
    stateOf(key),
    {
      ...payload,
      condition: { type: "text", value: "学祭" },
      scope: {
        selection: Array.from({ length: 8000 }, (_, i) => ({
          guildId: String(BigInt(i) + 100000000000000000n),
          nodeId: null,
        })),
      },
      cursor: null,
    },
    { ok: true, hits: [], nextCursor: null, indexPending: false },
  );
});
Then("依頼とnullの続き位置が検索に渡り200が返る", ({ search: key }) => {
  const state = stateOf(key);
  expect(state.calls).toHaveLength(1);
  expect(state.calls[0]?.[1]).toBeNull();
  expect(state.replies[0]?.status).toBe(200);
});

When("管理者が1MiB境界前後の選択範囲を送る", async ({ search: key }) => {
  const state = stateOf(key);
  const app = await asAdministrator({
    searchPosts: async (...args: unknown[]) => {
      state.calls.push(args);
      return { ok: true, hits: [], nextCursor: null, indexPending: false };
    },
  });
  try {
    const body = JSON.stringify({
      scope: {
        selection: Array.from({ length: 8000 }, (_, i) => ({
          guildId: String(BigInt(i) + 100000000000000000n),
          nodeId: null,
        })),
      },
      condition: text,
      cursor: null,
    });
    expect(Buffer.byteLength(body)).toBeGreaterThan(131072);
    for (const size of [1048575, 1048576, 1048577]) {
      const reply = await app.inject({
        ...adminRequest,
        ...route,
        headers: { ...adminRequest.headers, "content-type": "application/json" },
        payload: body + " ".repeat(size - Buffer.byteLength(body)),
      });
      state.replies.push({ status: reply.statusCode, body: reply.json() });
    }
  } finally {
    await app.close();
  }
});
Then("境界以下は検索され、超過分は413で断られる", ({ search: key }) => {
  const state = stateOf(key);
  expect(state.replies.map((reply) => reply.status)).toEqual([200, 200, 413]);
  expect(state.calls).toHaveLength(2);
});
