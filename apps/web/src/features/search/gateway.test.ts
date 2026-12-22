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
  const fetcher = vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValue(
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
