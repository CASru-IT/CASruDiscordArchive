import { existsSync } from "node:fs";
import { expect, it } from "vitest";

import type { ArchiveSink, receiveArchive } from "./download.js";

type Receive = typeof receiveArchive;

async function load(): Promise<Receive> {
  const file = new URL("./download.ts", import.meta.url);
  expect(existsSync(file), "ZIP応答の受け取り (download.ts) が未実装です").toBe(true);
  return (await import(/* @vite-ignore */ file.href)).receiveArchive;
}
function recorder() {
  const events: string[] = [];
  const bytes: number[] = [];
  return {
    events,
    bytes,
    open: async (): Promise<ArchiveSink> => {
      events.push("open");
      return {
        write: async (chunk) => void bytes.push(...chunk),
        close: async () => void events.push("close"),
        abort: async () => void events.push("abort"),
      };
    },
  };
}
function zip(finish: (controller: ReadableStreamDefaultController<Uint8Array>) => void) {
  const chunks = [Uint8Array.of(1, 2), Uint8Array.of(3)];
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      const chunk = chunks.shift();
      if (chunk) controller.enqueue(chunk);
      else finish(controller);
    },
  });
  return new Response(body, { headers: { "content-type": "application/zip" } });
}

it("最後まで届いたZIPだけを保存済みにする", async () => {
  const receive = await load();
  const sink = recorder();
  expect(
    await receive(
      zip((c) => c.close()),
      sink.open,
    ),
  ).toBe("saved");
  expect(sink.bytes).toEqual([1, 2, 3]);
  expect(sink.events).toEqual(["open", "close"]);
});
it("出力中の消去や切断で途切れたZIPを保存済みにせず破棄する", async () => {
  const receive = await load();
  const sink = recorder();
  const cut = zip((c) => c.error(new TypeError("terminated")));
  expect(await receive(cut, sink.open)).toBe("interrupted");
  expect(sink.events).toEqual(["open", "abort"]);
});
it.each([
  ["権限喪失の応答", 401, "application/json", "unauthorized"],
  ["見つからない場所の応答", 422, "application/json", "unknown"],
  ["サーバーの障害の応答", 500, "application/json", "unavailable"],
  ["ZIPではない応答", 200, "text/html", "unavailable"],
])("%sをZIPとして保存しない", async (_, status, type, result) => {
  const receive = await load();
  const sink = recorder();
  const response = new Response("{}", { status, headers: { "content-type": type } });
  expect(await receive(response, sink.open)).toBe(result);
  expect(sink.events).toEqual([]);
});
it("保存確定中の中断でも確定したファイルを保存済みにする", async () => {
  const controller = new AbortController();
  const receive = await load();
  const result = await receive(
    zip((c) => c.close()),
    async () => ({
      write: async () => {},
      close: async () => {
        controller.abort();
      },
      abort: async () => {},
    }),
    controller.signal,
  );
  expect(result).toBe("saved");
});

it("中断済みなら保存先を開かない", async () => {
  const controller = new AbortController();
  controller.abort();
  const sink = recorder();
  expect(
    await (await load())(
      zip((c) => c.close()),
      sink.open,
      controller.signal,
    ),
  ).toBe("interrupted");
  expect(sink.events).toEqual([]);
});

it.each(["write", "before-close", "during-close"] as const)(
  "%s の中断と実ファイル状態",
  async (stage) => {
    const controller = new AbortController();
    let committed = false;
    let aborted = false;
    let writes = 0;
    const response = zip((c) => {
      if (stage === "before-close") controller.abort();
      c.close();
    });
    const result = await (await load())(
      response,
      async () => ({
        write: async () => {
          if (++writes === 1 && stage === "write") controller.abort();
        },
        close: async () => {
          if (stage === "during-close") controller.abort();
          committed = true;
        },
        abort: async () => {
          aborted = true;
        },
      }),
      controller.signal,
    );
    expect({ result, committed, aborted }).toEqual(
      stage === "during-close"
        ? { result: "saved", committed: true, aborted: false }
        : { result: "interrupted", committed: false, aborted: true },
    );
  },
);
