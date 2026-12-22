import { once } from "node:events";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { holdSearch, observeHistory } from "./history-probe.ts";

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

it("保留の指示がある間だけ、検索への書き込みを始めたまま終わらせない", async () => {
  const dir = mkdtempSync(join(tmpdir(), "casru-hold-"));
  const [hold, started] = [join(dir, "hold"), join(dir, "started")];
  try {
    const send = vi.fn(async () => new Response());
    const request = holdSearch(send, hold, started);
    const write = "http://search:9200/posts-v1/_doc/12?version=3";
    await request(write);
    writeFileSync(hold, "");
    await request("http://search:9200/posts-v1/_mapping");
    expect(existsSync(started)).toBe(false);
    void request(write);
    expect(existsSync(started)).toBe(true);
    expect(send).toHaveBeenCalledTimes(2);
  } finally {
    rmSync(dir, { recursive: true });
  }
});
