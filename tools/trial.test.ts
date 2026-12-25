import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { chooseGuild, forget, prepare, TokenRejected } from "./trial.ts";

const trial = { id: "100", name: "合成の試験サーバー" };
const other = { id: "200", name: "合成の別サーバー" };
let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "casru-trial-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const dirs = () => ({ store: join(root, "store"), runtime: join(root, "runtime") });
const read = (dir: "store" | "runtime", name: string) =>
  readFileSync(join(dirs()[dir], name), "utf8");

it("接続先は指定、前回の選択、唯一の参加先の順に決め、決められなければ選ばせる", () => {
  expect(chooseGuild([trial, other], "200", "100")).toEqual(other);
  expect(chooseGuild([trial, other], undefined, "100")).toEqual(trial);
  expect(chooseGuild([trial], undefined, undefined)).toEqual(trial);
  expect(() => chooseGuild([trial, other], undefined, undefined)).toThrow("200");
  expect(() => chooseGuild([trial], "999", undefined)).toThrow("999");
  expect(() => chooseGuild([], undefined, undefined)).toThrow("参加");
});

it("トークンは一度だけ尋ね、再起動で写しが消えても同じ値とパスワードを渡し直す", async () => {
  let asked = 0;
  const input = {
    ...dirs(),
    ask: async () => {
      asked++;
      return "synthetic-token";
    },
    guilds: async () => [trial],
  };
  await prepare(input);
  const password = read("runtime", "db_password");
  rmSync(input.runtime, { recursive: true });
  expect((await prepare(input)).guild).toEqual(trial);
  expect(asked).toBe(1);
  expect(read("runtime", "discord_token")).toBe("synthetic-token");
  expect(read("runtime", "db_password")).toBe(password);
  expect(read("runtime", "admin_password")).not.toBe(password);
});

it("拒否されたトークンは残さず、次の実行で尋ね直せる", async () => {
  const input = {
    ...dirs(),
    ask: async () => "synthetic-token",
    guilds: async (): Promise<never> => {
      throw new TokenRejected();
    },
  };
  await expect(prepare(input)).rejects.toThrow(TokenRejected);
  expect(existsSync(join(input.store, "discord_token"))).toBe(false);
  await prepare({ ...input, guilds: async () => [trial] });
  writeFileSync(join(input.store, "discord_token"), "revoked");
  await expect(prepare(input)).rejects.toThrow(TokenRejected);
  expect(existsSync(join(input.store, "discord_token"))).toBe(false);
});

it("一時的な失敗では保存したトークンを消さない", async () => {
  const input = { ...dirs(), ask: async () => "synthetic-token", guilds: async () => [trial] };
  await prepare(input);
  await expect(
    prepare({
      ...input,
      guilds: async () => {
        throw Error("合成の通信失敗");
      },
    }),
  ).rejects.toThrow("通信失敗");
  expect(read("store", "discord_token")).toBe("synthetic-token");
});

it("保存の取り消しではトークンと写しを消し、データベースのパスワードは残す", async () => {
  const input = { ...dirs(), ask: async () => "synthetic-token", guilds: async () => [trial] };
  await prepare(input);
  forget(input.store, input.runtime);
  expect(existsSync(join(input.store, "discord_token"))).toBe(false);
  expect(existsSync(join(input.runtime, "discord_token"))).toBe(false);
  expect(existsSync(join(input.store, "db_password"))).toBe(true);
});
