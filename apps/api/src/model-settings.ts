import { AsyncLocalStorage } from "node:async_hooks";
import type { ModelSettings } from "@casru/search";
import type { TypeBoxTypeProvider } from "@fastify/type-provider-typebox";
import { verify } from "@node-rs/argon2";
import type { FastifyInstance } from "fastify";
import { Type as t } from "typebox";
import { cookieName, digest } from "./auth/session.js";
import { ok } from "./schemas.js";

const sessions = new AsyncLocalStorage<string>();
export const modelActor = () => sessions.getStore() ?? "api";
const fields = {
  purpose: t.Union([t.Literal("conversation"), t.Literal("image"), t.Literal("caption")]),
  url: t.String({ maxLength: 512 }),
  model: t.String({ maxLength: 160 }),
};
const input = t.Object(
  { ...fields, key: t.Optional(t.String({ maxLength: 2048 })) },
  { additionalProperties: false },
);
const targets = t.Array(
  t.Object({
    ...fields,
    dimensions: t.Integer({ minimum: 0, maximum: 16000 }),
    hasKey: t.Boolean(),
  }),
);
const revision = t.Integer({ minimum: 0 });
const headers = t.Object({ "x-casru": t.Literal("1") });
const errors = { 400: ok, 401: ok, 403: ok, 429: ok };
const config = { rateLimit: { max: 8, timeWindow: "1 minute" } };
export function registerModels(
  server: FastifyInstance,
  runtime: () => {
    models?: ModelSettings;
    passwordHash: string;
    credentials?: { current: () => Promise<string> };
  },
) {
  const app = server.withTypeProvider<TypeBoxTypeProvider>();
  const manager = () => {
    const models = runtime().models;
    if (!models) throw Error("モデル設定を利用できません");
    return models;
  };
  app.addHook("preHandler", (req, _reply, next) => {
    const token = req.cookies[cookieName(req.host)];
    if (token) sessions.run(digest("audit:" + token).slice(0, 20), next);
    else next();
  });
  app.get(
    "/api/models",
    {
      schema: {
        response: { 200: t.Object({ revision, targets, local: t.Array(t.String()) }), ...errors },
      },
    },
    () => manager().view(),
  );
  app.get(
    "/api/models/history",
    {
      schema: {
        querystring: t.Object({ before: t.Optional(t.String({ pattern: "^[1-9][0-9]{0,17}$" })) }),
        response: {
          200: t.Array(t.Record(t.String(), t.Union([t.String(), t.Number()]))),
          ...errors,
        },
      },
    },
    (req) => manager().history(req.query.before),
  );
  app.post(
    "/api/models/test",
    {
      config,
      bodyLimit: 12288,
      schema: {
        headers,
        body: t.Object({
          revision,
          reset: t.Optional(t.Boolean()),
          targets: t.Array(input, { minItems: 1, maxItems: 3 }),
        }),
        response: {
          200: t.Object({ token: t.String(), error: t.String(), changes: t.String(), targets }),
          ...errors,
        },
      },
    },
    (req) => manager().test(modelActor(), req.body.revision, req.body.targets, req.body.reset),
  );
  app.post(
    "/api/models/apply",
    {
      config,
      schema: {
        headers,
        body: t.Object({
          token: t.String({ pattern: "^[a-f0-9]{64}$" }),
          confirmed: t.Literal(true),
          password: t.String({ minLength: 1, maxLength: 256 }),
        }),
        response: { 200: ok, 409: ok, 422: ok, ...errors },
      },
    },
    async (req, reply) => {
      const access = runtime();
      const valid = await verify(
        access.credentials ? await access.credentials.current() : access.passwordHash,
        req.body.password,
      );
      if (!(await manager().apply(modelActor(), req.body.token, valid)))
        return reply.code(valid ? 409 : 422).send({ ok: false });
      return { ok: true };
    },
  );
}
