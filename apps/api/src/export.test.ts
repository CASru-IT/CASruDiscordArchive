import { readFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { expect, it } from "vitest";
import { buildApp } from "./app.js";

function asAdmin(services: Record<string, unknown>) {
  return buildApp({
    db: {
      select: () => ({
        from: () => ({ where: async () => [{ expires: new Date(Date.now() + 60000) }] }),
      }),
    },
    ...services,
  } as unknown as Parameters<typeof buildApp>[0]);
}

it("ZIP出力は管理者のセッションと変更用ヘッダーを必要とし、OpenAPI契約を公開する", async () => {
  const app = await buildApp();
  try {
    const url = "/api/exports";
    const method = "POST";
    expect((await app.inject({ method, url })).statusCode).toBe(403);
    expect(
      (await app.inject({ method, url, headers: { "x-casru-export": "1", "x-casru": "1" } }))
        .statusCode,
    ).toBe(401);
    const post = app.swagger().paths?.[url]?.post;
    expect(post?.responses).toMatchObject({
      200: expect.anything(),
      400: expect.anything(),
      401: expect.anything(),
      403: expect.anything(),
      422: expect.anything(),
      503: expect.anything(),
      504: expect.anything(),
    });
    expect(post?.parameters).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ in: "header", name: "x-casru", required: true }),
      ]),
    );
  } finally {
    await app.close();
  }
});

it("クライアント切断で出力処理のAbortSignalを発火し、途中中断では正常完了として閉じない", async () => {
  let disconnectSignal: AbortSignal | undefined;
  let signalAborted!: () => void;
  const aborted = new Promise<void>((resolve) => {
    signalAborted = resolve;
  });
  let outputReleased!: () => void;
  const released = new Promise<void>((resolve) => {
    outputReleased = resolve;
  });
  let mode: "hang" | "abort-mid-stream" = "hang";

  const app = await asAdmin({
    exportArchive: async (_input: unknown, signal: AbortSignal) => {
      if (mode === "hang") {
        disconnectSignal = signal;
        signal.addEventListener("abort", () => signalAborted());
        return {
          kind: "stream" as const,
          output: (async function* () {
            try {
              yield Buffer.from("PK\x03\x04first-chunk");
              await new Promise<void>((resolve) => {
                if (signal.aborted) resolve();
                else signal.addEventListener("abort", () => resolve());
              });
            } finally {
              outputReleased();
            }
          })(),
        };
      }
      return {
        kind: "stream" as const,
        output: (async function* () {
          yield Buffer.from("PK\x03\x04partial");
          throw Object.assign(new Error("erased mid-export"), {
            name: "ExportAbortedError",
            reason: "erased",
          });
        })(),
      };
    },
  });

  try {
    const base = await app.listen({ host: "127.0.0.1", port: 0 });
    const parsed = new URL(base);
    const cookie = `casru_session_${parsed.port}=synthetic`;
    const body = JSON.stringify({
      mode: "hierarchy",
      selection: [{ guildId: "1", nodeId: "11" }],
    });

    // 1. Real client disconnect mid-stream must propagate AbortSignal to exportArchive.
    const status1 = await new Promise<number>((resolve, reject) => {
      const req = httpRequest(
        {
          hostname: parsed.hostname,
          port: Number(parsed.port),
          path: "/api/exports",
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-casru-export": "1",
            "x-casru": "1",
            cookie,
          },
        },
        (res) => {
          const code = res.statusCode ?? 0;
          if (code !== 200) {
            res.resume();
            resolve(code);
            return;
          }
          res.once("data", () => {
            req.destroy();
            resolve(code);
          });
        },
      );
      req.on("error", (err) => {
        if ((err as NodeJS.ErrnoException).code === "ECONNRESET") return;
        reject(err);
      });
      req.end(body);
    });
    expect(status1).toBe(200);
    await aborted;
    expect(disconnectSignal?.aborted).toBe(true);
    // Resolves only from the generator's finally, however many turns the cleanup takes.
    await released;

    // 2. Mid-stream abort/erasure must abort the HTTP response rather than finishing cleanly as a valid ZIP.
    mode = "abort-mid-stream";
    const midStream = await new Promise<{ status: number; complete: boolean; body: Buffer }>(
      (resolve) => {
        const chunks: Buffer[] = [];
        const req = httpRequest(
          {
            hostname: parsed.hostname,
            port: Number(parsed.port),
            path: "/api/exports",
            method: "POST",
            headers: {
              "content-type": "application/json",
              "x-casru-export": "1",
              "x-casru": "1",
              cookie,
            },
          },
          (res) => {
            const status = res.statusCode ?? 0;
            res.on("data", (c: Buffer) => chunks.push(c));
            res.on("aborted", () =>
              resolve({ status, complete: false, body: Buffer.concat(chunks) }),
            );
            res.on("error", () =>
              resolve({ status, complete: false, body: Buffer.concat(chunks) }),
            );
            res.on("end", () =>
              resolve({ status, complete: res.complete, body: Buffer.concat(chunks) }),
            );
          },
        );
        req.on("error", () =>
          resolve({ status: 200, complete: false, body: Buffer.concat(chunks) }),
        );
        req.end(body);
      },
    );
    expect(midStream.status).toBe(200);
    expect(midStream.complete).toBe(false);
    expect(midStream.body.includes(Buffer.from([0x50, 0x4b, 0x05, 0x06]))).toBe(false);
  } finally {
    await app.close();
  }
});

