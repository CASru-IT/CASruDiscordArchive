import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { pack } from "./coverage-pack.ts";
import { featureRecord } from "./coverage-record.ts";
import { digest, type Records } from "./reach.ts";
import { absent, changesSince, collect, fetchRecords, merge } from "./record.ts";

const source =
  "const a = 1;\nfunction used() {\n  return a;\n}\nfunction idle() {\n  return a;\n}\n";
const starts = source
  .split("\n")
  .map((_, i, all) => all.slice(0, i).join("\n").length + (i ? 1 : 0));
function coverage(used: number) {
  const url = "file:///app/apps/api/dist/x.js";
  const block = (from: number, to: number, count: number, functionName: string) => ({
    functionName,
    ranges: [{ startOffset: from, endOffset: to, count }],
  });
  return JSON.stringify({
    result: [
      {
        url,
        functions: [
          block(0, source.length, 1, ""),
          block(starts[1] ?? 0, (starts[4] ?? 0) - 1, used, "used"),
          block(starts[4] ?? 0, source.length - 1, 0, "idle"),
        ],
      },
    ],
    "source-map-cache": {
      [url]: {
        lineLengths: source.split("\n").map((line) => line.length),
        data: {
          version: 3,
          sources: ["file:///app/apps/api/src/x.ts"],
          names: [],
          mappings: `AAAA${";AACA".repeat(7)}`,
        },
      },
    },
  });
}

it("feature ごとの記録を、実行した関数と読み込んだファイルにまとめる", () => {
  const raw = mkdtempSync(join(tmpdir(), "record-"));
  try {
    for (const [feature, used] of [
      ["web__live", 1],
      ["web__search", 0],
    ] as const) {
      mkdirSync(join(raw, "by", feature), { recursive: true });
      writeFileSync(join(raw, "by", feature, "coverage-1-0.json"), coverage(used));
    }
    writeFileSync(join(raw, "by", "web__search", "killed-1"), "");
    // A folder without any container record cannot speak for its feature.
    mkdirSync(join(raw, "by", "web__motion"));
    const records = collect(raw, ["/app"], () => source);
    expect(records.features).toEqual(["features/web/live.feature", "features/web/search.feature"]);
    expect(records.incomplete).toEqual(["features/web/search.feature"]);
    expect(records.files["apps/api/src/x.ts"]).toEqual({
      hash: digest(source),
      loaded: ["features/web/live.feature", "features/web/search.feature"],
      functions: [
        [2, 4, ["features/web/live.feature"]],
        [5, 7, []],
      ],
    });
  } finally {
    rmSync(raw, { recursive: true, force: true });
  }
});

it("担当ごとの記録を合わせ、版が食い違うファイルは使わない", () => {
  const part = (feature: string, hash: string): Records => ({
    features: [feature],
    incomplete: [],
    files: {
      "apps/api/src/x.ts": { hash, loaded: [feature], functions: [[2, 4, [feature]]] },
    },
  });
  expect(merge([part("a", "1"), part("b", "1")]).files["apps/api/src/x.ts"]).toEqual({
    hash: "1",
    loaded: ["a", "b"],
    functions: [[2, 4, ["a", "b"]]],
  });
  expect(merge([part("a", "1"), part("b", "2")]).files["apps/api/src/x.ts"]).toBeUndefined();
});

