import type { IncomingObservation as Observation } from "@casru/archive";
import { PermissionFlagsBits as flags } from "discord.js";
import { type DiscordFile, incomingFile } from "./attachment.js";

type Input = {
  id: string;
  guildId: string | null;
  channelId: string;
  content?: string | null;
  attachments?: Iterable<DiscordFile>;
  embeds?: readonly unknown[] | undefined;
  components?: readonly unknown[] | undefined;
  stickers?: Iterable<{ id: string; name: string }> | undefined;
  author?: { username: string; id?: string; avatar?: string | null; discriminator?: string } | null;
  createdTimestamp?: number;
  editedTimestamp?: number | null;
  reference?: { type?: number; messageId?: string | null | undefined } | null;
};
function portrait({ id, avatar, discriminator }: NonNullable<Input["author"]>) {
  if (!id || !/^[1-9]\d{0,19}$/.test(id)) return;
  if (avatar === null) {
    const index =
      discriminator && /^\d{4}$/.test(discriminator)
        ? Number(discriminator) % 5
        : Number((BigInt(id) >> 22n) % 6n);
    return `embed/avatars/${index}`;
  }
  if (avatar && /^(a_)?[a-f0-9]{32}$/.test(avatar)) return `avatars/${id}/${avatar}`;
}
// Addresses that expire or are signed for this reading are not part of the post.
function lasting(key: string, value: unknown) {
  if (key === "proxy_url" || key === "proxy_icon_url") return;
  if (typeof value !== "string") return value;
  // Only the addresses are rewritten; the words around them stay as they are.
  return value.replace(
    /https:\/\/(?:cdn\.discordapp\.com|media\.discordapp\.net)\/[\w\-.~%/?&=+:,@!*'$;#]*/g,
    (found) => {
      // Marks that end the sentence or close a format are not part of the address.
      const address = found.replace(/[.,:;!?*'~]+$/, "");
      const url = new URL(address);
      for (const name of ["ex", "is", "hm"]) url.searchParams.delete(name);
      return url.href + found.slice(address.length);
    },
  );
}
// Absent when the source says nothing about them, null when it says there are none.
function extras({ embeds, components, stickers }: Input) {
  if (!embeds && !components && !stickers) return {};
  const found = Object.entries({
    embeds,
    components,
    stickers: stickers && Array.from(stickers, ({ id, name }) => ({ id, name })),
  }).filter(([, list]) => list?.length);
  return {
    extra: found.length
      ? (JSON.parse(JSON.stringify(Object.fromEntries(found), lasting)) as Record<string, unknown>)
      : null,
  };
}
export function normalize(
  kind: Exclude<Observation["kind"], "react">,
  input: Input,
): Observation | null {
  const { id, channelId, guildId, content, author, createdTimestamp, editedTimestamp, reference } =
    input;
  if (!guildId) return null;
  const key = { id, channelId, guildId };
  if (kind === "delete") return { ...key, kind };
  if (kind === "preview") {
    const { extra } = extras(input);
    return extra ? { ...key, kind, extra } : null;
  }
  const files = input.attachments
    ? { attachments: Array.from(input.attachments, incomingFile) }
    : {};
  if (kind === "edit") {
    if (editedTimestamp == null || (content == null && !input.attachments)) return null;
    return {
      ...key,
      ...files,
      ...extras(input),
      kind,
      ...(content == null ? {} : { content }),
      editedAt: new Date(editedTimestamp).toISOString(),
    };
  }
  if (content == null || !author || createdTimestamp === undefined) return null;
  const avatar = portrait(author);
  return {
    ...key,
    ...files,
    ...extras(input),
    kind,
    content,
    createdAt: new Date(createdTimestamp).toISOString(),
    ...(editedTimestamp == null ? {} : { editedAt: new Date(editedTimestamp).toISOString() }),
    author: author.username,
    ...(avatar ? { avatar } : {}),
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
