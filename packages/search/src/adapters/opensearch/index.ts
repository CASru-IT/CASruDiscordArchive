import { isDeepStrictEqual } from "node:util";
import type { Write } from "../../application/sync.js";
import { definition } from "./mapping.js";

export { buildVersionQuery } from "./query.js";

type Notice = {
  kind: "transport" | "response" | "configuration" | "unavailable";
  status: number | null;
  sequence: string;
};
type Options = { request?: typeof fetch; report?: (notice: Notice) => void };
function endpoint(base: string, name: string) {
  if (!/^[a-z0-9][a-z0-9_-]*$/.test(name)) throw Error("索引名が不正です");
  return new URL("/" + name, base);
}
const headers = { "content-type": "application/json" };
export async function createIndex(base: string, name: string) {
  const response = await fetch(endpoint(base, name), {
    method: "PUT",
    headers,
    body: JSON.stringify(definition),
    redirect: "error",
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw Error("索引を作成できませんでした: " + response.status);
  }
  if (((await response.json()) as { acknowledged?: unknown })?.acknowledged !== true)
    throw Error("索引の作成を確認できませんでした");
}

export function writer(
  base: string,
  names: readonly string[],
  { request = fetch, report = (notice) => console.error("検索更新失敗", notice) }: Options = {},
): Write {
  if (!names.length) throw Error("書き込み先がありません");
  const targets = [...new Set(names)].map((name) => endpoint(base, name));
  return async (document, sequence) => {
    if (sequence < 0n || sequence > 9223372036854775807n) throw Error("依頼番号が範囲外です");
    const body = JSON.stringify(document);
    const signal = AbortSignal.timeout(10000);
    const results = await Promise.allSettled(
      targets.map(async (target) => {
        const url = new URL(target);
        if (!/^[0-9]+$/.test(document.id)) throw Error("投稿IDが不正です");
        url.pathname += "/_doc/" + document.id;
        url.searchParams.set("version", sequence.toString());
        url.searchParams.set("version_type", "external");
        let status: number | null = null;
        let kind: Notice["kind"] = "transport";
        try {
          const response = await request(url, {
            method: "PUT",
            body,
            headers,
            signal,
            redirect: "error",
          });
          status = response.status;
          kind = response.ok
            ? "response"
            : status === 429 || status >= 500
              ? "unavailable"
              : "configuration";
          const data = (await response.json()) as { result?: unknown; error?: { type?: unknown } };
          if (response.ok && (data?.result === "created" || data?.result === "updated")) return;
          if (status === 409 && data?.error?.type === "version_conflict_engine_exception") return;
        } catch {
          // Never log transport errors or OpenSearch responses: they can contain archived data.
        }
        report({ kind, status, sequence: sequence.toString() });
        throw Error("索引への反映を確認できませんでした");
      }),
    );
    const failure = results.find((r) => r.status === "rejected");
    if (failure) throw failure.reason;
  };
}

export class InvalidIndex extends Error {}

async function lookup(base: string, name: string) {
  const url = endpoint(base, name);
  url.pathname += "/_mapping";
  const response = await fetch(url, { signal: AbortSignal.timeout(5000), redirect: "error" });
  if (response.status === 404) {
    await response.body?.cancel();
    return false;
  }
  if (!response.ok) {
    await response.body?.cancel();
    throw Error("索引を確認できませんでした");
  }
  const indexes = (await response.json()) as Record<string, { mappings: unknown }>;
  const mappings = indexes[name]?.mappings;
  if (!mappings || typeof mappings !== "object") throw Error("マッピングを確認できません");
  if (!isDeepStrictEqual(mappings, definition.mappings))
    throw new InvalidIndex("索引定義が一致しません");
  return true;
}

export async function ensureIndex(base: string, name: string, create = true) {
  if (await lookup(base, name)) return;
  if (!create) throw new InvalidIndex("既存の索引がありません");
  try {
    await createIndex(base, name);
  } catch (error) {
    // A competing process may have created it even when our response was lost.
    if (!(await lookup(base, name))) throw error;
    return;
  }
  if (!(await lookup(base, name))) throw Error("作成した索引を確認できませんでした");
}

export function inspection(base: string, name: string) {
  const root = endpoint(base, name);
  async function post(path: string, body?: unknown) {
    const res = await fetch(root.href + path, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      redirect: "error",
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) {
      await res.body?.cancel();
      throw Error("索引を照合できません");
    }
    return (await res.json()) as {
      docs?: { _id: string; _source: unknown; error?: unknown }[];
      count?: number;
      _shards?: { failed: number };
    };
  }
  return {
    async documents(ids: string[]) {
      const { docs } = await post("/_mget", { ids });
      if (docs?.length !== ids.length || docs.some((doc, i) => doc.error || doc._id !== ids[i]))
        throw Error("索引の取得に失敗しました");
      return docs.map((doc) => doc._source);
    },
    async count() {
      const refresh = await post("/_refresh");
      if (refresh._shards?.failed !== 0) throw Error("索引を更新できません");
      const result = await post("/_count", {
        query: { bool: { must_not: [{ term: { erased: true } }] } },
      });
      if (result._shards?.failed !== 0 || typeof result.count !== "number")
        throw Error("件数を確認できません");
      return result.count;
    },
  };
}

export async function removeIndex(base: string, name: string) {
  const res = await fetch(endpoint(base, name), {
    method: "DELETE",
    redirect: "error",
    signal: AbortSignal.timeout(15000),
  });
  if (res.status === 404) {
    await res.body?.cancel();
    return;
  }
  if (!res.ok || !((await res.json()) as { acknowledged?: boolean }).acknowledged)
    throw Error("旧索引を削除できません");
}

export { searchIndex } from "./search.js";
