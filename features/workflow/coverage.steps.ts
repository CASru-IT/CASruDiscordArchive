import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect } from "@playwright/test";
import ts from "typescript";
import { Given, Then, When } from "../fixtures.ts";

const path = "packages/sample/src/judge.ts";
const source = [
  "export function judge(size: number): string {",
  "  if (size > 10) {",
  '    return "超過";',
  "  }",
  '  return "保存";',
  "}",
  'if (process.argv[3]) console.log("変えていない分岐");',
  "judge(Number(process.argv[2]));",
].join("\n");
const diff = `diff --git a/${path} b/${path}
--- a/${path}
+++ b/${path}
@@ -1,0 +1,5 @@
${source
  .split("\n")
  .slice(0, 5)
  .map((line) => `+${line}`)
  .join("\n")}
`;

Given("PRで、10バイトを超える添付を断る分岐を加えた", ({ coverage }) => {
  coverage.diff = diff;
});
async function measure(
  diff: string,
  sizes: Record<string, number[]>,
  expected: string[],
  killed = false,
) {
  const { changedLines, summarize } = await import("../../tools/coverage-report.ts");
  const { pack } = await import("../../tools/coverage-pack.ts");
  const root = realpathSync(mkdtempSync(join(tmpdir(), "casru-coverage-")));
  try {
    for (const dir of ["src", "dist"])
      mkdirSync(join(root, "packages/sample", dir), { recursive: true });
    writeFileSync(join(root, path), source);
    writeFileSync(join(root, "package.json"), '{"type":"module"}');
    const { outputText, sourceMapText } = ts.transpileModule(source, {
      fileName: "judge.ts",
      compilerOptions: {
        target: ts.ScriptTarget.ES2023,
        module: ts.ModuleKind.ESNext,
        sourceMap: true,
        sourceRoot: "../src",
      },
    });
    const program = join(root, "packages/sample/dist/judge.js");
    writeFileSync(program, outputText);
    writeFileSync(`${program}.map`, sourceMapText ?? "");
    const packs = Object.entries(sizes).map(([suite, values], i) => {
      const raw = join(root, `raw-${i}`);
      mkdirSync(raw);
      for (const size of values)
        execFileSync(process.execPath, [program, String(size)], {
          env: { ...process.env, NODE_V8_COVERAGE: raw },
        });
      if (killed) writeFileSync(join(raw, "killed-1"), "");
      return pack(raw, suite, [root]);
    });
    return summarize(packs, expected, changedLines(diff), () => source);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}
When("5バイトの添付だけを試すシナリオを計測する", async ({ coverage }) => {
  coverage.summary = await measure(coverage.diff, { check: [5] }, ["check"]);
});
When(
  "5バイトの添付を試すシナリオと、11バイトの添付を試すシナリオを別々の担当で計測する",
  async ({ coverage }) => {
    coverage.summary = await measure(coverage.diff, { check: [5], integration: [11] }, [
      "check",
      "integration",
    ]);
  },
);
When("5バイトの添付だけを試すシナリオを計測し、別の担当の記録が届かない", async ({ coverage }) => {
  coverage.summary = await measure(coverage.diff, { check: [5] }, ["check", "integration"]);
});
When("シナリオの担当が、通過の記録を1件も残さずに終わる", async ({ coverage }) => {
  coverage.summary = await measure(coverage.diff, { check: [5], integration: [] }, [
    "check",
    "integration",
  ]);
});
When(
  "11バイトの添付を試すコンテナが強制終了し、5バイトの添付の記録だけが残る",
  async ({ coverage }) => {
    coverage.summary = await measure(coverage.diff, { check: [5] }, ["check"], true);
  },
);
Then("超過を断る行が、未通過の分岐として場所付きで示される", ({ coverage }) => {
  expect(coverage.summary).toContain(`${path}:3`);
  expect(coverage.summary).toContain('return "超過";');
});
Then("通過した行とPRで変えていない行は示されない", ({ coverage }) => {
  expect(coverage.summary).not.toContain('return "保存";');
  expect(coverage.summary).not.toContain("変えていない分岐");
});
Then("変えた行に未通過の分岐はないと示される", ({ coverage }) => {
  expect(coverage.summary).toContain("未通過の分岐はありません");
  expect(coverage.summary).not.toContain(`${path}:`);
});
for (const text of [
  "届かない担当の名前と、計測できなかったことが示される",
  "記録が空の担当の名前と、計測できなかったことが示される",
])
  Then(text, ({ coverage }) => {
    expect(coverage.summary).toContain("計測できず");
    expect(coverage.summary).toContain("integration");
  });
Then("割合も、未通過の分岐がないという結果も示されない", ({ coverage }) => {
  expect(coverage.summary).not.toMatch(/\d%/);
  expect(coverage.summary).not.toContain("未通過の分岐はありません");
});
Then("強制終了で残らない記録があり、実際には通過した分岐も含まれうると示される", ({ coverage }) => {
  expect(coverage.summary).toContain("強制終了");
  expect(coverage.summary).toContain("通過した分岐も含まれ");
  expect(coverage.summary).toContain(`${path}:3`);
});
