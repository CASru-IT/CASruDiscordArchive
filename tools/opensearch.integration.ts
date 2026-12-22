import { strict as assert } from "node:assert";
import { type SearchDocument, sync } from "@casru/search";
import { createIndex, writer } from "@casru/search/opensearch";
import { until } from "./until.integration.ts";

if (process.env.APP_ENV !== "verify") throw Error("隔離環境専用です");
const base = "http://search:9200";
const name = "verify-posts";
async function request(path: string, method = "GET", body?: unknown) {
  const response = await fetch(base + "/" + path, {
    method,
    headers: { "content-type": "application/json" },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  assert(response.ok, await response.clone().text());
  return response.json();
}
const high = 9007199254740993n,
  low = high - 1n;
const at = "2026-01-01T00:00:00.000Z";
const post = {
  id: "100",
  guildId: "1",
  channelId: "2",
  author: "3",
  current: 2,
  createdAt: at,
  deletedAt: null,
  erased: false,
  versions: [
    { revision: 1, at, content: "図書館で集合", files: [{ id: "4", name: "地図.png", size: 1 }] },
    { revision: 2, at, content: "体育館で集合", files: [{ id: "5", name: "案内.pdf", size: 2 }] },
  ],
} satisfies SearchDocument;
const write = writer(base, [name]);
const source = async (id: string) => (await request(name + "/_doc/" + id))._source;
async function count(text: string, file: string) {
  const query = {
    nested: {
      path: "versions",
      query: {
        bool: {
          must: [
            { match: { "versions.content": text } },
            {
              nested: {
                path: "versions.files",
                query: { term: { "versions.files.name.raw": file } },
              },
            },
          ],
        },
      },
    },
  };
  return (await request(name + "/_count", "POST", { query })).count;
}
await createIndex(base, name);
await request(name + "/_settings", "PUT", { "index.gc_deletes": "50ms" });
await write({ ...post, versions: post.versions.slice(0, 1), current: 1 }, low);
await write(post, high);
await write(post, high);
await write({ ...post, author: "old" }, low);
assert.deepEqual(await source(post.id), post);
await request(name + "/_refresh", "POST");
assert.equal(await count("図書館", "地図.png"), 1);
assert.equal(await count("図書館", "案内.pdf"), 0);
assert.equal(await count("公園", "地図.png"), 0);
console.log("OK: Japanese text and same-revision attachment, exact external version");
// OpenSearch rejects older versions only until it forgets a deletion. See that happen to a later one.
async function forgetDeletions(probe: string) {
  const put = (version: number) =>
    fetch(`${base}/${name}/_doc/${probe}?version=${version}&version_type=external`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id: probe, erased: true }),
    });
  const remove = (version: number) =>
    request(`${name}/_doc/${probe}?version=${version}&version_type=external`, "DELETE");
  assert((await put(2)).ok);
  await remove(3);
  await until(async () => {
    await request(name + "/_refresh", "POST");
    const { ok, status } = await put(1);
    assert(ok || status === 409);
    return ok;
  }, "削除の記録が期限切れになる");
}
for (const id of ["100", "101"]) {
  await write({ ...post, id }, high);
  await write({ id, erased: true }, high + 1n);
  await forgetDeletions("9" + id);
  await write({ ...post, id }, high);
  assert.deepEqual(await source(id), { id, erased: true });
}
await request(name + "/_refresh", "POST");
assert.equal(await count("図書館", "地図.png"), 0);
console.log("OK: erased content survives neither replay nor expiry");

const job = { id: "102", sequence: high, lease: "test" };
const outcomes: string[] = [];
const queue = {
  read: async () => ({ id: job.id, erased: true as const }),
  complete: async () => {
    outcomes.push("done");
  },
  retry: async () => {
    outcomes.push("retry");
  },
};
const second = "verify-secondary";
const both = writer(base, [name, second], { report: () => {} });
await sync(job, queue, both);
assert.deepEqual(outcomes, ["retry"]);
assert.equal((await fetch(base + "/" + second, { method: "HEAD" })).status, 404);
await createIndex(base, second);
await sync(job, queue, both);
assert.deepEqual(outcomes, ["retry", "done"]);
assert.deepEqual((await request(second + "/_doc/" + job.id))._source, await source(job.id));

let first = true;
const interrupted = writer(base, [name], {
  report: () => {},
  request: async (url, options) => {
    const response = await fetch(url, options);
    if (!first) return response;
    first = false;
    assert.equal(response.status, 201);
    await response.body?.cancel();
    return new Response(
      new ReadableStream({
        start(c) {
          c.error(new Error("connection reset"));
        },
      }),
      { status: 201 },
    );
  },
});
const next = { ...job, id: "103" };
const pending = { ...queue, read: async () => ({ id: next.id, erased: true as const }) };
assert.equal(await sync(next, pending, interrupted), "retry");
assert.deepEqual(await source(next.id), { id: next.id, erased: true });
assert.equal(await sync(next, pending, interrupted), "done");
assert.deepEqual(outcomes, ["retry", "done", "retry", "done"]);
console.log("OK: retry after partial write and interrupted response");
