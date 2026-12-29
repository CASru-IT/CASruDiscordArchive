import { Type as t } from "typebox";

const id = t.String({ pattern: "^[1-9][0-9]{0,19}$" });
const nullable = t.Union([t.String(), t.Null()]);
export const jobId = t.String({ format: "uuid" });
export const jobRequest = t.Object(
  {
    requestId: jobId,
    selection: t.Array(
      t.Object({ guildId: id, nodeId: t.Union([id, t.Null()]) }, { additionalProperties: false }),
      { minItems: 1 },
    ),
    limit: t.Union([t.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER }), t.Null()]),
  },
  { additionalProperties: false },
);
export const vectorOptions = t.Object(
  {
    kind: t.Union([t.Literal("conversation"), t.Literal("image")]),
    text: t.String({ pattern: "\\S", maxLength: 4096 }),
    limit: t.Optional(t.Integer({ minimum: 1, maximum: 100 })),
    order: t.Optional(t.Union([t.Literal("relevance"), t.Literal("oldest"), t.Literal("newest")])),
  },
  { additionalProperties: false },
);
export const vectorGroup = t.Object({
  id: t.String(),
  messageIds: t.Array(t.String()),
  matchedIds: t.Array(t.String()),
  replyIds: t.Array(t.String()),
  attachmentId: t.Optional(t.String()),
});
const exportScope = {
  selection: jobRequest.properties.selection,
  includeThreads: t.Optional(t.Boolean()),
};
export const exportRequest = t.Union([
  t.Object(
    {
      mode: t.Literal("search"),
      ...exportScope,
      selection: t.Array(jobRequest.properties.selection.items),
      condition: t.Any(),
      vector: t.Optional(vectorOptions),
      includeHistory: t.Optional(t.Boolean()),
    },
    { additionalProperties: false },
  ),
  t.Object({ mode: t.Literal("hierarchy"), ...exportScope }, { additionalProperties: false }),
]);
const count = t.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER });
export const updateRequest = t.Object(
  { selection: jobRequest.properties.selection, enabled: t.Boolean() },
  { additionalProperties: false },
);
export const updateStatus = t.Array(
  t.Object({
    guildId: id,
    channelId: id,
    enabledAt: t.String(),
    waiting: count,
    manual: count,
    running: count,
    reason: nullable,
    reasons: t.Array(t.Object({ code: t.String(), count })),
  }),
);
export const jobProgress = t.Array(
  t.Object({
    id: jobId,
    requestedAt: t.String(),
    limit: jobRequest.properties.limit,
    state: t.Union([
      t.Literal("queued"),
      t.Literal("running"),
      t.Literal("interrupted"),
      t.Literal("completed"),
      t.Literal("partial"),
    ]),
    targets: t.Array(
      t.Object({
        guildId: id,
        channelId: id,
        scanned: count,
        periodPercent: t.Integer({ minimum: 0, maximum: 100 }),
        added: count,
        reactions: t.Optional(count),
        state: t.Union([
          t.Literal("queued"),
          t.Literal("running"),
          t.Literal("interrupted"),
          t.Literal("completed"),
          t.Literal("skipped"),
        ]),
        reason: t.Union([
          t.Null(),
          t.Literal("limit"),
          t.Literal("end"),
          t.Literal("denied"),
          t.Literal("unknown"),
          t.Literal("excluded"),
          t.Literal("disabled"),
          t.Literal("interrupted"),
        ]),
      }),
    ),
  }),
);
export const vectorProgress = t.Array(
  t.Object({
    id: jobId,
    requestedAt: t.String(),
    limit: jobRequest.properties.limit,
    state: jobProgress.items.properties.state,
    reason: nullable,
    targets: t.Array(
      t.Object({
        guildId: id,
        channelId: id,
        done: t.Boolean(),
        generated: count,
        missing: count,
        reasons: t.Array(t.String()),
      }),
    ),
  }),
);
export const guildPath = t.Object({ guildId: id });
export const nodePath = t.Object({ guildId: id, channelId: id });
export const gapList = t.Array(
  t.Object({ from: t.String(), to: t.String(), places: t.Array(nodePath) }),
);
export const messagePath = t.Object({ guildId: id, channelId: id, messageId: id });
export const attachmentPath = t.Object({
  guildId: id,
  channelId: id,
  messageId: id,
  attachmentId: id,
});
export const attachmentPolicy = t.Object({
  maxBytes: t.Union([t.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER }), t.Null()]),
  excludedExtensions: t.Array(
    t.String({
      pattern: "^[a-zA-Z0-9][a-zA-Z0-9_+-]*(?:[.][a-zA-Z0-9][a-zA-Z0-9_+-]*)*$",
      maxLength: 50,
    }),
    { maxItems: 100 },
  ),
});
const attachment = t.Object({
  id,
  name: t.String(),
  size: t.Integer(),
  status: t.Union([
    t.Literal("saved"),
    t.Literal("pending"),
    t.Literal("oversize"),
    t.Literal("excluded"),
    t.Literal("failed"),
    t.Literal("interrupted"),
    t.Literal("full"),
  ]),
});
export const history = t.Array(
  t.Object({
    revision: t.Integer(),
    attachments: t.Array(attachment),
    at: t.String(),
    current: t.Boolean(),
    content: t.String(),
  }),
);
export const rule = t.Union([t.Literal("inherit"), t.Literal("include"), t.Literal("exclude")]);
export const ok = t.Object({ ok: t.Boolean() });
export const guilds = t.Array(
  t.Object({
    discord: t.Optional(t.Boolean()),
    icon: t.Optional(nullable),
    id,
    name: t.String(),
    enabledSince: nullable,
    source: t.Optional(
      t.Union([t.Literal("available"), t.Literal("unavailable"), t.Literal("left")]),
    ),
    nodes: t.Array(
      t.Object({
        id,
        name: t.String(),
        parentId: nullable,
        kind: t.Union([t.Literal("category"), t.Literal("channel"), t.Literal("thread")]),
        rule,
        accessible: t.Boolean(),
        removed: t.Optional(t.Boolean()),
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
export const cleanupStatus = t.Object({ pending: t.Integer({ minimum: 0 }) });
export const erased = t.Object({ blocked: t.Boolean(), pending: t.Integer({ minimum: 0 }) });
const emoji = t.Object({
  id: nullable,
  name: t.String(),
  animated: t.Boolean(),
  image: t.Boolean(),
});
const person = t.Object({ id, name: nullable });
const reactionList = t.Array(
  t.Object({ emoji, count: t.Integer({ minimum: 0 }), users: t.Array(person) }),
);
export const reactionDetail = t.Object({
  reactions: reactionList,
  history: t.Array(
    t.Object({
      at: t.String(),
      action: t.Union([t.Literal("add"), t.Literal("remove")]),
      source: t.Union([t.Literal("live"), t.Literal("sync")]),
      burst: t.Boolean(),
      emoji,
      user: t.Union([person, t.Null()]),
    }),
  ),
});
export const emojiPath = t.Object({ emojiId: id });
export const vectorMark = t.Optional(
  t.Object({ conversation: t.Boolean(), images: t.Array(t.String()) }),
);
export const messages = t.Array(
  t.Object({
    id,
    vectorMark,
    author: t.String(),
    avatar: t.Optional(nullable),
    referenceKind: t.Union([t.Literal("reply"), t.Literal("forward"), t.Null()]),
    referenceTarget: t.Union([t.Object({ guildId: id, channelId: id, id }), t.Null()]),
    content: t.String(),
    createdAt: t.String(),
    edited: t.Boolean(),
    deletedAt: nullable,
    reactions: reactionList,
    attachments: t.Array(attachment),
    extra: t.Union([t.Record(t.String(), t.Unknown()), t.Null()]),
  }),
);

const vectorRule = t.Union([t.Literal("include"), t.Literal("exclude")]);
export const vectorPolicyChange = t.Union([
  t.Object({ guildId: id, enabled: t.Boolean() }, { additionalProperties: false }),
  t.Object(
    { guildId: id, nodeId: id, rule: t.Union([vectorRule, t.Literal("inherit")]) },
    { additionalProperties: false },
  ),
]);
export const vectorPolicies = t.Array(
  t.Object({
    guildId: id,
    enabled: t.Boolean(),
    overrides: t.Array(t.Object({ nodeId: id, rule: vectorRule })),
  }),
);