it("検索条件とスレッド・履歴指定を全ページZIP出力へ渡す", async () => {
  let received: unknown;
  const app = await asAdmin({
    exportArchive: async (input: unknown) => {
      received = input;
      return {
        kind: "stream",
        output: (async function* () {
          yield Buffer.from("PK");
        })(),
      };
    },
  });
  const payload = {
    mode: "search",
    selection: [{ guildId: "1", nodeId: "11" }],
    includeThreads: false,
    condition: { type: "text", value: "学祭" },
    includeHistory: true,
  };
  try {
    const response = await app.inject({
      method: "POST",
      url: "/api/exports",
      headers: { host: "127.0.0.1:8123", "x-casru-export": "1", "x-casru": "1" },
      cookies: { casru_session_8123: "synthetic" },
      payload,
    });
    expect(response.statusCode, response.body).toBe(200);
    expect(received).toEqual(payload);
  } finally {
    await app.close();
  }
});

it.each([422, 503, 504] as const)(
  "検索ZIPの事前検査失敗 %i をZIPではなく応答で知らせる",
  async (status) => {
    const app = await asAdmin({ exportArchive: async () => ({ kind: "error", status }) });
    try {
      const response = await app.inject({
        method: "POST",
        url: "/api/exports",
        headers: { host: "127.0.0.1:8123", "x-casru-export": "1", "x-casru": "1" },
        cookies: { casru_session_8123: "synthetic" },
        payload: {
          mode: "search",
          selection: [{ guildId: "1", nodeId: "11" }],
          condition: { type: "text", value: "学祭" },
        },
      });
      expect(response.statusCode).toBe(status);
      expect(response.json()).toEqual({ ok: false });
    } finally {
      await app.close();
    }
  },
);

