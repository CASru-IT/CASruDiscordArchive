// Docker commands block the event loop. A server may close an idle connection meanwhile, and the
// next request would fail on it by chance. Open a connection for every request instead.
const send = globalThis.fetch;
globalThis.fetch = (input, init) => {
  if (input instanceof Request) return send(input, init);
  const headers = new Headers(init?.headers);
  headers.set("connection", "close");
  return send(input, { ...init, headers });
};
