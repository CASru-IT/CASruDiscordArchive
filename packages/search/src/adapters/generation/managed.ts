import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import type {
  ModelSettings,
  ModelTarget,
  Purpose,
  VisibleTarget,
} from "../../application/model-settings.js";
import {
  type Generation,
  type GenerationConfig,
  GenerationError,
  generation,
  resolve,
} from "./client.js";
import { endpoint, transport } from "./endpoint.js";

export { publicAddress } from "./endpoint.js";

type Event = Record<string, string | number>;
type Store = {
  read(): Promise<{ revision: number; data: string }>;
  save(revision: number, data: string, event: Event): Promise<boolean>;
  log(event: Event): Promise<void>;
  history(before?: string): Promise<Event[]>;
};
const purposes: Purpose[] = ["conversation", "image", "caption"];
const labels = { conversation: "会話", image: "画像", caption: "画像説明" };
const photo = {
  mime: "image/png",
  bytes: Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=",
    "base64",
  ),
};
function visible(rows: ModelTarget[]): VisibleTarget[] {
  return rows.map(({ key, version: _, ...row }) => ({ ...row, hasKey: !!key }));
}
function describe(rows: ModelTarget[]) {
  return (
    visible(rows)
      .map((r) =>
        [
          labels[r.purpose],
          r.url,
          r.model,

          r.dimensions ? r.dimensions + "次元" : "",
          "キー" + (r.hasKey ? "あり" : "なし"),
        ]
          .filter(Boolean)
          .join(" "),
      )
      .join("\n") || "未設定"
  );
}
function configOf(rows: ModelTarget[]): GenerationConfig {
  return Object.fromEntries(
    rows.map(({ purpose, key, ...row }) => [purpose, key ? { ...row, key } : row]),
  );
}
function initial() {
  const rows: ModelTarget[] = [];
  const path = process.env.GENERATION_CONFIG_FILE;
  if (!path) return rows;
  let config: GenerationConfig;
  try {
    config = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return rows;
  }
  for (const purpose of purposes) {
    try {
      const target = resolve(config, purpose);
      rows.push({
        purpose,
        url: target.base,
        model: target.model,
        version: target.version,
        dimensions: purpose === "caption" ? 0 : Number(target.dimensions),
        key: target.key,
      });
    } catch {
      // An incomplete purpose must not redirect its credentials or disable other purposes.
    }
  }
  return rows;
}
function audited(
  config: GenerationConfig,
  request: typeof fetch,
  actor: string,
  store: Store,
  testing = false,
): Generation {
  const client = generation(config, request, testing);
  async function run<T>(
    purpose: Purpose,
    operation: string,
    count: number,
    work: () => Promise<T>,
  ) {
    const start = Date.now();
    let result = "ok";
    try {
      return await work();
    } catch (e) {
      result = e instanceof GenerationError ? e.code : "unavailable";
      throw e;
    } finally {
      const target = config[purpose];
      await store.log({
        actor,
        action: testing ? "test" : "use",
        operation,
        purpose,
        model: target?.model ?? "",
        url: target?.url ?? "",
        count,
        ms: Date.now() - start,
        result,
      });
    }
  }
  return {
    ...client,
    conversations: (inputs) =>
      run("conversation", "build", inputs.length, () => client.conversations(inputs)),
    image: (file) => run("image", "build", 1, () => client.image(file)),
    caption: (file) => run("caption", "build", 1, () => client.caption(file)),
    query: (purpose, text, signal) =>
      run(purpose, "query", 1, () => client.query(purpose, text, signal)),
  };
}

