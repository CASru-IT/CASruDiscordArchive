import { confirmed, type Target } from "./confirmation.ts";

export type Review = Target & {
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
