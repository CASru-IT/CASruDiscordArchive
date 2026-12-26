import { confirmed, type Target } from "./confirmation.ts";
import { existingFix, existingTest, type VerificationTarget } from "./cycle.ts";
import { type Commit, checkChain } from "./history.ts";

type Candidate = { sha: string; parent: string; fix?: boolean };
type Evidence = {
  sha: string;
  parent: string;
  parentFailed?: boolean;
  tests: string;
  candidatePassed: boolean;
  finalPassed: boolean;
};
type History = { base: string; head: string; count: number };
export function inspectHistory(
  read: (revision: History) => Commit[],
  line: (base: string) => string[] = (base) => [base],
) {
  let cached: { revision: History; candidates: Candidate[] } | undefined;
  return (revision: History) => {
    const { base, head, count } = revision;
    if (cached) {
      const original = cached.revision;
      if (original.base !== base || original.head !== head || original.count !== count)
        throw Error("照合中に履歴が変わりました");
      return cached.candidates;
    }
    const commits = read(revision);
    if (commits.length !== count) throw Error("全コミットを取得できません");
    checkChain(commits, line(base), base, head, true);
    const candidates: Candidate[] = [];
    for (const { sha, parents, subject, conflict } of commits) {
      const parent = parents[0];
      if (!parent) throw Error("親がありません");
      if (existingTest(subject) || (conflict && !existingFix(subject)))
        candidates.push({ sha, parent });
      if (existingFix(subject)) candidates.push({ sha, parent, fix: true });
    }
    cached = { revision, candidates };
    return candidates;
  };
}

function verified(candidates: Candidate[] = [], evidence: Evidence[] = []) {
  if (!Array.isArray(evidence) || candidates.length !== evidence.length) return false;
  const expected = new Map(candidates.map((item) => [item.sha, item]));
  return evidence.every(
    (item) =>
      item &&
      item.candidatePassed === true &&
      item.finalPassed === true &&
      present(item.tests) &&
      expected.get(item.sha)?.parent === item.parent &&
      (expected.get(item.sha)?.fix
        ? item.parentFailed === true
        : item.parentFailed === undefined) &&
      expected.delete(item.sha),
  );
}

type Verification = {
  sha: string;
  parent: string;
  head: string;
  files: string[];
  sequence?: string;
  method:
    | "intermediate"
    | "new"
    | "reordered"
    | "mutation"
    | "existing"
    | "regression"
    | "measured"
    | "direct";
  risk: string;
  reason: string;
  procedure: string;
  expected: string;
  actual: string;
  failedAt?: string;
  failure?: string;
  passedAt: string;
  candidatePassed: boolean;
  finalPassed: boolean;
};

function covered(targets: VerificationTarget[], head: string, proof: Verification[] = []) {
  if (!Array.isArray(targets) || !Array.isArray(proof)) return false;
  const remaining = new Map(
    targets.map((t, index) => [t.sha, { ...t, index, paths: new Set(t.files) }]),
  );
  const successful = (sha: string) =>
    proof.some((p) => p?.sha === sha && p.passedAt === sha && p.candidatePassed === true);
  for (const item of proof) {
    const t = item && remaining.get(item.sha);
    if (
      !t ||
      item.head !== head ||
      item.parent !== t.parent ||
      !Array.isArray(item.files) ||
      !item.files.length ||
      !item.files.every((path) => t.paths.delete(path)) ||
      ![item.risk, item.reason, item.procedure, item.expected, item.actual].every(present) ||
      (item.sequence !== undefined && !present(item.sequence)) ||
      item.finalPassed !== true
    )
      return false;
    const success = remaining.get(item.passedAt);
    if (item.method === "intermediate") {
      if (
        !t.implementation ||
        !success?.implementation ||
        success.index <= t.index ||
        !successful(item.passedAt) ||
        item.failedAt !== t.sha ||
        !present(item.failure) ||
        item.candidatePassed !== false
      )
        return false;
      continue;
    }
    if (item.candidatePassed !== true) return false;
    if (t.green) {
      const first = remaining.get(t.green);
      if (!first || !success || success.index < first.index || !successful(item.passedAt))
        return false;
      const implemented = targets.slice(0, t.index).some((row) => row.implementation);
      if (lateMethods.includes(item.method)) {
        // No failure was recorded on this version; independent() requires the extra check.
        if (!implemented || item.failedAt !== undefined || item.failure !== undefined) return false;
      } else if (item.method !== "new" || item.failedAt !== t.sha || !present(item.failure))
        return false;
      const later = item.passedAt !== t.green;
      if (later && !success.implementation) return false;
      if ((later || implemented) && !present(item.sequence)) return false;
    } else if (item.passedAt !== t.sha) return false;
    else if (item.method === "regression") {
      if (item.failedAt !== t.parent || !present(item.failure)) return false;
    } else if (
      !["existing", "direct", "measured"].includes(item.method) ||
      item.failedAt !== undefined ||
      item.failure !== undefined
    )
      return false;
  }
  return [...remaining.values()].every((t) => !t.paths.size);
}