it.each([
  {
    failure: {
      ok: false,
      code: "invalid_condition",
      issues: [{ code: "invalid_type", path: "$.type", message: "合成" }],
    },
    status: 422,
  },
  { failure: { ok: false, code: "invalid_scope", reason: "empty", unknown: [] }, status: 422 },
  { failure: { ok: false, code: "unavailable" }, status: 503 },
  { failure: { ok: false, code: "timeout" }, status: 504 },
] as const)("検索ZIPも通常検索の失敗理由を保持する: $failure.code", async ({ failure, status }) => {
  const app = await asAdmin({ exportArchive: async () => ({ kind: "search_error", failure }) });
  try {
    const response = await app.inject({
      method: "POST",
      url: "/api/exports",
      headers: { host: "127.0.0.1:8123", "x-casru-export": "1", "x-casru": "1" },
      cookies: { casru_session_8123: "synthetic" },
      payload: {
        mode: "search",
        selection: [{ guildId: "1", nodeId: "11" }],
        condition: { type: "text", value: "学祭" },
      },
    });
    expect(response.statusCode).toBe(status);
    expect(response.json()).toEqual(failure);
  } finally {
    await app.close();
  }
});

it("ZIPの成功応答とJSONの失敗応答はHTTPとOpenAPIで異なる媒体型を持つ", async () => {
  let failure: { ok: false; code: "invalid_condition" | "unavailable" | "timeout" } | undefined;
  const app = await asAdmin({
    exportArchive: async () =>
      failure
        ? {
            kind: "search_error",
            failure: failure.code === "invalid_condition" ? { ...failure, issues: [] } : failure,
          }
        : {
            kind: "stream",
            output: (async function* () {
              yield Buffer.from("PK");
            })(),
          },
  });
  const request = {
    method: "POST" as const,
    url: "/api/exports",
    headers: { host: "127.0.0.1:8123", "x-casru-export": "1", "x-casru": "1" },
    cookies: { casru_session_8123: "synthetic" },
    payload: {
      mode: "search",
      selection: [{ guildId: "1", nodeId: "11" }],
      condition: { type: "text", value: "学祭" },
    },
  };
  try {
    await app.ready();
    const refused = await app.inject({
      ...request,
      headers: { host: "127.0.0.1:8123", "x-casru": "1" },
    });
    expect(refused.statusCode).toBe(400);
    for (const [code, status] of [
      [undefined, 200],
      ["invalid_condition", 422],
      ["unavailable", 503],
      ["timeout", 504],
    ] as const) {
      failure = code ? { ok: false, code } : undefined;
      const response = await app.inject(request);
      expect(response.statusCode).toBe(status);
      expect(response.headers["content-type"]).toContain(
        status === 200 ? "application/zip" : "application/json",
      );
    }
    const responses = app.swagger().paths?.["/api/exports"]?.post?.responses as Record<
      string,
      { content: Record<string, unknown> }
    >;
    expect(Object.keys(responses["200"]!.content)).toEqual(["application/zip"]);
    for (const status of ["400", "401", "403", "410", "422", "503", "504"])
      expect(Object.keys(responses[status]!.content)).toEqual(["application/json"]);
  } finally {
    await app.close();
  }
});

it("生成されたOpenAPIとTypeScript契約もZIP成功とJSON失敗を区別する", () => {
  const schema = JSON.parse(
    readFileSync(new URL("../../../packages/api-client/openapi.json", import.meta.url), "utf8"),
  );
  const responses = schema.paths["/api/exports"].post.responses as Record<
    string,
    { content: Record<string, unknown> }
  >;
  const text = readFileSync(
    new URL("../../../packages/api-client/src/schema.ts", import.meta.url),
    "utf8",
  );
  const start = text.indexOf('    "/api/exports": {');
  const end = text.indexOf('\n    "/', start + 1);
  expect(start).toBeGreaterThanOrEqual(0);
  const section = text.slice(start, end < 0 ? undefined : end);
  for (const status of ["200", "400", "401", "403", "410", "422", "503", "504"]) {
    const expected = status === "200" ? "application/zip" : "application/json";
    expect(Object.keys(responses[status]!.content)).toEqual([expected]);
    const match = section.match(
      new RegExp(`\\n\\s{16}${status}: \\{[\\s\\S]*?\\n\\s{20}content: \\{\\s*"([^"]+)"`),
    );
    expect(match?.[1]).toBe(expected);
  }
});
