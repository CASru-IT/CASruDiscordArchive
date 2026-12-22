import { channel } from "node:diagnostics_channel";
import { existsSync, writeFileSync } from "node:fs";

// Count history calls in the isolated Bot container without retaining the URL or payload.
export function observeHistory(onRequest: () => void) {
  const sources = ["undici:request:create", "http.client.request.start"].map((name) =>
    channel(name),
  );
  function report(message: unknown) {
    const { request } = message as { request?: { method?: string; path?: string } };
    if (request?.method === "GET" && /\/channels\/\d+\/messages(?:\?|$)/.test(request.path ?? ""))
      onRequest();
  }
  for (const source of sources) source.subscribe(report);
  return () => {
    for (const source of sources) source.unsubscribe(report);
  };
}

// While the hold file exists, a search write starts and never ends, so a check can kill the bot there.
export function holdSearch(send: typeof fetch, hold: string, started: string): typeof fetch {
  return (input, init) => {
    if (!/\/_doc\/\d+(?:\?|$)/.test(String(input)) || !existsSync(hold)) return send(input, init);
    writeFileSync(started, "");
    return new Promise(() => {});
  };
}

if (process.argv[1]?.endsWith("/apps/bot/dist/main.js")) {
  observeHistory(() => console.log("history-request"));
  globalThis.fetch = holdSearch(globalThis.fetch, "/tmp/search.hold", "/tmp/search.started");
  console.log("history-probe-ready");
}
