import { defineConfig } from "@playwright/test";
import { defineBddConfig } from "playwright-bdd";

const testDir = defineBddConfig({
  features: "features/**/*.feature",
  steps: ["features/fixtures.ts", "features/**/*.steps.ts"],
  missingSteps: "fail-on-gen",
});
export default defineConfig({
  testDir,
  forbidOnly: true,
  reporter: "list",
  projects: ["domain", "api", "ui"].map((name) => ({ name, grep: new RegExp(`@${name}\\b`) })),
  use: { headless: true, viewport: { width: 1024, height: 768 }, locale: "ja-JP" },
});
