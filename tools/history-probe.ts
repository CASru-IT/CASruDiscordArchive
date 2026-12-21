import { channel } from "node:diagnostics_channel";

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

if (process.argv[1]?.endsWith("/apps/bot/dist/main.js")) {
  observeHistory(() => console.log("history-request"));
  console.log("history-probe-ready");
}
