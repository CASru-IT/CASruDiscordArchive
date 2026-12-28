import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import type { APIResponse } from "@playwright/test";
import { test as base, createBdd } from "playwright-bdd";
import { buildApp } from "../apps/api/src/app.js";
import type { Feedback } from "../tools/confirmation.ts";
import { environment, sessionId } from "../tools/environment.ts";
import { asAdministrator } from "./api/administrator.ts";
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
    loginServer: { url: string; value: string };
    healthUrl: string;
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
      const feature = testInfo.file.match(/features[\\/](.+)\.feature\.spec\.js$/)?.[1];
      if (base && feature)
        process.env.GHERKIN_RECORD = `${base}/by/${feature.replaceAll("/", "__")}`;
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
  loginServer: async ({}, use) => {
    const value = randomUUID();
    const { hash } = createRequire(new URL("../apps/api/package.json", import.meta.url))(
      "@node-rs/argon2",
    );
    const app = await asAdministrator({
      passwordHash: await hash(value, {
        algorithm: 2,
        memoryCost: 19456,
        timeCost: 2,
        parallelism: 1,
      }),
      db: undefined,
    });
    try {
      const url = await app.listen({ host: "127.0.0.1", port: 0 });
      await use({ url, value });
    } finally {
      await app.close();
    }
  },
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
