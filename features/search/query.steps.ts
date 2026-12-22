import { expect } from "@playwright/test";
import * as search from "../../packages/search/src/index.js";
import { Given, Then, When } from "../fixtures.ts";

type ScenarioState = {
  posts: search.PostVersionsView[];
  places: search.SearchPlace[];
  results: Record<string, search.SearchResult<search.SearchCandidate>>;
  validations: Record<string, search.SearchValidationResult>;
};

const states = new WeakMap<object, ScenarioState>();

function init(key: object, posts: search.PostVersionsView[], places: search.SearchPlace[]) {
  const state: ScenarioState = { posts, places, results: {}, validations: {} };
  states.set(key, state);
  return state;
}

function current(key: object): ScenarioState {
  const state = states.get(key);
  if (state) return state;
  return init(key, [], []);
}

const placesAll: search.SearchPlace[] = [
  { guildId: "1", channelId: "11" },
  { guildId: "1", channelId: "12" },
];

Given("複数サーバーに編集や削除や添付の有無が異なる保存済み投稿がある", ({ search: key }) => {
  init(
    key,
    [
      {
        id: "1001",
        guildId: "1",
        channelId: "11",
        erased: false,
        versions: [
          {
            revision: 1,
            current: false,
            messageId: "1001",
            author: "alice",
            createdAt: "2026-05-01T09:00:00.000Z",
            edited: false,
            deleted: false,
            content: "学祭の企画書を下書き",
            files: [],
          },
          {
            revision: 2,
            current: true,
            messageId: "1001",
            author: "alice",
            createdAt: "2026-05-01T09:00:00.000Z",
            edited: true,
            deleted: false,
            content: "学祭の企画書を確定",
            files: [{ id: "501", name: "企画書.pdf", size: 2048 }],
          },
        ],
      },
      {
        id: "1002",
        guildId: "1",
        channelId: "12",
        erased: false,
        versions: [
          {
            revision: 1,
            current: true,
            messageId: "1002",
            author: "bob",
            createdAt: "2026-05-02T12:00:00.000Z",
            edited: false,
            deleted: true,
            content: "学祭の予算案を共有",
            files: [{ id: "502", name: "予算.png", size: 512 }],
          },
        ],
      },
      {
        id: "1003",
        guildId: "1",
        channelId: "11",
        erased: true,
      },
      {
        id: "1004",
        guildId: "2",
        channelId: "11",
        erased: false,
        versions: [
          {
            revision: 1,
            current: true,
            messageId: "1004",
            author: "alice",
            createdAt: "2026-05-01T09:00:00.000Z",
            edited: true,
            deleted: false,
            content: "学祭の企画書を確定",
            files: [{ id: "504", name: "企画書.pdf", size: 2048 }],
          },
        ],
      },
    ],
    placesAll,
  );
});

When(
  "日本語本文・投稿者・日時・添付・編集状態・削除状態・メッセージIDを論理演算で組み合わせて検索する",
  ({ search: key }) => {
    const state = current(key);
    const combined: search.SearchCondition = {
      type: "and",
      clauses: [
        { type: "text", value: "学祭" },
        {
          type: "or",
          clauses: [
            {
              type: "and",
              clauses: [
                { type: "author", value: "alice" },
                {
                  type: "createdAt",
                  from: "2026-05-01T00:00:00.000Z",
                  to: "2026-05-01T23:59:59.999Z",
                },
                { type: "hasAttachment", value: true },
                { type: "attachmentExtension", value: "PDF" },
                { type: "attachmentName", value: "企画書" },
                { type: "edited", value: true },
                { type: "deleted", value: false },
                { type: "messageId", value: "1001" },
              ],
            },
            {
              type: "and",
              clauses: [
                { type: "author", value: "bob" },
                { type: "deleted", value: true },
                { type: "not", clause: { type: "edited", value: true } },
              ],
            },
          ],
        },
        { type: "not", clause: { type: "attachmentExtension", value: "zip" } },
      ],
    };
    state.results.combined = search.matchPosts(state.posts, {
      places: state.places,
      condition: combined,
      includeHistory: false,
    });
    state.results.erasedDirect = search.matchPosts(state.posts, {
      places: state.places,
      condition: { type: "messageId", value: "1003" },
      includeHistory: true,
    });
    state.results.outOfScopeDirect = search.matchPosts(state.posts, {
      places: state.places,
      condition: { type: "messageId", value: "1004" },
      includeHistory: true,
    });
  },
);

