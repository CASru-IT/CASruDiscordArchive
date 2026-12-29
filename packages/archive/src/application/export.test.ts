import type { CapturePlace, Guild } from "@casru/scope";
import { expect, it, vi } from "vitest";
import * as archive from "../index.js";

type ExportApi = {
  exportArchive?: (
    port: {
      listGuilds: () => Promise<Guild[]>;
      listPlaceMessageIds: (places: CapturePlace[]) => AsyncIterable<string>;
      readMessage: (id: string) => Promise<Record<string, unknown> | undefined>;
      exists: (id: string) => Promise<boolean>;
      // Optional batch check over every post sent so far, so large exports avoid one query per post.
      anyErased?: (ids: ReadonlySet<string>) => Promise<boolean>;
      prepareErasureGuard?: (
        places: CapturePlace[],
        signal?: AbortSignal,
      ) => Promise<{
        check: () => Promise<boolean>;
        close: () => Promise<void>;
        ids?: () => AsyncIterable<string>;
        select?: (ids: AsyncIterable<string>) => Promise<void>;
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
    request: Record<string, unknown>,
    options?: { signal?: AbortSignal },
  ) => Promise<{ output: AsyncIterable<Uint8Array> }>;
};

const exportArchive = () => {
  const fn = (archive as unknown as ExportApi).exportArchive;
  expect(fn, "exportArchive が公開入口から利用できること").toEqual(expect.any(Function));
  if (!fn) throw new Error("exportArchive is missing");
  return fn;
};

const sampleGuild: Guild = {
  id: "1",
  name: "テストサーバー",
  enabledSince: null,
  nodes: [
    {
      id: "10",
      name: "空カテゴリ",
      kind: "category",
      parentId: null,
      rule: "inherit",
      accessible: true,
    },
    { id: "11", name: "一般", kind: "channel", parentId: null, rule: "inherit", accessible: true },
  ],
};

function memoryZipper(
  entries: Map<string, Buffer>,
  flags: { aborted: boolean; finished: boolean; emitted: Map<string, Buffer[]> },
  hooks?: {
    onChunk?: (name: string, chunk: Buffer) => Promise<void> | void;
    onEntryDone?: (name: string) => Promise<void> | void;
  },
) {
  return {
    open(signal: AbortSignal) {
      let done!: () => void;
      let fail!: (err: unknown) => void;
      const wait = new Promise<void>((resolve, reject) => {
        done = resolve;
        fail = reject;
      });
      wait.catch(() => {});
      const abort = async (reason?: unknown) => {
        if (!flags.aborted) {
          flags.aborted = true;
          fail(reason ?? signal.reason ?? new Error("aborted"));
        }
      };
      signal.addEventListener("abort", () => {
        void abort(signal.reason);
      });
      return {
        output: (async function* () {
          await wait;
          yield Buffer.from("ZIP64");
        })(),
        async addEntry(name: string, content: AsyncIterable<Uint8Array> | Uint8Array | string) {
          if (flags.aborted) throw new Error("aborted");
          const list: Buffer[] = [];
          flags.emitted.set(name, list);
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
              if (flags.aborted) throw new Error("aborted");
              const buf = Buffer.from(chunk);
              list.push(buf);
              await hooks?.onChunk?.(name, buf);
            }
          }
          entries.set(name, Buffer.concat(list));
          await hooks?.onEntryDone?.(name);
        },
        async finish() {
          flags.finished = true;
          done();
        },
        abort,
      };
    },
  };
}

