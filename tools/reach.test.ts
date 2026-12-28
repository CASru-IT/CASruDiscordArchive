import { expect, it } from "vitest";
import { type Change, digest, hunks, type Records, reach } from "./reach.ts";

const path = "apps/api/src/example.ts";
const lines = [
  'import { a } from "./a.js";',
  "const limit = 10;",
  "",
  "export function save(x: number) {",
  "  return x + limit;",
  "}",
  "",
  "export function erase(x: number) {",
  "  // 消去",
  "  return x;",
  "}",
  "",
  "register(() => {",
  "  save(1);",
  "});",
  "",
  "function unused() {",
  "  return 0;",
  "}",
];
const before = `${lines.join("\n")}\n`;
const records: Records = {
  features: ["save", "erase", "live", "search", "other"],
  incomplete: [],
  files: {
    [path]: {
      hash: digest(before),
      loaded: ["save", "erase", "live", "search"],
      functions: [
        [4, 6, ["save"]],
        [8, 11, ["erase"]],
        [13, 15, ["live"]],
        [17, 19, []],
      ],
    },
  },
};
const all = ["erase", "live", "save", "search"];
// Replaces `length` lines starting at line `start` with the given ones. Length 0 inserts after it.
function change(start: number, length: number, ...added: string[]): Change {
  const next = [...lines];
  const at = length ? start - 1 : start;
  next.splice(at, length, ...added);
  const head: [number, number] = added.length ? [at + 1, added.length] : [at, 0];
  return {
    before,
    after: `${next.join("\n")}\n`,
    hunks: [{ base: [start, length] as [number, number], head }],
  };
}
const found = (edit: Change, from = records) => reach(from, path, edit);

it("関数の中の変更は、その関数を実行した feature だけを選ぶ", () => {
  expect(found(change(5, 1, "  return x - limit;"))).toEqual(["save"]);
  expect(found(change(4, 1, "export function save(x: number, y = 0) {"))).toEqual(["save"]);
  expect(found(change(9, 0, "  x += 1;"))).toEqual(["erase"]);
});

it("起動時に通る行の変更は、そのファイルを読み込んだ feature をすべて選ぶ", () => {
  expect(found(change(2, 1, "const limit = 20;"))).toEqual(all);
  expect(found(change(13, 1, "registerLater(() => {"))).toEqual(all);
  expect(found(change(11, 0, "save(2);"))).toEqual(all);
  // A comment replaced by a statement still runs something new.
  expect(found(change(3, 1, "save(3);"))).toEqual(all);
});

it("実行結果が変わらない変更と、誰も呼ばない追加では何も選ばない", () => {
  expect(found(change(9, 1, "  // 消去する"))).toEqual([]);
  expect(found(change(3, 0, "type Id = string;"))).toEqual([]);
  expect(found(change(5, 1, "  return x + limit; // 上限"))).toEqual([]);
  expect(found(change(11, 0, "", "export function added() {", "  return 1;", "}"))).toEqual([]);
  // Another name from a module this file already loads.
  expect(found(change(1, 1, 'import { a, c } from "./a.js";'))).toEqual([]);
  expect(found(change(18, 1, "  return 2;"))).toEqual([]);
});

it("複数の箇所の変更は和を取り、記録が欠けた feature は常に足す", () => {
  const two = {
    before,
    // The second replacement goes first: the first one would otherwise make its match.
    after: before.replace("return x;\n}", "return -x;\n}").replace("x + limit", "x"),
    hunks: [
      { base: [5, 1] as [number, number], head: [5, 1] as [number, number] },
      { base: [10, 1] as [number, number], head: [10, 1] as [number, number] },
    ],
  };
  expect(found(two)).toEqual(["erase", "save"]);
  expect(found(two, { ...records, incomplete: ["other"] })).toEqual(["erase", "other", "save"]);
});

it("記録を当てはめられない場合は全体にする理由を返す", () => {
  const edit = change(5, 1, "  return 0;");
  expect(found({ ...edit, before: `${before}// drift\n` })).toEqual(expect.any(String));
  expect(reach(records, "apps/api/src/unrecorded.ts", edit)).toEqual(expect.any(String));
  // Deleting a module changes what its importers load.
  expect(found({ ...edit, after: undefined })).toEqual(expect.any(String));
  // A new module runs only through files that change to import it.
  expect(reach(records, "apps/api/src/new.ts", { ...edit, before: undefined })).toEqual([]);
  // Comments alone need no record.
  expect(
    reach(records, "apps/api/src/unrecorded.ts", { before, after: `// x\n${before}`, hunks: [] }),
  ).toEqual([]);
});

it("git の差分の見出しから変更した行を読む", () => {
  const diff = "diff --git a/x b/x\n@@ -4 +4 @@\n-a\n+b\n@@ -11,0 +12,3 @@ f\n@@ -20,2 +23,0 @@\n";
  expect(hunks(diff)).toEqual([
    { base: [4, 1], head: [4, 1] },
    { base: [11, 0], head: [12, 3] },
    { base: [20, 2], head: [23, 0] },
  ]);
});

it("実行される変更を、コメントや型や import だけの変更と取り違えない", () => {
  // Another module behind the same name changes what the file does.
  expect(found(change(1, 1, 'import { a } from "./z.js";'))).toEqual(all);
  expect(found(change(3, 1, "/* 保存 */ save(3);"))).toEqual(all);
  const text = "const help = `\n使い方\n`;\n";
  const one: Records = {
    ...records,
    files: { [path]: { hash: digest(text), loaded: ["save"], functions: [] } },
  };
  // A line that looks like a comment is part of the value inside a template.
  const edit = {
    before: text,
    after: text.replace("使い方", "使い方\n// 追記"),
    hunks: [{ base: [2, 0] as [number, number], head: [3, 1] as [number, number] }],
  };
  expect(reach(one, path, edit)).toEqual(["save"]);
});

it("読み込みが増減する変更は、起動時の変更にする", () => {
  // Nothing else carries the top level of a module that was not loaded before.
  expect(found(change(1, 0, 'import { b } from "./b.js";'))).toEqual(all);
  const text = 'import "./register.js";\nexport const x = 1;\n';
  const one: Records = {
    ...records,
    files: { [path]: { hash: digest(text), loaded: ["save"], functions: [] } },
  };
  const removed = {
    before: text,
    after: "export const x = 1;\n",
    hunks: [{ base: [1, 1] as [number, number], head: [0, 0] as [number, number] }],
  };
  expect(reach(one, path, removed)).toEqual(["save"]);
});

it("すでに使われている名前の関数を足すと、起動時の変更にする", () => {
  // The new function takes the place of what the existing lines called.
  expect(found(change(11, 0, "", "function register(run: () => void) {", "  run();", "}"))).toEqual(
    all,
  );
});
