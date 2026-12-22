import { existsSync } from "node:fs";
import { expect } from "@playwright/test";
import {
  type CapturePlace,
  type Guild,
  type Node,
  type Selection,
  searchScope,
} from "../../packages/scope/src/index.js";
import { Given, Then, When } from "../fixtures.ts";
import type { Exporter, ExporterModule, ExportOutcome, ExportRequest } from "./target.contract.ts";

async function load(): Promise<ExporterModule> {
  const file = new URL("../../apps/web/src/features/export/exporter.ts", import.meta.url);
  expect(existsSync(file), "書き出し対象の状態管理 (exporter.ts) が未実装です").toBe(true);
  return import(file.href);
}

const node = (
  id: string,
  name: string,
  kind: Node["kind"],
  parentId: string | null,
  extra: Partial<Node> = {},
): Node => ({ id, name, kind, parentId, rule: "inherit", accessible: true, ...extra });
const server = (id: string, name: string, nodes: Node[], extra: Partial<Guild> = {}): Guild => ({
  id,
  name,
  enabledSince: null,
  nodes,
  ...extra,
});
const guilds = [
  server("1", "サーバーA", [
    node("10", "交流", "category", null),
    node("11", "雑談", "channel", "10"),
    node("12", "昼の部", "thread", "11"),
    node("13", "夜の部", "thread", "11"),
  ]),
  server("2", "サーバーB", [
    node("20", "交流", "category", null, { rule: "exclude" }),
    node("21", "雑談", "channel", "20", { accessible: false }),
    node("22", "会計", "channel", null),
  ]),
  server("3", "サーバーC", [
    node("31", "雑談", "channel", null),
    node("32", "連絡", "channel", null),
  ]),
  server(
    "4",
    "サーバーD",
    [
      node("41", "雑談", "channel", null, { removed: true }),
      node("42", "昼の部", "thread", "41", { removed: true }),
      node("43", "夜の部", "thread", "41"),
    ],
    { source: "left" },
  ),
];
// One matching post per place of the documented example, and one post elsewhere that never matches.
const festival = ["1/11", "1/12", "1/13", "2/21", "3/31", "4/41"];
const other = ["2/22", "3/32", "4/42", "4/43"];
const post = (place: string) => `post-${place}`;
const key = (place: CapturePlace) => `${place.guildId}/${place.channelId}`;
const select = (guildId: string, nodeId: string | null): Selection => ({ guildId, nodeId });

const condition = { synthetic: "学祭" };
function search(roots: Selection[], includeThreads = true, indexPending = false) {
  const { places } = searchScope(guilds, roots, { includeThreads });
  return {
    selection: roots,
    condition,
    places,
    includeThreads,
    includeHistory: true,
    indexPending,
  };
}
// Stands in for the server: resolves only what the screen handed over.
function exported(request: ExportRequest) {
  if (request.kind === "search")
    return request.places
      .map(key)
      .filter((p) => festival.includes(p))
      .map(post);
  const { places, unknown } = searchScope(guilds, request.selection);
  expect(unknown).toEqual([]);
  return places
    .map(key)
    .filter((p) => [...festival, ...other].includes(p))
    .map(post);
}

type Context = {
  exporter: Exporter;
  requests: { request: ExportRequest; signal: AbortSignal }[];
  outcome: Promise<ExportOutcome>;
  finish: (outcome: ExportOutcome) => void;
  started?: Promise<boolean>;
  repeated?: boolean;
  found: string[];
  unauthorized: number;
};
const contexts = new WeakMap<object, Context>();
function context(scenario: object) {
  const found = contexts.get(scenario);
  if (!found) throw Error("書き出しの前提が用意されていません");
  return found;
}
const shown = ({ exporter }: Context) => exporter.snapshot().places.map(key).sort();
const only = ({ requests }: Context) => {
  expect(requests).toHaveLength(1);
  return (requests[0] as Context["requests"][number]).request;
};
const complete: ExportOutcome = {
  status: "saved",
  missingFiles: [],
  indexPending: false,
};
async function run(state: Context, outcome: ExportOutcome) {
  const started = state.exporter.start();
  state.finish(outcome);
  expect(await started).toBe(true);
}

Given(
  "サーバーAからDに同名の「雑談」があり、Aの「雑談」には2つのスレッドがある",
  async ({ scope }) => {
    const { createExporter } = await load();
    let finish!: Context["finish"];
    const outcome = new Promise<ExportOutcome>((resolve) => {
      finish = resolve;
    });
    const requests: Context["requests"] = [];
    const state: Context = {
      requests,
      outcome,
      finish,
      found: [],
      unauthorized: 0,
      exporter: createExporter({
        guilds: () => guilds,
        gateway: (request, signal) => {
          requests.push({ request: structuredClone(request), signal });
          return outcome;
        },
        onUnauthorized: () => {
          state.unauthorized++;
        },
      }),
    };
    contexts.set(scope, state);
  },
);

