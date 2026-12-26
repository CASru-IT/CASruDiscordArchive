import { ChannelType } from "discord.js";
import { expect, it } from "vitest";
import { displayOrder } from "./discovery.js";

const channel = (id: string, type: ChannelType, rawPosition: number) => ({ id, type, rawPosition });

it("カテゴリ外を先に、同じ階層では文字をボイスより先に、位置と作成順で並べる", () => {
  const order = displayOrder([
    channel("10", ChannelType.GuildCategory, 0),
    channel("20", ChannelType.GuildVoice, 0),
    channel("30", ChannelType.GuildText, 2),
    channel("9", ChannelType.GuildForum, 2),
    channel("40", ChannelType.GuildAnnouncement, 1),
    channel("50", ChannelType.GuildStageVoice, 1),
  ]);
  expect(order.map((item) => item.id)).toEqual(["40", "9", "30", "20", "50", "10"]);
});
