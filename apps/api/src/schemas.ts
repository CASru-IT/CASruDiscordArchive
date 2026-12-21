import { Type as t } from "typebox";

const id = t.String({ pattern: "^[1-9][0-9]{0,19}$" });
const nullable = t.Union([t.String(), t.Null()]);
export const guildPath = t.Object({ guildId: id });
export const nodePath = t.Object({ guildId: id, channelId: id });
export const rule = t.Union([t.Literal("inherit"), t.Literal("include"), t.Literal("exclude")]);
export const ok = t.Object({ ok: t.Boolean() });
export const guilds = t.Array(
  t.Object({
    id,
    name: t.String(),
    enabledSince: nullable,
    nodes: t.Array(
      t.Object({
        id,
        name: t.String(),
        parentId: nullable,
        kind: t.Union([t.Literal("category"), t.Literal("channel"), t.Literal("thread")]),
        rule,
        accessible: t.Boolean(),
        decision: t.Union([
          t.Literal("included"),
          t.Literal("excluded"),
          t.Literal("unknown"),
          t.Literal("denied"),
          t.Literal("disabled"),
        ]),
      }),
    ),
  }),
);
export const messages = t.Array(
  t.Object({
    id,
    author: t.String(),
    content: t.String(),
    createdAt: t.String(),
    edited: t.Boolean(),
    deletedAt: nullable,
  }),
);
