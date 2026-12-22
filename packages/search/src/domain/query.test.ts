import { describe, expect, it } from "vitest";
import * as search from "../index.js";

const places: search.SearchPlace[] = [{ guildId: "1", channelId: "11" }];
const run = (
  docs: search.SearchDocument[],
  condition: search.SearchCondition,
  includeHistory = false,
) => search.matchPosts(docs, { places, condition, includeHistory });
function ids(result: search.MatchResult) {
  if (!result.ok) throw Error(JSON.stringify(result.issues));
  return result.hits.map((h) => h.id);
}

function post(
  id: string,
  versions: { content: string; files?: { name: string; extensions: string[] }[] }[],
  createdAt = "2026-05-01T00:00:00.000Z",
): search.SearchDocument {
  const edited = versions.length > 1;
  return {
    id,
    guildId: "1",
    channelId: "11",
    author: "alice",
    createdAt,
    deletedAt: null,
    current: versions.length,
    erased: false,
    versions: versions.map((v, i) => ({
      revision: i + 1,
      at: createdAt,
      current: i + 1 === versions.length,
      id,
      author: "alice",
      createdAt,
      edited,
      deleted: false,
      content: v.content,
      files: (v.files ?? []).map((f, j) => ({ id: `${id}${i}${j}`, size: 10, ...f })),
    })),
  };
}

function nestNot(depth: number): search.SearchCondition {
  let node: search.SearchCondition = { type: "text", value: "学祭" };
  for (let i = 1; i < depth; i++) node = { type: "not", clause: node };
  return node;
}

