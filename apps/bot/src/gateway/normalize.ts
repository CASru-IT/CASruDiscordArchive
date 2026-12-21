import type { IncomingObservation as Observation } from "@casru/archive";
import { PermissionFlagsBits as flags } from "discord.js";
import { type DiscordFile, incomingFile } from "./attachment.js";

type Input = {
  id: string;
  guildId: string | null;
  channelId: string;
  content?: string | null;
  attachments?: Iterable<DiscordFile>;
  author?: { username: string } | null;
  createdTimestamp?: number;
  editedTimestamp?: number | null;
  reference?: { type?: number; messageId?: string | null | undefined } | null;
};
export function normalize(kind: Observation["kind"], input: Input): Observation | null {
  const { id, channelId, guildId, content, author, createdTimestamp, editedTimestamp, reference } =
    input;
  if (!guildId) return null;
  const key = { id, channelId, guildId };
  if (kind === "delete") return { ...key, kind };
  const files = input.attachments
    ? { attachments: Array.from(input.attachments, incomingFile) }
    : {};
  if (kind === "edit") {
    if (editedTimestamp == null || (content == null && !input.attachments)) return null;
    return {
      ...key,
      ...files,
      kind,
      ...(content == null ? {} : { content }),
      editedAt: new Date(editedTimestamp).toISOString(),
    };
  }
  if (content == null || !author || createdTimestamp === undefined) return null;
  return {
    ...key,
    ...files,
    kind,
    content,
    createdAt: new Date(createdTimestamp).toISOString(),
    ...(editedTimestamp == null ? {} : { editedAt: new Date(editedTimestamp).toISOString() }),
    author: author.username,
    reference: reference
      ? { kind: reference.type === 1 ? "forward" : "reply", id: reference.messageId ?? null }
      : null,
  };
}

export function access(permissions: bigint, contentIntent: boolean, source: "manual" | "live") {
  const required = flags.ViewChannel | (source === "manual" ? flags.ReadMessageHistory : 0n);
  return contentIntent && (permissions & required) === required;
}
export function retryAfter(error: { status: number; retry_after?: number }) {
  if (
    error.status !== 429 ||
    error.retry_after === undefined ||
    !Number.isFinite(error.retry_after) ||
    error.retry_after < 0
  )
    return null;
  return Math.ceil(error.retry_after * 1000);
}
