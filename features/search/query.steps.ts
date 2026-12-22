import { expect } from "@playwright/test";
import * as search from "../../packages/search/src/index.js";
import { Given, Then, When } from "../fixtures.ts";

// #81 合流後に @casru/search の SearchDocument へ統合する最小テスト型
type IndexedDoc =
  | { id: string; erased: true }
  | {
      id: string;
      guildId: string;
      channelId: string;
      author: string;
      createdAt: string;
      deletedAt: string | null;
      current: number;
      erased: false;
      versions: {
        revision: number;
        at: string;
        current: boolean;
        id: string;
        author: string;
        createdAt: string;
        edited: boolean;
        deleted: boolean;
        content: string;
        files: { id: string; name: string; size: number; extensions: string[] }[];
      }[];
    };

type State = {
  docs: IndexedDoc[];
  places: search.SearchPlace[];
  results: Record<string, search.MatchResult>;
  validations: Record<string, search.SearchValidationResult>;
};

const states = new WeakMap<object, State>();
const init = (key: object, docs: IndexedDoc[], places: search.SearchPlace[]) => {
  const s: State = { docs, places, results: {}, validations: {} };
  states.set(key, s);
  return s;
};
const stateOf = (key: object) => states.get(key) ?? init(key, [], []);
const run = (s: State, condition: search.SearchCondition, includeHistory = false) =>
  search.matchPosts(s.docs, { places: s.places, condition, includeHistory });
const hits = (...ids: [string, string, string][]) => ({
  ok: true,
  hits: ids.map(([id, guildId, channelId]) => ({ id, guildId, channelId })),
});

function extensionsOf(name: string) {
  const lower = name.toLowerCase().trimEnd();
  const out: string[] = [];
  for (let i = lower.indexOf("."); i !== -1; i = lower.indexOf(".", i + 1)) {
    const ext = lower.slice(i + 1);
    if (ext) out.push(ext);
  }
  return out;
}

function doc(
  id: string,
  versions: { content: string; files?: string[] }[],
  opts: Partial<Record<"guildId" | "channelId" | "author" | "createdAt", string>> & {
    edited?: boolean;
    deleted?: boolean;
  } = {},
): IndexedDoc {
  const guildId = opts.guildId ?? "1";
  const channelId = opts.channelId ?? "11";
  const author = opts.author ?? "alice";
  const createdAt = opts.createdAt ?? "2026-05-01T09:00:00.000Z";
  const edited = opts.edited ?? versions.length > 1;
  const deleted = opts.deleted ?? false;
  return {
    id,
    guildId,
    channelId,
    author,
    createdAt,
    deletedAt: deleted ? "2026-05-02T00:00:00.000Z" : null,
    current: versions.length,
    erased: false,
    versions: versions.map((v, i) => ({
      revision: i + 1,
      at: createdAt,
      current: i + 1 === versions.length,
      id,
      author,
      createdAt,
      edited,
      deleted,
      content: v.content,
      files: (v.files ?? []).map((name, j) => ({
        id: `${id}${i}${j}`,
        name,
        size: 100,
        extensions: extensionsOf(name),
      })),
    })),
  };
}

const defaultPlaces = [
  { guildId: "1", channelId: "11" },
  { guildId: "1", channelId: "12" },
];

Given("複数サーバーに編集や削除や添付の有無が異なる保存済み投稿がある", ({ search: key }) => {
  init(
    key,
    [
      doc("1001", [
        { content: "学祭の企画書を下書き" },
        { content: "学祭の企画書を確定", files: ["企画書.pdf"] },
      ]),
      doc("1002", [{ content: "学祭の予算案を共有", files: ["予算.png"] }], {
        channelId: "12",
        author: "bob",
        createdAt: "2026-05-02T12:00:00.000Z",
        deleted: true,
      }),
      { id: "1003", erased: true },
      doc("1004", [{ content: "学祭の企画書を確定", files: ["企画書.pdf"] }], {
        guildId: "2",
        edited: true,
      }),
    ],
    defaultPlaces,
  );
});

