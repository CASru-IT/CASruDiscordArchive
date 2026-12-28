import type { AttachmentState, Reference } from "@casru/archive";

type Place = { guildId: string; channelId: string };
export type WindowPost = Place & {
  id: string;
  createdAt: Date;
  current: number;
  revision: number;
  content: string;
  reference: Reference;
  erased?: boolean;
  inaccessible?: boolean;
  images: readonly { id: string; status: AttachmentState; caption?: string }[];
};
export type Conversation = { primary: string[]; replies: string[]; text: string };
export type VectorUnits = {
  images: { messageId: string; attachmentId: string }[];
  conversations: Conversation[];
  skipped: { id: string; reason: "limit" }[];
};
type Entry = { post: WindowPost; text: string; size: number };
const gap = 36 * 60 * 60 * 1000;
function order(a: Entry, b: Entry) {
  const time = a.post.createdAt.getTime() - b.post.createdAt.getTime();
  if (time) return time;
  const x = BigInt(a.post.id),
    y = BigInt(b.post.id);
  return x < y ? -1 : x > y ? 1 : 0;
}
function entry(post: WindowPost): Entry {
  const lines = post.content.trim() ? ["発言: " + post.content] : [];
  for (const image of post.images) {
    if (image.status === "saved" && image.caption?.trim()) lines.push("画像: " + image.caption);
  }
  const text = lines.join("\n");
  return { post, text, size: text ? Buffer.byteLength(text) + 1 : 0 };
}

// Each nonempty entry includes its separator. The first line needs none.
type SparseWindow = (primary: string[], replies: string[]) => void;
function collect(
  primary: Entry[],
  posts: Map<string, Entry>,
  remaining: number,
  onSparse?: SparseWindow,
) {
  const queue = [...primary];
  const seen = new Set(primary.map((x) => x.post.id));
  const replies: Entry[] = [];
  let limited = false;
  for (const source of queue) {
    const ref = source.post.reference;
    if (ref?.kind !== "reply" || !ref.id || seen.has(ref.id)) continue;
    seen.add(ref.id);
    const target = posts.get(ref.id);
    if (!target) continue;
    if (target.size > remaining) {
      limited = true;
      continue;
    }
    remaining -= target.size;
    replies.push(target);
    queue.push(target);
  }
  const lines = queue
    .sort(order)
    .filter((x) => x.text)
    .map((x) => x.text);
  if (lines.length < 2) {
    // An unavailable caption can leave a previously indexed window without text.
    // Identify it without producing a new single-post or empty embedding.
    if (!limited && queue.length >= 2)
      onSparse?.(
        primary.map((x) => x.post.id),
        replies.sort(order).map((x) => x.post.id),
      );
    return limited ? "limit" : undefined;
  }
  return {
    primary: primary.map((x) => x.post.id),
    replies: replies.sort(order).map((x) => x.post.id),
    text: lines.join("\n"),
  };
}

function* windows(entries: Entry[]) {
  let start = 0;
  for (let end = 1; end <= entries.length; end++) {
    const previous = entries[end - 1],
      next = entries[end];
    if (previous && next && next.post.createdAt.getTime() - previous.post.createdAt.getTime() < gap)
      continue;
    // Full windows at stride five, then the last ten unless already emitted.
    let last = start;
    while (last + 10 < end) {
      yield entries.slice(last, last + 10);
      last += 5;
    }
    yield entries.slice(Math.max(start, end - 10), end);
    start = end;
  }
}

export function vectorUnits(
  place: Place,
  rows: readonly WindowPost[],
  maxBytes = 256 * 1024,
  onSparse?: SparseWindow,
): VectorUnits {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) throw new RangeError("maxBytes");
  const posts = new Map<string, Entry>();
  for (const row of rows) {
    if (
      row.guildId !== place.guildId ||
      row.channelId !== place.channelId ||
      row.revision !== row.current ||
      row.erased ||
      row.inaccessible
    )
      continue;
    posts.set(row.id, entry(row));
  }
  const entries = [...posts.values()].sort(order);
  const images = entries.flatMap(({ post }) =>
    post.images
      .filter((x) => x.status === "saved")
      .map((x) => ({ messageId: post.id, attachmentId: x.id })),
  );
  const conversations: Conversation[] = [];
  const seen = new Set<string>();
  const skipped = new Set<string>();
  for (const window of windows(entries)) {
    for (let start = 0; start < window.length; ) {
      let end = start,
        remaining = maxBytes + 1;
      while (end < window.length) {
        const next = window[end];
        if (!next || next.size > remaining) break;
        remaining -= next.size;
        end++;
      }
      const primary = window.slice(start, end);
      const first = window[start];
      if (!first) break;
      if (!primary.length && start === window.length - 1) {
        const ref = first.post.reference;
        if (ref?.kind !== "reply" || !ref.id || ref.id === first.post.id || !posts.has(ref.id))
          break;
      }
      const result = primary.length ? collect(primary, posts, remaining, onSparse) : "limit";
      if (result === "limit" || (!result && end < window.length)) skipped.add(first.post.id);
      else if (result) {
        const key = result.primary.join(",");
        if (!seen.has(key)) {
          seen.add(key);
          conversations.push(result);
        }
      }
      if (end === window.length) break;
      // Keep context at a split, but always advance past an oversized entry.
      start = Math.max(start + 1, end - 1);
    }
  }
  return { images, conversations, skipped: Array.from(skipped, (id) => ({ id, reason: "limit" })) };
}
