// Throwaway prototype for measurement only: parse a small regex subset, emit Lucene syntax,
// count positions / DFA states, and match in linear time.
type Range = [number, number];
export type Node =
  | { t: "set"; r: Range[] }
  | { t: "cat"; n: Node[] }
  | { t: "alt"; n: Node[] }
  | { t: "rep"; n: Node; min: number; max: number };
export type Branch = { start: boolean; end: boolean; node: Node };
export class Bad extends Error {
  code: string;
  constructor(code: string, m: string) {
    super(m);
    this.code = code;
  }
}
const MAX = 0x10ffff;
const cls: Record<string, Range[]> = {
  d: [[48, 57]],
  w: [
    [48, 57],
    [65, 90],
    [95, 95],
    [97, 122],
  ],
  s: [
    [9, 13],
    [32, 32],
    [0x3000, 0x3000],
  ],
};
const norm = (r: Range[]) => {
  const out: Range[] = [];
  for (const [a, b] of [...r].sort((x, y) => x[0] - y[0])) {
    const l = out.at(-1);
    if (l && a <= l[1] + 1) l[1] = Math.max(l[1], b);
    else out.push([a, b]);
  }
  return out;
};
const invert = (r: Range[]) => {
  const out: Range[] = [];
  let at = 0;
  for (const [a, b] of norm(r)) {
    if (a > at) out.push([at, a - 1]);
    at = b + 1;
  }
  if (at <= MAX) out.push([at, MAX]);
  return out;
};
export function parse(src: string): Branch[] {
  const c = [...src];
  let i = 0;
  const bad = (m: string) => new Bad("invalid_regex", m);
  const esc = (): Range[] => {
    const x = c[++i];
    if (x === undefined) throw bad("末尾の \\");
    i++;
    if (cls[x]) return cls[x];
    if (x === "n") return [[10, 10]];
    if (x === "t") return [[9, 9]];
    if (/[A-Za-z0-9]/.test(x)) throw new Bad("unsupported_regex", "\\" + x);
    const p = x.codePointAt(0)!;
    return [[p, p]];
  };
  const klass = (): Node => {
    i++;
    const neg = c[i] === "^";
    if (neg) i++;
    const r: Range[] = [];
    while (c[i] !== "]") {
      if (c[i] === undefined) throw bad("] がない");
      const lo =
        c[i] === "\\" ? esc() : [[c[i]!.codePointAt(0)!, c[i++]!.codePointAt(0)!] as Range];
      if (c[i] === "-" && c[i + 1] !== "]" && c[i + 1] !== undefined) {
        i++;
        const hi =
          c[i] === "\\" ? esc() : [[c[i]!.codePointAt(0)!, c[i++]!.codePointAt(0)!] as Range];
        if (
          lo.length > 1 ||
          hi.length > 1 ||
          lo[0]![0] !== lo[0]![1] ||
          hi[0]![0] !== hi[0]![1] ||
          lo[0]![0] > hi[0]![0]
        )
          throw bad("範囲が逆");
        r.push([lo[0]![0], hi[0]![0]]);
      } else r.push(...lo);
    }
    i++;
    if (!r.length) throw bad("空の文字クラス");
    return { t: "set", r: neg ? invert(r) : norm(r) };
  };
  const cat = (top: boolean): Branch => {
    const n: Node[] = [];
    let start = false,
      end = false;
    if (top && c[i] === "^") (start = true), i++;
    while (i < c.length && c[i] !== "|" && c[i] !== ")") {
      const x = c[i]!;
      if (x === "$" && top && (i + 1 === c.length || c[i + 1] === "|")) {
        end = true;
        i++;
        break;
      }
      if (x === "^" || x === "$") throw new Bad("unsupported_regex", x + "の位置");
      if ("*+?{".includes(x)) throw bad("繰り返す対象がない");
      if (x === "}" || x === "]") throw bad("対応しない" + x);
      let a: Node;
      if (x === "(") {
        i++;
        if (c[i] === "?") throw new Bad("unsupported_regex", "(?");
        a = { t: "alt", n: alt(false).map((b) => b.node) };
        if (c[i] !== ")") throw bad(") がない");
        i++;
      } else if (x === "[") a = klass();
      else if (x === "\\") a = { t: "set", r: esc() };
      else if (x === ".") i++, (a = { t: "set", r: invert([[10, 10]]) });
      else {
        const p = x.codePointAt(0)!;
        i++;
        a = { t: "set", r: [[p, p]] };
      }
      const q = c[i];
      if (q && "*+?{".includes(q)) {
        let min = q === "+" ? 1 : 0,
          max = q === "?" ? 1 : Infinity;
        if (q === "{") {
          const m = /^\{(\d+)(,(\d*))?\}/.exec(c.slice(i, i + 20).join(""));
          if (!m) throw bad("回数の指定");
          min = Number(m[1]);
          max = m[2] ? (m[3] ? Number(m[3]) : Infinity) : min;
          if (max < min) throw bad("回数が逆");
          i += m[0].length;
        } else i++;
        if (c[i] && "*+?{".includes(c[i]!)) throw new Bad("unsupported_regex", "最短一致など");
        a = { t: "rep", n: a, min, max };
      }
      n.push(a);
    }
    if (!n.length && !(start && end)) throw bad("空の選択肢");
    return { start, end, node: { t: "cat", n } };
  };
  const alt = (top: boolean): Branch[] => {
    const out = [cat(top)];
    while (c[i] === "|") i++, out.push(cat(top));
    return out;
  };
  const out = alt(true);
  if (i < c.length) throw bad("対応しない" + c[i]);
  return out;
}
export const positions = (n: Node): number =>
  n.t === "set"
    ? 1
    : n.t === "rep"
      ? positions(n.n) * Math.max(1, n.max === Infinity ? n.min + (n.min ? 0 : 1) : n.max)
      : n.n.reduce((s, x) => s + positions(x), 0);
