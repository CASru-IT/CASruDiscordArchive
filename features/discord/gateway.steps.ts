import { expect } from "@playwright/test";
import { type Demo, inBot, query, read } from "../deployment.ts";
import { Given, Then, When } from "../fixtures.ts";

const chat = "101";
const thread = "112";
const accounting = "114";

type Post = { id: string; content: string; edited: boolean; deletedAt: string | null };
type Version = {
  revision: number;
  content: string;
  current: boolean;
  attachments: { id: string; name: string; size: number }[];
};
type GuildView = {
  id: string;
  source?: "available" | "unavailable" | "left";
  nodes: {
    id: string;
    name: string;
    accessible: boolean;
    removed?: boolean;
    decision: string;
  }[];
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

async function expectPreserved(
  demo: Demo,
  options: { source?: "unavailable" | "left"; removed?: boolean },
) {
  const view = await guild(demo);
  if (options.source) expect(view.source).toBe(options.source);
  for (const [id, name] of [
    [chat, "雑談"],
    [thread, "春の展示会"],
  ] as const) {
    expect(view.nodes.find((n) => n.id === id)).toMatchObject({
      name,
      decision: "denied",
      ...(options.removed === undefined ? {} : { removed: options.removed }),
    });
  }
  expect(await posts(demo, chat)).toMatchObject([
    { id: "9601", content: "チャンネルの投稿", deletedAt: null },
  ]);
  expect(await posts(demo, thread)).toMatchObject([
    { id: "9602", content: "スレッドの投稿", deletedAt: null },
  ]);
  expect(await versions(demo, chat, "9601")).toMatchObject([{ content: "チャンネルの投稿" }]);
  expect(await versions(demo, thread, "9602")).toMatchObject([{ content: "スレッドの投稿" }]);
  expect(query(demo, "select count(*) from messages")).toBe("2");
}

When(
  "閲覧権限のない「会計」、個人宛て、未登録チャンネル、本文取得の許可がない状態の「雑談」の新着に続けて、許可された「雑談」の3件の新着・編集・空文字編集・添付取り外し・欠けた更新・単体削除・一括削除・個人宛て削除が届く",
  ({ demo }) => {
    runGateway(demo, "lifecycle");
  },
);
Then(
  "1件目は初版・編集・空文字・添付取り外しの4版が履歴に残り、3件とも削除日時が記録されたまま本文を読める",
  async ({ demo }) => {
    const list = await posts(demo, chat);
    expect(list).toHaveLength(3);
    const first = list.find((p) => p.id === "9401");
    const second = list.find((p) => p.id === "9402");
    const third = list.find((p) => p.id === "9403");
    expect(first).toMatchObject({ content: "", edited: true });
    expect(first?.deletedAt).toBeTruthy();
    expect(second).toMatchObject({ content: "二件目です", edited: false });
    expect(second?.deletedAt).toBeTruthy();
    expect(third).toMatchObject({ content: "三件目です", edited: false });
    expect(third?.deletedAt).toBeTruthy();
    const file = [{ id: "9411", name: "memo.txt", size: 2 }];
    expect(
      (await versions(demo, chat, "9401")).map((v) => ({
        content: v.content,
        current: v.current,
        attachments: v.attachments.map(({ id, name, size }) => ({ id, name, size })),
      })),
    ).toEqual([
      { content: "", current: true, attachments: [] },
      { content: "", current: false, attachments: file },
      { content: "編集後です", current: false, attachments: file },
      { content: "初版です", current: false, attachments: file },
    ]);
  },
);
Then("拒否対象・未保存・個人宛ての通知ではDBに記録が増えない", async ({ demo }) => {
  expect(query(demo, "select count(*) from messages")).toBe("3");
  expect(query(demo, "select count(*) from message_revisions")).toBe("6");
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
Then("階層と保存済みの投稿は削除日時を付けずに読め、消失後の新着は保存されない", ({ demo }) =>
  expectPreserved(demo, { removed: true }),
);

When("サーバーの一時障害の通知が届き、続いて「雑談」と「春の展示会」に新着が届く", ({ demo }) => {
  runGateway(demo, "guild-unavailable");
});
Then(
  "サーバーは一時障害として記録され、「雑談」と「春の展示会」の階層と保存済みの投稿は削除日時を付けずに読めて新着は保存されない",
  ({ demo }) => expectPreserved(demo, { source: "unavailable" }),
);

When(
  "サーバーからBotが離脱した通知が届き、続いて「雑談」と「春の展示会」に新着が届く",
  ({ demo }) => {
    runGateway(demo, "guild-left");
  },
);
Then(
  "サーバーは離脱として記録され、「雑談」と「春の展示会」の階層と保存済みの投稿は削除日時を付けずに読めて新着は保存されない",
  ({ demo }) => expectPreserved(demo, { source: "left" }),
);

When(
  "スレッド「春の展示会」を除いた完全な階層を再検出し、「雑談」に復帰前と復帰後の新着が届く",
  ({ demo }) => {
    runGateway(demo, "rediscover");
  },
);
Then(
  "「春の展示会」は削除扱いにせず保存済みの投稿が読め、「雑談」は復帰後の新着だけが保存される",
  async ({ demo }) => {
    const view = await guild(demo);
    expect(view.source).toBe("available");
    expect(view.nodes.find((n) => n.id === thread)).toMatchObject({
      name: "春の展示会",
      accessible: false,
      removed: false,
      decision: "denied",
    });
    expect(view.nodes.find((n) => n.id === chat)).toMatchObject({
      name: "雑談",
      accessible: true,
      removed: false,
      decision: "included",
    });
    expect(await posts(demo, thread)).toMatchObject([
      { id: "9602", content: "スレッドの投稿", deletedAt: null },
    ]);
    expect(await versions(demo, thread, "9602")).toMatchObject([{ content: "スレッドの投稿" }]);
    expect((await posts(demo, chat)).map((p) => [p.id, p.content, p.deletedAt])).toEqual([
      ["9601", "チャンネルの投稿", null],
      ["9610", "復帰後の投稿", null],
    ]);
    expect(query(demo, "select count(*) from messages")).toBe("3");
  },
);
