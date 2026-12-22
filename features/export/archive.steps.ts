import { expect } from "@playwright/test";
import * as archive from "../../packages/archive/src/index.js";
import { createSearch } from "../../packages/search/src/index.js";
import type { CapturePlace, Guild, Selection } from "../../packages/scope/src/index.js";
import { Given, Then, When } from "../fixtures.ts";

type FakeFile = {
  id: string;
  name: string;
  size: number;
  status: archive.AttachmentState;
  key: string | null;
};
type FakeRecord = {
  id: string;
  guildId: string;
  channelId: string;
  author: string;
  createdAt: Date;
  deletedAt: Date | null;
  current: number;
  reference: archive.Reference;
  versions: {
    revision: number;
    at: Date;
    current: boolean;
    content: string;
    attachments: FakeFile[];
  }[];
};
type FakeZipState = {
  opened: number;
  finished: boolean;
  aborted: boolean;
  abortReason?: unknown;
  entries: Map<string, Buffer>;
  emittedChunks: Map<string, Buffer[]>;
  failOnEntry?: string;
};
type ExportContext = {
  guilds: Guild[];
  records: Map<string, FakeRecord>;
  storage: Map<string, Uint8Array>;
  missingKeys: Set<string>;
  openedKeys: string[];
  closedStreams: string[];
  openStreams: Set<string>;
  zip: FakeZipState;
  result?: {
    manifest: Record<string, unknown>;
    messages: Record<string, unknown>[];
    entries: Map<string, Buffer>;
  };
  errors: unknown[];
  pitClosed?: boolean;
  guardClosed?: boolean;
  candidates?: string[];
  searchPlaces?: CapturePlace[];
  searchCalls: number;
  caseKind?: string;
};

type ExportModule = {
  exportArchive?: (
    port: {
      listGuilds: () => Promise<Guild[]>;
      listPlaceMessageIds: (places: CapturePlace[]) => AsyncIterable<string>;
      readMessage: (id: string) => Promise<FakeRecord | undefined>;
      exists: (id: string) => Promise<boolean>;
      anyErased?: (ids: ReadonlySet<string>) => Promise<boolean>;
      prepareErasureGuard?: (
        places: CapturePlace[],
        signal?: AbortSignal,
        searchSnapshot?: boolean,
      ) => Promise<{
        snapshotRead: (id: string) => Promise<FakeRecord | undefined>;
        ids: () => AsyncIterable<string>;
        select: (ids: AsyncIterable<string>) => Promise<void>;
        check: () => Promise<boolean>;
        close: () => Promise<void>;
      }>;
      openFile: (key: string) => Promise<AsyncIterable<Uint8Array> | undefined>;
      zipper: {
        open: (signal: AbortSignal) => {
          output: AsyncIterable<Uint8Array>;
          addEntry: (
            name: string,
            content: AsyncIterable<Uint8Array> | Uint8Array | string,
          ) => Promise<void>;
          finish: () => Promise<void>;
          abort: (reason?: unknown) => Promise<void>;
        };
      };
      now?: () => Date;
    },
    request:
      | { mode: "hierarchy"; selection: Selection[]; includeThreads?: boolean }
      | {
          mode: "search";
          selection: Selection[];
          includeThreads?: boolean;
          search: (
            places: CapturePlace[],
          ) => Promise<{ indexPending: boolean; ids: AsyncIterable<string>; candidates?: boolean }>;
        },
    options?: { signal?: AbortSignal | undefined },
  ) => Promise<{ output: AsyncIterable<Uint8Array> }>;
};

const api = archive as unknown as ExportModule;

function requireExportArchive() {
  expect(api.exportArchive, "exportArchive が公開されていること").toEqual(expect.any(Function));
  const fn = api.exportArchive;
  if (!fn) throw new Error("exportArchive is not defined");
  return fn;
}

function makeGuild(id: string): Guild {
  const node = (key: string, kind: "category" | "channel" | "thread", parentId: string | null) => ({
    id: key,
    name: "雑談",
    kind,
    parentId,
    rule: "exclude" as const,
    accessible: false,
    removed: true,
  });
  return {
    id,
    name: `サーバー${id}`,
    enabledSince: null,
    source: "left",
    nodes: [
      node("10", "category", null),
      node("11", "channel", "10"),
      node("12", "thread", "11"),
      node("13", "thread", "11"),
      node("14", "channel", null),
    ],
  };
}

function createState(): ExportContext {
  return {
    guilds: [makeGuild("1"), makeGuild("2")],
    records: new Map(),
    storage: new Map(),
    missingKeys: new Set(),
    openedKeys: [],
    closedStreams: [],
    openStreams: new Set(),
    zip: {
      opened: 0,
      finished: false,
      aborted: false,
      entries: new Map(),
      emittedChunks: new Map(),
    },
    errors: [],
    searchCalls: 0,
  };
}

// Holds its resource from the moment it is opened, like a real file handle. Unlike a generator,
// return() and destroy() release it even when no chunk has been read yet.
function openTrackedFile(state: ExportContext, key: string, bytes: Uint8Array) {
  const mid = Math.max(1, Math.floor(bytes.length / 2));
  const chunks = [bytes.subarray(0, mid), bytes.subarray(mid)];
  state.openStreams.add(key);
  const release = () => {
    chunks.length = 0;
    if (state.openStreams.delete(key)) state.closedStreams.push(key);
  };
  const iterator = {
    async next(): Promise<IteratorResult<Uint8Array>> {
      const value = chunks.shift();
      if (value) return { done: false, value };
      release();
      return { done: true, value: undefined };
    },
    async return(): Promise<IteratorResult<Uint8Array>> {
      release();
      return { done: true, value: undefined };
    },
  };
  return { [Symbol.asyncIterator]: () => iterator, return: iterator.return, destroy: release };
}

