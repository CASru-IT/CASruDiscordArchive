import type { SearchOutcome, SearchRequest } from "./types";

export async function searchGateway(request: SearchRequest): Promise<SearchOutcome> {
  const { draft, cursor } = request;
  const clauses: object[] = [];
  if (draft.query) clauses.push({ type: "text", value: draft.query });
  if (draft.author) clauses.push({ type: "author", value: draft.author });
  if (draft.messageId) clauses.push({ type: "messageId", value: draft.messageId });
  if (draft.from || draft.to)
    clauses.push({
      type: "createdAt",
      ...(draft.from && { from: draft.from }),
      ...(draft.to && { to: draft.to }),
    });
  if (draft.attachment?.has !== undefined)
    clauses.push({ type: "hasAttachment", value: draft.attachment.has });
  if (draft.attachment?.name)
    clauses.push({ type: "attachmentName", value: draft.attachment.name });
  if (draft.attachment?.kind)
    clauses.push({ type: "attachmentExtension", value: draft.attachment.kind });
  if (draft.state?.edited !== undefined)
    clauses.push({ type: "edited", value: draft.state.edited });
  if (draft.state?.deleted !== undefined)
    clauses.push({ type: "deleted", value: draft.state.deleted });
  if (draft.mode === "regex") return { status: "rejected", reason: "正規表現検索は準備中です。" };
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
        condition: clauses.length === 1 ? clauses[0] : { type: "and", clauses },
        includeHistory: draft.history,
        ...(cursor ? { cursor } : {}),
      }),
    });
    if (response.status === 401 || response.status === 403) return { status: "unauthorized" };
    if (response.status === 400 || response.status === 410 || response.status === 422)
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
