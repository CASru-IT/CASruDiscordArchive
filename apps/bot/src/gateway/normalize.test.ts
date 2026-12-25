import { PermissionFlagsBits as flags } from "discord.js";
import { expect, it } from "vitest";
import { access, normalize, retryAfter } from "./normalize.js";

const message = {
  id: "1399876543211234567",
  guildId: "1",
  channelId: "2",
  content: "返信です",
  author: { username: "葵" },
  createdTimestamp: 1234,
  reference: { type: 0, messageId: "3" },
  referencedMessage: { content: "元の秘密" },
  messageSnapshots: [{ content: "転送元" }],
};
it("Snowflakeは文字列を保ち参照元のデータを複製しない", () => {
  const value = normalize("create", message);
  expect(value).toMatchObject({
    kind: "create",
    id: message.id,
    reference: { kind: "reply", id: "3" },
  });
  expect(normalize("create", { ...message, reference: { type: 1 } })).toMatchObject({
    reference: { kind: "forward", id: null },
  });
  expect(JSON.stringify(value)).not.toMatch(/秘密|転送元/);
  expect(normalize("create", { ...message, guildId: null })).toBeNull();
});
it("投稿者の画像はDiscordのIDとハッシュからだけ決める", () => {
  const author = { username: "葵", id: message.id, avatar: "a_" + "b".repeat(32) };
  expect(normalize("create", { ...message, author })).toMatchObject({
    avatar: "avatars/" + author.id + "/" + author.avatar,
  });
  expect(
    normalize("create", { ...message, author: { ...author, avatar: "../other" } }),
  ).not.toHaveProperty("avatar");
});
it("本文のない部分更新で上書きしない。削除はIDだけを渡す", () => {
  expect(normalize("edit", { ...message, content: null })).toBeNull();
  expect(normalize("delete", message)).toEqual({
    kind: "delete",
    id: message.id,
    channelId: "2",
    guildId: "1",
  });
});
it("取得に必要な権限と429を識別する", () => {
  expect(access(0n, true, "live")).toBe(false);
  expect(access(flags.ViewChannel, true, "manual")).toBe(false);
  expect(access(flags.ViewChannel, false, "live")).toBe(false);
  expect(access(flags.ViewChannel | flags.ReadMessageHistory, true, "manual")).toBe(true);
  expect(retryAfter({ status: 429, retry_after: 0.75 })).toBe(750);
  expect(retryAfter({ status: 403 })).toBeNull();
});
it("明示的な空文字の編集は本文の省略と区別する", () => {
  const edit = { ...message, content: "", editedTimestamp: 2000 };
  expect(normalize("edit", edit)).toEqual({
    kind: "edit",
    id: message.id,
    guildId: "1",
    channelId: "2",
    content: "",
    editedAt: new Date(2000).toISOString(),
  });
  expect(normalize("edit", message)).toBeNull();
  expect(access(flags.ViewChannel, true, "live")).toBe(true);
  expect(access(flags.ViewChannel | flags.ReadMessageHistory, false, "manual")).toBe(false);
  expect(retryAfter({ status: 429, retry_after: 0.1234 })).toBe(124);
  expect(retryAfter({ status: 429, retry_after: -1 })).toBeNull();
});
it("権限のない入力と本文のない部分編集を保存先に渡さない", async () => {
  const { receive } = await import("./dispatch.js");
  let saved = 0;
  const save = async () => {
    saved++;
    return true;
  };
  expect(await receive(save, "create", message, 0n, true)).toBe(false);
  expect(await receive(save, "edit", { ...message, content: null }, flags.ViewChannel, true)).toBe(
    false,
  );
  expect(await receive(save, "create", message, flags.ViewChannel, true)).toBe(true);
  expect(saved).toBe(1);
});

it("初めて取得した投稿でも編集済みなら版の日時を記録する", () => {
  expect(normalize("create", { ...message, editedTimestamp: 2345 })).toMatchObject({
    createdAt: new Date(1234).toISOString(),
    editedAt: new Date(2345).toISOString(),
  });
});
it("画像を設定していない投稿者はDiscordの既定の画像になる", () => {
  const author = { username: "葵", id: message.id, avatar: null };
  const image = (input: typeof author & { discriminator?: string }) =>
    normalize("create", { ...message, author: input });
  expect(image(author)).toMatchObject({
    avatar: `embed/avatars/${Number((BigInt(message.id) >> 22n) % 6n)}`,
  });
  expect(image({ ...author, discriminator: "0007" })).toMatchObject({ avatar: "embed/avatars/2" });
});