function makeFakeZipper(
  state: ExportContext,
  hooks?: {
    onEntryStart?: ((name: string) => Promise<void> | void) | undefined;
    onChunk?: ((name: string, chunk: Buffer) => Promise<void> | void) | undefined;
  },
) {
  return {
    open(signal: AbortSignal) {
      state.zip.opened++;
      let done!: () => void;
      let fail!: (error: unknown) => void;
      const settled = new Promise<void>((resolve, reject) => {
        done = resolve;
        fail = reject;
      });
      settled.catch(() => {});
      const abort = async (reason?: unknown) => {
        if (!state.zip.aborted) {
          state.zip.aborted = true;
          state.zip.abortReason = reason ?? signal.reason;
          fail(reason ?? signal.reason ?? new Error("aborted"));
        }
      };
      signal.addEventListener("abort", () => {
        void abort(signal.reason);
      });
      return {
        output: (async function* () {
          await settled;
          yield Buffer.from("SYNTHETIC_ZIP64_STREAM");
        })(),
        async addEntry(name: string, content: AsyncIterable<Uint8Array> | Uint8Array | string) {
          if (state.zip.aborted) throw state.zip.abortReason ?? new Error("aborted");
          if (state.zip.failOnEntry === name) {
            const err = new Error("zip child exited abnormally");
            await abort(err);
            throw err;
          }
          await hooks?.onEntryStart?.(name);
          if (state.zip.aborted) throw state.zip.abortReason ?? new Error("aborted");
          const list: Buffer[] = [];
          state.zip.emittedChunks.set(name, list);
          if (typeof content === "string") {
            const buf = Buffer.from(content, "utf8");
            list.push(buf);
            await hooks?.onChunk?.(name, buf);
          } else if (content instanceof Uint8Array) {
            const buf = Buffer.from(content);
            list.push(buf);
            await hooks?.onChunk?.(name, buf);
          } else {
            for await (const chunk of content) {
              if (state.zip.aborted) throw state.zip.abortReason ?? new Error("aborted");
              const buf = Buffer.from(chunk);
              list.push(buf);
              await hooks?.onChunk?.(name, buf);
            }
          }
          state.zip.entries.set(name, Buffer.concat(list));
        },
        async finish() {
          if (state.zip.aborted) throw state.zip.abortReason ?? new Error("aborted");
          state.zip.finished = true;
          done();
        },
        abort,
      };
    },
  };
}

async function runExport(
  state: ExportContext,
  request:
    | { mode: "hierarchy"; selection: Selection[]; includeThreads?: boolean }
    | {
        mode: "search";
        selection: Selection[];
        includeThreads?: boolean;
        search: (
          places: CapturePlace[],
          signal?: AbortSignal,
          snapshotRead?: (id: string) => Promise<FakeRecord | undefined>,
        ) => Promise<{ indexPending: boolean; ids: AsyncIterable<string>; candidates?: boolean }>;
      },
  options?: {
    signal?: AbortSignal;
    onEntryStart?: (name: string) => Promise<void> | void;
    onChunk?: (name: string, chunk: Buffer) => Promise<void> | void;
    onReadMessage?: (id: string) => Promise<void> | void;
    onOpenFile?: (key: string) => Promise<void> | void;
    snapshot?: boolean;
    onGuardClose?: () => void;
    onSnapshotRead?: (id: string, signal?: AbortSignal) => Promise<void> | void;
  },
) {
  const exportArchive = requireExportArchive();
  const { output } = await exportArchive(
    {
      listGuilds: async () => state.guilds,
      async *listPlaceMessageIds(places) {
        const allow = new Set(places.map((p) => `${p.guildId}/${p.channelId}`));
        const ordered = () =>
          [...state.records.values()]
            .filter((r) => allow.has(`${r.guildId}/${r.channelId}`))
            .sort(
              (a, b) =>
                a.createdAt.getTime() - b.createdAt.getTime() ||
                (BigInt(a.id) < BigInt(b.id) ? -1 : BigInt(a.id) > BigInt(b.id) ? 1 : 0),
            );
        if (options?.snapshot) {
          const seen = new Set<string>();
          for (;;) {
            const next = ordered().find((record) => !seen.has(record.id));
            if (!next) return;
            seen.add(next.id);
            yield next.id;
          }
        }
        for (const r of ordered()) yield r.id;
      },
      readMessage: async (id) => {
        const rec = state.records.get(id);
        await options?.onReadMessage?.(id);
        return rec;
      },
      exists: async (id) => state.records.has(id),
      anyErased: async (ids) => [...ids].some((id) => !state.records.has(id)),
      ...(options?.snapshot
        ? {
            prepareErasureGuard: async (places: CapturePlace[], signal?: AbortSignal) => {
              const allow = new Set(places.map((p) => `${p.guildId}/${p.channelId}`));
              const records = new Map(
                [...state.records].filter(([, r]) => allow.has(`${r.guildId}/${r.channelId}`)),
              );
              let selected: string[] | undefined;
              return {
                async snapshotRead(id: string) {
                  await options?.onSnapshotRead?.(id, signal);
                  return records.get(id);
                },
                async select(candidates: AsyncIterable<string>) {
                  selected = [];
                  for await (const id of candidates)
                    if (records.has(id) && !selected.includes(id)) selected.push(id);
                },
                async *ids() {
                  yield* selected ?? records.keys();
                },
                check: async () =>
                  [...records].some(
                    ([id, record]) =>
                      (!selected || selected.includes(id)) && state.records.get(id) !== record,
                  ),
                close: async () => {
                  options?.onGuardClose?.();
                },
              };
            },
          }
        : {}),
      openFile: async (key) => {
        state.openedKeys.push(key);
        if (state.missingKeys.has(key)) {
          throw Object.assign(
            new Error(`ENOENT: no such file or directory, open '/attachments/${key}'`),
            { code: "ENOENT" },
          );
        }
        const bytes = state.storage.get(key);
        if (!bytes) return undefined;
        await options?.onOpenFile?.(key);
        return openTrackedFile(state, key, bytes);
      },
      zipper: makeFakeZipper(state, {
        onEntryStart: options?.onEntryStart,
        onChunk: options?.onChunk,
      }),
      now: () => new Date("2026-12-22T00:00:00.000Z"),
    },
    request,
    { signal: options?.signal },
  );
  for await (const _chunk of output) {
    // Consume the entire stream so pipeline settles.
  }
  const manifestRaw = state.zip.entries.get("manifest.json");
  const messagesRaw = state.zip.entries.get("messages.json");
  expect(manifestRaw).toBeDefined();
  expect(messagesRaw).toBeDefined();
  state.result = {
    manifest: JSON.parse(manifestRaw?.toString("utf8") ?? "{}"),
    messages: JSON.parse(messagesRaw?.toString("utf8") ?? "[]"),
    entries: new Map(state.zip.entries),
  };
}

