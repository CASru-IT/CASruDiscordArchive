import type { Reactions } from "@casru/api-client";
import { useState } from "react";
import { api } from "../client";

type Emoji = Reactions["reactions"][number]["emoji"];

// Custom emojis show their saved copy, or the name when there is none.
export function EmojiMark({ emoji }: { emoji: Emoji }) {
  const [broken, setBroken] = useState(false);
  if (emoji.id && emoji.image && !broken)
    return (
      <img
        className="emoji-mark"
        src={api.emoji(emoji.id)}
        alt={`:${emoji.name}:`}
        onError={() => setBroken(true)}
      />
    );
  return <span className="emoji-mark">{emoji.id ? `:${emoji.name}:` : emoji.name}</span>;
}