describe("検索条件 AST の検証と境界", () => {
  it("有効な条件の文字列と拡張子を正規化する", () => {
    expect(
      search.validateSearchCondition({
        type: "and",
        clauses: [
          { type: "text", value: "  図書館で集合  " },
          { type: "author", value: "  alice  " },
          { type: "attachmentName", value: "  地図.png  " },
          { type: "attachmentExtension", value: "TAR.GZ" },
          {
            type: "createdAt",
            from: "2026-05-01T09:00:00+09:00",
            to: "2026-05-01T00:00:00.000Z",
          },
          { type: "messageId", value: "9007199254740993" },
        ],
      }),
    ).toEqual({
      ok: true,
      condition: {
        type: "and",
        clauses: [
          { type: "text", value: "図書館で集合" },
          { type: "author", value: "alice" },
          { type: "attachmentName", value: "地図.png" },
          { type: "attachmentExtension", value: "tar.gz" },
          {
            type: "createdAt",
            from: "2026-05-01T09:00:00+09:00",
            to: "2026-05-01T00:00:00.000Z",
          },
          { type: "messageId", value: "9007199254740993" },
        ],
      },
    });
  });

  it("深さ・総ノード数・文字数の上限ちょうどを許可し、超過を理由付きで拒否する", () => {
    expect(search.SEARCH_LIMITS).toEqual({
      maxDepth: 8,
      maxNodes: 32,
      maxTextLength: 200,
      maxTotalTextLength: 800,
      maxAuthorLength: 100,
      maxExtensionLength: 50,
    });
    expect(search.validateSearchCondition(nestNot(8)).ok).toBe(true);
    expect(search.validateSearchCondition(nestNot(9))).toMatchObject({
      ok: false,
      issues: [expect.objectContaining({ code: "max_depth_exceeded" })],
    });
    const leaves = (n: number): search.SearchCondition => ({
      type: "or",
      clauses: Array.from({ length: n }, (_, i) => ({ type: "text", value: `語${i}` })),
    });
    expect(search.validateSearchCondition(leaves(31)).ok).toBe(true);
    expect(search.validateSearchCondition(leaves(32))).toMatchObject({
      ok: false,
      issues: [expect.objectContaining({ code: "max_nodes_exceeded" })],
    });
    for (const [type, limit] of [
      ["text", 200],
      ["attachmentName", 200],
      ["author", 100],
      ["attachmentExtension", 50],
    ] as const) {
      expect(search.validateSearchCondition({ type, value: "a".repeat(limit) }).ok).toBe(true);
      expect(search.validateSearchCondition({ type, value: "a".repeat(limit + 1) })).toMatchObject({
        ok: false,
        issues: [expect.objectContaining({ code: "value_too_long" })],
      });
    }
  });

  it("本文と添付名の合計文字数は上限ちょうどまで許可し、超過を理由付きで拒否する", () => {
    const phrases = (last: number): search.SearchCondition => ({
      type: "and",
      clauses: [
        { type: "text", value: "a".repeat(200) },
        { type: "attachmentName", value: "b".repeat(200) },
        { type: "or", clauses: [{ type: "text", value: "c".repeat(200) }] },
        { type: "not", clause: { type: "attachmentName", value: "d".repeat(last) } },
        { type: "text", value: "e" },
        { type: "author", value: "f".repeat(100) },
      ],
    });
    expect(search.validateSearchCondition(phrases(199)).ok).toBe(true);
    expect(search.validateSearchCondition(phrases(200))).toMatchObject({
      ok: false,
      issues: [expect.objectContaining({ code: "max_total_text_exceeded" })],
    });
  });

  it.each([
    ["空AND", { type: "and", clauses: [] }, "empty_clauses"],
    ["空OR", { type: "or", clauses: [] }, "empty_clauses"],
    ["空白本文", { type: "text", value: " \t\n " }, "empty_value"],
    ["空白投稿者", { type: "author", value: " " }, "empty_value"],
    ["空添付名", { type: "attachmentName", value: "" }, "empty_value"],
    ["空拡張子", { type: "attachmentExtension", value: "" }, "empty_value"],
    ["空ID", { type: "messageId", value: "" }, "empty_value"],
    ["先頭0のID", { type: "messageId", value: "0123" }, "invalid_message_id"],
    ["0のID", { type: "messageId", value: "0" }, "invalid_message_id"],
    ["負数ID", { type: "messageId", value: "-1" }, "invalid_message_id"],
    ["非数字ID", { type: "messageId", value: "123a" }, "invalid_message_id"],
    ["21桁ID", { type: "messageId", value: "100000000000000000000" }, "invalid_message_id"],
    ["両端未指定日時", { type: "createdAt" }, "empty_date_range"],
    ["TZなし日時", { type: "createdAt", from: "2026-05-01T00:00:00" }, "invalid_date"],
    ["非実在日付", { type: "createdAt", to: "2026-02-30T00:00:00Z" }, "invalid_date"],
    [
      "逆転日時",
      { type: "createdAt", from: "2026-05-02T00:00:00Z", to: "2026-05-01T23:59:59.999Z" },
      "invalid_date_range",
    ],
    ["先頭ドット拡張子", { type: "attachmentExtension", value: ".png" }, "invalid_extension"],
    ["末尾ドット拡張子", { type: "attachmentExtension", value: "png." }, "invalid_extension"],
    ["連続ドット拡張子", { type: "attachmentExtension", value: "tar..gz" }, "invalid_extension"],
    ["ワイルドカード拡張子", { type: "attachmentExtension", value: "*.png" }, "invalid_extension"],
    ["区切り文字拡張子", { type: "attachmentExtension", value: "a/b" }, "invalid_extension"],
    ["未知種別", { type: "unknown", value: "x" }, "invalid_type"],
    ["非boolean状態", { type: "edited", value: "true" }, "invalid_type"],
    ["子欠落NOT", { type: "not", clause: null }, "invalid_type"],
  ] as const)("不正条件(%s)を %s で拒否する", (_label, input, code) => {
    expect(search.validateSearchCondition(input)).toMatchObject({
      ok: false,
      issues: expect.arrayContaining([
        expect.objectContaining({
          code,
          path: expect.any(String),
          message: expect.stringMatching(/\S/),
        }),
      ]),
    });
  });
});