Given(
  "複数サーバーの同名チャンネルと配下スレッドに、編集履歴・過去版だけの添付・Discord削除済み・複数版で共有する添付がある",
  ({ archiveExport }) => {
    const state = createState();
    const sharedKey = "11111111-1111-4111-8111-111111111111";
    const pastOnlyKey = "12121212-1212-4121-8121-121212121212";
    const deletedKey = "22222222-2222-4222-8222-222222222222";
    state.storage.set(sharedKey, Buffer.from("shared-pdf-bytes"));
    state.storage.set(pastOnlyKey, Buffer.from("past-revision-only-bytes"));
    state.storage.set(deletedKey, Buffer.from("deleted-img-bytes"));
    // サーバー1「雑談」(11): 3版あり。添付301は全版で共有、添付303は初版のみに存在し版2以降で削除
    state.records.set("1001", {
      id: "1001",
      guildId: "1",
      channelId: "11",
      author: "葵",
      createdAt: new Date("2026-03-01T10:00:00Z"),
      deletedAt: null,
      current: 3,
      reference: null,
      versions: [
        {
          revision: 1,
          at: new Date("2026-03-01T10:00:00Z"),
          current: false,
          content: "学祭の初版",
          attachments: [
            { id: "301", name: "../案内.pdf", size: 16, status: "saved", key: sharedKey },
            { id: "303", name: "旧版資料.txt", size: 24, status: "saved", key: pastOnlyKey },
          ],
        },
        {
          revision: 2,
          at: new Date("2026-03-01T10:05:00Z"),
          current: false,
          content: "学祭の途中版",
          attachments: [
            { id: "301", name: "../案内.pdf", size: 16, status: "saved", key: sharedKey },
          ],
        },
        {
          revision: 3,
          at: new Date("2026-03-01T10:10:00Z"),
          current: true,
          content: "学祭の最新版",
          attachments: [
            { id: "301", name: "../案内.pdf", size: 16, status: "saved", key: sharedKey },
          ],
        },
      ],
    });
    // サーバー1 スレッド12: Discord上で削除通知を受けた投稿
    state.records.set("1002", {
      id: "1002",
      guildId: "1",
      channelId: "12",
      author: "凛",
      createdAt: new Date("2026-03-01T11:00:00Z"),
      deletedAt: new Date("2026-03-01T12:00:00Z"),
      current: 1,
      reference: null,
      versions: [
        {
          revision: 1,
          at: new Date("2026-03-01T11:00:00Z"),
          current: true,
          content: "削除済みのスレッド投稿",
          attachments: [
            { id: "302", name: "写真.png", size: 17, status: "saved", key: deletedKey },
          ],
        },
      ],
    });
    // サーバー1 スレッド13
    state.records.set("1003", {
      id: "1003",
      guildId: "1",
      channelId: "13",
      author: "湊",
      createdAt: new Date("2026-03-01T11:30:00Z"),
      deletedAt: null,
      current: 1,
      reference: null,
      versions: [
        {
          revision: 1,
          at: new Date("2026-03-01T11:30:00Z"),
          current: true,
          content: "別スレッドの投稿",
          attachments: [],
        },
      ],
    });
    // サーバー2「雑談」(11)
    state.records.set("2001", {
      id: "2001",
      guildId: "2",
      channelId: "11",
      author: "紬",
      createdAt: new Date("2026-03-01T12:00:00Z"),
      deletedAt: null,
      current: 1,
      reference: null,
      versions: [
        {
          revision: 1,
          at: new Date("2026-03-01T12:00:00Z"),
          current: true,
          content: "別サーバーの同名チャンネル",
          attachments: [],
        },
      ],
    });
    archiveExport.state = state;
  },
);

When("除外設定の保存済み場所と重なる階層を複数選択してZIP出力する", async ({ archiveExport }) => {
  const state = archiveExport.state as ExportContext;
  await runExport(state, {
    mode: "hierarchy",
    selection: [
      { guildId: "1", nodeId: "10" },
      { guildId: "1", nodeId: "11" },
      { guildId: "1", nodeId: "12" },
      { guildId: "2", nodeId: "11" },
    ],
    includeThreads: true,
  });
});

Then(
  "対象範囲の全投稿が重複なく1件ずつ出力され、初版から最新版と削除状態がそろう",
  ({ archiveExport }) => {
    const state = archiveExport.state as ExportContext;
    const messages = state.result?.messages ?? [];
    expect(messages.map((m) => m.id)).toEqual(["1001", "1002", "1003", "2001"]);
    const edited = messages.find((m) => m.id === "1001");
    expect(((edited?.versions ?? []) as { content: string }[]).map((v) => v.content)).toEqual([
      "学祭の初版",
      "学祭の途中版",
      "学祭の最新版",
    ]);
    const deleted = messages.find((m) => m.id === "1002");
    expect(deleted?.deletedAt).toBe("2026-03-01T12:00:00.000Z");
    expect(((deleted?.versions ?? []) as { content: string }[])[0]?.content).toBe(
      "削除済みのスレッド投稿",
    );
  },
);

Then(
  "過去版だけの添付を含め保存済みの添付本体は投稿IDと添付IDのパスで1回だけ同梱され、元のファイル名はJSONに残る",
  ({ archiveExport }) => {
    const state = archiveExport.state as ExportContext;
    const entries = state.result?.entries;
    expect(entries).toBeDefined();
    const fileKeys = [...(entries?.keys() ?? [])].filter((k) => k.startsWith("files/")).sort();
    expect(fileKeys).toEqual(["files/1001/301", "files/1001/303", "files/1002/302"]);
    expect(entries?.get("files/1001/301")?.toString("utf8")).toBe("shared-pdf-bytes");
    expect(entries?.get("files/1001/303")?.toString("utf8")).toBe("past-revision-only-bytes");
    expect(entries?.get("files/1002/302")?.toString("utf8")).toBe("deleted-img-bytes");
    const edited = state.result?.messages.find((m) => m.id === "1001");
    const versions = (edited?.versions ?? []) as {
      revision: number;
      attachments: { id: string; name: string; path: string | null }[];
    }[];
    expect(versions[0]?.attachments).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: "301", name: "../案内.pdf", path: "files/1001/301" }),
        expect.objectContaining({ id: "303", name: "旧版資料.txt", path: "files/1001/303" }),
      ]),
    );
    expect(versions[2]?.attachments.map((a) => a.id)).toEqual(["301"]);
    expect(state.result?.manifest).toMatchObject({
      version: 1,
      source: "hierarchy",
      complete: true,
      indexPending: false,
      messageCount: 4,
      fileCount: 3,
      missingAttachments: [],
    });
  },
);

When(
  "スレッド除外でチャンネルと配下の1スレッドを明示選択してZIP出力する",
  async ({ archiveExport }) => {
    const state = archiveExport.state as ExportContext;
    await runExport(state, {
      mode: "hierarchy",
      selection: [
        { guildId: "1", nodeId: "11" },
        { guildId: "1", nodeId: "12" },
      ],
      includeThreads: false,
    });
  },
);

Then("チャンネル直下と明示選択したスレッドの投稿だけがZIPに含まれる", ({ archiveExport }) => {
  const state = archiveExport.state as ExportContext;
  expect((state.result?.messages ?? []).map((m) => m.id)).toEqual(["1001", "1002"]);
  expect(state.result?.manifest).toMatchObject({
    includeThreads: false,
    messageCount: 2,
  });
});

