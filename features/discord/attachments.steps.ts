import { expect } from "@playwright/test";
import { normalize } from "../../apps/bot/src/gateway/normalize.js";
import {
  type AttachmentPolicy,
  disposition,
} from "../../packages/archive/src/domain/attachments.js";
import { Given, Then, When } from "../fixtures.ts";

const base = { guildId: "1", channelId: "20", id: "123" };
When("添付だけを空の一覧に変更した通知を受け取る", async ({ discord }) => {
  discord.event = normalize("edit", { ...base, editedTimestamp: 1000, attachments: [] });
});
Then("本文を上書きせず添付のない版を記録する通知になる", async ({ discord }) => {
  expect(discord.event).toEqual({
    ...base,
    kind: "edit",
    editedAt: "1970-01-01T00:00:01.000Z",
    attachments: [],
  });
});

Given("添付の上限は10バイトで拡張子exeを除外している", async ({ discord }) => {
  discord.event = { maxBytes: 10, excludedExtensions: ["exe"] } satisfies AttachmentPolicy;
});
When("「{word}」を{int}バイトで受け取る", async ({ discord }, name: string, size: number) => {
  discord.event = disposition({ id: "11", name, size }, discord.event as AttachmentPolicy);
});
Then("本体の判定は「{word}」になる", async ({ discord }, result: string) => {
  expect(discord.event).toBe(
    ({ 保存: "pending", 超過: "oversize", 除外: "excluded" } as Record<string, string>)[result],
  );
});

function createWithAttachment(url: string) {
  const event = normalize("create", {
    ...base,
    author: { username: "葵" },
    content: "添付付き",
    createdTimestamp: 1000,
    attachments: [{ id: "51", name: "memo.txt", size: 5, url }],
  });
  if (event?.kind !== "create" || !event.attachments?.[0]) throw Error("添付を含む作成を期待");
  return { event, file: event.attachments[0] };
}

async function withStubbedFetch<T>(stub: typeof fetch, action: () => Promise<T>) {
  const original = globalThis.fetch;
  globalThis.fetch = stub;
  try {
    return await action();
  } finally {
    globalThis.fetch = original;
  }
}

When(/^取得先が「([^」]+)」の添付を開こうとする$/, async ({ discord }, url: string) => {
  const { event, file } = createWithAttachment(url);
  let fetchCalls = 0;
  let error: string | null = null;
  let errorName: string | null = null;
  await withStubbedFetch(
    async () => {
      fetchCalls++;
      return new Response("unexpected");
    },
    async () => {
      try {
        await file.open();
      } catch (e) {
        error = e instanceof Error ? e.message : String(e);
        errorName = e instanceof Error ? e.name : null;
      }
    },
  );
  discord.event = {
    url,
    fetchCalls,
    error,
    errorName,
    serialized: JSON.stringify(event),
  };
});
Then("外部へ接続せず、取得先が不正として拒まれる", async ({ discord }) => {
  const result = discord.event as {
    url: string;
    fetchCalls: number;
    error: string | null;
    errorName: string | null;
    serialized: string;
  };
  expect(result.fetchCalls).toBe(0);
  if (URL.canParse(result.url)) expect(result.error).toBe("添付の取得先が不正です");
  else expect(result.errorName).toBe("TypeError");
  expect(result.serialized).not.toMatch(
    /secret|example\.invalid|cdn\.discordapp\.com|user|pass|not-a-valid-url/,
  );
});

When("署名付きURLのDiscord添付を開いて本体を読み取る", async ({ discord }) => {
  const url = "https://cdn.discordapp.com/attachments/20/51/memo.txt?ex=secret";
  const { event, file } = createWithAttachment(url);
  const requests: { url: string; redirect: RequestRedirect | undefined }[] = [];
  const chunks: Uint8Array[] = [];
  await withStubbedFetch(
    async (input, init) => {
      requests.push({ url: String(input), redirect: init?.redirect });
      return new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode("展示"));
            controller.enqueue(new TextEncoder().encode("メモ"));
            controller.close();
          },
        }),
        { status: 200 },
      );
    },
    async () => {
      for await (const chunk of await file.open()) chunks.push(chunk);
    },
  );
  discord.event = {
    requests,
    body: Buffer.concat(chunks).toString("utf8"),
    serialized: JSON.stringify(event),
  };
});
Then(
  "転送先を追わない設定で接続し、署名付きURLを保存情報に含めず本体を受け取れる",
  async ({ discord }) => {
    const result = discord.event as {
      requests: { url: string; redirect: RequestRedirect | undefined }[];
      body: string;
      serialized: string;
    };
    expect(result.requests).toEqual([
      {
        url: "https://cdn.discordapp.com/attachments/20/51/memo.txt?ex=secret",
        redirect: "error",
      },
    ]);
    expect(result.body).toBe("展示メモ");
    expect(result.serialized).not.toMatch(/secret|cdn\.discordapp\.com/);
  },
);

When("Discord添付の応答が異常または転送先への移動を返す", async ({ discord }) => {
  const url = "https://cdn.discordapp.com/attachments/20/51/memo.txt";
  const { file } = createWithAttachment(url);
  const outcomes: string[] = [];
  let cancelled = false;
  await withStubbedFetch(
    async () =>
      new Response(
        new ReadableStream({
          cancel() {
            cancelled = true;
          },
        }),
        { status: 404 },
      ),
    async () => {
      try {
        await file.open();
      } catch (e) {
        outcomes.push(e instanceof Error ? e.message : String(e));
      }
    },
  );
  await withStubbedFetch(
    async () => new Response(null, { status: 200 }),
    async () => {
      try {
        await file.open();
      } catch (e) {
        outcomes.push(e instanceof Error ? e.message : String(e));
      }
    },
  );
  await withStubbedFetch(
    async (_, init) => {
      if (init?.redirect === "error") throw new TypeError("redirect disallowed");
      return new Response("followed");
    },
    async () => {
      try {
        await file.open();
      } catch (e) {
        outcomes.push(e instanceof Error ? e.message : String(e));
      }
    },
  );
  discord.event = { outcomes, cancelled };
});
Then("添付を取得できなかったと失敗になる", async ({ discord }) => {
  const result = discord.event as { outcomes: string[]; cancelled: boolean };
  expect(result.cancelled).toBe(true);
  expect(result.outcomes).toEqual([
    "添付を取得できません",
    "添付を取得できません",
    "redirect disallowed",
  ]);
});
