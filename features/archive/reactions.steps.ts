import { randomUUID } from "node:crypto";
import { expect } from "@playwright/test";
import { type Demo, fetchHistory, inBot, query, read, readJob, request } from "../deployment.ts";
import { Then, When } from "../fixtures.ts";

const minutes = "111";
const chat = "101";
type Emoji = { id: string | null; name: string; animated: boolean; image: boolean };
type Reaction = { emoji: Emoji; count: number; users: { id: string; name: string | null }[] };
type Change = {
  at: string;
  action: "add" | "remove";
  source: "live" | "sync";
  emoji: Emoji;
  user: { id: string; name: string | null } | null;
};
type Detail = { reactions: Reaction[]; history: Change[] };
type Post = { id: string; content: string; reactions: Reaction[] };

const place = (channel: string) => `guilds/1/channels/${channel}/messages`;
const detail = (demo: Demo, channel = minutes) =>
  read<Detail>(demo, `${place(channel)}/${demo.messageId}/reactions`);
const run = (demo: Demo, action: string, channel: string, id: string) =>
  inBot(demo, "node", "tools/reactions.integration.ts", action, channel, id);
const short = (rows: Change[]) =>
  rows.map((r) => [r.action, r.source, r.emoji.name, r.user?.name ?? null]);

When(
  "「議事録」の投稿にリアクションの追加・取り消し・絵文字ごとの消去・全消去が届き、保存対象外と未保存の投稿にも届く",
  ({ demo }) => {
    demo.messageId = "9601";
    run(demo, "live", minutes, demo.messageId);
  },
);
Then(
  "現在のリアクションは残った分だけが読め、付け外しは古い順にすべて履歴に残る",
  async ({ demo }) => {
    const { reactions, history } = await detail(demo);
    expect(reactions).toMatchObject([
      { emoji: { id: null, name: "👍" }, count: 1, users: [{ id: "511", name: "葵" }] },
    ]);
    expect(short(history)).toEqual([
      ["add", "live", "🎉", "透"],
      ["remove", "live", "🎉", "透"],
      ["add", "live", "👍", "葵"],
      ["add", "live", "👍", "透"],
      ["remove", "live", "👍", "透"],
      ["add", "live", "party", "葵"],
      ["remove", "live", "party", "葵"],
    ]);
    for (const { at } of history) expect(Number.isNaN(Date.parse(at))).toBe(false);
    const posts = await read<Post[]>(demo, place(minutes));
    expect(posts.find((p) => p.id === demo.messageId)?.reactions).toEqual(reactions);
  },
);
Then("保存対象外と未保存の投稿のリアクションは記録されない", async ({ demo }) => {
  // A saved post in a place excluded afterwards takes no further changes.
  const before = (await detail(demo)).history.length;
  const rule = await request(demo, "PUT", `guilds/1/channels/${minutes}/rule`, { rule: "exclude" });
  expect(rule.status).toBe(200);
  run(demo, "thumbs", minutes, demo.messageId ?? "");
  expect((await detail(demo)).history).toHaveLength(before);
  expect(
    query(demo, "select count(*) from reaction_events where message_id in ('9602','9603')"),
  ).toBe("0");
});

const newest = async (demo: Demo) => {
  const posts = await read<Post[]>(demo, place(minutes));
  const post = posts.find((p) => p.content === "展示会の準備メモ（12）");
  if (!post) throw Error("合成の投稿がありません");
  demo.messageId = post.id;
  return post;
};
const expected = [
  {
    emoji: { id: null, name: "👍", image: false },
    count: 2,
    users: [
      { id: "501", name: "三浦 透" },
      { id: "502", name: "佐々木 凛" },
    ],
  },
  { emoji: { id: "1900", name: "casru", image: true }, count: 1, users: [{ id: "501" }] },
];