it("列挙ポートの順序を全件バッファせず順次送出し、19桁のDiscord IDを文字列精度のまま保持する", async () => {
  const entries = new Map<string, Buffer>();
  const flags = { aborted: false, finished: false, emitted: new Map<string, Buffer[]>() };
  const sameTime = new Date("2026-03-01T00:00:00Z");
  const ids = ["9", "10", "1000000000000000001"];
  const records = new Map(
    ids.map((id) => [
      id,
      {
        id,
        guildId: "1",
        channelId: "11",
        author: "葵",
        createdAt: sameTime,
        deletedAt: null,
        current: 1,
        reference: null,
        versions: [
          { revision: 1, at: sameTime, current: true, content: `id:${id}`, attachments: [] },
        ],
      },
    ]),
  );
  // Gate between 1st and 2nd yielded ID: proves message "9" is streamed into messages.json BEFORE enumeration ends.
  let releaseSecond!: () => void;
  const secondGate = new Promise<void>((resolve) => {
    releaseSecond = resolve;
  });
  let streamedBeforeSecondYield = false;
  let yieldedCount = 0;

  const { output } = await exportArchive()(
    {
      listGuilds: async () => [sampleGuild],
      async *listPlaceMessageIds() {
        yieldedCount = 1;
        yield "9";
        await secondGate;
        yieldedCount = 2;
        yield "10";
        yieldedCount = 3;
        yield "1000000000000000001";
      },
      readMessage: async (id) => records.get(id),
      exists: async (id) => records.has(id),
      openFile: async () => undefined,
      zipper: memoryZipper(entries, flags, {
        onChunk: (name, chunk) => {
          if (name === "messages.json" && chunk.toString("utf8").includes("id:9")) {
            if (yieldedCount === 1) streamedBeforeSecondYield = true;
            releaseSecond();
          }
        },
      }),
      now: () => new Date("2026-12-22T00:00:00Z"),
    },
    { mode: "hierarchy", selection: [{ guildId: "1", nodeId: "11" }] },
  );
  for await (const _ of output) {
    // drain
  }
  expect(streamedBeforeSecondYield).toBe(true);
  const messages = JSON.parse(entries.get("messages.json")?.toString("utf8") ?? "[]") as {
    id: string;
  }[];
  expect(messages.map((m) => m.id)).toEqual(["9", "10", "1000000000000000001"]);
});

it("画面に表示する埋め込みなどの追加の内容も出力する", async () => {
  const entries = new Map<string, Buffer>();
  const flags = { aborted: false, finished: false, emitted: new Map<string, Buffer[]>() };
  const at = new Date("2026-03-01T00:00:00Z");
  const extra = { embeds: [{ title: "合成の通知" }] };
  const record = {
    id: "9",
    guildId: "1",
    channelId: "11",
    author: "葵",
    createdAt: at,
    deletedAt: null,
    reference: null,
    extra,
    versions: [{ revision: 1, at, current: true, content: "", attachments: [] }],
  };
  const { output } = await exportArchive()(
    {
      listGuilds: async () => [sampleGuild],
      async *listPlaceMessageIds() {
        yield "9";
      },
      readMessage: async () => record,
      exists: async () => true,
      openFile: async () => undefined,
      zipper: memoryZipper(entries, flags),
    },
    { mode: "hierarchy", selection: [{ guildId: "1", nodeId: "11" }] },
  );
  for await (const _ of output) {
    // drain
  }
  const messages = JSON.parse(entries.get("messages.json")?.toString("utf8") ?? "[]");
  expect(messages[0].extra).toEqual(extra);
});

it("本文の独自絵文字の画像も出力する", async () => {
  const entries = new Map<string, Buffer>();
  const flags = { aborted: false, finished: false, emitted: new Map<string, Buffer[]>() };
  const at = new Date("2026-03-01T00:00:00Z");
  const record = {
    id: "9",
    guildId: "1",
    channelId: "11",
    author: "葵",
    createdAt: at,
    deletedAt: null,
    reference: null,
    emojis: [{ id: "5", animated: false, key: "emoji-key" }],
    versions: [{ revision: 1, at, current: true, content: "<:ok:5>", attachments: [] }],
  };
  const { output } = await exportArchive()(
    {
      listGuilds: async () => [sampleGuild],
      async *listPlaceMessageIds() {
        yield "9";
      },
      readMessage: async () => record,
      exists: async () => true,
      openFile: async () =>
        (async function* () {
          yield Buffer.from("画像");
        })(),
      zipper: memoryZipper(entries, flags),
    },
    { mode: "hierarchy", selection: [{ guildId: "1", nodeId: "11" }] },
  );
  for await (const _ of output) {
    // drain
  }
  expect(entries.get("emojis/5.png")?.toString()).toBe("画像");
  const [message] = JSON.parse(entries.get("messages.json")?.toString("utf8") ?? "[]");
  expect(message.discordUrl).toEqual(
    `https://discord.com/channels/${message.guildId}/${message.channelId}/${message.id}`,
  );
  expect(message.emojis).toEqual([{ id: "5", path: "emojis/5.png" }]);
});