Then(
  "範囲内で条件全体を満たす投稿だけが返り、管理者消去済みや範囲外の投稿は含まれない",
  ({ search: key }) => {
    const state = current(key);
    expect(state.results.combined).toEqual({
      status: "ok",
      items: [
        { id: "1001", guildId: "1", channelId: "11", matchedRevisions: [2] },
        { id: "1002", guildId: "1", channelId: "12", matchedRevisions: [1] },
      ],
      nextCursor: null,
    });
    expect(state.results.erasedDirect).toEqual({ status: "ok", items: [], nextCursor: null });
    expect(state.results.outOfScopeDirect).toEqual({ status: "ok", items: [], nextCursor: null });
  },
);

Given("初版と最新版の両方が一致する投稿と初版だけが一致する投稿がある", ({ search: key }) => {
  init(
    key,
    [
      {
        id: "2001",
        guildId: "1",
        channelId: "11",
        erased: false,
        versions: [
          {
            revision: 1,
            current: false,
            messageId: "2001",
            author: "alice",
            createdAt: "2026-05-01T10:00:00.000Z",
            edited: false,
            deleted: false,
            content: "図書館で集合",
            files: [],
          },
          {
            revision: 2,
            current: true,
            messageId: "2001",
            author: "alice",
            createdAt: "2026-05-01T10:00:00.000Z",
            edited: true,
            deleted: false,
            content: "図書館前で集合",
            files: [],
          },
        ],
      },
      {
        id: "2002",
        guildId: "1",
        channelId: "11",
        erased: false,
        versions: [
          {
            revision: 1,
            current: false,
            messageId: "2002",
            author: "bob",
            createdAt: "2026-05-01T11:00:00.000Z",
            edited: false,
            deleted: false,
            content: "図書館の鍵を借りる",
            files: [],
          },
          {
            revision: 2,
            current: true,
            messageId: "2002",
            author: "bob",
            createdAt: "2026-05-01T11:00:00.000Z",
            edited: true,
            deleted: false,
            content: "体育館の鍵を借りる",
            files: [],
          },
        ],
      },
    ],
    [{ guildId: "1", channelId: "11" }],
  );
});

When("通常検索と履歴検索で同じ条件をそれぞれ実行する", ({ search: key }) => {
  const state = current(key);
  const condition: search.SearchCondition = { type: "text", value: "図書館" };
  state.results.latest = search.matchPosts(state.posts, {
    places: state.places,
    condition,
    includeHistory: false,
  });
  state.results.history = search.matchPosts(state.posts, {
    places: state.places,
    condition,
    includeHistory: true,
  });
});

Then(
  "通常検索では最新版が一致する投稿だけが返り、履歴検索では過去の版で一致した投稿も含めて各投稿1件ずつ返る",
  ({ search: key }) => {
    const state = current(key);
    expect(state.results.latest).toEqual({
      status: "ok",
      items: [{ id: "2001", guildId: "1", channelId: "11", matchedRevisions: [2] }],
      nextCursor: null,
    });
    expect(state.results.history).toEqual({
      status: "ok",
      items: [
        { id: "2001", guildId: "1", channelId: "11", matchedRevisions: [1, 2] },
        { id: "2002", guildId: "1", channelId: "11", matchedRevisions: [1] },
      ],
      nextCursor: null,
    });
  },
);

Given("初版に本文と添付Aがあり最新版に別の本文と添付Bがある投稿がある", ({ search: key }) => {
  init(
    key,
    [
      {
        id: "3001",
        guildId: "1",
        channelId: "11",
        erased: false,
        versions: [
          {
            revision: 1,
            current: false,
            messageId: "3001",
            author: "alice",
            createdAt: "2026-05-01T09:00:00.000Z",
            edited: false,
            deleted: false,
            content: "図書館で集合",
            files: [{ id: "601", name: "地図.png", size: 100 }],
          },
          {
            revision: 2,
            current: true,
            messageId: "3001",
            author: "alice",
            createdAt: "2026-05-01T09:00:00.000Z",
            edited: true,
            deleted: false,
            content: "体育館で集合",
            files: [{ id: "602", name: "案内.pdf", size: 200 }],
          },
        ],
      },
    ],
    [{ guildId: "1", channelId: "11" }],
  );
});

When("履歴検索で初版の本文と最新版の添付BをANDで組み合わせて検索する", ({ search: key }) => {
  const state = current(key);
  state.results.crossVersionTextFile = search.matchPosts(state.posts, {
    places: state.places,
    condition: {
      type: "and",
      clauses: [
        { type: "text", value: "図書館" },
        { type: "attachmentName", value: "案内.pdf" },
      ],
    },
    includeHistory: true,
  });
  state.results.crossVersionFiles = search.matchPosts(state.posts, {
    places: state.places,
    condition: {
      type: "and",
      clauses: [
        { type: "attachmentExtension", value: "png" },
        { type: "attachmentExtension", value: "pdf" },
      ],
    },
    includeHistory: true,
  });
  state.results.sameVersionHit = search.matchPosts(state.posts, {
    places: state.places,
    condition: {
      type: "and",
      clauses: [
        { type: "text", value: "図書館" },
        { type: "attachmentName", value: "地図.png" },
      ],
    },
    includeHistory: true,
  });
});

