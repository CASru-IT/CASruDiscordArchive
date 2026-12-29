// Fixtures that run the API inside the test process, where no container records what ran. Only the
// steps that need them load this file, so that a change to the API selects only their scenarios.
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { createBdd } from "playwright-bdd";
import { buildApp } from "../apps/api/src/app.js";
import type {} from "../packages/scope/src/index.js";
import { asAdministrator } from "./api/administrator.ts";
import { test as base } from "./fixtures.ts";

export const test = base.extend<{
  loginServer: { url: string; value: string };
  healthUrl: string;
}>({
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
