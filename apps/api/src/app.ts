import { Readable } from "node:stream";
import type {
  ArchivedFile,
  AttachmentPolicy,
  Bytes,
  ReactionChange,
  ReactionView,
} from "@casru/archive";
import type { JobProgress, JobRequest, Receipt, Resume } from "@casru/backfill";
import type { Database } from "@casru/db";
import {
  type CaptureGap,
  decide,
  type Guild,
  type Rule,
  type Selection,
  searchScope,
} from "@casru/scope";
import cookie from "@fastify/cookie";
import rateLimit from "@fastify/rate-limit";
import swagger from "@fastify/swagger";
import type { TypeBoxTypeProvider } from "@fastify/type-provider-typebox";
import { hash, verify } from "@node-rs/argon2";
import { eq, lte, sql } from "drizzle-orm";
import Fastify from "fastify";
import { type Static, Type as t } from "typebox";
import { sessions } from "./auth/schema.js";
import {
  active,
  cookieName,
  digest,
  lifetime,
  localHost,
  newToken,
  trustedRequest,
} from "./auth/session.js";
import { registerModels } from "./model-settings.js";
import {
  attachmentPath,
  attachmentPolicy,
  cleanupStatus,
  emojiPath,
  erased,
  exportRequest,
  gapList,
  guildPath,
  guilds,
  history,
  jobId,
  jobProgress,
  jobRequest,
  messagePath,
  messages,
  nodePath,
  ok,
  reactionDetail,
  rule,
  updateRequest,
  updateStatus,
  vectorGroup,
  vectorMark,
  vectorOptions,
  vectorPolicies,
  vectorPolicyChange,
  vectorProgress,
} from "./schemas.js";
import { registerUpdates } from "./updates.js";
import { vectorPage } from "./vector-search.js";

export { createExportService } from "./export-service.js";