When(
  "日本語本文・投稿者・日時・添付・編集状態・削除状態・メッセージIDを論理演算で組み合わせて検索する",
  ({ search: key }) => {
    const s = stateOf(key);
    s.results.combined = run(s, {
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
    });
    s.results.erased = run(s, { type: "messageId", value: "1003" }, true);
    s.results.outside = run(s, { type: "messageId", value: "1004" }, true);
  },
);

Then(
  "範囲内で条件全体を満たす投稿だけが返り、管理者消去済みや範囲外の投稿は含まれない",
  ({ search: key }) => {
    const s = stateOf(key);
    expect(s.results.combined).toEqual(hits(["1001", "1", "11"], ["1002", "1", "12"]));
    expect(s.results.erased).toEqual(hits());
    expect(s.results.outside).toEqual(hits());
  },
);

Given("初版と最新版の両方が一致する投稿と初版だけが一致する投稿がある", ({ search: key }) => {
  init(
    key,
    [
      doc("2001", [{ content: "図書館で集合" }, { content: "図書館前で集合" }]),
      doc("2002", [{ content: "図書館の鍵を借りる" }, { content: "体育館の鍵を借りる" }]),
    ],
    [{ guildId: "1", channelId: "11" }],
  );
});

When("通常検索と履歴検索で同じ条件をそれぞれ実行する", ({ search: key }) => {
  const s = stateOf(key);
  const condition: search.SearchCondition = { type: "text", value: "図書館" };
  s.results.latest = run(s, condition, false);
  s.results.history = run(s, condition, true);
});

Then(
  "通常検索では最新版が一致する投稿だけが返り、履歴検索では過去の版で一致した投稿も含めて各投稿1件ずつ返る",
  ({ search: key }) => {
    const s = stateOf(key);
    expect(s.results.latest).toEqual(hits(["2001", "1", "11"]));
    expect(s.results.history).toEqual(hits(["2001", "1", "11"], ["2002", "1", "11"]));
  },
);

Given(
  "初版と最新版で本文と添付が入れ替わった投稿と、最新版にだけ語句と添付が加わった投稿がある",
  ({ search: key }) => {
    init(
      key,
      [
        doc("3001", [
          { content: "図書館で集合", files: ["地図.png"] },
          { content: "体育館で集合", files: ["案内.pdf"] },
        ]),
        doc("4001", [
          { content: "学祭の予定を告知", files: ["地図.png"] },
          { content: "学祭は中止です", files: ["地図.png", "中止連絡.pdf"] },
        ]),
      ],
      [{ guildId: "1", channelId: "11" }],
    );
  },
);

When(
  "履歴検索で別々の版の本文と添付を組み合わせ、否定条件を通常検索と履歴検索で調べる",
  ({ search: key }) => {
    const s = stateOf(key);
    const pair = (file: string): search.SearchCondition => ({
      type: "and",
      clauses: [
        { type: "text", value: "図書館" },
        { type: "attachmentName", value: file },
      ],
    });
    const without = (clause: search.SearchCondition): search.SearchCondition => ({
      type: "and",
      clauses: [
        { type: "text", value: "学祭" },
        { type: "not", clause },
      ],
    });
    s.results.cross = run(s, pair("案内.pdf"), true);
    s.results.same = run(s, pair("地図.png"), true);
    s.results.latestNotText = run(s, without({ type: "text", value: "中止" }), false);
    s.results.historyNotText = run(s, without({ type: "text", value: "中止" }), true);
    s.results.latestNotPdf = run(s, without({ type: "attachmentExtension", value: "pdf" }), false);
    s.results.historyNotPdf = run(s, without({ type: "attachmentExtension", value: "pdf" }), true);
  },
);