it("配下にチャンネルのないカテゴリ単体選択は全体へ広げず0件のZIPを返す", async () => {
  const entries = new Map<string, Buffer>();
  const flags = { aborted: false, finished: false, emitted: new Map<string, Buffer[]>() };
  const listPlaceMessageIds = vi.fn(async function* () {
    yield "should-not-be-called";
  });
  const { output } = await exportArchive()(
    {
      listGuilds: async () => [sampleGuild],
      listPlaceMessageIds,
      readMessage: async () => undefined,
      exists: async () => false,
      openFile: async () => undefined,
      zipper: memoryZipper(entries, flags),
      now: () => new Date("2026-12-22T00:00:00Z"),
    },
    { mode: "hierarchy", selection: [{ guildId: "1", nodeId: "10" }] },
  );
  for await (const _ of output) {
    // drain
  }
  expect(listPlaceMessageIds).not.toHaveBeenCalled();
  expect(JSON.parse(entries.get("messages.json")?.toString("utf8") ?? "null")).toEqual([]);
  expect(JSON.parse(entries.get("manifest.json")?.toString("utf8") ?? "{}")).toMatchObject({
    messageCount: 0,
    fileCount: 0,
    places: [],
    complete: true,
  });
});

it("添付本体の送出直前に投稿が消去された場合、事象ベースで検知して添付を送出せず中断する", async () => {
  const entries = new Map<string, Buffer>();
  const flags = { aborted: false, finished: false, emitted: new Map<string, Buffer[]>() };
  const records = new Map<string, Record<string, unknown>>([
    [
      "50",
      {
        id: "50",
        guildId: "1",
        channelId: "11",
        author: "葵",
        createdAt: new Date("2026-03-01T00:00:00Z"),
        deletedAt: null,
        current: 1,
        reference: null,
        versions: [
          {
            revision: 1,
            at: new Date("2026-03-01T00:00:00Z"),
            current: true,
            content: "本文",
            attachments: [
              {
                id: "500",
                name: "秘密.pdf",
                size: 10,
                status: "saved",
                key: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
              },
            ],
          },
        ],
      },
    ],
  ]);
  const openFile = vi.fn(async () => undefined);
  const { output } = await exportArchive()(
    {
      listGuilds: async () => [sampleGuild],
      async *listPlaceMessageIds() {
        yield "50";
      },
      readMessage: async (id) => records.get(id),
      // Pure state check against canonical store (no hardcoded call-count flip).
      exists: async (id) => records.has(id),
      openFile,
      zipper: memoryZipper(entries, flags, {
        // Erase message 50 right after messages.json finishes and before files/50/500 is sent.
        onEntryDone: (name) => {
          if (name === "messages.json") records.delete("50");
        },
      }),
    },
    { mode: "hierarchy", selection: [{ guildId: "1", nodeId: "11" }] },
  );
  await expect(
    (async () => {
      for await (const _ of output) {
        // drain
      }
    })(),
  ).rejects.toMatchObject({ name: "ExportAbortedError", reason: "erased" });
  expect(openFile).not.toHaveBeenCalled();
  expect(flags.emitted.has("files/50/500")).toBe(false);
  expect(flags.emitted.has("manifest.json")).toBe(false);
  expect(flags.aborted).toBe(true);
  expect(flags.finished).toBe(false);
});

