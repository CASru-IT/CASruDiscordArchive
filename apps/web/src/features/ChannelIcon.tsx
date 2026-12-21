import type { Channel } from "@casru/api-client";
import { Folder, Hash, MessagesSquare } from "lucide-react";

const icons = { category: Folder, channel: Hash, thread: MessagesSquare };

export function ChannelIcon({ kind, size }: { kind: Channel["kind"]; size: number }) {
  return (
    <span className="channel-icon" aria-hidden="true">
      {Object.entries(icons).map(([type, Icon]) => (
        <Icon key={type} size={size} data-active={kind === type} />
      ))}
    </span>
  );
}
