type Identity = { guildId: string; channelId: string; id: string };
export type Reference = { kind: "reply" | "forward"; id: string | null } | null;
export type Observation = Identity &
  (
    | {
        kind: "create";
        author: string;
        content: string;
        createdAt: string;
        editedAt?: string;
        reference: Reference;
      }
    | { kind: "edit"; content: string; editedAt: string }
    | { kind: "delete" }
  );
