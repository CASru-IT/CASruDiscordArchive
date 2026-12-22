import { expect } from "@playwright/test";
import { writer } from "../../packages/search/src/adapters/opensearch/index.js";
import { sync } from "../../packages/search/src/index.js";
import { Then } from "../fixtures.ts";

Then("片方だけの書き込みでは依頼が残り、再送で同じ版が両方にそろうと完了する", async () => {
  const job = { id: "1", sequence: 8n, lease: "test" };
  const actions: string[] = [];
  const source = {
    read: async () => ({ id: "1", erased: true as const }),
    retry: async () => {
      actions.push("retry");
    },
    complete: async () => {
      actions.push("done");
    },
  };
  let offline = true;
  const written = new Set<string>();
  const write = writer("http://search:9200", ["first", "second"], {
    report: () => {},
    request: async (url) => {
      const target = new URL(String(url)).pathname.split("/")[1];
      if (!target) throw Error();
      if (offline && target === "second") return Response.json({}, { status: 503 });
      if (written.has(target))
        return Response.json(
          { error: { type: "version_conflict_engine_exception" } },
          { status: 409 },
        );
      written.add(target);
      return Response.json({ result: "created" }, { status: 201 });
    },
  });
  await sync(job, source, write);
  expect(actions).toEqual(["retry"]);
  expect([...written]).toEqual(["first"]);
  offline = false;
  await sync(job, source, write);
  expect(actions).toEqual(["retry", "done"]);
  expect([...written]).toEqual(["first", "second"]);
});