Given(
  "対象内の元投稿への返信・対象外の元投稿への返信・消去済みの元投稿への転送・元投稿IDが不明な返信が保存されている",
  ({ archiveExport }) => {
    const state = createState();
    const outOfScopeKey = "33333333-3333-4333-8333-333333333333";
    const inScopeKey = "34343434-3434-4343-8343-343434343434";
    state.storage.set(outOfScopeKey, Buffer.from("secret-origin-file"));
    state.storage.set(inScopeKey, Buffer.from("in-scope-origin-file"));
    // 対象外チャンネル(14)の元投稿
    state.records.set("9001", {
      id: "9001",
      guildId: "1",
      channelId: "14",
      author: "対象外投稿者",
      createdAt: new Date("2026-03-01T09:00:00Z"),
      deletedAt: null,
      current: 1,
      reference: null,
      versions: [
        {
          revision: 1,
          at: new Date("2026-03-01T09:00:00Z"),
          current: true,
          content: "対象外の元本文",
          attachments: [
            { id: "901", name: "対象外添付.txt", size: 18, status: "saved", key: outOfScopeKey },
          ],
        },
      ],
    });
    // 対象内チャンネル(11)の元投稿（独立の1件として出力される）
    state.records.set("1009", {
      id: "1009",
      guildId: "1",
      channelId: "11",
      author: "元投稿者",
      createdAt: new Date("2026-03-01T09:30:00Z"),
      deletedAt: null,
      current: 1,
      reference: null,
      versions: [
        {
          revision: 1,
          at: new Date("2026-03-01T09:30:00Z"),
          current: true,
          content: "対象内の元本文",
          attachments: [
            { id: "902", name: "対象内添付.txt", size: 20, status: "saved", key: inScopeKey },
          ],
        },
      ],
    });
    // 対象外への返信
    state.records.set("1010", {
      id: "1010",
      guildId: "1",
      channelId: "11",
      author: "葵",
      createdAt: new Date("2026-03-01T10:00:00Z"),
      deletedAt: null,
      current: 1,
      reference: { kind: "reply", id: "9001" },
      versions: [
        {
          revision: 1,
          at: new Date("2026-03-01T10:00:00Z"),
          current: true,
          content: "対象外への返信",
          attachments: [],
        },
      ],
    });
    // 消去済み元投稿(9999)への転送
    state.records.set("1011", {
      id: "1011",
      guildId: "1",
      channelId: "11",
      author: "凛",
      createdAt: new Date("2026-03-01T10:05:00Z"),
      deletedAt: null,
      current: 1,
      reference: { kind: "forward", id: "9999" },
      versions: [
        {
          revision: 1,
          at: new Date("2026-03-01T10:05:00Z"),
          current: true,
          content: "転送コメントのみ",
          attachments: [],
        },
      ],
    });
    // 対象内(1009)への返信
    state.records.set("1012", {
      id: "1012",
      guildId: "1",
      channelId: "11",
      author: "湊",
      createdAt: new Date("2026-03-01T10:10:00Z"),
      deletedAt: null,
      current: 1,
      reference: { kind: "reply", id: "1009" },
      versions: [
        {
          revision: 1,
          at: new Date("2026-03-01T10:10:00Z"),
          current: true,
          content: "対象内への返信",
          attachments: [],
        },
      ],
    });
    // 元投稿ID不明の返信 (id: null)
    state.records.set("1013", {
      id: "1013",
      guildId: "1",
      channelId: "11",
      author: "紬",
      createdAt: new Date("2026-03-01T10:15:00Z"),
      deletedAt: null,
      current: 1,
      reference: { kind: "reply", id: null },
      versions: [
        {
          revision: 1,
          at: new Date("2026-03-01T10:15:00Z"),
          current: true,
          content: "元ID不明の返信",
          attachments: [],
        },
      ],
    });
    archiveExport.state = state;
  },
);

When("返信と転送を含むチャンネルだけをZIP出力する", async ({ archiveExport }) => {
  const state = archiveExport.state as ExportContext;
  await runExport(state, {
    mode: "hierarchy",
    selection: [{ guildId: "1", nodeId: "11" }],
    includeThreads: false,
  });
});

Then(
  "対象内の元投稿は独立の1件として出力され、各参照は種別と取得できたIDだけを保持して元投稿の本文や添付を複製しない",
  ({ archiveExport }) => {
    const state = archiveExport.state as ExportContext;
    const messages = state.result?.messages ?? [];
    expect(messages.map((m) => m.id)).toEqual(["1009", "1010", "1011", "1012", "1013"]);
    const byId = new Map(messages.map((m) => [m.id as string, m]));
    expect(byId.get("1010")?.reference).toEqual({ kind: "reply", id: "9001" });
    expect(byId.get("1011")?.reference).toEqual({ kind: "forward", id: "9999" });
    expect(byId.get("1012")?.reference).toEqual({ kind: "reply", id: "1009" });
    expect(byId.get("1013")?.reference).toEqual({ kind: "reply", id: null });
    // 返信1012自身に対象内元投稿1009の本文・添付が複製されないこと
    expect(JSON.stringify(byId.get("1012"))).not.toContain("対象内の元本文");
    expect(JSON.stringify(byId.get("1012"))).not.toContain("対象内添付.txt");
    // 対象外の元投稿9001の本文・添付は一切出力されないこと
    const serialized = JSON.stringify(messages);
    expect(serialized).not.toContain("対象外の元本文");
    expect(serialized).not.toContain("対象外添付.txt");
    expect([...(state.result?.entries.keys() ?? [])]).not.toContain("files/9001/901");
    expect(state.result?.entries.get("files/1009/902")?.toString("utf8")).toBe(
      "in-scope-origin-file",
    );
  },
);

Given("「{word}」を持つ投稿が保存されている", ({ archiveExport }, condition: string) => {
  const state = createState();
  state.caseKind = condition;
  const savedKey = "44444444-4444-4444-8444-444444444444";
  const missingKey = "55555555-5555-4555-8555-555555555555";
  const pendingKey = "56565656-5656-4565-8565-565656565656";
  state.storage.set(savedKey, Buffer.from("ok-data"));
  // pendingKey has uncommitted bytes in storage; export MUST NOT read or bundle pending attachments.
  state.storage.set(pendingKey, Buffer.from("uncommitted-pending-bytes"));
  // missingKey triggers a realistic Node ENOENT containing the local volume path + UUID key.
  state.missingKeys.add(missingKey);

  const attachments: FakeFile[] =
    condition === "添付欠損なしの索引反映待ち"
      ? [{ id: "401", name: "ok.txt", size: 7, status: "saved", key: savedKey }]
      : [
          { id: "401", name: "ok.txt", size: 7, status: "saved", key: savedKey },
          { id: "402", name: "huge.bin", size: 99999999, status: "oversize", key: null },
          { id: "403", name: "app.exe", size: 128, status: "excluded", key: null },
          { id: "404", name: "lost.bin", size: 12, status: "saved", key: missingKey },
          { id: "405", name: "転送中.bin", size: 25, status: "pending", key: pendingKey },
        ];

  state.records.set("1020", {
    id: "1020",
    guildId: "1",
    channelId: "11",
    author: "葵",
    createdAt: new Date("2026-03-02T00:00:00Z"),
    deletedAt: null,
    current: 1,
    reference: null,
    versions: [
      {
        revision: 1,
        at: new Date("2026-03-02T00:00:00Z"),
        current: true,
        content: "添付・完全性確認用の投稿",
        attachments,
      },
    ],
  });
  archiveExport.state = state;
});

