// Connects the bot to a real test server. The token is typed once and never leaves this machine.
import { execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

export type Guild = { id: string; name: string };
export class TokenRejected extends Error {
  constructor() {
    super("Discordがトークンを受け付けません。実行し直して入力してください");
  }
}

export function chooseGuild(guilds: Guild[], wanted?: string, saved?: string): Guild {
  const list = guilds.map((g) => `\n  ${g.id}  ${g.name}`).join("");
  if (!guilds.length) throw Error("Botがどのサーバーにも参加していません");
  if (wanted) {
    const found = guilds.find((g) => g.id === wanted);
    if (found) return found;
    throw Error(`Botはサーバー ${wanted} に参加していません${list}`);
  }
  // Never move to another server on its own once one was chosen.
  const found = saved
    ? guilds.find((g) => g.id === saved)
    : guilds.length === 1
      ? guilds[0]
      : undefined;
  if (found) return found;
  throw Error(`接続先のサーバーIDを指定してください: pnpm trial:up <ID>${list}`);
}

// Readable inside the containers, which run as other users. The directory keeps others out.
function put(file: string, value: string, mode = 0o600) {
  rmSync(file, { force: true });
  writeFileSync(file, value, { flag: "wx", mode });
}
const saved = (file: string) => (existsSync(file) ? readFileSync(file, "utf8") : undefined);
// An existing directory keeps its old mode unless it is set again.
function closed(dir: string) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
}

type Input = {
  store: string;
  runtime: string;
  wanted?: string | undefined;
  ask: () => Promise<string>;
  guilds: (token: string) => Promise<Guild[]>;
};
export async function prepare({ store, runtime, wanted, ask, guilds }: Input) {
  closed(store);
  const tokenFile = resolve(store, "discord_token");
  const token = saved(tokenFile) ?? (await ask()).trim();
  if (!token) throw Error("トークンが入力されていません");
  // Anything else would end up, value and all, in the message of a failed request.
  if (!/^[\w.-]+$/.test(token))
    throw Error("トークンに使えない文字があります。入力し直してください");
  let joined: Guild[];
  try {
    joined = await guilds(token);
  } catch (error) {
    if (error instanceof TokenRejected) forget(store, runtime);
    throw error;
  }
  put(tokenFile, token);
  const guildFile = resolve(store, "guild");
  const guild = chooseGuild(joined, wanted, saved(guildFile));
  put(guildFile, guild.id);
  closed(runtime);
  put(resolve(runtime, "discord_token"), token, 0o444);
  // The database keeps its first password, so both passwords are stored and reused.
  for (const name of ["db_password", "admin_password"]) {
    const file = resolve(store, name);
    if (!existsSync(file)) put(file, randomBytes(32).toString("base64url"));
    put(resolve(runtime, name), readFileSync(file, "utf8"), 0o444);
  }
  return { guild, others: joined.filter((g) => g.id !== guild.id) };
}

// The files go first, so that a failure to stop never leaves them behind.
export function forget(store: string, runtime: string, stop?: () => void) {
  for (const dir of [store, runtime]) rmSync(resolve(dir, "discord_token"), { force: true });
  stop?.();
}

export const projectName = (root: string) =>
  `casru-${createHash("sha256").update(root).digest("hex").slice(0, 10)}-trial`;
const project = projectName(process.cwd());
const store = resolve(".local/trial");
// Memory backed where possible, so a restart leaves one copy of the token.
const runtime = existsSync("/dev/shm") ? `/dev/shm/${project}` : resolve(store, "runtime");

export async function joinedGuilds(
  token: string,
  request: (url: string, init: RequestInit) => Promise<Response> = fetch,
) {
  const response = await request("https://discord.com/api/v10/users/@me/guilds", {
    headers: { Authorization: `Bot ${token}` },
    redirect: "error",
    signal: AbortSignal.timeout(15000),
  });
  if (response.status === 401) throw new TokenRejected();
  if (!response.ok) throw Error(`Discordに確認できません (status ${response.status})`);
  return (await response.json()) as Guild[];
}

// Never echoes. A pipe is read whole, for use without a terminal.
async function askToken() {
  const { stdin, stdout } = process;
  if (!stdin.isTTY) {
    let text = "";
    for await (const chunk of stdin) text += chunk;
    return text;
  }
  stdout.write("Botのトークンを貼り付けてEnter(画面には出ません。次回からは不要): ");
  stdin.setRawMode(true);
  stdin.setEncoding("utf8");
  let text = "";
  try {
    for await (const chunk of stdin) {
      for (const char of String(chunk)) {
        if (char === "\r" || char === "\n") return text;
        if (char === "\u0003") throw Error("中止しました");
        text = char === "\u007f" || char === "\b" ? text.slice(0, -1) : text + char;
      }
    }
    return text;
  } finally {
    stdin.setRawMode(false);
    stdout.write("\n");
  }
}

export function composeCall(
  action: "build" | "up" | "down" | "address",
  name: string,
  secrets: string,
  guild: string,
) {
  const commands = {
    build: ["build", "search"],
    // Running containers keep the token they started with unless they are made again.
    up: ["up", "--no-build", "--force-recreate", "--wait", "--wait-timeout", "210"],
    // Keeps the data.
    down: ["down"],
    address: ["port", "web", "80"],
  };
  return {
    args: [
      "compose",
      "--env-file",
      "/dev/null",
      "-f",
      resolve("compose.yaml"),
      "-f",
      resolve("compose.discord.yaml"),
      "-p",
      name,
      ...commands[action],
    ],
    env: {
      LOCAL_IMAGE: `${name}:local`,
      SECRETS_DIR: secrets,
      DISCORD_GUILDS: guild,
      CAPACITY_LIMITS: process.env.CAPACITY_LIMITS || "80,90,95",
      OPENSEARCH_URL: "http://search:9200",
      BOT_NODE_OPTIONS: "",
      API_NODE_OPTIONS: "",
    },
  };
}
function compose(action: Parameters<typeof composeCall>[0], guild = "0") {
  const { args, env } = composeCall(action, project, runtime, guild);
  return execFileSync("docker", args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
    env: { ...process.env, ...env },
  }).trim();
}

export async function trialUp(wanted?: string) {
  const { guild, others } = await prepare({
    store,
    runtime,
    wanted,
    ask: askToken,
    guilds: (token) => joinedGuilds(token),
  }).catch((error) => {
    // A bot still running holds the rejected token.
    if (error instanceof TokenRejected) trialDown();
    throw error;
  });
  console.log(`接続先: ${guild.name} (${guild.id})`);
  if (others.length)
    console.warn(
      `Botはほかに${others.length}件のサーバーに参加しています。保存はしませんが通知は届きます。試験専用のBotは試験サーバーだけに参加させてください`,
    );
  for (const [target, tag] of [
    ["local", `${project}:local`],
    ["web", `${project}:local-web`],
  ] as const)
    execFileSync("docker", ["build", "--target", target, "--tag", tag, process.cwd()], {
      stdio: "inherit",
    });
  compose("build", guild.id);
  compose("up", guild.id);
  console.log("Web", `http://${compose("address", guild.id)}`);
  console.log("管理用パスワードのファイル", resolve(store, "admin_password"));
}

export function trialDown() {
  mkdirSync(runtime, { recursive: true, mode: 0o700 });
  // Compose resolves the secret paths even to stop, and a restart may have removed the copies.
  compose("down");
}

export function trialForget() {
  forget(store, runtime, trialDown);
  console.log("保存したトークンを消しました。データは残ります");
}
