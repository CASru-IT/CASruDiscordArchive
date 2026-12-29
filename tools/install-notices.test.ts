import { spawnSync } from "node:child_process";
import { expect, it } from "vitest";

it("初回の確認を一つでも拒否・空入力・途中終了した場合は設定に進まない", () => {
  const run = (input: string) =>
    spawnSync("sh", ["-ec", ". ./tools/install-notices.sh; echo READY"], {
      input,
      encoding: "utf8",
    });
  const answers = "yes\n".repeat(4);
  expect(run(answers).stdout).toContain("READY");
  for (let i = 0; i < 4; i++) {
    const prefix = "yes\n".repeat(i);
    for (const input of [prefix, prefix + "no\n" + answers, prefix + "\n" + answers]) {
      const result = run(input);
      expect(result.status).toBe(1);
      expect(result.stdout).not.toContain("READY");
    }
  }
});