it("送出済みの投稿をまとめて確かめるポートがあれば1件ずつ問い合わせず、消去を検知したら中断する", async () => {
  const entries = new Map<string, Buffer>();
  const flags = { aborted: false, finished: false, emitted: new Map<string, Buffer[]>() };
  const at = new Date("2026-03-01T00:00:00Z");
  const ids = ["70", "71", "72"];
  const checked: string[][] = [];
  const records = new Set(ids);
  const exists = vi.fn(async () => true);
  const { output } = await exportArchive()(
    {
      listGuilds: async () => [sampleGuild],
      async *listPlaceMessageIds() {
        yield* ids;
      },
      readMessage: async (id) => {
        if (id === "72") records.delete("70");
        return {
          id,
          guildId: "1",
          channelId: "11",
          author: "葵",
          createdAt: at,
          deletedAt: null,
          current: 1,
          reference: null,
          versions: [{ revision: 1, at, current: true, content: `id:${id}`, attachments: [] }],
        };
      },
      exists,
      // Post 70 is erased while 72 is being prepared, after its own body has been sent.
      anyErased: async (sent) => {
        checked.push([...sent]);
        return [...sent].some((id) => !records.has(id));
      },
      openFile: async () => undefined,
      zipper: memoryZipper(entries, flags),
    },
    { mode: "hierarchy", selection: [{ guildId: "1", nodeId: "11" }] },
  );
  await expect(
    (async () => {
      for await (const _ of output) {
        // drain
      }
    })(),
  ).rejects.toMatchObject({ name: "ExportAbortedError", reason: "erased" });
  expect(new Set(checked.at(-1))).toEqual(new Set(ids));
  expect(flags.aborted).toBe(true);
  expect(flags.finished).toBe(false);
  expect(exists).not.toHaveBeenCalled();
  const emitted = Buffer.concat(flags.emitted.get("messages.json") ?? []).toString("utf8");
  expect(emitted).toContain("id:71");
  expect(emitted).not.toContain("id:72");
  expect(flags.emitted.has("manifest.json")).toBe(false);
});

it("実ファイル読み取りエラーに含まれるローカルパス・内部キー・一時URLを送出エラーへ漏らさない", async () => {
  const entries = new Map<string, Buffer>();
  const flags = { aborted: false, finished: false, emitted: new Map<string, Buffer[]>() };
  const secretKey = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
  const records = new Map<string, Record<string, unknown>>([
    [
      "60",
      {
        id: "60",
        guildId: "1",
        channelId: "11",
        author: "葵",
        createdAt: new Date("2026-03-01T00:00:00Z"),
        deletedAt: null,
        current: 1,
        reference: null,
        versions: [
          {
            revision: 1,
            at: new Date("2026-03-01T00:00:00Z"),
            current: true,
            content: "本文",
            attachments: [{ id: "600", name: "a.bin", size: 10, status: "saved", key: secretKey }],
          },
        ],
      },
    ],
  ]);
  const { output } = await exportArchive()(
    {
      listGuilds: async () => [sampleGuild],
      async *listPlaceMessageIds() {
        yield "60";
      },
      readMessage: async (id) => records.get(id),
      exists: async (id) => records.has(id),
      openFile: async () => {
        throw Object.assign(
          new Error(
            `EACCES: permission denied, open '/attachments/${secretKey}' (origin https://cdn.discordapp.com/attachments/1/2/a.bin?ex=1&hm=secret)`,
          ),
          { code: "EACCES" },
        );
      },
      zipper: memoryZipper(entries, flags),
    },
    { mode: "hierarchy", selection: [{ guildId: "1", nodeId: "11" }] },
  );
  const caught = await (async () => {
    try {
      for await (const _ of output) {
        // drain
      }
      return undefined;
    } catch (error) {
      return error;
    }
  })();
  expect(caught).toBeInstanceOf(Error);
  const text = `${String(caught)} ${JSON.stringify(caught)}`;
  expect(text).not.toContain("/attachments/");
  expect(text).not.toContain(secretKey);
  expect(text).not.toContain("cdn.discordapp.com");
  expect(text).not.toContain("hm=secret");
  expect(flags.aborted).toBe(true);
  expect(flags.finished).toBe(false);
});

