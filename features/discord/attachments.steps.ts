import { expect } from "@playwright/test";
import { normalize } from "../../apps/bot/src/gateway/normalize.js";
import { Then, When } from "../fixtures.ts";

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

import {
  type AttachmentPolicy,
  disposition,
} from "../../packages/archive/src/domain/attachments.js";
import { Given } from "../fixtures.ts";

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
