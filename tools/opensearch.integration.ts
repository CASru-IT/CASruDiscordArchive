import { strict as assert } from "node:assert";
import { project, type SearchCondition, type Snapshot, sync } from "@casru/search";
import { buildVersionQuery, createIndex, writer } from "@casru/search/opensearch";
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
const createdAt = new Date("2026-01-01T00:00:00.000Z");
const editedAt = new Date("2026-01-01T00:01:00.000Z");
const snapshot = {
  id: "100",
  guildId: "1",
  channelId: "2",
  author: "3",
  current: 2,
  createdAt,
  deletedAt: null,
  versions: [
    {
      revision: 1,
      at: createdAt,
      content: "図書館で集合",
      files: [{ id: "4", name: "地図.TAR.gz  ", size: 1 }],
    },
    {
      revision: 2,
      at: editedAt,
      content: "体育館で集合",
      files: [{ id: "5", name: "案内.pdf", size: 2 }],
    },
  ],
} satisfies Snapshot;
const post = project(snapshot);
const write = writer(base, [name]);
const source = async (id: string) =>
  (
    await request(
      name +
        "/_doc/" +
        id +
        "?_source_excludes=contentPattern,contentPatternUnsafe,versions.contentExact,versions.contentLong,versions.contentFingerprint",
    )
  )._source;
async function count(must: unknown[]) {
  const query = { nested: { path: "versions", query: { bool: { must } } } };
  return (await request(name + "/_count", "POST", { query })).count;
}
const byFile = (field: string, value: string) => ({
  nested: { path: "versions.files", query: { term: { [field]: value } } },
});
await createIndex(base, name);
await request(name + "/_settings", "PUT", { "index.gc_deletes": "50ms" });
await write(project({ ...snapshot, versions: snapshot.versions.slice(0, 1), current: 1 }), low);
await write(post, high);
await write(post, high);
await write(project({ ...snapshot, author: "old" }), low);
assert.deepEqual(await source(snapshot.id), post);
await request(name + "/_refresh", "POST");
assert.equal(
  await count([
    { match: { "versions.content": "図書館" } },
    byFile("versions.files.name.raw", "地図.TAR.gz  "),
  ]),
  1,
);
assert.equal(
  await count([
    { match: { "versions.content": "図書館" } },
    byFile("versions.files.name.raw", "案内.pdf"),
  ]),
  0,
);
assert.equal(
  await count([
    { match: { "versions.content": "公園" } },
    byFile("versions.files.name.raw", "地図.TAR.gz  "),
  ]),
  0,
);
assert.equal(
  await count([
    { term: { "versions.current": true } },
    { term: { "versions.id": snapshot.id } },
    { term: { "versions.author": snapshot.author } },
    { term: { "versions.createdAt": createdAt.toISOString() } },
    { term: { "versions.edited": true } },
    { term: { "versions.deleted": false } },
    { match: { "versions.content": "体育館" } },
    byFile("versions.files.extensions", "pdf"),
  ]),
  1,
);
assert.equal(
  await count([
    { term: { "versions.current": true } },
    byFile("versions.files.extensions", "tar.gz"),
  ]),
  0,
);
assert.equal(
  await count([
    { term: { "versions.current": false } },
    { term: { "versions.edited": true } },
    { match: { "versions.content": "図書館" } },
    byFile("versions.files.extensions", "tar.gz"),
    byFile("versions.files.extensions", "gz"),
  ]),
  1,
);
assert.equal(await count([byFile("versions.files.extensions", "tar")]), 0);
console.log(
  "OK: Japanese text, per-version metadata, compound extensions, and exact external version",
);

