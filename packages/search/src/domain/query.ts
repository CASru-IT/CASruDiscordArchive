import type { SearchDocument } from "./document.js";
import {
  Bad,
  parse,
  positions,
  type RegexMatchOptions,
  test as regexTest,
  states,
} from "./regex.js";

export type SearchPlace = { guildId: string; channelId: string };
export type SearchCondition =
  | { type: "and" | "or"; clauses: readonly SearchCondition[] }
  | { type: "not"; clause: SearchCondition }
  | {
      type: "regex" | "text" | "author" | "attachmentName" | "attachmentExtension" | "messageId";
      value: string;
    }
  | { type: "createdAt"; from?: string; to?: string }
  | { type: "hasAttachment" | "edited" | "deleted"; value: boolean };
export type ResolvedSearchQuery = {
  places: readonly SearchPlace[];
  condition: SearchCondition;
  includeHistory: boolean;
};

export const SEARCH_LIMITS = {
  maxDepth: 8,
  maxNodes: 32,
  maxTextLength: 200,
  // OpenSearch allows 1,024 clauses per query, and Kuromoji can make one from every character.
  maxTotalTextLength: 800,
  maxAuthorLength: 100,
  maxExtensionLength: 50,
} as const;

const messages = {
  invalid_regex: "正規表現の構文が不正です",
  unsupported_regex: "対応していない正規表現です",
  regex_too_long: "正規表現が長すぎます",
  regex_too_complex: "正規表現が複雑すぎます",
  too_many_regex: "正規表現は一つまでです",
  invalid_type: "条件の種類または値の型が不正です",
  empty_clauses: "組み合わせる条件がありません",
  empty_value: "値が空です",
  value_too_long: "値が長すぎます",
  invalid_message_id: "メッセージIDが不正です",
  empty_date_range: "日時の始まりか終わりを指定してください",
  invalid_date: "日時は時差を付けた実在の日時で指定してください",
  invalid_date_range: "日時の始まりが終わりより後です",
  invalid_extension: "拡張子が不正です",
  max_depth_exceeded: "条件の入れ子が深すぎます",
  max_nodes_exceeded: "条件の数が多すぎます",
  max_total_text_exceeded: "本文と添付名の語句が合計で長すぎます",
};
export type SearchValidationCode = keyof typeof messages;
export type SearchValidationIssue = { code: SearchValidationCode; path: string; message: string };
type Rejected = { ok: false; issues: readonly SearchValidationIssue[] };
export type SearchValidationResult = { ok: true; condition: SearchCondition } | Rejected;
export type SearchHit = SearchPlace & { id: string };
export type MatchResult = { ok: true; hits: readonly SearchHit[] } | Rejected;

const lengths = {
  text: SEARCH_LIMITS.maxTextLength,
  attachmentName: SEARCH_LIMITS.maxTextLength,
  author: SEARCH_LIMITS.maxAuthorLength,
  attachmentExtension: SEARCH_LIMITS.maxExtensionLength,
  messageId: Number.POSITIVE_INFINITY,
};
const dateTime =
  /^(\d{4}-\d{2}-\d{2})T([01]\d|2[0-3]):[0-5]\d(:[0-5]\d(\.\d{1,3})?)?(Z|[+-]([01]\d|2[0-3]):[0-5]\d)$/;

function validDate(value: string) {
  const day = dateTime.exec(value)?.[1];
  if (!day) return false;
  // Date rolls February 30 over into March instead of rejecting it.
  const midnight = new Date(`${day}T00:00:00.000Z`);
  return !Number.isNaN(midnight.getTime()) && midnight.toISOString().startsWith(day);
}

