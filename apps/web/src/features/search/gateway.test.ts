import { expect, it, vi } from "vitest";
import { searchGateway } from "./gateway";
import type { SearchRequest } from "./types";

const request: SearchRequest = {
  draft: {
    query: "祭",
    mode: "plain",
    history: true,
    includeThreads: false,
    roots: [{ guildId: "1", nodeId: "11" }],
    author: "合成",
    messageId: "123",
  },
  places: [{ guildId: "1", channelId: "11" }],
  cursor: "next",
};
it("範囲と複数の条件と続きの位置を検索APIへ渡す", async () => {
  const fetcher = vi.spyOn(globalThis, "fetch").mockResolvedValue(
    new Response(JSON.stringify({ ok: true, hits: [], nextCursor: null, indexPending: false }), {
      status: 200,
    }),
  );
  try {
    await searchGateway(request);
    const body = JSON.parse(String(fetcher.mock.calls[0]?.[1]?.body));
    expect(body).toMatchObject({
      scope: { selection: request.draft.roots, includeThreads: false },
      condition: {
        type: "and",
        clauses: [
          { type: "text", value: "祭" },
          { type: "author", value: "合成" },
          { type: "messageId", value: "123" },
        ],
      },
      includeHistory: true,
      cursor: "next",
    });
  } finally {
    fetcher.mockRestore();
  }
});
it("APIの条件拒否を訂正可能なエラーにする", async () => {
  const fetcher = vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValue(new Response("{}", { status: 422 }));
  try {
    expect((await searchGateway(request)).status).toBe("rejected");
  } finally {
    fetcher.mockRestore();
  }
});
it("検索欄の論理式と正規表現をAPIの条件として渡す", async () => {
  const fetcher = vi.spyOn(globalThis, "fetch").mockResolvedValue(
    new Response(JSON.stringify({ ok: true, hits: [], nextCursor: null, indexPending: false }), {
      status: 200,
    }),
  );
  try {
    await searchGateway({
      ...request,
      draft: {
        ...request.draft,
        author: undefined,
        messageId: undefined,
        query: '(学祭 OR regex:"展示.*準備") AND NOT is:deleted',
      },
    });
    const body = JSON.parse(String(fetcher.mock.calls[0]?.[1]?.body));
    expect(body.condition).toEqual({
      type: "and",
      clauses: [
        {
          type: "or",
          clauses: [
            { type: "text", value: "学祭" },
            { type: "regex", value: "展示.*準備" },
          ],
        },
        { type: "not", clause: { type: "deleted", value: true } },
      ],
    });
  } finally {
    fetcher.mockRestore();
  }
});
it("APIが返す条件の訂正理由を表示できる", async () => {
  const fetcher = vi.spyOn(globalThis, "fetch").mockResolvedValue(
    new Response(
      JSON.stringify({
        ok: false,
        code: "invalid_condition",
        issues: [
          { code: "invalid_regex", path: "condition", message: "正規表現を確認してください" },
        ],
      }),
      { status: 422 },
    ),
  );
  try {
    expect(await searchGateway(request)).toMatchObject({
      status: "rejected",
      reason: "正規表現を確認してください",
    });
  } finally {
    fetcher.mockRestore();
  }
});
it("投稿者候補を検索対象の階層とスレッド指定で取得する", async () => {
  const fetcher = vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValue(
      new Response(JSON.stringify({ authors: [{ name: "佐藤", guildIds: ["1", "2"] }] }), {
        status: 200,
      }),
    );
  try {
    const { searchAuthors } = await import("./gateway");
    expect(
      await searchAuthors(
        [
          { guildId: "1", nodeId: "11" },
          { guildId: "2", nodeId: "21" },
        ],
        false,
        "佐",
      ),
    ).toEqual([{ name: "佐藤", guildIds: ["1", "2"] }]);
    expect(JSON.parse(String(fetcher.mock.calls[0]?.[1]?.body))).toEqual({
      scope: {
        selection: [
          { guildId: "1", nodeId: "11" },
          { guildId: "2", nodeId: "21" },
        ],
        includeThreads: false,
      },
      query: "佐",
    });
  } finally {
    fetcher.mockRestore();
  }
});
