import { readFileSync } from "node:fs";

type Sample = {
  phase: string;
  kind: string;
  run: {
    databaseId: number;
    attempt: number;
    event: string;
    headSha: string;
    createdAt: string;
    conclusion: string;
    jobs: { name: string; conclusion: string; startedAt: string; completedAt: string }[];
  };
  pr?: { number: number; headRefOid: string; createdAt: string; mergedAt: string | null } | null;
};
function stats(values: number[]) {
  const n = values.length;
  if (!n) return [0, null, null];
  values.sort((a, b) => a - b);
  const a = values[Math.floor((n - 1) / 2)] ?? 0,
    b = values[Math.floor(n / 2)] ?? 0;
  return [n, (a + b) / 2, values[Math.ceil(n * 0.95) - 1]];
}
function time(iso: string) {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) throw Error("時刻が不明です");
  return t / 1000;
}
export function report(rows: Sample[]) {
  const seen = new Set<string>(),
    merged = new Set<number>();
  const excluded: number[] = [],
    recovered: number[] = [];
  const buckets = new Map<
    string,
    {
      phase: string;
      kind: string;
      elapsed: number[];
      queue: number[];
      runner: number[];
      merge: number[];
    }
  >();
  for (const { phase, kind, run, pr } of rows) {
    const id = run.databaseId;
    const key = JSON.stringify([id, run.attempt]);
    if (
      !Number.isSafeInteger(id) ||
      !Number.isSafeInteger(run.attempt) ||
      run.attempt < 1 ||
      !run.headSha ||
      !phase ||
      !kind ||
      seen.has(key)
    )
      throw Error("実行の重複または情報不足");
    seen.add(key);
    if (
      run.conclusion === "success" &&
      rows.some(
        ({ run: f }) =>
          f.conclusion === "failure" &&
          f.event === run.event &&
          f.headSha === run.headSha &&
          (f.databaseId === id ? f.attempt < run.attempt : time(f.createdAt) < time(run.createdAt)),
      )
    )
      recovered.push(id);
    if (run.attempt !== 1 || run.conclusion !== "success") {
      excluded.push(id);
      continue;
    }
    if (kind === "main" ? run.event !== "push" : run.event !== "pull_request")
      throw Error("実行種別が一致しません");
    const jobs = run.jobs.filter((j) => j.conclusion !== "skipped");
    const gates = jobs.filter((j) => j.name === "pr-ci");
    const gate = gates[0];
    if (!gate || gates.length !== 1 || gate.conclusion !== "success")
      throw Error("必須検査が不明です");
    const k = JSON.stringify([phase, kind]);
    const group = buckets.get(k) ?? { phase, kind, elapsed: [], queue: [], runner: [], merge: [] };
    const created = time(run.createdAt);
    group.elapsed.push(time(gate.completedAt) - created);
    group.queue.push(Math.min(...jobs.map((j) => time(j.startedAt))) - created);
    group.runner.push(
      jobs.reduce((sum, j) => {
        const duration = time(j.completedAt) - time(j.startedAt);
        if (duration < 0) throw Error("ジョブ時刻が不正です");
        return sum + duration;
      }, 0),
    );
    if (
      kind !== "main" &&
      pr?.mergedAt &&
      pr.headRefOid === run.headSha &&
      !merged.has(pr.number)
    ) {
      merged.add(pr.number);
      group.merge.push(time(pr.mergedAt) - time(pr.createdAt));
    }
    buckets.set(k, group);
  }
  const groups = [...buckets.values()].map((g) => ({
    phase: g.phase,
    kind: g.kind,
    elapsed: stats(g.elapsed),
    queue: stats(g.queue),
    runner: stats(g.runner),
    merge: stats(g.merge),
  }));
  return { groups, excluded, recovered };
}
if (import.meta.main) console.log(JSON.stringify(report(JSON.parse(readFileSync(0, "utf8")))));
