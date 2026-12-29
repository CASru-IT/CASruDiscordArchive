import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it } from "vitest";

// A stand-in for docker: it notes what it is asked and where records would go.
const docker = `#!/bin/sh
echo "$COVERAGE_DIR $*" >> "$LOG"
case " $* " in
  *" ps "*) echo "$EXITED" ;;
esac
`;
const id = "verify-0123456789abcdef";

function operate(code: (raw: string) => string, exited: string) {
  const root = mkdtempSync(join(tmpdir(), "environment-"));
  const raw = join(root, "coverage/raw");
  mkdirSync(join(root, "bin"));
  writeFileSync(join(root, "bin/docker"), docker, { mode: 0o755 });
  const program = `
    import { environment } from ${JSON.stringify(resolve("tools/environment.ts"))};
    const env = environment("${id}");
    const feature = (name) => (process.env.GHERKIN_RECORD = ${JSON.stringify(raw)} + "/by/" + name);
    ${code(raw)}`;
  try {
    execFileSync(process.execPath, ["--input-type=module", "-e", program], {
      cwd: root,
      env: {
        ...process.env,
        GHERKIN_COVERAGE: raw,
        GHERKIN_RECORD: "",
        LOG: join(root, "log"),
        EXITED: exited,
        PATH: `${join(root, "bin")}:${process.env.PATH}`,
      },
      stdio: "pipe",
    });
    const commands = readFileSync(join(root, "log"), "utf8")
      .trim()
      .split("\n")
      .map((line) => ({
        folder: line.split(" ")[0]?.slice(raw.length + 1),
        command: line.slice(line.indexOf(`-p `)).split(" ").slice(2).join(" "),
      }));
    const killed = (name: string) => {
      const dir = join(raw, "by", name);
      if (!existsSync(dir)) return 0;
      return readdirSync(dir).filter((file) => file.startsWith("killed-")).length;
    };
    return { commands, a: killed("a"), b: killed("b") };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const reset = () => `
  feature("a");
  env.compose("up", "web");
  feature("b");
  env.compose("rm", "--stop", "--force", "web", "api", "bot");
  env.compose("up", "web");`;

it("コンテナは、作ったときのシナリオの場所に記録する", () => {
  const { commands, a, b } = operate(reset, "bot 0");
  expect(commands.filter((c) => c.command === "up web").map((c) => c.folder)).toEqual([
    "by/a",
    "by/b",
  ]);
  expect([a, b]).toEqual([0, 0]);
});

it("停止の時間切れで強制終了された記録の欠けは、コンテナを作ったシナリオに付く", () => {
  const { commands, a, b } = operate(reset, "bot 137");
  expect([a, b]).toEqual([1, 0]);
  // The exit code is only there while the stopped container is.
  const order = commands.map((c) => c.command.split(" ")[0]);
  expect(order).toEqual(["up", "stop", "ps", "rm", "up"]);
});

it("時間を指定した停止と再起動でも、同じ時間で止めて終了の仕方を確かめる", () => {
  const { commands, a } = operate(
    () => `
      feature("a");
      env.compose("up", "web");
      env.compose("restart", "--timeout", "3", "bot");`,
    "bot 137",
  );
  expect(a).toBe(1);
  expect(commands.map((c) => c.command).slice(1)).toEqual([
    "stop --timeout 3 bot",
    "ps -a --format {{.Service}} {{.ExitCode}} bot",
    "restart --timeout 3 bot",
  ]);
});

it("製品コードを動かさないサービスの停止では確かめない", () => {
  const { commands } = operate(
    () => `
      feature("a");
      env.compose("up", "web");
      env.compose("stop", "--timeout", "5", "search");
      feature("b");`,
    "bot 137",
  );
  expect(commands.map((c) => c.command).slice(1)).toEqual(["stop --timeout 5 search"]);
});

it("作り直した環境は、前に時間切れがあっても停止のたびに確かめる", () => {
  // Starting brings the Bot up as a dependency, whatever the command names.
  const { commands, b } = operate(
    () => `
      const up = () => env.compose("up", "--wait", "--wait-timeout", "210", "web");
      const reset = () => env.compose("rm", "--stop", "--force", "web", "api", "bot");
      feature("a");
      up();
      reset();
      feature("b");
      up();
      reset();`,
    "bot 137",
  );
  expect(b).toBe(1);
  expect(commands.filter((c) => c.command === "stop api bot")).toHaveLength(2);
});
