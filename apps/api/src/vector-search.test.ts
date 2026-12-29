import { expect, it } from "vitest";
import { buildApp, createExportService } from "./app.js";

const scope = { selection: [{ guildId: "1", nodeId: "11" }] };
const place = { guildId: "1", channelId: "11" };
const files = Array.from({ length: 21 }, (_, i) => ({
  id: String(i + 1),
  name: i + ".png",
  size: 1,
}));
const post = {
  ...place,
  id: "9",
  createdAt: new Date(0),
  deletedAt: null,
  author: "田中",
  edited: false,
  content: "海",
  files,
};
const guilds = async () => [
  {
    id: "1",
    name: "合成",
    enabledSince: null,
    nodes: [
      {
        id: "11",
        kind: "channel",
        parentId: null,
        name: "一般",
        rule: "inherit",
        accessible: true,
      },
    ],
  },
];
const vector = { kind: "image", text: "海", limit: 21 };
const headers = { "x-casru-export": "1", host: "127.0.0.1:8123", "x-casru": "1" };
const cookies = { casru_session_8123: "synthetic" };

it("同じ投稿の画像を別々に数え、全ページの順で再検索しZIPに投稿を一度だけ入れる", async () => {
  let calls = 0;
  const units = files.map((f) => ({
    id: "unit" + f.id,
    refs: [{ post, role: "image", attachmentId: f.id }],
  }));
  const vectors = {
    guilds,
    model: {
      query: async () => {
        calls++;
        return [1, 0];
      },
      profile: () => "test",
      dimensions: () => 2,
    },
    candidateIds: async () => units.map((u) => u.id),
    candidates: async () => units,
    erasureCount: async () => 0n,
    scores: async () => new Map(units.map((u, i) => [u.id, 21 - i])),
    pending: async () => true,
  };
  const entries = new Map<string, string>();
  let finish!: () => void;
  const done = new Promise<void>((resolve) => {
    finish = resolve;
  });
  let closed = 0,
    omit = false;
  const port = {
    listGuilds: guilds,
    readMessage: async (id: string) => ({
      ...post,
      id,
      reference: null,
      versions: [
        {
          revision: 1,
          current: true,
          at: post.createdAt,
          content: "海",
          attachments: files.map((f) => ({ ...f, key: null, status: "missing" })),
        },
      ],
    }),
    exists: async () => true,
    prepareErasureGuard: async () => {
      const selected = new Set<string>();
      return {
        select: async (ids: AsyncIterable<string>) => {
          for await (const id of ids) selected.add(id);
        },
        async *ids() {
          if (!omit) yield* selected;
        },
        check: async () => false,
        close: async () => {
          closed++;
        },
      };
    },
    zipper: {
      open: () => ({
        output: (async function* () {
          await done;
          yield Buffer.from("zip");
        })(),
        async addEntry(name: string, content: string | AsyncIterable<Uint8Array>) {
          let text = "";
          if (typeof content === "string") text = content;
          else for await (const chunk of content) text += Buffer.from(chunk).toString();
          entries.set(name, text);
        },
        finish: async () => finish(),
        abort: async () => finish(),
      }),
    },
  };
  const exportArchive = createExportService({ port, vectors } as unknown as Parameters<
    typeof createExportService
  >[0]);
  const app = await buildApp({
    db: {
      select: () => ({
        from: () => ({ where: async () => [{ expires: new Date(Date.now() + 60000) }] }),
      }),
    },
    vectors,
    exportArchive,
  } as unknown as Parameters<typeof buildApp>[0]);
  const send = (url: string, payload: object) =>
    app.inject({
      method: "POST",
      url,
      headers: { ...headers, "x-casru-content": "1" },
      cookies,
      payload,
    });
  const query = { scope, condition: null, vector };
  const request = { mode: "search", ...scope, condition: null, vector };
  try {
    const first = await send("/api/search", query);
    expect(first.statusCode).toBe(200);
    const page = first.json();
    expect(page.groups).toHaveLength(20);
    expect(page.hits.map((p: typeof post) => p.id)).toEqual(["9"]);
    expect(page.indexPending).toBe(true);
    const last = (await send("/api/search", { ...query, cursor: page.nextCursor })).json();
    expect(last.nextCursor).toBeNull();
    const groups = [...page.groups, ...last.groups];
    expect(groups.map((g) => g.attachmentId)).toEqual(files.map((f) => f.id));
    expect(groups.map((g) => g.messageIds)).toEqual(files.map(() => ["9"]));
    expect((await send("/api/exports", request)).statusCode).toBe(200);
    expect(calls).toBe(3);
    const minimal = await app.inject({
      method: "POST",
      url: "/api/search",
      headers,
      cookies,
      payload: query,
    });
    expect(minimal.json().hits).toEqual([{ ...place, id: "9" }]);
    expect(minimal.json()).not.toHaveProperty("groups");
    expect(JSON.parse(entries.get("results.json") ?? "null")).toEqual(groups);
    expect(JSON.parse(entries.get("messages.json") ?? "null")).toHaveLength(1);
    expect(JSON.parse(entries.get("manifest.json") ?? "null")).toMatchObject({
      indexPending: true,
      complete: false,
      resultCount: 21,
    });
    const reordered = await send("/api/search", {
      ...query,
      vector: { text: "海", limit: 21, kind: "image" },
      cursor: page.nextCursor,
    });
    expect.soft(reordered.statusCode).toBe(200);
    const prior = { ...post, id: "8", author: "鈴木", createdAt: new Date(-1000) };
    Object.assign(vectors, {
      candidates: async () => [
        {
          id: "unit1",
          refs: [
            { post, role: "primary" },
            { post: prior, role: "reply" },
          ],
        },
        {
          id: "unit2",
          refs: [
            { post: { ...post, id: "10" }, role: "primary" },
            { post: prior, role: "reply" },
          ],
        },
      ],
    });
    expect((await send("/api/search", { ...query, cursor: page.nextCursor })).statusCode).toBe(410);
    const talk = {
      vector: { ...vector, kind: "conversation" },
      condition: { type: "author", value: "田中" },
    };
    const conversation = (await send("/api/search", { scope, ...talk })).json();
    expect(conversation.groups).toEqual([
      { id: "unit1", messageIds: ["8", "9"], matchedIds: ["9"], replyIds: ["8"] },
      { id: "unit2", messageIds: ["8", "10"], matchedIds: ["10"], replyIds: ["8"] },
    ]);
    expect((await send("/api/exports", { mode: "search", ...scope, ...talk })).statusCode).toBe(
      200,
    );
    expect(JSON.parse(entries.get("results.json") ?? "null")).toEqual(conversation.groups);
    expect(
      JSON.parse(entries.get("messages.json") ?? "null").map((p: typeof post) => p.id),
    ).toEqual(["8", "9", "10"]);
    const start = (signal: AbortSignal) =>
      exportArchive({ ...request, mode: "search", vector: { ...vector, kind: "image" } }, signal);
    for (const missing of ["selection", "post"]) {
      omit = missing === "selection";
      const read = port.readMessage;
      if (!omit) Object.assign(port, { readMessage: async () => undefined });
      Object.assign(vectors, { candidates: async () => units });
      const result = await start(new AbortController().signal);
      if (result.kind !== "stream") throw Error("出力開始に失敗");
      await expect(
        (async () => {
          for await (const chunk of result.output) void chunk;
        })(),
      ).rejects.toMatchObject({ reason: "erased" });
      port.readMessage = read;
    }
    const abort = new AbortController();
    let subsequent = 0;
    const before = closed;
    Object.assign(vectors.model, {
      query: async (_: unknown, __: unknown, signal?: AbortSignal) => {
        abort.abort();
        expect.soft(signal?.aborted).toBe(true);
        return [1, 0];
      },
    });
    vectors.candidateIds = async () => {
      subsequent++;
      return [];
    };
    await start(abort.signal).catch(() => {});
    expect(closed).toBe(before + 1);
    expect(subsequent).toBe(0);
    expect((await send("/api/search", { ...query, cursor: "bad" })).statusCode).toBe(422);
    vectors.model.query = async () => {
      throw Error("停止");
    };
    expect((await send("/api/search", query)).statusCode).toBe(503);
    expect((await send("/api/exports", request)).statusCode).toBe(503);
  } finally {
    await app.close();
  }
});