When("「議事録」の過去の投稿を手動取得する", async ({ demo }) => {
  await fetchHistory(demo, minutes, null);
});
Then("リアクションの件数と付けた人と独自の絵文字の画像が保存される", async ({ demo }) => {
  expect((await newest(demo)).reactions).toMatchObject(expected);
  expect(short((await detail(demo)).history)).toEqual([
    ["add", "sync", "👍", "三浦 透"],
    ["add", "sync", "👍", "佐々木 凛"],
    ["add", "sync", "casru", "三浦 透"],
  ]);
  await expect.poll(async () => (await request(demo, "GET", "emojis/1900")).status).toBe(200);
  const image = await request(demo, "GET", "emojis/1900");
  expect(image.headers.get("content-type")).toBe("image/png");
});
When(
  "保存済みの投稿に通知でリアクションを足してから、同じ範囲を手動取得し直す",
  async ({ demo }) => {
    run(demo, "add", minutes, demo.messageId ?? "");
    run(demo, "thumbs", minutes, demo.messageId ?? "");
    const job = await fetchHistory(demo, minutes, null);
    expect(job.targets.map((t) => t.added)).toEqual(job.targets.map(() => 0));
  },
);
Then(
  "Discordにないリアクションだけが取り直しで外れたと記録され、残りは重複しない",
  async ({ demo }) => {
    const { reactions, history } = await detail(demo);
    expect(reactions).toMatchObject(expected);
    expect(reactions).toHaveLength(2);
    expect(short(history).slice(3)).toEqual([
      // 👍 stays while the one person Discord no longer lists goes.
      ["add", "live", "🎉", "葵"],
      ["add", "live", "👍", "透"],
      ["remove", "sync", "🎉", "葵"],
      ["remove", "sync", "👍", "透"],
    ]);
  },
);
When("付けた人の取得が残ったまま中断した依頼を再開する", async ({ demo }) => {
  const [jobId] = query(
    demo,
    "select id from backup_jobs order by requested_at desc limit 1",
  ).split("\n");
  // The state a stopped bot leaves behind: the pages are done, one user list is not.
  query(
    demo,
    `delete from reaction_users where message_id='${demo.messageId}' and emoji_key='👍';
     insert into reaction_sync (message_id, emoji_key) values ('${demo.messageId}','👍');
     update backup_job_targets set state='interrupted', reason='interrupted', page_end='end' where job_id='${jobId}'`,
  );
  demo.jobId = jobId ?? "";
  // Nothing reads the list until the administrator resumes.
  expect((await readJob(demo, demo.jobId)).state).toBe("interrupted");
  expect(query(demo, "select count(*) from reaction_sync")).toBe("1");
  const scanned = (await readJob(demo, demo.jobId)).targets.map((t) => t.scanned);
  expect((await request(demo, "POST", `backup-jobs/${jobId}/resume`)).status).toBe(202);
  await expect.poll(async () => (await readJob(demo, demo.jobId ?? "")).state).toBe("completed");
  expect((await readJob(demo, demo.jobId)).targets.map((t) => t.scanned)).toEqual(scanned);
});
Then("投稿を読み直さずに残りの付けた人を取って完了する", async ({ demo }) => {
  expect((await detail(demo)).reactions).toMatchObject(expected);
  expect(query(demo, "select count(*) from reaction_sync")).toBe("0");
});

When("本文の取得と付けた人の取得のそれぞれの最中にリアクションの通知が届く", ({ demo }) => {
  demo.messageId = "9604";
  run(demo, "race", chat, demo.messageId);
});
Then("途中で届いたリアクションが残る", async ({ demo }) => {
  const { reactions } = await detail(demo, chat);
  expect(reactions.map((r) => [r.emoji.name, r.count, r.users.map((u) => u.name)])).toEqual([
    ["🎉", 1, ["透"]],
    ["👍", 2, ["三浦 透", "葵"]],
  ]);
});

When("「議事録」の投稿に付いたリアクションを投稿ごと消去する", async ({ demo }) => {
  demo.messageId = "9605";
  run(demo, "add", minutes, "9606");
  run(demo, "add", minutes, demo.messageId);
  // This person reacted to the erased post only.
  run(demo, "thumbs", minutes, demo.messageId);
  expect((await detail(demo)).reactions).toHaveLength(2);
  expect((await request(demo, "DELETE", `${place(minutes)}/${demo.messageId}`)).status).toBe(200);
});
Then("リアクションの現状と履歴と付けた人の名前が保存先に残らない", async ({ demo }) => {
  const gone = await request(demo, "GET", `${place(minutes)}/${demo.messageId}/reactions`);
  expect(gone.status).toBe(404);
  // A saved post is not readable through another place.
  expect((await request(demo, "GET", `${place(chat)}/9606/reactions`)).status).toBe(404);
  const left = (id: string) =>
    query(
      demo,
      `select (select count(*) from message_reactions where message_id='${id}')
         + (select count(*) from reaction_users where message_id='${id}')
         + (select count(*) from reaction_events where message_id='${id}')
         + (select count(*) from reaction_sync where message_id='${id}')`,
    );
  expect(left("9605")).toBe("0");
  // The same person's reaction to another post, and so the name, stays.
  expect(left("9606")).not.toBe("0");
  expect(query(demo, "select count(*) from discord_users")).toBe("1");
});