const ch = (p: number) => {
  const s = String.fromCodePoint(p);
  return /[\p{L}\p{N}]/u.test(s) || p === 10 || p === 9 || p > 127 || p < 32 ? s : "\\" + s;
};
export const lucene = (n: Node): string =>
  n.t === "set"
    ? !n.r.length
      ? "." // Candidate superset; the authoritative matcher rejects the empty set.
      : n.r.length === 1 && n.r[0]![0] === n.r[0]![1]
        ? ch(n.r[0]![0])
        : n.r.at(-1)![1] === MAX && n.r[0]![0] === 0
          ? invert(n.r).length
            ? "[^" + invert(n.r).map(rg).join("") + "]"
            : "."
          : "[" + n.r.map(rg).join("") + "]"
    : n.t === "rep"
      ? "(" +
        lucene(n.n) +
        ")" +
        (n.max === Infinity
          ? n.min === 0
            ? "*"
            : n.min === 1
              ? "+"
              : `{${n.min},}`
          : `{${n.min},${n.max}}`)
      : n.t === "alt"
        ? "(" + n.n.map(lucene).join("|") + ")"
        : n.n.length
          ? n.n.map(lucene).join("")
          : "()";
const special = (p: number) => '\\]^-["&~'.includes(String.fromCodePoint(p));
// Lucene does not read an escaped character as the end of a range, so peel those off.
const rg = ([a, b]: Range): string => {
  if (a > b) return "";
  if (special(a)) return "\\" + String.fromCodePoint(a) + rg([a + 1, b]);
  if (special(b)) return "\\" + String.fromCodePoint(b) + rg([a, b - 1]);
  return a === b
    ? String.fromCodePoint(a)
    : String.fromCodePoint(a) + "-" + String.fromCodePoint(b);
};
// Branches that share anchors go into one group: separate ".*(x).*" branches multiply DFA states.
export const groups = (b: Branch[]): Branch[] => {
  const m = new Map<string, Branch>();
  for (const x of b) {
    const k = `${x.start}${x.end}`,
      g = m.get(k);
    if (g) (g.node as any).n.push(x.node);
    else m.set(k, { ...x, node: { t: "alt", n: [x.node] } });
  }
  return [...m.values()];
};
export const query = (b: Branch[]) =>
  groups(b)
    .map((x) => (x.start ? "" : ".*") + lucene(x.node) + (x.end ? "" : ".*"))
    .join("|");