export function managedGeneration(
  store: Store,
  secret: string,
  request?: typeof fetch,
): ModelSettings & { model(actor: string): Promise<Generation> } {
  const key = Buffer.from(hkdfSync("sha256", secret, "casru", "model-settings-v1", 32));
  function seal(rows: ModelTarget[]) {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", key, iv);
    const payload = Buffer.concat([cipher.update(JSON.stringify(rows), "utf8"), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), payload]).toString("base64");
  }
  function open(data: string): ModelTarget[] {
    const bytes = Buffer.from(data, "base64");
    const cipher = createDecipheriv("aes-256-gcm", key, bytes.subarray(0, 12));
    cipher.setAuthTag(bytes.subarray(12, 28));
    return JSON.parse(
      Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]).toString("utf8"),
    );
  }
  async function current() {
    const { revision, data } = await store.read();
    const fallback = initial();
    const local = [
      ...new Set([
        ...fallback.map((r) => r.url),
        ...(process.env.GENERATION_LOCAL_URLS ?? "")
          .split(",")
          .map((s) => s.trim().replace(/\/+$/, ""))
          .filter(Boolean),
      ]),
    ];
    return { revision, rows: revision ? open(data) : fallback, local };
  }
  type Pending = {
    token: string;
    revision: number;
    expires: number;
    data: string;
    changes: string;
  };
  const pending = new Map<string, Pending>();
  return {
    history: (before) => store.history(before),
    async view() {
      const { revision, rows, local } = await current();
      return { revision, targets: visible(rows), local };
    },
    async model(actor) {
      const { rows, local } = await current();
      return audited(configOf(rows), request ?? transport(local), actor, store);
    },
    async test(actor, revision, targets, reset = false) {
      pending.delete(actor);
      const state = await current();
      const fail = async (error: string) => {
        await store.log({ actor, action: "check", result: error });
        return { error, token: "", targets: [], changes: "" };
      };
      if (revision !== state.revision) return fail("conflict");
      if (!targets.length || new Set(targets.map((t) => t.purpose)).size !== targets.length)
        return fail("invalid");
      const rows: ModelTarget[] = [];
      const edits: string[] = [];
      try {
        for (const t of targets) {
          const { purpose } = t;
          const url = endpoint(t.url, state.local);
          const old = state.rows.find((r) => r.purpose === purpose);
          const key =
            t.key === undefined ? (old?.url === t.url ? old.key : undefined) : t.key || undefined;
          if (
            !purposes.includes(purpose) ||
            !t.model.trim() ||
            /[\r\n]/.test(t.model) ||
            (key && !/^[!-~]+$/.test(key))
          )
            throw Error();
          rows.push({
            purpose,
            url,
            model: t.model.trim(),
            version: reset ? randomBytes(16).toString("hex") : (old?.version ?? "1"),
            dimensions: 0,
            key,
          });
          if (old?.key !== key)
            edits.push(
              labels[purpose] + (key ? (old?.key ? "のキー変更" : "のキー登録") : "のキー削除"),
            );
        }
      } catch {
        return fail("invalid");
      }
      for (const old of state.rows)
        if (old.key && !rows.some((r) => r.purpose === old.purpose))
          edits.push(labels[old.purpose] + "のキー削除");
      const probe = configOf(rows);
      for (const purpose of ["image", "conversation"] as const) {
        const target = probe[purpose];
        if (target) delete target.dimensions;
      }
      if (reset) edits.push("全用途で既存のベクトル・画像説明を再利用しない");
      const model = audited(probe, request ?? transport(state.local), actor, store, true);
      for (const row of rows) {
        const { purpose } = row;
        try {
          if (purpose === "caption") await model.caption(photo);
          if (purpose === "image") await model.image(photo);
          if (purpose === "conversation") await model.conversations(["接続確認"]);
          if (purpose !== "caption") {
            await model.query(purpose, "接続確認");
            row.dimensions = model.dimensions(purpose);
          }
        } catch (e) {
          return fail(purpose + "." + (e instanceof GenerationError ? e.code : "unavailable"));
        }
      }
      const token = randomBytes(32).toString("hex");
      const changes = ["変更前", describe(state.rows), "変更後", describe(rows), ...edits].join(
        "\n",
      );
      for (const [id, item] of pending) if (item.expires <= Date.now()) pending.delete(id);
      pending.set(actor, {
        token,
        revision,
        expires: Date.now() + 300000,
        data: seal(rows),
        changes,
      });
      return { token, error: "", targets: visible(rows), changes };
    },
    async apply(actor, token, verified) {
      const item = pending.get(actor);
      await store.log({ actor, action: "reauth", result: verified ? "ok" : "denied" });
      if (!verified) return false;
      if (item && item.token === token && item.expires > Date.now()) {
        pending.delete(actor);
        if (
          await store.save(item.revision, item.data, {
            actor,
            action: "apply",
            result: "ok",
            changes: item.changes,
            revision: item.revision + 1,
          })
        )
          return true;
      }
      await store.log({ actor, action: "apply", result: "conflict" });
      return false;
    },
  };
}
