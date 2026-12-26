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

it("期限付きの取得URLと中継用のURLは残さない", () => {
  const image = {
    url: "https://cdn.discordapp.com/attachments/1/2/a.png?ex=1&is=2&hm=3&width=4",
    proxy_url: "https://images-ext-1.discordapp.net/external/sig/a.png",
  };
  const saved = normalize("create", { ...post, embeds: [{ image }] });
  expect(saved).toMatchObject({
    extra: {
      embeds: [{ image: { url: "https://cdn.discordapp.com/attachments/1/2/a.png?width=4" } }],
    },
  });
  expect(JSON.stringify(saved)).not.toMatch(/proxy_url|hm=/);
});

it("URLで始まる文章は、URLの部分だけから署名を外す", () => {
  const description =
    "https://cdn.discordapp.com/attachments/1/2/a.png?ex=1&hm=2 の画像です\n二行目";
  const saved = normalize("create", { ...post, embeds: [{ description }] });
  expect(saved).toMatchObject({
    extra: {
      embeds: [
        { description: "https://cdn.discordapp.com/attachments/1/2/a.png の画像です\n二行目" },
      ],
    },
  });
});

it("署名を外すときに、直後の記号は残す", () => {
  const description =
    "**https://cdn.discordapp.com/attachments/1/2/a.png?hm=2** と https://media.discordapp.net/a.png?ex=1.";
  expect(normalize("create", { ...post, embeds: [{ description }] })).toMatchObject({
    extra: {
      embeds: [
        {
          description:
            "**https://cdn.discordapp.com/attachments/1/2/a.png** と https://media.discordapp.net/a.png.",
        },
      ],
    },
  });
});
