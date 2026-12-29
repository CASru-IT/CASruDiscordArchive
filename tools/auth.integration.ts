import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";

export function login(url: string, value: string, origin = url) {
  return fetch(`${url}/api/session`, {
    method: "POST",
    headers: { origin, "x-casru": "1", "content-type": "application/json" },
    body: JSON.stringify({ password: value }),
  });
}
export async function verifyAuth(url: string, passwordFile: string, expire: () => void) {
  const password = readFileSync(passwordFile, "utf8").trim();
  const list = async (cookie: string) =>
    (await fetch(`${url}/api/guilds`, { headers: { cookie } })).status;
  async function signIn() {
    const response = await login(url, password);
    assert.equal(response.status, 200);
    const cookie = response.headers.get("set-cookie");
    assert.ok(cookie && cookie.includes("HttpOnly") && cookie.includes("SameSite=Strict"));
    const pair = cookie.split(";")[0];
    assert.ok(pair && (await list(pair)) === 200);
    return pair;
  }
  assert.equal(await list(""), 401);
  assert.equal((await login(url, "wrong")).status, 401);
  assert.equal((await login(url, password, "http://localhost:1")).status, 403);
  const first = await signIn();
  expire();
  assert.equal(await list(first), 401);
  const second = await signIn();
  async function read(path: string, cookie = second) {
    return fetch(`${url}/api/guilds/9100/channels/${path}`, { headers: { cookie } });
  }
  const item = "9101/messages/9102";
  assert.equal((await read(item, "")).status, 401);
  assert.equal((await read("9110/messages/9102")).status, 404);
  assert.equal((await read("9101/messages/9119")).status, 404);
  const responseHistory = await read(item);
  assert.equal(responseHistory.status, 200);
  const versions = (await responseHistory.json()) as { current: boolean; content: string }[];
  assert.deepEqual(
    versions.map((v) => [v.current, v.content]),
    [
      [true, "新版"],
      [false, "中間"],
      [false, "本文"],
    ],
  );
  const download = `${url}/api/guilds/9210/channels/9211/messages/9212/attachments/44`;
  assert.equal((await fetch(download)).status, 401);
  const file = await fetch(download, { headers: { cookie: second } });
  assert.equal(file.status, 200);
  assert.ok(file.headers.get("content-disposition")?.startsWith("attachment;"));
  assert.equal(await file.text(), "hello");
  const policyUrl = `${url}/api/attachment-policy`;
  const change = async (value: unknown) =>
    fetch(policyUrl, {
      method: "PUT",
      headers: { origin: url, cookie: second, "x-casru": "1", "content-type": "application/json" },
      body: JSON.stringify(value),
    });
  assert.equal((await change({ maxBytes: -1, excludedExtensions: [] })).status, 400);
  assert.equal((await change({ maxBytes: 1000, excludedExtensions: ["EXE", "exe"] })).status, 200);
  assert.deepEqual(await (await fetch(policyUrl, { headers: { cookie: second } })).json(), {
    maxBytes: 1000,
    excludedExtensions: ["exe"],
  });
  const headers = { origin: url, cookie: second, "x-casru": "1" };
  const remove = `${url}/api/guilds/9210/channels/9211/messages/9212/erasure`;
  assert.equal((await fetch(remove, { method: "POST", headers: { "x-casru": "1" } })).status, 401);
  assert.equal((await fetch(remove, { method: "POST", headers: { cookie: second } })).status, 403);
  for (let i = 0; i < 2; i++) {
    const removed = await fetch(remove, {
      method: "POST",
      headers: { ...headers, "x-casru-execute": "1" },
    });
    assert.equal(removed.status, 200);
    assert.deepEqual(await removed.json(), { blocked: true, pending: 0 });
  }
  assert.equal((await fetch(download, { headers })).status, 404);
  const response = await fetch(`${url}/api/session`, {
    method: "DELETE",
    headers: { origin: url, "x-casru": "1", cookie: second },
  });
  assert.equal(response.status, 200);
  assert.equal(await list(second), 401);
}