When("「{word}」の条件で共有出力を実行する", async ({ archiveExport }, condition: string) => {
  const state = archiveExport.state as ExportContext;
  if (condition === "添付欠損なしの索引反映待ち") {
    await runExport(state, {
      mode: "search",
      selection: [{ guildId: "1", nodeId: "11" }],
      includeThreads: true,
      search: async () => ({
        indexPending: true,
        ids: (async function* () {
          yield "1020";
        })(),
      }),
    });
  } else {
    await runExport(state, {
      mode: "hierarchy",
      selection: [{ guildId: "1", nodeId: "11" }],
      includeThreads: false,
    });
  }
});

Then(
  "マニフェストの完全性は「{word}」かつ索引反映待ちは「{word}」で、未保存理由が明示される",
  ({ archiveExport }, completeLabel: string, pendingLabel: string) => {
    const state = archiveExport.state as ExportContext;
    const expectedComplete = completeLabel === "完全";
    const expectedPending = pendingLabel === "あり";
    expect(state.result?.manifest).toMatchObject({
      complete: expectedComplete,
      indexPending: expectedPending,
      messageCount: 1,
      fileCount: 1,
    });
    if (state.caseKind === "添付欠損なしの索引反映待ち") {
      expect(state.result?.manifest.missingAttachments).toEqual([]);
    } else {
      // pending + keyありは実ファイルを開かず、ZIPにも同梱しないこと
      expect(state.openedKeys).not.toContain("56565656-5656-4565-8565-565656565656");
      expect(state.result?.entries.has("files/1020/405")).toBe(false);
      expect(state.result?.manifest.missingAttachments).toEqual(
        expect.arrayContaining([
          { messageId: "1020", attachmentId: "402", name: "huge.bin", status: "oversize" },
          { messageId: "1020", attachmentId: "403", name: "app.exe", status: "excluded" },
          { messageId: "1020", attachmentId: "404", name: "lost.bin", status: "missing" },
          { messageId: "1020", attachmentId: "405", name: "転送中.bin", status: "pending" },
        ]),
      );
    }
  },
);

Then(
  "出力されたJSONとエントリ名に保存キー・ローカルパス・一時URL・秘密情報は含まれない",
  ({ archiveExport }) => {
    const state = archiveExport.state as ExportContext;
    const allText = [
      JSON.stringify(state.result?.manifest),
      JSON.stringify(state.result?.messages),
      ...[...(state.result?.entries.keys() ?? [])],
    ].join("\n");
    expect(allText).not.toContain("44444444-4444-4444-8444-444444444444");
    expect(allText).not.toContain("55555555-5555-4555-8555-555555555555");
    expect(allText).not.toContain("56565656-5656-4565-8565-565656565656");
    expect(allText).not.toContain("/attachments/");
    expect(allText).not.toContain("ENOENT");
    expect(allText).not.toContain("cdn.discordapp.com");
    expect(allText).not.toContain("admin_password");
  },
);

Given(
  "複数ページにまたがる検索候補に、初版だけ一致した投稿・重複ID・索引反映前に消去済みのIDが混在する",
  ({ archiveExport }) => {
    const state = createState();
    const key = "66666666-6666-4666-8666-666666666666";
    state.storage.set(key, Buffer.from("v2-doc"));
    state.records.set("1030", {
      id: "1030",
      guildId: "1",
      channelId: "11",
      author: "葵",
      createdAt: new Date("2026-03-03T00:00:00Z"),
      deletedAt: null,
      current: 2,
      reference: null,
      versions: [
        {
          revision: 1,
          at: new Date("2026-03-03T00:00:00Z"),
          current: false,
          content: "学祭の初版だけ一致",
          attachments: [],
        },
        {
          revision: 2,
          at: new Date("2026-03-03T00:05:00Z"),
          current: true,
          content: "書き換え後の最新版",
          attachments: [{ id: "501", name: "資料.pdf", size: 6, status: "saved", key }],
        },
      ],
    });
    // ID "1031" は索引に古く残っているが正本では消去済み
    state.candidates = ["1030", "1031", "1030"];
    archiveExport.state = state;
  },
);

When(
  "スレッド除外を引き継いだ検索共有契約で全ページ候補をZIP出力する",
  async ({ archiveExport }) => {
    const state = archiveExport.state as ExportContext;
    await runExport(state, {
      mode: "search",
      selection: [
        { guildId: "1", nodeId: "11" },
        { guildId: "1", nodeId: "12" },
      ],
      includeThreads: false,
      search: async (places) => {
        state.searchCalls++;
        state.searchPlaces = places;
        return {
          indexPending: false,
          ids: (async function* () {
            for (const id of state.candidates ?? []) yield id;
          })(),
        };
      },
    });
  },
);

Then(
  "解決済みの範囲だけが検索側へ渡され、消去済みIDは除外され、残りの投稿は全版と添付まで重複なく出力される",
  ({ archiveExport }) => {
    const state = archiveExport.state as ExportContext;
    expect(state.searchPlaces).toEqual([
      { guildId: "1", channelId: "11" },
      { guildId: "1", channelId: "12" },
    ]);
    const messages = state.result?.messages ?? [];
    expect(messages.map((m) => m.id)).toEqual(["1030"]);
    expect(((messages[0]?.versions ?? []) as { content: string }[]).map((v) => v.content)).toEqual([
      "学祭の初版だけ一致",
      "書き換え後の最新版",
    ]);
    expect(state.result?.entries.get("files/1030/501")?.toString("utf8")).toBe("v2-doc");
    expect(state.result?.manifest).toMatchObject({
      source: "search",
      includeThreads: false,
      complete: true,
      indexPending: false,
      messageCount: 1,
      fileCount: 1,
    });
  },
);

Then(
  "検索共有契約でも未知の場所や空の選択は検索とZIP起動の前に拒否される",
  async ({ archiveExport }) => {
    const state = archiveExport.state as ExportContext;
    const beforeOpened = state.zip.opened;
    let unexpectedSearchCalls = 0;
    for (const [selection, expected] of [
      [[], { name: "ExportScopeError", code: "empty" }],
      [
        [{ guildId: "1", nodeId: "999" }],
        { name: "ExportScopeError", code: "unknown", unknown: [{ guildId: "1", nodeId: "999" }] },
      ],
    ] as const) {
      await expect(
        runExport(state, {
          mode: "search",
          selection: [...selection],
          includeThreads: false,
          search: async () => {
            unexpectedSearchCalls++;
            return { indexPending: false, ids: (async function* () {})() };
          },
        }),
      ).rejects.toMatchObject(expected);
    }
    expect(unexpectedSearchCalls).toBe(0);
    expect(state.zip.opened).toBe(beforeOpened);
  },
);

