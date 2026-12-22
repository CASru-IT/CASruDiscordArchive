import { strict as assert } from "node:assert";
import { erase, findPosts, indexPending, persist, readForIndex } from "@casru/archive/postgres";
import { connect } from "@casru/db";
import { type Selection, searchScope } from "@casru/scope";
import { discover, enable, listGuilds, readGuild } from "@casru/scope/postgres";
import { createSearch, project, type SearchCriteria } from "@casru/search";
import { createIndex, searchIndex, writer } from "@casru/search/opensearch";

if (process.env.APP_ENV !== "verify") throw Error("隔離環境専用です");
const { db, sql } = connect();
const base = "http://search:9200";
const name = "verify-search";
const [a, b, c, d] = ["9601", "9602", "9603", "9604"] as const;
const guilds = [a, b, c, d];
const write = writer(base, [name]);
let sequence = 0n;

// Nothing refreshes the index here: a search has to see every write that finished before it.
async function reflect(id: string) {
  await write(project(await readForIndex(db, id)), ++sequence);
}
async function save(id: string, channelId: string, content: string, second = 0) {
  const guildId = channelId.slice(0, 4);
  const createdAt = new Date(Date.UTC(2026, 4, 1, 9, 0, second)).toISOString();
  const event = {
    kind: "create" as const,
    ...{ id, guildId, channelId, author: "合成", content, createdAt, reference: null },
  };
  const { status } = await db.transaction((tx) =>
    persist(tx, event, "manual", (g) => readGuild(tx, g)),
  );
  assert.equal(status, "new");
  await reflect(id);
}
const service = createSearch(
  {
    guilds: () => listGuilds(db),
    pending: () => indexPending(db),
    posts: (ids) => findPosts(db, ids),
    index: searchIndex(base, async () => name),
  },
  { pageSize: 2 },
);
const channel = (guildId: string): Selection => ({ guildId, nodeId: `${guildId}1` });
const thread = (guildId: string, n: number): Selection => ({ guildId, nodeId: guildId + n });
const past = (includeHistory: boolean): SearchCriteria => ({
  scope: { selection: [channel(b)] },
  condition: { type: "text", value: "花見" },
  includeHistory,
});
const criteria = (selection: Selection[], includeThreads = true): SearchCriteria => ({
  scope: { selection, includeThreads },
  condition: { type: "text", value: "学祭" },
});
async function page(request: SearchCriteria, cursor: string | null = null) {
  const result = await service.page(request, cursor);
  assert(result.ok, JSON.stringify(result));
  return result;
}
async function rest(request: SearchCriteria, start: string | null = null) {
  const ids: string[] = [];
  let cursor = start;
  do {
    const result = await page(request, cursor);
    ids.push(...result.hits.map((post) => post.id));
    cursor = result.nextCursor;
  } while (cursor !== null);
  return ids;
}
async function listed(request: SearchCriteria) {
  const { selection, includeThreads = true } = request.scope;
  const { places } = searchScope(await listGuilds(db), [...selection], { includeThreads });
  const result = await service.list({
    places,
    condition: request.condition,
    includeHistory: request.includeHistory ?? false,
  });
  assert(result.ok, JSON.stringify(result));
  const ids: string[] = [];
  for await (const id of result.ids) ids.push(id);
  return ids;
}

