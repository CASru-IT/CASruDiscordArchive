import { validateSearchCondition } from "../../application/query.js";
import type {
  ResolvedSearchQuery,
  SearchCondition,
  SearchValidationIssue,
} from "../../domain/query.js";

type Clause = Record<string, unknown>;
type BuiltQuery =
  { ok: true; body: Clause } | { ok: false; issues: readonly SearchValidationIssue[] };

const inFiles = (query: Clause) => ({ nested: { path: "versions.files", query } });
const without = (query: Clause) => ({ bool: { must_not: [query] } });
const words = (field: string, query: string) => ({
  match: { [field]: { query, operator: "and" } },
});
// OpenSearch rounds an upper bound without milliseconds up to the end of that second.
const instant = (value: string) => new Date(value).toISOString();

function versionClause(condition: SearchCondition): Clause {
  switch (condition.type) {
    case "and":
      return { bool: { must: condition.clauses.map(versionClause) } };
    case "or":
      return { bool: { minimum_should_match: 1, should: condition.clauses.map(versionClause) } };
    case "not":
      return without(versionClause(condition.clause));
    case "text":
      return words("versions.content", condition.value);
    case "author":
      return { term: { "versions.author": condition.value } };
    case "messageId":
      return { term: { "versions.id": condition.value } };
    case "edited":
    case "deleted":
      return { term: { [`versions.${condition.type}`]: condition.value } };
    case "attachmentName":
      return inFiles(words("versions.files.name", condition.value));
    case "attachmentExtension":
      return inFiles({ term: { "versions.files.extensions": condition.value } });
    case "hasAttachment": {
      const attached = inFiles({ exists: { field: "versions.files.id" } });
      return condition.value ? attached : without(attached);
    }
    case "createdAt": {
      const { from, to } = condition;
      const range = { ...(from && { gte: instant(from) }), ...(to && { lte: instant(to) }) };
      return { range: { "versions.createdAt": range } };
    }
  }
}

export function buildVersionQuery(query: ResolvedSearchQuery): BuiltQuery {
  const valid = validateSearchCondition(query.condition);
  if (!valid.ok) return valid;
  if (!query.places.length) return { ok: true, body: { query: { match_none: {} } } };
  const matching = versionClause(valid.condition);
  // One nested query holds the whole condition, so separate versions cannot satisfy it together.
  const versions = query.includeHistory
    ? matching
    : { bool: { filter: [{ term: { "versions.current": true } }], must: [matching] } };
  // A clause per channel would exceed OpenSearch's clause limit on servers with many threads.
  const guilds = new Map<string, string[]>();
  for (const { guildId, channelId } of query.places) {
    const channels = guilds.get(guildId);
    if (channels) channels.push(channelId);
    else guilds.set(guildId, [channelId]);
  }
  const places = [...guilds].map(([guildId, channels]) => ({
    bool: { filter: [{ term: { guildId } }, { terms: { channelId: channels } }] },
  }));
  const filter = [
    { term: { erased: false } },
    { bool: { minimum_should_match: 1, should: places } },
    { nested: { path: "versions", query: versions } },
  ];
  return { ok: true, body: { query: { bool: { filter } } } };
}
