import { expect } from "@playwright/test";
import { type Demo, inBot, query, read } from "../deployment.ts";
import { Given, Then, When } from "../fixtures.ts";

const chat = "101";
const thread = "112";
const accounting = "114";

type Post = { id: string; content: string; edited: boolean; deletedAt: string | null };
type Version = { revision: number; content: string; current: boolean };
type GuildView = {
  id: string;
  source?: "available" | "unavailable" | "left";
  nodes: { id: string; name: string; removed?: boolean; decision: string }[];
};

const runGateway = (demo: Demo, action: string) =>
  inBot(demo, "node", "tools/gateway.integration.ts", action);
const posts = (demo: Demo, channel: string) =>
  read<Post[]>(demo, `guilds/1/channels/${channel}/messages`);
const versions = (demo: Demo, channel: string, id: string) =>
  read<Version[]>(demo, `guilds/1/channels/${channel}/messages/${id}`);
const guild = async (demo: Demo) => {
  const found = (await read<GuildView[]>(demo, "guilds")).find((g) => g.id === "1");
  if (!found) throw Error("サーバー「CASる」が見つかりません");
  return found;
};

When(
  "Gatewayから「雑談」に2件の新着、1件目の編集と欠けた更新、2件と未保存分の一括削除、個人宛ての削除が届く",
  ({ demo }) => {
    runGateway(demo, "lifecycle");
  },
);
Then(
  "1件目は初版と編集後の2版が履歴に残り、2件とも削除日時が記録されたまま本文を読める",
  async ({ demo }) => {
    const list = await posts(demo, chat);
    expect(list).toHaveLength(2);
    const first = list.find((p) => p.id === "9401");
    const second = list.find((p) => p.id === "9402");
    expect(first).toMatchObject({ content: "編集後です", edited: true });
    expect(first?.deletedAt).toBeTruthy();
    expect(second).toMatchObject({ content: "二件目です", edited: false });
    expect(second?.deletedAt).toBeTruthy();
    expect(
      (await versions(demo, chat, "9401")).map((v) => ({ content: v.content, current: v.current })),
    ).toEqual([
      { content: "編集後です", current: true },
      { content: "初版です", current: false },
    ]);
  },
);
Then("未保存の投稿や個人宛ての削除ではDBに空の記録が増えない", ({ demo }) => {
  expect(query(demo, "select count(*) from messages")).toBe("2");
  expect(query(demo, "select count(*) from message_revisions")).toBe("3");
});

When(
  "Gatewayから閲覧権限のない「会計」、本文取得の許可がない状態の「雑談」、個人宛ての新着が届く",
  ({ demo }) => {
    runGateway(demo, "blocked");
  },
);
Then("どの投稿もDBに保存されず、一覧にも現れない", async ({ demo }) => {
  expect(query(demo, "select count(*) from messages")).toBe("0");
  expect(await posts(demo, chat)).toEqual([]);
  expect(await posts(demo, accounting)).toEqual([]);
});

Given(
  "Gatewayから「雑談」とスレッド「春の展示会」に投稿が1件ずつ保存されている",
  async ({ demo }) => {
    runGateway(demo, "seed-sources");
    expect((await posts(demo, chat)).map((p) => [p.id, p.content])).toEqual([
      ["9601", "チャンネルの投稿"],
    ]);
    expect((await posts(demo, thread)).map((p) => [p.id, p.content])).toEqual([
      ["9602", "スレッドの投稿"],
    ]);
  },
);

When("「雑談」とスレッド「春の展示会」の削除通知が届き、続いて両方に新着が届く", ({ demo }) => {
  runGateway(demo, "lose-places");
});
Then(
  "階層と保存済みの投稿は削除日時を付けずに読め、消失後の新着は保存されない",
  async ({ demo }) => {
    const view = await guild(demo);
    expect(view.nodes.find((n) => n.id === chat)).toMatchObject({
      name: "雑談",
      removed: true,
      decision: "denied",
    });
    expect(view.nodes.find((n) => n.id === thread)).toMatchObject({
      name: "春の展示会",
      removed: true,
      decision: "denied",
    });
    expect(await posts(demo, chat)).toMatchObject([
      { id: "9601", content: "チャンネルの投稿", deletedAt: null },
    ]);
    expect(await posts(demo, thread)).toMatchObject([
      { id: "9602", content: "スレッドの投稿", deletedAt: null },
    ]);
    expect(await versions(demo, chat, "9601")).toMatchObject([{ content: "チャンネルの投稿" }]);
    expect(await versions(demo, thread, "9602")).toMatchObject([{ content: "スレッドの投稿" }]);
    expect(query(demo, "select count(*) from messages")).toBe("2");
  },
);

When("サーバーの一時障害の通知が届き、続いて「雑談」に新着が届く", ({ demo }) => {
  runGateway(demo, "guild-unavailable");
});
Then(
  "サーバーは一時障害として記録され、保存済みの投稿は削除日時を付けずに読めて新着は保存されない",
  async ({ demo }) => {
    const view = await guild(demo);
    expect(view.source).toBe("unavailable");
    expect(view.nodes.find((n) => n.id === chat)).toMatchObject({
      name: "雑談",
      decision: "denied",
    });
    expect(await posts(demo, chat)).toMatchObject([
      { id: "9601", content: "チャンネルの投稿", deletedAt: null },
    ]);
    expect(query(demo, "select count(*) from messages")).toBe("2");
  },
);

When("サーバーからBotが離脱した通知が届き、続いて「雑談」に新着が届く", ({ demo }) => {
  runGateway(demo, "guild-left");
});
Then(
  "サーバーは離脱として記録され、階層と保存済みの投稿は削除日時を付けずに読めて新着は保存されない",
  async ({ demo }) => {
    const view = await guild(demo);
    expect(view.source).toBe("left");
    expect(view.nodes.find((n) => n.id === chat)).toMatchObject({
      name: "雑談",
      decision: "denied",
    });
    expect(await posts(demo, chat)).toMatchObject([
      { id: "9601", content: "チャンネルの投稿", deletedAt: null },
    ]);
    expect(await versions(demo, chat, "9601")).toMatchObject([{ content: "チャンネルの投稿" }]);
    expect(query(demo, "select count(*) from messages")).toBe("2");
  },
);
