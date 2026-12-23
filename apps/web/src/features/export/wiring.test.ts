import { expect, it, vi } from "vitest";
import { createExportController } from "./wiring";

it("選択、通信中、保存後の状態を画面に通知する", async () => {
  let finish!: (response: Response) => void;
  const response = new Promise<Response>((resolve) => {
    finish = resolve;
  });
  const notify = vi.fn();
  const controller = createExportController({
    guilds: () =>
      [
        {
          id: "1",
          name: "合成",
          nodes: [{ id: "2", name: "議事録", kind: "channel", parentId: null }],
        },
      ] as never,
    onChange: notify,
    onUnauthorized: vi.fn(),
    fetcher: () => response,
    open: async () => ({ write: async () => {}, close: async () => {}, abort: async () => {} }),
  });
  controller.toggle("1", "2");
  expect(controller.snapshot().selection).toHaveLength(1);
  const pending = controller.start();
  expect(controller.snapshot().pending).toBe(true);
  finish(new Response(new Uint8Array([1]), { headers: { "content-type": "application/zip" } }));
  await pending;
  expect(controller.snapshot().result?.kind).toBe("unverified");
  expect(notify).toHaveBeenCalled();
  controller.invalidateSession();
  expect(controller.snapshot().selection).toHaveLength(0);
});

it("保存先の選択中は対象を固定し、キャンセル後に変更できる", () => {
  const controller = createExportController({
    guilds: () =>
      [
        {
          id: "1",
          name: "合成",
          nodes: [
            { id: "2", name: "議事録", kind: "channel", parentId: null },
            { id: "3", name: "雑談", kind: "channel", parentId: null },
          ],
        },
      ] as never,
    onChange: () => {},
    onUnauthorized: () => {},
    open: async () => {
      throw Error("unused");
    },
  });
  controller.toggle("1", "2");
  controller.beginPicking();
  controller.toggle("1", "3");
  expect(controller.snapshot().selection).toEqual([{ guildId: "1", nodeId: "2" }]);
  controller.cancelPicking();
  controller.toggle("1", "3");
  expect(controller.snapshot().selection).toHaveLength(2);
});

it("階層から消えた対象を解除して選び直せる", () => {
  let guilds = [
    {
      id: "1",
      name: "合成",
      nodes: [{ id: "2", name: "議事録", kind: "channel", parentId: null }],
    },
  ];
  const controller = createExportController({
    guilds: () => guilds as never,
    onChange: () => {},
    onUnauthorized: () => {},
    open: async () => {
      throw Error("unused");
    },
  });
  controller.toggle("1", "2");
  guilds = [{ id: "1", name: "合成", nodes: [] }];
  expect(controller.snapshot().problem).toBeTruthy();
  controller.clearSelection();
  expect(controller.snapshot().selection).toEqual([]);
});

it("未保存の添付のサイズ超過を結果に表示する", async () => {
  const controller = createExportController({
    guilds: () =>
      [
        {
          id: "1",
          name: "合成",
          nodes: [{ id: "2", name: "議事録", kind: "channel", parentId: null }],
        },
      ] as never,
    onChange: () => {},
    onUnauthorized: () => {},
    fetcher: async () =>
      new Response(new Uint8Array([1]), { headers: { "content-type": "application/zip" } }),
    open: async () => ({ write: async () => {}, close: async () => {}, abort: async () => {} }),
    readManifest: async () => ({
      status: "saved",
      indexPending: false,
      missingFiles: [{ messageId: "1", attachmentId: "2", name: "a", status: "oversize" }],
    }),
  });
  controller.toggle("1", "2");
  await controller.start();
  expect(controller.snapshot().result?.message).toContain("サイズ超過");
});

it("確定検索を全範囲のZIP要求に使い、解除後は再利用しない", async () => {
  const fetcher = vi.fn(
    async (_url: RequestInfo | URL, _init?: RequestInit) =>
      new Response(new Uint8Array([1]), { headers: { "content-type": "application/zip" } }),
  );
  const controller = createExportController({
    guilds: () => [],
    onChange: () => {},
    onUnauthorized: () => {},
    fetcher,
    open: async () => ({ write: async () => {}, close: async () => {}, abort: async () => {} }),
  });
  const confirmed = {
    selection: [{ guildId: "1", nodeId: "2" }],
    places: [{ guildId: "1", channelId: "2" }],
    condition: { type: "text", value: "demo" },
    includeThreads: true,
    includeHistory: false,
    indexPending: false,
  };
  controller.toggle("1", "3");
  controller.chooseSearch(confirmed);
  await controller.start();
  expect(JSON.parse(fetcher.mock.calls[0]![1]!.body as string)).toEqual({
    mode: "search",
    selection: confirmed.selection,
    condition: confirmed.condition,
    includeThreads: true,
    includeHistory: false,
  });
  controller.clearSearch();
  expect(controller.snapshot().source).toBe("places");
  expect(controller.snapshot().selection).toEqual([{ guildId: "1", nodeId: "3" }]);
  controller.chooseSearch(confirmed);
  controller.toggle("1", "2");
  expect(controller.snapshot().source).toBe("places");
  expect(controller.snapshot().selection).toEqual([{ guildId: "1", nodeId: "2" }]);
  controller.chooseSearch(confirmed);
  controller.invalidateSession();
  expect(controller.snapshot().source).toBe("places");
});

it("検索の失効後に返ってきた保存先では別の範囲を送信しない", async () => {
  const fetcher = vi.fn(async () => new Response(null, { status: 500 }));
  const controller = createExportController({
    guilds: () =>
      [
        {
          id: "1",
          name: "合成",
          nodes: [{ id: "3", name: "雑談", kind: "channel", parentId: null }],
        },
      ] as never,
    onChange: vi.fn(),
    onUnauthorized: vi.fn(),
    fetcher,
    open: async () => ({ write: async () => {}, close: async () => {}, abort: async () => {} }),
  });
  controller.chooseSearch({
    selection: [{ guildId: "1", nodeId: "2" }],
    places: [{ guildId: "1", channelId: "2" }],
    condition: { type: "text", value: "demo" },
    includeThreads: true,
    includeHistory: false,
    indexPending: false,
  });
  const ticket = controller.beginPicking();
  expect(ticket).toBeTruthy();
  controller.clearSearch();
  controller.toggle("1", "3");
  if (!ticket) throw Error("保存先の選択を開始できません");
  const complete: (token: Exclude<typeof ticket, false>) => Promise<boolean> = controller.start;
  await complete(ticket);
  expect(fetcher).not.toHaveBeenCalled();
});
