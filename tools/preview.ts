import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { command, environment, localAdminPassword, sessionId } from "./environment.ts";

const repository = "CASru-IT/CASruDiscordArchive";
const base = resolve(".local/previews");
function paths(id: string) {
  if (!/^pr-[a-f0-9]{16}$/.test(id)) throw Error("Invalid preview ID");
  return { tree: resolve(base, id), record: resolve(base, `${id}.json`) };
}
function checkHead(pr: string, sha: string) {
  const remote = command(
    "gh",
    "api",
    `repos/${repository}/pulls/${pr}`,
    "--jq",
    '[.head.repo.full_name,.base.ref,.head.sha,.state]|join(" ")',
  );
  if (remote !== [repository, "main", sha, "open"].join(" "))
    throw Error("確認済みのSHAと同一リポジトリの公開中PRが必要です");
}
export async function preview(pr?: string, sha?: string) {
  if (!pr || !sha || !/^\d+$/.test(pr) || !/^[0-9a-f]{40}$/.test(sha))
    throw Error("pnpm preview:pr <PR番号> <確認済みの40桁SHA>");
  checkHead(pr, sha);
  command("git", "fetch", "--no-tags", "origin", `refs/pull/${pr}/head`);
  if (command("git", "rev-parse", "FETCH_HEAD") !== sha) throw Error("PRが更新されました");
  mkdirSync(base, { recursive: true, mode: 0o700 });
  const id = sessionId("pr");
  const { tree, record } = paths(id);
  const env = environment(id);
  const info = { repository, pr, sha, id, fixture: "storage-v1", image: env.image };
  writeFileSync(record, JSON.stringify(info), { flag: "wx", mode: 0o600 });
  try {
    command("git", "worktree", "add", "--detach", tree, sha);
    env.build(tree);
    const url = await env.up();
    checkHead(pr, sha);
    writeFileSync(record, JSON.stringify({ ...info, url }));
    console.log(
      url,
      "管理用パスワード",
      localAdminPassword,
      sha,
      "終了コマンド",
      `pnpm preview:stop ${id}`,
    );
  } catch (error) {
    stopPreview(id);
    throw error;
  }
}
export function stopPreview(id?: string) {
  if (!id) throw Error("pnpm preview:stop <起動時に表示されたID>");
  const { tree, record } = paths(id);
  const session = JSON.parse(readFileSync(record, "utf8"));
  if (session.id !== id || session.repository !== repository) throw Error("対象を確認できません");
  environment(id).dispose();
  if (existsSync(tree)) {
    if (
      command("git", "-C", tree, "rev-parse", "HEAD") !== session.sha ||
      command("git", "-C", tree, "status", "--porcelain", "--ignored")
    )
      throw Error(`作業ツリーに変更があるため残しました。${tree}`);
    command("git", "worktree", "remove", tree);
  }
  unlinkSync(record);
}
