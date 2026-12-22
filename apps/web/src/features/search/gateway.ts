import type { SearchOutcome, SearchRequest } from "./types";

export async function searchGateway(request: SearchRequest): Promise<SearchOutcome> {
  const { draft, cursor } = request;
  try {
    const response = await fetch("/api/search", {
      method: "POST",
      headers: { "content-type": "application/json", "x-casru": "1" },
      body: JSON.stringify({
        scope: {
          selection:
            draft.roots ?? request.places.map((p) => ({ guildId: p.guildId, nodeId: p.channelId })),
          includeThreads: draft.includeThreads,
        },
        condition: { type: draft.mode === "regex" ? "regex" : "text", value: draft.query },
        includeHistory: draft.history,
        ...(cursor ? { cursor } : {}),
      }),
    });
    if (response.status === 401 || response.status === 403) return { status: "unauthorized" };
    if (response.status === 400 || response.status === 410)
      return { status: "rejected", reason: "検索条件を確認して、もう一度検索してください。" };
    if (response.status === 504) return { status: "timeout" };
    if (!response.ok) return { status: "unavailable" };
    const data = (await response.json()) as {
      hits: Array<{
        id: string;
        guildId: string;
        channelId: string;
        author: string;
        content: string;
        createdAt: string;
        edited: boolean;
        deletedAt: string | null;
      }>;
      nextCursor: string | null;
      indexPending: boolean;
    };
    return {
      status: "ok",
      hits: data.hits.map(({ content, ...hit }) => ({ ...hit, snippet: content })),
      nextCursor: data.nextCursor,
      indexLag: data.indexPending,
    };
  } catch {
    return { status: "unavailable" };
  }
}