const place = (guildId: string, channelId: string) => ({ guildId, channelId });
async function search(
  condition: SearchCondition,
  includeHistory = false,
  places = [place("1", "2")],
) {
  const built = buildVersionQuery({ places, condition, includeHistory });
  assert(built.ok);
  const { hits } = await request(name + "/_search", "POST", built.body);
  return hits.hits.map((hit: { _id: string }) => hit._id).sort();
}
const text = (value: string): SearchCondition => ({ type: "text", value });
const all = (...clauses: SearchCondition[]): SearchCondition => ({ type: "and", clauses });
const not = (clause: SearchCondition): SearchCondition => ({ type: "not", clause });
const extension = (value: string): SearchCondition => ({ type: "attachmentExtension", value });
await write(
  project({
    ...snapshot,
    id: "104",
    author: "6",
    current: 1,
    createdAt: new Date("2026-01-01T00:00:00.001Z"),
    versions: [{ revision: 1, at: editedAt, content: "公園で集合", files: [] }],
  }),
  high,
);
await write({ id: "105", erased: true }, high);
await request(name + "/_refresh", "POST");
// Every version of post 100 matches, yet it is returned once.
assert.deepEqual(await search(text("集合"), true), ["100", "104"]);
assert.deepEqual(await search(text("図書館")), []);
assert.deepEqual(await search(text("図書館"), true), ["100"]);
assert.deepEqual(await search(text("図書館 体育館"), true), []);
assert.deepEqual(await search(all(text("図書館"), extension("PDF")), true), []);
assert.deepEqual(await search(all(text("図書館"), extension("TAR.GZ")), true), ["100"]);
assert.deepEqual(await search(not(text("体育館"))), ["104"]);
assert.deepEqual(await search(not(text("体育館")), true), ["100", "104"]);
assert.deepEqual(await search({ type: "attachmentName", value: "案内" }), ["100"]);
assert.deepEqual(await search({ type: "hasAttachment", value: true }), ["100"]);
assert.deepEqual(await search({ type: "hasAttachment", value: false }), ["104"]);
assert.deepEqual(await search({ type: "createdAt", to: "2026-01-01T09:00:00+09:00" }), ["100"]);
assert.deepEqual(
  await search({
    type: "or",
    clauses: [
      all({ type: "messageId", value: "100" }, { type: "edited", value: false }),
      all({ type: "author", value: "6" }, { type: "deleted", value: false }),
    ],
  }),
  ["104"],
);
assert.deepEqual(await search(text("集合"), true, [place("1", "9")]), []);
// Guild 1 and channel 2 are both selected here, but never as the same place.
const crossed = [place("1", "3"), place("2", "2")];
assert.deepEqual(await search(text("集合"), true, crossed), []);
const many = Array.from({ length: 600 }, (_, i) => place("1", String(1000 + i)));
assert.deepEqual(await search(text("集合"), true, [...many, place("1", "2")]), ["100", "104"]);
assert.deepEqual(await search(text("集合"), true, [...many, ...crossed]), []);
// Kuromoji splits these kanji into one word per character, the costliest text for OpenSearch.
const kanji = (start: number, length: number) =>
  String.fromCodePoint(...Array.from({ length }, (_, i) => 0x4e00 + (start + i) * 7));
