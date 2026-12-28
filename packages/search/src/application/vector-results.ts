import { attachmentExtensions } from "@casru/archive";
import { type Guild, searchScope } from "@casru/scope";
import { type SearchCondition, type SearchPlace, satisfies } from "../domain/query.js";
import { RegexTimeoutError } from "../domain/regex.js";
import { validateSearchCondition } from "./query.js";
import type { SearchFailure, SearchPost, SearchScope } from "./search.js";

type Kind = "conversation" | "image";
type Space = { kind: Kind; profile: string; dimensions: number };
type Post = Omit<SearchPost, "source"> & { files: { id: string; name: string; size: number }[] };
type Ref = { post: Post; role: "primary" | "reply" | "image"; attachmentId?: string | undefined };
type Candidate = { id: string; refs: Ref[] };
export type VectorCriteria = {
  scope: SearchScope;
  kind: Kind;
  text: string;
  condition?: SearchCondition;
  order?: "relevance" | "oldest" | "newest";
  limit?: number;
};
export type VectorPorts = {
  guilds(): Promise<Guild[]>;
  model: {
    query(kind: Kind, text: string): Promise<number[]>;
    profile(kind: Kind): string;
    dimensions(kind: Kind): number;
  };
  candidates(place: SearchPlace, space: Space, ids?: string[]): Promise<Candidate[]>;
  scores(space: Space, vector: number[], ids: string[]): Promise<Map<string, number>>;
};
export type VectorHit = {
  id: string;
  score: number;
  posts: Post[];
  attachmentId?: string;
  at: Date;
};
type Result =
  { ok: true; hits: VectorHit[] } | SearchFailure | { ok: false; code: "invalid_query" };
type Ranked = { hit: VectorHit; primary: Set<string> };
function compare(a: Post, b: Post) {
  return (
    a.createdAt.getTime() - b.createdAt.getTime() ||
    a.id.length - b.id.length ||
    a.id.localeCompare(b.id)
  );
}
function rank(
  unit: Candidate,
  place: SearchPlace,
  kind: Kind,
  condition: SearchCondition | undefined,
  score: number,
  deadline: number,
): Ranked | undefined {
  const { refs } = unit;
  if (
    !refs.length ||
    refs.some(({ post }) => post.guildId !== place.guildId || post.channelId !== place.channelId)
  )
    return;
  const attachmentId = kind === "image" ? refs[0]?.attachmentId : undefined;
  const primary = new Set(refs.filter((r) => r.role === "primary").map((r) => r.post.id));
  if (kind === "image") {
    if (
      refs.length !== 1 ||
      refs[0]?.role !== "image" ||
      !attachmentId ||
      !refs[0].post.files.some((f) => f.id === attachmentId)
    )
      return;
  } else if (!primary.size || refs.some((r) => r.role === "image")) return;
  if (
    condition &&
    !refs.some(({ post }) => {
      const files = post.files
        .filter((f) => !attachmentId || attachmentId === f.id)
        .map((f) => ({ ...f, extensions: attachmentExtensions(f.name) }));
      const createdAt = post.createdAt.toISOString();
      return satisfies(
        {
          id: post.id,
          author: post.author,
          createdAt,
          content: post.content,
          files,
          edited: post.edited,
          deleted: !!post.deletedAt,
        },
        condition,
        { deadline },
      );
    })
  )
    return;
  const posts = refs.map((r) => r.post).sort(compare);
  const last = posts.at(-1);
  if (!last) return;
  return {
    primary,
    hit: {
      id: unit.id,
      posts,
      ...(attachmentId ? { attachmentId } : {}),
      score,
      at: last.createdAt,
    },
  };
}
function overlap(a: Set<string>, b: Set<string>) {
  let shared = 0;
  for (const id of a) if (b.has(id)) shared++;
  return shared * 2 > Math.max(a.size, b.size);
}
function group(rows: Ranked[], limit: number, order: VectorCriteria["order"]) {
  const chosen: Ranked[] = [];
  const images = new Set<string>();
  rows.sort(
    ({ hit: a }, { hit: b }) =>
      b.score - a.score || b.at.getTime() - a.at.getTime() || a.id.localeCompare(b.id),
  );
  for (const row of rows) {
    const { hit } = row;
    if (hit.attachmentId) {
      const key = hit.posts[0]?.id + "/" + hit.attachmentId;
      if (images.has(key)) continue;
      images.add(key);
    } else {
      // Compare with the original window only. Adding context must never extend the merge boundary.
      const match = chosen.find((other) => overlap(row.primary, other.primary));
      if (match) {
        const all = new Map([...match.hit.posts, ...hit.posts].map((p) => [p.id, p]));
        match.hit.posts = [...all.values()].sort(compare);
        if (hit.at > match.hit.at) match.hit.at = hit.at;
        continue;
      }
    }
    if (chosen.length < limit) chosen.push(row);
  }
  const hits = chosen.map((r) => r.hit);
  if (order === "newest" || order === "oldest")
    hits.sort((a, b) => (order === "oldest" ? 1 : -1) * (a.at.getTime() - b.at.getTime()));
  return hits;
}
export async function vectorResults(ports: VectorPorts, criteria: VectorCriteria): Promise<Result> {
  const { kind, scope, limit = 20, order = "relevance" } = criteria;
  if (
    !["conversation", "image"].includes(kind) ||
    typeof criteria.text !== "string" ||
    !criteria.text.trim() ||
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    limit > 100 ||
    !["relevance", "oldest", "newest"].includes(order)
  )
    return { ok: false, code: "invalid_query" };
  const filter =
    criteria.condition === undefined ? undefined : validateSearchCondition(criteria.condition);
  if (filter && !filter.ok) return { ok: false, code: "invalid_condition", issues: filter.issues };
  try {
    const { places, unknown } = searchScope(await ports.guilds(), scope.selection, {
      includeThreads: scope.includeThreads,
    });
    if (unknown.length || !places.length)
      return {
        ok: false,
        code: "invalid_scope",
        reason: unknown.length ? "unknown" : "empty",
        unknown,
      };
    const model = ports.model;
    const space = { kind, profile: model.profile(kind), dimensions: model.dimensions(kind) };
    const query = await model.query(kind, criteria.text);
    const rows: Ranked[] = [];
    const deadline = Date.now() + 30000;
    const batches = [];
    for (const place of places) {
      const ids = (await ports.candidates(place, space)).map((u) => u.id);
      if (ids.length) batches.push({ place, ids });
      if (Date.now() > deadline) return { ok: false, code: "timeout" };
    }
    if (!batches.length) return { ok: true, hits: [] };
    const scores = await ports.scores(
      space,
      query,
      batches.flatMap((b) => b.ids),
    );
    for (const { place, ids } of batches) {
      // Re-read immutable generation IDs after the external call to drop edits and erasures.
      const requested = new Set(ids);
      for (const unit of await ports.candidates(place, space, ids)) {
        if (!requested.has(unit.id)) continue;
        const score = scores.get(unit.id);
        if (score === undefined || !Number.isFinite(score))
          return { ok: false, code: "unavailable" };
        if (Date.now() > deadline) return { ok: false, code: "timeout" };
        const row = rank(unit, place, kind, filter?.condition, score, deadline);
        if (row) rows.push(row);
      }
    }
    return { ok: true, hits: group(rows, limit, order) };
  } catch (e) {
    return {
      ok: false,
      code:
        e instanceof RegexTimeoutError || (e instanceof Error && e.name === "TimeoutError")
          ? "timeout"
          : "unavailable",
    };
  }
}
