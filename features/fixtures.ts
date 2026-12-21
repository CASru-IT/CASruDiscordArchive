import type { APIResponse } from "@playwright/test";
import { test as base, createBdd } from "playwright-bdd";
import { buildApp } from "../apps/api/src/app.js";
import type { Feedback } from "../tools/confirmation.ts";
export const test = base.extend<{
  gate: import("../tools/registration.ts").Gate;
  mergeLog: string[];
  history: Feedback[];
  policy: { errors: string[]; warnings: string[] };
  discord: { event?: unknown };
  healthUrl: string;
  exchange: { response?: APIResponse };
  archive: { blocked: Set<string>; calls: number; results: string[] };
  scope: { guild?: import("../packages/scope/src/index.js").Guild; selected?: string[] };
}>({
  gate: async ({}, use) =>
    use({ pr: 0, sha: "", branch: "", requested: false, checked: false, pending: true }),
  mergeLog: async ({}, use) => use([]),
  history: async ({}, use) => use([]),
  policy: async ({}, use) => use({ errors: [], warnings: [] }),
  discord: async ({}, use) => use({}),
  exchange: async ({}, use) => use({}),
  archive: async ({}, use) => use({ blocked: new Set<string>(), calls: 0, results: [] }),
  scope: async ({}, use) => use({}),
  healthUrl: async ({}, use) => {
    const app = await buildApp();
    try {
      const url = await app.listen({ host: "127.0.0.1", port: 0 });
      await use(`${url}/api/health`);
    } finally {
      await app.close();
    }
  },
});
export const { Given, When, Then } = createBdd(test);
