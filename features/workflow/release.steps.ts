import { readdirSync, readFileSync } from "node:fs";
import { expect } from "@playwright/test";
import { parse } from "yaml";
import { Then } from "../fixtures.ts";

const sha = "a".repeat(40);
const tag = "v1.2.3";
const repository = "example/archive";
Then("配布用の書込権限はタグの検証に成功した後だけ使える", () => {
  const dir = ".github/workflows";
  const publishing = readdirSync(dir)
    .filter((f) => /\.ya?ml$/.test(f))
    .map((f) => parse(readFileSync(`${dir}/${f}`, "utf8")))
    .filter((w) =>
      [
        w.permissions,
        ...Object.values(w.jobs as Record<string, { permissions?: unknown }>).map(
          (j) => j.permissions,
        ),
      ].some((p) => p === "write-all" || p?.packages === "write" || p?.contents === "write"),
    );
  expect(publishing).toHaveLength(1);
  const workflow = publishing[0];
  expect(Object.keys(workflow.jobs).sort()).toEqual(["publish", "validation", "verify"]);
  expect(workflow.on).toEqual({ push: { tags: ["v*"] } });
  expect(workflow.permissions).toEqual({ contents: "read", actions: "read" });
  expect(workflow.jobs.verify.permissions).toBeUndefined();
  expect(workflow.jobs.verify["continue-on-error"]).toBeUndefined();
  expect(workflow.jobs.publish.permissions.contents).toBe("write");
  expect(workflow.concurrency).toEqual({ group: "archive-release", "cancel-in-progress": false });
  expect(
    workflow.jobs.verify.steps.find((step: { run?: string }) =>
      step.run?.includes("node tools/release.ts verify"),
    ),
  ).toEqual({ run: "node tools/release.ts verify", env: { GH_TOKEN: "${{ github.token }}" } });
  expect(workflow.jobs.verify.if).toContain("github.event.created");
  expect(workflow.jobs.verify.if).toContain("!github.event.deleted");
  expect(workflow.jobs.verify.permissions?.packages).not.toBe("write");
  expect(workflow.jobs.validation.needs).toBe("verify");
  expect(workflow.jobs.validation.uses).toBe("./.github/workflows/pr.yml");
  expect(workflow.jobs.publish.needs).toBe("validation");
  expect(workflow.jobs.publish.if).toBe("needs.validation.outputs.tested == github.sha");
  const check = parse(readFileSync(".github/workflows/pr.yml", "utf8"));
  expect(check.on.workflow_call.outputs.tested.value).toContain("jobs.pr-ci.outputs.tested");
  expect(check.jobs["pr-ci"].steps.find((s: { id?: string }) => s.id === "proof").if).toContain(
    '"all"',
  );
  expect(workflow.jobs.publish.permissions.packages).toBe("write");
  expect(
    workflow.jobs.verify.steps.some((s: any) => s.run?.includes("node tools/release.ts verify")),
  ).toBe(true);
  expect(
    workflow.jobs.publish.steps.some((s: any) => s.run?.includes("node tools/release.ts publish")),
  ).toBe(true);
});

Then("mainの同じコミットで全体検査に成功した未配布の版だけを許可する", async () => {
  const { gate } = await import("../../tools/release.ts");
  const { complete } = await import("../../tools/suite.ts");
  const jobs = [
    "check",
    "ui-1/3",
    "ui-2/3",
    "ui-3/3",
    "integration-1/2",
    "integration-2/2",
    "dev-verify",
  ]
    .map((s) => `validate (${s})`)

    .map((name) => ({ name, conclusion: "success" }));
  const input = { tag, sha, tagSha: sha, onMain: true, versions: [] as string[], tested: sha };
  expect(complete("all", jobs)).toBe(true);
  for (const job of jobs) {
    expect(
      complete(
        "all",
        jobs.filter((j) => j !== job),
      ),
    ).toBe(false);
    for (const conclusion of ["failure", "skipped", "cancelled"])
      expect(
        complete(
          "all",
          jobs.map((j) => (j === job ? { ...j, conclusion } : j)),
        ),
      ).toBe(false);
  }
  for (const valid of [tag, "v0.1.0", "v2.0.0-rc.1"])
    expect(() => gate({ ...input, tag: valid })).not.toThrow();
  for (const invalid of [
    "1.0.0",
    "v01.0.0",
    "v1.0",
    "v1.0.0-01",
    "v1.0.0-",
    "v1.0.0/..",
    "v1.0.0\n",
  ])
    expect(() => gate({ ...input, tag: invalid })).toThrow();
  for (const changes of [
    { onMain: false },
    { tagSha: "b".repeat(40) },
    { versions: [tag] },
    { jobs: jobs.slice(1) },
    { jobs: jobs.map((j) => ({ ...j, conclusion: "skipped" })) },
  ])
    expect(() => gate({ ...input, ...changes })).toThrow();
  for (const changes of [
    { head_sha: "b".repeat(40) },
    { event: "pull_request" },
    { status: "in_progress" },
    { head_branch: "dev" },
    { path: "other" },
    { conclusion: "failure" },
  ])
    expect(() => gate({ ...input, run: { ...run, ...changes } })).toThrow();
});

