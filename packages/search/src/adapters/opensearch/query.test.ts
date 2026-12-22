import { describe, expect, it } from "vitest";
import type { SearchCondition } from "../../index.js";
import * as opensearch from "./index.js";

const onePlace = [{ guildId: "1", channelId: "11" }];
const twoGuilds = [
  { guildId: "1", channelId: "11" },
  { guildId: "2", channelId: "11" },
  { guildId: "1", channelId: "12" },
];

function versionsNested(condition: SearchCondition, includeHistory: boolean, places = onePlace) {
  const built = opensearch.buildVersionQuery({ places, condition, includeHistory });
  expect(built.ok).toBe(true);
  if (!built.ok) throw Error("クエリ生成失敗");
  const filter = (built.body.query as { bool: { filter: unknown[] } }).bool.filter;
  const nested = filter.filter(
    (c) =>
      typeof c === "object" &&
      c !== null &&
      "nested" in c &&
      (c as { nested: { path: string } }).nested.path === "versions",
  ) as { nested: { path: string; query: unknown } }[];
  expect(nested).toHaveLength(1);
  return { filter, versionsQuery: nested[0]?.nested.query };
}

describe("OpenSearch 同一版クエリの組み立て", () => {
  it("消去済み除外・範囲・単一versions nestedとkuromoji全トークンAND照合を組み立てる", () => {
    const { filter, versionsQuery } = versionsNested(
      {
        type: "and",
        clauses: [
          { type: "text", value: "図書館で集合" },
          { type: "attachmentName", value: "地図 案内.png" },
          { type: "not", clause: { type: "attachmentExtension", value: "TAR.GZ" } },
        ],
      },
      false,
      twoGuilds,
    );
    expect(filter).toEqual(
      expect.arrayContaining([
        { term: { erased: false } },
        {
          bool: {
            minimum_should_match: 1,
            should: [
              {
                bool: {
                  filter: [{ term: { guildId: "1" } }, { terms: { channelId: ["11", "12"] } }],
                },
              },
              { bool: { filter: [{ term: { guildId: "2" } }, { terms: { channelId: ["11"] } }] } },
            ],
          },
        },
      ]),
    );
    expect(versionsQuery).toEqual({
      bool: {
        filter: [{ term: { "versions.current": true } }],
        must: [
          {
            bool: {
              must: [
                { match: { "versions.content": { query: "図書館で集合", operator: "and" } } },
                {
                  nested: {
                    path: "versions.files",
                    query: {
                      match: { "versions.files.name": { query: "地図 案内.png", operator: "and" } },
                    },
                  },
                },
                {
                  bool: {
                    must_not: [
                      {
                        nested: {
                          path: "versions.files",
                          query: { term: { "versions.files.extensions": "tar.gz" } },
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

  it("履歴検索は単一のversions nestedに全条件を収め、versions.currentを付けない", () => {
    const { versionsQuery } = versionsNested(
      {
        type: "or",
        clauses: [
          {
            type: "and",
            clauses: [
              { type: "messageId", value: "9007199254740993" },
              { type: "author", value: "alice" },
              { type: "edited", value: true },
              { type: "deleted", value: false },
              {
                type: "createdAt",
                from: "2026-05-01T00:00:00.000Z",
                to: "2026-05-02T00:00:00.000Z",
              },
            ],
          },
          { type: "hasAttachment", value: true },
        ],
      },
      true,
    );
    expect(versionsQuery).toEqual({
      bool: {
        minimum_should_match: 1,
        should: [
          {
            bool: {
              must: [
                { term: { "versions.id": "9007199254740993" } },
                { term: { "versions.author": "alice" } },
                { term: { "versions.edited": true } },
                { term: { "versions.deleted": false } },
                {
                  range: {
                    "versions.createdAt": {
                      gte: "2026-05-01T00:00:00.000Z",
                      lte: "2026-05-02T00:00:00.000Z",
                    },
                  },
                },
              ],
            },
          },
          {
            nested: { path: "versions.files", query: { exists: { field: "versions.files.id" } } },
          },
        ],
      },
    });
  });

  it("片側range・hasAttachment false・単独NOTを実構造で組み立てる", () => {
    expect(
      versionsNested({ type: "createdAt", from: "2026-05-01T00:00:00.000Z" }, true).versionsQuery,
    ).toEqual({ range: { "versions.createdAt": { gte: "2026-05-01T00:00:00.000Z" } } });

    expect(
      versionsNested({ type: "createdAt", to: "2026-05-02T00:00:00.000Z" }, true).versionsQuery,
    ).toEqual({ range: { "versions.createdAt": { lte: "2026-05-02T00:00:00.000Z" } } });

    // OpenSearch would read an upper bound without milliseconds as the end of that second.
    expect(
      versionsNested({ type: "createdAt", to: "2026-05-02T09:00:00+09:00" }, true).versionsQuery,
    ).toEqual({ range: { "versions.createdAt": { lte: "2026-05-02T00:00:00.000Z" } } });

    expect(versionsNested({ type: "hasAttachment", value: false }, true).versionsQuery).toEqual({
      bool: {
        must_not: [
          { nested: { path: "versions.files", query: { exists: { field: "versions.files.id" } } } },
        ],
      },
    });

    const notCancel: SearchCondition = { type: "not", clause: { type: "text", value: "中止" } };
    expect(versionsNested(notCancel, false).versionsQuery).toEqual({
      bool: {
        filter: [{ term: { "versions.current": true } }],
        must: [
          {
            bool: {
              must_not: [{ match: { "versions.content": { query: "中止", operator: "and" } } }],
            },
          },
        ],
      },
    });
    expect(versionsNested(notCancel, true).versionsQuery).toEqual({
      bool: { must_not: [{ match: { "versions.content": { query: "中止", operator: "and" } } }] },
    });
  });

  it("空範囲はmatch_noneを返し、不正条件はクエリを生成せず拒否する", () => {
    expect(
      opensearch.buildVersionQuery({
        places: [],
        includeHistory: true,
        condition: { type: "text", value: "学祭" },
      }),
    ).toEqual({ ok: true, body: { query: { match_none: {} } } });

    expect(
      opensearch.buildVersionQuery({
        places: twoGuilds,
        includeHistory: false,
        condition: { type: "and", clauses: [] },
      }),
    ).toMatchObject({
      ok: false,
      issues: [expect.objectContaining({ code: "empty_clauses" })],
    });
  });
});
