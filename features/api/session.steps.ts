import { createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { expect } from "@playwright/test";
import { login } from "../../tools/auth.integration.ts";
import { type Demo, query, request, signIn } from "../deployment.ts";
import { Given, Then, When } from "../server-fixtures.ts";

function guilds(demo: Demo, cookie = demo.cookie) {
  if (!cookie) throw Error("先にログインしてください");
  return request({ ...demo, cookie }, "GET", "guilds");
}
async function expectReadable(demo: Demo, cookie?: string) {
  const response = await guilds(demo, cookie);
  expect(response.status).toBe(200);
  expect(await response.json()).toHaveLength(4);
}
async function expectRefused(demo: Demo, cookie?: string) {
  const response = await guilds(demo, cookie);
  expect(response.status).toBe(401);
  expect(await response.json()).toEqual({ ok: false });
}

When("誤ったパスワードで8回続けてログインを試す", async ({ loginServer, counts }) => {
  for (let i = 0; i < 8; i++) counts.push((await login(loginServer.url, "wrong")).status);
});
Then("8回とも、パスワードが違うと応答する", ({ counts }) => {
  expect(counts).toEqual(Array(8).fill(401));
});
When("続けて正しいパスワードでログインを試す", async ({ loginServer, exchange }) => {
  exchange.reply = await login(loginServer.url, loginServer.value);
});
Then("ログインを拒否し、1分以内に再び試せると示す", ({ exchange }) => {
  expect(exchange.reply?.status).toBe(429);
  expect(exchange.reply?.headers.get("set-cookie")).toBeNull();
  const seconds = Number(exchange.reply?.headers.get("retry-after"));
  expect(seconds).toBeGreaterThan(0);
  expect(seconds).toBeLessThanOrEqual(60);
});

Given("管理者がログインし、サーバー一覧を読める", async ({ demo }) => {
  await signIn(demo);
  await expectReadable(demo);
});
When("セッションの期限が切れる", ({ demo }) => {
  query(demo, "update admin_sessions set expires_at=now()-interval '1 second'");
});
Then("サーバー一覧を返さず、ログインを求める", ({ demo }) => expectRefused(demo));

Given("管理者が2つの端末でログインし、どちらもサーバー一覧を読める", async ({ demo, exchange }) => {
  await signIn(demo);
  exchange.other = demo.cookie;
  await signIn(demo);
  expect(demo.cookie).not.toBe(exchange.other);
  for (const cookie of [demo.cookie, exchange.other]) await expectReadable(demo, cookie);
});
When("片方の端末でログアウトする", async ({ demo }) => {
  expect((await request(demo, "DELETE", "session")).status).toBe(200);
});
Then("ログアウトした端末のセッションにはサーバー一覧を返さず、ログインを求める", ({ demo }) =>
  expectRefused(demo),
);
Then("もう片方の端末では引き続きサーバー一覧を読める", ({ demo, exchange }) =>
  expectReadable(demo, exchange.other),
);
Then(
  "現在のパスワードを確認して変更し、両端末を失効させ、再起動後も新しいパスワードだけを受け付ける",
  async ({ demo, exchange }) => {
    const current = readFileSync(demo.env.adminSecret, "utf8").trim();
    const next = "synthetic-next-password-2026";
    const change = (password: string) =>
      request(demo, "POST", "credentials/password", { password, value: next, revision: 0 });
    expect((await change("incorrect")).status).toBe(422);
    await expectReadable(demo);
    expect((await change(current)).status).toBe(200);
    await expectRefused(demo);
    await expectRefused(demo, exchange.other);
    demo.env.compose("restart", "api");
    demo.env.compose("up", "--wait", "--no-deps", "api");
    expect((await login(demo.url, current)).status).toBe(401);
    expect((await login(demo.url, next)).status).toBe(200);
    const token = "probe." + randomBytes(32).toString("hex");
    const id =
      "probe:" +
      createHash("sha256")
        .update("/api/guilds:" + token)
        .digest("hex");
    query(demo, `insert into admin_sessions values ('${id}',now()+interval '30 seconds')`);
    const scoped = { ...demo, cookie: `casru_session_${new URL(demo.url).port}=${token}` };
    expect((await request(scoped, "GET", "credentials")).status).toBe(401);
    expect((await request(scoped, "PUT", "guilds/1", { enabled: true })).status).toBe(401);
    await expectReadable(scoped);
    await expectRefused(scoped);
  },
);
