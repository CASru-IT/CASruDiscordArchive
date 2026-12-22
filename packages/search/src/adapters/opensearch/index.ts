import type { Write } from "../../application/sync.js";
import { definition } from "./mapping.js";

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
