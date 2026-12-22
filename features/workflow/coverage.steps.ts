import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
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
  "const mode = process.argv[3];",
  'if (mode) console.log("変えていない分岐");',
  "judge(Number(process.argv[2]));",
].join("\n");
const change = (place: string) => `diff --git a/${place} b/${place}
--- a/${place}
+++ b/${place}
@@ -1,0 +1,5 @@
${source
  .split("\n")
  .slice(0, 5)
  .map((line) => `+${line}`)
  .join("\n")}
`;

Given("PRで、10バイトを超える添付を断る分岐を加えた", ({ coverage }) => {
  coverage.diff = change(path);
});
// The scenarios themselves may be measured, so never pass the outer setting on.
const { NODE_V8_COVERAGE: _, GHERKIN_COVERAGE: __, ...plain } = process.env;
type Workspace = {
  root: string;
  raw: string;
  program: string;
  run: (size: number, ...mode: string[]) => void;
};
type Fill = (w: Workspace) => void | Promise<void>;
async function measure(
  diff: string,
  suites: Record<string, Fill>,
  expected = Object.keys(suites),
  container?: string,
  place = path,
) {
  const { changedLines, summarize } = await import("../../tools/coverage-report.ts");
  const { pack } = await import("../../tools/coverage-pack.ts");
  const root = realpathSync(mkdtempSync(join(tmpdir(), "casru-coverage-")));
  try {
    const home = join(root, dirname(place), "..");
    for (const dir of ["src", "dist"]) mkdirSync(join(home, dir), { recursive: true });
    writeFileSync(join(root, place), source);
    writeFileSync(join(root, "package.json"), '{"type":"module"}');
    const { outputText, sourceMapText } = ts.transpileModule(source, {
      fileName: basename(place),
      compilerOptions: {
        target: ts.ScriptTarget.ES2023,
        module: ts.ModuleKind.ESNext,
        sourceMap: true,
        sourceRoot: "../src",
      },
    });
    const program = join(home, "dist/judge.js");
    writeFileSync(program, outputText);
    writeFileSync(`${program}.map`, sourceMapText ?? "");
    const packs = [];
    for (const [suite, fill] of Object.entries(suites)) {
      const raw = join(root, `raw-${packs.length}`);
      mkdirSync(raw);
      const env = { ...plain, NODE_V8_COVERAGE: raw };
      const run = (size: number, ...mode: string[]) =>
        void execFileSync(process.execPath, [program, String(size), ...mode], { env });
      await fill({ root, raw, program, run });
      packs.push(pack(raw, suite, [root], container));
    }
    return summarize(packs, expected, changedLines(diff), () => source);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}
const five: Fill = ({ run }) => run(5);
const eleven: Fill = ({ run }) => run(11);

When("5バイトの添付だけを試すシナリオを計測する", async ({ coverage }) => {
  coverage.summary = await measure(coverage.diff, { check: five });
});
When(
  "5バイトの添付を試すシナリオと、11バイトの添付を試すシナリオを別々の担当で計測する",
  async ({ coverage }) => {
    coverage.summary = await measure(coverage.diff, { check: five, integration: eleven });
  },
);
When("5バイトの添付だけを試すシナリオを計測し、別の担当の記録が届かない", async ({ coverage }) => {
  coverage.summary = await measure(coverage.diff, { check: five }, ["check", "integration"]);
});
When("シナリオの担当が、通過の記録を1件も残さずに終わる", async ({ coverage }) => {
  coverage.summary = await measure(coverage.diff, { check: five, integration: () => {} });
});
When("5バイトの添付を試したところで、担当の計測が失敗する", async ({ coverage }) => {
  const { attempt } = await import("../../tools/coverage-record.ts");
  coverage.summary = await measure(coverage.diff, {
    check: five,
    integration: ({ raw, run }) => {
      const finished = attempt(raw, () => {
        run(5);
        throw Error("計測の途中で失敗");
      });
      expect(finished).toBe(false);
    },
  });
});
When("コンテナも使う担当に、コンテナの外の記録だけが残る", async ({ coverage }) => {
  coverage.summary = await measure(coverage.diff, { integration: five }, undefined, "/app");
});

// A stand-in for docker: it stops the real process, or refuses to stop the containers.
const docker = `#!/bin/sh
case " $* " in
  *" kill "* | *" exec "*) kill -9 "$VICTIM" ;;
  *" stop "*) exit 1 ;;
esac
`;
function operate({ root, raw }: Workspace, code: string, victim = "") {
  const bin = join(root, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "docker"), docker, { mode: 0o755 });
  const id = "verify-0123456789abcdef";
  const session = join(root, ".local/sessions", id);
  mkdirSync(session, { recursive: true });
  writeFileSync(join(session, "db_password"), "synthetic");
  const program = `
    import { environment } from ${JSON.stringify(resolve("tools/environment.ts"))};
    import { stopTransfer } from ${JSON.stringify(resolve("features/deployment.ts"))};
    const env = environment("${id}");
    ${code};`;
  const PATH = `${bin}:${process.env.PATH}`;
  execFileSync(process.execPath, ["--input-type=module", "-e", program], {
    cwd: root,
    env: { ...plain, GHERKIN_COVERAGE: raw, PATH, VICTIM: victim },
    stdio: "pipe",
  });
  return session;
}
When(
  "5バイトの添付を試した環境を止める処理が失敗し、環境だけが破棄される",
  async ({ coverage }) => {
    coverage.summary = await measure(coverage.diff, {
      check: five,
      integration: (workspace) => {
        workspace.run(5);
        expect(existsSync(operate(workspace, "env.dispose()"))).toBe(false);
      },
    });
  },
);
const stay = "data:text/javascript,setInterval(() => {}, 1000)";
const stops: Record<string, string> = {
  コンテナ: 'env.compose("kill", "-s", "SIGKILL", "bot")',
  コンテナ内の転送処理: "stopTransfer({ env })",
};
When(
  /^11バイトの添付を試す(コンテナ|コンテナ内の転送処理)を強制終了し、5バイトの添付の記録だけが残る$/,
  async ({ coverage }, target: string) => {
    const killed: Fill = async (workspace) => {
      workspace.run(5);
      const child = spawn(process.execPath, ["--import", stay, workspace.program, "11", "print"], {
        env: { ...plain, NODE_V8_COVERAGE: workspace.raw },
      });
      try {
        await once(child.stdout, "data");
        const ended = once(child, "exit");
        operate(workspace, stops[target] ?? "", String(child.pid));
        expect(await ended).toEqual([null, "SIGKILL"]);
      } finally {
        child.kill("SIGKILL");
      }
    };
    coverage.summary = await measure(coverage.diff, { check: killed });
  },
);
const sizes: Record<string, number[]> = { "5バイト": [5], "5バイトと11バイト": [5, 11] };
When(
  /^(5バイト|5バイトと11バイト)の添付を試すシナリオを計測し、変えていない分岐も通す$/,
  async ({ coverage }, target: string) => {
    coverage.summary = await measure(coverage.diff, {
      check: ({ run }) => {
        for (const size of sizes[target] ?? []) run(size, "print");
      },
    });
  },
);
When(
  "5バイトの添付をシナリオで計測し、11バイトの添付はVitestと結合テストだけで試す",
  async ({ coverage }) => {
    coverage.summary = await measure(coverage.diff, {
      check: ({ root, raw, program, run }) => {
        run(5);
        const env = { ...plain, GHERKIN_COVERAGE: raw };
        execFileSync(process.execPath, [program, "11"], { env });
        writeFileSync(
          join(root, "judge.test.js"),
          `test("超過", async () => {
            const { judge } = await import("./packages/sample/dist/judge.js");
            expect(judge(11)).toBe("超過");
          });`,
        );
        const vitest = resolve("node_modules/vitest/vitest.mjs");
        execFileSync(process.execPath, [vitest, "run", "--globals", "--root", root], { env });
      },
    });
  },
);
const other = "packages/sample/src/other.ts";
When(
  "PRで別のファイルも加え、5バイトと11バイトの添付だけを試すシナリオを計測する",
  async ({ coverage }) => {
    const added = `diff --git a/${other} b/${other}\n--- /dev/null\n+++ b/${other}\n@@ -0,0 +1 @@\n+run();\n`;
    const both: Fill = (w) => {
      five(w);
      eleven(w);
    };
    coverage.summary = await measure(coverage.diff + added, { check: both });
  },
);
When("資料だけを変えたPRで、どの担当の記録も届かない", async ({ coverage }) => {
  const docs =
    "diff --git a/README.md b/README.md\n--- a/README.md\n+++ b/README.md\n@@ -1 +1 @@\n+x\n";
  coverage.summary = await measure(docs, {}, ["check", "integration"]);
});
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
  "環境の記録が欠けた担当の名前と、計測できなかったことが示される",
  "記録が途中までの担当の名前と、計測できなかったことが示される",
  "コンテナの記録がない担当の名前と、計測できなかったことが示される",
])
  Then(text, ({ coverage }) => {
    expect(coverage.summary).toContain("計測できず");
    expect(coverage.summary).toContain("integration");
  });
