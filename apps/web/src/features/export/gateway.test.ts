import { expect, it, vi } from "vitest";
import type { ExportRequest } from "./contract.js";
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
      headers: { "content-type": "application/json", "x-casru-export": "1", "x-casru": "1" },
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

it("確定検索の選択と条件だけを検索ZIP APIに送る", async () => {
  const fetcher = vi.fn(
    async (_input: RequestInfo | URL, _init?: RequestInit) =>
      new Response(new Uint8Array([1]), { headers: { "content-type": "application/zip" } }),
  );
  const gateway = createExportGateway({
    fetcher,
    open: async () => ({ write: async () => {}, close: async () => {}, abort: async () => {} }),
  });
  const selection = [{ guildId: "g", nodeId: "c" }];
  const condition = { query: "hello" };
  const request = {
    kind: "search" as const,
    selection,
    condition,
    places: [{ guildId: "g", channelId: "c" }],
    includeThreads: true,
    includeHistory: false,
    cursor: "ignored",
    hits: ["ignored"],
  };
  await gateway(request, new AbortController().signal);
  expect(fetcher).toHaveBeenCalledOnce();
  expect(JSON.parse(fetcher.mock.calls[0]![1]!.body as string)).toEqual({
    mode: "search",
    selection,
    condition,
    includeThreads: true,
    includeHistory: false,
  });
});

it("exporterは確定検索の元の選択を保持して渡す", async () => {
  const { createExporter } = await import("./exporter.js");
  const gateway = vi.fn(async (_request: ExportRequest, _signal: AbortSignal) => ({
    status: "unavailable" as const,
  }));
  const exporter = createExporter({ guilds: () => [], gateway, onUnauthorized: () => {} });
  const selection = [{ guildId: "g", nodeId: "c" }];
  exporter.chooseSearch({
    selection,
    condition: { query: "hello" },
    places: [{ guildId: "g", channelId: "c" }],
    includeThreads: true,
    includeHistory: false,
    indexPending: false,
  });
  selection[0]!.nodeId = "changed";
  await exporter.start();
  expect(gateway.mock.calls[0]![0]).toMatchObject({
    kind: "search",
    selection: [{ guildId: "g", nodeId: "c" }],
    condition: { query: "hello" },
    includeThreads: true,
    includeHistory: false,
  });
});