Then("同じ版で条件全体を満たす記録がないため該当なしになる", ({ search: key }) => {
  const state = current(key);
  expect(state.results.crossVersionTextFile).toEqual({
    status: "ok",
    items: [],
    nextCursor: null,
  });
  expect(state.results.crossVersionFiles).toEqual({
    status: "ok",
    items: [],
    nextCursor: null,
  });
  expect(state.results.sameVersionHit).toEqual({
    status: "ok",
    items: [{ id: "3001", guildId: "1", channelId: "11", matchedRevisions: [1] }],
    nextCursor: null,
  });
});

Given("初版には含まれず最新版にだけ特定の語句と添付が加わった投稿がある", ({ search: key }) => {
  init(
    key,
    [
      {
        id: "4001",
        guildId: "1",
        channelId: "11",
        erased: false,
        versions: [
          {
            revision: 1,
            current: false,
            messageId: "4001",
            author: "alice",
            createdAt: "2026-05-01T09:00:00.000Z",
            edited: false,
            deleted: false,
            content: "学祭の予定を告知",
            files: [{ id: "701", name: "地図.png", size: 100 }],
          },
          {
            revision: 2,
            current: true,
            messageId: "4001",
            author: "alice",
            createdAt: "2026-05-01T09:00:00.000Z",
            edited: true,
            deleted: false,
            content: "学祭は中止です",
            files: [
              { id: "701", name: "地図.png", size: 100 },
              { id: "702", name: "中止連絡.pdf", size: 200 },
            ],
          },
        ],
      },
    ],
    [{ guildId: "1", channelId: "11" }],
  );
});

When("その語句を除く条件と添付拡張子を除く条件を通常検索と履歴検索で調べる", ({ search: key }) => {
  const state = current(key);
  const withoutCancel: search.SearchCondition = {
    type: "and",
    clauses: [
      { type: "text", value: "学祭" },
      { type: "not", clause: { type: "text", value: "中止" } },
    ],
  };
  const withoutPdf: search.SearchCondition = {
    type: "and",
    clauses: [
      { type: "attachmentExtension", value: "png" },
      { type: "not", clause: { type: "attachmentExtension", value: "pdf" } },
    ],
  };
  state.results.latestTextNot = search.matchPosts(state.posts, {
    places: state.places,
    condition: withoutCancel,
    includeHistory: false,
  });
  state.results.historyTextNot = search.matchPosts(state.posts, {
    places: state.places,
    condition: withoutCancel,
    includeHistory: true,
  });
  state.results.latestExtNot = search.matchPosts(state.posts, {
    places: state.places,
    condition: withoutPdf,
    includeHistory: false,
  });
  state.results.historyExtNot = search.matchPosts(state.posts, {
    places: state.places,
    condition: withoutPdf,
    includeHistory: true,
  });
});

Then(
  "通常検索では最新版が除外され、履歴検索では条件を満たす初版により投稿が一致する",
  ({ search: key }) => {
    const state = current(key);
    expect(state.results.latestTextNot).toEqual({ status: "ok", items: [], nextCursor: null });
    expect(state.results.historyTextNot).toEqual({
      status: "ok",
      items: [{ id: "4001", guildId: "1", channelId: "11", matchedRevisions: [1] }],
      nextCursor: null,
    });
    expect(state.results.latestExtNot).toEqual({ status: "ok", items: [], nextCursor: null });
    expect(state.results.historyExtNot).toEqual({
      status: "ok",
      items: [{ id: "4001", guildId: "1", channelId: "11", matchedRevisions: [1] }],
      nextCursor: null,
    });
  },
);

Given("複合拡張子や大文字小文字や二重拡張子の添付を持つ投稿がある", ({ search: key }) => {
  init(
    key,
    [
      {
        id: "5001",
        guildId: "1",
        channelId: "11",
        erased: false,
        versions: [
          {
            revision: 1,
            current: true,
            messageId: "5001",
            author: "alice",
            createdAt: "2026-05-01T09:00:00.000Z",
            edited: false,
            deleted: false,
            content: "配布物",
            files: [{ id: "801", name: "backup.TAR.gz ", size: 100 }],
          },
        ],
      },
      {
        id: "5002",
        guildId: "1",
        channelId: "11",
        erased: false,
        versions: [
          {
            revision: 1,
            current: true,
            messageId: "5002",
            author: "bob",
            createdAt: "2026-05-01T09:00:00.000Z",
            edited: false,
            deleted: false,
            content: "メモ",
            files: [{ id: "802", name: "memo.exe.txt", size: 50 }],
          },
        ],
      },
      {
        id: "5003",
        guildId: "1",
        channelId: "11",
        erased: false,
        versions: [
          {
            revision: 1,
            current: true,
            messageId: "5003",
            author: "carol",
            createdAt: "2026-05-01T09:00:00.000Z",
            edited: false,
            deleted: false,
            content: "名前だけ",
            files: [{ id: "803", name: "exe", size: 10 }],
          },
        ],
      },
    ],
    [{ guildId: "1", channelId: "11" }],
  );
});