it("圧縮済みの未送出データを渡す直前に消去されたらZIP終端を送出せず中断する", async () => {
  const entries = new Map<string, Buffer>();
  const flags = { aborted: false, finished: false, emitted: new Map<string, Buffer[]>() };
  const records = new Set(["70"]);
  const at = new Date("2026-03-01T00:00:00Z");
  const base = memoryZipper(entries, flags);
  const { output } = await exportArchive()(
    {
      listGuilds: async () => [sampleGuild],
      async *listPlaceMessageIds() {
        yield "70";
      },
      readMessage: async (id) => ({
        id,
        guildId: "1",
        channelId: "11",
        author: "葵",
        createdAt: at,
        deletedAt: null,
        current: 1,
        reference: null,
        versions: [{ revision: 1, at, current: true, content: "本文", attachments: [] }],
      }),
      exists: async (id) => records.has(id),
      anyErased: async (ids) => [...ids].some((id) => !records.has(id)),
      openFile: async () => undefined,
      zipper: {
        open(signal) {
          const zip = base.open(signal);
          return {
            ...zip,
            output: (async function* () {
              for await (const chunk of zip.output) {
                records.delete("70");
                yield chunk;
              }
            })(),
          };
        },
      },
    },
    { mode: "hierarchy", selection: [{ guildId: "1", nodeId: "11" }] },
  );
  const received: Uint8Array[] = [];
  await expect(
    (async () => {
      for await (const chunk of output) received.push(chunk);
    })(),
  ).rejects.toMatchObject({ name: "ExportAbortedError", reason: "erased" });
  expect(received).toHaveLength(0);
  expect(flags.aborted).toBe(true);
});

it("出力中の消去による中断理由をZIP処理の失敗で上書きしない", async () => {
  const at = new Date("2026-03-01T00:00:00Z");
  const records = new Set(["70"]);
  const { output } = await exportArchive()(
    {
      listGuilds: async () => [sampleGuild],
      async *listPlaceMessageIds() {
        yield "70";
      },
      readMessage: async (id) => ({
        id,
        guildId: "1",
        channelId: "11",
        author: "葵",
        createdAt: at,
        deletedAt: null,
        current: 1,
        reference: null,
        versions: [{ revision: 1, at, current: true, content: "本文", attachments: [] }],
      }),
      exists: async (id) => records.has(id),
      anyErased: async (ids) => [...ids].some((id) => !records.has(id)),
      openFile: async () => undefined,
      zipper: {
        open() {
          let ready!: () => void;
          const prepared = new Promise<void>((resolve) => {
            ready = resolve;
          });
          let fail!: (error: unknown) => void;
          const pending = new Promise<void>((_, reject) => {
            fail = reject;
          });
          pending.catch(() => {});
          return {
            output: (async function* () {
              await prepared;
              records.delete("70");
              yield Buffer.from("圧縮データ");
            })(),
            async addEntry(_name, content) {
              if (typeof content !== "string" && !(content instanceof Uint8Array))
                for await (const _ of content) {
                }
              ready();
              await pending;
            },
            async finish() {},
            async abort() {
              fail(new Error("ZIP aborted"));
            },
          };
        },
      },
    },
    { mode: "hierarchy", selection: [{ guildId: "1", nodeId: "11" }] },
  );
  await expect(
    (async () => {
      for await (const _ of output) {
      }
    })(),
  ).rejects.toMatchObject({ name: "ExportAbortedError", reason: "erased" });
});

it("ZIP処理を開けない場合も開始済みの照合状態を解放する", async () => {
  const close = vi.fn(async () => {});
  const { output } = await exportArchive()(
    {
      listGuilds: async () => [sampleGuild],
      async *listPlaceMessageIds() {},
      readMessage: async () => undefined,
      exists: async () => true,
      prepareErasureGuard: async () => ({ check: async () => false, close }),
      openFile: async () => undefined,
      zipper: {
        open() {
          throw new Error("private path");
        },
      },
    },
    { mode: "hierarchy", selection: [{ guildId: "1", nodeId: "11" }] },
  );
  await expect(
    (async () => {
      for await (const _ of output) {
      }
    })(),
  ).rejects.toMatchObject({ name: "ExportAbortedError", reason: "failed" });
  expect(close).toHaveBeenCalledOnce();
});

