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
  projects: [
    { name: "domain", grep: /@domain\b/ },
    { name: "api", grep: /@api\b/ },
    // Creating a second Compose network can interrupt an in-flight browser navigation.
    { name: "ui", grep: /@ui\b/, workers: 1 },
  ],
  use: { headless: true, viewport: { width: 1024, height: 768 }, locale: "ja-JP" },
});
