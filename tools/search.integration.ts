import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import {
  erase,
  exportMessageExists,
  findPosts,
  indexCatalog,
  indexPending,
  listExportMessageIds,
  persist,
  prepareExportGuard,
  readForExport,
  readForIndex,
} from "@casru/archive/postgres";
import { volume } from "@casru/archive/volume";
import { createZipper } from "@casru/archive/zip";
import { connect } from "@casru/db";
import { type Selection, searchScope } from "@casru/scope";
import { discover, enable, listGuilds, readGuild } from "@casru/scope/postgres";
import { createSearch, project, type SearchCriteria } from "@casru/search";
import { createIndex, searchIndex, writer } from "@casru/search/opensearch";
import { buildApp, createExportService } from "../apps/api/dist/app.js";
import { parseZip64 } from "./zip-fixture.integration.ts";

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
    posts: (ids, includeVersions) => findPosts(db, ids, includeVersions),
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
      node("4", "category"),
      node("5", "channel", "0"),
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
  // Raw keyword fields omit this body. Results must be checked against stored versions,
  // even when a wildcard field makes every body available as an index candidate.
  const longBody = "a".repeat(40000) + "末尾印";
  assert(Buffer.byteLength(longBody) > 32766);
  const file = (id: string, name: string) => ({
    id,
    name,
    size: 1,
    open: async () => {
      throw Error("本文のみの試験");
    },
  });
  for (const [id, oldName, currentContent, currentName] of [
    ["9710", "same.pdf", longBody, "same.pdf"],
    ["9711", "old.pdf", "別の本文", "new.pdf"],
  ] as const) {
    const key = { id, guildId: d, channelId: `${d}1` };
    await db.transaction((tx) =>
      persist(
        tx,
        {
          ...key,
          kind: "create",
          author: "合成",
          content: longBody,
          createdAt: "2026-05-01T10:00:00.000Z",
          reference: null,
          attachments: [file(`${id}1`, oldName)],
        },
        "manual",
        (g) => readGuild(tx, g),
      ),
    );
    await db.transaction((tx) =>
      persist(
        tx,
        {
          ...key,
          kind: "edit",
          content: currentContent,
          editedAt: "2026-05-01T10:01:00.000Z",
          attachments: [file(`${id}2`, currentName)],
        },
        "manual",
        (g) => readGuild(tx, g),
      ),
    );
    await reflect(id);
  }
  const regex = { type: "regex", value: "末尾印$" } as unknown as SearchCriteria["condition"];
  const cases = {
    type: "or",
    clauses: ["9710", "9711"].map((value) => ({ type: "messageId" as const, value })),
  } as const;
  const and = (...clauses: SearchCriteria["condition"][]): SearchCriteria["condition"] => ({
    type: "and",
    clauses,
  });
  const request = (
    condition: SearchCriteria["condition"],
    includeHistory = true,
  ): SearchCriteria => ({
    scope: { selection: [channel(d)] },
    condition: and(cases, condition),
    includeHistory,
  });
  for (const [query, expected] of [
    [
      request(regex),
      [
        ["9710", longBody],
        ["9711", "別の本文"],
      ],
    ],
    [request(regex, false), [["9710", longBody]]],
    [request({ type: "not", clause: regex }, false), [["9711", "別の本文"]]],
    [request({ type: "not", clause: regex }), [["9711", "別の本文"]]],
    [request(and(regex, { type: "attachmentName", value: "same.pdf" })), [["9710", longBody]]],
    [request(and(regex, { type: "attachmentName", value: "old.pdf" })), [["9711", "別の本文"]]],
    [request(and(regex, { type: "attachmentName", value: "new.pdf" })), []],
  ] as const) {
    const hits: { id: string; content: string }[] = [];
    let cursor: string | null = null;
    do {
      const found = await page(query, cursor);
      hits.push(...found.hits);
      cursor = found.nextCursor;
    } while (cursor !== null);
    assert.deepEqual(hits.map((post) => [post.id, post.content]).sort(), [...expected].sort());
    assert.deepEqual((await listed(query)).sort(), expected.map(([id]) => id).sort());
  }
  // Keep the indexed candidate, then change its long current version only in the DB.
  // The pending indicator signals the stale index; this checks filtering of an existing
  // candidate, not completeness for newly matching posts.
  const changedBody = "a".repeat(40000) + "別の末尾";
  await db.transaction((tx) =>
    persist(
      tx,
      {
        kind: "edit",
        id: "9710",
        guildId: d,
        channelId: `${d}1`,
        content: changedBody,
        editedAt: "2026-05-01T10:02:00.000Z",
        attachments: [file("97103", "new.pdf")],
      },
      "manual",
      (g) => readGuild(tx, g),
    ),
  );
  for (const [query, expected] of [
    [request(regex, false), []],
    [
      request({ type: "not", clause: regex }, false),
      [
        ["9710", changedBody],
        ["9711", "別の本文"],
      ],
    ],
    [request(and(regex, { type: "attachmentName", value: "new.pdf" })), []],
    [request(and(regex, { type: "attachmentName", value: "same.pdf" })), [["9710", changedBody]]],
  ] as const) {
    const hits: { id: string; content: string }[] = [];
    let cursor: string | null = null;
    do {
      const result = await page(query, cursor);
      assert.equal(result.indexPending, true);
      hits.push(...result.hits);
      cursor = result.nextCursor;
    } while (cursor !== null);
    assert.deepEqual(hits.map(({ id, content }) => [id, content]).sort(), [...expected].sort());
    assert.deepEqual((await listed(query)).sort(), expected.map(([id]) => id).sort());
  }
  // Kuromoji matches both query tokens even when the phrase is not a substring.
  await save("9721", `${d}1`, "集合 図書館 regex印", 40);
  await reflect("9721");
  const morphology: SearchCriteria = {
    scope: { selection: [channel(d)] },
    includeHistory: true,
    condition: and(
      { type: "messageId", value: "9721" },
      { type: "text", value: "図書館で集合" },
      { type: "regex", value: "regex印" },
    ),
  };
  const morphologyPage = await page(morphology);
  assert.deepEqual(
    morphologyPage.hits.map((post) => post.id),
    ["9721"],
  );
  assert.deepEqual(await listed(morphology), ["9721"]);

  // Only the 130th version matches the analyzed text condition.
  await save("9722", `${d}1`, "別の語 regex印", 41);
  for (let revision = 2; revision <= 130; revision++) {
    await db.transaction((tx) =>
      persist(
        tx,
        {
          kind: "edit",
          id: "9722",
          guildId: d,
          channelId: `${d}1`,
          content: revision === 130 ? "集合 図書館 regex印" : "別の語 regex印",
          editedAt: new Date(Date.UTC(2026, 4, 1, 10, 0, 0, revision)).toISOString(),
          attachments: [],
        },
        "manual",
        (g) => readGuild(tx, g),
      ),
    );
  }
  const countVersions =
    await sql`select count(*)::int as n from message_revisions where message_id = '9722'`;
  assert.equal(countVersions[0]?.n, 130);
  await reflect("9722");
  const manyVersions: SearchCriteria = {
    scope: { selection: [channel(d)] },
    includeHistory: true,
    condition: and(
      { type: "messageId", value: "9722" },
      { type: "text", value: "図書館で集合" },
      { type: "regex", value: "regex印" },
    ),
  };
  assert.deepEqual(
    (await page(manyVersions)).hits.map((post) => post.id),
    ["9722"],
  );
  assert.deepEqual(await listed(manyVersions), ["9722"]);

  // A version not yet indexed cannot safely be evaluated for analyzed text.
  await save("9723", `${d}1`, "a 集合 図書館", 42);
  await reflect("9723");
  await db.transaction((tx) =>
    persist(
      tx,
      {
        kind: "edit",
        id: "9723",
        guildId: d,
        channelId: `${d}1`,
        content: "x 集合 図書館",
        editedAt: "2026-05-01T10:02:00.000Z",
        attachments: [],
      },
      "manual",
      (g) => readGuild(tx, g),
    ),
  );
  const pendingVersion: SearchCriteria = {
    scope: { selection: [channel(d)] },
    condition: and(
      { type: "messageId", value: "9723" },
      {
        type: "or",
        clauses: [
          { type: "regex", value: "^a" },
          { type: "text", value: "図書館で集合" },
        ],
      },
    ),
  };
  assert.equal(await indexPending(db), true);
  assert.deepEqual(await service.page(pendingVersion), { ok: false, code: "unavailable" });

  // The PIT still contains deleted=false; the canonical row now says deleted=true.
  await save("9724", `${d}1`, "正本印", 43);
  await reflect("9724");
  await db.transaction((tx) =>
    persist(tx, { kind: "delete", id: "9724", guildId: d, channelId: `${d}1` }, "manual", (g) =>
      readGuild(tx, g),
    ),
  );
  const deletedAfterSnapshot: SearchCriteria = {
    scope: { selection: [channel(d)] },
    condition: and(
      { type: "messageId", value: "9724" },
      { type: "regex", value: "印" },
      {
        type: "or",
        clauses: [
          { type: "deleted", value: false },
          { type: "text", value: "存在しない語" },
        ],
      },
    ),
  };
  assert.deepEqual((await page(deletedAfterSnapshot)).hits, []);
  assert.deepEqual(await listed(deletedAfterSnapshot), []);

  // A delayed edit updates inherited fields while retaining the current revision number.
  await save("9725", `${d}1`, "古い語 正本印", 44);
  await db.transaction((tx) =>
    persist(
      tx,
      {
        kind: "edit",
        id: "9725",
        guildId: d,
        channelId: `${d}1`,
        editedAt: "2026-05-01T10:02:00.000Z",
      },
      "manual",
      (g) => readGuild(tx, g),
    ),
  );
  await reflect("9725");
  await db.transaction((tx) =>
    persist(
      tx,
      {
        kind: "edit",
        id: "9725",
        guildId: d,
        channelId: `${d}1`,
        content: "新しい語 正本印",
        editedAt: "2026-05-01T10:01:00.000Z",
        attachments: [file("97251", "new.pdf")],
      },
      "manual",
      (g) => readGuild(tx, g),
    ),
  );
  const canonical = await readForIndex(db, "9725");
  assert(!("erased" in canonical));
  assert.equal(canonical.current, 2);
  assert.equal(canonical.versions.find((v) => v.revision === 2)?.content, "新しい語 正本印");
  assert.deepEqual(
    canonical.versions.find((v) => v.revision === 2)?.files.map((f) => f.name),
    ["new.pdf"],
  );
  const late: SearchCriteria = {
    scope: { selection: [channel(d)] },
    condition: and(
      { type: "messageId", value: "9725" },
      { type: "regex", value: "印" },
      { type: "text", value: "古い語" },
    ),
  };
  assert.deepEqual(await service.page(late), { ok: false, code: "unavailable" });
  await reflect("9725");
  assert.deepEqual((await page(late)).hits, []);

  // The OpenSearch candidate may overmatch an empty Unicode class; the source removes it.
  const emptySet = `[^\u0000-\u{10ffff}]`;
  const impossible: SearchCriteria = {
    scope: { selection: [channel(d)] },
    condition: and({ type: "messageId", value: "9721" }, { type: "regex", value: emptySet }),
  };
  const candidateIndex = searchIndex(base, async () => name);
  const candidateQuery = {
    places: [{ guildId: d, channelId: `${d}1` }],
    includeHistory: false,
    condition: impossible.condition,
  };
  const pit = await candidateIndex.open(true);
  const candidates = await candidateIndex.read(pit, candidateQuery, null, 10);
  assert(candidates.candidates.some((item: { id: string }) => item.id === "9721"));
  await candidateIndex.close(candidates.snapshot);
  assert.deepEqual((await page(impossible)).hits, []);
  assert.deepEqual(await listed(impossible), []);

  console.log("OK: long version bodies are verified for page and ZIP listing");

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

  // 実APIが同じKuromoji候補・正本範囲を全ページZIPへ引き継ぐ。
  const activeName = await indexCatalog(db).active();
  const activeIndex = await fetch(`${base}/${activeName}`, { method: "HEAD" });
  if (activeIndex.status === 404) await createIndex(base, activeName);
  else assert.ok(activeIndex.ok, "検索用の索引を確認すること");
  const apiWrite = writer(base, [activeName]);
  for (let n = 0; n < 105; n++) {
    const id = String(97000 + n);
    await save(id, `${a}1`, `学祭の合成投稿 ${n}`, n % 60);
    await apiWrite(project(await readForIndex(db, id)), ++sequence);
  }
  const password = readFileSync("/run/secrets/admin_password", "utf8").trim();
  const login = await fetch("http://127.0.0.1:3000/api/session", {
    method: "POST",
    headers: { "content-type": "application/json", "x-casru": "1" },
    body: JSON.stringify({ password }),
  });
  assert.equal(login.status, 200);
  const cookie = login.headers.get("set-cookie")?.split(";")[0];
  assert.ok(cookie);
  for (const [id, place] of [
    ["97990", `${b}1`],
    ["97991", `${a}2`],
    ["97992", `${d}2`],
    ["97993", `${a}1`],
  ] as const) {
    await save(id, place, "学祭の合成投稿", 52);
    await apiWrite(project(await readForIndex(db, id)), ++sequence);
  }
  await erase(db, storage, a, `${a}1`, "97993", true); // 索引は意図的に更新しない。
  const scope = { selection: [channel(a), channel(b), thread(d, 2)], includeThreads: false };
  const condition = { type: "text", value: "学祭" };
  const expected: string[] = [];
  let cursor: string | null = null;
  let pages = 0;
  let pending: boolean | undefined;
  do {
    const response: Response = await fetch("http://127.0.0.1:3000/api/search", {
      method: "POST",
      headers: { "content-type": "application/json", "x-casru": "1", cookie },
      body: JSON.stringify({ scope, condition, cursor }),
    });
    assert.equal(response.status, 200);
    const result = (await response.json()) as {
      hits: { id: string }[];
      nextCursor: string | null;
      indexPending: boolean;
    };
    if (pending === undefined) pending = result.indexPending;
    else assert.equal(result.indexPending, pending);
    expected.push(...result.hits.map((hit) => hit.id));
    cursor = result.nextCursor;
    pages++;
  } while (cursor !== null);
  assert.ok(pages > 1, "検索が複数ページになること");
  assert.ok(expected.includes("97990"), "同名の別チャンネルを含むこと");
  assert.ok(expected.includes("97992"), "明示したスレッドを含むこと");
  assert.ok(!expected.includes("97991"), "選択配下のスレッドを除外すること");
  assert.ok(!expected.includes("97993"), "古い索引の再取得禁止済み投稿を除くこと");
  const response = await fetch("http://127.0.0.1:3000/api/exports", {
    method: "POST",
    headers: { "x-casru-export": "1", "content-type": "application/json", "x-casru": "1", cookie },
    body: JSON.stringify({ mode: "search", ...scope, condition }),
  });
  assert.equal(response.status, 200);
  const zip = parseZip64(Buffer.from(await response.arrayBuffer()));
  const exported = JSON.parse(zip.get("messages.json")?.toString() ?? "[]") as { id: string }[];
  assert.deepEqual(
    exported.map((record) => record.id),
    expected,
    "通常検索の全ページとZIPの候補・順序が一致すること",
  );
  const manifest = JSON.parse(zip.get("manifest.json")?.toString() ?? "{}");
  assert.equal(manifest.source, "search");
  assert.equal(manifest.messageCount, expected.length);
  assert.equal(manifest.indexPending, pending);
  // Kuromojiの原形一致は単純な部分文字列評価と一致しない。
  await save("97999", `${a}1`, "林檎を食べました", 51);
  await apiWrite(project(await readForIndex(db, "97999")), ++sequence);
  // 検索APIとZIP APIで不正条件・空範囲の理由をそのまま一致させる。
  for (const [testScope, testCondition] of [
    [scope, { type: "not-a-condition" }],
    [{ selection: [{ guildId: a, nodeId: `${a}4` }], includeThreads: false }, condition],
    [{ selection: [], includeThreads: false }, condition],
  ] as const) {
    const headers: Record<string, string> = {
      "content-type": "application/json",
      "x-casru": "1",
      cookie,
    };
    const listResponse: Response = await fetch("http://127.0.0.1:3000/api/search", {
      method: "POST",
      headers,
      body: JSON.stringify({ scope: testScope, condition: testCondition }),
    });
    const zipResponse: Response = await fetch("http://127.0.0.1:3000/api/exports", {
      method: "POST",
      headers: { ...headers, "x-casru-export": "1" },
      body: JSON.stringify({ mode: "search", ...testScope, condition: testCondition }),
    });
    assert.equal(listResponse.status, 422);
    assert.equal(zipResponse.status, listResponse.status);
    assert.deepEqual(await zipResponse.json(), await listResponse.json());
  }
  const inflected = { type: "text", value: "食べる" };
  assert.equal("林檎を食べました".includes(inflected.value), false);
  const inflectedSearch = await fetch("http://127.0.0.1:3000/api/search", {
    method: "POST",
    headers: { "content-type": "application/json", "x-casru": "1", cookie },
    body: JSON.stringify({ scope, condition: inflected }),
  });
  assert.equal(inflectedSearch.status, 200);
  const inflectedHits = (await inflectedSearch.json()) as { hits: { id: string }[] };
  assert.deepEqual(
    inflectedHits.hits.map((hit) => hit.id),
    ["97999"],
  );
  const inflectedExport = await fetch("http://127.0.0.1:3000/api/exports", {
    method: "POST",
    headers: { "x-casru-export": "1", "content-type": "application/json", "x-casru": "1", cookie },
    body: JSON.stringify({ mode: "search", ...scope, condition: inflected }),
  });
  assert.equal(inflectedExport.status, 200);
  const inflectedZip = parseZip64(Buffer.from(await inflectedExport.arrayBuffer()));
  const inflectedRecords = JSON.parse(inflectedZip.get("messages.json")?.toString() ?? "[]") as {
    id: string;
  }[];
  assert.deepEqual(
    inflectedRecords.map((record) => record.id),
    ["97999"],
  );
  // 一致が過去版だけにある場合も、一覧とZIPで履歴指定を共有する。
  await apiWrite(project(await readForIndex(db, "9613")), ++sequence);
  const historyScope = { selection: [channel(b)], includeThreads: false };
  const historyCondition = { type: "text", value: "花見" };
  for (const includeHistory of [false, true]) {
    const searchResponse: Response = await fetch("http://127.0.0.1:3000/api/search", {
      method: "POST",
      headers: { "content-type": "application/json", "x-casru": "1", cookie },
      body: JSON.stringify({ scope: historyScope, condition: historyCondition, includeHistory }),
    });
    assert.equal(searchResponse.status, 200);
    const result = (await searchResponse.json()) as { hits: { id: string }[] };
    const exportResponse: Response = await fetch("http://127.0.0.1:3000/api/exports", {
      method: "POST",
      headers: {
        "x-casru-export": "1",
        "content-type": "application/json",
        "x-casru": "1",
        cookie,
      },
      body: JSON.stringify({
        mode: "search",
        ...historyScope,
        condition: historyCondition,
        includeHistory,
      }),
    });
    assert.equal(exportResponse.status, 200);
    const historyZip = parseZip64(Buffer.from(await exportResponse.arrayBuffer()));
    const records = JSON.parse(historyZip.get("messages.json")?.toString() ?? "[]") as {
      id: string;
      versions: unknown[];
    }[];
    assert.deepEqual(
      records.map((record) => record.id),
      result.hits.map((hit) => hit.id),
    );
    assert.deepEqual(
      records.map((record) => record.id),
      includeHistory ? ["9613"] : [],
    );
    if (includeHistory) assert.equal(records[0]?.versions.length, 2);
  }
  const splitVersion = {
    type: "and",
    clauses: [
      { type: "text", value: "花見" },
      { type: "text", value: "会場" },
    ],
  };
  const splitSearch = await fetch("http://127.0.0.1:3000/api/search", {
    method: "POST",
    headers: { "content-type": "application/json", "x-casru": "1", cookie },
    body: JSON.stringify({ scope: historyScope, condition: splitVersion, includeHistory: true }),
  });
  assert.equal(splitSearch.status, 200);
  const splitHits = (await splitSearch.json()) as { hits: { id: string }[] };
  assert.deepEqual(splitHits.hits, []);
  const splitExport = await fetch("http://127.0.0.1:3000/api/exports", {
    method: "POST",
    headers: { "x-casru-export": "1", "content-type": "application/json", "x-casru": "1", cookie },
    body: JSON.stringify({
      mode: "search",
      ...historyScope,
      condition: splitVersion,
      includeHistory: true,
    }),
  });
  assert.equal(splitExport.status, 200);
  const splitZip = parseZip64(Buffer.from(await splitExport.arrayBuffer()));
  assert.deepEqual(JSON.parse(splitZip.get("messages.json")?.toString() ?? "[]"), []);
  // 正規表現を含む条件も、一覧の全ページとZIPで同じ版・順序を使う。
  await save("97998", `${a}1`, `${"長".repeat(1200)}完全終端`, 49);
  await apiWrite(project(await readForIndex(db, "97998")), ++sequence);
  for (const [caseScope, caseCondition, includeHistory] of [
    [scope, { type: "regex", value: "合成投稿" }, false],
    [scope, { type: "regex", value: "完全終端" }, false],
    [
      scope,
      {
        type: "and",
        clauses: [
          { type: "regex", value: "林檎" },
          { type: "text", value: "食べる" },
          { type: "not", clause: { type: "text", value: "梨" } },
        ],
      },
      false,
    ],
    [historyScope, { type: "regex", value: "花見" }, true],
  ] as const) {
    const ids: string[] = [];
    let next: string | null = null;
    do {
      const pageResponse: Response = await fetch("http://127.0.0.1:3000/api/search", {
        method: "POST",
        headers: { "content-type": "application/json", "x-casru": "1", cookie },
        body: JSON.stringify({
          scope: caseScope,
          condition: caseCondition,
          includeHistory,
          cursor: next,
        }),
      });
      assert.equal(pageResponse.status, 200);
      const page = (await pageResponse.json()) as {
        hits: { id: string }[];
        nextCursor: string | null;
      };
      ids.push(...page.hits.map((hit) => hit.id));
      next = page.nextCursor;
    } while (next !== null);
    const output: Response = await fetch("http://127.0.0.1:3000/api/exports", {
      method: "POST",
      headers: {
        "x-casru-export": "1",
        "content-type": "application/json",
        "x-casru": "1",
        cookie,
      },
      body: JSON.stringify({
        mode: "search",
        ...caseScope,
        condition: caseCondition,
        includeHistory,
      }),
    });
    assert.equal(output.status, 200);
    const archive = parseZip64(Buffer.from(await output.arrayBuffer()));
    const messages = JSON.parse(archive.get("messages.json")?.toString() ?? "[]") as {
      id: string;
    }[];
    assert.deepEqual(
      messages.map((message) => message.id),
      ids,
      "正規表現の一覧とZIPが一致すること",
    );
    if (caseCondition.type === "regex" && caseCondition.value === "合成投稿")
      assert.ok(ids.length > 100);
    if (caseCondition.type === "regex" && caseCondition.value === "完全終端")
      assert.deepEqual(ids, ["97998"]);
  }
  console.log("OK: real Kuromoji search pages and ZIP contain the same records in order");

  // 実OSの次ページだけをイベントで停止し、実API検索ZIP中に未列挙の対象を消去する。
  const boundaryChannel = `${a}5`;
  for (const [id, second] of [
    ["98200", 10],
    ["98201", 11],
  ] as const) {
    await save(id, boundaryChannel, "境界試験の合成投稿", second);
    await apiWrite(project(await readForIndex(db, id)), ++sequence);
  }
  let pageReached!: () => void;
  let resumePage!: () => void;
  const reached = new Promise<void>((resolve) => {
    pageReached = resolve;
  });
  const resume = new Promise<void>((resolve) => {
    resumePage = resolve;
  });
  const realIndex = searchIndex(base, async () => activeName);
  let blocked = false;
  let holdOpen = false;
  let openReached!: () => void;
  let resumeOpen!: () => void;
  const opening = new Promise<void>((resolve) => {
    openReached = resolve;
  });
  const openGate = new Promise<void>((resolve) => {
    resumeOpen = resolve;
  });
  const controlledIndex = {
    ...realIndex,
    async open(regex?: boolean, signal?: AbortSignal) {
      if (holdOpen) {
        openReached();
        await openGate;
      }
      return realIndex.open(regex, signal);
    },
    async read(...args: Parameters<typeof realIndex.read>) {
      if (args[2] && !blocked) {
        blocked = true;
        pageReached();
        await resume;
      }
      return realIndex.read(...args);
    },
  };
  const controlledSearch = createSearch(
    {
      guilds: () => listGuilds(db),
      pending: () => indexPending(db),
      posts: (ids, includeVersions) => findPosts(db, ids, includeVersions),
      index: controlledIndex,
    },
    { pageSize: 1 },
  );
  const volumeStorage = volume("/attachments");
  let erasedObserved = false;
  let guardBackend = 0;
  const port = {
    listGuilds: () => listGuilds(db),
    listPlaceMessageIds: (places: Parameters<typeof listExportMessageIds>[1]) =>
      listExportMessageIds(db, places),
    readMessage: (id: string) => readForExport(db, id),
    exists: (id: string) => exportMessageExists(db, id),
    prepareErasureGuard: async (
      places: Parameters<typeof prepareExportGuard>[1],
      signal?: AbortSignal,
      searchSnapshot?: boolean,
    ) => {
      const client = connect().sql;
      try {
        const [backend] = await client`select pg_backend_pid() as pid`;
        guardBackend = Number(backend?.pid);
        const guard = await prepareExportGuard(client, places, signal, searchSnapshot);
        return {
          ...guard,
          check: async () => {
            const erased = await guard.check();
            erasedObserved ||= erased;
            return erased;
          },
          close: async () => {
            try {
              await guard.close();
            } finally {
              await client.end();
            }
          },
        };
      } catch (error) {
        await client.end();
        throw error;
      }
    },
    openFile: (key: string) => volumeStorage.read(key),
    zipper: createZipper(),
  };
  const controlledApp = await buildApp({
    db,
    exportArchive: createExportService({ port, search: controlledSearch }),
  } as unknown as Parameters<typeof buildApp>[0]);
  const endpoint = await controlledApp.listen({ host: "127.0.0.1", port: 0 });
  const controlledPort = new URL(endpoint).port;
  const token = cookie.slice(cookie.indexOf("=") + 1);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30000); // 行き詰まり検出のみ。
  try {
    const pending = fetch(`${endpoint}/api/exports`, {
      method: "POST",
      signal: controller.signal,
      headers: {
        "x-casru-export": "1",
        "content-type": "application/json",
        "x-casru": "1",
        cookie: `casru_session_${controlledPort}=${token}`,
      },
      body: JSON.stringify({
        mode: "search",
        selection: [{ guildId: a, nodeId: boundaryChannel }],
        includeThreads: false,
        condition: { type: "regex", value: "境界試験" },
      }),
    });
    void pending.catch(() => {});
    const stopped = new Promise<never>((_, reject) =>
      controller.signal.addEventListener(
        "abort",
        () => reject(Error("次ページの同期が完了しません")),
        { once: true },
      ),
    );
    await Promise.race([reached, stopped]);
    await erase(db, storage, a, boundaryChannel, "98200", false);
    await save("98200", boundaryChannel, "再取得された合成投稿", 10);
    resumePage();
    let complete = false;
    try {
      const result = await pending;
      if (result.status === 200) {
        const bytes = Buffer.from(await result.arrayBuffer());
        try {
          parseZip64(bytes);
          complete = true;
        } catch {}
      }
    } catch (error) {
      if (controller.signal.aborted) throw error;
    }
    assert.equal(erasedObserved, true, "未取得ページの消去を実DBガードが検知すること");
    assert.equal(complete, false, "未取得ページの消去後に完全なZIPを送らないこと");

    // DB固定後・PIT作成前に同じIDを再取得しても、古い一致で新本文を送らない。
    holdOpen = true;
    erasedObserved = false;
    const beforePit = fetch(`${endpoint}/api/exports`, {
      method: "POST",
      signal: controller.signal,
      headers: {
        "x-casru-export": "1",
        "content-type": "application/json",
        "x-casru": "1",
        cookie: `casru_session_${controlledPort}=${token}`,
      },
      body: JSON.stringify({
        mode: "search",
        selection: [{ guildId: a, nodeId: boundaryChannel }],
        includeThreads: false,
        condition: { type: "regex", value: "境界試験" },
      }),
    });
    void beforePit.catch(() => {});
    await Promise.race([opening, stopped]);
    await erase(db, storage, a, boundaryChannel, "98201", false);
    await save("98201", boundaryChannel, "PIT前に再取得された合成投稿", 10);
    resumeOpen();
    let completedBeforePit = false;
    try {
      const result = await beforePit;
      if (result.status === 200) {
        const bytes = Buffer.from(await result.arrayBuffer());
        try {
          parseZip64(bytes);
          completedBeforePit = true;
        } catch {}
      }
    } catch (error) {
      if (controller.signal.aborted) throw error;
    }
    assert.equal(erasedObserved, true, "DB固定とPIT取得の間の消去を検知すること");
    assert.equal(completedBeforePit, false, "再取得後の本文を古い検索結果で出力しないこと");

    // 条件に一致しない候補だけがDB固定後に消去されても、対象ZIPは完了する。
    await save("98203", boundaryChannel, "境界試験の一致投稿", 13);
    await save("98204", boundaryChannel, "正規表現に一致しない投稿", 14);
    await apiWrite(project(await readForIndex(db, "98203")), ++sequence);
    await apiWrite(project(await readForIndex(db, "98204")), ++sequence);
    let regexStarted!: () => void;
    let continueRegex!: () => void;
    const regexOpening = new Promise<void>((resolve) => {
      regexStarted = resolve;
    });
    const regexGate = new Promise<void>((resolve) => {
      continueRegex = resolve;
    });
    const regexSearch = createSearch(
      {
        guilds: () => listGuilds(db),
        pending: () => indexPending(db),
        posts: (ids, includeVersions) => findPosts(db, ids, includeVersions),
        index: {
          ...realIndex,
          async open(regex?: boolean, signal?: AbortSignal) {
            regexStarted();
            await regexGate;
            return realIndex.open(regex, signal);
          },
        },
      },
      { pageSize: 1 },
    );
    const regexApp = await buildApp({
      db,
      exportArchive: createExportService({ port, search: regexSearch }),
    } as unknown as Parameters<typeof buildApp>[0]);
    const regexEndpoint = await regexApp.listen({ host: "127.0.0.1", port: 0 });
    try {
      erasedObserved = false;
      const nonmatching = fetch(`${regexEndpoint}/api/exports`, {
        method: "POST",
        signal: controller.signal,
        headers: {
          "x-casru-export": "1",
          "content-type": "application/json",
          "x-casru": "1",
          cookie: `casru_session_${new URL(regexEndpoint).port}=${token}`,
        },
        body: JSON.stringify({
          mode: "search",
          selection: [{ guildId: a, nodeId: boundaryChannel }],
          includeThreads: false,
          condition: { type: "regex", value: "境界試験" },
        }),
      });
      void nonmatching.catch(() => {});
      await Promise.race([regexOpening, stopped]);
      await erase(db, storage, a, boundaryChannel, "98204", false);
      continueRegex();
      const result = await nonmatching;
      assert.equal(result.status, 200);
      const bytes = Buffer.from(await result.arrayBuffer());
      const entries = parseZip64(bytes);
      const records = JSON.parse(entries.get("messages.json")?.toString() ?? "[]") as {
        id: string;
      }[];
      assert.deepEqual(
        records.map((record) => record.id),
        ["98203"],
      );
      assert.equal(erasedObserved, false, "正規表現非一致の消去で中断しない");
    } finally {
      continueRegex();
      await regexApp.close();
    }
  } finally {
    clearTimeout(timer);
    controller.abort();
    resumePage();
    resumeOpen();
    await controlledApp.close();
  }

  // 実PITを使い、取得・次ページ待ちでクライアントを切断して資源を確認する。
  for (const stage of ["open", "page", "snapshot", "msearch"] as const) {
    let resume!: () => void;
    let reached!: () => void;
    let cancelled!: () => void;
    let released!: () => void;
    const gate = new Promise<void>((resolve) => {
      resume = resolve;
    });
    const entered = new Promise<void>((resolve) => {
      reached = resolve;
    });
    const serverCancelled = new Promise<void>((resolve) => {
      cancelled = resolve;
    });
    const guardReleased = new Promise<void>((resolve) => {
      released = resolve;
    });
    let msearchSignal: AbortSignal | undefined;
    const actual = searchIndex(base, async () => activeName, {
      request: async (input, init) => {
        if (
          stage === "msearch" &&
          new URL(input instanceof Request ? input.url : input).pathname === "/_msearch"
        ) {
          msearchSignal = init?.signal ?? undefined;
          reached();
          await gate;
          throw Error("controlled msearch ended");
        }
        return fetch(input, init);
      },
    });
    const lock = stage === "snapshot" ? await sql.reserve() : undefined;
    if (lock) {
      try {
        await lock`begin`;
        await lock`lock table message_revisions in access exclusive mode`;
      } catch (error) {
        await lock`rollback`.catch(() => {});
        lock.release();
        throw error;
      }
    }
    let latest = "";
    const closed: string[] = [];
    const cancellableIndex = {
      ...actual,
      async open(regex?: boolean, signal?: AbortSignal) {
        if (stage === "open") {
          reached();
          await gate;
        }
        latest = await actual.open(regex, signal);
        return latest;
      },
      async read(...args: Parameters<typeof actual.read>) {
        if (stage === "page" && args[2]) {
          reached();
          await gate;
        }
        const result = await actual.read(...args);
        latest = result.snapshot;
        return result;
      },
      async close(id: string) {
        closed.push(id);
        await actual.close(id);
      },
    };
    const service = createSearch(
      {
        guilds: () => listGuilds(db),
        pending: () => indexPending(db),
        posts: (ids, includeVersions) => findPosts(db, ids, includeVersions),
        index: cancellableIndex,
      },
      { pageSize: 1 },
    );
    let zipOpened = 0;
    const testPort = {
      ...port,
      prepareErasureGuard: async (
        places: Parameters<typeof prepareExportGuard>[1],
        signal?: AbortSignal,
        searchSnapshot?: boolean,
      ) => {
        signal?.addEventListener("abort", cancelled, { once: true });
        const guard = await port.prepareErasureGuard(places, signal, searchSnapshot);
        return {
          ...guard,
          close: async () => {
            try {
              await guard.close();
            } finally {
              released();
            }
          },
        };
      },
      zipper: {
        open(signal: AbortSignal) {
          zipOpened++;
          return port.zipper.open(signal);
        },
      },
    };
    const app = await buildApp({
      db,
      exportArchive: createExportService({ port: testPort, search: service }),
    } as unknown as Parameters<typeof buildApp>[0]);
    const address = await app.listen({ host: "127.0.0.1", port: 0 });
    const httpPort = new URL(address).port;
    const disconnect = new AbortController();
    let failTimeout!: (error: Error) => void;
    const stalled = new Promise<never>((_, reject) => {
      failTimeout = reject;
    });
    const timer = setTimeout(
      () => failTimeout(Error("切断後の解放が完了しません")),
      stage === "snapshot" ? 5000 : 30000,
    );
    try {
      const request = fetch(`${address}/api/exports`, {
        method: "POST",
        signal: disconnect.signal,
        headers: {
          "x-casru-export": "1",
          "content-type": "application/json",
          "x-casru": "1",
          cookie: `casru_session_${httpPort}=${token}`,
        },
        body: JSON.stringify({
          mode: "search",
          selection: [{ guildId: a, nodeId: boundaryChannel }],
          includeThreads: false,
          condition:
            stage === "snapshot" || stage === "msearch"
              ? {
                  type: "and",
                  clauses: [
                    { type: "regex", value: "境界試験" },
                    { type: "text", value: "境界試験" },
                  ],
                }
              : { type: "text", value: "境界試験" },
        }),
      });
      void request.catch(() => {});
      if (stage === "snapshot") {
        let waiting = false;
        while (!waiting) {
          const rows = await Promise.race([
            sql`select wait_event_type = 'Lock' as waiting from pg_stat_activity where pid = ${guardBackend}`,
            stalled,
          ]);
          waiting = !!rows[0]?.waiting;
        }
        console.log("OK: snapshot SQL is waiting for the locked revision table");
      } else await Promise.race([entered, stalled]);
      disconnect.abort();
      await Promise.race([serverCancelled, stalled]);
      if (stage === "snapshot")
        console.log("OK: client disconnect reached the server during snapshot SQL");
      if (stage === "msearch")
        assert.equal(msearchSignal?.aborted, true, "切断がmsearchに伝わること");
      resume();
      await Promise.race([guardReleased, stalled]);
      assert.ok(guardBackend > 0);
      let connected = true;
      while (connected) {
        const rows = await Promise.race([
          sql`select exists (select 1 from pg_stat_activity where pid = ${guardBackend}) as exists`,
          stalled,
        ]);
        connected = !!rows[0]?.exists;
      }
      assert.equal(zipOpened, 0, "切断後にZIPを起動しないこと");
      if (stage !== "open") {
        assert.deepEqual(closed, [latest], "最新PITを解放すること");
        await assert.rejects(
          actual.read(
            latest,
            {
              places: [{ guildId: a, channelId: boundaryChannel }],
              condition: { type: "text", value: "境界試験" },
              includeHistory: false,
            },
            null,
            1,
          ),
          (error: unknown) => (error as { code?: string }).code === "expired",
        );
      } else assert.deepEqual(closed, [], "PIT未取得なら削除要求は不要");
    } finally {
      clearTimeout(timer);
      disconnect.abort();
      resume();
      if (lock) {
        await lock`rollback`;
        lock.release();
      }
      await app.close();
    }
  }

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
