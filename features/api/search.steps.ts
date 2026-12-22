import { expect } from "@playwright/test";
import { buildApp } from "../../apps/api/src/app.js";
import type * as search from "../../packages/search/src/index.js";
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
const route = { method: "POST", url: "/api/search" } as const;
const text = { type: "text", value: "学祭" };
const payload = { scope: { selection: [{ guildId: "1", nodeId: "11" }] }, condition: text };

async function send(state: State, body: unknown, outcome: unknown) {
  const app = await asAdministrator({
    searchPosts: async (...args: unknown[]) => {
      state.calls.push(args);
      return outcome;
    },
  });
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
