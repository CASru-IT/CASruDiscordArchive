import { expect, it, vi } from "vitest";
import { createExportGateway } from "./gateway.js";

it("階層選択をAPIに送りZIPを順次保存し欠損情報は未確認とする", async () => {
  const write = vi.fn(async (_chunk: Uint8Array) => {});
  const close = vi.fn(async () => {});
  const fetcher = vi.fn(
    async () =>
      new Response(new Uint8Array([1, 2]), { headers: { "content-type": "application/zip" } }),
  );
  const gateway = createExportGateway({
    fetcher,
    open: async () => ({ write, close, abort: async () => {} }),
  });
  const signal = new AbortController().signal;
  expect(
    await gateway({ kind: "places", selection: [{ guildId: "g", nodeId: "c" }] }, signal),
  ).toEqual({ status: "unverified" });
  expect(fetcher).toHaveBeenCalledWith(
    "/api/exports",
    expect.objectContaining({
      method: "POST",
      signal,
      headers: { "content-type": "application/json", "x-casru": "1" },
      body: JSON.stringify({ mode: "hierarchy", selection: [{ guildId: "g", nodeId: "c" }] }),
    }),
  );
  expect(write).toHaveBeenCalled();
  expect(close).toHaveBeenCalledOnce();
});

it("認証エラーを伝え保存先を開かない", async () => {
  const open = vi.fn();
  const gateway = createExportGateway({
    fetcher: async () => new Response(null, { status: 401 }),
    open,
  });
  expect(await gateway({ kind: "places", selection: [] }, new AbortController().signal)).toEqual({
    status: "unauthorized",
  });
  expect(open).not.toHaveBeenCalled();
});

it("通信中断を中断として返す", async () => {
  const gateway = createExportGateway({
    fetcher: async () => {
      throw new DOMException("aborted", "AbortError");
    },
    open: vi.fn(),
  });
  expect(await gateway({ kind: "places", selection: [] }, new AbortController().signal)).toEqual({
    status: "interrupted",
  });
});

it("保存が終わった後に保存先のmanifestを読み欠損情報を返す", async () => {
  const events: string[] = [];
  const readManifest = vi.fn(async () => {
    events.push("manifest");
    return { status: "saved" as const, missingFiles: [], indexPending: false };
  });
  const gateway = createExportGateway({
    fetcher: async () =>
      new Response(new Uint8Array([1]), { headers: { "content-type": "application/zip" } }),
    open: async () => ({
      write: async () => {},
      close: async () => {
        events.push("close");
      },
      abort: async () => {},
    }),
    readManifest,
  });
  expect(await gateway({ kind: "places", selection: [] }, new AbortController().signal)).toEqual({
    status: "saved",
    missingFiles: [],
    indexPending: false,
  });
  expect(events).toEqual(["close", "manifest"]);
});

it("確定処理中に中断されても保存済みであることを伝える", async () => {
  const controller = new AbortController();
  const gateway = createExportGateway({
    fetcher: async () =>
      new Response(new Uint8Array([1]), { headers: { "content-type": "application/zip" } }),
    open: async () => ({
      write: async () => {},
      close: async () => controller.abort(),
      abort: async () => {},
    }),
  });
  expect(await gateway({ kind: "places", selection: [] }, controller.signal)).toEqual({
    status: "unverified",
  });
});
