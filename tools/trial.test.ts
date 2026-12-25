import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import {
  chooseGuild,
  composeCall,
  forget,
  joinedGuilds,
  prepare,
  projectName,
  TokenRejected,
} from "./trial.ts";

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

it("前回の接続先に参加していなければ、別のサーバーに切り替えず指定を求める", () => {
  expect(() => chooseGuild([other], undefined, "100")).toThrow("200");
});

it("トークンとして使えない入力は保存も送信もせず、値を表示しない", async () => {
  let sent = 0;
  const input = {
    ...dirs(),
    ask: async () => "SECRET-VALUE\nsecond-line",
    guilds: async () => {
      sent++;
      return [trial];
    },
  };
  const error = await prepare(input).then(
    () => undefined,
    (thrown: Error) => thrown,
  );
  expect(error?.message).toBeDefined();
  expect(error?.message).not.toContain("SECRET-VALUE");
  expect(sent).toBe(0);
  expect(existsSync(join(input.store, "discord_token"))).toBe(false);
});

it("Discordの応答は401だけをトークンの拒否とし、ほかの失敗と区別する", async () => {
  const reply = (status: number, body: unknown = []) =>
    joinedGuilds("synthetic-token", async () => Response.json(body, { status }));
  await expect(reply(401)).rejects.toThrow(TokenRejected);
  for (const status of [403, 429, 500]) {
    await expect(reply(status)).rejects.toThrow(String(status));
    await expect(reply(status)).rejects.not.toThrow(TokenRejected);
  }
  await expect(reply(200, [trial])).resolves.toEqual([trial]);
});

it("拒否されたトークンは作業用の写しも残さない", async () => {
  const input = { ...dirs(), ask: async () => "synthetic-token", guilds: async () => [trial] };
  await prepare(input);
  await expect(
    prepare({
      ...input,
      guilds: async (): Promise<never> => {
        throw new TokenRejected();
      },
    }),
  ).rejects.toThrow(TokenRejected);
  expect(existsSync(join(input.runtime, "discord_token"))).toBe(false);
});

it("停止に失敗してもトークンを消し、失敗は呼び出し元に伝える", async () => {
  const input = { ...dirs(), ask: async () => "synthetic-token", guilds: async () => [trial] };
  await prepare(input);
  expect(() =>
    forget(input.store, input.runtime, () => {
      throw Error("合成の停止失敗");
    }),
  ).toThrow("停止失敗");
  expect(existsSync(join(input.store, "discord_token"))).toBe(false);
  expect(existsSync(join(input.runtime, "discord_token"))).toBe(false);
});

it("保存先は本人だけが読め、既にある写しの置き場所も閉じ直す", async () => {
  const input = { ...dirs(), ask: async () => "synthetic-token", guilds: async () => [trial] };
  mkdirSync(input.runtime, { mode: 0o755, recursive: true });
  chmodSync(input.runtime, 0o755);
  await prepare(input);
  const mode = (...path: string[]) => statSync(join(...path)).mode & 0o777;
  expect(mode(input.store)).toBe(0o700);
  expect(mode(input.runtime)).toBe(0o700);
  expect(mode(input.store, "discord_token")).toBe(0o600);
});

it("通常の開発環境と別のプロジェクトで、選んだサーバーだけを許可し、起動中なら作り直す", () => {
  const project = projectName("/synthetic/workspace");
  expect(project).toMatch(/^casru-[a-f0-9]{10}-trial$/);
  const up = composeCall("up", project, "/runtime", "100");
  expect(up.env).toMatchObject({ DISCORD_GUILDS: "100", SECRETS_DIR: "/runtime" });
  expect(up.args).toContain("--force-recreate");
  expect(up.args).toContain(project);
  expect(composeCall("down", project, "/runtime", "100").args).not.toContain("--volumes");
});
