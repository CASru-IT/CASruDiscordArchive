import { expect } from "@playwright/test";
import * as archive from "../../packages/archive/src/index.js";
import type { Guild, Selection } from "../../packages/scope/src/index.js";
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
  failOnEntry?: string;
};
type ExportContext = {
  guilds: Guild[];
  records: Map<string, FakeRecord>;
  storage: Map<string, Uint8Array>;
  closedStreams: string[];
  openStreams: Set<string>;
  zip: FakeZipState;
  result?: {
    manifest: Record<string, unknown>;
    messages: Record<string, unknown>[];
    entries: Map<string, Buffer>;
  };
  errors: unknown[];
  candidates?: string[];
  indexPending?: boolean;
};

type ExportModule = {
  exportArchive?: (
    port: {
      listGuilds: () => Promise<Guild[]>;
      listPlaceMessageIds: (
        places: { guildId: string; channelId: string }[],
      ) => AsyncIterable<string>;
      readMessage: (id: string) => Promise<FakeRecord | undefined>;
      exists: (id: string) => Promise<boolean>;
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
          indexPending: boolean;
          candidates: AsyncIterable<string>;
        },
    options?: { signal?: AbortSignal },
  ) => Promise<{ output: AsyncIterable<Uint8Array> }>;
};

const api = archive as unknown as ExportModule;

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
    closedStreams: [],
    openStreams: new Set(),
    zip: { opened: 0, finished: false, aborted: false, entries: new Map() },
    errors: [],
  };
}

function asBytes(content: AsyncIterable<Uint8Array> | Uint8Array | string): Promise<Buffer> {
  if (typeof content === "string") return Promise.resolve(Buffer.from(content, "utf8"));
  if (content instanceof Uint8Array) return Promise.resolve(Buffer.from(content));
  return (async () => {
    const chunks: Buffer[] = [];
    for await (const chunk of content) chunks.push(Buffer.from(chunk));
    return Buffer.concat(chunks);
  })();
}