describe("同一版照合の境界", () => {
  it("64bit ID と投稿日時の境界（片側・両側・TZ差・1ms外）を厳密に判定する", () => {
    const docs = [
      post("9007199254740993", [{ content: "対象" }], "2026-05-01T00:00:00.000Z"),
      post("9007199254740992", [{ content: "1ms前" }], "2026-04-30T23:59:59.999Z"),
      post("9007199254740994", [{ content: "1ms後" }], "2026-05-01T00:00:00.001Z"),
    ];
    expect(ids(run(docs, { type: "messageId", value: "9007199254740993" }))).toEqual([
      "9007199254740993",
    ]);
    expect(
      ids(
        run(docs, {
          type: "createdAt",
          from: "2026-05-01T09:00:00.000+09:00",
          to: "2026-05-01T00:00:00.000Z",
        }),
      ),
    ).toEqual(["9007199254740993"]);
    expect(ids(run(docs, { type: "createdAt", from: "2026-05-01T00:00:00.001Z" }))).toEqual([
      "9007199254740994",
    ]);
    expect(ids(run(docs, { type: "createdAt", to: "2026-04-30T23:59:59.999Z" }))).toEqual([
      "9007199254740992",
    ]);
  });

  it("複数語AND・複数添付・添付なし・単独NOT・消去済み・投稿全体editedを判定する", () => {
    const docs: search.SearchDocument[] = [
      post("10", [
        {
          content: "図書館で集合",
          files: [
            { name: "地図.png", extensions: ["png"] },
            { name: "案内.pdf", extensions: ["pdf"] },
          ],
        },
      ]),
      post("11", [{ content: "図書館の予定" }, { content: "中止" }]),
      { id: "12", erased: true },
    ];
    expect(ids(run(docs, { type: "text", value: "図書館 集合" }))).toEqual(["10"]);
    expect(
      ids(
        run(docs, {
          type: "and",
          clauses: [
            { type: "attachmentName", value: "地図" },
            { type: "attachmentExtension", value: "pdf" },
          ],
        }),
      ),
    ).toEqual(["10"]);
    expect(ids(run(docs, { type: "hasAttachment", value: false }))).toEqual(["11"]);
    expect(ids(run(docs, { type: "not", clause: { type: "text", value: "中止" } }, false))).toEqual(
      ["10"],
    );
    expect(ids(run(docs, { type: "not", clause: { type: "text", value: "中止" } }, true))).toEqual([
      "10",
      "11",
    ]);
    expect(
      ids(
        run(
          docs,
          {
            type: "and",
            clauses: [
              { type: "text", value: "予定" },
              { type: "edited", value: true },
            ],
          },
          true,
        ),
      ),
    ).toEqual(["11"]);
  });
});

describe("本文の正規表現", () => {
  it("最新版の一致と複数版の一致を投稿ごとに返し、ORとNOTも同じ版で判定する", () => {
    const docs = [
      post("91", [{ content: "学祭の予定" }, { content: "学祭の案内" }]),
      post("92", [{ content: "体育館" }, { content: "学祭の中止" }]),
      post("93", [{ content: "別件" }, { content: "体育館" }]),
    ];
    const regex = { type: "regex", value: "学祭" } as unknown as search.SearchCondition;
    expect(ids(run(docs, regex))).toEqual(["91", "92"]);
    expect(ids(run(docs, regex, true))).toEqual(["91", "92"]);
    const condition: search.SearchCondition = {
      type: "and",
      clauses: [
        { type: "or", clauses: [regex, { type: "text", value: "体育館" }] },
        { type: "not", clause: { type: "text", value: "中止" } },
      ],
    };
    expect(ids(run(docs, condition))).toEqual(["91", "93"]);
    expect(ids(run(docs, condition, true))).toEqual(["91", "92", "93"]);
  });

  it("正規表現と添付を同じ版で照合し、履歴では一致した投稿を1件返す", () => {
    const docs = [
      post("90", [
        { content: "図書館で集合", files: [{ name: "地図.png", extensions: ["png"] }] },
        { content: "体育館で集合", files: [{ name: "案内.pdf", extensions: ["pdf"] }] },
      ]),
    ];
    const condition = (name: string) =>
      ({
        type: "and",
        clauses: [
          { type: "regex", value: "図書館.*集合" },
          { type: "attachmentName", value: name },
        ],
      }) as unknown as search.SearchCondition;
    expect(ids(run(docs, condition("地図"), true))).toEqual(["90"]);
    expect(ids(run(docs, condition("地図"), false))).toEqual([]);
    expect(ids(run(docs, condition("案内"), true))).toEqual([]);
  });

  it("構文エラーを該当なしと区別する", () => {
    expect(search.validateSearchCondition({ type: "regex", value: "[" })).toMatchObject({
      ok: false,
      issues: [expect.objectContaining({ code: "invalid_regex" })],
    });
  });
});

