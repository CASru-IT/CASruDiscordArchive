// The production boundary is shared with acceptance tests so its types cannot drift.
export type {
  Candidate,
  PlaceInfo,
  SearchDraft,
  SearchGuild,
  SearchHit,
  SearchNavigation,
  SearchNavigationModule,
  SearchNode,
  SearchOutcome,
  SearchRequest,
  SearchResultView,
  SearchViewState,
} from "../../apps/web/src/features/search/types.js";
