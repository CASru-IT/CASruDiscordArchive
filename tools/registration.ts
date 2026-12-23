import { confirmed, type Target } from "./confirmation.ts";

import { existingFix, existingTest } from "./cycle.ts";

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
type Commit = { sha: string; parents: string[]; subject: string };

export function inspectHistory(read: () => Commit[]) {
  let cached: { revision: History; candidates: Candidate[] } | undefined;
  return (revision: History) => {
    const { base, head, count } = revision;
    if (cached) {
      const original = cached.revision;
      if (original.base !== base || original.head !== head || original.count !== count)
        throw Error("照合中に履歴が変わりました");
      return cached.candidates;
    }
    const commits = read();
    if (!commits.length || commits.length !== count || !/^[a-f0-9]{40}$/.test(base))
      throw Error("全コミットを取得できません");
    const seen = new Set([base]);
    const candidates: Candidate[] = [];
    let parent = base;
    for (const commit of commits) {
      const { sha, parents, subject } = commit;
      if (
        !/^[a-f0-9]{40}$/.test(sha) ||
        seen.has(sha) ||
        parents.length !== 1 ||
        parents[0] !== parent
      )
        throw Error("履歴が連続していません");
      seen.add(sha);
      if (existingTest(subject)) candidates.push({ sha, parent });
      if (existingFix(subject)) candidates.push({ sha, parent, fix: true });
      parent = sha;
    }
    if (parent !== head) throw Error("最新のコミットが一致しません");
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

export type Review = Target & {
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
