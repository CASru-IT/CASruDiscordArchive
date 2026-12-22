import { describe, expect, it } from "vitest";
import type { ResolvedSearchQuery } from "../../index.js";
import * as opensearch from "./index.js";

const places = [
  { guildId: "1", channelId: "11" },
  { guildId: "2", channelId: "11" },
];

describe("OpenSearch 同一版クエリの組み立て", () => {
  it("消去済みを常に除外し、範囲と条件式全体を単一のversions nested内で組み立てる", () => {
    const query: ResolvedSearchQuery = {
      places,
      includeHistory: false,
      condition: {
        type: "and",
        clauses: [
          { type: "text", value: "図書館" },
          { type: "attachmentName", value: "地図.png" },
          { type: "not", clause: { type: "attachmentExtension", value: "PDF" } },
        ],
      },
    };
    const built = opensearch.buildVersionQuery(query);
    expect(built.ok).toBe(true);
    if (!built.ok) return;

    const filter = (built.body.query as { bool: { filter: unknown[] } }).bool.filter;
    expect(filter).toEqual(
      expect.arrayContaining([
        { term: { erased: false } },
        {
          bool: {
            minimum_should_match: 1,
            should: [
              { bool: { filter: [{ term: { guildId: "1" } }, { term: { channelId: "11" } }] } },
              { bool: { filter: [{ term: { guildId: "2" } }, { term: { channelId: "11" } }] } },
            ],
          },
        },
      ]),
    );

    const nestedEntries = filter.filter(
      (clause) =>
        typeof clause === "object" &&
        clause !== null &&
        "nested" in clause &&
        (clause as { nested: { path: string } }).nested.path === "versions",
    );
    expect(nestedEntries).toHaveLength(1);

    const versionsQuery = (nestedEntries[0] as { nested: { query: unknown } }).nested.query;
    expect(versionsQuery).toEqual({
      bool: {
        filter: [{ term: { "versions.current": true } }],
        must: [
          {
            bool: {
              must: [
                { match: { "versions.content": "図書館" } },
                {
                  nested: {
                    path: "versions.files",
                    query: { match: { "versions.files.name": "地図.png" } },
                  },
                },
                {
                  bool: {
                    must_not: [
                      {
                        nested: {
                          path: "versions.files",
                          query: { term: { "versions.files.extensions": "pdf" } },
                        },
                      },
                    ],
                  },
                },
              ],
            },
          },
        ],
      },
    });
  });

  it("履歴検索時は最新版フィルタを外し、全条件を同じversions nested内に収める", () => {
    const query: ResolvedSearchQuery = {
      places: [{ guildId: "1", channelId: "11" }],
      includeHistory: true,
      condition: {
        type: "or",
        clauses: [
          {
            type: "and",
            clauses: [
              { type: "author", value: "alice" },
              {
                type: "createdAt",
                from: "2026-05-01T00:00:00.000Z",
                to: "2026-05-02T00:00:00.000Z",
              },
              { type: "edited", value: true },
              { type: "deleted", value: false },
              { type: "messageId", value: "9007199254740993" },
            ],
          },
          { type: "hasAttachment", value: false },
        ],
      },
    };
    const built = opensearch.buildVersionQuery(query);
    expect(built.ok).toBe(true);
    if (!built.ok) return;

    const json = JSON.stringify(built.body);
    expect(json).not.toContain('"versions.current"');
    expect(json).toContain('"versions.author"');
    expect(json).toContain('"versions.createdAt"');
    expect(json).toContain('"versions.edited"');
    expect(json).toContain('"versions.deleted"');
    expect(json).toContain('"9007199254740993"');
    expect(json).toContain('"minimum_should_match":1');
  });

  it("検索範囲が空のときはmatch_noneを返し全件検索へ広げない", () => {
    const built = opensearch.buildVersionQuery({
      places: [],
      includeHistory: true,
      condition: { type: "text", value: "学祭" },
    });
    expect(built).toEqual({ ok: true, body: { query: { match_none: {} } } });
  });

  it("#81で確定する版データ形状の差異をフィールド定義の差し替えだけで吸収できる", () => {
    const built = opensearch.buildVersionQuery(
      {
        places: [{ guildId: "1", channelId: "11" }],
        includeHistory: false,
        condition: {
          type: "and",
          clauses: [
            { type: "messageId", value: "100" },
            { type: "hasAttachment", value: true },
            { type: "attachmentExtension", value: "tar.gz" },
          ],
        },
      },
      {
        fields: {
          current: "versions.isCurrent",
          messageId: "versions.messageId",
          hasAttachmentField: "versions.hasFiles",
          extensionScope: "version",
          extensionField: "versions.extensions",
        },
      },
    );
    expect(built.ok).toBe(true);
    if (!built.ok) return;

    const filter = (built.body.query as { bool: { filter: unknown[] } }).bool.filter;
    const nested = filter.find(
      (clause) => typeof clause === "object" && clause !== null && "nested" in clause,
    ) as { nested: { query: unknown } };

    expect(nested.nested.query).toEqual({
      bool: {
        filter: [{ term: { "versions.isCurrent": true } }],
        must: [
          {
            bool: {
              must: [
                { term: { "versions.messageId": "100" } },
                { term: { "versions.hasFiles": true } },
                { term: { "versions.extensions": "tar.gz" } },
              ],
            },
          },
        ],
      },
    });
  });

  it("不正な条件や負荷制限前の正規表現はクエリを生成せず理由付きで拒否する", () => {
    expect(
      opensearch.buildVersionQuery({
        places,
        includeHistory: false,
        condition: { type: "and", clauses: [] },
      }),
    ).toMatchObject({
      ok: false,
      issues: [expect.objectContaining({ code: "empty_clauses" })],
    });

    expect(
      opensearch.buildVersionQuery({
        places,
        includeHistory: false,
        condition: { type: "regex", pattern: "学祭.*" },
      }),
    ).toMatchObject({
      ok: false,
      issues: [expect.objectContaining({ code: "unsupported_regex" })],
    });
  });
});
