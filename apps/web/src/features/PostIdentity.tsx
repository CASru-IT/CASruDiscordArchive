import type { Message } from "@casru/api-client";

const timestamp = new Intl.DateTimeFormat("ja-JP", {
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

export function Avatar({ author }: { author: string }) {
  return (
    <span className="avatar" aria-hidden="true">
      {Array.from(author)[0]}
    </span>
  );
}

export function PostIdentity({
  post,
}: {
  post: Pick<Message, "author" | "createdAt" | "edited" | "deletedAt">;
}) {
  return (
    <span className="post-identity">
      <b>{post.author}</b>
      <time dateTime={post.createdAt}>{timestamp.format(new Date(post.createdAt))}</time>
      {post.edited && <small>編集済み</small>}
      {post.deletedAt && <small className="removed">Discordで削除済み</small>}
    </span>
  );
}
