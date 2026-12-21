import { once } from "node:events";
import { createServer } from "node:http";
import { expect, it, vi } from "vitest";
import { observeHistory } from "./history-probe.ts";

it("履歴リクエストだけを記録し、投稿本文・IDは渡さない", async () => {
  const count = vi.fn();
  const stop = observeHistory(count);
  const server = createServer((_, res) => res.end()).listen(0, "127.0.0.1");
  try {
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw Error("HTTP起動失敗");
    const url = `http://127.0.0.1:${address.port}/api/v10/channels/11/messages`;
    await fetch(url + "?limit=10");
    await fetch(url + "/1000");
    await fetch(url, { method: "POST" });
    expect(count.mock.calls).toEqual([[]]);
  } finally {
    stop();
    server.close();
  }
});
