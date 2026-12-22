// Browser-safe validation entry; server adapters remain outside this boundary.
export { validateSearchCondition } from "../application/query.js";
export type {
  SearchCondition,
  SearchValidationIssue,
  SearchValidationResult,
} from "../domain/query.js";
