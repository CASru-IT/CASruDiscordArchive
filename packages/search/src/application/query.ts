import { attachmentExtensions } from "@casru/archive";
import type { SearchDocument } from "../domain/document.js";
import {
  type MatchResult,
  parseCondition,
  type ResolvedSearchQuery,
  type SearchValidationResult,
  selectPosts,
} from "../domain/query.js";
import type { RegexMatchOptions } from "../domain/regex.js";

export function validateSearchCondition(condition: unknown): SearchValidationResult {
  return parseCondition(condition, attachmentExtensions);
}

export function matchPosts(
  docs: readonly SearchDocument[],
  query: ResolvedSearchQuery,
  options?: RegexMatchOptions,
): MatchResult {
  const valid = validateSearchCondition(query.condition);
  if (!valid.ok) return valid;
  return { ok: true, hits: selectPosts(docs, { ...query, condition: valid.condition }, options) };
}
