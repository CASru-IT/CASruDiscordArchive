import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { expect } from "@playwright/test";
import { login } from "../tools/auth.integration.ts";
import type { environment } from "../tools/environment.ts";

export type Demo = {
  env: ReturnType<typeof environment>;
  url: string;
  cookie?: string;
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
type Job = { id: string; state: string };
export async function fetchHistory(demo: Demo, channelId: string, limit: number | null) {
  const selection = [{ guildId: channelId[0], nodeId: channelId }];
  const response = await request(demo, "POST", "backup-jobs", {
    requestId: randomUUID(),
    selection,
    limit,
  });
  expect(response.status).toBe(202);
  const { id } = (await response.json()) as Job;
  await expect
    .poll(async () => (await read<Job[]>(demo, "backup-jobs")).find((j) => j.id === id)?.state, {
      timeout: 60000,
    })
    .toBe("completed");
}