function makeFakeZipper(
  state: ExportContext,
  hooks?: { onEntry?: (name: string) => Promise<void> | void },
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
      // Avoid unhandled rejection when caller aborts before consuming output.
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
          await hooks?.onEntry?.(name);
          if (state.zip.aborted) throw state.zip.abortReason ?? new Error("aborted");
          const data = await asBytes(content);
          state.zip.entries.set(name, data);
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
        indexPending: boolean;
        candidates: AsyncIterable<string>;
      },
  options?: {
    signal?: AbortSignal;
    onEntry?: (name: string) => Promise<void> | void;
    onOpenFile?: (key: string) => Promise<void> | void;
  },
) {
  expect(api.exportArchive, "exportArchive が公開されていること").toEqual(expect.any(Function));
  const exportArchive = api.exportArchive;
  if (!exportArchive) throw new Error("exportArchive is not defined");
  const { output } = await exportArchive(
    {
      listGuilds: async () => state.guilds,
      async *listPlaceMessageIds(places) {
        const allow = new Set(places.map((p) => `${p.guildId}/${p.channelId}`));
        const matched = [...state.records.values()]
          .filter((r) => allow.has(`${r.guildId}/${r.channelId}`))
          .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
        for (const r of matched) yield r.id;
      },
      readMessage: async (id) => state.records.get(id),
      exists: async (id) => state.records.has(id),
      openFile: async (key) => {
        const bytes = state.storage.get(key);
        if (!bytes) return undefined;
        await options?.onOpenFile?.(key);
        state.openStreams.add(key);
        return (async function* () {
          try {
            yield bytes.subarray(0, Math.max(1, Math.floor(bytes.length / 2)));
            yield bytes.subarray(Math.max(1, Math.floor(bytes.length / 2)));
          } finally {
            state.openStreams.delete(key);
            state.closedStreams.push(key);
          }
        })();
      },
      zipper: makeFakeZipper(state, { onEntry: options?.onEntry }),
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
  "複数サーバーの同名チャンネルと配下スレッドに、編集履歴・Discord削除済み・複数版で共有する添付がある",
  ({ archiveExport }) => {
    const state = createState();
    const sharedKey = "11111111-1111-4111-8111-111111111111";
    const deletedKey = "22222222-2222-4222-8222-222222222222";
    state.storage.set(sharedKey, Buffer.from("shared-pdf-bytes"));
    state.storage.set(deletedKey, Buffer.from("deleted-img-bytes"));
    // サーバー1「雑談」(11): 3版あり、添付301は版1・2・3で共有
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
  "保存済みの添付本体は投稿IDと添付IDのパスで1回だけ同梱され、元のファイル名はJSONに残る",
  ({ archiveExport }) => {
    const state = archiveExport.state as ExportContext;
    const entries = state.result?.entries;
    expect(entries).toBeDefined();
    const fileKeys = [...(entries?.keys() ?? [])].filter((k) => k.startsWith("files/")).sort();
    expect(fileKeys).toEqual(["files/1001/301", "files/1002/302"]);
    expect(entries?.get("files/1001/301")?.toString("utf8")).toBe("shared-pdf-bytes");
    expect(entries?.get("files/1002/302")?.toString("utf8")).toBe("deleted-img-bytes");
    const edited = state.result?.messages.find((m) => m.id === "1001");
    const firstAttachment = (
      (edited?.versions ?? []) as { attachments: { id: string; name: string; path: string }[] }[]
    )[0]?.attachments[0];
    expect(firstAttachment).toMatchObject({
      id: "301",
      name: "../案内.pdf",
      path: "files/1001/301",
    });
    expect(state.result?.manifest).toMatchObject({
      version: 1,
      source: "hierarchy",
      complete: true,
      indexPending: false,
      messageCount: 4,
      fileCount: 2,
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
  "対象外チャンネルの元投稿への返信と、管理者が消去済みの元投稿への転送が保存されている",
  ({ archiveExport }) => {
    const state = createState();
    const originKey = "33333333-3333-4333-8333-333333333333";
    state.storage.set(originKey, Buffer.from("secret-origin-file"));
    // 対象外チャンネル(14)に存在する元投稿
    state.records.set("9001", {
      id: "9001",
      guildId: "1",
      channelId: "14",
      author: "元投稿者",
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
            { id: "901", name: "元添付.txt", size: 18, status: "saved", key: originKey },
          ],
        },
      ],
    });
    // チャンネル(11)にある返信と転送（転送元9999は管理者が消去済み）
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
          content: "元投稿への返信",
          attachments: [],
        },
      ],
    });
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
  "参照種別と取得できた元投稿IDだけが残り、元投稿の本文や添付は複製されない",
  ({ archiveExport }) => {
    const state = archiveExport.state as ExportContext;
    const messages = state.result?.messages ?? [];
    expect(messages.map((m) => m.id)).toEqual(["1010", "1011"]);
    expect(messages[0]?.reference).toEqual({ kind: "reply", id: "9001" });
    expect(messages[1]?.reference).toEqual({ kind: "forward", id: "9999" });
    const serialized = JSON.stringify(messages);
    expect(serialized).not.toContain("対象外の元本文");
    expect(serialized).not.toContain("元添付.txt");
    expect([...(state.result?.entries.keys() ?? [])]).not.toContain("files/9001/901");
  },
);

Given(
  "未保存理由のある添付と、保存キーや署名付きURLに由来する内部情報を持つ投稿がある",
  ({ archiveExport }) => {
    const state = createState();
    const secretKey = "44444444-4444-4444-8444-444444444444";
    const missingKey = "55555555-5555-4555-8555-555555555555";
    state.storage.set(secretKey, Buffer.from("ok-data"));
    // missingKey is intentionally absent from storage to simulate missing volume file.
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
          content: "添付混在の投稿",
          attachments: [
            { id: "401", name: "ok.txt", size: 7, status: "saved", key: secretKey },
            { id: "402", name: "huge.bin", size: 99999999, status: "oversize", key: null },
            { id: "403", name: "app.exe", size: 128, status: "excluded", key: null },
            { id: "404", name: "lost.bin", size: 12, status: "saved", key: missingKey },
          ],
        },
      ],
    });
    archiveExport.state = state;
  },
);