export function parseCondition(
  input: unknown,
  extensions: (name: string) => string[],
): SearchValidationResult {
  const issues: SearchValidationIssue[] = [];
  let nodes = 0;
  let totalText = 0;
  let regexCount = 0;

  function visit(node: unknown, path: string, depth: number): SearchCondition | undefined {
    const reject = (code: SearchValidationCode) => {
      issues.push({ code, path, message: messages[code] });
      return undefined;
    };
    nodes++;
    if (nodes > SEARCH_LIMITS.maxNodes)
      return nodes === SEARCH_LIMITS.maxNodes + 1 ? reject("max_nodes_exceeded") : undefined;
    if (depth > SEARCH_LIMITS.maxDepth) return reject("max_depth_exceeded");
    if (typeof node !== "object" || node === null) return reject("invalid_type");
    const { type, value, clause, clauses, from, to } = node as Record<string, unknown>;
    switch (type) {
      case "and":
      case "or": {
        if (!Array.isArray(clauses)) return reject("invalid_type");
        if (!clauses.length) return reject("empty_clauses");
        // This node counts too, so maxNodes children are already one too many.
        const children = clauses
          .slice(0, SEARCH_LIMITS.maxNodes)
          .map((child, i) => visit(child, `${path}.clauses[${i}]`, depth + 1));
        return { type, clauses: children.filter((child) => child !== undefined) };
      }
      case "not": {
        const child = visit(clause, `${path}.clause`, depth + 1);
        return child && { type, clause: child };
      }
      case "regex": {
        if (typeof value !== "string") return reject("invalid_type");
        if (!value.length) return reject("empty_value");
        if (++regexCount > 1) return reject("too_many_regex");
        if ([...value].length > 128) return reject("regex_too_long");
        try {
          const branches = parse(value);
          if (
            branches.reduce((sum, branch) => sum + positions(branch.node), 0) > 256 ||
            states(branches, 256) > 256
          )
            return reject("regex_too_complex");
        } catch (error) {
          if (
            error instanceof Bad &&
            (error.code === "invalid_regex" || error.code === "unsupported_regex")
          )
            return reject(error.code);
          throw error;
        }
        return { type, value };
      }
      case "text":
      case "author":
      case "attachmentName":
      case "attachmentExtension":
      case "messageId": {
        if (typeof value !== "string") return reject("invalid_type");
        const trimmed = value.trim();
        if (!trimmed) return reject("empty_value");
        if (trimmed.length > lengths[type]) return reject("value_too_long");
        if (type === "text" || type === "attachmentName") totalText += trimmed.length;
        if (type === "messageId" && !/^[1-9]\d{0,19}$/.test(trimmed))
          return reject("invalid_message_id");
        if (type !== "attachmentExtension") return { type, value: trimmed };
        const extension = trimmed.toLowerCase();
        if (!extensions(`.${extension}`).includes(extension)) return reject("invalid_extension");
        return { type, value: extension };
      }
      case "createdAt": {
        if (from === undefined && to === undefined) return reject("empty_date_range");
        const range: { from?: string; to?: string } = {};
        for (const [key, date] of Object.entries({ from, to })) {
          if (date === undefined) continue;
          if (typeof date !== "string") return reject("invalid_type");
          if (!validDate(date)) return reject("invalid_date");
          range[key as "from" | "to"] = date;
        }
        if (range.from && range.to && Date.parse(range.from) > Date.parse(range.to))
          return reject("invalid_date_range");
        return { type, ...range };
      }
      case "hasAttachment":
      case "edited":
      case "deleted":
        return typeof value === "boolean" ? { type, value } : reject("invalid_type");
      default:
        return reject("invalid_type");
    }
  }

  const condition = visit(input, "condition", 1);
  if (totalText > SEARCH_LIMITS.maxTotalTextLength) {
    const code = "max_total_text_exceeded";
    issues.push({ code, path: "condition", message: messages[code] });
  }
  return condition && !issues.length ? { ok: true, condition } : { ok: false, issues };
}

type Version = Extract<SearchDocument, { erased: false }>["versions"][number];

export function satisfies(
  version: Omit<Version, "at" | "revision" | "current">,
  condition: SearchCondition,
  options?: RegexMatchOptions,
): boolean {
  const contains = (text: string, words: string) =>
    words.split(/\s+/).every((word) => text.includes(word));
  switch (condition.type) {
    case "and":
      return condition.clauses.every((clause) => satisfies(version, clause, options));
    case "or":
      return condition.clauses.some((clause) => satisfies(version, clause, options));
    case "not":
      return !satisfies(version, condition.clause, options);
    case "regex":
      return regexTest(parse(condition.value), version.content, options);
    case "text":
      return contains(version.content, condition.value);
    case "author":
      return version.author === condition.value;
    case "messageId":
      return version.id === condition.value;
    case "attachmentName":
      return version.files.some((file) => contains(file.name, condition.value));
    case "attachmentExtension":
      return version.files.some((file) => file.extensions.includes(condition.value));
    case "hasAttachment":
      return version.files.length > 0 === condition.value;
    case "edited":
    case "deleted":
      return version[condition.type] === condition.value;
    case "createdAt": {
      const { from, to } = condition;
      const at = Date.parse(version.createdAt);
      return (!from || at >= Date.parse(from)) && (!to || at <= Date.parse(to));
    }
  }
}

// The condition must come from parseCondition. Word matching only approximates Kuromoji.
export function selectPosts(
  docs: readonly SearchDocument[],
  { places, condition, includeHistory }: ResolvedSearchQuery,
  options?: RegexMatchOptions,
): SearchHit[] {
  const inScope = new Set(places.map((p) => `${p.guildId}/${p.channelId}`));
  return docs.flatMap((doc) => {
    if (doc.erased || !inScope.has(`${doc.guildId}/${doc.channelId}`)) return [];
    const found = doc.versions.some(
      (version) => (includeHistory || version.current) && satisfies(version, condition, options),
    );
    return found ? [{ id: doc.id, guildId: doc.guildId, channelId: doc.channelId }] : [];
  });
}
