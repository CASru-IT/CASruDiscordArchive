import type { Attachment } from "./attachments.js";

type Identity = { guildId: string; channelId: string; id: string };
export type Emoji = { id: string | null; name: string; animated: boolean };
export const emojiKey = (emoji: Pick<Emoji, "id" | "name">) => emoji.id ?? emoji.name;
// What a history page knows: totals only. The mark tells which live events are newer than it.
export type ReactionSummary = {
  mark: string;
  items: { emoji: Emoji; count: number; burst: number }[];
};
export type Reaction =
  | { action: "add" | "remove"; emoji: Emoji; userId: string; userName?: string; burst: boolean }
  // Without an emoji every reaction of the post is gone.
  | { action: "clear"; emoji?: Emoji };
// Custom emojis written in a body as <:name:id> or <a:name:id>.
export function contentEmojis(content: string): Emoji[] {
  return Array.from(content.matchAll(/<(a?):(\w+):(\d+)>/g), (m) => ({
    id: m[3] as string,
    name: m[2] as string,
    animated: m[1] === "a",
  }));
}
// Embeds and the like, kept as Discord sends them.
export type Extra = Record<string, unknown> | null;
export type Reference = { kind: "reply" | "forward"; id: string | null } | null;
export type Observation<File extends Attachment = Attachment> = Identity &
  (
    | {
        kind: "create";
        attachments?: File[];
        author: string;
        avatar?: string;
        content: string;
        createdAt: string;
        editedAt?: string;
        reference: Reference;
        reactions?: ReactionSummary;
        extra?: Extra;
      }
    | { kind: "edit"; attachments?: File[]; content?: string; editedAt: string; extra?: Extra }
    // What a post that was never edited carries besides its text, learnt after it arrived.
    | { kind: "preview"; extra: Extra }
    | { kind: "delete" }
    | ({ kind: "react" } & Reaction)
  );