When("未知の場所を含む選択または空の選択でZIP出力を要求する", async ({ archiveExport }) => {
  requireExportArchive();
  const state = archiveExport.state as ExportContext;
  for (const selection of [
    [],
    [
      { guildId: "1", nodeId: "11" },
      { guildId: "1", nodeId: "999" },
    ],
    [{ guildId: "99", nodeId: null }],
  ]) {
    try {
      await runExport(state, { mode: "hierarchy", selection });
      state.errors.push(null);
    } catch (error) {
      state.errors.push(error);
    }
  }
});

Then("不明な範囲または空指定として拒否され、ZIP子プロセスは起動されない", ({ archiveExport }) => {
  const state = archiveExport.state as ExportContext;
  expect(state.errors).toHaveLength(3);
  expect(state.errors[0]).toMatchObject({ name: "ExportScopeError", code: "empty" });
  expect(state.errors[1]).toMatchObject({
    name: "ExportScopeError",
    code: "unknown",
    unknown: [{ guildId: "1", nodeId: "999" }],
  });
  expect(state.errors[2]).toMatchObject({
    name: "ExportScopeError",
    code: "unknown",
    unknown: [{ guildId: "99", nodeId: null }],
  });
  expect(state.zip.opened).toBe(0);
});

Given("添付のある複数の保存済み投稿を順番にZIP出力する準備ができている", ({ archiveExport }) => {
  const state = createState();
  const key1 = "77777777-7777-4777-8777-777777777777";
  const key2 = "88888888-8888-4888-8888-888888888888";
  state.storage.set(key1, Buffer.from("first-file-content"));
  state.storage.set(key2, Buffer.from("second-erased-secret"));
  state.records.set("1040", {
    id: "1040",
    guildId: "1",
    channelId: "11",
    author: "葵",
    createdAt: new Date("2026-03-04T00:00:00Z"),
    deletedAt: null,
    current: 1,
    reference: null,
    versions: [
      {
        revision: 1,
        at: new Date("2026-03-04T00:00:00Z"),
        current: true,
        content: "1件目の本文",
        attachments: [{ id: "601", name: "a.bin", size: 18, status: "saved", key: key1 }],
      },
    ],
  });
  state.records.set("1041", {
    id: "1041",
    guildId: "1",
    channelId: "11",
    author: "凛",
    createdAt: new Date("2026-03-04T00:01:00Z"),
    deletedAt: null,
    current: 1,
    reference: null,
    versions: [
      {
        revision: 1,
        at: new Date("2026-03-04T00:01:00Z"),
        current: true,
        content: "途中で消去される2件目の本文",
        attachments: [{ id: "602", name: "b.bin", size: 20, status: "saved", key: key2 }],
      },
    ],
  });
  archiveExport.state = state;
});

When("1件目を送出中に2件目が管理者によって消去される", async ({ archiveExport }) => {
  requireExportArchive();
  const state = archiveExport.state as ExportContext;
  try {
    await runExport(
      state,
      { mode: "hierarchy", selection: [{ guildId: "1", nodeId: "11" }], includeThreads: false },
      {
        // Event-based erasure: as soon as message 1040 is read, message 1041 is erased before its body/file can be sent.
        onReadMessage: async (id) => {
          if (id === "1040") state.records.delete("1041");
        },
      },
    );
  } catch (error) {
    state.errors.push(error);
  }
});

Then(
  "消去された投稿の本文や添付はmessages.jsonを含む全送出に含まれず中断し、ZIP子プロセスと開いた資源を解放する",
  ({ archiveExport }) => {
    const state = archiveExport.state as ExportContext;
    expect(state.errors).toHaveLength(1);
    expect(state.errors[0]).toMatchObject({ name: "ExportAbortedError", reason: "erased" });
    expect(state.zip.aborted).toBe(true);
    expect(state.zip.finished).toBe(false);
    // Inspect EVERY emitted chunk across ALL entries (including partial messages.json).
    const allEmitted = [...state.zip.emittedChunks.values()]
      .flat()
      .map((b) => b.toString("utf8"))
      .join("\n");
    expect(allEmitted).not.toContain("途中で消去される2件目の本文");
    expect(allEmitted).not.toContain("second-erased-secret");
    expect(state.zip.emittedChunks.has("files/1041/602")).toBe(false);
    expect(state.zip.emittedChunks.has("manifest.json")).toBe(false);
    expect(state.openedKeys).not.toContain("88888888-8888-4888-8888-888888888888");
    expect(state.openStreams.size).toBe(0);
  },
);

Given("最後に添付のない投稿も保存されている", ({ archiveExport }) => {
  const state = archiveExport.state as ExportContext;
  const at = new Date("2026-03-04T00:02:00Z");
  state.records.set("1042", {
    id: "1042",
    guildId: "1",
    channelId: "11",
    author: "湊",
    createdAt: at,
    deletedAt: null,
    current: 1,
    reference: null,
    versions: [
      { revision: 1, at, current: true, content: "添付のない3件目の本文", attachments: [] },
    ],
  });
});

// Erases the post at the exact moment the first chunk of 1040's attachment has been sent.
async function eraseDuringFirstFile(state: ExportContext, erasedId: string) {
  requireExportArchive();
  try {
    await runExport(
      state,
      { mode: "hierarchy", selection: [{ guildId: "1", nodeId: "11" }], includeThreads: false },
      {
        onChunk: (name) => {
          if (name === "files/1040/601") state.records.delete(erasedId);
        },
      },
    );
  } catch (error) {
    state.errors.push(error);
  }
}

function expectErasedMidFile(state: ExportContext) {
  expect(state.errors).toHaveLength(1);
  expect(state.errors[0]).toMatchObject({ name: "ExportAbortedError", reason: "erased" });
  expect(state.zip.emittedChunks.has("files/1040/601")).toBe(true);
  expect(state.zip.emittedChunks.has("files/1041/602")).toBe(false);
  expect(state.zip.emittedChunks.has("manifest.json")).toBe(false);
  expect(state.zip.aborted).toBe(true);
  expect(state.zip.finished).toBe(false);
  expect(state.openStreams.size).toBe(0);
}

When("1件目の添付の1チャンク目を送出した後に1件目が消去される", async ({ archiveExport }) => {
  await eraseDuringFirstFile(archiveExport.state as ExportContext, "1040");
});

Then(
  "消去された添付の2チャンク目と後続の添付やmanifest.jsonを送らずに中断し、ZIP子プロセスと開いた資源を解放する",
  ({ archiveExport }) => {
    const state = archiveExport.state as ExportContext;
    expectErasedMidFile(state);
    const sent = Buffer.concat(state.zip.emittedChunks.get("files/1040/601") ?? []);
    expect(sent.toString("utf8")).toBe("first-fil");
  },
);

