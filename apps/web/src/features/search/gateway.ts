import type { paths } from "@casru/api-client";
import { ApiError } from "../../client";
import { parseSearchInput } from "./query";
import type { SearchOutcome, SearchRequest } from "./types";

export async function searchGateway(request: SearchRequest): Promise<SearchOutcome> {
  const { draft, cursor } = request;
  const clauses: object[] = [];
  const parsed = draft.query ? parseSearchInput(draft.query) : null;
  if (parsed && !parsed.ok) return { status: "rejected", reason: parsed.message };
  if (parsed?.ok) clauses.push(parsed.condition);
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

  if (!clauses.length) return { status: "rejected", reason: "検索する条件を入力してください。" };

  try {
    const response = await fetch("/api/search", {
      method: "POST",
      headers: { "content-type": "application/json", "x-casru": "1" },
      body: JSON.stringify({
        scope: {
          selection:
            draft.roots ?? request.places.map((p) => ({ guildId: p.guildId, nodeId: p.channelId })),
          includeThreads: draft.includeThreads && (parsed?.ok ? parsed.includeThreads : true),
        },
        condition: clauses.length === 1 ? clauses[0] : { type: "and", clauses },
        includeHistory: draft.history || (parsed?.ok ? parsed.history : false),
        ...(cursor ? { cursor } : {}),
      }),
    });
    if (response.status === 401 || response.status === 403) return { status: "unauthorized" };
    if (response.status === 400 || response.status === 410 || response.status === 422) {
      let reason = "検索条件を確認して、もう一度検索してください。";
      if (response.status === 410)
        reason = "検索の有効期限が切れました。もう一度検索してください。";
      if (response.status === 422) {
        const body: unknown = await response.json().catch(() => null);
        if (body && typeof body === "object" && "issues" in body && Array.isArray(body.issues)) {
          const issue: unknown = body.issues[0];
          if (
            issue &&
            typeof issue === "object" &&
            "message" in issue &&
            typeof issue.message === "string"
          )
            reason = issue.message;
        }
      }
      return { status: "rejected", reason };
    }
    if (response.status === 504) return { status: "timeout" };
    if (!response.ok) return { status: "unavailable" };
    const data =
      (await response.json()) as paths["/api/search"]["post"]["responses"][200]["content"]["application/json"];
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

export async function searchAuthors(
  selection: NonNullable<SearchRequest["draft"]["roots"]>,
  includeThreads: boolean,
  query: string,
  signal?: AbortSignal,
): Promise<{ name: string; guildIds: string[] }[]> {
  const response = await fetch("/api/search/authors", {
    method: "POST",
    headers: { "content-type": "application/json", "x-casru": "1" },
    body: JSON.stringify({ scope: { selection, includeThreads }, query }),
    ...(signal ? { signal } : {}),
  });
  if (!response.ok) throw new ApiError(response.status);
  const data =
    (await response.json()) as paths["/api/search/authors"]["post"]["responses"][200]["content"]["application/json"];
  return data.authors;
}
