import { defineConfig } from "@playwright/test";
import { defineBddConfig } from "playwright-bdd";

// Workers inherit this, so Vitest never contributes to Gherkin coverage.
if (process.env.GHERKIN_COVERAGE) process.env.NODE_V8_COVERAGE = process.env.GHERKIN_COVERAGE;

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
    // Each scenario stops, restarts or breaks its own disposable environment.
    { name: "integration", grep: /@integration\b/, workers: 1, timeout: 120000 },
  ],
  use: { headless: true, viewport: { width: 1024, height: 768 }, locale: "ja-JP" },
});