Then("割合も、未通過の分岐がないという結果も示されない", ({ coverage }) => {
  expect(coverage.summary).not.toMatch(/\d%/);
  expect(coverage.summary).not.toContain("未通過の分岐はありません");
});
Then(
  "強制終了が1回あって記録が残らず、実際には通過した分岐も含まれうると示される",
  ({ coverage }) => {
    expect(coverage.summary).toContain("1回強制終了");
    expect(coverage.summary).toContain("通過した分岐も含まれ");
    expect(coverage.summary).toContain(`${path}:3`);
  },
);
Then("そのファイルは、どのシナリオも読み込んでいないと示される", ({ coverage }) => {
  expect(coverage.summary).toMatch(/どのシナリオも読み込んでいません[\s\S]*other\.ts/);
});
Then("変えた行に未通過の分岐がないとは示されない", ({ coverage }) => {
  expect(coverage.summary).not.toContain("変えた行に未通過の分岐はありません");
});
Then("対象のコードに変更はないと示され、計測の失敗とは扱わない", ({ coverage }) => {
  expect(coverage.summary).toContain("コードに変更はありません");
  expect(coverage.summary).not.toContain("計測できず");
});
const share = (summary: string) => Number(summary.match(/全体の通過: (\d+)%/)?.[1]);
Then(
  "読み込まれたコード全体の割合が、目標でも合否でもないという断りとともに示される",
  ({ coverage }) => {
    expect(share(coverage.summary)).toBeGreaterThan(0);
    expect(coverage.summary).toContain("目標値ではなく、合否にも使いません");
  },
);
Then(/^全体の割合が(100%未満|100%)と示される$/, ({ coverage }, expected: string) => {
  if (expected === "100%") expect(share(coverage.summary)).toBe(100);
  else expect(share(coverage.summary)).toBeLessThan(100);
});
When(
  /^(\S+)(?:の分岐を加え|だけを変え)、5バイトの添付だけを試すシナリオを計測する$/,
  async ({ coverage }, place: string) => {
    coverage.summary = await measure(change(place), { check: five }, undefined, undefined, place);
  },
);
Then(
  /^(\S+)の超過を断る行が、未通過の分岐として場所付きで示される$/,
  ({ coverage }, place: string) => {
    expect(coverage.summary).toContain(`${place}:3`);
    expect(coverage.summary).toContain('return "超過";');
  },
);