When(
  "A全体、Aの「雑談」、Bのカテゴリ、Cの「雑談」、Dの1スレッドを書き出す対象に選ぶ",
  ({ scope }) => {
    const { exporter } = context(scope);
    exporter.toggle("1", "11");
    exporter.toggle("1", null);
    exporter.toggle("2", "20");
    exporter.toggle("3", "31");
    exporter.toggle("4", "42");
  },
);
const chosen = ["1/11", "1/12", "1/13", "2/21", "3/31", "4/42"];
Then(
  "取得から除外した場所も含めて{int}か所が並び、同名の場所をサーバーと階層で見分けられる",
  ({ scope }, count: number) => {
    const state = context(scope);
    expect(shown(state)).toEqual(chosen);
    expect(shown(state)).toHaveLength(count);
    const labels = new Map(state.exporter.snapshot().places.map((p) => [key(p), p.label]));
    expect(new Set(labels.values()).size).toBe(count);
    expect(labels.get("1/12")).toMatch(/サーバーA.*交流.*雑談.*昼の部/);
    expect(labels.get("2/21")).toMatch(/サーバーB.*交流.*雑談/);
    expect(labels.get("4/42")).toMatch(/サーバーD.*雑談.*昼の部/);
  },
);
When("対象を確かめて書き出す", async ({ scope }) => {
  const state = context(scope);
  expect(state.exporter.snapshot().problem).toBeNull();
  await run(state, complete);
});
Then("確かめた場所にある投稿だけが1件ずつ書き出される", ({ scope }) => {
  expect(exported(only(context(scope))).sort()).toEqual(chosen.map(post));
});

const ranges: Record<string, { roots: Selection[]; includeThreads?: boolean; found: string[] }> = {
  既定: { roots: [select("1", "11")], found: ["1/11", "1/12", "1/13"] },
  スレッドを除外: { roots: [select("1", "11")], includeThreads: false, found: ["1/11"] },
  Aの雑談と配下の1スレッド: {
    roots: [select("1", "11"), select("1", "12")],
    found: ["1/11", "1/12", "1/13"],
  },
  "1スレッドだけ": { roots: [select("1", "12")], found: ["1/12"] },
  AとBの雑談: {
    roots: [select("1", "11"), select("2", "21")],
    found: ["1/11", "1/12", "1/13", "2/21"],
  },
};
const range = (name: string) => {
  const found = ranges[name];
  if (!found) throw Error(`未定義の範囲: ${name}`);
  return found;
};
When(/^「(.+)」を履歴も含めて検索し、検索結果を書き出す$/, async ({ scope }, name: string) => {
  const state = context(scope);
  const { roots, includeThreads, found } = range(name);
  state.found = found;
  // The page on screen is not part of the handover, so nothing can narrow the export to it.
  const confirmed = search(roots, includeThreads);
  state.exporter.chooseSearch(confirmed);
  expect(shown(state)).toEqual(confirmed.places.map(key).sort());
  await run(state, complete);
  const { indexPending: _, ...handed } = confirmed;
  expect(only(state)).toEqual({ kind: "search", ...handed });
});
Then(
  "スレッドの扱いと履歴の指定を含む条件が変わらず、{int}か所の範囲がそのまま渡る",
  ({ scope }, count: number) => {
    const state = context(scope);
    const ids = exported(only(state)).sort();
    expect(ids).toHaveLength(count);
    expect(ids).toEqual(state.found.map(post));
  },
);

Given("Cの「雑談」を書き出す対象に選んでいる", ({ scope }) => {
  context(scope).exporter.toggle("3", "31");
});
When("検索結果の書き出しに切り替える", ({ scope }) => {
  context(scope).exporter.chooseSearch(search([select("1", "11")]));
});
Then("確かめる場所は検索した範囲だけになる", ({ scope }) => {
  const state = context(scope);
  expect(state.exporter.snapshot().source).toBe("search");
  expect(shown(state)).toEqual(["1/11", "1/12", "1/13"]);
});
When("階層の選択に戻す", ({ scope }) => {
  context(scope).exporter.choosePlaces();
});
Then("確かめる場所はCの「雑談」だけになる", ({ scope }) => {
  const state = context(scope);
  expect(state.exporter.snapshot()).toMatchObject({
    source: "places",
    selection: [select("3", "31")],
  });
  expect(shown(state)).toEqual(["3/31"]);
});

When("書き出す対象が「{word}」の状態で書き出そうとする", async ({ scope }, target: string) => {
  const state = context(scope);
  if (target === "見つからない場所") {
    // A known place next to an unknown one must not be exported alone.
    state.exporter.toggle("3", "31");
    state.exporter.toggle("3", "99");
  } else if (target === "範囲が空の検索") state.exporter.chooseSearch(search([]));
  else expect(target).toBe("選択なし");
  // An unexpected start would otherwise wait for a response.
  state.finish(complete);
  state.repeated = await state.exporter.start();
});
Then("書き出しを始めず、対象を選び直す案内が出る", ({ scope }) => {
  const state = context(scope);
  expect(state.repeated).toBe(false);
  expect(state.requests).toEqual([]);
  expect(state.exporter.snapshot().problem).toMatch(/選|範囲/);
});

