import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { expect, it } from "vitest";

it("公開入口を許し、内部参照・循環・アプリ間参照・ドメインの外部依存を拒否する", () => {
  mkdirSync(".local", { recursive: true });
  const cwd = mkdtempSync(".local/architecture-");
  const put = (file: string, body: string) => {
    const path = resolve(cwd, file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, body);
  };
  try {
    copyFileSync(".dependency-cruiser.cjs", resolve(cwd, ".dependency-cruiser.cjs"));
    put(
      "tools/tsconfig.arch.json",
      JSON.stringify({
        include: ["../apps", "../packages"],
        compilerOptions: { paths: { "@casru/*": ["../packages/*/src/index.ts"] } },
      }),
    );
    put("packages/scope/src/index.ts", "export * from './domain/access'");
    put("packages/scope/src/domain/access.ts", "export const allowed=true");
    put("packages/search/src/adapters/generation/index.ts", "export const generation=true");
    put(
      "apps/api/src/main.ts",
      "import '@casru/scope';import '../../../packages/search/src/adapters/generation/index'",
    );
    const run = () =>
      spawnSync(
        resolve("node_modules/.bin/depcruise"),
        ["--config", ".dependency-cruiser.cjs", "apps", "packages"],
        { cwd, encoding: "utf8" },
      );
    const valid = run();
    expect(valid.status, valid.stderr + valid.stdout).toBe(0);
    put(
      "apps/bot/src/main.ts",
      "import '../../api/src/main';import '../../../packages/scope/src/domain/access'",
    );
    put("packages/scope/src/domain/a.ts", "import './b';import 'node:fs'");
    put("packages/scope/src/domain/b.ts", "import './a'");
    put("packages/scope/src/adapters/postgres/index.ts", "export const db=true");
    put(
      "packages/manual/src/adapters/read.ts",
      "import '../../../scope/src/adapters/postgres/index'",
    );
    put("packages/manual/src/application/save.ts", "import 'drizzle-orm'");
    put(
      "packages/manual/src/adapters/leak.ts",
      "import '../../../packages/search/src/adapters/generation/index'",
    );
    put("node_modules/drizzle-orm/index.js", "module.exports = {}");
    const invalid = run();
    expect(invalid.status).not.toBe(0);
    for (const name of [
      "no-cycles",
      "public-scope",
      "isolate-api",
      "domain-scope",
      "assembly-scope",
      "assembly-search",
      "ports-manual",
    ])
      expect(invalid.stdout + invalid.stderr).toContain(name);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}, 20000);
