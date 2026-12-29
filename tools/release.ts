import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const services = ["bot", "api", "web"] as const;
export type Service = (typeof services)[number];
export type Input = {
  tag: string;
  sha: string;
  repository: string;
  migrations: string[];
  compatibility: { db: number; attachments: number; protocol: number };
};
export type Manifest = Input & { images: Record<Service, string>; migrationRequired: boolean };
type Run = {
  head_sha: string;
  head_branch: string;
  event: string;
  status: string;
  conclusion: string;
  path: string;
};
type Job = { name: string; conclusion: string };
function validTag(value: string) {
  const match =
    /^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)*))?(?:\+[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)*)?$/.exec(
      value,
    );
  return !!match && match[0] === value && !match[4]?.split(".").some((part) => /^0\d+$/.test(part));
}
export function gate({
  tag,
  sha,
  tagSha,
  onMain,
  versions,
  run,
  jobs,
}: {
  tag: string;
  sha: string;
  tagSha: string;
  onMain: boolean;
  versions: string[];
  run: Run;
  jobs: Job[];
}) {
  assert(validTag(tag) && !versions.includes(tag), "タグの形式または重複を確認してください");
  assert(
    /^[0-9a-f]{40}$/.test(sha) && sha === tagSha && onMain,
    "mainの対象コミットではありません",
  );
  assert(
    run.head_sha === sha &&
      run.event === "push" &&
      run.head_branch === "main" &&
      run.path === ".github/workflows/pr.yml" &&
      run.status === "completed" &&
      run.conclusion === "success",
    "同じコミットの全体検査に成功していません",
  );
  for (const name of [
    "pr-ci",
    ...[
      "check",
      "ui-1/3",
      "ui-2/3",
      "ui-3/3",
      "integration-1/2",
      "integration-2/2",
      "dev-verify",
    ].map((s) => `validate (${s})`),
  ]) {
    const matched = jobs.filter((j) => j.name === name);
    assert(
      matched.length === 1 && matched[0]?.conclusion === "success",
      "必須の検査が不足しています",
    );
  }
}
export function images(files: string[]): Service[] {
  const changed = new Set<Service>();
  for (const file of files) {
    if (file.startsWith("docs/") || file === "README.md") continue;
    const app = services.find((name) => file.startsWith(`apps/${name}/src/`));
    if (app) changed.add(app);
    else return [...services];
  }
  return services.filter((s) => changed.has(s));
}
export function validate(input: Input) {
  assert(typeof input.tag === "string" && validTag(input.tag) && /^[a-f0-9]{40}$/.test(input.sha));
  assert(/^[a-z0-9-]+\/[a-z0-9._-]+$/.test(input.repository));
  assert(Array.isArray(input.migrations) && input.migrations.length > 0);
  let last = "";
  for (const m of input.migrations) {
    assert(
      typeof m === "string" &&
        /^\d{4}(?:_[a-zA-Z0-9_]+)?\.sql:[0-9a-f]{64}$/.test(m) &&
        m.slice(0, 4) > last,
      "移行履歴が不正です",
    );
    last = m.slice(0, 4);
  }
  for (const key of ["db", "attachments", "protocol"] as const) {
    const n = input.compatibility[key];
    assert(Number.isSafeInteger(n) && n > 0, "互換条件が必要です");
  }
}
export function manifest(
  input: Input,
  refs: Record<string, unknown>,
  migrationRequired = true,
): Manifest {
  validate(input);
  for (const service of services) {
    const ref = refs[service];
    const prefix = `ghcr.io/${input.repository}/${service}@sha256:`;
    assert(
      typeof ref === "string" &&
        ref.startsWith(prefix) &&
        /^[a-f0-9]{64}$/.test(ref.slice(prefix.length)),
      "イメージの参照先を確認してください",
    );
  }
  assert.equal(typeof migrationRequired, "boolean");
  const { tag, sha, repository, migrations, compatibility } = input;
  return {
    tag,
    sha,
    repository,
    migrations,
    compatibility,
    images: { bot: refs.bot as string, api: refs.api as string, web: refs.web as string },
    migrationRequired,
  };
}
type Ports = {
  last: () => Promise<{ tag: string; sha: string; manifest: Manifest } | undefined>;
  diff: (from: string, to: string) => Promise<string[]>;
  build: (service: Service) => Promise<string>;
  verify: (ref: string) => Promise<void>;
  record: (value: Manifest) => Promise<void>;
};
export async function prepare(
  input: Input,
  previous: Manifest | undefined,
  files: string[],
  build: Ports["build"],
  verify: Ports["verify"],
) {
  validate(input);
  if (previous) {
    manifest(previous, previous.images, previous.migrationRequired);
    assert.equal(previous.repository, input.repository);
    assert.notEqual(input.tag, previous.tag);
    assert.deepEqual(
      input.migrations.slice(0, previous.migrations.length),
      previous.migrations,
      "過去の移行を変更できません",
    );
  }
  const changed = previous ? images(files) : services;
  const refs: Record<string, unknown> = {};
  for (const name of services)
    refs[name] = changed.includes(name) ? await build(name) : previous?.images[name];
  const output = manifest(
    input,
    refs,
    !previous || previous.migrations.length !== input.migrations.length,
  );
  for (const ref of Object.values(output.images)) await verify(ref);
  return output;
}
export async function publish(input: Input, ports: Ports) {
  const last = await ports.last();
  if (last) {
    assert.equal(last.manifest.tag, last.tag);
    assert.equal(last.manifest.sha, last.sha);
    validate(last.manifest);
  }
  const files = last ? await ports.diff(last.sha, input.sha) : [];
  const output = await prepare(input, last?.manifest, files, ports.build, ports.verify);
  await ports.record(output);
}