Then(
  "版をまたぐ組み合わせは該当なしになり、否定条件は通常検索で除外され履歴検索で初版により一致する",
  ({ search: key }) => {
    const s = stateOf(key);
    expect(s.results.cross).toEqual(hits());
    expect(s.results.same).toEqual(hits(["3001", "1", "11"]));
    expect(s.results.latestNotText).toEqual(hits());
    expect(s.results.historyNotText).toEqual(hits(["4001", "1", "11"]));
    expect(s.results.latestNotPdf).toEqual(hits());
    expect(s.results.historyNotPdf).toEqual(hits(["4001", "1", "11"]));
  },
);

Given("複合拡張子や大文字小文字や二重拡張子の添付を持つ投稿がある", ({ search: key }) => {
  init(
    key,
    [
      doc("5001", [{ content: "配布物", files: ["backup.TAR.gz "] }]),
      doc("5002", [{ content: "メモ", files: ["memo.exe.txt"] }]),
      doc("5003", [{ content: "拡張子なし", files: ["exe"] }]),
    ],
    [{ guildId: "1", channelId: "11" }],
  );
});

When("複合拡張子と単一拡張子を指定してそれぞれ検索する", ({ search: key }) => {
  const s = stateOf(key);
  for (const ext of ["TAR.GZ", "gz", "exe", "TXT"])
    s.results[ext] = run(s, { type: "attachmentExtension", value: ext });
});

Then("大文字小文字を区別せず末尾の拡張子に一致する投稿だけが返る", ({ search: key }) => {
  const s = stateOf(key);
  expect(s.results["TAR.GZ"]).toEqual(hits(["5001", "1", "11"]));
  expect(s.results.gz).toEqual(hits(["5001", "1", "11"]));
  expect(s.results.exe).toEqual(hits());
  expect(s.results.TXT).toEqual(hits(["5002", "1", "11"]));
});

When("不正な条件と上限を超える過大な条件を検証する", ({ search: key }) => {
  const s = stateOf(key);
  let deep: search.SearchCondition = { type: "text", value: "学祭" };
  for (let i = 0; i < 8; i++) deep = { type: "not", clause: deep };
  const cases: [string, search.SearchCondition][] = [
    ["empty_clauses", { type: "and", clauses: [] }],
    ["empty_value", { type: "text", value: "   " }],
    ["invalid_message_id", { type: "messageId", value: "0123" }],
    [
      "invalid_date_range",
      { type: "createdAt", from: "2026-05-02T00:00:00.000Z", to: "2026-05-01T00:00:00.000Z" },
    ],
    ["invalid_extension", { type: "attachmentExtension", value: ".png" }],
    ["max_depth_exceeded", deep],
    [
      "max_nodes_exceeded",
      {
        type: "and",
        clauses: Array.from({ length: 32 }, (_, i) => ({ type: "text", value: `語${i}` })),
      },
    ],
    ["value_too_long", { type: "text", value: "あ".repeat(201) }],
  ];
  for (const [code, condition] of cases) {
    s.validations[code] = search.validateSearchCondition(condition);
    s.results[code] = search.matchPosts(s.docs, {
      places: defaultPlaces,
      condition,
      includeHistory: false,
    });
  }
});

Then("いずれも該当なしではなく理由コード付きのエラーとして拒否される", ({ search: key }) => {
  const s = stateOf(key);
  for (const code of Object.keys(s.validations)) {
    const issue = expect.objectContaining({ code, message: expect.stringMatching(/\S/) });
    expect(s.validations[code], code).toMatchObject({ ok: false, issues: [issue] });
    expect(s.results[code], code).toMatchObject({ ok: false, issues: [issue] });
  }
});

When("空の検索範囲で検索する", ({ search: key }) => {
  const s = stateOf(key);
  s.results.empty = search.matchPosts(s.docs, {
    places: [],
    condition: { type: "text", value: "学祭" },
    includeHistory: true,
  });
});

Then("該当なしになり全件検索へ広がらない", ({ search: key }) => {
  expect(stateOf(key).results.empty).toEqual(hits());
});
