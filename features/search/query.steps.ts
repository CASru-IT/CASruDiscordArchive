import { expect } from "@playwright/test";
import * as search from "../../packages/search/src/index.js";
import { Given, Then, When } from "../fixtures.ts";

type State = {
  docs: search.SearchDocument[];
  places: search.SearchPlace[];
  results: Record<string, search.MatchResult>;
  validations: Record<string, search.SearchValidationResult>;
};

const states = new WeakMap<object, State>();
const init = (key: object, docs: search.SearchDocument[], places: search.SearchPlace[]) => {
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

function doc(
  id: string,
  versions: { content: string; files?: string[] }[],
  opts: Partial<Record<"guildId" | "channelId" | "author" | "createdAt", string>> & {
    edited?: boolean;
    deleted?: boolean;
  } = {},
): search.SearchDocument {
  const createdAt = new Date(opts.createdAt ?? "2026-05-01T09:00:00.000Z");
  const at = opts.edited ? new Date("2026-05-03T00:00:00.000Z") : createdAt;
  return search.project({
    id,
    guildId: opts.guildId ?? "1",
    channelId: opts.channelId ?? "11",
    author: opts.author ?? "alice",
    createdAt,
    deletedAt: opts.deleted ? new Date("2026-05-02T00:00:00.000Z") : null,
    current: versions.length,
    versions: versions.map(({ content, files = [] }, i) => ({
      revision: i + 1,
      at,
      content,
      files: files.map((name, j) => ({ id: `${id}${i}${j}`, name, size: 100 })),
    })),
  });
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
    [
      "max_total_text_exceeded",
      {
        type: "or",
        clauses: Array.from({ length: 31 }, () => ({ type: "text", value: "鬱".repeat(200) })),
      },
    ],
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

When("正規表現と添付を組み合わせて通常検索と履歴検索を実行する", ({ search: key }) => {
  const s = stateOf(key);
  const pair = (file: string) =>
    ({
      type: "and",
      clauses: [
        { type: "regex", value: "図書館.*集合" },
        { type: "attachmentName", value: file },
      ],
    }) as unknown as search.SearchCondition;
  s.results.regexLatest = run(s, pair("地図.png"));
  s.results.regexHistory = run(s, pair("地図.png"), true);
  s.results.regexCross = run(s, pair("案内.pdf"), true);
});

Then("同じ版の条件だけが一致し履歴の一致は投稿ごとに1件返る", ({ search: key }) => {
  const s = stateOf(key);
  expect(s.results.regexLatest).toEqual(hits());
  expect(s.results.regexHistory).toEqual(hits(["3001", "1", "11"]));
  expect(s.results.regexCross).toEqual(hits());
});

When("正規表現の構文不正と長さと個数の超過を検証する", ({ search: key }) => {
  const s = stateOf(key);
  const regex = (value: string) => ({ type: "regex", value }) as unknown as search.SearchCondition;
  s.validations.invalid_regex = search.validateSearchCondition(regex("["));
  s.validations.regex_too_long = search.validateSearchCondition(regex("あ".repeat(129)));
  s.validations.too_many_regex = search.validateSearchCondition({
    type: "and",
    clauses: [regex("a"), regex("b")],
  });
});

Then("正規表現の拒否理由がそれぞれ返る", ({ search: key }) => {
  const s = stateOf(key);
  for (const code of ["invalid_regex", "regex_too_long", "too_many_regex"]) {
    expect(s.validations[code], code).toMatchObject({
      ok: false,
      issues: [expect.objectContaining({ code })],
    });
  }
});

When("正規表現の複雑さの上限と上限超過を検証する", ({ search: key }) => {
  const s = stateOf(key);
  const regex = (value: string) => ({ type: "regex", value }) as unknown as search.SearchCondition;
  s.validations.complexBoundary = search.validateSearchCondition(regex("a......b"));
  s.validations.complexOver = search.validateSearchCondition(regex("a.......b"));
});

Then("上限は受け付けられ超過は複雑さの理由で拒否される", ({ search: key }) => {
  const s = stateOf(key);
  expect(s.validations.complexBoundary).toMatchObject({ ok: true });
  expect(s.validations.complexOver).toMatchObject({
    ok: false,
    issues: [expect.objectContaining({ code: "regex_too_complex" })],
  });
});

When(/^空文字に一致する「\(a\?\)\{257\}」の構造上限を検証する$/, ({ search: key }) => {
  stateOf(key).validations.structureOver = search.validateSearchCondition({
    type: "regex",
    value: "(a?){257}",
  });
});

Then("展開前の位置上限超過を複雑さの理由で拒否する", ({ search: key }) => {
  expect(stateOf(key).validations.structureOver).toMatchObject({
    ok: false,
    issues: [expect.objectContaining({ code: "regex_too_complex" })],
  });
});

When("許容構文と未対応構文を検証する", ({ search: key }) => {
  const s = stateOf(key);
  const regex = (value: string) => ({ type: "regex", value }) as unknown as search.SearchCondition;
  s.validations.allowedSyntax = search.validateSearchCondition(regex(String.raw`^a\d{1,2}$`));
  s.validations.unsupportedSyntax = search.validateSearchCondition(regex("a^b"));
});

Then("許容構文は受け付けられ未対応構文は理由付きで拒否される", ({ search: key }) => {
  const s = stateOf(key);
  expect(s.validations.allowedSyntax).toMatchObject({ ok: true });
  expect(s.validations.unsupportedSyntax).toMatchObject({
    ok: false,
    issues: [expect.objectContaining({ code: "unsupported_regex" })],
  });
});

Given("長い本文の末尾に印がある複数の版、空本文、管理消去済みの投稿がある", ({ search: key }) => {
  const long = "a".repeat(17000) + "末尾印";
  init(
    key,
    [
      doc("201", [
        { content: long, files: ["same.pdf"] },
        { content: long, files: ["same.pdf"] },
      ]),
      doc("202", [
        { content: long, files: ["old.pdf"] },
        { content: "別の本文", files: ["new.pdf"] },
      ]),
      doc("203", [{ content: "" }]),
      { id: "204", erased: true },
    ],
    [{ guildId: "1", channelId: "11" }],
  );
});

When("末尾の正規表現と否定や添付を通常検索と履歴検索で調べる", ({ search: key }) => {
  const s = stateOf(key);
  const tail = { type: "regex", value: "末尾印$" } as unknown as search.SearchCondition;
  const empty = { type: "regex", value: "^$" } as unknown as search.SearchCondition;
  const pair = (name: string): search.SearchCondition => ({
    type: "and",
    clauses: [tail, { type: "attachmentName", value: name }],
  });
  s.results.tailLatest = run(s, tail);
  s.results.tailHistory = run(s, tail, true);
  s.results.notLatest = run(s, { type: "not", clause: tail });
  s.results.notHistory = run(s, { type: "not", clause: tail }, true);
  s.results.empty = run(s, empty, true);
  s.results.or = run(s, { type: "or", clauses: [tail, { type: "text", value: "別の本文" }] }, true);
  s.results.same = run(s, pair("old.pdf"), true);
  s.results.cross = run(s, pair("new.pdf"), true);
});

Then("本文全体を同じ版で照合し管理消去済みを除き投稿ごとに1件返る", ({ search: key }) => {
  const s = stateOf(key);
  const h = (...ids: string[]) =>
    hits(...ids.map((id): [string, string, string] => [id, "1", "11"]));
  expect(s.results.tailLatest).toEqual(h("201"));
  expect(s.results.tailHistory).toEqual(h("201", "202"));
  expect(s.results.notLatest).toEqual(h("202", "203"));
  expect(s.results.notHistory).toEqual(h("202", "203"));
  expect(s.results.empty).toEqual(h("203"));
  expect(s.results.or).toEqual(h("201", "202"));
  expect(s.results.same).toEqual(h("202"));
  expect(s.results.cross).toEqual(h());
});

Given("保存済み投稿に130版あり130版目だけが語句に一致する", ({ search: key }) => {
  init(
    key,
    [
      doc(
        "1300",
        Array.from({ length: 130 }, (_, index) => ({
          content: index === 129 ? "図書館で集合 regex印" : "別の語 regex印",
        })),
      ),
    ],
    defaultPlaces,
  );
});
When("正規表現と語句で編集履歴を検索する", ({ search: key }) => {
  const s = stateOf(key);
  s.results.manyVersions = run(
    s,
    {
      type: "and",
      clauses: [
        { type: "regex", value: "regex印" },
        { type: "text", value: "図書館で集合" },
      ],
    },
    true,
  );
});
Then("130版目の一致を投稿1件として返す", ({ search: key }) => {
  expect(stateOf(key).results.manyVersions).toEqual(hits(["1300", "1", "11"]));
});
Given("Unicodeを含む保存済み投稿がある", ({ search: key }) => {
  init(key, [doc("1400", [{ content: "合成😀" }])], defaultPlaces);
});
When("すべてのUnicodeを除く文字クラスで検索する", ({ search: key }) => {
  const s = stateOf(key);
  s.results.emptyUnicode = run(s, { type: "regex", value: `[^\u0000-\u{10ffff}]` });
});
Then("候補があっても正本では一致しない", ({ search: key }) => {
  expect(stateOf(key).results.emptyUnicode).toEqual(hits());
});

When("正規表現のプラスを12層に入れ子にする", ({ search: key }) => {
  const value = `${"(".repeat(12)}a${")+".repeat(12)}`;
  stateOf(key).validations.nfaOver = search.validateSearchCondition({ type: "regex", value });
});
Then("NFA構築量の超過を複雑さの理由で拒否する", ({ search: key }) => {
  expect(stateOf(key).validations.nfaOver).toMatchObject({
    ok: false,
    issues: [expect.objectContaining({ code: "regex_too_complex" })],
  });
});

When("グループ化後だけNFAの構築上限内となる選択式を検証する", ({ search: key }) => {
  const value = "((((((((a)+)+)+)+)+)+)+)+|((((((((a{0})+)+)+)+)+)+)+)+a{124}";
  stateOf(key).validations.originalNfaOver = search.validateSearchCondition({
    type: "regex",
    value,
  });
});
Then("グループ化前の構築量も調べ複雑さの理由で拒否する", ({ search: key }) => {
  expect(stateOf(key).validations.originalNfaOver).toMatchObject({
    ok: false,
    issues: [expect.objectContaining({ code: "regex_too_complex" })],
  });
});
