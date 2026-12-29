import { expect, it, vi } from "vitest";
import { managedGeneration, publicAddress } from "./managed.js";

const target = {
  purpose: "conversation" as const,
  url: "https://models.example/v1",
  model: "embed",
  version: "1",
  dimensions: 2,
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
  expect((await manager.test("s", 0, [{ ...target, dimensions: 3 }])).token).toBe("");
});
