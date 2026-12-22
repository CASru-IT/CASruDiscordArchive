import { describe, expect, it } from "vitest";
import * as search from "../index.js";

function nestNot(depth: number): search.SearchCondition {
  let node: search.SearchCondition = { type: "text", value: "学祭" };
  for (let i = 1; i < depth; i++) node = { type: "not", clause: node };
  return node;
}

describe("検索条件 AST の検証と正規化", () => {
  it("有効な条件を受け入れ、文字列と拡張子を正規化する", () => {
    const condition: search.SearchCondition = {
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
        { type: "hasAttachment", value: true },
        { type: "edited", value: false },
        { type: "deleted", value: true },
        { type: "messageId", value: "9007199254740993" },
      ],
    };

    expect(search.validateSearchCondition(condition)).toEqual({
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
          { type: "hasAttachment", value: true },
          { type: "edited", value: false },
          { type: "deleted", value: true },
          { type: "messageId", value: "9007199254740993" },
        ],
      },
    });
  });

  it("深さ・条件数・文字数の上限ちょうどは許可し、1つ超えると理由付きで拒否する", () => {
    expect(search.SEARCH_LIMITS).toEqual({
      maxDepth: 8,
      maxClauses: 32,
      maxTextLength: 200,
      maxAuthorLength: 100,
      maxExtensionLength: 50,
    });

    expect(search.validateSearchCondition(nestNot(8)).ok).toBe(true);
    expect(search.validateSearchCondition(nestNot(9))).toMatchObject({
      ok: false,
      issues: [expect.objectContaining({ code: "max_depth_exceeded" })],
    });

    const atLimit: search.SearchCondition = {
      type: "or",
      clauses: Array.from({ length: 31 }, (_, i) => ({ type: "text", value: `語${i}` })),
    };
    const overLimit: search.SearchCondition = {
      type: "or",
      clauses: Array.from({ length: 32 }, (_, i) => ({ type: "text", value: `語${i}` })),
    };
    expect(search.validateSearchCondition(atLimit).ok).toBe(true);
    expect(search.validateSearchCondition(overLimit)).toMatchObject({
      ok: false,
      issues: [expect.objectContaining({ code: "max_clauses_exceeded" })],
    });

    expect(search.validateSearchCondition({ type: "text", value: "あ".repeat(200) }).ok).toBe(true);
    expect(search.validateSearchCondition({ type: "text", value: "あ".repeat(201) })).toMatchObject(
      {
        ok: false,
        issues: [expect.objectContaining({ code: "value_too_long" })],
      },
    );

    expect(
      search.validateSearchCondition({ type: "attachmentName", value: "図".repeat(200) }).ok,
    ).toBe(true);
    expect(
      search.validateSearchCondition({ type: "attachmentName", value: "図".repeat(201) }),
    ).toMatchObject({
      ok: false,
      issues: [expect.objectContaining({ code: "value_too_long" })],
    });

    expect(search.validateSearchCondition({ type: "author", value: "a".repeat(100) }).ok).toBe(
      true,
    );
    expect(
      search.validateSearchCondition({ type: "author", value: "a".repeat(101) }),
    ).toMatchObject({
      ok: false,
      issues: [expect.objectContaining({ code: "value_too_long" })],
    });

    expect(
      search.validateSearchCondition({ type: "attachmentExtension", value: "a".repeat(50) }).ok,
    ).toBe(true);
    expect(
      search.validateSearchCondition({ type: "attachmentExtension", value: "a".repeat(51) }),
    ).toMatchObject({
      ok: false,
      issues: [expect.objectContaining({ code: "value_too_long" })],
    });
  });

  it.each([
    ["空のAND", { type: "and", clauses: [] }, "empty_clauses"],
    ["空のOR", { type: "or", clauses: [] }, "empty_clauses"],
    ["空白のみの本文", { type: "text", value: " \t\n " }, "empty_value"],
    ["空白のみの投稿者", { type: "author", value: "  " }, "empty_value"],
    ["空白のみの添付名", { type: "attachmentName", value: "" }, "empty_value"],
    ["空の拡張子", { type: "attachmentExtension", value: "" }, "empty_value"],
    ["空のID", { type: "messageId", value: "" }, "empty_value"],
    ["先頭0のID", { type: "messageId", value: "0123" }, "invalid_message_id"],
    ["0のID", { type: "messageId", value: "0" }, "invalid_message_id"],
    ["負数のID", { type: "messageId", value: "-10" }, "invalid_message_id"],
    ["英字を含むID", { type: "messageId", value: "123a" }, "invalid_message_id"],
    ["21桁のID", { type: "messageId", value: "100000000000000000000" }, "invalid_message_id"],
    ["両端未指定の日時", { type: "createdAt" }, "empty_date_range"],
    ["タイムゾーンなしの日時", { type: "createdAt", from: "2026-05-01T00:00:00" }, "invalid_date"],
    ["存在しない暦日", { type: "createdAt", to: "2026-02-30T00:00:00Z" }, "invalid_date"],
    [
      "開始が終了より後の日時",
      { type: "createdAt", from: "2026-05-02T00:00:00Z", to: "2026-05-01T23:59:59.999Z" },
      "invalid_date_range",
    ],
    ["先頭ドット付き拡張子", { type: "attachmentExtension", value: ".png" }, "invalid_extension"],
    ["末尾ドット付き拡張子", { type: "attachmentExtension", value: "png." }, "invalid_extension"],
    ["連続ドット拡張子", { type: "attachmentExtension", value: "tar..gz" }, "invalid_extension"],
    ["ワイルドカード拡張子", { type: "attachmentExtension", value: "*.png" }, "invalid_extension"],
    ["パス区切りを含む拡張子", { type: "attachmentExtension", value: "a/b" }, "invalid_extension"],
    ["未知の条件種別", { type: "unknown", value: "x" }, "invalid_type"],
    ["boolean以外のedited", { type: "edited", value: "true" }, "invalid_type"],
    ["boolean以外のhasAttachment", { type: "hasAttachment", value: 1 }, "invalid_type"],
    ["子がないNOT", { type: "not", clause: null }, "invalid_type"],
  ] as const)("不正な条件(%s)を理由コード %s で拒否する", (_label, input, code) => {
    const result = search.validateSearchCondition(input);
    expect(result).toMatchObject({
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

  it("正規表現条件は空パターンを拒否し、負荷制限導入前の既定では未対応理由を返す", () => {
    expect(search.validateSearchCondition({ type: "regex", pattern: "" })).toMatchObject({
      ok: false,
      issues: [expect.objectContaining({ code: "empty_value" })],
    });
    expect(search.validateSearchCondition({ type: "regex", pattern: "学祭.*" })).toMatchObject({
      ok: false,
      issues: [expect.objectContaining({ code: "unsupported_regex" })],
    });
    expect(
      search.validateSearchCondition({ type: "regex", pattern: "学祭.*" }, { allowRegex: true }),
    ).toEqual({
      ok: true,
      condition: { type: "regex", pattern: "学祭.*" },
    });
  });
});

describe("同一版照合の境界条件", () => {
  const places: search.SearchPlace[] = [{ guildId: "1", channelId: "11" }];

  it("64bit Snowflake ID を数値丸めせず厳密に区別する", () => {
    const posts: search.PostVersionsView[] = [
      {
        id: "9007199254740993",
        guildId: "1",
        channelId: "11",
        erased: false,
        versions: [
          {
            revision: 1,
            current: true,
            messageId: "9007199254740993",
            author: "alice",
            createdAt: "2026-05-01T00:00:00.000Z",
            edited: false,
            deleted: false,
            content: "大きいID",
            files: [],
          },
        ],
      },
      {
        id: "9007199254740992",
        guildId: "1",
        channelId: "11",
        erased: false,
        versions: [
          {
            revision: 1,
            current: true,
            messageId: "9007199254740992",
            author: "alice",
            createdAt: "2026-05-01T00:00:00.000Z",
            edited: false,
            deleted: false,
            content: "隣のID",
            files: [],
          },
        ],
      },
    ];
    expect(
      search.matchPosts(posts, {
        places,
        condition: { type: "messageId", value: "9007199254740993" },
        includeHistory: false,
      }),
    ).toEqual({
      status: "ok",
      items: [{ id: "9007199254740993", guildId: "1", channelId: "11", matchedRevisions: [1] }],
      nextCursor: null,
    });
  });

  it("投稿日時は閉区間でタイムゾーン差を吸収し、1ミリ秒外を除外する", () => {
    const posts: search.PostVersionsView[] = [
      {
        id: "1",
        guildId: "1",
        channelId: "11",
        erased: false,
        versions: [
          {
            revision: 1,
            current: true,
            messageId: "1",
            author: "alice",
            createdAt: "2026-05-01T00:00:00.000Z",
            edited: false,
            deleted: false,
            content: "ちょうど",
            files: [],
          },
        ],
      },
      {
        id: "2",
        guildId: "1",
        channelId: "11",
        erased: false,
        versions: [
          {
            revision: 1,
            current: true,
            messageId: "2",
            author: "alice",
            createdAt: "2026-04-30T23:59:59.999Z",
            edited: false,
            deleted: false,
            content: "1ms前",
            files: [],
          },
        ],
      },
      {
        id: "3",
        guildId: "1",
        channelId: "11",
        erased: false,
        versions: [
          {
            revision: 1,
            current: true,
            messageId: "3",
            author: "alice",
            createdAt: "2026-05-01T00:00:00.001Z",
            edited: false,
            deleted: false,
            content: "1ms後",
            files: [],
          },
        ],
      },
    ];
    expect(
      search.matchPosts(posts, {
        places,
        condition: {
          type: "createdAt",
          from: "2026-05-01T09:00:00.000+09:00",
          to: "2026-05-01T00:00:00.000Z",
        },
        includeHistory: false,
      }),
    ).toEqual({
      status: "ok",
      items: [{ id: "1", guildId: "1", channelId: "11", matchedRevisions: [1] }],
      nextCursor: null,
    });
  });

  it("同じ版に複数添付がある場合と添付0件の版でANDとNOTを正しく判定する", () => {
    const posts: search.PostVersionsView[] = [
      {
        id: "10",
        guildId: "1",
        channelId: "11",
        erased: false,
        versions: [
          {
            revision: 1,
            current: true,
            messageId: "10",
            author: "alice",
            createdAt: "2026-05-01T00:00:00.000Z",
            edited: false,
            deleted: false,
            content: "複数添付",
            files: [
              { id: "1", name: "地図.png", size: 10 },
              { id: "2", name: "案内.pdf", size: 20 },
            ],
          },
        ],
      },
      {
        id: "11",
        guildId: "1",
        channelId: "11",
        erased: false,
        versions: [
          {
            revision: 1,
            current: true,
            messageId: "11",
            author: "alice",
            createdAt: "2026-05-01T00:00:00.000Z",
            edited: false,
            deleted: false,
            content: "添付なし",
            files: [],
          },
        ],
      },
    ];

    expect(
      search.matchPosts(posts, {
        places,
        condition: {
          type: "and",
          clauses: [
            { type: "attachmentName", value: "地図" },
            { type: "attachmentExtension", value: "pdf" },
          ],
        },
        includeHistory: false,
      }),
    ).toEqual({
      status: "ok",
      items: [{ id: "10", guildId: "1", channelId: "11", matchedRevisions: [1] }],
      nextCursor: null,
    });

    expect(
      search.matchPosts(posts, {
        places,
        condition: { type: "not", clause: { type: "attachmentExtension", value: "pdf" } },
        includeHistory: false,
      }),
    ).toEqual({
      status: "ok",
      items: [{ id: "11", guildId: "1", channelId: "11", matchedRevisions: [1] }],
      nextCursor: null,
    });

    expect(
      search.matchPosts(posts, {
        places,
        condition: { type: "hasAttachment", value: false },
        includeHistory: false,
      }),
    ).toEqual({
      status: "ok",
      items: [{ id: "11", guildId: "1", channelId: "11", matchedRevisions: [1] }],
      nextCursor: null,
    });
  });

  it("テキスト照合戦略を差し替えて同じ版評価を再利用できる", () => {
    const posts: search.PostVersionsView[] = [
      {
        id: "20",
        guildId: "1",
        channelId: "11",
        erased: false,
        versions: [
          {
            revision: 1,
            current: true,
            messageId: "20",
            author: "alice",
            createdAt: "2026-05-01T00:00:00.000Z",
            edited: false,
            deleted: false,
            content: "走った記録",
            files: [],
          },
        ],
      },
    ];
    expect(
      search.matchPosts(
        posts,
        { places, condition: { type: "text", value: "走る" }, includeHistory: false },
        { matchText: (content, value) => content.startsWith(value[0] ?? "") },
      ),
    ).toEqual({
      status: "ok",
      items: [{ id: "20", guildId: "1", channelId: "11", matchedRevisions: [1] }],
      nextCursor: null,
    });
  });
});
