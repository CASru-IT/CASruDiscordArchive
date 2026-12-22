import { afterEach, expect, it, vi } from "vitest";
import { ensureIndex, InvalidIndex } from "./index.js";
import { definition } from "./mapping.js";

const previousMappings = {
  dynamic: "strict",
  properties: {
    id: { type: "keyword" },
    erased: { type: "boolean" },
    guildId: { type: "keyword" },
    channelId: { type: "keyword" },
    author: { type: "keyword" },
    createdAt: { type: "date" },
    deletedAt: { type: "date" },
    current: { type: "integer" },
    versions: {
      type: "nested",
      dynamic: "strict",
      properties: {
        revision: { type: "integer" },
        at: { type: "date" },
        content: {
          type: "text",
          analyzer: "kuromoji",
          fields: { raw: { type: "keyword", ignore_above: 8191 } },
        },
        files: {
          type: "nested",
          dynamic: "strict",
          properties: {
            id: { type: "keyword" },
            name: {
              type: "text",
              analyzer: "kuromoji",
              fields: { raw: { type: "keyword", ignore_above: 8191 } },
            },
            size: { type: "long" },
          },
        },
      },
    },
  },
};

afterEach(() => {
  vi.unstubAllGlobals();
});
function prepare(acknowledged: boolean, mappings: unknown) {
  vi.stubGlobal(
    "fetch",
    vi
      .fn()
      .mockResolvedValueOnce(new Response(null, { status: 404 }))
      .mockResolvedValueOnce(Response.json({ acknowledged }))
      .mockResolvedValueOnce(Response.json({ posts: { mappings } })),
  );
  return ensureIndex("http://search:9200", "posts");
}
it("作成成功でも実際のマッピングが異なれば書き込みを始めない", async () => {
  await expect(prepare(true, {})).rejects.toThrow();
});
it("作成結果が不明でも既存のマッピングが一致すれば利用する", async () => {
  await expect(prepare(false, definition.mappings)).resolves.toBeUndefined();
});
it("索引定義に版ごとの判定項目と添付の拡張子を含める", () => {
  expect(definition.mappings).toMatchObject({
    dynamic: "strict",
    properties: {
      versions: {
        type: "nested",
        dynamic: "strict",
        properties: {
          revision: { type: "integer" },
          current: { type: "boolean" },
          id: { type: "keyword" },
          author: { type: "keyword" },
          createdAt: { type: "date" },
          edited: { type: "boolean" },
          deleted: { type: "boolean" },
          at: { type: "date" },
          files: {
            type: "nested",
            dynamic: "strict",
            properties: {
              id: { type: "keyword" },
              size: { type: "long" },
              extensions: { type: "keyword" },
            },
          },
        },
      },
    },
  });
});
it("版ごとの情報を持たない旧定義の索引は不一致として拒否する", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValueOnce(Response.json({ posts: { mappings: previousMappings } })),
  );
  await expect(ensureIndex("http://search:9200", "posts", false)).rejects.toThrow(InvalidIndex);
});
it("再構築中に旧索引が消えたことを新旧定義の不一致と区別する", async () => {
  const { indexGeneration } = await import("./index.js");
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(null, { status: 404 })));
  await expect(indexGeneration("http://search:9200", "posts")).resolves.toBe("missing");
});
it("索引世代の通信失敗は内容を漏らさず更新番号付きの失敗を記録する", async () => {
  const { indexGeneration } = await import("./index.js");
  const report = vi.fn();
  await expect(
    indexGeneration("http://search:9200", "posts", {
      sequence: 7n,
      report,
      request: async () => {
        throw Error("非公開本文と投稿者");
      },
    }),
  ).rejects.toThrow();
  expect(report).toHaveBeenCalledWith({ kind: "transport", status: null, sequence: "7" });
  expect(JSON.stringify(report.mock.calls)).not.toContain("非公開本文と投稿者");
});
it.each(["途中切断", "不正JSON"] as const)(
  "索引世代の応答本文が%sでも安全な更新失敗を記録する",
  async (kind) => {
    const { indexGeneration } = await import("./index.js");
    const report = vi.fn();
    const request: typeof fetch = async () =>
      kind === "途中切断"
        ? new Response(
            new ReadableStream({
              start(controller) {
                controller.error(Error("非公開本文と投稿者"));
              },
            }),
            { status: 200 },
          )
        : new Response("{非公開本文と投稿者", { status: 200 });
    await expect(
      indexGeneration("http://search:9200", "posts", { sequence: 8n, request, report }),
    ).rejects.toThrow();
    expect(report).toHaveBeenCalledWith({ kind: "response", status: 200, sequence: "8" });
    expect(JSON.stringify(report.mock.calls)).not.toContain("非公開本文と投稿者");
  },
);
