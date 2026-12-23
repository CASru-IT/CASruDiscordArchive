import { expect } from "@playwright/test";
import {
  type Demo,
  fetchHistory,
  inBot,
  query,
  read,
  request,
  signIn,
  stopTransfer,
} from "../deployment.ts";
import { Given, Then, When } from "../fixtures.ts";

const minutes = "111";
const chat = "101";
type Post = { id: string; content: string };
const place = (channel: string) => `guilds/1/channels/${channel}/messages`;
const posts = (demo: Demo) => read<Post[]>(demo, place(minutes));
const target = (demo: Demo) => {
  if (!demo.messageId) throw Error("対象の投稿がありません");
  return demo.messageId;
};
const stored = (demo: Demo) =>
  inBot(demo, "node", "-p", "require('node:fs').readdirSync('/attachments').length");
const marked = (demo: Demo, name: string) =>
  inBot(demo, "node", "-p", `require('node:fs').existsSync('/tmp/transfer.${name}')`);

async function erase(demo: Demo, mode: "通常" | "本人依頼", channel = minutes) {
  const path = `${place(channel)}/${target(demo)}`;
  return mode === "通常" ? request(demo, "DELETE", path) : request(demo, "POST", `${path}/erasure`);
}
async function expectUnlisted(demo: Demo) {
  const path = `${place(minutes)}/${target(demo)}`;
  expect((await posts(demo)).map((p) => p.id)).not.toContain(demo.messageId);
  expect((await request(demo, "GET", path)).status).toBe(404);
}
async function expectHidden(demo: Demo, file: string) {
  const path = `${place(minutes)}/${target(demo)}`;
  await expectUnlisted(demo);
  expect((await request(demo, "GET", `${path}/attachments/${file}`)).status).toBe(404);
}

Given("管理者がログインし、サーバー「CASる」の保存を有効にしている", async ({ demo }) => {
  await signIn(demo);
  expect((await request(demo, "PUT", "guilds/1", { enabled: true })).status).toBe(200);
});
Given("「運営」を除外し、「議事録」だけを例外として保存する", async ({ demo }) => {
  for (const [node, rule] of [
    ["110", "exclude"],
    [minutes, "include"],
  ] as const) {
    const response = await request(demo, "PUT", `guilds/1/channels/${node}/rule`, { rule });
    expect(response.status).toBe(200);
  }
});
Given("「議事録」の過去の投稿12件を手動取得で保存している", async ({ demo, archivedPosts }) => {
  await fetchHistory(demo, minutes, null);
  archivedPosts.push(...(await posts(demo)));
  expect(archivedPosts).toHaveLength(12);
  demo.messageId = archivedPosts[5]?.id ?? null;
});
When("管理者がそのうち1件を本人依頼で削除する", async ({ demo }) => {
  const response = await erase(demo, "本人依頼");
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ blocked: true, pending: 0 });
});
When("管理者がそのうち1件を通常削除する", async ({ demo }) => {
  const response = await erase(demo, "通常");
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ blocked: false, pending: 0 });
});
When("「議事録」をもう一度、全期間で手動取得する", async ({ demo }) => {
  await fetchHistory(demo, minutes, null);
});
// Reads hide a blocked post, so also look for content that was saved again.
function expectNoContent(demo: Demo) {
  const id = target(demo);
  expect(
    query(
      demo,
      `select (select count(*) from messages where id='${id}') + (select count(*) from message_revisions where message_id='${id}')`,
    ),
  ).toBe("0");
}
Then("消した投稿は一覧にも履歴にも現れず、本文も保存先に残らない", async ({ demo }) => {
  await expectUnlisted(demo);
  expectNoContent(demo);
});
Then("ほかの11件は変わらず読める", async ({ demo, archivedPosts }) => {
  expect(await posts(demo)).toEqual(archivedPosts.filter((p) => p.id !== demo.messageId));
});
Then("消した投稿を含む12件を読める", async ({ demo, archivedPosts }) => {
  expect(await posts(demo)).toEqual(archivedPosts);
});
When(
  "管理者がそのうち1件を「雑談」の投稿として本人依頼で削除しようとする",
  async ({ demo, exchange }) => {
    exchange.status = (await erase(demo, "本人依頼", chat)).status;
  },
);
Then("見つからないと応答し、12件とも変わらず読める", async ({ demo, exchange, archivedPosts }) => {
  expect(exchange.status).toBe(404);
  expect(await posts(demo)).toEqual(archivedPosts);
});