it("照合状態の準備中に切断されたらZIPを起動せず解放する", async () => {
  const controller = new AbortController();
  const close = vi.fn(async () => {});
  let preparationSignal: AbortSignal | undefined;
  const open = vi.fn(() => {
    throw new Error("unexpected");
  });
  const { output } = await exportArchive()(
    {
      listGuilds: async () => [sampleGuild],
      async *listPlaceMessageIds() {},
      readMessage: async () => undefined,
      exists: async () => true,
      prepareErasureGuard: async (_places, signal) => {
        preparationSignal = signal;
        controller.abort();
        return { check: async () => false, close };
      },
      openFile: async () => undefined,
      zipper: { open },
    },
    { mode: "hierarchy", selection: [{ guildId: "1", nodeId: "11" }] },
    { signal: controller.signal },
  );
  await expect(
    (async () => {
      for await (const _ of output) {
      }
    })(),
  ).rejects.toMatchObject({ name: "ExportAbortedError", reason: "cancelled" });
  expect(preparationSignal).toBe(controller.signal);
  expect(open).not.toHaveBeenCalled();
  expect(close).toHaveBeenCalledOnce();
});

it("階層出力は開始時に固定したIDだけを列挙する", async () => {
  const at = new Date("2026-03-01T00:00:00Z");
  const entries = new Map<string, Buffer>();
  const flags = { aborted: false, finished: false, emitted: new Map<string, Buffer[]>() };
  const { output } = await exportArchive()(
    {
      listGuilds: async () => [sampleGuild],
      async *listPlaceMessageIds() {
        yield "70";
        yield "71";
      },
      readMessage: async (id) => ({
        id,
        guildId: "1",
        channelId: "11",
        author: "葵",
        createdAt: at,
        deletedAt: null,
        current: 1,
        reference: null,
        versions: [{ revision: 1, at, current: true, content: `id:${id}`, attachments: [] }],
      }),
      exists: async () => true,
      prepareErasureGuard: async () => ({
        check: async () => false,
        close: async () => {},
        async *ids() {
          yield "70";
        },
      }),
      openFile: async () => undefined,
      zipper: memoryZipper(entries, flags),
    },
    { mode: "hierarchy", selection: [{ guildId: "1", nodeId: "11" }] },
  );
  for await (const _ of output) {
  }
  const records = JSON.parse(entries.get("messages.json")?.toString() ?? "[]");
  expect(records.map((record: { id: string }) => record.id)).toEqual(["70"]);
});

it("検索候補を開始時の対象と照合してから一致分だけを順位どおり出力する", async () => {
  const at = new Date("2026-03-01T00:00:00Z");
  const entries = new Map<string, Buffer>();
  const flags = { aborted: false, finished: false, emitted: new Map<string, Buffer[]>() };
  const selected: string[] = [];
  let finishedSelection = false;
  let closed = false;
  const base = memoryZipper(entries, flags);
  const { output } = await exportArchive()(
    {
      listGuilds: async () => [sampleGuild],
      async *listPlaceMessageIds() {},
      readMessage: async (id) => ({
        id,
        guildId: "1",
        channelId: "11",
        author: "葵",
        createdAt: at,
        deletedAt: null,
        current: 1,
        reference: null,
        versions: [{ revision: 1, at, current: true, content: `id:${id}`, attachments: [] }],
      }),
      exists: async () => true,
      prepareErasureGuard: async () => ({
        async select(ids) {
          for await (const id of ids) if (id !== "999" && !selected.includes(id)) selected.push(id);
          finishedSelection = true;
        },
        async *ids() {
          yield* selected;
        },
        check: async () => false,
        close: async () => {
          closed = true;
        },
      }),
      openFile: async () => undefined,
      zipper: {
        open(signal) {
          expect(finishedSelection).toBe(true);
          return base.open(signal);
        },
      },
    },
    {
      mode: "search",
      selection: [{ guildId: "1", nodeId: "11" }],
      search: async () => ({
        indexPending: true,
        candidates: true,
        ids: (async function* () {
          yield "72";
          yield "999";
          yield "70";
          yield "72";
        })(),
      }),
    },
  );
  for await (const _ of output) {
  }
  expect(
    JSON.parse(entries.get("messages.json")?.toString() ?? "[]").map(
      (row: { id: string }) => row.id,
    ),
  ).toEqual(["72", "70"]);
  expect(JSON.parse(entries.get("manifest.json")?.toString() ?? "{}")).toMatchObject({
    indexPending: true,
    complete: false,
    messageCount: 2,
  });
  expect(closed).toBe(true);
});