// Late tests with no failure recorded on their own version.
const lateMethods: string[] = ["reordered", "mutation"];
const checks = {
  specification: "仕様から導いた期待結果",
  expectations: "期待値の変更",
  reproduction: "修正前の失敗再現",
  boundaries: "境界値と異常系",
  mutation: "不具合を戻したときの検出",
  regression: "既存試験の検証力",
};
// before: the implementation-less version used to reproduce a reordered test's failure.
type Finding = { sha: string; before?: string } & Record<keyof typeof checks, string>;
type Additional = Target & {
  reviewer: string;
  decision: "approve" | "hold";
  unresolved: number;
  findings: Finding[];
};
function independent(review: Review, gate: Gate) {
  const extra = review.additional;
  const reordered = shasBy(review, "reordered");
  const mutated = shasBy(review, "mutation");
  // One finding per version cannot both name the reproduced version and leave it out.
  if ([...mutated].some((sha) => reordered.has(sha))) return false;
  const required = new Set([
    ...gate.targets.filter((t) => t.mixed).map((t) => t.sha),
    ...reordered,
    ...mutated,
  ]);
  const reproducible = (f: Finding) => {
    if (mutated.has(f.sha)) return f.before === undefined;
    if (!reordered.has(f.sha)) return true;
    const index = gate.targets.findIndex((t) => t.sha === f.sha);
    return gate.targets.slice(0, index).some((t) => t.implementation && t.parent === f.before);
  };
  if (!required.size) return extra === undefined;
  if (
    !extra ||
    extra.pr !== gate.pr ||
    extra.sha !== gate.sha ||
    extra.decision !== "approve" ||
    extra.unresolved !== 0
  )
    return false;
  const names = [review.implementer, review.reviewer, extra.reviewer];
  if (
    !names.every(present) ||
    new Set(names.map((n) => n?.normalize("NFKC").trim().toLowerCase())).size !== 3
  )
    return false;
  return (
    Array.isArray(extra.findings) &&
    extra.findings.length === required.size &&
    extra.findings.every(
      (f: Finding) =>
        f &&
        required.delete(f.sha) &&
        reproducible(f) &&
        (Object.keys(checks) as (keyof typeof checks)[]).every((key) => present(f[key])),
    ) &&
    !required.size
  );
}
function shasBy(review: Review, method: Verification["method"]) {
  return new Set((review.verification ?? []).filter((v) => v.method === method).map((v) => v.sha));
}
export type Review = Target & {
  implementer?: string;
  additional?: Additional;
  verification?: Verification[];
  existing?: Evidence[];
  branch: string;
  reviewer: string;
  reason: string;
  decision: "approve" | "hold";
  requirement: "existing" | "new" | "changed";
  requested: boolean;
  milestone: boolean;
  unresolved: number;
  human?: Target & { reviewer: string; result: string; source: "human-chat"; kind: "accepted" };
};
export type Gate = Target & {
  targets: VerificationTarget[];
  existing?: Candidate[];
  branch: string;
  requested: boolean;
  pending: boolean;
  checked: boolean;
};
export function eligible(review: Review, gate: Gate) {
  if (
    !Number.isSafeInteger(review.pr) ||
    review.pr < 1 ||
    review.pr !== gate.pr ||
    review.branch !== gate.branch ||
    review.sha !== gate.sha ||
    !/^[a-f0-9]{40}$/.test(review.sha) ||
    !gate.checked ||
    !covered(gate.targets, gate.sha, review.verification) ||
    !independent(review, gate) ||
    !verified(gate.existing, review.existing) ||
    gate.pending ||
    review.decision !== "approve" ||
    !present(review.reviewer) ||
    !present(review.reason) ||
    review.unresolved !== 0 ||
    typeof review.milestone !== "boolean" ||
    typeof review.requested !== "boolean" ||
    !["new", "changed", "existing"].includes(review.requirement)
  )
    return false;
  if (!review.human)
    return (
      !review.requested && !gate.requested && !review.milestone && review.requirement === "existing"
    );
  return (
    present(review.human.reviewer) &&
    present(review.human.result) &&
    confirmed(gate, [review.human])
  );
}
function present(value: unknown) {
  return typeof value === "string" && value.trim().length > 0 && !/[\r\n]/.test(value);
}
export function record(review: Review) {
  const human = review.human;
  return [
    "## 独立レビュー",
    `対象 #${review.pr} · \`${review.sha}\``,
    `判断者　${review.reviewer}`,
    `承認理由　${review.reason}`,
    ...(review.additional
      ? [
          "## 混在と順番違いに対する追加独立レビュー",
          `実装担当　${review.implementer}　追加確認者　${review.additional.reviewer}　承認・未解決なし`,
          ...review.additional.findings.map((f) =>
            [
              `対象コミット　${f.sha}`,
              ...(f.before ? [`再現に使った版　${f.before}`] : []),
              ...Object.entries(checks).map(
                ([key, label]) => `${label}　${f[key as keyof typeof checks]}`,
              ),
            ].join("\n\n"),
          ),
        ]
      : []),
    ...(review.verification ?? []).map((v) =>
      [
        `検証 ${v.method} · \`${v.parent}\` → \`${v.sha}\` · ${v.files.join("、")}`,
        `想定する実害　${v.risk}　選択理由　${v.reason}`,
        `手順　${v.procedure}　期待　${v.expected}`,
        ...(v.sequence ? [`対応関係　${v.sequence}`] : []),
        ...(v.failedAt ? [`失敗 ${v.failedAt}　${v.failure}`] : []),
        `成功 ${v.passedAt} と最終版 ${v.head}　${v.actual}`,
      ].join("\n\n"),
    ),
    ...(review.existing ?? []).map(
      (item) =>
        `既存検証　\`${item.parent}\` → \`${item.sha}\`　${item.parentFailed ? "親で失敗、" : ""}候補版と最終版で成功　${item.tests}`,
    ),
    human
      ? `人間による確認　${human.reviewer} がチャットで了承。 ${human.result}`
      : "既存要件の範囲内。未解決の指摘なし。",
  ].join("\n\n");
}
export interface Actions {
  inspect: () => Gate;
  save: (body: string) => string;
  publish: (url: string) => void;
  merge: () => void | Promise<void>;
}
export function register(review: Review, actions: Actions) {
  const verify = () => {
    if (!eligible(review, actions.inspect())) throw Error("最新の変更と承認条件を確認してください");
  };
  verify();
  const url = actions.save(record(review));
  if (!url) throw Error("承認記録の作成に失敗しました");
  verify();
  actions.publish(url);
  verify();
  return actions.merge();
}

export async function queueSquash(
  read: () => "open" | "done",
  enable: () => void,
  wait: () => Promise<void>,
) {
  for (let attempt = 1; attempt <= 3; attempt++) {
    if (read() === "done") return;
    try {
      enable();
      return;
    } catch (error) {
      if (
        attempt === 3 ||
        !(error instanceof Error) ||
        !error.message.includes('Required status check "pr-ci" is expected.')
      )
        throw error;
      await wait();
    }
  }
}