Given("「議事録」に届いた投稿の添付を転送している途中である", async ({ demo }) => {
  demo.messageId = "9302";
  demo.env.compose(
    ...["exec", "-d", "-e", "APP_ENV=verify", "bot"],
    ...["node", "tools/transfer.integration.ts", "hold", minutes, demo.messageId],
  );
  await expect.poll(() => marked(demo, "started")).toBe("true");
  expect((await posts(demo)).map((p) => p.id)).toEqual([demo.messageId]);
  expect(stored(demo)).toBe("1");
});
When("管理者がその投稿を本人依頼で削除した後に、転送が終わる", async ({ demo }) => {
  expect((await erase(demo, "本人依頼")).status).toBe(200);
  expect(marked(demo, "finished")).toBe("false");
  inBot(demo, "node", "-e", "require('node:fs').writeFileSync('/tmp/transfer.release','')");
  await expect.poll(() => marked(demo, "finished")).toBe("true");
});
When("同じ投稿の新着、編集、手動取得の結果が遅れて届く", async ({ demo }) => {
  const results = inBot(
    demo,
    ...["node", "tools/transfer.integration.ts", "replay", minutes, target(demo)],
  );
  expect(results).toBe("blocked,blocked,blocked");
});
Then("投稿も添付も開けず、本文も添付の本体も保存先に残らない", async ({ demo }) => {
  await expectHidden(demo, "11");
  expectNoContent(demo);
  expect(stored(demo)).toBe("0");
});
When("転送が途切れた後に、管理者がその投稿を本人依頼で削除する", async ({ demo }) => {
  stopTransfer(demo);
  expect((await erase(demo, "本人依頼")).status).toBe(200);
});
Then("投稿も添付も開けず、未完了の消去が1件と分かる", async ({ demo, archivedPosts }) => {
  await expectHidden(demo, archivedPosts.length ? target(demo) : "11");
  expect(await read(demo, "attachment-cleanup")).toEqual({ pending: 1 });
  expect(stored(demo)).toBe("1");
});
When("Botを再起動する", ({ demo }) => {
  demo.env.compose("restart", "--timeout", "3", "bot");
  demo.env.compose("up", "--no-deps", "--no-build", "--wait", "--wait-timeout", "210", "bot");
});
Then("添付の本体が保存先から消え、未完了の消去はなくなる", async ({ demo }) => {
  // The API retries due removals every 30 seconds.
  await expect.poll(() => read(demo, "attachment-cleanup")).toEqual({ pending: 0 });
  expect(stored(demo)).toBe("0");
});

async function capture(demo: Demo) {
  inBot(demo, "node", "tools/transfer.integration.ts", "capture", minutes, target(demo));
  expect((await posts(demo)).map((p) => p.id)).toEqual([demo.messageId]);
  const path = `${place(minutes)}/${target(demo)}/attachments/11`;
  const file = await request(demo, "GET", path);
  expect(file.status).toBe(200);
  expect(await file.text()).toBe("AB");
  expect(stored(demo)).toBe("1");
}
Given("「議事録」の添付のある投稿を手動取得で保存している", async ({ demo }) => {
  demo.messageId = "9302";
  await capture(demo);
});
When("管理者がその投稿を通常削除する", async ({ demo }) => {
  const response = await erase(demo, "通常");
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ blocked: false, pending: 0 });
});
When("同じ投稿をもう一度、手動取得で保存する", ({ demo }) => capture(demo));
Then("投稿も添付も再び開ける", async ({ demo }) => {
  const path = `${place(minutes)}/${target(demo)}`;
  expect((await request(demo, "GET", path)).status).toBe(200);
  expect((await request(demo, "GET", `${path}/attachments/11`)).status).toBe(200);
});
Given("「議事録」に添付のある投稿が保存されている", async ({ demo, archivedPosts }) => {
  expect((await request(demo, "POST", `guilds/1/channels/${minutes}/simulate`)).status).toBe(200);
  archivedPosts.push(...(await posts(demo)));
  expect(archivedPosts).toHaveLength(1);
  demo.messageId = archivedPosts[0]?.id ?? null;
  const path = `${place(minutes)}/${target(demo)}/attachments/${target(demo)}`;
  const file = await request(demo, "GET", path);
  expect(file.status).toBe(200);
  expect(await file.text()).toContain("展示会の準備");
});
const permit = (demo: Demo, mode: string) =>
  demo.env.compose("exec", "-T", "-u", "root", "bot", "chmod", mode, "/attachments");
Given("添付の保存先に一時的に書き込めない", ({ demo }) => {
  permit(demo, "555");
});
When("管理者がその投稿を本人依頼で削除する", async ({ demo }) => {
  const response = await erase(demo, "本人依頼");
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ blocked: true, pending: 1 });
});
When("保存先が復旧し、消去を再試行する時刻になる", ({ demo }) => {
  permit(demo, "755");
  query(demo, "UPDATE attachment_cleanup SET next_attempt=now()");
});

