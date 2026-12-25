import type { Attachment } from "./attachments.js";

type Identity = { guildId: string; channelId: string; id: string };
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
      }
    | { kind: "edit"; attachments?: File[]; content?: string; editedAt: string }
    | { kind: "delete" }
  );
