import { request } from "node:http";
import type { TypeBoxTypeProvider } from "@fastify/type-provider-typebox";
import type { FastifyInstance } from "fastify";
import { Type as t } from "typebox";
import { ok } from "./schemas.js";

const update = t.Object({
  current: t.String(),
  latest: t.String(),
  sha: t.String(),
  notes: t.String(),
  changed: t.Array(t.String()),
  migration: t.Boolean(),
  backup: t.Boolean(),
  busy: t.Boolean(),
  blocked: t.Boolean(),
  message: t.String(),
});
const target = t.Object(
  {
    tag: t.String({ pattern: "^v[0-9]+[.][0-9]+[.][0-9]+$", maxLength: 80 }),
    sha: t.String({ pattern: "^[0-9a-f]{40}$", maxLength: 40 }),
  },
  { additionalProperties: false },
);

function control(path: string, method: string) {
  return new Promise<{ code: number; body: string }>((resolve, reject) => {
    const req = request({ socketPath: "/run/archive-update/control", method, path }, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (chunk) => {
        body += chunk;
      });
      res.on("error", reject);
      res.on("end", () => resolve({ code: res.statusCode ?? 503, body }));
    });
    req.setTimeout(4000, () => req.destroy(new Error("更新サービス応答なし")));
    req.on("error", reject);
    req.end();
  });
}
export function registerUpdates(server: FastifyInstance) {
  const app = server.withTypeProvider<TypeBoxTypeProvider>();
  const errors = { 401: ok, 403: ok, 503: ok };
  app.get(
    "/api/updates",
    { schema: { response: { 200: update, ...errors } } },
    async (_, reply) => {
      const result = await control("/", "GET").catch(() => null);
      if (result?.code !== 200) return reply.code(503).send({ ok: false });
      return reply.code(200).send(JSON.parse(result.body));
    },
  );
  app.post(
    "/api/updates",
    {
      schema: {
        headers: t.Object({ "x-casru": t.Literal("1") }),
        body: target,
        response: { 202: ok, 400: ok, 409: ok, ...errors },
      },
    },
    async (req, reply) => {
      const { tag, sha } = req.body;
      const result = await control(`/apply/${tag}/${sha}`, "POST").catch(() => null);
      if (result?.code === 202) return reply.code(202).send({ ok: true });
      return reply.code(result?.code === 409 ? 409 : 503).send({ ok: false });
    },
  );
}
