import { expect } from "@playwright/test";
import { writer } from "../../packages/search/src/adapters/opensearch/index.js";
import { sync } from "../../packages/search/src/index.js";
import { Given, Then, When } from "../fixtures.ts";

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
    request: async (url) => {
      const target = new URL(String(url)).pathname.split("/")[1];
      if (!target) throw Error();
      if (delivery.offline && target === "second") return Response.json({}, { status: 503 });
      if (delivery.written.includes(target))
        return Response.json(
          { error: { type: "version_conflict_engine_exception" } },
          { status: 409 },
        );
      delivery.written.push(target);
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
  expect(delivery.written).toEqual(["first"]);
});
When("止まっていた索引が復帰して同じ依頼を送り直す", async ({ delivery }) => {
  delivery.offline = false;
  await delivery.send?.();
});
Then("同じ版が両方の索引にそろい、依頼が完了する", ({ delivery }) => {
  expect(delivery.actions).toEqual(["retry", "done"]);
  expect(delivery.written).toEqual(["first", "second"]);
});
