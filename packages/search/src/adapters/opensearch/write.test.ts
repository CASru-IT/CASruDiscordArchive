import { expect, it, vi } from "vitest";
import { writer } from "./index.js";

const doc = { id: "1", erased: true as const };
const url = "http://search:9200";
it.each([400, 401, 403, 404, 409, 429, 500, 503])(
  "本文を漏らさずHTTP %iの失敗を通知する",
  async (status) => {
    const report = vi.fn();
    const write = writer(url, ["a"], {
      report,
      request: async () =>
        Response.json({ error: { type: "other", reason: "非公開の本文" } }, { status }),
    });
    await expect(write(doc, 1n)).rejects.toThrow();
    expect(report).toHaveBeenCalledOnce();
    expect(JSON.stringify(report.mock.calls)).not.toContain("非公開の本文");
    expect(report.mock.calls[0]?.[0]).toMatchObject({ status, sequence: "1" });
  },
);
it("全送信先の応答を待ち、一つでも失敗すれば完了しない", async () => {
  let respond!: () => void;
  const answered = new Promise<void>((resolve) => {
    respond = resolve;
  });
  const settled = vi.fn();
  const write = writer(url, ["a", "b"], {
    report: () => {},
    request: async (target) => {
      if (String(target).includes("/a/")) throw Error("offline");
      await answered;
      return Response.json({ result: "created" });
    },
  });
  const result = write(doc, 3n).finally(settled);
  const failure = expect(result).rejects.toThrow();
  // Every step that does not need the second answer runs before the next macrotask.
  await new Promise((resolve) => setImmediate(resolve));
  expect(settled).not.toHaveBeenCalled();
  respond();
  await failure;
});
it("送信先の欠落と不正な更新番号を拒否する", async () => {
  expect(() => writer(url, [])).toThrow();
  const request = vi.fn();
  const write = writer(url, ["a"], { request });
  for (const n of [-1n, 9223372036854775808n]) await expect(write(doc, n)).rejects.toThrow();
  expect(request).not.toHaveBeenCalled();
});
it("破損した成功応答を受理しない", async () => {
  const write = writer(url, ["a"], { request: async () => new Response("{"), report: () => {} });
  await expect(write(doc, 1n)).rejects.toThrow();
});