When("未保存の投稿への通常の本人依頼は見つからないと応答する", async ({ demo }) => {
  expect((await erase(demo, "本人依頼")).status).toBe(404);
  expect(query(demo, "select count(*) from blocked_messages")).toBe("0");
});
function restoreBan(demo: Demo, guildId: string, channelId: string) {
  const id = target(demo);
  // Only synthetic IDs enter the isolated process. The recovery command reads stdin.
  return runBan(demo, JSON.stringify({ guildId, channelId, id }));
}
function runBan(demo: Demo, input: string, env: "local" | "verify" = "verify") {
  return demo.env.compose(
    "exec",
    "-T",
    "-e",
    `APP_ENV=${env}`,
    "bot",
    "node",
    "-e",
    `
    const {spawnSync}=require("node:child_process");
    const r=spawnSync(process.execPath,["tools/restore-ban.ts"],{input:process.argv[1]});
    console.log(JSON.stringify({status:r.status,output:r.stdout.toString().trim(),error:r.stderr.toString().trim()}));
  `,
    input,
  );
}
When("復旧担当が台帳の同じ禁止を2回再適用する", ({ demo }) => {
  for (let i = 0; i < 2; i++) {
    const result = JSON.parse(restoreBan(demo, "1", minutes));
    expect(result).toEqual({ status: 0, output: "再取得禁止を確認しました", error: "" });
  }
  expect(query(demo, "select guild_id,message_id from blocked_messages")).toBe(`1|${target(demo)}`);
});
When("復旧担当がそのうち1件を別のサーバーまたはチャンネルとして再適用する", ({ demo }) => {
  for (const [guild, channel] of [
    ["1", chat],
    ["2", minutes],
    ["2", "211"],
  ] as const) {
    const result = JSON.parse(restoreBan(demo, guild, channel));
    expect(result).toEqual({
      status: 1,
      output: "",
      error: "再取得禁止を確認できません。復旧を中断してください",
    });
  }
  expect(query(demo, "select count(*) from blocked_messages")).toBe("0");
});
Then("12件の投稿は元のまま残る", async ({ demo, archivedPosts }) => {
  expect(await posts(demo)).toEqual(archivedPosts);
});
const refused = {
  status: 1,
  output: "",
  error: "再取得禁止を確認できません。復旧を中断してください",
};
When("復旧担当が不正な台帳を読み込む", ({ demo }) => {
  for (const input of [
    "",
    "{",
    "{}",
    '{"guildId":"1","channelId":"111","id":"abc"}',
    '{"guildId":"abc","channelId":"111","id":"999"}',
    '{"guildId":"1","channelId":"0","id":"999"}',
    '{"guildId":"1","channelId":"111","id":123}',
  ]) {
    expect(JSON.parse(runBan(demo, input))).toEqual(refused);
  }
});
Then("復旧した全版と添付の本体を消去している", async ({ demo }) => {
  await expectHidden(demo, target(demo));
  expectNoContent(demo);
  expect(stored(demo)).toBe("0");
  expect(query(demo, "select count(*) from attachments")).toBe("0");
});
Given("対象には初版と編集後の2版が残っている", ({ demo }) => {
  expect(
    query(demo, `select count(*) from message_revisions where message_id='${target(demo)}'`),
  ).toBe("2");
});
When("復旧担当が台帳の禁止を再適用しても未完了で停止する", ({ demo }) => {
  expect(JSON.parse(restoreBan(demo, "1", minutes))).toEqual(refused);
});
Then("再実行しても全体の消去待ちが1件残り、禁止済みでも停止する", async ({ demo }) => {
  expect(JSON.parse(restoreBan(demo, "1", minutes))).toEqual(refused);
  expect(query(demo, "select guild_id,message_id from blocked_messages")).toBe(`1|${target(demo)}`);
  await expectHidden(demo, target(demo));
  expect(await read(demo, "attachment-cleanup")).toEqual({ pending: 1 });
  expect(stored(demo)).toBe("1");
});
When("管理APIを停止して保存先を復旧し、転送中の印を残して再試行時刻にする", ({ demo }) => {
  demo.env.compose("stop", "api");
  permit(demo, "755");
  expect(
    query(demo, "update attachment_cleanup set writing=true,next_attempt=now() returning writing"),
  ).toContain("t");
  expect(stored(demo)).toBe("1");
});
Then("復旧コマンドで消去待ちと添付本体がなくなる", ({ demo }) => {
  expect(query(demo, "select count(*) from attachment_cleanup")).toBe("0");
  expect(stored(demo)).toBe("0");
});
When("禁止済みのIDを別サーバーとして登録し直せない", ({ demo }) => {
  expect(JSON.parse(restoreBan(demo, "2", "211"))).toEqual(refused);
  expect(query(demo, "select guild_id,message_id from blocked_messages")).toBe(`1|${target(demo)}`);
});
When("通常環境で正しい台帳を指定しても拒否される", ({ demo }) => {
  const entry = JSON.stringify({ guildId: "1", channelId: minutes, id: target(demo) });
  expect(JSON.parse(runBan(demo, entry, "local"))).toEqual(refused);
});