When(
  "全投稿の本文を送出した後、1件目の添付を送出中に添付のない投稿が消去される",
  async ({ archiveExport }) => {
    await eraseDuringFirstFile(archiveExport.state as ExportContext, "1042");
  },
);

Then(
  "後続の添付やmanifest.jsonを送らずに中断し、ZIP子プロセスと開いた資源を解放する",
  ({ archiveExport }) => {
    const state = archiveExport.state as ExportContext;
    // The erased post's body had already gone out, so only a re-check of sent posts can stop this.
    expect(state.zip.entries.get("messages.json")?.toString("utf8")).toContain(
      "添付のない3件目の本文",
    );
    expectErasedMidFile(state);
  },
);

When("送出途中で受信側が切断するかZIP子プロセスが異常終了する", async ({ archiveExport }) => {
  requireExportArchive();
  const state = archiveExport.state as ExportContext;
  const controller = new AbortController();
  try {
    await runExport(
      state,
      { mode: "hierarchy", selection: [{ guildId: "1", nodeId: "11" }], includeThreads: false },
      {
        signal: controller.signal,
        onOpenFile: async () => {
          controller.abort(new Error("client disconnected"));
        },
      },
    );
  } catch (error) {
    state.errors.push(error);
  }
  const childState = createState();
  childState.records = new Map(state.records);
  childState.storage = new Map(state.storage);
  childState.zip.failOnEntry = "files/1040/601";
  try {
    await runExport(childState, {
      mode: "hierarchy",
      selection: [{ guildId: "1", nodeId: "11" }],
      includeThreads: false,
    });
  } catch (error) {
    state.errors.push(error);
  }
  archiveExport.childState = childState;
});

Then("後続の読み出しを止めてZIP子プロセスと開いた添付ストリームを解放する", ({ archiveExport }) => {
  const state = archiveExport.state as ExportContext;
  const childState = archiveExport.childState as ExportContext;
  expect(state.errors).toHaveLength(2);
  expect(state.zip.aborted).toBe(true);
  expect(state.zip.finished).toBe(false);
  expect(state.openStreams.size).toBe(0);
  expect(childState.zip.aborted).toBe(true);
  expect(childState.zip.finished).toBe(false);
  expect(childState.openStreams.size).toBe(0);
});

When("出力開始後に同じチャンネルで新しい投稿を取得する", async ({ archiveExport }) => {
  const state = archiveExport.state as ExportContext;
  await runExport(
    state,
    { mode: "hierarchy", selection: [{ guildId: "1", nodeId: "11" }] },
    {
      snapshot: true,
      onReadMessage(id) {
        if (id === "1040") {
          const source = state.records.get("1040");
          if (!source) throw Error("開始時の投稿がありません");
          state.records.set("1043", { ...source, id: "1043", versions: [] });
        }
      },
    },
  );
});

Then("開始時の投稿だけが出力され新しい投稿は含まれない", ({ archiveExport }) => {
  const state = archiveExport.state as ExportContext;
  expect(state.result?.messages.map((record) => record.id)).toEqual(["1040", "1041"]);
  expect(state.zip.finished).toBe(true);
});

When(
  "1件目を読み出す間に未列挙の2件目が消去され同じIDで再取得される",
  async ({ archiveExport }) => {
    const state = archiveExport.state as ExportContext;
    try {
      await runExport(
        state,
        { mode: "hierarchy", selection: [{ guildId: "1", nodeId: "11" }] },
        {
          snapshot: true,
          onReadMessage(id) {
            if (id === "1040") {
              const record = state.records.get("1041");
              if (!record) throw Error("開始時の投稿がありません");
              state.records.delete("1041");
              state.records.set("1041", {
                ...record,
                versions: [
                  { ...record.versions[0], content: "再取得された別の本文" },
                ] as FakeRecord["versions"],
              });
            }
          },
        },
      );
    } catch (error) {
      state.errors.push(error);
    }
  },
);

Then(
  "出力は消去によって中断され再取得された内容や完了マニフェストは送られない",
  ({ archiveExport }) => {
    const state = archiveExport.state as ExportContext;
    expect(state.errors).toHaveLength(1);
    expect(state.errors[0]).toMatchObject({ name: "ExportAbortedError", reason: "erased" });
    const emitted = [...state.zip.emittedChunks.values()]
      .flat()
      .map((chunk) => chunk.toString("utf8"))
      .join("");
    expect(emitted).not.toContain("再取得された別の本文");
    expect(state.zip.entries.has("manifest.json")).toBe(false);
    if (state.zip.opened) expect(state.zip.aborted).toBe(true);
    else expect(state.zip.opened).toBe(0);
  },
);

When(
  "複数ページの検索候補を確定する間に条件に一致しない投稿が消去される",
  async ({ archiveExport }) => {
    const state = archiveExport.state as ExportContext;
    await runExport(
      state,
      {
        mode: "search",
        selection: [{ guildId: "1", nodeId: "11" }],
        search: async () => ({
          candidates: true,
          indexPending: false,
          ids: (async function* () {
            yield "1040";
            state.records.delete("1041");
            yield "999";
            yield "1040";
          })(),
        }),
      },
      { snapshot: true },
    );
  },
);

Then("検索に一致した開始時の投稿だけを順位どおり出力する", ({ archiveExport }) => {
  const state = archiveExport.state as ExportContext;
  expect(state.result?.messages.map((record) => record.id)).toEqual(["1040"]);
  expect(state.zip.finished).toBe(true);
});

When("次のページの検索対象が消去され同じIDで再取得される", async ({ archiveExport }) => {
  const state = archiveExport.state as ExportContext;
  try {
    await runExport(
      state,
      {
        mode: "search",
        selection: [{ guildId: "1", nodeId: "11" }],
        search: async () => ({
          candidates: true,
          indexPending: false,
          ids: (async function* () {
            yield "1040";
            const record = state.records.get("1041");
            if (!record) throw Error("開始時の投稿がありません");
            state.records.delete("1041");
            state.records.set("1041", {
              ...record,
              versions: [
                { ...record.versions[0], content: "再取得された別の本文" },
              ] as FakeRecord["versions"],
            });
            yield "1041";
          })(),
        }),
      },
      { snapshot: true },
    );
  } catch (error) {
    state.errors.push(error);
  }
});

When(
  "DBの対象固定後でPIT取得前に対象の投稿が消去され同じIDで再取得される",
  async ({ archiveExport }) => {
    const state = archiveExport.state as ExportContext;
    try {
      await runExport(
        state,
        {
          mode: "search",
          selection: [{ guildId: "1", nodeId: "11" }],
          search: async () => {
            const record = state.records.get("1041");
            if (!record) throw Error("開始時の投稿がありません");
            state.records.delete("1041");
            state.records.set("1041", {
              ...record,
              versions: [
                { ...record.versions[0], content: "再取得された別の本文" },
              ] as FakeRecord["versions"],
            });
            return {
              candidates: true,
              indexPending: false,
              ids: (async function* () {
                yield "1041";
              })(),
            };
          },
        },
        { snapshot: true },
      );
    } catch (error) {
      state.errors.push(error);
    }
  },
);

