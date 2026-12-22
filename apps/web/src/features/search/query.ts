import { attachmentExtensions } from "../../../../../packages/archive/src/domain/attachments.js";
import { parseCondition } from "../../../../../packages/search/src/domain/query.js";
export type InputCondition =
  | { type: "and" | "or"; clauses: InputCondition[] }
  | { type: "not"; clause: InputCondition }
  | {
      type: "text" | "regex" | "author" | "attachmentName" | "attachmentExtension" | "messageId";
      value: string;
    }
  | { type: "createdAt"; from?: string; to?: string }
  | { type: "hasAttachment" | "edited" | "deleted"; value: boolean };
export type ParsedInput =
  | { ok: true; condition: InputCondition; history: boolean; includeThreads: boolean }
  | { ok: false; message: string };

function tokensOf(input: string): string[] {
  const tokens: string[] = [];
  let word = "";
  let quoted = false;
  let escaped = false;
  let quotedLiteral = false;
  const flush = () => {
    if (word || quotedLiteral) {
      tokens.push(quotedLiteral ? `\0${word}` : word);
      word = "";
      quotedLiteral = false;
    }
  };
  for (const ch of input) {
    if (escaped) {
      word += ch === '"' || ch === "\\" ? ch : `\\${ch}`;
      escaped = false;
      continue;
    }
    if (quoted && ch === "\\") {
      escaped = true;
      continue;
    }
    if (ch === '"') {
      if (!quoted && !word) quotedLiteral = true;
      quoted = !quoted;
      continue;
    }
    if (!quoted && /\s/.test(ch)) {
      flush();
      continue;
    }
    if (!quoted && (ch === "(" || ch === ")")) {
      flush();
      tokens.push(ch);
      continue;
    }
    word += ch;
  }
  if (quoted || escaped) throw Error("引用符を閉じてください。");
  flush();
  return tokens;
}
const combine = (type: "and" | "or", clauses: InputCondition[]): InputCondition =>
  clauses.length === 1 && clauses[0] ? clauses[0] : { type, clauses };
export function parseSearchInput(input: string): ParsedInput {
  try {
    let history = false,
      includeThreads = true;
    const rawTokens = tokensOf(input);
    const flags = new Map<string, string>();
    let depth = 0;
    const tokens = rawTokens.filter((token, index) => {
      if (token === "(") depth++;
      if (token === ")") depth--;
      const match = /^(history|threads):(true|false)$/i.exec(token);
      if (!match) return true;
      const name = match[1]?.toLowerCase() ?? "";
      const value = match[2]?.toLowerCase() ?? "";
      if (
        depth !== 0 ||
        ["AND", "OR", "NOT"].includes(rawTokens[index - 1] ?? "") ||
        ["AND", "OR"].includes(rawTokens[index + 1] ?? "") ||
        (flags.has(name) && flags.get(name) !== value)
      )
        throw Error("履歴とスレッドの指定は論理式の外に置いてください。");
      flags.set(name, value);
      if (name === "history") history = value === "true";
      else includeThreads = value === "true";
      return false;
    });
    let pos = 0;
    const leaf = (token: string): InputCondition => {
      if (token.startsWith("\0")) return { type: "text", value: token.slice(1) };
      const colon = token.indexOf(":");
      if (colon < 0) return { type: "text", value: token };
      const name = token.slice(0, colon).toLowerCase(),
        value = token.slice(colon + 1);
      if (!value) throw Error("条件の値を入力してください。");
      if (name === "from") return { type: "author", value };
      if (name === "regex") return { type: "regex", value };
      if (name === "ext") return { type: "attachmentExtension", value };
      if (name === "file") return { type: "attachmentName", value };
      if (name === "id") return { type: "messageId", value };
      if (name === "after") return { type: "createdAt", from: value };
      if (name === "before") return { type: "createdAt", to: value };
      if (name === "has" && value === "attachment") return { type: "hasAttachment", value: true };
      if (name === "is" && (value === "edited" || value === "deleted"))
        return { type: value, value: true };
      throw Error(`条件「${name}」を確認してください。`);
    };
    const unary = (): InputCondition => {
      const token = tokens[pos++];
      if (!token || token === ")" || token === "AND" || token === "OR")
        throw Error("条件を入力してください。");
      if (token === "NOT") return { type: "not", clause: unary() };
      if (token === "(") {
        const result = or();
        if (tokens[pos++] !== ")") throw Error("括弧を閉じてください。");
        return result;
      }
      return leaf(token);
    };
    const and = (): InputCondition => {
      const clauses = [unary()];
      while (pos < tokens.length && tokens[pos] !== ")" && tokens[pos] !== "OR") {
        if (tokens[pos] === "AND") pos++;
        clauses.push(unary());
      }
      return combine("and", clauses);
    };
    const or = (): InputCondition => {
      const clauses = [and()];
      while (tokens[pos] === "OR") {
        pos++;
        clauses.push(and());
      }
      return combine("or", clauses);
    };
    if (!tokens.length) throw Error("検索する条件を入力してください。");
    const condition = or();
    if (pos !== tokens.length) throw Error("括弧と演算子を確認してください。");
    const checkRanges = (node: InputCondition): void => {
      if (node.type === "and") {
        const dates: { from?: string; to?: string }[] = [];
        const collect = (child: InputCondition): void => {
          if (child.type === "and") child.clauses.forEach(collect);
          else if (child.type === "createdAt") dates.push(child);
          else checkRanges(child);
        };
        node.clauses.forEach(collect);
        const from = dates.flatMap((d) => (d.from ? [Date.parse(d.from)] : []));
        const to = dates.flatMap((d) => (d.to ? [Date.parse(d.to)] : []));
        if (from.some((start) => to.some((end) => start > end)))
          throw Error("日時の開始と終了を確認してください。");
      } else if (node.type === "or") node.clauses.forEach(checkRanges);
      else if (node.type === "not") checkRanges(node.clause);
    };
    const maskRegex = (node: InputCondition): unknown =>
      node.type === "regex"
        ? { type: "text", value: "正規表現" }
        : node.type === "and" || node.type === "or"
          ? { ...node, clauses: node.clauses.map(maskRegex) }
          : node.type === "not"
            ? { ...node, clause: maskRegex(node.clause) }
            : node;
    const validation = parseCondition(maskRegex(condition), attachmentExtensions);
    if (!validation.ok)
      throw Error(validation.issues[0]?.message ?? "検索条件を確認してください。");
    checkRanges(condition);
    return { ok: true, condition, history, includeThreads };
  } catch (error) {
    return {
      ok: false,
      message: error instanceof Error ? error.message : "検索条件を確認してください。",
    };
  }
}
