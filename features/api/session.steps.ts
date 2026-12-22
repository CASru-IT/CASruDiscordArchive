import { readFileSync } from "node:fs";
import { expect } from "@playwright/test";
import { login } from "../../tools/auth.integration.ts";
import { type Demo, query, request, signIn } from "../deployment.ts";
import { Given, Then, When } from "../fixtures.ts";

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

When("誤ったパスワードで8回続けてログインを試す", async ({ demo, counts }) => {
  for (let i = 0; i < 8; i++) counts.push((await login(demo.url, "wrong")).status);
});
Then("8回とも、パスワードが違うと応答する", ({ counts }) => {
  expect(counts).toEqual(Array(8).fill(401));
});
When("続けて正しいパスワードでログインを試す", async ({ demo, exchange }) => {
  exchange.reply = await login(demo.url, readFileSync(demo.env.adminSecret, "utf8").trim());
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