Given("Cの「雑談」の書き出しが応答を待っている", ({ scope }) => {
  const state = context(scope);
  state.exporter.toggle("3", "31");
  state.started = state.exporter.start();
  expect(state.exporter.snapshot().pending).toBe(true);
});
When("応答を待つ間に対象を追加し、もう一度書き出そうとする", async ({ scope }) => {
  const state = context(scope);
  state.exporter.toggle("1", null);
  state.exporter.chooseSearch(search([select("1", "11")]));
  const again = state.exporter.start();
  state.finish(complete);
  state.repeated = await again;
  expect(await state.started).toBe(true);
});
Then("書き出しは1回だけで、始めたときの対象が保たれる", ({ scope }) => {
  const state = context(scope);
  expect(state.repeated).toBe(false);
  expect(only(state)).toEqual({ kind: "places", selection: [select("3", "31")] });
  expect(shown(state)).toEqual(["3/31"]);
});

const outcomes: Record<string, ExportOutcome> = {
  欠けなし: complete,
  添付2件が未保存: {
    status: "saved",
    missingFiles: [
      { messageId: "1", attachmentId: "1", name: "a", status: "missing" },
      { messageId: "2", attachmentId: "2", name: "b", status: "missing" },
    ],
    indexPending: false,
  },
  索引の反映待ち: { status: "saved", missingFiles: [], indexPending: true },
  欠けの有無が不明: { status: "unverified" },
  途中で中断: { status: "interrupted" },
  場所が見つからない: { status: "unknown" },
  通信できない: { status: "unavailable" },
};
const messages: Record<string, RegExp> = {
  欠けなし: /保存しました/,
  添付2件が未保存: /2件/,
  索引の反映待ち: /反映待ち/,
  欠けの有無が不明: /manifest\.json/,
  途中で中断: /中断/,
  場所が見つからない: /場所|範囲|対象/,
  通信できない: /通信/,
};
const results = {
  保存完了: "complete",
  一部が欠けている: "partial",
  ZIP内で要確認: "unverified",
  保存していない: "failed",
} as const;
When("書き出しが「{word}」で終わる", async ({ scope }, name: string) => {
  const outcome = outcomes[name];
  if (!outcome) throw Error(`未定義の結果: ${name}`);
  const state = context(scope);
  await run(state, outcome);
  expect(state.exporter.snapshot().result?.message).toMatch(messages[name] as RegExp);
});
Then(
  /^結果は「(.+)」と分かり、同じ対象でもう一度書き出せる$/,
  async ({ scope }, name: keyof typeof results) => {
    const state = context(scope);
    const view = state.exporter.snapshot();
    expect(view.result?.kind).toBe(results[name]);
    if (name === "保存していない" || name === "ZIP内で要確認")
      expect(view.result?.message).not.toMatch(/保存しました/);
    expect(view).toMatchObject({ pending: false, problem: null });
    // Never resend by itself. The administrator decides, and the target is still there.
    expect(state.requests).toHaveLength(1);
    expect(await state.exporter.start()).toBe(true);
    expect(state.requests[1]?.request).toEqual(state.requests[0]?.request);
  },
);

When("索引の反映待ちがある検索結果を書き出す対象にする", ({ scope }) => {
  context(scope).exporter.chooseSearch(search([select("1", "11")], true, true));
});
Then("書き出す前に、まだ検索に出ない投稿があると分かる", ({ scope }) => {
  const state = context(scope);
  expect(state.requests).toEqual([]);
  expect(state.exporter.snapshot()).toMatchObject({
    caution: expect.stringContaining("反映待ち"),
    problem: null,
  });
  // The notice belongs to that search, not to the places chosen by hand.
  state.exporter.choosePlaces();
  expect(state.exporter.snapshot().caution).toBeNull();
});

When("書き出し中に「{word}」で閲覧できなくなる", async ({ scope }, reason: string) => {
  const state = context(scope);
  if (reason === "権限喪失") state.finish({ status: "unauthorized" });
  else {
    state.exporter.invalidateSession();
    expect(state.requests[0]?.signal.aborted).toBe(true);
    expect(state.exporter.snapshot()).toMatchObject({
      source: "places",
      selection: [],
      places: [],
      pending: false,
      result: null,
    });
    state.finish(complete);
  }
  expect(await state.started).toBe(false);
  expect(state.unauthorized).toBe(reason === "権限喪失" ? 1 : 0);
});
Then("書き出しを止めて対象と結果を取り除き、遅れて応答が届いても復活しない", ({ scope }) => {
  const state = context(scope);
  expect(state.exporter.snapshot()).toMatchObject({
    source: "places",
    selection: [],
    places: [],
    pending: false,
    result: null,
  });
  expect(state.requests).toHaveLength(1);
});