const longest: SearchCondition = {
  type: "or",
  clauses: [
    text("集合"),
    ...[0, 200, 400].map((start) => text(kanji(start, 200))),
    { type: "attachmentName", value: kanji(600, 198) },
  ],
};
const guilds = Array.from({ length: 95 }, (_, i) => place(String(i + 1), "2"));
assert.deepEqual(await search(longest, true, guilds), ["100", "104"]);
const excessive = buildVersionQuery({
  places: guilds,
  includeHistory: true,
  condition: {
    type: "or",
    clauses: Array.from({ length: 31 }, (_, i) => text(kanji(i * 200, 200))),
  },
});
assert.deepEqual(excessive.ok ? "accepted" : excessive.issues.map((issue) => issue.code), [
  "max_total_text_exceeded",
]);
console.log("OK: conditions match within one version and return each post once");
// #85: run against the real OpenSearch after regex search is implemented.
const regex = (value: string) => ({ type: "regex", value }) as unknown as SearchCondition;
const longBody = "a".repeat(17000) + "末尾印";
for (const [id, versions] of [
  [
    "201",
    [
      { content: longBody, files: ["same.pdf"] },
      { content: longBody, files: ["same.pdf"] },
    ],
  ],
  [
    "202",
    [
      { content: longBody, files: ["old.pdf"] },
      { content: "別の本文", files: ["new.pdf"] },
    ],
  ],
  ["203", [{ content: "", files: [] }]],
  ["205", [{ content: "a\nb", files: [] }]],
  ["206", [{ content: "axb", files: [] }]],
  ["207", [{ content: "x\na\nb", files: [] }]],
  ["208", [{ content: "a.b", files: [] }]],
] as const) {
  await write(
    project({
      ...snapshot,
      id,
      current: versions.length,
      versions: versions.map((v, i) => ({
        revision: i + 1,
        at: editedAt,
        content: v.content,
        files: v.files.map((name, j) => ({ id: `${id}${i}${j}`, name, size: 1 })),
      })),
    }),
    high,
  );
}
await write({ id: "204", erased: true }, high);
await request(name + "/_refresh", "POST");
const inCases = (condition: SearchCondition): SearchCondition =>
  all(
    {
      type: "or",
      clauses: ["201", "202", "203", "204"].map((value) => ({ type: "messageId", value })),
    },
    condition,
  );
const tail = regex("末尾印$");
assert.deepEqual(await search(inCases(tail)), ["201"]);
assert.deepEqual(await search(inCases(tail), true), ["201", "202"]);
assert.deepEqual(await search(inCases(not(tail))), ["202", "203"]);
assert.deepEqual(await search(inCases(not(tail)), true), ["202", "203"]);
assert.deepEqual(await search(inCases(regex("^$")), true), ["203"]);
assert.deepEqual(await search(inCases({ type: "or", clauses: [tail, text("別の本文")] }), true), [
  "201",
  "202",
]);
assert.deepEqual(
  await search(inCases(all(tail, { type: "attachmentName", value: "old.pdf" })), true),
  ["202"],
);
assert.deepEqual(
  await search(inCases(all(tail, { type: "attachmentName", value: "new.pdf" })), true),
  [],
);

// Synthetic cases check the same semantics against OpenSearch as the domain matcher.
const syntaxCases = (condition: SearchCondition) =>
  all(
    {
      type: "or",
      clauses: ["205", "206", "207", "208"].map((value) => ({ type: "messageId", value })),
    },
    condition,
  );
assert.deepEqual(await search(syntaxCases(regex("^a.b$"))), ["206", "208"]);
assert.deepEqual(await search(syntaxCases(regex(String.raw`^a\nb$`))), ["205"]);
assert.deepEqual(await search(syntaxCases(regex(String.raw`a\.b`))), ["208"]);
assert.deepEqual(await search(syntaxCases(regex("^b$"))), []);

// The engine's determinization limit is independent of the documented 256-state validator.
// limit.log measured a.{12}b failing at OpenSearch's default boundary.
const engineLimit = await fetch(base + "/" + name + "/_search", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({
    query: {
      nested: {
        path: "versions",
        query: {
          regexp: {
            "versions.content.raw": {
              value: ".*a.{12}b.*",
              flags: "NONE",
              max_determinized_states: 10000,
            },
          },
        },
      },
    },
  }),
});
assert.equal(engineLimit.status, 400);
const engineError = await engineLimit.json();
// limit.log records query_shard_exception and "Determinizing automaton".
assert.match(JSON.stringify(engineError.error), /query_shard_exception/);
assert.match(JSON.stringify(engineError.error), /Determinizing automaton/);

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
  await write(project({ ...snapshot, id }), high);
  await write({ id, erased: true }, high + 1n);
  await forgetDeletions("9" + id);
  await write(project({ ...snapshot, id }), high);
  assert.deepEqual(await source(id), { id, erased: true });
}
await request(name + "/_refresh", "POST");
assert.equal(
  await count([
    { match: { "versions.content": "図書館" } },
    byFile("versions.files.extensions", "tar.gz"),
  ]),
  0,
);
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
