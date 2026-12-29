import type { Message } from "@casru/api-client";
import { Waypoints } from "lucide-react";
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
  post: Pick<Message, "author" | "createdAt" | "edited" | "deletedAt"> & {
    vectorMark?: Message["vectorMark"] | undefined;
  };
}) {
  return (
    <span className="post-identity">
      <b>{post.author}</b>
      <time dateTime={post.createdAt}>{timestamp.format(new Date(post.createdAt))}</time>
      {post.vectorMark?.conversation && <VectorIcon />}
      {post.edited && <small>編集済み</small>}
      {post.deletedAt && <small className="removed">Discordで削除済み</small>}
    </span>
  );
}

export function VectorIcon({ image = false }: { image?: boolean }) {
  const label = image ? "画像検索用にベクトル化済み" : "意味検索用にベクトル化済み";
  return (
    <span role="img" aria-label={label} title={label} className="vector-icon" data-image={image}>
      <Waypoints size={15} strokeWidth={2} aria-hidden="true" />
    </span>
  );
}