// Bound the exact number of states allocated by go(), saturating before arithmetic grows.
export const NFA_STATE_LIMIT = 4096;
export class NfaLimitError extends Error {
  constructor() {
    super("正規表現のNFA構築上限を超えました");
    this.name = "NfaLimitError";
  }
}
const saturatedAdd = (a: number, b: number) => Math.min(NFA_STATE_LIMIT + 1, a + b);
const saturatedMul = (a: number, b: number) => Math.min(NFA_STATE_LIMIT + 1, a * b);
const nfaCost = (n: Node): number => {
  if (n.t === "set") return 2;
  if (n.t === "cat") return n.n.reduce((sum, child) => saturatedAdd(sum, nfaCost(child)), 0);
  if (n.t === "alt")
    return n.n.reduce((sum, child) => saturatedAdd(sum, saturatedAdd(1, nfaCost(child))), 1);
  const copies = n.max === Infinity ? n.min + 1 : n.max;
  return saturatedAdd(n.max === Infinity ? 2 : 1, saturatedMul(copies, nfaCost(n.n)));
};
const nfaSize = (branches: Branch[]) =>
  branches.reduce(
    (sum, b) =>
      saturatedAdd(sum, saturatedAdd(1 + (b.start ? 0 : 4) + (b.end ? 0 : 4), nfaCost(b.node))),
    2,
  );