const capacityStatus = t.Object({
  archiveBytes: t.Union([t.Number(), t.Null()]),
  source: t.Union([t.Literal("db"), t.Literal("attachments"), t.Literal("search")]),
  used: t.Union([t.Number(), t.Null()]),
  level: t.Union([t.Literal("normal"), t.Literal("warning"), t.Literal("text"), t.Literal("stop")]),
});
type Runtime = {
  models?: import("@casru/search").ModelSettings;
  vectorJobs: {
    policies: () => Promise<Static<typeof vectorPolicies>>;
    changePolicy: (input: Static<typeof vectorPolicyChange>) => Promise<boolean>;
    configure: (input: Static<typeof updateRequest>) => Promise<boolean>;
    updates: () => Promise<Static<typeof updateStatus>>;
    request: (input: JobRequest) => Promise<Receipt | "limited">;
    resume: (id: string) => Promise<Resume | "limited">;
    list: () => Promise<Static<typeof vectorProgress>>;
  };
  capacity: () => Static<typeof capacityStatus>;
  marks?: (ids: string[]) => Promise<Map<string, { conversation: boolean; images: string[] }>>;
  vectors?: import("./vector-search.js").Vectors;
  erasureCount: () => Promise<bigint>;
  searchContext?: (
    ids: string[],
    anchor?: string,
  ) => Promise<
    Map<string, { previous: string | null; files: Pick<ArchivedFile, "id" | "name" | "size">[] }>
  >;
  searchPosts: import("@casru/search").SearchService["page"];
  searchAuthors: (
    places: { guildId: string; channelId: string }[],
    query: string,
  ) => Promise<{ name: string; guildIds: string[] }[]>;
  listGaps: () => Promise<CaptureGap[]>;
  // Differs whenever saved data has changed since it was last read.
  changes?: () => string;
  listJobs: () => Promise<JobProgress[]>;
  resumeJob: (id: string) => Promise<Resume | "limited">;
  requestJob: (input: JobRequest) => Promise<Receipt | "limited">;
  erase: (
    guild: string,
    channel: string,
    message: string,
    prevent: boolean,
  ) => Promise<{ blocked: boolean; pending: number } | undefined>;
  pendingRemovals: () => Promise<number>;
  getPolicy: () => Promise<AttachmentPolicy>;
  setPolicy: (value: AttachmentPolicy) => Promise<AttachmentPolicy>;
  file: (
    guild: string,
    channel: string,
    message: string,
    file: string,
  ) => Promise<{ bytes: Bytes; name: string; size: number } | undefined>;
  exportArchive: (
    input: Static<typeof exportRequest>,
    signal: AbortSignal,
  ) => Promise<
    | { kind: "stream"; output: Bytes }
    | { kind: "unknown"; unknown: Selection[] }
    | { kind: "error"; status: 422 | 503 | 504 }
    | { kind: "search_error"; failure: import("@casru/search").SearchFailure }
  >;
  discord?: boolean;
  simulate: import("@casru/simulator").Simulate;
  db: Database;
  passwordHash: string;
  credentials?: ReturnType<typeof import("@casru/db").credentialStore>;
  listGuilds: () => Promise<Guild[]>;
  enable: (guildId: string, value: boolean) => Promise<boolean>;
  setRule: (guildId: string, nodeId: string, rule: Rule) => Promise<boolean>;
  history: (
    guildId: string,
    channelId: string,
    id: string,
  ) => Promise<
    { revision: number; attachments: ArchivedFile[]; at: Date; current: boolean; content: string }[]
  >;
  timeline: (
    guildId: string,
    channelId: string,
    around?: string,
  ) => Promise<
    | {
        id: string;
        author: string;
        referenceKind: "reply" | "forward" | null;
        referenceTarget: { guildId: string; channelId: string; id: string } | null;
        content: string;
        createdAt: Date;
        deletedAt: Date | null;
        edited: boolean;
        reactions?: ReactionView[];
        attachments?: ArchivedFile[];
        extra?: Record<string, unknown> | null;
      }[]
    | null
  >;
  reactions?: (
    guildId: string,
    channelId: string,
    id: string,
  ) => Promise<{ reactions: ReactionView[]; history: ReactionChange[] } | undefined>;
  emoji?: (id: string) => Promise<{ animated: boolean; bytes: Bytes } | undefined>;
};
const reactionView = ({ emoji: { key: _key, ...emoji }, ...reaction }: ReactionView) => ({
  ...reaction,
  emoji,
});
const writeHeaders = t.Object({ "x-casru": t.Literal("1") });
const authErrors = { 401: ok, 403: ok };
const invalidCursor = t.Object({ ok: t.Literal(false), code: t.Literal("invalid_cursor") });
const invalidCondition = t.Object({
  ok: t.Literal(false),
  code: t.Literal("invalid_condition"),
  issues: t.Array(t.Object({ code: t.String(), path: t.String(), message: t.String() })),
});
const invalidScope = t.Object({
  ok: t.Literal(false),
  code: t.Literal("invalid_scope"),
  reason: t.Union([t.Literal("empty"), t.Literal("unknown")]),
  unknown: t.Array(t.Object({ guildId: t.String(), nodeId: t.Union([t.String(), t.Null()]) })),
});
const expiredSearch = t.Object({ ok: t.Literal(false), code: t.Literal("expired") });
const unavailableSearch = t.Object({ ok: t.Literal(false), code: t.Literal("unavailable") });
const timeoutSearch = t.Object({ ok: t.Literal(false), code: t.Literal("timeout") });

function searchFailureStatus(failure: import("@casru/search").SearchFailure) {
  return failure.code === "expired"
    ? 410
    : failure.code === "unavailable"
      ? 503
      : failure.code === "timeout"
        ? 504
        : 422;
}
function searchFailureBody(failure: import("@casru/search").SearchFailure) {
  return failure.code === "invalid_condition"
    ? { ...failure, issues: [...failure.issues] }
    : failure;
}

const cookieOptions = { httpOnly: true, sameSite: "strict", path: "/api" } as const;
const nodeRoute = "/api/guilds/:guildId/channels/:channelId";
const loginRoute = "/api/session";
const healthRoute = "/api/health";

