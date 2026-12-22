import { readFileSync } from "node:fs";
import { expect } from "@playwright/test";
import { parse } from "yaml";
import { Then } from "../fixtures.ts";

function validation() {
  return parse(readFileSync(".github/workflows/pr.yml", "utf8")).on;
}

Then("作成時に検査が始まり、ドラフト解除だけでは重複しない", () => {
  const pr = validation().pull_request;
  expect(pr.branches).toContain("main");
  expect(pr.types).toContain("opened");
  expect(pr.types).not.toContain("ready_for_review");
});

Then("コミット追加、再開、タイトルや本文の編集とmainへの反映で再検査する", () => {
  const { pull_request, push } = validation();
  expect(pull_request.types).toEqual(expect.arrayContaining(["synchronize", "reopened", "edited"]));
  expect(push.branches).toContain("main");
});

Then("UI試験を重ねず、失敗したシナリオは再試行せず報告する", ({ $testInfo }) => {
  const ui = $testInfo.config.projects.find((project) => project.name === "ui");
  expect(ui).toBeDefined();
  expect(ui?.workers).toBe(1);
  expect(ui?.retries).toBe(0);
});

Then("ドメインとAPIの試験では並列枠を共有できる", ({ $testInfo }) => {
  for (const name of ["domain", "api"]) {
    const project = $testInfo.config.projects.find((p) => p.name === name);
    expect(project).toBeDefined();
    expect(project?.workers).not.toBe(1);
  }
});

Then(
  "同じ担当の中でも2件まで同時に動かし、失敗したシナリオは再試行せず報告する",
  ({ $testInfo }) => {
    const project = $testInfo.config.projects.find((p) => p.name === "integration");
    expect(project).toBeDefined();
    expect(project?.workers).toBe(2);
    expect(project?.retries).toBe(0);
    expect(String(project?.grep)).toContain("@integration");
  },
);
