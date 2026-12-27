import { expect, it, vi } from "vitest";
import { configuredGeneration, generation } from "./index.js";

const base = { url: "http://model/v1", key: "private" };
const model = { model: "local", version: "1", dimensions: 2 };
const config = {
  common: base,
  conversation: model,
  image: { ...model, url: "http://other/v1" },
  caption: model,
};
const photo = { bytes: Buffer.from([1]), mime: "image/jpeg" };
const row = { index: 0, embedding: [1, 0] };
const reply = () => Promise.resolve(Response.json({ data: [row] }));
it("共通の認証はURLを上書きした用途に送らず、応答を入力順に戻す", async () => {
  const request = vi.fn<typeof fetch>(async (_, init) => {
    expect(init?.redirect).toBe("error");
    return Response.json({ data: [{ index: 1, embedding: [0, 1] }, row] });
  });
  const c = generation(config, request);
  expect(await c.conversations(["a", "b"])).toEqual([
    [1, 0],
    [0, 1],
  ]);
  expect(new Headers(request.mock.calls[0]?.[1]?.headers).get("authorization")).toBe(
    "Bearer private",
  );
  request.mockImplementation(reply);
  await c.image(photo);
  expect(new Headers(request.mock.calls[1]?.[1]?.headers).has("authorization")).toBe(false);
});
it.each(
  [
    [],
    [row, row],
    [{ ...row, index: 1 }],
    [{ index: 0, embedding: [1] }],
    [{ index: 0, embedding: [0, 0] }],
    [{ index: 0, embedding: [Infinity, 1] }],
  ].map((rows) => ({ rows })),
)("不正なベクトルを拒否 %j", async ({ rows }) => {
  const c = generation(config, async () => Response.json({ data: rows }));
  await expect(c.query("image", "q")).rejects.toThrow("invalid");
});
it("同じ次元でもモデルや版が違えば分離し、移転や認証変更では維持する", () => {
  const key = (conversation: typeof model) =>
    generation({ ...config, conversation }).profile("conversation");
  expect(key(model)).toEqual(
    generation({ ...config, common: { url: "https://new/v1" } }).profile("conversation"),
  );
  expect(key(model)).not.toEqual(key({ ...model, version: "2" }));
  expect(key(model)).not.toEqual(key({ ...model, model: "new" }));
  expect(key(model)).not.toEqual(generation(config).profile("image"));
  expect(key(model)).not.toContain("private");
});
it.each(["length", undefined, "stop"])("不完全な説明を使わない %s", async (finish_reason) => {
  const c = generation(config, async () =>
    Response.json({
      choices: [
        { finish_reason, message: { content: finish_reason === "stop" ? " " : "partial" } },
      ],
    }),
  );
  await expect(c.caption(photo)).rejects.toThrow("invalid");
});
it.each([400, 401, 503])("失敗時に他用途へ送らず機密を出さない %s", async (status) => {
  const request = vi.fn(async () => new Response("private", { status }));
  await expect(generation(config, request).image(photo)).rejects.toThrow(/^unavailable$/);
  expect(request).toHaveBeenCalledTimes(1);
});
it("設定がなくても起動し、構築や通常検索に通信を要求しない", async () => {
  const request = vi.fn(reply);
  for (const c of [
    configuredGeneration(undefined, request),
    configuredGeneration("/missing/generation", request),
    generation({ common: base }, request),
    generation({ ...config, image: { ...model, url: "http://key@host/v1" } }, request),
  ]) {
    await expect(c.image(photo)).rejects.toThrow("unconfigured");
  }
  expect(request).not.toHaveBeenCalled();
});
it("送信前に入力を制限し応答も制限する", async () => {
  const request = vi.fn(async () => new Response("a".repeat(4194305)));
  const c = generation(config, request);
  await expect(c.image({ ...photo, mime: "text/plain" })).rejects.toThrow("invalid");
  await expect(c.image({ ...photo, bytes: Buffer.alloc(8388609) })).rejects.toThrow("limit");
  await expect(c.query("image", "a".repeat(262145))).rejects.toThrow("limit");
  expect(request).not.toHaveBeenCalled();
  await expect(c.query("image", "a")).rejects.toThrow("limit");
});
it("通信の中断は機密を含まないエラーにする", async () => {
  const c = generation(config, async (_, init) => {
    if (!init?.signal) return reply();
    throw Error("private");
  });
  await expect(c.query("image", "q")).rejects.toThrow(/^unavailable$/);
});

it("URLの認証、クエリ、フラグメントや不正な宣言では生成を止める", async () => {
  const request = vi.fn(reply);
  for (const url of [
    "http://host/v1?key=a",
    "https://host/#part",
    "http:///invalid",
    "file:///tmp",
    "https://user:pass@host/v1",
  ]) {
    const client = generation({ ...config, conversation: { ...model, url } }, request);
    await expect(client.query("conversation", "質問")).rejects.toThrow("unconfigured");
  }
  expect(request).not.toHaveBeenCalled();
});
it("応答が指定と異なるモデル名を返した場合は混在させない", async () => {
  const request = async () => Response.json({ model: "other", data: [row] });
  await expect(generation(config, request).query("image", "質問")).rejects.toThrow("invalid");
});