When("複合拡張子と単一拡張子を指定してそれぞれ検索する", ({ search: key }) => {
  const state = current(key);
  for (const [name, ext] of [
    ["tarGz", "TAR.GZ"],
    ["gz", "gz"],
    ["exe", "exe"],
    ["txt", "TXT"],
  ] as const) {
    state.results[name] = search.matchPosts(state.posts, {
      places: state.places,
      condition: { type: "attachmentExtension", value: ext },
      includeHistory: false,
    });
  }
});

Then("大文字小文字を区別せず末尾の拡張子に一致する投稿だけが返る", ({ search: key }) => {
  const state = current(key);
  expect(state.results.tarGz).toEqual({
    status: "ok",
    items: [{ id: "5001", guildId: "1", channelId: "11", matchedRevisions: [1] }],
    nextCursor: null,
  });
  expect(state.results.gz).toEqual({
    status: "ok",
    items: [{ id: "5001", guildId: "1", channelId: "11", matchedRevisions: [1] }],
    nextCursor: null,
  });
  expect(state.results.exe).toEqual({ status: "ok", items: [], nextCursor: null });
  expect(state.results.txt).toEqual({
    status: "ok",
    items: [{ id: "5002", guildId: "1", channelId: "11", matchedRevisions: [1] }],
    nextCursor: null,
  });
});

When(
  "不正な条件と上限を超える過大な条件および負荷制限前の正規表現条件を検証する",
  ({ search: key }) => {
    const state = current(key);
    let deep: search.SearchCondition = { type: "text", value: "学祭" };
    for (let i = 0; i < 8; i++) deep = { type: "not", clause: deep };

    const tooMany: search.SearchCondition = {
      type: "and",
      clauses: Array.from({ length: 32 }, (_, i) => ({ type: "text", value: `語${i}` })),
    };

    const cases: Record<string, search.SearchCondition> = {
      emptyAnd: { type: "and", clauses: [] },
      blankText: { type: "text", value: "   " },
      badId: { type: "messageId", value: "0123" },
      reversedDate: {
        type: "createdAt",
        from: "2026-05-02T00:00:00.000Z",
        to: "2026-05-01T00:00:00.000Z",
      },
      leadingDotExt: { type: "attachmentExtension", value: ".png" },
      tooDeep: deep,
      tooMany,
      tooLong: { type: "text", value: "あ".repeat(201) },
      regex: { type: "regex", pattern: "学祭.*集合" },
    };
    for (const [name, condition] of Object.entries(cases)) {
      state.validations[name] = search.validateSearchCondition(condition);
      state.results[name] = search.matchPosts(state.posts, {
        places: placesAll,
        condition,
        includeHistory: false,
      });
    }
  },
);

Then("いずれも該当なしではなく理由コード付きのエラーとして拒否される", ({ search: key }) => {
  const state = current(key);
  const expectedCodes: Record<string, search.SearchValidationCode> = {
    emptyAnd: "empty_clauses",
    blankText: "empty_value",
    badId: "invalid_message_id",
    reversedDate: "invalid_date_range",
    leadingDotExt: "invalid_extension",
    tooDeep: "max_depth_exceeded",
    tooMany: "max_clauses_exceeded",
    tooLong: "value_too_long",
    regex: "unsupported_regex",
  };
  for (const [name, code] of Object.entries(expectedCodes)) {
    const validation = state.validations[name];
    expect(validation, name).toMatchObject({
      ok: false,
      issues: expect.arrayContaining([
        expect.objectContaining({ code, message: expect.stringMatching(/\S/) }),
      ]),
    });
    const outcome = state.results[name];
    expect(outcome, name).toMatchObject({
      status: "error",
      error: {
        kind: "invalid_query",
        issues: expect.arrayContaining([expect.objectContaining({ code })]),
      },
    });
  }
});

When("空の検索範囲で検索する", ({ search: key }) => {
  const state = current(key);
  state.results.emptyPlaces = search.matchPosts(state.posts, {
    places: [],
    condition: { type: "text", value: "学祭" },
    includeHistory: true,
  });
});

Then("該当なしになり全件検索へ広がらない", ({ search: key }) => {
  const state = current(key);
  expect(state.results.emptyPlaces).toEqual({ status: "ok", items: [], nextCursor: null });
});
