import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

export const exampleRequest = {
  target: "PR #17",
  sha: "a".repeat(40),
  context: "合成した仕様と差分を照合する",
};

type Options = {
  timeoutSeconds?: number;
  verified?: string[];
  reply?: string;
  nested?: boolean;
  request?: Record<string, unknown>;
};

// The time limit includes process startup. Allow more time only when a mock was
// stopped before it could send its output; the caller still checks the last outcome.
export function timedTrial(order: string[], expected: string[]) {
  let run = trial(order, { timeoutSeconds: 1 });
  for (const timeoutSeconds of [3, 6]) {
    if (expected.every((name) => run.settled.includes(name))) break;
    run = trial(order, { timeoutSeconds });
  }
  return run;
}

export function trial(order: string[], options: Options = {}) {
  const cwd = mkdtempSync(join(tmpdir(), "casru-run-"));
  try {
    const bin = join(cwd, "bin");
    mkdirSync(bin);
    symlinkSync(process.execPath, join(bin, "node"));
    const audit = join(cwd, "received.jsonl");
    const stub = join(bin, "mock.ts");
    writeFileSync(stub, readFileSync(resolve("features/workflow/mock-harness.ts")), {
      mode: 0o700,
    });
    for (const cli of ["codex", "claude", "agy"]) symlinkSync(stub, join(bin, cli));
    mkdirSync(join(cwd, ".local"));
    const candidates = order.map((pair) => {
      const [harness, model] = pair.split("/");
      return { harness, model, effort: "high" };
    });
    writeFileSync(
      join(cwd, ".local/aidd.json"),
      JSON.stringify({
        tasks: { review: candidates },
        timeoutSeconds: options.timeoutSeconds,
        verifiedHarnesses: options.verified ?? ["codex", "claude", "antigravity"],
      }),
    );
    const result = spawnSync(process.execPath, [resolve("tools/aidd.ts"), "run", "review"], {
      cwd,
      env: {
        PATH: bin,
        HOME: cwd,
        GH_TOKEN: "private-probe",
        OPENAI_API_KEY: "private-probe",
        ANTHROPIC_API_KEY: "private-probe",
        GEMINI_API_KEY: "private-probe",
        ...(options.nested ? { CASRU_DELEGATED: "1" } : {}),
      },
      input: `${[JSON.stringify(options.request ?? exampleRequest), options.reply].filter(Boolean).join("\n")}\n`,
      encoding: "utf8",
      timeout: 15000,
    });
    if (result.error) throw result.error;
    const calls: {
      name: string;
      args: string[];
      input: string;
      cwd: string;
      nested: string;
      secret: boolean;
    }[] = existsSync(audit)
      ? readFileSync(audit, "utf8")
          .trim()
          .split("\n")
          .map((l) => JSON.parse(l))
      : [];
    const marks = join(cwd, "settled");
    const settled = existsSync(marks) ? readFileSync(marks, "utf8").trim().split("\n") : [];
    const messages = result.stdout
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((l) => JSON.parse(l)) as Record<string, unknown>[];
    return {
      messages,
      last: messages.at(-1),
      calls,
      settled,
      status: result.status,
      stderr: result.stderr,
      cwd,
    };
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}
