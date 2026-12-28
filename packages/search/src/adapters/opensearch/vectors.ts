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
async function send(url: URL, method: string, body?: unknown) {
  return fetch(url, {
    method,
    headers: { "content-type": "application/json" },
    redirect: "error",
    signal: AbortSignal.timeout(15000),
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