try {
  await createIndex(base, name);
  for (const id of guilds) {
    const node = (suffix: string, kind: "category" | "channel" | "thread", parent?: string) => ({
      ...{ id: id + suffix, name: "雑談", kind, accessible: true },
      parentId: parent ? id + parent : null,
    });
    const nodes = [
      node("0", "category"),
      node("1", "channel", "0"),
      node("2", "thread", "1"),
      node("3", "thread", "1"),
    ];
    await discover(db, { id, name: "合成", nodes });
    await enable(db, id, true);
  }
  // Equal times and IDs of different lengths decide the order between pages.
  await save("969", `${a}1`, "学祭の集合場所");
  await save("9610", `${a}2`, "学祭の買い出し");
  await save("96100", `${a}3`, "学祭の当番");
  await save("9611", `${b}1`, "学祭の企画");
  await save("968", `${c}1`, "学祭の予算", 5);
  await save("9600000000000000001", `${d}2`, "学祭の写真", 6);
  await save("9612", `${a}1`, "会議の予定", 7);

  const ofA = ["969", "9610", "96100"];
  const mixed = [
    { guildId: a, nodeId: null },
    channel(a),
    { guildId: b, nodeId: `${b}0` },
    channel(c),
    thread(d, 2),
  ];
  const everything = [...ofA, "9611", "968", "9600000000000000001"];
  for (const [request, expected] of [
    [criteria([channel(a)]), ofA],
    [criteria([channel(a)], false), ["969"]],
    [criteria([channel(a), thread(a, 2)]), ofA],
    [criteria([thread(a, 2)]), ["9610"]],
    [criteria([channel(a), channel(b)]), [...ofA, "9611"]],
    [criteria(mixed), everything],
  ] as const) {
    const ids = await rest(request);
    assert.deepEqual([...ids].sort(), [...expected].sort());
    assert.deepEqual(await listed(request), ids);
  }
  console.log("OK: every page and the full listing return the selected places once");

  await save("9613", `${b}1`, "花見の案内", 8);
  const edit = {
    kind: "edit" as const,
    ...{ id: "9613", guildId: b, channelId: `${b}1`, content: "会場の変更" },
    editedAt: new Date(Date.UTC(2026, 4, 1, 9, 1)).toISOString(),
  };
  await db.transaction((tx) => persist(tx, edit, "manual", (g) => readGuild(tx, g)));
  await reflect("9613");
  assert.deepEqual((await page(past(false))).hits, []);
  assert.deepEqual(await listed(past(false)), []);
  const { hits } = await page(past(true));
  assert.deepEqual(
    hits.map((post) => [post.id, post.content, post.edited]),
    [["9613", "会場の変更", true]],
  );
  assert.deepEqual(await listed(past(true)), ["9613"]);
  console.log("OK: a match in an old version returns the current text");

  // A Discord deletion is retained in the archive and remains searchable by deletion status.
  await save("9614", `${b}1`, "削除された合成投稿", 9);
  await db.transaction((tx) =>
    persist(tx, { kind: "delete", id: "9614", guildId: b, channelId: `${b}1` }, "manual", (g) =>
      readGuild(tx, g),
    ),
  );
  await reflect("9614");
  const deleted: SearchCriteria = {
    scope: { selection: [channel(b)] },
    condition: { type: "deleted", value: true },
  };
  const deletedPage = await page(deleted);
  assert.deepEqual(
    deletedPage.hits.map((p) => p.id),
    ["9614"],
  );
  assert.ok(deletedPage.hits[0]?.deletedAt);
  assert.deepEqual(await listed(deleted), ["9614"]);

  const first = await page(criteria(mixed));
  assert.deepEqual(
    first.hits.map((post) => post.id),
    ["9600000000000000001", "968"],
  );
  await save("9700", `${a}1`, "学祭の追加連絡", 30);
  await save("9701", `${a}1`, "学祭の遅れて届いた連絡");
  const storage = { remove: async () => {} };
  await erase(db, storage, b, `${b}1`, "9611", true);
  const following = await rest(criteria(mixed), first.nextCursor);
  assert.deepEqual([...following].sort(), [...ofA].sort());
  const again = await rest(criteria(mixed));
  assert.deepEqual(
    [...again].sort(),
    [...ofA, "968", "9600000000000000001", "9700", "9701"].sort(),
  );
  assert.deepEqual(await listed(criteria(mixed)), again);
  assert.equal((await page(criteria(mixed))).indexPending, true);
  console.log("OK: paging keeps its snapshot, and stale erased posts never return");

  const open = await page(criteria(mixed));
  const removed = await fetch(`${base}/_search/point_in_time/_all`, { method: "DELETE" });
  assert(removed.ok);
  assert.deepEqual(await service.page(criteria(mixed), open.nextCursor), {
    ok: false,
    code: "expired",
  });
  console.log("OK: an expired snapshot is not reported as the end of the results");
} finally {
  await sql.end();
}
