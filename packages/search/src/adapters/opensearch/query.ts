import { validateSearchCondition } from "../../application/query.js";
import type {
  ResolvedSearchQuery,
  SearchCondition,
  SearchValidationIssue,
} from "../../domain/query.js";

import { parse, query as regexQuery, test as regexTest } from "../../domain/regex.js";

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

const hasRegex = (c: SearchCondition): boolean =>
  c.type === "regex" ||
  ((c.type === "and" || c.type === "or") && c.clauses.some(hasRegex)) ||
  (c.type === "not" && hasRegex(c.clause));
function versionClause(
  condition: SearchCondition,
  candidate = false,
  regexValue?: boolean,
  known: Readonly<Record<string, boolean>> = {},
): Clause {
  const value = known[JSON.stringify(condition)];
  if (value !== undefined) return value ? { match_all: {} } : { match_none: {} };
  switch (condition.type) {
    case "and":
      return {
        bool: {
          must: condition.clauses.map((clause) =>
            versionClause(clause, candidate, regexValue, known),
          ),
        },
      };
    case "or":
      return {
        bool: {
          minimum_should_match: 1,
          should: condition.clauses.map((clause) =>
            versionClause(clause, candidate, regexValue, known),
          ),
        },
      };
    case "not":
      return candidate && hasRegex(condition.clause)
        ? { match_all: {} }
        : without(versionClause(condition.clause, candidate, regexValue, known));
    case "regex":
      if (regexValue !== undefined) return regexValue ? { match_all: {} } : { match_none: {} };
      return {
        bool: {
          minimum_should_match: 1,
          should: [
            {
              regexp: {
                "versions.contentExact": {
                  value: regexQuery(parse(condition.value)),
                  flags: "NONE",
                  max_determinized_states: 10000,
                },
              },
            },
            { term: { "versions.contentLong": true } },
          ],
        },
      };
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

export function buildVerificationClause(
  condition: SearchCondition,
  regexValue: boolean,
  known: Readonly<Record<string, boolean>>,
) {
  const valid = validateSearchCondition(condition);
  if (!valid.ok) return valid;
  return { ok: true as const, body: versionClause(valid.condition, false, regexValue, known) };
}

export function buildVersionQuery(
  query: ResolvedSearchQuery,
  candidate = false,
  regexValue?: boolean,
  revision?: number,
  known: Readonly<Record<string, boolean>> = {},
  fingerprint?: string,
): BuiltQuery {
  const valid = validateSearchCondition(query.condition);
  if (!valid.ok) return valid;
  if (!query.places.length) return { ok: true, body: { query: { match_none: {} } } };
  const matching = versionClause(valid.condition, candidate, regexValue, known);
  // One nested query holds the whole condition, so separate versions cannot satisfy it together.
  const versions =
    revision !== undefined
      ? {
          bool: {
            filter: [
              { term: { "versions.revision": revision } },
              ...(fingerprint ? [{ term: { "versions.contentFingerprint": fingerprint } }] : []),
            ],
            must: [matching],
          },
        }
      : query.includeHistory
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
  const requiredRegex = (c: SearchCondition): string | undefined => {
    if (c.type === "regex") return c.value;
    if (c.type === "and") return c.clauses.map(requiredRegex).find((value) => value !== undefined);
    return undefined;
  };
  const pattern = requiredRegex(valid.condition);
  const patternFilter =
    regexValue === undefined && pattern && !regexTest(parse(pattern), "")
      ? [
          {
            bool: {
              minimum_should_match: 1,
              should: [
                {
                  regexp: {
                    contentPattern: {
                      value: regexQuery(parse(pattern)),
                      flags: "NONE",
                      max_determinized_states: 10000,
                    },
                  },
                },
                { term: { contentPatternUnsafe: true } },
              ],
            },
          },
        ]
      : [];
  const filter = [
    ...patternFilter,
    { term: { erased: false } },
    { bool: { minimum_should_match: 1, should: places } },
    { nested: { path: "versions", query: versions } },
  ];
  return { ok: true, body: { query: { bool: { filter } } } };
}
