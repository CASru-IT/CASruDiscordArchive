import { mkdtempSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { crc32 } from "node:zlib";
import { expect, it, vi } from "vitest";
import { configuredGeneration } from "./client.js";
import { managedGeneration, publicAddress } from "./managed.js";

const target = {
  purpose: "conversation" as const,
  url: "https://models.example/v1",
  model: "embed",
  key: "secret-value",
};
function fixture() {
  let current = { revision: 0, data: "" };
  const events: unknown[] = [];
  const request = vi.fn<typeof fetch>(async () =>
    Response.json({ data: [{ index: 0, embedding: [1, 0] }] }),
  );
  const manager = managedGeneration(
    {
      async read() {
        return current;
      },
      async log(event) {
        events.push(event);
      },
      async save(revision, data, event) {
        if (revision !== current.revision) return false;
        current = { revision: revision + 1, data };
        events.push(event);
        return true;
      },
      async history() {
        return [];
      },
    },
    "synthetic-passphrase",
    request,
  );
  return { manager, events, request, current: () => current };
}
it("再認証と同じセッションでのテストを要求し、保存前の競合を拒否する", async () => {
  const { manager, current, events, request } = fixture();
  const a = await manager.test("one", 0, [target]);
  const b = await manager.test("two", 0, [target]);
  expect(a.token).toBeTruthy();
  expect(await manager.apply("two", a.token, true)).toBe(false);
  expect(await manager.apply("one", a.token, false)).toBe(false);
  expect(current().revision).toBe(0);
  expect(await manager.apply("one", a.token, true)).toBe(true);
  expect(await manager.apply("two", b.token, true)).toBe(false);
  expect(await manager.apply("one", a.token, true)).toBe(false);
  const client = await manager.model("bot");
  await client.conversations(["private-message"]);
  expect(new Headers(request.mock.calls.at(-1)?.[1]?.headers).get("authorization")).toBe(
    "Bearer secret-value",
  );
  expect(JSON.stringify([current(), events, await manager.view()])).not.toMatch(
    /secret-value|private-message/,
  );
  const { key: _, ...rest } = target;
  await manager.test("one", 1, [{ ...rest, url: "https://other.example/v1" }]);
  expect(new Headers(request.mock.calls.at(-1)?.[1]?.headers).has("authorization")).toBe(false);
});
it("内部宛先・認証情報入りURLと次元不一致を適用しない", async () => {
  const { manager, request } = fixture();
  for (const ip of [
    "127.0.0.1",
    "169.254.169.254",
    "10.0.0.1",
    "::1",
    "::ffff:127.0.0.1",
    "192.168.1.1",
  ])
    expect(publicAddress(ip)).toBe(false);
  for (const url of [
    "http://models.example/v1",
    "https://127.1/v1",
    "https://x:y@safe.example",
    "https://safe.example/v1?key=secret-value",
  ]) {
    expect((await manager.test("s", 0, [{ ...target, url }])).token).toBe("");
  }
  expect(request).not.toHaveBeenCalled();
  request.mockResolvedValueOnce(Response.json({ data: [{ index: 0, embedding: [1, 0, 0] }] }));
  expect((await manager.test("s", 0, [target])).token).toBe("");
});
it("画像テストにはCRCの正しいPNGを送る", async () => {
  const { manager, request } = fixture();
  await manager.test("a", 0, [{ ...target, purpose: "image" }]);
  const content = JSON.parse(String(request.mock.calls[0]?.[1]?.body)).messages[0].content;
  const png = Buffer.from(content[0].image_url.url.split(",")[1], "base64");
  for (let i = 8; i < png.length; ) {
    const end = i + 8 + png.readUInt32BE(i);
    expect(crc32(png.subarray(i + 4, end))).toBe(png.readUInt32BE(end));
    i = end + 4;
  }
});
it("入力したURLが変われば末尾のスラッシュだけでもキーを引き継がない", async () => {
  const { manager, request } = fixture();
  const a = await manager.test("one", 0, [target]);
  await manager.apply("one", a.token, true);
  const { key: _, ...rest } = target;
  await manager.test("one", 1, [{ ...rest, url: target.url + "/" }]);
  expect(new Headers(request.mock.calls.at(-1)?.[1]?.headers).has("authorization")).toBe(false);
});
it("ファイルの不正な用途を共通URLで代用せず正常な用途は維持する", async () => {
  const dir = mkdtempSync(join(tmpdir(), "generation-"));
  const path = join(dir, "fixture.json");
  const legacy = { ...target, version: "legacy", dimensions: 2 };
  try {
    vi.stubEnv("GENERATION_CONFIG_FILE", path);
    const { manager } = fixture();
    writeFileSync(
      path,
      JSON.stringify({
        common: { url: target.url },
        confirmedExternalUrls: [target.url],
        image: { ...legacy, url: null },
        caption: { ...legacy, url: "bad" },
        conversation: legacy,
      }),
    );
    const settings = await manager.view();
    expect(settings.targets.map((t) => t.purpose)).toEqual(["conversation"]);
  } finally {
    vi.unstubAllEnvs();
    unlinkSync(path);
    rmdirSync(dir);
  }
});
it("応答から次元を決め、移設時は互換性を保ち全再構築時だけ同名でも切り替える", async () => {
  const { manager, request } = fixture();
  const save = async (revision: number, reset = false) => {
    const r = await manager.test(
      "s",
      revision,
      [{ ...target, url: revision ? "https://other.example/v1" : target.url }],
      reset,
    );
    expect(r.token).toBeTruthy();
    expect(r.changes).not.toContain("版");
    expect(await manager.apply("s", r.token, true)).toBe(true);
    return manager.model("bot");
  };
  const first = await save(0);
  expect(first.dimensions("conversation")).toBe(2);
  const moved = await save(1);
  expect(moved.profile("conversation")).toBe(first.profile("conversation"));
  const rebuilt = await save(2, true);
  expect(rebuilt.profile("conversation")).not.toBe(first.profile("conversation"));
  request.mockImplementation(async () =>
    Response.json({ data: [{ index: 0, embedding: [1, 0, 0] }] }),
  );
  await expect(rebuilt.query("conversation", "確認")).rejects.toThrow();
  const changed = await save(3);
  expect(changed.dimensions("conversation")).toBe(3);
  expect(changed.profile("conversation")).not.toBe(rebuilt.profile("conversation"));
});
it("用途を外して再設定しても全再構築前の索引に戻らない", async () => {
  const { manager } = fixture();
  const save = async (n: number, purpose: "conversation" | "image", reset = false) => {
    const result = await manager.test("s", n, [{ ...target, purpose }], reset);
    expect(await manager.apply("s", result.token, true)).toBe(true);
    return manager.model("bot");
  };
  const before = await save(0, "conversation");
  await save(1, "conversation", true);
  await save(2, "image");
  const after = await save(3, "conversation");
  expect(after.profile("conversation")).not.toBe(before.profile("conversation"));
});

it("外部の送信先を確認した場合だけファイルの設定で送信し、内部の許可先には影響しない", async () => {
  const dir = mkdtempSync(join(tmpdir(), "consent-"));
  const path = join(dir, "config.json");
  const local = "http://relay:8080/v1";
  try {
    vi.stubEnv("GENERATION_CONFIG_FILE", path);
    vi.stubEnv("GENERATION_LOCAL_URLS", local);
    const { manager, request } = fixture();
    const save = (url: string, confirmedExternalUrls?: unknown) =>
      writeFileSync(
        path,
        JSON.stringify({
          common: { url },
          confirmedExternalUrls,
          conversation: { model: "embed", version: "1", dimensions: 2 },
        }),
      );
    for (const consent of [undefined, false, true, [target.url + "/other"]]) {
      save(target.url, consent);
      for (const client of [configuredGeneration(path, request), await manager.model("bot")]) {
        await expect(client.conversations(["synthetic"])).rejects.toThrow("unconfigured");
      }
    }
    expect(request).not.toHaveBeenCalled();
    save(target.url, [target.url]);
    expect((await manager.view()).local).not.toContain(target.url);
    for (const client of [configuredGeneration(path, request), await manager.model("bot")])
      await client.conversations(["synthetic"]);
    save(local);
    for (const client of [configuredGeneration(path, request), await manager.model("bot")])
      await client.conversations(["synthetic"]);
    expect(request).toHaveBeenCalledTimes(4);
  } finally {
    vi.unstubAllEnvs();
    unlinkSync(path);
    rmdirSync(dir);
  }
});