Then(
  "最終公開版との差分と移行の追記と互換条件を照合し、全イメージを検証してから公開する",
  async () => {
    const { images, manifest, services } = await import("../../tools/release.ts");
    const refs = Object.fromEntries(
      services.map((name, i) => [
        name,
        `ghcr.io/${repository}/${name}@sha256:${String(i + 1).repeat(64)}`,
      ]),
    );
    const input = {
      sha,
      tag,
      repository,
      migrations: [`0001.sql:${"a".repeat(64)}`],
      compatibility: { db: 1, attachments: 1, protocol: 1 },
    };
    const previous = manifest({ ...input, tag: "v1.2.2", sha: "b".repeat(40) }, refs);
    expect(images(["apps/web/src/a.ts"])).toEqual(["web"]);
    expect(images(["apps/bot/src/a.ts"])).toEqual(["bot"]);
    expect(images(["apps/api/src/a.ts"])).toEqual(["api"]);
    expect(images(["packages/db/src/index.ts"])).toEqual(services);
    expect(images(["unknown"])).toEqual(services);
    expect(images(["apps/web/src/a.ts", "apps/api/src/b.ts"]).sort()).toEqual(["api", "web"]);
    expect(images(["docs/INDEX.md", "apps/web/src/a.ts"])).toEqual(["web"]);
    for (const file of ["infra/migrations/0002.sql", "Dockerfile", "pnpm-lock.yaml"])
      expect(images([file])).toEqual(services);
    expect(images(["docs/a.md"])).toEqual([]);
    const seen: string[] = [];
    const build = async (name: string) => {
      seen.push(`build:${name}`);
      return `ghcr.io/${repository}/${name}@sha256:${"d".repeat(64)}`;
    };
    const verify = async (ref: string) => {
      seen.push(ref);
    };
    const { prepare } = await import("../../tools/release.ts");
    const result = await prepare(input, previous, ["apps/web/src/a.ts"], build, verify);
    expect(seen.filter((s) => s.startsWith("build:"))).toEqual(["build:web"]);
    expect(seen).toEqual(expect.arrayContaining(Object.values(result.images)));
    expect(result).toMatchObject({
      ...input,
      images: { bot: refs.bot, api: refs.api },
      migrationRequired: false,
    });
    expect(result.images.web).not.toBe(previous.images.web);
    for (const bot of [
      undefined,
      `evil/a@sha256:${"a".repeat(64)}`,
      refs.api,
      refs.bot?.slice(0, -1),
      "ghcr.io/example/archive/bot:latest",
    ])
      expect(() => manifest(input, { ...refs, bot })).toThrow();
    await expect(
      prepare(input, previous, [], build, async () => {
        throw Error("missing");
      }),
    ).rejects.toThrow();
    await expect(
      prepare(
        input,
        previous,
        ["apps/web/src/a.ts"],
        async () => {
          throw Error("build");
        },
        verify,
      ),
    ).rejects.toThrow();
    await expect(
      prepare(
        input,
        { ...previous, migrations: [`0001.sql:${"b".repeat(64)}`] },
        [],
        build,
        verify,
      ),
    ).rejects.toThrow();
    const next = { ...input, migrations: [...input.migrations, `0002.sql:${"f".repeat(64)}`] };
    const updated = await prepare(next, previous, ["infra/migrations/0002.sql"], build, verify);
    expect(updated.migrationRequired).toBe(true);
    for (const migrations of [[], next.migrations.toReversed()])
      await expect(
        prepare({ ...input, migrations }, previous, [], build, verify),
      ).rejects.toThrow();
    for (const field of ["db", "attachments", "protocol"])
      for (const value of [0, undefined, -1, 1.5])
        expect(() =>
          manifest({ ...input, compatibility: { ...input.compatibility, [field]: value } }, refs),
        ).toThrow();
    const { publish } = await import("../../tools/release.ts");
    const actions: string[] = [];
    const results: unknown[] = [];
    const last = { tag: previous.tag, sha: previous.sha, manifest: previous };
    const ports = {
      last: async () => last,
      diff: async (from: string, to: string) => {
        actions.push(from, to);
        return ["apps/web/src/a.ts"];
      },
      build,
      verify: async (ref: string) => {
        actions.push(ref);
      },
      record: async (output: unknown) => {
        results.push(output);
        actions.push("published");
      },
    };
    await publish(input, ports);
    expect(actions.slice(0, 2)).toEqual([previous.sha, sha]);
    expect(actions.slice(2, -1).sort()).toEqual(Object.values(result.images).sort());
    expect(actions.at(-1)).toEqual("published");
    expect(results).toEqual([result]);
    results.length = 0;
    actions.length = 0;
    const fail = async () => {
      throw Error("failure");
    };
    for (const changes of [
      { last: fail },
      { last: async () => ({ ...last, tag: "v1.0.0" }) },
      { last: async () => ({ ...last, sha }) },
      { verify: fail },
      { build: fail },
      { diff: fail },
    ]) {
      await expect(publish(input, { ...ports, ...changes })).rejects.toThrow();
      expect(actions).not.toContain("published");
      expect(results).toEqual([]);
    }
    await expect(publish(input, { ...ports, record: fail })).rejects.toThrow();
    seen.length = 0;
    let firstRecord: unknown;
    await publish(input, {
      ...ports,
      last: async () => undefined,
      diff: fail,
      record: async (output) => {
        firstRecord = output;
      },
    });
    expect(seen.filter((s) => s.startsWith("build:")).sort()).toEqual([
      "build:api",
      "build:bot",
      "build:web",
    ]);
    const first = await prepare(input, undefined, [], build, verify);
    expect(first.migrationRequired).toBe(true);
    expect(firstRecord).toEqual(first);
    expect(new Set(seen.filter((s) => s.startsWith("build:")))).toEqual(
      new Set(["build:web", "build:bot", "build:api"]),
    );
  },
);
