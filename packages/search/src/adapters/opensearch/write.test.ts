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
it("旧索引向けの投影には新しい候補フィールドを含めない", async () => {
  const { project } = await import("../../application/project.js");
  const at = new Date("2026-01-01T00:00:00Z");
  const document = project({
    id: "1",
    guildId: "2",
    channelId: "3",
    author: "4",
    createdAt: at,
    deletedAt: null,
    current: 1,
    versions: [{ revision: 1, at, content: "合成", files: [] }],
  });
  let written: unknown;
  const write = writer(url, ["a"], {
    legacy: true,
    request: async (_url, init) => {
      written = JSON.parse(String(init?.body));
      return Response.json({ result: "created" });
    },
  });
  await write(document, 1n);
  expect(written).toEqual(document);
});
it("版属性導入前の索引には、その索引が受理する版情報だけを書く", async () => {
  const { project } = await import("../../application/project.js");
  const at = new Date("2026-01-01T00:00:00Z");
  const document = project({
    id: "1",
    guildId: "2",
    channelId: "3",
    author: "4",
    createdAt: at,
    deletedAt: null,
    current: 1,
    versions: [{ revision: 1, at, content: "合成", files: [{ id: "5", name: "x.txt", size: 1 }] }],
  });
  let written: any;
  const write = writer(url, ["a"], {
    legacy: "oldest",
    request: async (_url, init) => {
      written = JSON.parse(String(init?.body));
      return Response.json({ result: "created" });
    },
  });
  await write(document, 1n);
  expect(written.versions).toEqual([
    {
      revision: 1,
      at: at.toISOString(),
      content: "合成",
      files: [{ id: "5", name: "x.txt", size: 1 }],
    },
  ]);
});
it("索引向けの投影は書き込み本文と一致し版ごとの補助項目を検証できる", async () => {
  const { project } = await import("../../application/project.js");
  const { indexDocument } = await import("./index.js");
  const at = new Date("2026-01-01T00:00:00Z");
  const document = project({
    id: "1",
    guildId: "2",
    channelId: "3",
    author: "4",
    createdAt: at,
    deletedAt: null,
    current: 1,
    versions: [{ revision: 1, at, content: "合成", files: [] }],
  });
  let written: unknown;
  await writer(url, ["a"], {
    request: async (_url, init) => {
      written = JSON.parse(String(init?.body));
      return Response.json({ result: "created" });
    },
  })(document, 1n);
  expect(indexDocument(document, "current")).toEqual(written);
  expect(indexDocument(document, "legacy")).toEqual(document);
});
