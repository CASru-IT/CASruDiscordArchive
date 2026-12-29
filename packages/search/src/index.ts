export type { ModelSettings } from "./application/model-settings.js";
export { project } from "./application/project.js";
export { matchPosts, validateSearchCondition } from "./application/query.js";
export { rebuild } from "./application/rebuild.js";
export {
  createSearch,
  type SearchCriteria,
  SearchError,
  type SearchFailure,
  type SearchIndex,
  type SearchPage,
  type SearchPorts,
  type SearchPost,
  type SearchScope,
  type SearchService,
} from "./application/search.js";
export { type Job, type Source, sync, type Write } from "./application/sync.js";
export {
  type VectorCriteria,
  type VectorHit,
  type VectorPorts,
  vectorResults,
} from "./application/vector-results.js";
export {
  type Conversation,
  type VectorUnits,
  vectorUnits,
  type WindowPost,
} from "./application/windows.js";
export { indexStep, startIndexing } from "./application/worker.js";
export type { SearchDocument, Snapshot } from "./domain/document.js";
export {
  type MatchResult,
  type ResolvedSearchQuery,
  SEARCH_LIMITS,
  type SearchCondition,
  type SearchHit,
  type SearchPlace,
  type SearchValidationCode,
  type SearchValidationIssue,
  type SearchValidationResult,
} from "./domain/query.js";
