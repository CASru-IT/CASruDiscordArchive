import type { Guild } from "@casru/scope";
import { expect, it, vi } from "vitest";
import * as archive from "../index.js";

type ExportApi = {
  exportArchive?: (
    port: {
      listGuilds: () => Promise<Guild[]>;
      listPlaceMessageIds: (
        places: { guildId: string; channelId: string }[],
      ) => AsyncIterable<string>;
      readMessage: (id: string) => Promise<Record<string, unknown> | undefined>;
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
  flags: { aborted: boolean; finished: boolean },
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
          if (typeof content === "string") {
            entries.set(name, Buffer.from(content, "utf8"));
            return;
          }
          if (content instanceof Uint8Array) {
            entries.set(name, Buffer.from(content));
            return;
          }
          const chunks: Buffer[] = [];
          for await (const chunk of content) chunks.push(Buffer.from(chunk));
          entries.set(name, Buffer.concat(chunks));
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

it("桁数の異なるDiscord IDを文字列のまま保持し、辞書順ではなく数値順で出力する", async () => {
  const entries = new Map<string, Buffer>();
  const flags = { aborted: false, finished: false };
  const sameTime = new Date("2026-03-01T00:00:00Z");
  const records = new Map([
    [
      "10",
      {
        id: "10",
        guildId: "1",
        channelId: "11",
        author: "葵",
        createdAt: sameTime,
        deletedAt: null,
        current: 1,
        reference: null,
        versions: [{ revision: 1, at: sameTime, current: true, content: "10番", attachments: [] }],
      },
    ],
    [
      "9",
      {
        id: "9",
        guildId: "1",
        channelId: "11",
        author: "葵",
        createdAt: sameTime,
        deletedAt: null,
        current: 1,
        reference: null,
        versions: [{ revision: 1, at: sameTime, current: true, content: "9番", attachments: [] }],
      },
    ],
    [
      "1000000000000000001",
      {
        id: "1000000000000000001",
        guildId: "1",
        channelId: "11",
        author: "葵",
        createdAt: sameTime,
        deletedAt: null,
        current: 1,
        reference: null,
        versions: [
          { revision: 1, at: sameTime, current: true, content: "19桁ID", attachments: [] },
        ],
      },
    ],
  ]);
  const { output } = await exportArchive()(
    {
      listGuilds: async () => [sampleGuild],
      async *listPlaceMessageIds() {
        yield "1000000000000000001";
        yield "10";
        yield "9";
      },
      readMessage: async (id) => records.get(id),
      exists: async (id) => records.has(id),
      openFile: async () => undefined,
      zipper: memoryZipper(entries, flags),
      now: () => new Date("2026-12-22T00:00:00Z"),
    },
    { mode: "hierarchy", selection: [{ guildId: "1", nodeId: "11" }] },
  );
  for await (const _ of output) {
    // drain
  }
  const messages = JSON.parse(entries.get("messages.json")?.toString("utf8") ?? "[]") as {
    id: string;
  }[];
  expect(messages.map((m) => m.id)).toEqual(["9", "10", "1000000000000000001"]);
});

it("配下にチャンネルのないカテゴリ単体選択は全体へ広げず0件のZIPを返す", async () => {
  const entries = new Map<string, Buffer>();
  const flags = { aborted: false, finished: false };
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

it("添付本体の送出直前に投稿が消去された場合、添付を送出せず中断して資源を解放する", async () => {
  const entries = new Map<string, Buffer>();
  const flags = { aborted: false, finished: false };
  let alive = true;
  const openFile = vi.fn(async () => undefined);
  const { output } = await exportArchive()(
    {
      listGuilds: async () => [sampleGuild],
      async *listPlaceMessageIds() {
        yield "50";
      },
      readMessage: async () => ({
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
      }),
      exists: async () => {
        const current = alive;
        // First check passes during message read; second check before attachment send detects erasure.
        alive = false;
        return current;
      },
      openFile,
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
  expect(openFile).not.toHaveBeenCalled();
  expect(flags.aborted).toBe(true);
  expect(flags.finished).toBe(false);
});
