import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect } from "@playwright/test";
import type { Manifest, Service } from "../../tools/release.ts";
import { Then } from "../fixtures.ts";

const repo = "example/archive";
const image = (s: Service, c: string) => `ghcr.io/${repo}/${s}@sha256:${c.repeat(64)}`;
const first = `0001.sql:${"1".repeat(64)}`;
const last = `0002.sql:${"2".repeat(64)}`;
function sample() {
  const current: Manifest = {
    repository: repo,
    tag: "v1.0.0",
    sha: "a".repeat(40),
    compatibility: { db: 1, attachments: 1, protocol: 1 },
    images: { bot: image("bot", "a"), api: image("api", "b"), web: image("web", "c") },
    migrations: [first],
    migrationRequired: false,
  };
  const target = structuredClone(current);
  target.tag = "v1.0.2";
  target.sha = "b".repeat(40);
  target.images.web = image("web", "d");
  const row = { hash: "d".repeat(64), when: 10 };
  return {
    current,
    target,
    active: { ...current.images },
    forward: true,
    minimum: 10,
    free: [20, 20, 20],
    project: "archive",
    now: 10,
    backup: {
      project: "archive",
      tag: current.tag,
      sha: current.sha,
      restorable: true,
      checkedAt: 5,
      expiresAt: 20,
    },
    db: [row],
    entries: [{ ...row, id: first }],
  };
}
function skipped() {
  const input = sample();
  input.target.images.api = image("api", "e");
  input.target.migrations.push(last);
  input.entries.push({ id: last, hash: "e".repeat(64), when: 20 });
  return input;
}
async function run(input: ReturnType<typeof sample>, ...fail: string[]) {
  const { deploy, notice } = await import("../../tools/deploy.ts");
  const calls: string[] = [];
  const step = (s: string) => {
    calls.push(s);
    if (
      fail.includes(s) ||
      (s === "read v1.0.0" && calls.length > 2 && fail.includes("rollback read"))
    )
      throw Error("非公開の合成投稿");
  };
  const outcome = await deploy(input, {
    prepare: () => step("pull"),
    read: async (v: Manifest) => step(`read ${v.tag}`),
    migrate: () => step("migrate"),
    apply: (v: Manifest, names: Service[]) => step(`apply ${v.tag} ${names.join(",")}`),
    check: (v: Manifest, count: number) => step(`check ${v.tag} ${count}`),
    save: (v: Manifest) => step(`save ${v.tag}`),
  });
  const message = notice(outcome);
  expect(message.code === 0).toBe(outcome === "updated");
  expect(message.text).not.toContain("非公開");
  expect(message.text.length).toBeGreaterThan(0);
  return { outcome, calls };
}
Then("同じ環境の更新中や前回の中断中は多重実行せず秘密や投稿を含めず異常終了する", async () => {
  expect(readdirSync(".").filter((f) => f === "deploy.sh")).toHaveLength(1);
  const dir = mkdtempSync(join(tmpdir(), "lock-"));
  try {
    const file = join(dir, "deploy.lock");
    const { withLock, notice } = await import("../../tools/deploy.ts");
    for (const outcome of ["rejected", "recovered", "updated", "stopped"] as const) {
      const report = await withLock(dir, async () => {
        expect(readdirSync(dir)).toEqual(["deploy.lock"]);
        const nested = await withLock(dir, async () => "updated");
        expect(nested.code).toBe(1);
        expect(nested.text).toContain("中断");
        return outcome;
      });
      expect(report).toEqual(notice(outcome));
      expect(readdirSync(dir)).toEqual(outcome === "stopped" ? ["deploy.lock"] : []);
    }
    expect(readFileSync(file, "utf8")).toBeTruthy();
    writeFileSync(file, "非公開の合成投稿");
    const r = spawnSync("./deploy.sh", ["v1.0.2"], {
      env: { PATH: process.env.PATH, DEPLOY_DIR: dir },
      encoding: "utf8",
    });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("中断");
    expect(r.stdout + r.stderr).not.toContain("非公開");
    expect(readFileSync(file, "utf8")).toBe("非公開の合成投稿");
  } finally {
    rmSync(dir, { recursive: true });
  }
});
Then("復元確認の欠落や期限切れや環境と版の相違、復元不可、容量不足では更新しない", async () => {
  for (const patch of [
    { checkedAt: 11 },
    { expiresAt: 10 },
    { project: "other" },
    { tag: "v0.1.0" },
    { sha: "b".repeat(40) },
    { restorable: false },
  ]) {
    const i = sample();
    Object.assign(i.backup, patch);
    expect(await run(i)).toEqual({ outcome: "rejected", calls: [] });
  }
  for (const patch of [
    { backup: null },
    { free: [100, 9, 100] },
    { free: [10, 10] },
    { minimum: 0 },
    { free: [NaN, 10, 10] },
  ]) {
    expect(await run(Object.assign(sample(), patch))).toEqual({ outcome: "rejected", calls: [] });
  }
});
Then(
  "未公開やタグの相違、Gitの非前進、稼働中の3ダイジェストや移行履歴の先頭や配布版のSQLと適用時刻の不一致では更新せず異常を通知する",
  async () => {
    const { published } = await import("../../tools/deploy.ts");
    const v = sample().target;
    const meta = { tag_name: v.tag, draft: false, published_at: "2026-01-01" };
    expect(published(v, repo, v.tag, v.sha, meta)).toEqual(v);
    for (const patch of [{ draft: true }, { published_at: null }, { tag_name: "other" }])
      expect(() => published(v, repo, v.tag, v.sha, { ...meta, ...patch })).toThrow();
    expect(() => published(v, repo, v.tag, "c".repeat(40), meta)).toThrow();
    expect(() => published(v, repo, "v1.0.1", v.sha, meta)).toThrow();
    expect(() => published(v, "other/archive", v.tag, v.sha, meta)).toThrow();
    for (const name of ["bot", "api", "web"] as const) {
      const i = sample();
      i.active[name] = image(name, "f");
      expect(await run(i)).toEqual({ outcome: "rejected", calls: [] });
    }
    const db = sample().db[0];
    if (!db) throw Error();
    for (const patch of [
      { forward: false },
      { db: [] },
      { db: [{ ...db, hash: "0".repeat(64) }] },
      { db: [{ ...db, when: 11 }] },
      { entries: [{ ...db, id: last }] },
      { entries: [] },
    ]) {
      expect(await run(Object.assign(sample(), patch))).toEqual({ outcome: "rejected", calls: [] });
    }
    const i = skipped();
    i.current.migrations[0] = last;
    expect(await run(i)).toEqual({ outcome: "rejected", calls: [] });
  },
);
const start = ["pull", "read v1.0.0"];
const update = ["apply v1.0.2 api,web", "check v1.0.2 2", "read v1.0.2"] as const;
const back = ["apply v1.0.0 api,web", "check v1.0.0 2", "read v1.0.0"];
Then(
  "直前の配布からは移行不要でも稼働版からの移行と差分の適用後に保存済み記録を検査する",
  async () => {
    expect(await run(skipped())).toEqual({
      outcome: "updated",
      calls: [...start, "migrate", ...update, "save v1.0.2"],
    });
  },
);
Then("設定も含めてWebイメージだけを切り替えて検査し同じ版への再適用で再起動しない", async () => {
  const { overlay } = await import("../../tools/deploy.ts");
  const i = sample();
  for (const v of [i.current, i.target]) {
    expect(overlay(v)).toContain("configs: !reset []");
    expect(overlay(v)).toContain(v.images.web);
  }
  expect(await run(i)).toEqual({
    outcome: "updated",
    calls: [...start, "apply v1.0.2 web", "check v1.0.2 1", "read v1.0.2", "save v1.0.2"],
  });
  i.target = i.current;
  expect(await run(i)).toEqual({
    outcome: "updated",
    calls: [...start, "check v1.0.0 1", "read v1.0.0", "save v1.0.0"],
  });
});
Then(
  "起動や正常性や記録の読み取りで失敗したら移行後のDBを維持し適用対象だけを戻して再検査し復帰を通知して異常終了する",
  async () => {
    for (const [index, fail] of update.entries()) {
      expect(await run(skipped(), fail)).toEqual({
        outcome: "recovered",
        calls: [...start, "migrate", ...update.slice(0, index + 1), ...back],
      });
    }
  },
);
Then(
  "互換性不明では更新せず非互換時の失敗、移行失敗、復帰失敗では自動再試行せず更新処理を止めて通知し管理者の整合確認まで再開しない",
  async () => {
    for (const key of ["db", "protocol", "attachments"] as const) {
      const i = skipped();
      i.target.compatibility[key] = 0;
      expect(await run(i)).toEqual({ outcome: "rejected", calls: [] });
      i.target.compatibility[key] = 2;
      expect(await run(i, update[1])).toEqual({
        outcome: "stopped",
        calls: [...start, "migrate", ...update.slice(0, 2)],
      });
    }
    expect(await run(skipped(), "migrate")).toEqual({
      outcome: "stopped",
      calls: [...start, "migrate"],
    });
    for (const [index, fail] of back.entries()) {
      expect(await run(skipped(), update[2], index === 2 ? "rollback read" : fail)).toEqual({
        outcome: "stopped",
        calls: [...start, "migrate", ...update, ...back.slice(0, index + 1)],
      });
    }
    expect(await run(skipped(), "save v1.0.2")).toEqual({
      outcome: "stopped",
      calls: [...start, "migrate", ...update, "save v1.0.2"],
    });
  },
);
Then(
  "イメージ取得失敗や件数の確認失敗や事前読取の失敗では稼働版を変更せず異常を通知する",
  async () => {
    for (const [index, fail] of start.entries())
      expect(await run(sample(), fail)).toEqual({
        outcome: "rejected",
        calls: start.slice(0, index + 1),
      });
  },
);
Then("稼働版の移行がDBの先頭でDBが更新先の先頭なら移行済みの分を飛ばして更新する", async () => {
  const i = skipped();
  i.db.push({ hash: "e".repeat(64), when: 20 });
  expect(await run(i)).toEqual({ outcome: "updated", calls: [...start, ...update, "save v1.0.2"] });
});
Then(
  "投稿が0件なら設定を読み取り投稿があれば同じ投稿を確認し不正な取得結果では中止する",
  async () => {
    const { probe } = await import("../../tools/deploy.ts");
    const empty = probe("");
    expect(empty.path).toBe("/api/guilds");
    expect(empty.accept([])).toBe(true);
    expect(empty.accept([{ id: "12", name: "合成", enabledSince: null, nodes: [] }])).toBe(true);
    expect(empty.accept({ ok: false })).toBe(false);
    expect(empty.accept([{}])).toBe(false);
    const post = probe("12|34|56");
    expect(post.path).toBe("/api/guilds/12/channels/34/messages/56");
    expect(post.accept([])).toBe(false);
    expect(post.accept([{ current: true, content: "" }])).toBe(true);
    for (const value of ["||", "12|34", "error"]) expect(() => probe(value)).toThrow();
  },
);
Then("別の版や期限切れの復元確認や処理中の更新を拒否する", async () => {
  const { canStart } = await import("../../tools/deploy.ts");
  const s = sample();
  const request = { tag: s.target.tag, sha: s.target.sha };
  expect(canStart(s, request, false)).toBe(true);
  expect(canStart(s, request, true)).toBe(false);
  expect(canStart(s, { ...request, sha: s.current.sha }, false)).toBe(false);
  expect(canStart(s, { ...request, tag: "v1.2.0" }, false)).toBe(false);
  expect(
    canStart({ ...s, target: s.current }, { tag: s.current.tag, sha: s.current.sha }, false),
  ).toBe(false);
  expect(canStart({ ...s, now: s.backup.expiresAt }, request, false)).toBe(false);
});
Then("配置定義に移行用と全アプリの公開イメージを反映して保存先を維持する", async () => {
  const { pin } = await import("../../tools/deploy.ts");
  const { target } = sample();
  const services = { bot: {}, api: {}, web: {}, migrate: {}, db: { image: "postgres" } };
  const old = { services, volumes: { data: {} } };
  const config = pin(old, target);
  expect(config.services).toMatchObject({
    bot: { image: target.images.bot },
    api: { image: target.images.api },
    web: { image: target.images.web },
    migrate: { image: target.images.api },
    db: { image: "postgres" },
  });
  expect(config.volumes).toEqual(old.volumes);
  expect(config["x-archive"]).toEqual(target);
  expect(old.services.web).toEqual({});
});
Then("画面から同じロックの進捗と終了結果が読めて中断したら再開を拒否する", async () => {
  const { withLock, progress, notice } = await import("../../tools/deploy.ts");
  const dir = mkdtempSync(join(tmpdir(), "status-"));
  try {
    const report = await withLock(
      dir,
      async () => {
        expect(progress(dir).busy).toBe(true);
        expect(progress(dir).blocked).toBe(false);
        return "updated";
      },
      true,
    );
    expect(report.code).toBe(0);
    expect(progress(dir)).toEqual({ busy: false, blocked: false, message: notice("updated").text });
    writeFileSync(join(dir, "deploy.lock"), "unknown");
    expect(progress(dir)).toEqual({ busy: false, blocked: true, message: notice("stopped").text });
  } finally {
    rmSync(dir, { recursive: true });
  }
});
Then("管理パスワードは前後の空白がなく16文字以上で画面の256文字上限に収まる", async () => {
  const { validPassword } = await import("../../tools/distribution.ts");
  for (const length of [16, 256]) expect(validPassword("a".repeat(length))).toBe(true);
  for (const value of ["a".repeat(15), "a".repeat(257), " " + "a".repeat(16), "a".repeat(16) + " "])
    expect(validPassword(value)).toBe(false);
});
