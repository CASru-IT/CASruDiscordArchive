import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";

export async function verifyAuth(url: string, passwordFile: string, expire: () => void) {
  const password = readFileSync(passwordFile, "utf8").trim();
  const login = (value: string, origin = url) =>
    fetch(`${url}/api/session`, {
      method: "POST",
      headers: { origin, "x-casru": "1", "content-type": "application/json" },
      body: JSON.stringify({ password: value }),
    });
  const list = async (cookie: string) =>
    (await fetch(`${url}/api/guilds`, { headers: { cookie } })).status;
  async function signIn() {
    const response = await login(password);
    assert.equal(response.status, 200);
    const cookie = response.headers.get("set-cookie");
    assert.ok(cookie && cookie.includes("HttpOnly") && cookie.includes("SameSite=Strict"));
    const pair = cookie.split(";")[0];
    assert.ok(pair && (await list(pair)) === 200);
    return pair;
  }
  assert.equal(await list(""), 401);
  assert.equal((await login("wrong")).status, 401);
  assert.equal((await login(password, "http://localhost:1")).status, 403);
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
  const response = await fetch(`${url}/api/session`, {
    method: "DELETE",
    headers: { origin: url, "x-casru": "1", cookie: second },
  });
  assert.equal(response.status, 200);
  assert.equal(await list(second), 401);
}
