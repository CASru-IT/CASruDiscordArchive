import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { open, rm } from "node:fs/promises";
import { join } from "node:path";
import { crc32, deflateRawSync, inflateRawSync } from "node:zlib";
import type { IncomingFile, IncomingObservation } from "@casru/archive";
import * as archive from "@casru/archive";
import * as postgres from "@casru/archive/postgres";
import { volume } from "@casru/archive/volume";
import { connect } from "@casru/db";
import { discover, enable, listGuilds, readGuild } from "@casru/scope/postgres";

if (process.env.APP_ENV !== "verify") throw Error("検証用の隔離環境でのみ実行できます");
const { db, sql } = connect();
const storage = volume("/attachments");

const guildId = "9400";
const channelId = "9401";
const outChannelId = "9402";
const save = (event: IncomingObservation, mode: "live" | "manual" = "live") =>
  db.transaction((tx) => postgres.persist(tx, event, mode, (g) => readGuild(tx, g)));

const makeFile = (id: string, name: string, text: string): IncomingFile => ({
  id,
  name,
  size: Buffer.byteLength(text),
  open: async () =>
    (async function* () {
      yield Buffer.from(text);
    })(),
});

function parseZip64(buf: Buffer) {
  let eocdOffset = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  assert.ok(eocdOffset >= 0, "ZIP EOCD シグネチャが存在すること");
  const locatorOffset = eocdOffset - 20;
  let cdOffset: number;
  let entryCount: number;
  if (locatorOffset >= 0 && buf.readUInt32LE(locatorOffset) === 0x07064b50) {
    const zip64EocdOffset = Number(buf.readBigUInt64LE(locatorOffset + 8));
    assert.equal(buf.readUInt32LE(zip64EocdOffset), 0x06064b50);
    entryCount = Number(buf.readBigUInt64LE(zip64EocdOffset + 32));
    cdOffset = Number(buf.readBigUInt64LE(zip64EocdOffset + 48));
  } else {
    entryCount = buf.readUInt16LE(eocdOffset + 10);
    cdOffset = buf.readUInt32LE(eocdOffset + 16);
  }
  const entries = new Map<string, Buffer>();
  let pos = cdOffset;
  for (let n = 0; n < entryCount; n++) {
    assert.equal(buf.readUInt32LE(pos), 0x02014b50);
    const method = buf.readUInt16LE(pos + 10);
    const expectedCrc = buf.readUInt32LE(pos + 16);
    let compSize = buf.readUInt32LE(pos + 20);
    let uncompSize = buf.readUInt32LE(pos + 24);
    const nameLen = buf.readUInt16LE(pos + 28);
    const extraLen = buf.readUInt16LE(pos + 30);
    const commentLen = buf.readUInt16LE(pos + 32);
    let localOffset = buf.readUInt32LE(pos + 42);
    const name = buf.subarray(pos + 46, pos + 46 + nameLen).toString("utf8");
    const extra = buf.subarray(pos + 46 + nameLen, pos + 46 + nameLen + extraLen);
    let ex = 0;
    while (ex + 4 <= extra.length) {
      const headerId = extra.readUInt16LE(ex);
      const dataSize = extra.readUInt16LE(ex + 2);
      if (headerId === 0x0001) {
        let off = ex + 4;
        if (uncompSize === 0xffffffff) {
          uncompSize = Number(extra.readBigUInt64LE(off));
          off += 8;
        }
        if (compSize === 0xffffffff) {
          compSize = Number(extra.readBigUInt64LE(off));
          off += 8;
        }
        if (localOffset === 0xffffffff) {
          localOffset = Number(extra.readBigUInt64LE(off));
        }
      }
      ex += 4 + dataSize;
    }
    const localNameLen = buf.readUInt16LE(localOffset + 26);
    const localExtraLen = buf.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    const raw = buf.subarray(dataStart, dataStart + compSize);
    const data = method === 0 ? raw : inflateRawSync(raw);
    assert.equal(data.length, uncompSize);
    assert.equal(crc32(data) >>> 0, expectedCrc);
    entries.set(name, data);
    pos += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

try {
  const exportArchive = (archive as Record<string, unknown>).exportArchive as
    | ((...args: unknown[]) => Promise<{ output: AsyncIterable<Uint8Array> }>)
    | undefined;
  const listExportMessageIds = (postgres as Record<string, unknown>).listExportMessageIds as
    | ((
        dbConn: typeof db,
        places: { guildId: string; channelId: string }[],
      ) => AsyncIterable<string>)
    | undefined;
  const readForExport = (postgres as Record<string, unknown>).readForExport as
    | ((dbConn: typeof db, id: string) => Promise<unknown>)
    | undefined;
  const exportMessageExists = (postgres as Record<string, unknown>).exportMessageExists as
    | ((dbConn: typeof db, id: string) => Promise<boolean>)
    | undefined;

  assert.equal(typeof exportArchive, "function", "exportArchive が公開されていること");
  assert.equal(
    typeof listExportMessageIds,
    "function",
    "listExportMessageIds が公開されていること",
  );
  assert.equal(typeof readForExport, "function", "readForExport が公開されていること");
  assert.equal(typeof exportMessageExists, "function", "exportMessageExists が公開されていること");
  if (!exportArchive || !listExportMessageIds || !readForExport || !exportMessageExists) {
    throw Error("出力ポートが未実装です");
  }

  await discover(db, {
    id: guildId,
    name: "出力検証",
    nodes: [
      { id: channelId, name: "対象", kind: "channel", parentId: null, accessible: true },
      { id: outChannelId, name: "対象外", kind: "channel", parentId: null, accessible: true },
    ],
  });
  await enable(db, guildId, true);

  // 1. 同一作成日時で桁数の異なるDiscord IDを保存し、PostgreSQL列挙ポートが数値順を返すことを検証する
  const sameTime = new Date(Date.now() + 1000).toISOString();
  for (const id of ["1000000000000000001", "10", "9"]) {
    await save({
      kind: "create",
      guildId,
      channelId,
      id,
      author: "合成",
      content: `投稿${id}`,
      createdAt: sameTime,
      reference: null,
      attachments: [],
    });
  }
  const ordered: string[] = [];
  for await (const id of listExportMessageIds(db, [{ guildId, channelId }])) ordered.push(id);
  assert.deepEqual(ordered, ["9", "10", "1000000000000000001"]);

  // 2. 過去版だけの添付・共有添付・pending+keyあり・実ファイル欠損(ENOENT)・Discord削除・本人依頼消去・参照を保存する
  const shared = makeFile("501", "共有.txt", "shared-data");
  const pastOnly = makeFile("502", "旧版のみ.txt", "past-only-data");
  const lost = makeFile("503", "欠損.txt", "lost-data");
  const pendingFile = makeFile("504", "転送中.txt", "pending-data");
  const editedId = "9410";
  const first = await save({
    kind: "create",
    guildId,
    channelId,
    id: editedId,
    author: "合成",
    content: "初版",
    createdAt: new Date(Date.now() + 2000).toISOString(),
    reference: null,
    attachments: [shared, pastOnly, lost],
  });
  await postgres.completeFiles(db, storage, first.transfers);
  const lostRow = await postgres.findFile(db, guildId, channelId, editedId, "503");
  assert.ok(lostRow);
  await storage.remove(lostRow.key);
  await save({
    kind: "edit",
    guildId,
    channelId,
    id: editedId,
    content: "最新版",
    editedAt: new Date(Date.now() + 3000).toISOString(),
    attachments: [shared, pendingFile],
  });
  await save({ kind: "delete", guildId, channelId, id: editedId });

  const erasedId = "9411";
  await save({
    kind: "create",
    guildId,
    channelId,
    id: erasedId,
    author: "合成",
    content: "消去済み本文",
    createdAt: new Date(Date.now() + 4000).toISOString(),
    reference: null,
    attachments: [],
  });
  await postgres.erase(db, storage, guildId, channelId, erasedId, true);

  await save({
    kind: "create",
    guildId,
    channelId: outChannelId,
    id: "9412",
    author: "合成",
    content: "対象外の元本文",
    createdAt: new Date(Date.now() + 4500).toISOString(),
    reference: null,
    attachments: [],
  });
  await save({
    kind: "create",
    guildId,
    channelId,
    id: "9413",
    author: "合成",
    content: "返信と参照",
    createdAt: new Date(Date.now() + 5000).toISOString(),
    reference: { kind: "reply", id: "9412" },
    attachments: [],
  });

  // 3. 稼働中の実API (POST /api/exports) + 実DB + 実Volume + Rust ZIP64子プロセスを通してZIP64応答を検証する
  const password = readFileSync("/run/secrets/admin_password", "utf8").trim();
  const login = await fetch("http://127.0.0.1:3000/api/session", {
    method: "POST",
    headers: { "content-type": "application/json", "x-casru": "1" },
    body: JSON.stringify({ password }),
  });
  assert.equal(login.status, 200);
  const cookie = login.headers.get("set-cookie")?.split(";")[0];
  assert.ok(cookie);
  const res = await fetch("http://127.0.0.1:3000/api/exports", {
    method: "POST",
    headers: { "content-type": "application/json", "x-casru": "1", cookie },
    body: JSON.stringify({
      mode: "hierarchy",
      selection: [{ guildId, nodeId: channelId }],
      includeThreads: false,
    }),
  });
  assert.equal(res.status, 200);
  assert.ok(res.headers.get("content-type")?.includes("application/zip"));
  assert.equal(res.headers.get("x-content-type-options"), "nosniff");
  const entries = parseZip64(Buffer.from(await res.arrayBuffer()));

  const messages = JSON.parse(entries.get("messages.json")?.toString("utf8") ?? "[]") as {
    id: string;
    deletedAt: string | null;
    reference: unknown;
    versions: { content: string }[];
  }[];
  const manifest = JSON.parse(entries.get("manifest.json")?.toString("utf8") ?? "{}") as {
    complete: boolean;
    missingAttachments: { messageId: string; attachmentId: string; status: string }[];
  };
  assert.deepEqual(
    messages.map((m) => m.id),
    ["9", "10", "1000000000000000001", editedId, "9413"],
  );
  const edited = messages.find((m) => m.id === editedId);
  assert.ok(edited?.deletedAt);
  assert.deepEqual(
    edited?.versions.map((v) => v.content),
    ["初版", "最新版"],
  );
  assert.equal(entries.get(`files/${editedId}/501`)?.toString("utf8"), "shared-data");
  assert.equal(entries.get(`files/${editedId}/502`)?.toString("utf8"), "past-only-data");
  assert.equal(entries.has(`files/${editedId}/503`), false);
  assert.equal(entries.has(`files/${editedId}/504`), false);
  assert.equal(manifest.complete, false);
  assert.ok(
    manifest.missingAttachments.some(
      (m) => m.messageId === editedId && m.attachmentId === "503" && m.status === "missing",
    ),
  );
  assert.ok(
    manifest.missingAttachments.some(
      (m) => m.messageId === editedId && m.attachmentId === "504" && m.status === "pending",
    ),
  );
  const fullText = JSON.stringify({ messages, manifest });
  assert.equal(fullText.includes("消去済み本文"), false);
  assert.equal(fullText.includes("対象外の元本文"), false);
  assert.equal(fullText.includes("/attachments/"), false);
  assert.equal(fullText.includes(lostRow.key), false);
  assert.equal(fullText.includes(password), false);

  // 合成添付のFIFOを開いたままにし、実際のZIP送出と消去をイベントで同期する。
  const firstChunk = Buffer.alloc(128 * 1024);
  let random = 0x12345678;
  for (let i = 0; i < firstChunk.length; i++) {
    random ^= random << 13;
    random ^= random >>> 17;
    random ^= random << 5;
    firstChunk[i] = random & 0xff;
  }
  assert.ok(deflateRawSync(firstChunk).length > 64 * 1024);
  const lastChunk = Buffer.from("last synthetic chunk");
  const fifoPost = await save({
    kind: "create",
    guildId,
    channelId,
    id: "9460",
    author: "合成",
    content: "ストリーム境界",
    createdAt: new Date(Date.now() + 5100).toISOString(),
    reference: null,
    attachments: [makeFile("9461", "synthetic.bin", "placeholder")],
  });
  await postgres.completeFiles(db, storage, fifoPost.transfers);
  const fifoFile = await postgres.findFile(db, guildId, channelId, "9460", "9461");
  assert.ok(fifoFile);
  const fifoPath = join("/attachments", fifoFile.key);
  await rm(fifoPath);
  execFileSync("mkfifo", [fifoPath]);
  const fifo = await open(fifoPath, "r+");
  const controller = new AbortController();
  const deadline = setTimeout(() => controller.abort(), 30000); // 行き詰まりの検出のみ。
  try {
    const liveResponse = fetch("http://127.0.0.1:3000/api/exports", {
      method: "POST",
      headers: { "content-type": "application/json", "x-casru": "1", cookie },
      body: JSON.stringify({
        mode: "hierarchy",
        selection: [{ guildId, nodeId: channelId }],
        includeThreads: false,
      }),
      signal: controller.signal,
    });
    const feeding = fifo.writeFile(firstChunk);
    const live = await liveResponse;
    assert.equal(live.status, 200);
    assert.ok(live.body);
    const reader = live.body.getReader();
    let prefix = Buffer.alloc(0);
    while (!prefix.includes(Buffer.from("files/9460/9461"))) {
      const chunk = await reader.read();
      assert.equal(chunk.done, false, "対象添付の出力開始を受信すること");
      prefix = Buffer.concat([prefix, Buffer.from(chunk.value)]);
      assert.ok(prefix.length < 1024 * 1024, "対象添付の出力開始が見つからない");
    }
    await feeding;
    // FIFOの書き手が開いているため、この時点ではZIPを完了できない。
    await postgres.erase(db, storage, guildId, channelId, "9", false);
    await fifo.write(lastChunk);
    await fifo.close();
    let tail = Buffer.alloc(0);
    let disconnected = false;
    try {
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) break;
        tail = Buffer.concat([tail, Buffer.from(chunk.value)]).subarray(-128);
      }
    } catch (error) {
      if (controller.signal.aborted) throw error;
      disconnected = true;
    }
    assert.ok(
      disconnected || !tail.includes(Buffer.from([0x50, 0x4b, 0x05, 0x06])),
      "途中消去後に完全なZIPを送出しない",
    );
  } finally {
    clearTimeout(deadline);
    controller.abort();
    await fifo.close().catch(() => {});
    await rm(fifoPath, { force: true });
  }
  await save({
    kind: "create",
    guildId,
    channelId,
    id: "9",
    author: "合成",
    content: "再取得",
    createdAt: sameTime,
    reference: null,
    attachments: [],
  });

  // 送出済みの投稿をまとめて確かめるポートは、関係のない消去では中断させず、対象の消去だけを検知する
  const erasureGuard = (postgres as Record<string, unknown>).erasureGuard as
    | ((dbConn: typeof db) => (ids: ReadonlySet<string>) => Promise<boolean>)
    | undefined;
  assert.equal(typeof erasureGuard, "function", "erasureGuard が公開されていること");
  if (!erasureGuard) throw Error("消去の確認ポートが未実装です");
  const guardedId = "9421";
  await save({
    kind: "create",
    guildId,
    channelId,
    id: guardedId,
    author: "合成",
    content: "送出済みの本文",
    createdAt: new Date(Date.now() + 5500).toISOString(),
    reference: null,
    attachments: [],
  });
  // 対象IDをまだ列挙していなくても、出力開始時の正本を保持する。
  const prepareGuard = (postgres as Record<string, unknown>).prepareExportGuard as
    | ((
        connection: typeof sql,
        places: { guildId: string; channelId: string }[],
        signal?: AbortSignal,
      ) => Promise<{
        check: () => Promise<boolean>;
        ids: () => AsyncIterable<string>;
        select: (ids: AsyncIterable<string>) => Promise<void>;
        close: () => Promise<void>;
      }>)
    | undefined;
  assert.equal(typeof prepareGuard, "function", "対象範囲の消去確認を開始できること");
  if (!prepareGuard) throw Error("対象範囲の消去確認が未実装です");
  // テーブルロックで初期化SQLを確実に待機させ、切断を通知して接続解放を確認する。
  const lock = await sql.reserve();
  const guardClient = connect().sql;
  const cancellation = new AbortController();
  let stuckTimer: ReturnType<typeof setTimeout> | undefined;
  try {
    await lock`begin`;
    await lock`lock table messages in access exclusive mode`;
    const preparing = prepareGuard(guardClient, [{ guildId, channelId }], cancellation.signal).then(
      () => false,
      () => true,
    );
    let waiting = false;
    for (let attempts = 0; attempts < 1000 && !waiting; attempts++) {
      const [row] = await sql`select exists (select 1 from pg_stat_activity
        where pid <> pg_backend_pid() and wait_event_type = 'Lock'
        and query like '%insert into export_snapshot%') as waiting`;
      waiting = !!row?.waiting;
    }
    assert.equal(waiting, true, "初期化SQLのロック待ちを観測すること");
    cancellation.abort();
    const stuck = new Promise<boolean>((_, reject) => {
      stuckTimer = setTimeout(() => reject(Error("初期化キャンセルが完了しません")), 30000);
    });
    assert.equal(await Promise.race([preparing, stuck]), true, "切断で初期化SQLを中断すること");
    const [row] = await guardClient`select to_regclass('pg_temp.export_snapshot') as snapshot`;
    assert.equal(row?.snapshot, null, "キャンセル後に一時表を解放すること");
  } finally {
    if (stuckTimer) clearTimeout(stuckTimer);
    cancellation.abort();
    await lock`rollback`;
    lock.release();
    await guardClient.end();
  }
  const scoped = await prepareGuard(sql, [{ guildId, channelId }]);
  const unseen = await prepareGuard(sql, [{ guildId, channelId }]);
  try {
    assert.equal(await scoped.check(), false);
    await save({
      kind: "create",
      guildId,
      channelId,
      id: "9490",
      author: "合成",
      content: "開始後に取得",
      createdAt: new Date(Date.now() + 5700).toISOString(),
      reference: null,
      attachments: [],
    });
    const snapshotIds: string[] = [];
    for await (const id of scoped.ids()) snapshotIds.push(id);
    assert.equal(snapshotIds.includes("9490"), false, "開始後の新規取得を対象に加えない");
    await postgres.erase(db, storage, guildId, channelId, "9490", false);
    assert.equal(await scoped.check(), false, "開始後に加わった対象外投稿の消去では中断しない");
    await save({
      kind: "edit",
      guildId,
      channelId,
      id: guardedId,
      content: "通常編集",
      editedAt: new Date(Date.now() + 5600).toISOString(),
      attachments: [],
    });
    assert.equal(await scoped.check(), false, "通常編集は消去として扱わない");
    await postgres.erase(db, storage, guildId, outChannelId, "9412", false);
    assert.equal(await scoped.check(), false, "対象外の消去は中断しない");
    await postgres.erase(db, storage, guildId, channelId, guardedId, false);
    await save({
      kind: "create",
      guildId,
      channelId,
      id: guardedId,
      author: "合成",
      content: "再取得",
      createdAt: new Date(Date.now() + 5500).toISOString(),
      reference: null,
      attachments: [],
    });
    assert.equal(await unseen.check(), true, "列挙前の投稿の消去と再取得を検知する");
    assert.equal(await scoped.check(), true, "列挙済み投稿の消去と再取得を検知する");
  } finally {
    await unseen.close();
    await scoped.close();
  }
  // 検索PITの生候補を開始時の正本と照合し、一致候補だけを消去監視する。
  await save({
    kind: "create",
    guildId,
    channelId,
    id: "9480",
    author: "合成",
    content: "条件に一致しない",
    createdAt: new Date(Date.now() + 5800).toISOString(),
    reference: null,
    attachments: [],
  });
  const filtered = await prepareGuard(sql, [{ guildId, channelId }]);
  try {
    await filtered.select(
      (async function* () {
        yield guardedId;
        yield "999999999";
        yield "9";
        yield guardedId;
      })(),
    );
    const selected: string[] = [];
    for await (const id of filtered.ids()) selected.push(id);
    assert.deepEqual(
      selected,
      [guardedId, "9"],
      "複数ページ候補の順序、重複と古い索引を正本で照合する",
    );
    await postgres.erase(db, storage, guildId, channelId, "9480", false);
    assert.equal(await filtered.check(), false, "条件に一致しない投稿の消去では中断しない");
    await postgres.erase(db, storage, guildId, channelId, guardedId, false);
    await save({
      kind: "create",
      guildId,
      channelId,
      id: guardedId,
      author: "合成",
      content: "検索対象を再取得",
      createdAt: new Date(Date.now() + 5500).toISOString(),
      reference: null,
      attachments: [],
    });
    assert.equal(await filtered.check(), true, "検索対象の消去は再取得されても検知する");
  } finally {
    await filtered.close();
  }
  await save({
    kind: "create",
    guildId,
    channelId,
    id: "9481",
    author: "合成",
    content: "未列挙の検索対象",
    createdAt: new Date(Date.now() + 5900).toISOString(),
    reference: null,
    attachments: [],
  });
  const later = await prepareGuard(sql, [{ guildId, channelId }]);
  try {
    await later.select(
      (async function* () {
        yield "9";
        await postgres.erase(db, storage, guildId, channelId, "9481", false);
        await save({
          kind: "create",
          guildId,
          channelId,
          id: "9481",
          author: "合成",
          content: "再取得",
          createdAt: new Date(Date.now() + 5900).toISOString(),
          reference: null,
          attachments: [],
        });
        yield "9481";
      })(),
    );
    assert.equal(await later.check(), true, "検索候補をまだ読んでいない間の消去と再取得を検知する");
  } finally {
    await later.close();
  }
  // 後続の従来ガード試験に新しい世代を使用する。
  const related = erasureGuard(db);
  const unrelated = erasureGuard(db);
  const recaptured = erasureGuard(db);
  assert.equal(await recaptured(new Set(["9", guardedId])), false);
  assert.equal(await related(new Set(["9", guardedId])), false);
  assert.equal(await unrelated(new Set(["9"])), false);
  await postgres.erase(db, storage, guildId, channelId, guardedId, false);
  assert.equal(await related(new Set(["9", guardedId])), true);
  assert.equal(await unrelated(new Set(["9"])), false);
  await save({
    kind: "create",
    guildId,
    channelId,
    id: guardedId,
    author: "合成",
    content: "再取得された別の記録",
    createdAt: new Date(Date.now() + 5500).toISOString(),
    reference: null,
    attachments: [],
  });
  assert.equal(
    await recaptured(new Set(["9", guardedId])),
    true,
    "同じIDを再取得しても元の消去を検知する",
  );

  // 4. 実DBで出力中の消去が起きたら送出を中断し、消去済み本文を送出しないことを検証する
  const abortTarget = "9420";
  await save({
    kind: "create",
    guildId,
    channelId,
    id: abortTarget,
    author: "合成",
    content: "途中消去の本文",
    createdAt: new Date(Date.now() + 6000).toISOString(),
    reference: null,
    attachments: [],
  });
  let aborted = false;
  const abortedEntries = new Map<string, Buffer[]>();
  const abortRun = await exportArchive(
    {
      listGuilds: () => listGuilds(db),
      listPlaceMessageIds: (places: { guildId: string; channelId: string }[]) =>
        listExportMessageIds(db, places),
      readMessage: async (id: string) => {
        const row = await readForExport(db, id);
        if (id === "9") await postgres.erase(db, storage, guildId, channelId, abortTarget, true);
        return row;
      },
      exists: (id: string) => exportMessageExists(db, id),
      anyErased: erasureGuard(db),
      openFile: (key: string) => storage.read(key),
      zipper: {
        open() {
          let fail!: (e: unknown) => void;
          const wait = new Promise<void>((_, rej) => {
            fail = rej;
          });
          wait.catch(() => {});
          return {
            output: (async function* () {
              await wait;
              yield Buffer.alloc(0);
            })(),
            async addEntry(name: string, content: AsyncIterable<Uint8Array> | Uint8Array | string) {
              const list: Buffer[] = [];
              abortedEntries.set(name, list);
              if (typeof content === "string") list.push(Buffer.from(content, "utf8"));
              else if (content instanceof Uint8Array) list.push(Buffer.from(content));
              else for await (const c of content) list.push(Buffer.from(c));
            },
            async finish() {},
            async abort(reason?: unknown) {
              aborted = true;
              fail(reason ?? new Error("aborted"));
            },
          };
        },
      },
    },
    { mode: "hierarchy", selection: [{ guildId, nodeId: channelId }], includeThreads: false },
  );
  await assert.rejects(
    (async () => {
      for await (const _ of abortRun.output) {
        // drain
      }
    })(),
    (err: unknown) => (err as { name?: string })?.name === "ExportAbortedError",
  );
  assert.equal(aborted, true);
  const emittedDuringAbort = [...abortedEntries.values()]
    .flat()
    .map((b) => b.toString("utf8"))
    .join("\n");
  assert.equal(emittedDuringAbort.includes("途中消去の本文"), false);
  assert.equal(abortedEntries.has("manifest.json"), false);
} finally {
  await sql.end();
}
