import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import type { JobProgress } from "@casru/backfill";
import { expect } from "@playwright/test";
import "../tools/connection.integration.ts";
import { login } from "../tools/auth.integration.ts";
import type { environment } from "../tools/environment.ts";

export type Demo = {
  env: ReturnType<typeof environment>;
  url: string;
  image: string;
  cookie?: string;
  jobId?: string;
  messageId?: string | null;
};

// Every environment is disposable and holds synthetic posts only.
export async function signIn(demo: Demo) {
  const response = await login(demo.url, readFileSync(demo.env.adminSecret, "utf8").trim());
  expect(response.status).toBe(200);
  const cookie = response.headers.get("set-cookie")?.split(";")[0];
  if (!cookie) throw Error("ログインのCookieがありません");
  demo.cookie = cookie;
}
export function request(demo: Demo, method: string, path: string, body?: unknown) {
  if (!demo.cookie) throw Error("先にログインしてください");
  return fetch(`${demo.url}/api/${path}`, {
    method,
    headers: {
      ...(path === "search" ? { "x-casru-content": "1" } : {}),
      ...((method === "DELETE" && path.includes("/messages/")) || path.endsWith("/erasure")
        ? { "x-casru-execute": "1" }
        : {}),
      cookie: demo.cookie,
      origin: demo.url,
      "x-casru": "1",
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}
export async function read<T>(demo: Demo, path: string): Promise<T> {
  const response = await request(demo, "GET", path);
  expect(response.status).toBe(200);
  return (await response.json()) as T;
}
export function query(demo: Demo, sql: string) {
  return demo.env.compose(
    ...["exec", "-T", "db", "psql", "-U", "archive", "-d", "archive"],
    ...["-At", "-v", "ON_ERROR_STOP=1", "-c", sql],
  );
}
export const inBot = (demo: Pick<Demo, "env">, ...args: string[]) =>
  demo.env.compose("exec", "-T", "-e", "APP_ENV=verify", "bot", ...args);
export function stopTransfer(demo: Pick<Demo, "env">) {
  const kill = "process.kill(Number(require('node:fs').readFileSync('/tmp/transfer.started')),9)";
  inBot(demo, "node", "-e", kill);
  demo.env.lost();
}
export async function requestHistory(demo: Demo, channels: string[], limit: number | null) {
  const selection = channels.map((nodeId) => ({ guildId: nodeId[0], nodeId }));
  const requestId = randomUUID();
  const body = { requestId, selection, limit };
  expect((await request(demo, "POST", "backup-jobs", body)).status).toBe(202);
  return requestId;
}
export async function readJob(demo: Demo, id: string) {
  const job = (await read<JobProgress[]>(demo, "backup-jobs")).find((j) => j.id === id);
  if (!job) throw Error("依頼が見つかりません");
  return job;
}
export async function finishedJob(demo: Demo, id: string) {
  await expect.poll(async () => (await readJob(demo, id)).state).not.toMatch(/queued|running/);
  return readJob(demo, id);
}
export async function fetchHistory(demo: Demo, channelId: string, limit: number | null) {
  const job = await finishedJob(demo, await requestHistory(demo, [channelId], limit));
  expect(job.state).toBe("completed");
  return job;
}