When("索引反映待ちの検索候補を共有出力へ渡してZIP出力する", async ({ archiveExport }) => {
  const state = archiveExport.state as ExportContext;
  await runExport(state, {
    mode: "search",
    selection: [{ guildId: "1", nodeId: "11" }],
    includeThreads: true,
    indexPending: true,
    candidates: (async function* () {
      yield "1020";
    })(),
  });
});

Then(
  "マニフェストに未保存理由と索引反映待ちが明示され、完全な出力とは扱われない",
  ({ archiveExport }) => {
    const state = archiveExport.state as ExportContext;
    expect(state.result?.manifest).toMatchObject({
      source: "search",
      indexPending: true,
      complete: false,
      messageCount: 1,
      fileCount: 1,
    });
    expect(state.result?.manifest.missingAttachments).toEqual(
      expect.arrayContaining([
        { messageId: "1020", attachmentId: "402", name: "huge.bin", status: "oversize" },
        { messageId: "1020", attachmentId: "403", name: "app.exe", status: "excluded" },
        { messageId: "1020", attachmentId: "404", name: "lost.bin", status: "missing" },
      ]),
    );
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
    expect(allText).not.toContain("/attachments/");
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
    state.indexPending = false;
    archiveExport.state = state;
  },
);

When("検索結果の全ページ候補を共有出力へ渡してZIP出力する", async ({ archiveExport }) => {
  const state = archiveExport.state as ExportContext;
  await runExport(state, {
    mode: "search",
    selection: [{ guildId: "1", nodeId: "11" }],
    includeThreads: true,
    indexPending: state.indexPending ?? false,
    candidates: (async function* () {
      for (const id of state.candidates ?? []) yield id;
    })(),
  });
});

Then(
  "消去済みIDは正本照合で除外され、残りの投稿は途中の版と最新版と添付まで重複なく出力される",
  ({ archiveExport }) => {
    const state = archiveExport.state as ExportContext;
    const messages = state.result?.messages ?? [];
    expect(messages.map((m) => m.id)).toEqual(["1030"]);
    expect(((messages[0]?.versions ?? []) as { content: string }[]).map((v) => v.content)).toEqual([
      "学祭の初版だけ一致",
      "書き換え後の最新版",
    ]);
    expect(state.result?.entries.get("files/1030/501")?.toString("utf8")).toBe("v2-doc");
  },
);

When("未知の場所を含む選択または空の選択でZIP出力を要求する", async ({ archiveExport }) => {
  expect(api.exportArchive, "exportArchive が公開されていること").toEqual(expect.any(Function));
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
  expect(api.exportArchive, "exportArchive が公開されていること").toEqual(expect.any(Function));
  const state = archiveExport.state as ExportContext;
  try {
    await runExport(
      state,
      { mode: "hierarchy", selection: [{ guildId: "1", nodeId: "11" }], includeThreads: false },
      {
        onOpenFile: async (key) => {
          if (key === "77777777-7777-4777-8777-777777777777") {
            state.records.delete("1041");
          }
        },
        onEntry: async (name) => {
          if (name === "messages.json") {
            state.records.delete("1041");
          }
        },
      },
    );
  } catch (error) {
    state.errors.push(error);
  }
});

Then(
  "消去された投稿の本文や添付を送出せずに中断し、ZIP子プロセスと開いた資源を解放する",
  ({ archiveExport }) => {
    const state = archiveExport.state as ExportContext;
    expect(state.errors).toHaveLength(1);
    expect(state.errors[0]).toMatchObject({ name: "ExportAbortedError", reason: "erased" });
    expect(state.zip.aborted).toBe(true);
    expect(state.zip.finished).toBe(false);
    expect(state.zip.entries.has("files/1041/602")).toBe(false);
    expect(state.zip.entries.has("manifest.json")).toBe(false);
    expect(state.openStreams.size).toBe(0);
  },
);

When("送出途中で受信側が切断するかZIP子プロセスが異常終了する", async ({ archiveExport }) => {
  expect(api.exportArchive, "exportArchive が公開されていること").toEqual(expect.any(Function));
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
