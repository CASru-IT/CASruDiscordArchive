import type { Channel, Guild, Message } from "../../../../../packages/api-client/src/index.js";
import type { CapturePlace, Selection } from "../../../../../packages/scope/src/index.js";

export type SearchNode = Pick<
  Channel,
  "id" | "name" | "parentId" | "kind" | "rule" | "accessible" | "removed"
>;
export type SearchGuild = Pick<Guild, "id" | "name" | "enabledSince" | "source"> & {
  nodes: SearchNode[];
};

export type PlaceInfo = {
  guildId: string;
  guildName: string;
  channelId: string;
  channelName: string;
  kind: "channel" | "thread";
  categoryName: string | null;
  parentChannelName: string | null;
  breadcrumb: string;
};

export type Candidate =
  | {
      kind: "place";
      key: string;
      label: string;
      affiliation: string;
      selection: Selection;
      nodeKind: "guild" | "category" | "channel" | "thread";
    }
  | { kind: "filter"; key: string; label: string; description: string }
  | { kind: "author"; key: string; label: string; affiliation: string };

// UI draft boundary: kept decoupled from #83 SearchCondition AST and #85 regex limits/syntax.
export type SearchDraft = {
  query: string;
  mode: "plain" | "regex";
  history: boolean;
  includeThreads: boolean;
  roots: Selection[] | null;
  author?: string | undefined;
  from?: string | undefined;
  to?: string | undefined;
  attachment?: { has?: boolean; kind?: string; name?: string } | undefined;
  state?: { edited?: boolean; deleted?: boolean } | undefined;
  messageId?: string | undefined;
};

export type SearchHit = Pick<
  Message,
  "id" | "author" | "avatar" | "createdAt" | "edited" | "deletedAt" | "vectorMark"
> &
  CapturePlace & {
    snippet: string;
    neighbors?: string[];
    files?: { id: string; name: string; size: number }[];
    group?: {
      members: SearchHit[];
      matchedIds: string[];
      replyIds: string[];
      attachmentId?: string;
    };
  };

// Gateway boundary: kept decoupled from #84 HTTP route, pagination wire format, and error schema.
export type SearchOutcome =
  | {
      status: "ok";
      hits: SearchHit[];
      total?: number | undefined;
      nextCursor: string | null;
      indexLag: boolean;
    }
  | { status: "rejected"; reason: string }
  | { status: "timeout"; reason?: string | undefined }
  | { status: "unavailable"; reason?: string | undefined }
  | { status: "unauthorized" };

export type SearchRequest = {
  draft: SearchDraft;
  places: CapturePlace[];
  cursor: string | null;
  anchorId?: string;
};

export type SearchResultView =
  | { kind: "idle" }
  | {
      kind: "ok";
      hits: (SearchHit & { place: PlaceInfo | null })[];
      total?: number | undefined;
      nextCursor: string | null;
      indexLag: boolean;
      empty: boolean;
    }
  | { kind: "rejected" | "timeout" | "unavailable"; message: string };

export type SearchViewState = {
  mode: "conversation" | "results";
  draft: SearchDraft;
  validationError: string | null;
  candidates: { open: boolean; items: Candidate[]; activeIndex: number };
  loading: boolean;
  result: SearchResultView;
  scrollTop: number;
  focusedHitId: string | null;
  highlighted: (CapturePlace & { messageId: string }) | null;
  canReturn: boolean;
  exportScope: {
    draft: SearchDraft;
    places: CapturePlace[];
    includeThreads: boolean;
  } | null;
};

export type SearchNavigation = {
  snapshot: () => SearchViewState;
  setGuilds: (guilds: SearchGuild[]) => void;
  setCurrentLocation: (guildId: string, nodeId: string) => void;
  updateDraft: (patch: Partial<SearchDraft>) => void;
  setAuthors: (authors: (string | { name: string; guildIds: string[] })[]) => void;
  openCandidates: (input: string, caret?: number) => void;
  moveCandidate: (delta: 1 | -1) => void;
  selectCandidate: (index?: number) => number | undefined;
  closeCandidates: () => void;
  submit: () => Promise<boolean>;
  loadMore: () => Promise<boolean>;
  openHit: (
    hitId: string,
    scrollTop: number,
    memberId?: string,
  ) => (CapturePlace & { messageId: string }) | null;
  returnToResults: () => { scrollTop: number; focusedHitId: string | null } | null;
  removeMessage: (messageId: string) => void;
  closeSearch: () => void;
  invalidateSession: () => void;
};

export type SearchNavigationModule = {
  describePlace: (guilds: SearchGuild[], guildId: string, channelId: string) => PlaceInfo | null;
  suggestCandidates: (guilds: SearchGuild[], input: string) => Candidate[];
  createSearchNavigation: (options: {
    guilds: SearchGuild[];
    current: { guildId: string; nodeId: string };
    gateway: { search: (request: SearchRequest) => Promise<SearchOutcome> };
    onUnauthorized?: () => void;
  }) => SearchNavigation;
};