describe("正規表現の入力境界", () => {
  const regex = (value: string) => ({ type: "regex", value }) as unknown as search.SearchCondition;
  it("128コードポイントを許可し129を拒否する", () => {
    expect(search.validateSearchCondition(regex("あ".repeat(128))).ok).toBe(true);
    expect(search.validateSearchCondition(regex("あ".repeat(129)))).toMatchObject({
      ok: false,
      issues: [expect.objectContaining({ code: "regex_too_long" })],
    });
  });
  it("許容する構文と未対応の構文を区別する", () => {
    for (const pattern of [
      String.raw`^a\d{1,2}$`,
      String.raw`[\w-]+`,
      String.raw`a\.b`,
      String.raw`a\nb`,
      "(a|b)?",
    ]) {
      expect(search.validateSearchCondition(regex(pattern)).ok, pattern).toBe(true);
    }
    for (const pattern of [String.raw`\b`, "a^b", "(a$)", "a*?", "(?=a)"]) {
      expect(search.validateSearchCondition(regex(pattern)), pattern).toMatchObject({
        ok: false,
        issues: [expect.objectContaining({ code: "unsupported_regex" })],
      });
    }
    for (const pattern of ["[", "a{2,1}", "a|", "*a"]) {
      expect(search.validateSearchCondition(regex(pattern)), pattern).toMatchObject({
        ok: false,
        issues: [expect.objectContaining({ code: "invalid_regex" })],
      });
    }
  });
  it("正規表現2個を拒否する", () => {
    expect(
      search.validateSearchCondition({ type: "or", clauses: [regex("a"), regex("b")] }),
    ).toMatchObject({
      ok: false,
      issues: [expect.objectContaining({ code: "too_many_regex" })],
    });
  });
  it("後方参照を構文不正とは区別する", () => {
    expect(search.validateSearchCondition(regex("(a)\\1"))).toMatchObject({
      ok: false,
      issues: [expect.objectContaining({ code: "unsupported_regex" })],
    });
  });
});

it("正規表現の複雑さは256状態まで受け付け、超過を区別する", () => {
  const regex = (value: string) => ({ type: "regex", value }) as unknown as search.SearchCondition;
  expect(search.validateSearchCondition(regex("a......b")).ok).toBe(true);
  expect(search.validateSearchCondition(regex("a.......b"))).toMatchObject({
    ok: false,
    issues: [expect.objectContaining({ code: "regex_too_complex" })],
  });
});

it("巨大な数量はNFAを展開する前に複雑さの上限超過として拒否する", () => {
  for (const value of ["a{1000000000}", "((a{1000000}){1000000}){1000000}"]) {
    expect(
      search.validateSearchCondition({ type: "regex", value } as unknown as search.SearchCondition),
    ).toMatchObject({
      ok: false,
      issues: [expect.objectContaining({ code: "regex_too_complex" })],
    });
  }
});

it("改行、本文全体のアンカー、エスケープを一致に反映する", () => {
  const docs = [
    post("1", [{ content: "a\nb" }]),
    post("2", [{ content: "axb" }]),
    post("3", [{ content: "x\na\nb" }]),
    post("4", [{ content: "a.b" }]),
  ];
  const match = (value: string) =>
    ids(run(docs, { type: "regex", value } as unknown as search.SearchCondition));
  expect(match("^a.b$")).toEqual(["2", "4"]);
  expect(match(String.raw`^a\nb$`)).toEqual(["1"]);
  expect(match(String.raw`a\.b`)).toEqual(["4"]);
  expect(match("^b$")).toEqual([]);
});
it("展開前の文字位置も256を上限とする", () => {
  expect(search.validateSearchCondition({ type: "regex", value: "(a?){257}" })).toMatchObject({
    ok: false,
    issues: [expect.objectContaining({ code: "regex_too_complex" })],
  });
});
