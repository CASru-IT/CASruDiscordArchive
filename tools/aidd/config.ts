import { readFileSync } from "node:fs";
import { type Static, Type as t } from "typebox";
import { Value } from "typebox/value";

const closed = { additionalProperties: false };
const harness = t.Union([t.Literal("codex"), t.Literal("claude"), t.Literal("antigravity")]);
const identifier = t.String({ pattern: "^(?![-\\s])[^\\u0000-\\u001f\\u007f]+$" });
const entry = t.Object({ harness, model: identifier, effort: identifier }, closed);
const route = t.Array(entry);
const taskName = /^[a-z][a-z0-9._-]*$/;
export const configSchema = t.Object(
  {
    tasks: t.Record(t.String({ pattern: taskName.source }), route, closed),
    defaults: t.Optional(route),
    verifiedHarnesses: t.Optional(t.Array(harness, { uniqueItems: true })),
    timeoutSeconds: t.Optional(t.Integer({ minimum: 1, maximum: 2147483 })),
  },
  closed,
);
export type Candidate = Static<typeof entry>;
type Config = Static<typeof configSchema>;

function load(): Config {
  let raw: string;
  try {
    raw = readFileSync(".local/aidd.json", "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { tasks: {} };
    throw Error("個人設定 .local/aidd.json を読み込めません");
  }
  let config: unknown;
  try {
    config = JSON.parse(raw);
  } catch {
    throw Error("個人設定 .local/aidd.json のJSONが不正です");
  }
  if (!Value.Check(configSchema, config))
    throw Error("個人設定の形式を確認してください（pnpm aidd schema）");
  return config;
}

export function planFor(task: string | undefined) {
  if (!task || !taskName.test(task)) throw Error("委任する作業名を指定してください");
  const { tasks, defaults = [], verifiedHarnesses = [], timeoutSeconds = 180 } = load();
  const candidates = Object.hasOwn(tasks, task) ? (tasks[task] ?? []) : defaults;
  return { task, candidates, verifiedHarnesses, timeoutSeconds };
}