// Thompson NFA
type S = { r?: Range[]; to: number[]; eps: number[] };
export function nfa(branches: Branch[], charge: (cost?: number) => void = () => {}) {
  if (nfaSize(branches) > NFA_STATE_LIMIT) throw new NfaLimitError();
  const s: S[] = [];
  const add = () => {
    if (s.length >= NFA_STATE_LIMIT) throw new NfaLimitError();
    charge();
    return s.push({ to: [], eps: [] }) - 1;
  };
  const any: Node = { t: "set", r: [[0, MAX]] };
  const star = (n: Node): Node => ({ t: "rep", n, min: 0, max: Infinity });
  const go = (n: Node, a: number): number => {
    if (n.t === "set") {
      const b = add();
      const m = add();
      s[a]!.eps.push(m);
      s[m]!.r = n.r;
      s[m]!.to.push(b);
      return b;
    }
    if (n.t === "cat") return n.n.reduce((x, y) => go(y, x), a);
    if (n.t === "alt") {
      const e = add();
      for (const x of n.n) {
        const f = add();
        s[a]!.eps.push(f);
        s[go(x, f)]!.eps.push(e);
      }
      return e;
    }
    let at = a;
    for (let k = 0; k < n.min; k++) at = go(n.n, at);
    if (n.max === Infinity) {
      const l = add();
      s[at]!.eps.push(l);
      const e = go(n.n, l);
      s[e]!.eps.push(l);
      const o = add();
      s[l]!.eps.push(o);
      return o;
    }
    const e = add();
    s[at]!.eps.push(e);
    for (let k = n.min; k < n.max; k++) {
      at = go(n.n, at);
      s[at]!.eps.push(e);
    }
    return e;
  };
  const root = add(),
    end = add();
  for (const b of branches) {
    const f = add();
    s[root]!.eps.push(f);
    const n: Node = {
      t: "cat",
      n: [...(b.start ? [] : [star(any)]), b.node, ...(b.end ? [] : [star(any)])],
    };
    s[go(n, f)]!.eps.push(end);
  }
  const close = (xs: Iterable<number>) => {
    const seen = new Set<number>(xs);
    const st = [...seen];
    while (st.length) {
      charge();
      for (const e of s[st.pop()!]!.eps) {
        charge();
        if (!seen.has(e)) seen.add(e), st.push(e);
      }
    }
    return seen;
  };
  const step = (cur: Set<number>, p: number) => {
    const nx: number[] = [];
    for (const q of cur) {
      charge(1 + (s[q]!.r?.length ?? 0));
      if (s[q]!.r?.some(([a, b]) => p >= a && p <= b)) nx.push(...s[q]!.to);
    }
    return close(nx);
  };
  return { size: s.length, first: close([root]), step, end, s };
}
export class RegexTimeoutError extends Error {
  constructor() {
    super("正規表現の照合が時間または計算量の上限を超えました");
    this.name = "RegexTimeoutError";
  }
}
export type RegexMatchOptions = { deadline?: number; now?: () => number; budget?: number };
export function test(b: Branch[], text: string, options: RegexMatchOptions = {}) {
  const now = options.now ?? Date.now;
  const deadline = options.deadline ?? now() + 1000;
  let remaining = options.budget ?? 2_000_000;
  const charge = (cost = 1) => {
    remaining -= cost;
    if (remaining < 0 || now() >= deadline) throw new RegexTimeoutError();
  };
  charge();
  const m = nfa(b, charge);
  const cuts = [...new Set([0, ...m.s.flatMap((x) => x.r?.flatMap(([a, z]) => [a, z + 1]) ?? [])])]
    .filter((p) => p <= MAX)
    .sort((a, b) => a - b);
  charge(cuts.length + m.size);
  const key = (cur: Set<number>) =>
    [...cur]
      .filter((q) => m.s[q]!.r || q === m.end)
      .sort((a, b) => a - b)
      .join(",");
  type DState = { cur: Set<number>; next: Map<number, DState> };
  const first: DState = { cur: m.first, next: new Map() };
  const seen = new Map<string, DState>([[key(m.first), first]]);
  let state = first;
  for (const x of text) {
    charge();
    const p = x.codePointAt(0)!;
    let lo = 0,
      hi = cuts.length;
    while (lo + 1 < hi) {
      charge();
      const mid = (lo + hi) >>> 1;
      if (cuts[mid]! <= p) lo = mid;
      else hi = mid;
    }
    let next = state.next.get(lo);
    if (!next) {
      const cur = m.step(state.cur, p);
      charge(cur.size);
      const k = key(cur);
      next = seen.get(k);
      if (!next) {
        next = { cur, next: new Map() };
        seen.set(k, next);
      }
      state.next.set(lo, next);
    }
    state = next;
    if (!state.cur.size) return false;
  }
  charge();
  return state.cur.has(m.end);
}
export let effort = 0;
export function states(b: Branch[], cap: number, budget = 1e6) {
  // Matching builds the original branches; determinization builds grouped branches.
  if (nfaSize(b) > NFA_STATE_LIMIT) return Infinity;
  let m: ReturnType<typeof nfa>;
  try {
    m = nfa(groups(b));
  } catch (error) {
    if (error instanceof NfaLimitError) return Infinity;
    throw error;
  }
  const cuts = [
    ...new Set([0, ...m.s.flatMap((x) => x.r?.flatMap(([a, z]) => [a, z + 1]) ?? [])]),
  ].filter((p) => p <= MAX);
  const key = (x: Set<number>) =>
    [...x]
      .filter((q) => m.s[q]!.r || q === m.end)
      .sort((a, b) => a - b)
      .join();
  const seen = new Set<string>([key(m.first)]);
  const st = [m.first];
  effort = 0;
  while (st.length) {
    const cur = st.pop()!;
    effort += cur.size;
    if (effort > budget) return Infinity;
    for (const p of cuts) {
      const n = m.step(cur, p);
      if (!n.size) continue;
      const k = key(n);
      if (!seen.has(k)) {
        seen.add(k);
        if (seen.size > cap) return Infinity;
        st.push(n);
      }
    }
  }
  return seen.size;
}