it("検索PITを開く間に切断されたら未使用の候補列挙を閉じる", async () => {
  const controller = new AbortController();
  const close = vi.fn(async () => ({ done: true as const, value: undefined }));
  const zipper = vi.fn(() => {
    throw Error("unexpected ZIP");
  });
  await expect(
    exportArchive()(
      {
        listGuilds: async () => [sampleGuild],
        async *listPlaceMessageIds() {},
        readMessage: async () => undefined,
        exists: async () => true,
        openFile: async () => undefined,
        zipper: { open: zipper },
      },
      {
        mode: "search",
        selection: [{ guildId: "1", nodeId: "11" }],
        search: async () => {
          controller.abort();
          return {
            indexPending: false,
            candidates: true,
            ids: {
              [Symbol.asyncIterator]() {
                return {
                  next: async () => ({ done: true as const, value: undefined }),
                  return: close,
                };
              },
            },
          };
        },
      },
      { signal: controller.signal },
    ),
  ).rejects.toMatchObject({ name: "ExportAbortedError", reason: "cancelled" });
  expect(close).toHaveBeenCalledOnce();
  expect(zipper).not.toHaveBeenCalled();
});

it.each(["消去のみ", "消去後に再取得"] as const)(
  "DB固定とPIT取得の間の%sを検知する",
  async (action) => {
    const at = new Date("2026-03-01T00:00:00Z");
    const record = {
      id: "70",
      guildId: "1",
      channelId: "11",
      author: "葵",
      createdAt: at,
      deletedAt: null,
      current: 1,
      reference: null,
      versions: [{ revision: 1, at, current: true, content: "旧本文", attachments: [] }],
    };
    const live = new Map([["70", record]]);
    const events: string[] = [];
    const chosen: string[] = [];
    const entries = new Map<string, Buffer>();
    const flags = { aborted: false, finished: false, emitted: new Map<string, Buffer[]>() };
    const { output } = await exportArchive()(
      {
        listGuilds: async () => [sampleGuild],
        async *listPlaceMessageIds() {},
        readMessage: async (id) => live.get(id),
        exists: async (id) => live.has(id),
        prepareErasureGuard: async () => {
          events.push("db");
          const snapshot = new Map(live);
          return {
            async select(ids) {
              for await (const id of ids) if (snapshot.has(id)) chosen.push(id);
            },
            async *ids() {
              yield* chosen;
            },
            check: async () => chosen.some((id) => snapshot.get(id) !== live.get(id)),
            close: async () => {},
          };
        },
        openFile: async () => undefined,
        zipper: memoryZipper(entries, flags),
      },
      {
        mode: "search",
        selection: [{ guildId: "1", nodeId: "11" }],
        search: async () => {
          events.push("pit");
          live.delete("70");
          if (action === "消去後に再取得")
            live.set("70", {
              ...record,
              versions: [
                { revision: 1, at, current: true, content: "再取得された本文", attachments: [] },
              ],
            });
          return {
            candidates: true,
            indexPending: false,
            ids: (async function* () {
              yield "70";
            })(),
          };
        },
      },
    );
    await expect(
      (async () => {
        for await (const _ of output) {
        }
      })(),
    ).rejects.toMatchObject({ name: "ExportAbortedError", reason: "erased" });
    expect(events).toEqual(["db", "pit"]);
    expect(flags.emitted.has("manifest.json")).toBe(false);
  },
);

it("検索範囲の展開結果が空なら検索を始めず空範囲を返す", async () => {
  const search = vi.fn(async () => ({ indexPending: false, ids: (async function* () {})() }));
  await expect(
    exportArchive()(
      {
        listGuilds: async () => [sampleGuild],
        async *listPlaceMessageIds() {},
        readMessage: async () => undefined,
        exists: async () => true,
        openFile: async () => undefined,
        zipper: memoryZipper(new Map(), { aborted: false, finished: false, emitted: new Map() }),
      },
      { mode: "search", selection: [{ guildId: "1", nodeId: "10" }], search },
    ),
  ).rejects.toMatchObject({ name: "ExportScopeError", code: "empty" });
  expect(search).not.toHaveBeenCalled();
});

