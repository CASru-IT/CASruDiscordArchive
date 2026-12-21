import type { Target } from "./confirmation.ts";

export type Review = Target & {
  branch: string;
  reviewer: string;
  reason: string;
  decision: "approve" | "hold";
  requirement: "existing" | "new";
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
  return review.sha === gate.sha;
}
