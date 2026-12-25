import type { Emoji } from "../domain/observation.js";

// A list of reacting people that manual capture has still to read.
export type PendingReaction = {
  messageId: string;
  emojiKey: string;
  emoji: { id: string | null; name: string };
  burst: boolean;
};
export type ReactionView = {
  emoji: Emoji & { image: boolean; key: string | null };
  count: number;
  users: { id: string; name: string | null }[];
};
export type ReactionChange = {
  at: Date;
  action: "add" | "remove";
  source: "live" | "sync";
  burst: boolean;
  emoji: Emoji & { image: boolean };
  user: { id: string; name: string | null } | null;
};