export async function buildApp(runtime?: Runtime) {
  const getRuntime = () => {
    if (!runtime) throw Error("API接続設定が必要です");
    return runtime;
  };
  const app = Fastify({
    bodyLimit: 4096,
    logger: false,
    ajv: { customOptions: { coerceTypes: false } },
  }).withTypeProvider<TypeBoxTypeProvider>();
  await app.register(swagger, {
    openapi: { openapi: "3.1.0", info: { title: "CASruDiscordArchive", version: "0.1.0" } },
  });
  await app.register(cookie);
  await app.register(rateLimit, { global: false });
  app.setErrorHandler((error, _, reply) => {
    const status = error instanceof Error && "statusCode" in error ? Number(error.statusCode) : 500;
    return reply.code(status >= 400 && status < 500 ? status : 500).send({ ok: false });
  });
  app.addHook("onRequest", async (req, reply) => {
    reply.header("Cache-Control", "no-store");
    const host = req.headers.host ?? "";
    if (
      !localHost(host) ||
      (req.method !== "GET" && !trustedRequest(host, req.headers.origin, req.headers["x-casru"]))
    ) {
      return reply.code(403).send({ ok: false });
    }
    const route = req.routeOptions.url;
    if (route === healthRoute || (route === loginRoute && req.method === "POST")) return;
    const token = req.cookies[cookieName(host)];
    if (token?.startsWith("probe.")) {
      if (
        req.method === "GET" &&
        /^\/api\/guilds(?:\/[0-9]+\/channels\/[0-9]+\/messages\/[0-9]+)?$/.test(req.url)
      ) {
        const id = "probe:" + digest(req.url + ":" + token);
        const consumed = await getRuntime().db.execute(
          sql`delete from admin_sessions where digest=${id} and expires_at>clock_timestamp() returning digest`,
        );
        if (consumed.length === 1) return;
      }
      return reply.code(401).send({ ok: false });
    }
    if (token) {
      const [session] = await getRuntime()
        .db.select()
        .from(sessions)
        .where(eq(sessions.digest, digest(token)));
      if (active(session?.expires)) return;
    }
    return reply.code(401).send({ ok: false });
  });
  registerModels(app, getRuntime);
  app.get(
    "/api/credentials",
    {
      schema: {
        response: {
          200: t.Object({
            revision: t.Integer(),
            discord: t.Boolean(),
            state: t.String(),
            botId: t.Union([t.String(), t.Null()]),
          }),
          ...authErrors,
        },
      },
    },
    async () => {
      const { credentials, discord } = getRuntime();
      if (!credentials) throw Error("設定を取得できません");
      return { ...(await credentials.status()), discord: !!discord };
    },
  );
  for (const kind of ["password", "bot"] as const) {
    app.post(
      "/api/credentials/" + kind,
      {
        config: { rateLimit: { max: 5, timeWindow: "1 minute" } },
        schema: {
          headers: writeHeaders,
          body: t.Object(
            {
              revision: t.Integer({ minimum: 0 }),
              password: t.String({ minLength: 1, maxLength: 256 }),
              value: t.String({ minLength: 16, maxLength: kind === "bot" ? 512 : 256 }),
            },
            { additionalProperties: false },
          ),
          response: { 200: ok, 409: ok, 422: ok, 429: ok, ...authErrors },
        },
      },
      async (req, reply) => {
        const { credentials, discord } = getRuntime();
        if (!credentials || (kind === "bot" && !discord))
          return reply.code(403).send({ ok: false });
        const { password, value, revision } = req.body;
        const checked = await credentials.current();
        if (
          value !== value.trim() ||
          value === password ||
          (kind === "bot" && !/^[A-Za-z0-9_.-]+$/.test(value)) ||
          !(await verify(checked, password))
        )
          return reply.code(422).send({ ok: false });
        const stored =
          kind === "bot"
            ? value
            : await hash(value, { algorithm: 2, memoryCost: 19456, timeCost: 2, parallelism: 1 });
        const name = cookieName(req.host);
        if (
          !(await credentials.update(
            kind,
            stored,
            revision,
            checked,
            digest(req.cookies[name] ?? ""),
          ))
        )
          return reply.code(409).send({ ok: false });
        if (kind === "password") reply.clearCookie(name, cookieOptions);
        return { ok: true };
      },
    );
  }
  registerUpdates(app);
  app.get(healthRoute, { schema: { hide: true } }, async () => {
    if (runtime) await runtime.db.execute(sql`select 1 from admin_sessions limit 1`);
    return { ok: true };
  });
  app.post(
    loginRoute,
    {
      config: { rateLimit: { max: 8, timeWindow: "1 minute" } },
      schema: {
        headers: writeHeaders,
        body: t.Object({ password: t.String({ minLength: 1, maxLength: 256 }) }),
        response: { 200: ok, ...authErrors, 429: ok },
      },
    },
    async (req, reply) => {
      const { db, credentials } = getRuntime();
      const passwordHash = credentials ? await credentials.current() : getRuntime().passwordHash;
      if (!(await verify(passwordHash, req.body.password)))
        return reply.code(401).send({ ok: false });
      const token = newToken();
      if (credentials) {
        if (
          !(await credentials.login(
            passwordHash,
            digest(token),
            new Date(Date.now() + lifetime * 1000),
          ))
        )
          return reply.code(401).send({ ok: false });
      } else {
        await db.delete(sessions).where(lte(sessions.expires, new Date()));
        await db
          .insert(sessions)
          .values({ digest: digest(token), expires: new Date(Date.now() + lifetime * 1000) });
      }
      reply.setCookie(cookieName(req.host), token, { ...cookieOptions, maxAge: lifetime });
      return { ok: true };
    },
  );
  app.delete(
    loginRoute,
    { schema: { headers: writeHeaders, response: { 200: ok, ...authErrors } } },
    async (req, reply) => {
      await getRuntime()
        .db.delete(sessions)
        .where(eq(sessions.digest, digest(req.cookies[cookieName(req.host)] ?? "")));
      reply.clearCookie(cookieName(req.host), cookieOptions);
      return { ok: true };
    },
  );
  app.post(
    "/api/search/vector-marks",
    {
      schema: {
        headers: writeHeaders,
        body: t.Object({
          ids: t.Array(t.String({ pattern: "^[1-9][0-9]{0,19}$" }), { minItems: 1, maxItems: 200 }),
        }),
        response: {
          200: t.Record(
            t.String(),
            t.Object({ conversation: t.Boolean(), images: t.Array(t.String()) }),
          ),
          ...authErrors,
        },
      },
    },
    async (req) => Object.fromEntries((await getRuntime().marks?.(req.body.ids)) ?? []),
  );
  app.post(
    "/api/search/authors",
    {
      bodyLimit: 131072,
      schema: {
        headers: writeHeaders,
        body: t.Object({
          scope: t.Object({
            selection: t.Array(
              t.Object({ guildId: t.String(), nodeId: t.Union([t.String(), t.Null()]) }),
            ),
            includeThreads: t.Optional(t.Boolean()),
          }),
          query: t.String({ maxLength: 100 }),
        }),
        response: {
          200: t.Object({
            authors: t.Array(t.Object({ name: t.String(), guildIds: t.Array(t.String()) })),
          }),
          422: ok,
          ...authErrors,
        },
      },
    },
    async (req, reply) => {
      const { scope, query } = req.body;
      const resolved = searchScope(await getRuntime().listGuilds(), scope.selection, {
        includeThreads: scope.includeThreads ?? true,
      });
      if (resolved.unknown.length || !resolved.places.length)
        return reply.code(422).send({ ok: false });
      return { authors: await getRuntime().searchAuthors(resolved.places, query) };
    },
  );
  app.post(
    "/api/search",
    {
      bodyLimit: 1048576,
      schema: {
        headers: t.Object({
          ...writeHeaders.properties,
          "x-casru-content": t.Optional(t.Literal("1")),
        }),
        body: t.Object({
          scope: t.Object({
            selection: t.Array(
              t.Object({ guildId: t.String(), nodeId: t.Union([t.String(), t.Null()]) }),
            ),
            includeThreads: t.Optional(t.Boolean()),
          }),
          condition: t.Any(),
          vector: t.Optional(vectorOptions),
          includeHistory: t.Optional(t.Boolean()),
          anchorId: t.Optional(t.String({ pattern: "^[0-9]{1,20}$" })),
          cursor: t.Optional(t.Union([t.String(), t.Null()])),
        }),
        response: {
          200: t.Object({
            ok: t.Literal(true),
            groups: t.Optional(t.Array(vectorGroup)),
            hits: t.Array(
              t.Union([
                t.Object({
                  id: t.String(),
                  guildId: t.String(),
                  channelId: t.String(),
                  author: t.String(),
                  avatar: t.Optional(t.Union([t.String(), t.Null()])),
                  content: t.String(),
                  createdAt: t.String({ format: "date-time" }),
                  deletedAt: t.Union([t.String({ format: "date-time" }), t.Null()]),
                  edited: t.Boolean(),
                  vectorMark,
                  neighbors: t.Optional(t.Array(t.String())),
                  files: t.Optional(
                    t.Array(t.Object({ id: t.String(), name: t.String(), size: t.Number() })),
                  ),
                }),
                t.Object({ id: t.String(), guildId: t.String(), channelId: t.String() }),
              ]),
            ),
            count: t.Optional(t.Integer()),
            nextCursor: t.Union([t.String(), t.Null()]),
            indexPending: t.Boolean(),
          }),
          400: ok,
          401: ok,
          403: ok,
          410: expiredSearch,
          422: t.Union([invalidCursor, invalidCondition, invalidScope]),
          503: unavailableSearch,
          504: timeoutSearch,
        },
      },
    },
    async (req, reply) => {
      const { cursor, anchorId, ...criteria } = req.body;
      const { searchContext: context, erasureCount } = getRuntime();
      const unavailable = () => reply.code(503).send({ ok: false, code: "unavailable" });
      try {
        const before = context ? await erasureCount() : undefined;
        const result = criteria.vector
          ? await vectorPage(
              getRuntime().vectors,
              criteria.scope,
              criteria.vector,
              criteria.condition,
              cursor,
            )
          : await getRuntime().searchPosts(criteria, cursor);
        if (!result.ok)
          return reply.code(searchFailureStatus(result)).send(searchFailureBody(result));
        if (req.headers["x-casru-content"] !== "1") {
          const { nextCursor, indexPending, hits } = result;
          if (context && (await erasureCount()) !== before) return unavailable();
          return {
            ok: true as const,
            nextCursor,
            indexPending,
            count: hits.length,
            hits: hits.map(({ id, guildId, channelId }) => ({ id, guildId, channelId })),
          };
        }
        if (!context || !result.hits.length) return result;
        const ids = result.hits.map((hit) => hit.id);
        const anchor = cursor ? anchorId : undefined;
        const rows = await context(ids, anchor);
        const marks = await getRuntime().marks?.(ids);
        if (ids.some((id) => !rows.has(id)) || (await erasureCount()) !== before)
          return unavailable();
        const neighbors = new Map<string, string[]>(ids.map((id) => [id, []]));
        if (anchor) neighbors.set(anchor, []);
        for (const [id, { previous }] of rows) {
          if (previous && neighbors.has(previous) && neighbors.has(id)) {
            neighbors.get(previous)?.push(id);
            neighbors.get(id)?.push(previous);
          }
        }
        return {
          ...result,
          hits: result.hits.map((hit) => ({
            ...hit,
            ...markFor(marks, hit.id),
            neighbors: neighbors.get(hit.id) ?? [],
            ...(!criteria.vector ? { files: rows.get(hit.id)?.files ?? [] } : {}),
          })),
        };
      } catch {
        return unavailable();
      }
    },
  );
  app.get(
    "/api/capacity",
    { schema: { response: { 200: capacityStatus, ...authErrors } } },
    async () => getRuntime().capacity(),
  );
  app.get(
    "/api/changes",
    { schema: { response: { 200: t.Object({ version: t.String() }), ...authErrors } } },
    async () => ({ version: getRuntime().changes?.() ?? "" }),
  );
  app.get("/api/capture-gaps", { schema: { response: { 200: gapList, ...authErrors } } }, () =>
    getRuntime().listGaps(),
  );

  app.get(
    "/api/vector-policies",
    { schema: { response: { 200: vectorPolicies, ...authErrors } } },
    () => getRuntime().vectorJobs.policies(),
  );
  app.put(
    "/api/vector-policies",
    {
      schema: {
        body: vectorPolicyChange,
        headers: writeHeaders,
        response: { 200: ok, 400: ok, 422: ok, ...authErrors },
      },
    },
    async (req, reply) => {
      const updated = await getRuntime().vectorJobs.changePolicy(req.body);
      return reply.code(updated ? 200 : 422).send({ ok: updated });
    },
  );
  app.get(
    "/api/vector-updates",
    { schema: { response: { 200: updateStatus, ...authErrors } } },
    () => getRuntime().vectorJobs.updates(),
  );
  app.put(
    "/api/vector-updates",
    {
      schema: {
        body: updateRequest,
        headers: writeHeaders,
        response: { 200: ok, 400: ok, 422: ok, ...authErrors },
      },
    },
    async (req, reply) => {
      const updated = await getRuntime().vectorJobs.configure(req.body);
      return reply.code(updated ? 200 : 422).send({ ok: updated });
    },
  );
  app.get(
    "/api/vector-jobs",
    { schema: { response: { 200: vectorProgress, ...authErrors } } },
    () => getRuntime().vectorJobs.list(),
  );
  const accepted = { 202: t.Object({ id: jobId }), 400: ok, 409: ok, 503: ok, ...authErrors };
  app.post(
    "/api/vector-jobs",
    {
      bodyLimit: 1024 * 1024,
      schema: { headers: writeHeaders, body: jobRequest, response: { ...accepted, 422: ok } },
    },
    async (req, reply) => {
      const result = await getRuntime().vectorJobs.request(req.body);
      if (typeof result === "string")
        return reply
          .code(result === "limited" ? 503 : result === "conflict" ? 409 : 422)
          .send({ ok: false });
      return reply.code(202).send(result);
    },
  );
  app.post(
    "/api/vector-jobs/:id/resume",
    {
      schema: {
        headers: writeHeaders,
        params: t.Object({ id: jobId }),
        response: { ...accepted, 404: ok },
      },
    },
    async (req, reply) => {
      const result = await getRuntime().vectorJobs.resume(req.params.id);
      if (typeof result === "string")
        return reply
          .code(result === "limited" ? 503 : result === "conflict" ? 409 : 404)
          .send({ ok: false });
      return reply.code(202).send(result);
    },
  );
  app.get("/api/backup-jobs", { schema: { response: { 200: jobProgress, ...authErrors } } }, () =>
    getRuntime().listJobs(),
  );
  app.post(
    "/api/backup-jobs/:id/resume",
    {
      schema: {
        params: t.Object({ id: jobId }),
        headers: writeHeaders,
        response: {
          202: t.Object({ id: jobId }),
          400: ok,
          404: ok,
          409: ok,
          503: ok,
          ...authErrors,
        },
      },
    },
    async (req, reply) => {
      const result = await getRuntime().resumeJob(req.params.id);
      if (result === "limited") return reply.code(503).send({ ok: false });
      if (result === "missing") return reply.code(404).send({ ok: false });
      if (result === "conflict") return reply.code(409).send({ ok: false });
      return reply.code(202).send(result);
    },
  );
  app.post(
    "/api/backup-jobs",
    {
      bodyLimit: 1024 * 1024,
      schema: {
        headers: writeHeaders,
        body: jobRequest,
        response: {
          202: t.Object({ id: jobId }),
          400: ok,
          409: ok,
          503: ok,
          422: ok,
          ...authErrors,
        },
      },
    },
    async (req, reply) => {
      const result = await getRuntime().requestJob(req.body);
      if (result === "limited") return reply.code(503).send({ ok: false });
      if (result === "conflict") return reply.code(409).send({ ok: false });
      if (result === "invalid") return reply.code(422).send({ ok: false });
      return reply.code(202).send(result);
    },
  );
  app.get("/api/guilds", { schema: { response: { 200: guilds, ...authErrors } } }, async () => {
    const all = await getRuntime().listGuilds();
    return all.map((guild) => ({
      ...guild,
      ...(getRuntime().discord ? { discord: true } : {}),
      nodes: guild.nodes.map((node) => ({ ...node, decision: decide(guild, node.id) })),
    }));
  });
  app.put(
    "/api/guilds/:guildId",
    {
      schema: {
        params: guildPath,
        headers: writeHeaders,
        body: t.Object({ enabled: t.Boolean() }),
        response: { 200: ok, 404: ok, ...authErrors },
      },
    },
    async (req, reply) => {
      if (!(await getRuntime().enable(req.params.guildId, req.body.enabled)))
        return reply.code(404).send({ ok: false });
      return { ok: true };
    },
  );
  app.put(
    `${nodeRoute}/rule`,
    {
      schema: {
        params: nodePath,
        headers: writeHeaders,
        body: t.Object({ rule }),
        response: { 200: ok, 404: ok, ...authErrors },
      },
    },
    async (req, reply) => {
      const { guildId, channelId } = req.params;
      if (!(await getRuntime().setRule(guildId, channelId, req.body.rule)))
        return reply.code(404).send({ ok: false });
      return { ok: true };
    },
  );
  app.get(
    `${nodeRoute}/messages`,
    {
      schema: {
        params: nodePath,
        querystring: t.Object({ around: t.Optional(t.String({ pattern: "^[0-9]+$" })) }),
        response: { 200: messages, 404: ok, ...authErrors },
      },
    },
    async (req, reply) => {
      const { guildId, channelId } = req.params;
      const rows = await getRuntime().timeline(guildId, channelId, req.query.around);
      if (!rows) return reply.code(404).send({ ok: false });
      const marks = await getRuntime().marks?.(rows.map((row) => row.id));
      return rows.reverse().map((row) => ({
        ...markFor(marks, row.id),
        ...row,
        reactions: (row.reactions ?? []).map(reactionView),
        attachments: row.attachments ?? [],
        extra: row.extra ?? null,
        createdAt: row.createdAt.toISOString(),
        deletedAt: row.deletedAt?.toISOString() ?? null,
      }));
    },
  );
  app.get(
    `${nodeRoute}/messages/:messageId`,
    { schema: { params: messagePath, response: { 200: history, 404: ok, ...authErrors } } },
    async (req, reply) => {
      const { guildId, channelId, messageId } = req.params;
      const versions = await getRuntime().history(guildId, channelId, messageId);
      if (!versions.length) return reply.code(404).send({ ok: false });
      return versions.map((version) => ({ ...version, at: version.at.toISOString() }));
    },
  );
  app.get(
    `${nodeRoute}/messages/:messageId/reactions`,
    { schema: { params: messagePath, response: { 200: reactionDetail, 404: ok, ...authErrors } } },
    async (req, reply) => {
      const { guildId, channelId, messageId } = req.params;
      const detail = await getRuntime().reactions?.(guildId, channelId, messageId);
      if (!detail) return reply.code(404).send({ ok: false });
      return {
        reactions: detail.reactions.map(reactionView),
        history: detail.history.map((change) => ({ ...change, at: change.at.toISOString() })),
      };
    },
  );
  app.get(
    "/api/emojis/:emojiId",
    {
      schema: {
        params: emojiPath,
        response: {
          200: t.Unsafe<Readable>({ type: "string", format: "binary" }),
          404: ok,
          ...authErrors,
        },
        produces: ["image/png", "image/gif"],
      },
    },
    async (req, reply) => {
      const emoji = await getRuntime().emoji?.(req.params.emojiId);
      if (!emoji) return reply.code(404).send({ ok: false });
      return reply
        .type(emoji.animated ? "image/gif" : "image/png")
        .header("x-content-type-options", "nosniff")
        .send(Readable.from(emoji.bytes, { objectMode: false }));
    },
  );
  const issue = t.Object({
    guildId: t.String(),
    channelId: t.String(),
    messageId: t.String(),
    id: t.String(),
    name: t.String(),
    status: t.Union([t.Literal("failed"), t.Literal("full"), t.Literal("interrupted")]),
  });
  app.get(
    "/api/attachment-failures",
    {
      schema: {
        querystring: t.Object({
          before: t.Optional(t.String({ pattern: "^[0-9]{1,20}:[0-9]{1,20}$" })),
        }),
        response: { 200: t.Array(issue), ...authErrors },
      },
    },
    async (req) => {
      const [post, file] = req.query.before?.split(":") ?? [];
      const cursor = post && file ? sql`and (a.message_id,a.id)<(${post},${file})` : sql``;
      const rows = await getRuntime().db.execute(sql`
      select m.guild_id as "guildId", m.channel_id as "channelId", a.message_id as "messageId",a.id,a.name,a.status
      from attachments a inner join messages m on m.id=a.message_id
      where a.status in ('failed','full','interrupted') ${cursor}
      order by a.message_id desc,a.id desc limit 30`);
      return Array.from(rows) as Static<typeof issue>[];
    },
  );
  app.get(
    "/api/attachment-cleanup",
    { schema: { response: { 200: cleanupStatus, ...authErrors } } },
    async () => ({ pending: await getRuntime().pendingRemovals() }),
  );
  const eraseSchema = {
    params: messagePath,
    headers: t.Object({
      ...writeHeaders.properties,
      "x-casru-execute": t.Optional(t.Literal("1")),
    }),
    response: {
      200: t.Union([
        erased,
        t.Object({ ...messagePath.properties, prevent: t.Boolean(), execute: t.Literal(false) }),
      ]),
      404: ok,
      ...authErrors,
    },
  };
  const messageRoute = `${nodeRoute}/messages/:messageId`;
  for (const [method, url, prevent] of [
    ["DELETE", messageRoute, false],
    ["POST", `${messageRoute}/erasure`, true],
  ] as const) {
    app.route({
      method,
      url,
      schema: eraseSchema,
      handler: async (req, reply) => {
        const { guildId, channelId, messageId } = req.params;
        if (req.headers["x-casru-execute"] !== "1")
          return { guildId, channelId, messageId, prevent, execute: false as const };
        const result = await getRuntime().erase(guildId, channelId, messageId, prevent);
        if (!result) return reply.code(404).send({ ok: false });
        return result;
      },
    });
  }
  app.get(
    "/api/attachment-policy",
    { schema: { response: { 200: attachmentPolicy, ...authErrors } } },
    async () => getRuntime().getPolicy(),
  );
  app.put(
    "/api/attachment-policy",
    {
      schema: {
        headers: writeHeaders,
        body: attachmentPolicy,
        response: { 200: attachmentPolicy, ...authErrors },
      },
    },
    async (req) => getRuntime().setPolicy(req.body),
  );
  app.get(
    `${nodeRoute}/messages/:messageId/attachments/:attachmentId`,
    {
      schema: {
        params: attachmentPath,
        response: {
          200: t.Unsafe<Readable>({ type: "string", format: "binary" }),
          404: ok,
          ...authErrors,
        },
        produces: ["application/octet-stream"],
      },
    },
    async (req, reply) => {
      const { guildId, channelId, messageId, attachmentId } = req.params;
      const file = await getRuntime().file(guildId, channelId, messageId, attachmentId);
      if (!file) return reply.code(404).send({ ok: false });
      const name = encodeURIComponent(file.name.replace(/[\\/]/g, "_"))
        .replaceAll("'", "%27")
        .replaceAll("*", "%2A");
      return reply
        .type("application/octet-stream")
        .header("X-Content-Type-Options", "nosniff")
        .header("Content-Length", file.size)
        .header("Content-Disposition", `attachment; filename*=UTF-8''${name}`)
        .send(Readable.from(file.bytes));
    },
  );
  app.post(
    "/api/exports",
    {
      bodyLimit: 1024 * 1024,
      schema: {
        headers: t.Object({ ...writeHeaders.properties, "x-casru-export": t.Literal("1") }),
        body: exportRequest,
        response: {
          200: t.Unsafe<Readable>({
            content: { "application/zip": { schema: { type: "string", format: "binary" } } },
          }),
          400: ok,
          410: expiredSearch,
          422: t.Union([invalidCursor, invalidCondition, invalidScope, ok]),
          503: t.Union([unavailableSearch, ok]),
          504: t.Union([timeoutSearch, ok]),
          ...authErrors,
        },
      },
    },
    async (req, reply) => {
      const disconnected = new AbortController();
      reply.raw.once("close", () => {
        if (!reply.raw.writableFinished) disconnected.abort();
      });
      const result = await getRuntime().exportArchive(req.body, disconnected.signal);
      if (result.kind === "unknown") return reply.code(422).send({ ok: false });
      if (result.kind === "error") return reply.code(result.status).send({ ok: false });
      if (result.kind === "search_error") {
        return reply
          .code(searchFailureStatus(result.failure))
          .send(searchFailureBody(result.failure));
      }
      return (
        reply
          .type("application/zip")
          .header("X-Content-Type-Options", "nosniff")
          .header("Content-Disposition", 'attachment; filename="casru-export.zip"')
          // Nginx would otherwise read ahead of a slow receiver into a temporary file.
          .header("X-Accel-Buffering", "no")
          .send(Readable.from(result.output, { objectMode: false }))
      );
    },
  );
  if (!runtime?.discord)
    app.post(
      `${nodeRoute}/simulate`,
      {
        schema: {
          params: nodePath,
          headers: writeHeaders,
          response: { 200: t.Object({ saved: t.Boolean() }), ...authErrors },
        },
      },
      async (req) => ({
        saved: await getRuntime().simulate(req.params.guildId, req.params.channelId),
      }),
    );
  return app;
}

function markFor(
  marks: Map<string, { conversation: boolean; images: string[] }> | undefined,
  id: string,
) {
  const vectorMark = marks?.get(id);
  return vectorMark ? { vectorMark } : {};
}
