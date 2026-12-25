import type { Message } from "@casru/api-client";
import { DiscordImage } from "./DiscordImage";

const timestamp = new Intl.DateTimeFormat("ja-JP", {
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

export function Avatar({ author, avatar }: Pick<Message, "author" | "avatar">) {
  return (
    <span className="avatar" aria-hidden="true">
      <span>{Array.from(author)[0]}</span>
      <DiscordImage key={avatar} path={avatar} />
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
