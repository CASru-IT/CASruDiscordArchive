import type { IncomingObservation } from "@casru/archive";
import type { Decision } from "@casru/scope";

export type Place = { guildId: string; channelId: string };
export type Post = Extract<IncomingObservation, { kind: "create" }>;
export type Thread = { id: string; name: string };
export type HistorySource = {
  readable(place: Place): boolean;
  threads(place: Place): Promise<Thread[]>;
  page(place: Place, before: string): Promise<Post[]>;
  // Up to 100 people, in ID order after `after`.
  reactors?(
    place: Place,
    messageId: string,
    emoji: { id: string | null; name: string },
    burst: boolean,
    after?: string,
  ): Promise<{ id: string; name: string }[]>;
  image?(emojiId: string, animated: boolean): Promise<Uint8Array>;
};
export class HistoryDenied extends Error {
  constructor() {
    super("履歴を読む権限がありません");
  }
}
export type TargetState = "queued" | "running" | "completed" | "skipped" | "interrupted";
export type Reason = Exclude<Decision, "included"> | "end" | "limit" | "interrupted";
export type PageCursor = { before: string; scanned: number; added: number };

export function firstBefore(requestedAt: Date) {
  return String((BigInt(requestedAt.getTime() - 1420070400000) + 1n) << 22n);
}

export async function consume(
  cursor: PageCursor,
  limit: number | null,
  posts: Post[],
  readable: () => boolean,
  save: (post: Post) => Promise<boolean>,
): Promise<PageCursor & { reason: "limit" | "end" | "denied" | null }> {
  if (posts.length > 100) throw Error("履歴の1ページが上限を超えました");
  let previous = BigInt(cursor.before);
  for (const { id } of posts) {
    if (!/^[1-9]\d*$/.test(id) || BigInt(id) >= previous)
      throw Error("履歴の取得順または開始点が不正です");
    previous = BigInt(id);
  }
  const next = { ...cursor };
  if (!readable()) return { ...next, reason: "denied" };
  for (const post of posts) {
    if (!readable()) return { ...next, reason: "denied" };
    if (await save(post)) next.added++;
    next.scanned++;
    next.before = post.id;
    if (limit !== null && next.added >= limit) return { ...next, reason: "limit" };
  }
  return { ...next, reason: posts.length < 100 ? "end" : null };
}