it("製品コードを node で動かすサービスはすべて記録する", () => {
  // A function only an unrecorded service runs would look like one nothing runs.
  const product = [
    ...readFileSync("compose.yaml", "utf8").matchAll(/^ {2}([\w-]+):\n((?: {4}.*\n)+)/gm),
  ]
    .filter(([, , body = ""]) => /command: \[node, (apps|packages)\//.test(body))
    .map(([, name]) => name);
  const recorded = readFileSync("compose.coverage.yaml", "utf8");
  expect(product.length).toBeGreaterThan(0);
  expect(product.filter((name) => !new RegExp(`^  ${name}:`, "m").test(recorded))).toEqual([]);
});

function folder(files: Record<string, string>) {
  const raw = mkdtempSync(join(tmpdir(), "record-"));
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(join(raw, name, ".."), { recursive: true });
    writeFileSync(join(raw, name), text);
  }
  return raw;
}

it("feature ごとに分けた記録も、通過の表示にまとめる", () => {
  const raw = folder({
    "by/web__live/coverage-1-0.json": coverage(1),
    "by/web__live/killed-1": "",
  });
  try {
    const result = pack(raw, "ui-1/3", ["/app"], "/app");
    expect(result).toMatchObject({ records: 1, killed: 1 });
    expect(Object.keys(result.files)).toEqual(["apps/api/src/x.ts"]);
    writeFileSync(join(raw, "by/web__live/failed"), "");
    expect(pack(raw, "ui-1/3", ["/app"], "/app").records).toBe(0);
  } finally {
    rmSync(raw, { recursive: true, force: true });
  }
});

it("どの feature のものか分からないコンテナの記録があれば、記録を作らない", () => {
  const raw = folder({
    "coverage-2-0.json": coverage(1),
    "by/web__live/coverage-1-0.json": coverage(0),
  });
  try {
    expect(() => collect(raw, ["/app"], () => source)).toThrow();
  } finally {
    rmSync(raw, { recursive: true, force: true });
  }
});

it("担当の記録が一つでも欠けていれば、欠けた担当を示す", () => {
  const all = ["ui-1-3", "ui-2-3", "ui-3-3", "integration-1-2", "integration-2-2"];
  expect(absent(all.map((name) => `${name}.json`))).toEqual([]);
  expect(absent(all.slice(1).map((name) => `${name}.json`))).toEqual(["ui-1/3"]);
});

it("モジュール直下の処理しかないファイルも、読み込んだ記録を残す", () => {
  // The compiled file ends with a comment that maps nowhere, so the module's end has no position.
  const url = "file:///app/apps/api/dist/y.js";
  const lines = ["run();", "//# sourceMappingURL=y.js.map"];
  const raw = folder({
    "by/web__live/coverage-1-0.json": JSON.stringify({
      result: [
        {
          url,
          functions: [
            {
              functionName: "",
              ranges: [{ startOffset: 0, endOffset: lines.join("\n").length, count: 1 }],
            },
          ],
        },
      ],
      "source-map-cache": {
        [url]: {
          lineLengths: lines.map((line) => line.length),
          data: {
            version: 3,
            sources: ["file:///app/apps/api/src/y.ts"],
            names: [],
            mappings: "AAAA",
          },
        },
      },
    }),
  });
  try {
    expect(collect(raw, ["/app"], () => "run();\n").files["apps/api/src/y.ts"]).toEqual({
      hash: digest("run();\n"),
      loaded: ["features/web/live.feature"],
      functions: [],
    });
  } finally {
    rmSync(raw, { recursive: true, force: true });
  }
});

it("シナリオの生成先から、その feature の記録の場所を決める", () => {
  const spec = "/work/.features-gen/features/web/live.feature.spec.js";
  expect(featureRecord("/raw", spec)).toBe("/raw/by/web__live");
  expect(featureRecord("/raw", "/work/tools/record.test.ts")).toBeUndefined();
});

it("比較元の記録を取得できなければ使わない", () => {
  const dir = mkdtempSync(join(tmpdir(), "records-"));
  const records = { features: ["a"], incomplete: [], files: {} };
  const github =
    (runs: unknown[], download: () => void) =>
    (_: string, ...args: string[]) => {
      if (args[0] === "api") return JSON.stringify({ workflow_runs: runs });
      download();
      return "";
    };
  const fetched = (runs: unknown[], download: () => void) =>
    fetchRecords(github(runs, download), "owner/name", "abc", dir);
  const save = () => {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "records.json"), JSON.stringify(records));
  };
  try {
    expect(fetched([{ id: 1 }], save)).toEqual(records);
    // What an earlier run left must not stand in for a missing or failed download.
    expect(fetched([], save)).toBeUndefined();
    expect(fetched([{ id: 1 }], () => {})).toBeUndefined();
    expect(
      fetched([{ id: 1 }], () => {
        throw Error("artifact not found");
      }),
    ).toBeUndefined();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it("比較元との差分は、変更前後の内容と変えた行を持つ", () => {
  const root = mkdtempSync(join(tmpdir(), "change-"));
  const git = (...args: string[]) => execFileSync("git", args, { cwd: root, encoding: "utf8" });
  try {
    git("init", "-q");
    writeFileSync(join(root, "a.ts"), "one\ntwo\n");
    writeFileSync(join(root, "gone.ts"), "x\n");
    git("add", ".");
    git("-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-qm", "base");
    const base = git("rev-parse", "HEAD").trim();
    writeFileSync(join(root, "a.ts"), "one\nchanged\n");
    writeFileSync(join(root, "new.ts"), "y\n");
    rmSync(join(root, "gone.ts"));
    const change = changesSince(base, root);
    expect(change("a.ts")).toEqual({
      before: "one\ntwo\n",
      after: "one\nchanged\n",
      hunks: [{ base: [2, 1], head: [2, 1] }],
    });
    expect(change("new.ts").before).toBeUndefined();
    expect(change("gone.ts").after).toBeUndefined();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
