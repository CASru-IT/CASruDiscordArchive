import { expect, it } from "vitest";
import { normalize } from "./normalize.js";

const post = {
  id: "1",
  guildId: "2",
  channelId: "3",
  content: "",
  author: { username: "通知" },
  createdTimestamp: 0,
};

it("本文のない投稿でも埋め込みなどをそのままの形で残す", () => {
  const embed = { title: "合成の通知", fields: [{ name: "状態", value: "成功" }] };
  expect(
    normalize("create", { ...post, embeds: [{ toJSON: () => embed }], components: [] }),
  ).toMatchObject({ extra: { embeds: [embed] } });
  expect(normalize("create", { ...post, embeds: [] })).toMatchObject({ extra: null });
  expect(normalize("create", post)).not.toHaveProperty("extra");
});
