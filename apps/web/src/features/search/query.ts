import { validateSearchCondition } from "@casru/search/validation";
export type InputCondition =
  | { type: "and" | "or"; clauses: InputCondition[] }
  | { type: "not"; clause: InputCondition }
  | {
      type: "text" | "regex" | "author" | "attachmentName" | "attachmentExtension" | "messageId";
      value: string;
    }
  | { type: "createdAt"; from?: string; to?: string }
  | { type: "hasAttachment" | "edited" | "deleted"; value: boolean };
export type Method = "plain" | "semantic" | "image";
export type VectorOptions = {
  kind: "conversation" | "image";
  text: string;
  limit: number;
  order: "relevance" | "oldest" | "newest";
};
export type ParsedInput =
  | {
      ok: true;
      condition: InputCondition | null;
      vector?: VectorOptions;
      history: boolean;
      includeThreads: boolean;
    }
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
function parseOptions(input: string) {
  let history = false,
    includeThreads = true;
  const rawTokens = tokensOf(input);
  const flags = new Map<string, string>();
  let depth = 0;
  const tokens = rawTokens.filter((token, index) => {
    if (token === "(") depth++;
    if (token === ")") depth--;
    const setting = /^(semantic|image|limit|sort):(.*)$/i.exec(token);
    if (setting) {
      const key = setting[1]!.toLowerCase();
      if (
        depth ||
        flags.has(key) ||
        ["AND", "OR", "NOT"].includes(rawTokens[index - 1] ?? "") ||
        ["AND", "OR"].includes(rawTokens[index + 1] ?? "")
      )
        throw Error("検索方法・件数・順序は式の外で一度だけ指定してください。");
      flags.set(key, setting[2] ?? "");
      return false;
    }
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
  if (flags.has("image") && flags.has("semantic")) throw Error("検索方法を1つ選んでください。");
  const text = flags.get("image") ?? flags.get("semantic");
  if (text === undefined) {
    if (flags.has("limit") || flags.has("sort"))
      throw Error("件数と順序は意味検索・画像検索で使えます。");
    return { tokens, history, includeThreads };
  }
  if (!text.trim() || Array.from(text).length > 4096)
    throw Error("検索語を1〜4096文字で入力してください。");
  const size = flags.get("limit") ?? "20",
    order = flags.get("sort") ?? "relevance";
  if (!/^(?:[1-9][0-9]?|100)$/.test(size)) throw Error("件数は1〜100で指定してください。");
  if (order !== "relevance" && order !== "newest" && order !== "oldest")
    throw Error("順序は relevance・newest・oldest から選んでください。");
  const vector: VectorOptions = {
    kind: flags.has("image") ? "image" : "conversation",
    text,
    limit: Number(size),
    order,
  };
  return { tokens, history: false, includeThreads, vector };
}

export function searchIncludesThreads(input: string): boolean {
  try {
    return parseOptions(input).includeThreads;
  } catch {
    return true;
  }
}

export function parseSearchInput(input: string): ParsedInput {
  try {
    const { tokens, history, includeThreads, vector } = parseOptions(input);
    if (!tokens.length && vector)
      return { ok: true, condition: null, history, includeThreads, vector };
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
    const validation = validateSearchCondition(condition);
    if (!validation.ok)
      throw Error(validation.issues[0]?.message ?? "検索条件を確認してください。");
    checkRanges(condition);
    return { ok: true, condition, history, includeThreads, ...(vector ? { vector } : {}) };
  } catch (error) {
    return {
      ok: false,
      message: error instanceof Error ? error.message : "検索条件を確認してください。",
    };
  }
}

function terms(input: string) {
  const parts: string[] = [];
  let token = "",
    quoted = false,
    escaped = false;
  for (const c of input) {
    if (!quoted && /[\s()]/.test(c)) {
      if (token) parts.push(token);
      token = "";
      if (c === "(" || c === ")") parts.push(c);
      continue;
    }
    token += c;
    if (escaped) escaped = false;
    else if (quoted && c === "\\") escaped = true;
    else if (c === '"') quoted = !quoted;
  }
  if (token) parts.push(token);
  return parts;
}
export function methodControls(input: string) {
  const parts = terms(input).map((token) => {
    try {
      return tokensOf(token)[0] ?? token;
    } catch {
      return token;
    }
  });
  return {
    limit: parts.find((p) => /^limit:/i.test(p))?.slice(6) ?? "20",
    order: parts.find((p) => /^sort:/i.test(p))?.slice(5) ?? "relevance",
  };
}
export function methodOf(input: string): Method {
  const token = terms(input).find((t) => /^(image|semantic):/i.test(t));
  return !token ? "plain" : /^image:/i.test(token) ? "image" : "semantic";
}
export function setMethod(input: string, method: Method) {
  try {
    tokensOf(input);
  } catch {
    return input;
  }
  const parts = terms(input);
  const ix = parts.findIndex((t) => /^(image|semantic):/i.test(t));
  if (ix >= 0) {
    const text = parts[ix]!.slice(parts[ix]!.indexOf(":") + 1);
    parts[ix] =
      method === "plain"
        ? !text || text === '""'
          ? ""
          : text.startsWith('"')
            ? text
            : JSON.stringify(text)
        : method + ":" + text;
    return parts
      .filter((t) => method !== "plain" || !/^(limit|sort):/i.test(t))
      .join(" ")
      .trim();
  }
  if (method === "plain") return input;
  const first = parts.findIndex(
    (t) => (t.includes(":") && !t.startsWith('"')) || ["AND", "OR", "NOT", "(", ")"].includes(t),
  );
  const words = parts.splice(0, first < 0 ? parts.length : first);
  const text = words
    .map((word) => (word.startsWith('"') ? tokensOf(word)[0]?.slice(1) : word))
    .join(" ");
  return [method + ":" + JSON.stringify(text), ...parts].join(" ");
}
export function setOption(input: string, key: "sort" | "limit", value: string) {
  const parts = terms(input).filter((t) => !t.toLowerCase().startsWith(key + ":"));
  return [...parts, key + ":" + value].join(" ");
}