const people = (demo: Demo, emoji: string) =>
  query(
    demo,
    `select count(*) from reaction_users where message_id='${demo.messageId}' and emoji_key='${emoji}'`,
  );
const removals = (demo: Demo) =>
  query(demo, "select count(*) from reaction_events where action='remove'");
// The bot is stopped so that only this worker takes the job. Run it in the API container.
const work = (demo: Demo, mode: string) =>
  demo.env.compose(
    "exec",
    "-T",
    "-e",
    "APP_ENV=verify",
    "api",
    "node",
    "tools/reactors.integration.ts",
    mode,
  );
async function queueNewest(demo: Demo) {
  const accepted = await request(demo, "POST", "backup-jobs", {
    requestId: randomUUID(),
    selection: [{ guildId: "1", nodeId: minutes }],
    limit: 1,
  });
  expect(accepted.status).toBe(202);
  return ((await accepted.json()) as { id: string }).id;
}

When("付けた人が100人を超える投稿の手動取得が、一覧の途中で中断する", async ({ demo }) => {
  demo.env.compose("stop", "bot");
  demo.jobId = await queueNewest(demo);
  work(demo, "cut");
});
Then("途中までの一覧は記録されず、外した記録もない", async ({ demo }) => {
  expect((await readJob(demo, demo.jobId ?? "")).state).toBe("interrupted");
  demo.messageId = query(demo, "select distinct message_id from message_reactions");
  expect(people(demo, "👍")).toBe("0");
  expect(removals(demo)).toBe("0");
});
When("中断した依頼を再開し、独自の絵文字の一覧はDiscordから消えている", async ({ demo }) => {
  expect((await request(demo, "POST", `backup-jobs/${demo.jobId}/resume`)).status).toBe(202);
  work(demo, "finish");
});
Then("全員が記録され、依頼は完了する", async ({ demo }) => {
  expect((await readJob(demo, demo.jobId ?? "")).state).toBe("completed");
  expect(people(demo, "👍")).toBe("130");
  expect(query(demo, "select count(*) from reaction_sync")).toBe("0");
});
When("同じ範囲を取り直すと、すべての一覧がDiscordから消えている", async ({ demo }) => {
  demo.jobId = await queueNewest(demo);
  work(demo, "gone");
});
Then("記録した人は残り、外した記録もない", async ({ demo }) => {
  expect((await readJob(demo, demo.jobId ?? "")).state).toBe("completed");
  expect(people(demo, "👍")).toBe("130");
  expect(removals(demo)).toBe("0");
});
When("同じ人が通常とスーパーの両方を付けて、片方を外す", ({ demo }) => {
  demo.env.compose("start", "bot");
  run(demo, "super", minutes, demo.messageId ?? "");
});
Then("もう片方を付けたまま残る", async ({ demo }) => {
  const { reactions } = await detail(demo);
  expect(reactions.find((r) => r.emoji.name === "✨")?.users).toEqual([{ id: "511", name: "葵" }]);
});

When("追加を観測できなかった人の取り外しの通知だけが届く", ({ demo }) => {
  demo.messageId = "9607";
  run(demo, "unseen", minutes, demo.messageId);
});
Then("付けたままの人のリアクションは件数とともに残る", async ({ demo }) => {
  const { reactions } = await detail(demo);
  expect(reactions.map((r) => [r.emoji.name, r.count, r.users.map((u) => u.name)])).toEqual([
    ["👍", 1, ["葵"]],
  ]);
});
When("ページを読んだ後で付いたスーパーリアクションがある投稿の、付けた人を取得する", ({ demo }) => {
  demo.messageId = "9608";
  run(demo, "late-super", minutes, demo.messageId);
});
Then("スーパーリアクションは外したと記録されない", async ({ demo }) => {
  const { reactions, history } = await detail(demo);
  expect(history.filter((c) => c.action === "remove")).toEqual([]);
  expect(reactions.map((r) => [r.emoji.name, r.count, r.users.map((u) => u.name)])).toEqual([
    ["✨", 2, ["葵", "透"]],
  ]);
});
When("同じ絵文字の画像の取得が重なり、後の取得が失敗する", ({ demo }) => {
  demo.env.compose("stop", "bot");
});
Then("保存済みになった画像の実体が残る", ({ demo }) => {
  work(demo, "emoji");
});