function run(bin: string, ...args: string[]) {
  return execFileSync(bin, args, { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 }).trim();
}
const git = (...args: string[]) => run("git", ...args);
const gh = (...args: string[]) => run("gh", ...args);
type Release = { tag_name: string; draft: boolean; published_at: string };
async function main() {
  const {
    GITHUB_REPOSITORY,
    GITHUB_SHA: sha,
    GITHUB_REF_NAME: tag,
    GITHUB_RUN_ID: id,
    GITHUB_RUN_ATTEMPT: attempt,
  } = process.env;
  assert(GITHUB_REPOSITORY && sha && tag && validTag(tag) && id && attempt);
  const repository = GITHUB_REPOSITORY.toLowerCase();
  const root = `repos/${GITHUB_REPOSITORY}`;
  const resolve = (name: string) => git("rev-parse", `refs/tags/${name}^{commit}`);
  const listing = (): Release[] =>
    JSON.parse(gh("api", "--paginate", "--slurp", `${root}/releases?per_page=100`)).flat();
  const releases = listing();
  const workflow = `${root}/actions/workflows/pr.yml/runs?event=push&branch=main&head_sha=${sha}`;
  const current = JSON.parse(gh("api", workflow)).workflow_runs[0];
  assert(current?.id && current?.run_attempt);
  const jobs = JSON.parse(
    gh(
      "api",
      `${root}/actions/runs/${current.id}/attempts/${current.run_attempt}/jobs?per_page=100`,
    ),
  ).jobs;
  gate({
    tag,
    sha,
    tagSha: resolve(tag),
    onMain: git("merge-base", sha, "origin/main") === sha,
    versions: releases.map((r) => r.tag_name),
    run: current,
    jobs,
  });
  if (process.argv[2] === "verify") return;
  assert(process.argv[2] === "publish" && git("rev-parse", "HEAD") === sha);
  const dir = mkdtempSync(join(tmpdir(), "archive-release-"));
  const entries = JSON.parse(readFileSync("infra/migrations/meta/_journal.json", "utf8"))
    .entries as { tag: string; when: number; breakpoints: boolean }[];
  const migrations = entries.map((entry) => {
    const file = `${entry.tag}.sql`;
    assert(/^\d{4}_[a-zA-Z0-9_]+\.sql$/.test(file));
    return `${file}:${createHash("sha256")
      .update(JSON.stringify(entry))
      .update(readFileSync(`infra/migrations/${file}`))
      .digest("hex")}`;
  });
  const compatibility = JSON.parse(readFileSync("infra/compatibility.json", "utf8"));
  const config = { tag, sha, repository, migrations, compatibility };
  await publish(config, {
    async last() {
      const last = releases
        .filter((r) => !r.draft && validTag(r.tag_name))
        .sort((a, b) => b.published_at.localeCompare(a.published_at))[0];
      if (!last) return;
      const prior = last.tag_name;
      const manifest = JSON.parse(
        gh("release", "download", prior, "-p", "manifest.json", "-O", "-"),
      );
      return { tag: prior, sha: resolve(prior), manifest };
    },
    async diff(from, to) {
      assert.equal(git("merge-base", from, to), from, "公開済みの履歴から前進していません");
      return execFileSync("git", ["diff", "--no-renames", "--name-only", "-z", from, to], {
        encoding: "utf8",
      })
        .split("\0")
        .filter(Boolean);
    },
    async build(name) {
      const image = `ghcr.io/${repository}/${name}`;
      const path = join(dir, `${name}.json`);
      execFileSync(
        "docker",
        [
          "buildx",
          "build",
          "--platform",
          "linux/amd64,linux/arm64",
          "--target",
          `${name}-release`,
          "--tag",
          `${image}:run-${id}-${attempt}`,
          "--label",
          `org.opencontainers.image.source=https://github.com/${GITHUB_REPOSITORY}`,
          "--metadata-file",
          path,
          "--push",
          ".",
        ],
        { stdio: "inherit" },
      );
      const digest = JSON.parse(readFileSync(path, "utf8"))["containerimage.digest"];
      return `${image}@${digest}`;
    },
    async verify(ref) {
      run("docker", "pull", ref);
    },
    async record(output) {
      const path = join(dir, "manifest.json");
      const searchImage = `ghcr.io/${repository}/search`;
      const metadata = join(dir, "search.json");
      execFileSync(
        "docker",
        [
          "buildx",
          "build",
          "--platform",
          "linux/amd64,linux/arm64",
          "--tag",
          `${searchImage}:run-${id}-${attempt}`,
          "--label",
          `org.opencontainers.image.source=https://github.com/${GITHUB_REPOSITORY}`,
          "--metadata-file",
          metadata,
          "--push",
          "infra/opensearch",
        ],
        { stdio: "inherit" },
      );
      const digest = JSON.parse(readFileSync(metadata, "utf8"))["containerimage.digest"];
      assert(/^sha256:[a-f0-9]{64}$/.test(digest));
      const search = `${searchImage}@${digest}`;
      run("docker", "pull", search);
      writeFileSync(path, `${JSON.stringify({ ...output, search }, null, 2)}\n`);
      writeFileSync(join(dir, "VERSION"), `${tag}\n`);
      const portable = join(dir, "compose.json");
      run("node", "tools/portable.ts", path, portable);
      run("docker", "compose", "-f", portable, "--profile", "setup", "config", "--quiet");
      const archive = join(dir, "casru-discord-archive.tar.gz");
      run(
        "tar",
        "-czf",
        archive,
        "install.sh",
        "compose.yaml",
        "compose.discord.yaml",
        "tools/deploy.ts",
        "tools/release.ts",
        "tools/archive-cli.ts",
        "tools/updater.ts",
        "tools/distribution.ts",
        "-C",
        dir,
        "VERSION",
      );
      const checksums = join(dir, "SHA256SUMS");
      writeFileSync(
        checksums,
        createHash("sha256").update(readFileSync(archive)).digest("hex") +
          "  casru-discord-archive.tar.gz\n",
      );
      assert(!listing().some((r) => r.tag_name === tag));
      assert.equal(JSON.parse(gh("api", `${root}/commits/${encodeURIComponent(tag)}`)).sha, sha);
      gh(
        "release",
        "create",
        tag,
        path,
        portable,
        archive,
        checksums,
        "--verify-tag",
        "--title",
        tag,
        "--notes",
        "Docker Compose では compose.json を取得して docker compose -f compose.json run --rm setup の後に docker compose -f compose.json up -d --wait web search を実行してください。Ubuntu の更新サービスを使う場合は casru-discord-archive.tar.gz と SHA256SUMS を取得して展開し、sudo bash install.sh を実行してください。",
        "--generate-notes",
        ...(tag.split("+")[0]?.includes("-") ? ["--prerelease"] : []),
      );
    },
  });
}
if (import.meta.main) await main();
