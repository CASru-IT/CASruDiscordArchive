import type { APIResponse } from "@playwright/test";
import { test as base, createBdd } from "playwright-bdd";
import type { Feedback } from "../tools/confirmation.ts";
import { featureRecord } from "../tools/coverage-record.ts";
import { environment, sessionId } from "../tools/environment.ts";
import type { Demo } from "./deployment.ts";
import { reusable, type SharedDemo } from "./environments.ts";

export const test = base.extend<
  {
    search: { id: string; versions: { body: string; file: string }[]; document?: unknown };
    historyPages: unknown[];
    backfill: { requests: unknown[]; status: number };
    gate: import("../tools/registration.ts").Gate;
    mergeLog: string[];
    recording: undefined;
    demo: Demo;
    counts: number[];
    statuses: number[];
    versions: { statuses: string[]; times: string[] };
    archivedPosts: { id: string; content: string }[];
    coverage: { diff: string; summary: string };
    history: Feedback[];
    policy: { errors: string[]; warnings: string[] };
    discord: { event?: unknown };
    exchange: {
      response?: APIResponse;
      reply?: Response;
      other?: string | undefined;
      status?: number;
    };
    delivery: {
      offline: boolean;
      erased: boolean;
      actions: string[];
      written: unknown[];
      send?: () => Promise<unknown>;
    };
    archive: { blocked: Set<string>; calls: number; results: string[] };
    archiveExport: {
      state?: unknown;
      childState?: unknown;
      apiStatus?: number;
      apiCalls?: number;
      authStatuses?: number[];
      swaggerPath?: unknown;
    };
    scope: { guild?: import("../packages/scope/src/index.js").Guild; selected?: string[] };
  },
  { demoImage: string; sharedDemo: SharedDemo }
>({
  recording: [
    async ({}, use, testInfo) => {
      const base = process.env.GHERKIN_COVERAGE;
      const record = base && featureRecord(base, testInfo.file);
      if (record) process.env.GHERKIN_RECORD = record;
      await use(undefined);
    },
    { auto: true },
  ],
  demoImage: [
    async ({}, use) => {
      const shared = environment(sessionId("verify"));
      try {
        shared.build();
        await use(shared.image);
      } finally {
        shared.dispose();
      }
    },
    { scope: "worker", timeout: 300000 },
  ],
  search: async ({}, use) => use({ id: "", versions: [] }),
  historyPages: async ({}, use) => use([]),
  backfill: async ({}, use) => use({ requests: [], status: 0 }),
  gate: async ({}, use) =>
    use({
      targets: [],
      pr: 0,
      sha: "",
      branch: "",
      requested: false,
      checked: false,
      pending: true,
    }),
  mergeLog: async ({}, use) => use([]),
  sharedDemo: [
    async ({ demoImage }, use) => {
      const shared = reusable(demoImage);
      try {
        await use(shared);
      } finally {
        shared.dispose();
      }
    },
    { scope: "worker", timeout: 300000 },
  ],
  demo: [
    async ({ sharedDemo }, use, testInfo) => {
      const withSearch = testInfo.file.endsWith("/features/web/search.feature.spec.js");
      const { demo, disturbed } = await sharedDemo.lend(withSearch);
      await use(demo);
      if (disturbed() || testInfo.status !== testInfo.expectedStatus) sharedDemo.dispose();
    },
    { timeout: 300000 },
  ],
  counts: async ({}, use) => use([]),
  statuses: async ({}, use) => use([]),
  versions: async ({}, use) => use({ statuses: [], times: [] }),
  archivedPosts: async ({}, use) => use([]),
  coverage: async ({}, use) => use({ diff: "", summary: "" }),
  history: async ({}, use) => use([]),
  policy: async ({}, use) => use({ errors: [], warnings: [] }),
  discord: async ({}, use) => use({}),
  exchange: async ({}, use) => use({}),
  delivery: async ({}, use) => use({ offline: false, erased: false, actions: [], written: [] }),
  archive: async ({}, use) => use({ blocked: new Set<string>(), calls: 0, results: [] }),
  archiveExport: async ({}, use) => use({}),
  scope: async ({}, use) => use({}),
});
export const { Given, When, Then } = createBdd(test);
