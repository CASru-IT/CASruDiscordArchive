type Space = { kind: "image" | "conversation"; profile: string; dimensions: number };
type Target = Space & { id: string };
export function vectorIndexName(space: Space) {
  if (
    !["image", "conversation"].includes(space.kind) ||
    !/^[a-f0-9]{64}$/.test(space.profile) ||
    !Number.isSafeInteger(space.dimensions) ||
    space.dimensions < 1
  )
    throw Error("不正なベクトル設定");
  return "vectors-" + space.kind + "-" + space.dimensions + "-" + space.profile;
}
async function send(url: URL, method: string, body?: unknown, signal?: AbortSignal) {
  return fetch(url, {
    method,
    headers: { "content-type": "application/json" },
    redirect: "error",
    signal: signal
      ? AbortSignal.any([signal, AbortSignal.timeout(15000)])
      : AbortSignal.timeout(15000),
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
}
async function ensure(base: string, name: string, dimension: number) {
  const url = new URL("/" + name, base);
  const method = { name: "hnsw", engine: "faiss", space_type: "cosinesimil" };
  let response = await send(url, "GET");
  if (response.status === 404) {
    await response.body?.cancel();
    const created = await send(url, "PUT", {
      settings: { "index.knn": true, number_of_shards: 1, number_of_replicas: 0 },
      mappings: {
        dynamic: "strict",
        properties: {
          vector: { type: "knn_vector", dimension, method },
          erased: { type: "boolean" },
        },
      },
    });
    // Another writer may have created this index. Verify the actual mapping in either case.
    await created.body?.cancel();
    response = await send(url, "GET");
  }
  if (!response.ok) {
    await response.body?.cancel();
    throw Error("ベクトル索引がありません");
  }
  const index = (
    (await response.json()) as Record<
      string,
      {
        settings?: { index?: { knn?: string } };
        mappings?: {
          dynamic?: string;
          properties?: {
            erased?: { type: string };
            vector?: { type: string; dimension: number; method?: typeof method };
          };
        };
      }
    >
  )[name];
  const definition = index?.mappings?.properties?.vector;
  if (
    index?.settings?.index?.knn !== "true" ||
    index.mappings?.dynamic !== "strict" ||
    index.mappings.properties?.erased?.type !== "boolean" ||
    definition?.type !== "knn_vector" ||
    definition.dimension !== dimension ||
    definition.method?.engine !== method.engine ||
    definition.method?.name !== method.name ||
    definition.method?.space_type !== method.space_type
  )
    throw Error("ベクトル索引の定義が異なります");
}

// Score every requested generation. A distant neighbour may still add a post to a top conversation.
export async function vectorScores(
  base: string,
  space: Space,
  vector: number[],
  ids: string[],
  deadline: number,
  signal?: AbortSignal,
) {
  const name = vectorIndexName(space);
  const scores = new Map<string, number>();
  const batchSize = 4000;
  for (let start = 0; start < ids.length; start += batchSize) {
    signal?.throwIfAborted();
    if (Date.now() > deadline) throw new DOMException("検索時間を超えました", "TimeoutError");
    const values = ids.slice(start, start + batchSize);
    const response = await send(
      new URL("/" + name + "/_search", base),
      "POST",
      {
        size: values.length,
        _source: false,
        query: {
          script_score: {
            query: { bool: { filter: [{ ids: { values } }, { term: { erased: false } }] } },
            script: {
              source: "knn_score",
              lang: "knn",
              params: { field: "vector", query_value: vector, space_type: "cosinesimil" },
            },
          },
        },
      },
      signal,
    );
    if (!response.ok) {
      await response.body?.cancel();
      throw Error("ベクトルを検索できません");
    }
    const data = (await response.json()) as {
      _shards: { failed: number };
      timed_out: boolean;
      hits: { hits: { _id: string; _score: number }[] };
    };
    if (data.timed_out !== false || data._shards.failed !== 0) throw Error("検索結果が不完全です");
    for (const hit of data.hits.hits) scores.set(hit._id, hit._score);
  }
  return scores;
}

export async function indexedVectors(base: string, space: Space, ids: string[]) {
  const present = new Set<string>();
  if (!ids.length) return present;
  const name = vectorIndexName(space);
  await ensure(base, name, space.dimensions);
  for (let offset = 0; offset < ids.length; offset += 100) {
    const response = await send(new URL("/" + name + "/_mget", base), "POST", {
      ids: ids.slice(offset, offset + 100),
    });
    if (!response.ok) throw Error("索引を照合できません");
    const { docs } = (await response.json()) as {
      docs: {
        _id: string;
        found: boolean;
        error?: unknown;
        _source?: { erased: boolean; vector: number[] };
      }[];
    };
    for (const doc of docs) {
      if (doc.error) throw Error("索引を照合できません");
      if (
        doc.found &&
        doc._source?.erased === false &&
        doc._source.vector?.length === space.dimensions
      )
        present.add(doc._id);
    }
  }
  return present;
}

// A fresh immutable UUID per generation has exactly two external versions.
// Retain the second as a document: a physical DELETE has a finite conflict window.
export async function writeVector(base: string, target: Target, vector: number[] | null) {
  const name = vectorIndexName(target);
  if (!/^[a-f0-9-]{36}$/.test(target.id)) throw Error("生成物のIDが不正です");
  if (
    vector &&
    (vector.length !== target.dimensions ||
      !vector.every(Number.isFinite) ||
      !vector.some((v) => v !== 0))
  )
    throw Error("ベクトルが不正です");
  await ensure(base, name, target.dimensions);
  const url = new URL("/" + name + "/_doc/" + target.id, base);
  url.searchParams.set("version_type", "external_gte");
  url.searchParams.set("version", vector ? "1" : "2");
  url.searchParams.set("refresh", "true");
  const response = await send(url, "PUT", vector ? { vector, erased: false } : { erased: true });
  if (!response.ok) {
    await response.body?.cancel();
    throw Error("ベクトルを反映できません: " + response.status);
  }
  const result = (await response.json()) as { _shards?: { failed?: number }; _version?: number };
  if (result._shards?.failed !== 0 || result._version !== (vector ? 1 : 2))
    throw Error("ベクトル反映の未確認");
}