it("検索結果を返した直後の切断では候補とDBを一度だけ閉じ、選択を始めない", async () => {
  const controller = new AbortController();
  let release!: () => void;
  let started!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const closing = new Promise<void>((resolve) => {
    started = resolve;
  });
  const closePit = vi.fn(async () => {
    started();
    await gate;
    return { done: true as const, value: undefined };
  });
  const closeDb = vi.fn(async () => {});
  const select = vi.fn(async () => {});
  const { output } = await exportArchive()(
    {
      listGuilds: async () => [sampleGuild],
      async *listPlaceMessageIds() {},
      readMessage: async () => undefined,
      exists: async () => true,
      prepareErasureGuard: async () => ({
        select,
        async *ids() {},
        check: async () => false,
        close: closeDb,
      }),
      openFile: async () => undefined,
      zipper: {
        open() {
          throw Error("ZIP must not start");
        },
      },
    },
    {
      mode: "search",
      selection: [{ guildId: "1", nodeId: "11" }],
      search: async () => ({
        candidates: true,
        indexPending: false,
        ids: {
          [Symbol.asyncIterator]() {
            return {
              next: async () => ({ done: true as const, value: undefined }),
              return: closePit,
            };
          },
        },
      }),
    },
    { signal: controller.signal },
  );
  controller.abort();
  await closing;
  const pending = (async () => {
    for await (const _ of output) {
    }
  })();
  void pending.catch(() => {});
  await Promise.resolve();
  expect(select).not.toHaveBeenCalled();
  release();
  await expect(pending).rejects.toMatchObject({ name: "ExportAbortedError", reason: "cancelled" });
  expect(closePit).toHaveBeenCalledOnce();
  expect(closeDb).toHaveBeenCalledOnce();
});

it("投稿のリアクションと付け外しの履歴を書き出し、独自の絵文字の画像を一度だけ含める", async () => {
  const entries = new Map<string, Buffer>();
  const emoji = { id: "7", name: "party", animated: false };
  const reaction = {
    emoji: { ...emoji, key: "stored" },
    count: 1,
    users: [{ id: "501", name: "葵" }],
  };
  const record = (id: string) => ({
    id,
    guildId: "1",
    channelId: "11",
    author: "合成",
    createdAt: new Date(0),
    deletedAt: null,
    reference: null,
    versions: [{ revision: 1, at: new Date(0), current: true, content: "本文", attachments: [] }],
    reactions: [reaction],
    reactionHistory: [
      {
        at: new Date(0),
        action: "add",
        source: "live",
        burst: false,
        emoji,
        user: reaction.users[0],
      },
    ],
  });
  const { output } = await exportArchive()(
    {
      listGuilds: async () => [sampleGuild],
      listPlaceMessageIds: async function* () {
        yield "1001";
        yield "1002";
      },
      readMessage: async (id) => record(id),
      exists: async () => true,
      openFile: async (key) =>
        (async function* () {
          yield Buffer.from(key === "stored" ? "PNG" : "");
        })(),
      zipper: memoryZipper(entries, { aborted: false, finished: false, emitted: new Map() }),
    },
    { mode: "hierarchy", selection: [{ guildId: "1", nodeId: "11" }] },
  );
  for await (const _ of output);
  const posts = JSON.parse(String(entries.get("messages.json")));
  expect(posts[0].reactions).toEqual([
    { emoji: { ...emoji, path: "emojis/7.png" }, count: 1, users: [{ id: "501", name: "葵" }] },
  ]);
  expect(posts[0].reactionHistory).toEqual([
    {
      at: new Date(0).toISOString(),
      action: "add",
      source: "live",
      burst: false,
      emoji,
      user: { id: "501", name: "葵" },
    },
  ]);
  expect([...entries.keys()].filter((name) => name.startsWith("emojis/"))).toEqual([
    "emojis/7.png",
  ]);
  expect(String(entries.get("emojis/7.png"))).toBe("PNG");
  expect(String(entries.get("messages.json"))).not.toContain("stored");
});
