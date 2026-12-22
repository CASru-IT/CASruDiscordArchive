import { expect } from "@playwright/test";
import { writer } from "../../packages/search/src/adapters/opensearch/index.js";
import { sync } from "../../packages/search/src/index.js";
import { Given, Then, When } from "../fixtures.ts";

type Written = { index: string; id: string; version: string | null; body: unknown };
const saved = (index: string): Written => ({
  index,
  id: "1",
  version: "8",
  body: { id: "1", erased: true },
});

Given("更新依頼の送り先に2つの索引があり、片方だけが止まっている", ({ delivery }) => {
  const job = { id: "1", sequence: 8n, lease: "test" };
  const source = {
    read: async () => ({ id: "1", erased: true as const }),
    retry: async () => {
      delivery.actions.push("retry");
    },
    complete: async () => {
      delivery.actions.push("done");
    },
  };
  delivery.offline = true;
  const write = writer("http://search:9200", ["first", "second"], {
    report: () => {},
    request: async (input, init) => {
      const url = new URL(String(input));
      const [, index, kind, id] = url.pathname.split("/");
      if (!index || kind !== "_doc" || !id) throw Error();
      if (delivery.offline && index === "second") return Response.json({}, { status: 503 });
      const version = url.searchParams.get("version");
      const external = url.searchParams.get("version_type") === "external";
      const stored = (delivery.written as Written[]).find((w) => w.index === index && w.id === id);
      // Like OpenSearch, refuse only a version that is not newer than the stored one.
      if (external && stored && BigInt(version ?? 0) <= BigInt(stored.version ?? 0))
        return Response.json(
          { error: { type: "version_conflict_engine_exception" } },
          { status: 409 },
        );
      const body = JSON.parse(String(init?.body));
      delivery.written.push({ index, id, version: external ? version : null, body });
      return Response.json({ result: "created" }, { status: 201 });
    },
  });
  delivery.send = () => sync(job, source, write);
});
When("2つの索引へ依頼を送る", async ({ delivery }) => {
  await delivery.send?.();
});
Then("動いている索引だけに書き込まれ、依頼は再試行の対象として残る", ({ delivery }) => {
  expect(delivery.actions).toEqual(["retry"]);
  expect(delivery.written).toEqual([saved("first")]);
});
When("止まっていた索引が復帰して同じ依頼を送り直す", async ({ delivery }) => {
  delivery.offline = false;
  await delivery.send?.();
});
Then("同じ版が両方の索引にそろい、依頼が完了する", ({ delivery }) => {
  expect(delivery.actions).toEqual(["retry", "done"]);
  expect(delivery.written).toEqual([saved("first"), saved("second")]);
});
