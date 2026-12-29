// Standalone checks run before dependency installation, never execute a new script.

import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync, readFileSync } from "node:fs";
import { basename, matchesGlob } from "node:path";

const owned =
  /^(?:apps|packages|features|tools|infra|docs|scripts|node_modules|test|tests|src|public|config|dist|build|coverage)$/;
const supported = /\.(sh|bash|ps1|json|md|txt|py|js|mjs|cjs|ts)$/;
const config =
  /(?:^|\/)(?:package(?:-lock)?\.json|tsconfig[^/]*\.json|[^/]+\.(?:test|spec|config)\.[^/]+)$/;
const read = (file: string) => readFileSync(file, "utf8");
const files = () =>
  execFileSync("git", ["ls-files", "-z"], { encoding: "utf8" }).split("\0").filter(Boolean);
export function classify(
  changes: string[],
  tracked?: string[],
  source = read as (path: string) => string | undefined,
) {
  const dirs = new Set<string>();
  const candidates = changes.filter((file) => {
    const dir = file.split("/")[0]!;
    if (
      !/^[a-zA-Z0-9_-]+\/[\w./-]+$/.test(file) ||
      owned.test(dir) ||
      config.test(file) ||
      !supported.test(file)
    )
      return false;
    if (source === read && !lstatSync(file, { throwIfNoEntry: false })?.isFile()) return false;
    dirs.add(dir);
    return true;
  });
  const none = { direct: [] as string[], rest: changes };
  if (!dirs.size) return none;
  tracked ??= files();
  if (candidates.some((p) => !tracked.includes(p))) return none;
  // Only narrow a tree excluded by the Docker context and outside all discovered workspaces.
  const ignore = source(".dockerignore")
    ?.split(/\r?\n/)
    .map((x) => x.trim())
    .filter((x) => x && !x.startsWith("#"));
  if (ignore?.[0] !== "**") return none;
  for (const line of ignore.slice(1)) {
    if (!line.startsWith("!")) continue;
    const top = line.slice(1).replace(/^\//, "").split("/")[0]!;
    for (const dir of dirs) if (matchesGlob(dir, top)) dirs.delete(dir);
  }
  for (const path of tracked) {
    if (!dirs.size) break;
    if (
      /\.(md|txt|lock|png|jpg|woff2?|svg)$/.test(path) ||
      path === "pnpm-lock.yaml" ||
      path === "tools/standalone.ts" ||
      path === "tools/standalone.test.ts"
    )
      continue;
    const top = path.split("/")[0]!;
    if (path.endsWith("/package.json")) dirs.delete(top);
    if (dirs.size === 1 && dirs.has(top)) continue;
    const text = source(path);
    if (!text) continue;
    for (const dir of dirs) {
      if (
        top !== dir &&
        (text.includes(`${dir}/`) ||
          text.includes(`${dir}\\\\`) ||
          text.includes(`"./${dir}"`) ||
          text.includes(`'./${dir}'`) ||
          new RegExp(`(?:join|resolve)\\s*\\([^)]*?["\x27\x60]${dir}["\x27\x60]`).test(text))
      )
        dirs.delete(dir);
    }
  }
  const direct = candidates.filter((path) => dirs.has(path.split("/")[0]!));
  return { direct, rest: changes.filter((file) => !direct.includes(file)) };
}

const definition = "install/v0.1.0/compose.json";
const clients = ["install/mac.sh", "install/windows.ps1"];
export function requiredFiles(selection: unknown, direct: string[]) {
  return selection === "all" ? [...new Set([...direct, ...clients, definition])] : direct;
}
export function verifyFiles(direct: string[]) {
  for (const file of direct) {
    const body = read(file);
    console.log("直接検査", file);
    if (file.endsWith(".json")) JSON.parse(body);
    else if (/\.(bash|sh)$/.test(file)) execFileSync("bash", ["-n", "--", file]);
    else if (file.endsWith(".ps1")) {
      const parse =
        "[void][System.Management.Automation.Language.Parser]::ParseInput([Console]::In.ReadToEnd(),[ref]$null,[ref]$errors); if ($errors.Count) {exit 1}";
      const args = ["-NoProfile", "-NonInteractive", "-Command", `$errors=$null;${parse}`];
      if (process.env.GITHUB_ACTIONS === "true") execFileSync("pwsh", args, { input: body });
      else
        execFileSync(
          "docker",
          [
            "run",
            "--rm",
            "--network=none",
            "-i",
            "mcr.microsoft.com/powershell@sha256:810c4f1e0c9d23022c3ec18c50a6205ee4b60766f1739d329b2948df1fd7d5b0",
            "pwsh",
            ...args,
          ],
          { input: body },
        );
    } else if (file.endsWith(".py"))
      execFileSync("python3", ["-I", "-c", "import ast,sys; ast.parse(sys.stdin.read())"], {
        input: body,
      });
    else if (/\.(js|ts|cjs|mjs)$/.test(file)) execFileSync(process.execPath, ["--check", file]);
    else assert(!body.includes("\0") && !body.includes("\ufffd"), "テキストの形式が不正です");
    if (/^compose\.json$/.test(basename(file)))
      execFileSync("docker", [
        "compose",
        "-f",
        file,
        "--profile",
        "setup",
        "config",
        "--quiet",
        "--no-interpolate",
      ]);
  }
  if (direct.some((file) => clients.includes(file) || file === definition)) {
    const hash = createHash("sha256").update(readFileSync(definition)).digest("hex");
    for (const path of clients) {
      const text = read(path);
      assert(
        text.includes(`/${definition}`) && text.toLowerCase().includes(hash),
        `${path} の取得先またはSHA-256が一致しません`,
      );
    }
  }
}
