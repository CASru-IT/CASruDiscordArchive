import { expect, it, vi } from "vitest";
import { createExportController } from "./wiring";

it("選択、通信中、保存後の状態を画面に通知する", async () => {
  let finish!: (response: Response) => void;
  const response = new Promise<Response>((resolve) => { finish = resolve; });
  const notify = vi.fn();
  const controller = createExportController({ guilds: () => [{ id: "1", name: "合成", nodes: [{ id: "2", name: "議事録", kind: "channel", parentId: null }] }] as never, onChange: notify, onUnauthorized: vi.fn(), fetcher: () => response, open: async () => ({ write: async () => {}, close: async () => {}, abort: async () => {} }) });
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