async function snapshotSearchPosts(
  read: (id: string) => Promise<FakeRecord | undefined>,
  ids: string[],
) {
  const records = await Promise.all(ids.map(read));
  return records.flatMap((row) => {
    if (!row) return [];
    return [
      {
        id: row.id,
        guildId: row.guildId,
        channelId: row.channelId,
        author: row.author,
        content: row.versions[0]!.content,
        createdAt: row.createdAt,
        deletedAt: row.deletedAt,
        edited: false,
        source: {
          id: row.id,
          guildId: row.guildId,
          channelId: row.channelId,
          author: row.author,
          createdAt: row.createdAt,
          deletedAt: row.deletedAt,
          current: row.current,
          versions: row.versions.map((version) => ({
            revision: version.revision,
            at: version.at,
            content: version.content,
            files: version.attachments,
          })),
        },
      },
    ];
  });
}

When("検索の「{word}」で受信側が切断する", async ({ archiveExport }, stage: string) => {
  const state = archiveExport.state as ExportContext;
  const controller = new AbortController();
  if (stage === "正規表現の正本照合中" || stage === "正規表現と形態素の版照合中") {
    let reached = false;
    const service = createSearch(
      {
        guilds: async () => state.guilds,
        pending: async () => false,
        posts: async () => {
          throw Error("開始時の正本を使っていません");
        },
        index: {
          open: async () => "pit",
          read: async () => ({
            snapshot: "latest-pit",
            candidates: [{ id: "1040", position: [1, "1040"] as const }],
          }),
          verifyVersions: async (_snapshot, _query, _versions, _deadline, signal) => {
            expect(stage).toBe("正規表現と形態素の版照合中");
            expect(signal).toBe(controller.signal);
            reached = true;
            controller.abort();
            throw Error("cancelled");
          },
          close: async (id) => {
            expect(id).toBe("latest-pit");
            state.pitClosed = true;
          },
        },
      },
      { pageSize: 10 },
    );
    try {
      await runExport(
        state,
        {
          mode: "search",
          selection: [{ guildId: "1", nodeId: "11" }],
          search: async (places, signal, snapshotRead) => {
            if (!snapshotRead) throw Error("snapshotRead がありません");
            const condition =
              stage === "正規表現と形態素の版照合中"
                ? {
                    type: "and" as const,
                    clauses: [
                      { type: "regex" as const, value: "1件目" },
                      { type: "text" as const, value: "1件目" },
                    ],
                  }
                : { type: "regex" as const, value: "1件目" };
            const result = await service.candidates(
              { places, condition, includeHistory: false },
              signal,
              (ids) => snapshotSearchPosts(snapshotRead, ids),
            );
            if (!result.ok) throw Error(result.code);
            return { ...result, candidates: true };
          },
        },
        {
          snapshot: true,
          signal: controller.signal,
          onSnapshotRead: async (_id, signal) => {
            if (stage === "正規表現の正本照合中") {
              expect(signal).toBe(controller.signal);
              reached = true;
              controller.abort();
              throw Error("cancelled");
            }
          },
          onGuardClose: () => {
            state.guardClosed = true;
          },
        },
      );
    } catch (error) {
      state.errors.push(error);
    }
    expect(reached).toBe(true);
    return;
  }
  try {
    await runExport(
      state,
      {
        mode: "search",
        selection: [{ guildId: "1", nodeId: "11" }],
        search: async () => {
          if (stage === "PIT取得中") {
            controller.abort();
            return {
              candidates: true,
              indexPending: false,
              ids: {
                [Symbol.asyncIterator]() {
                  return {
                    next: async () => ({ done: true as const, value: undefined }),
                    return: async () => {
                      state.pitClosed = true;
                      return { done: true as const, value: undefined };
                    },
                  };
                },
              },
            };
          }
          return {
            candidates: true,
            indexPending: false,
            ids: (async function* () {
              try {
                yield "1040";
                controller.abort();
                throw Error("cancelled");
              } finally {
                state.pitClosed = true;
              }
            })(),
          };
        },
      },
      {
        snapshot: true,
        signal: controller.signal,
        onGuardClose: () => {
          state.guardClosed = true;
        },
      },
    );
  } catch (error) {
    state.errors.push(error);
  }
});

Then("検索PITとDBの一時状態が解放されZIPは起動しない", ({ archiveExport }) => {
  const state = archiveExport.state as ExportContext;
  expect(state.errors).toHaveLength(1);
  expect(state.errors[0]).toMatchObject({ name: "ExportAbortedError", reason: "cancelled" });
  expect(state.pitClosed).toBe(true);
  expect(state.guardClosed).toBe(true);
  expect(state.zip.opened).toBe(0);
});

When(
  "正規表現に「{word}」投稿が候補の確定中に消去される",
  async ({ archiveExport }, kind: string) => {
    const state = archiveExport.state as ExportContext;
    let snapshotReadReached = false;
    const service = createSearch(
      {
        guilds: async () => state.guilds,
        pending: async () => false,
        posts: async () => {
          throw Error("開始時の正本を使っていません");
        },
        index: {
          open: async () => "pit",
          read: async () => {
            state.records.delete(kind === "一致した" ? "1040" : "1041");
            return {
              snapshot: "pit",
              candidates: ["1040", "1041"].map((id) => ({ id, position: [1, id] as const })),
            };
          },
          close: async () => {},
        },
      },
      { pageSize: 10 },
    );
    try {
      await runExport(
        state,
        {
          mode: "search",
          selection: [{ guildId: "1", nodeId: "11" }],
          search: async (places, signal, snapshotRead) => {
            if (!snapshotRead) throw Error("snapshotRead がありません");
            const result = await service.candidates(
              { places, condition: { type: "regex", value: "1件目" }, includeHistory: false },
              signal,
              async (ids) => {
                snapshotReadReached = true;
                return snapshotSearchPosts(snapshotRead, ids);
              },
            );
            if (!result.ok) throw Error(result.code);
            return { candidates: true, indexPending: false, ids: result.ids };
          },
        },
        { snapshot: true },
      );
    } catch (error) {
      state.errors.push(error);
    }
    expect(snapshotReadReached).toBe(true);
  },
);

Then("正本の版の一致に応じて「{word}」", ({ archiveExport }, result: string) => {
  const state = archiveExport.state as ExportContext;
  if (result === "一致投稿を出力する") {
    expect(state.result?.messages.map((record) => record.id)).toEqual(["1040"]);
    expect(state.zip.finished).toBe(true);
  } else {
    expect(state.errors).toHaveLength(1);
    expect(state.errors[0]).toMatchObject({ name: "ExportAbortedError", reason: "erased" });
    expect(state.zip.entries.has("manifest.json")).toBe(false);
  }
});
