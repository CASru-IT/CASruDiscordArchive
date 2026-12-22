import { environment, sessionId } from "../tools/environment.ts";
import { until } from "../tools/until.integration.ts";
import type { Demo } from "./deployment.ts";

// Scenarios that change which services run leave an environment that cannot be reset.
const disruptive = new Set(["build", "down", "kill", "restart", "rm", "stop", "up"]);

// Starting every service is the slowest part of a scenario, so keep them and replace the data.
export function reusable(image: string) {
  let current: { env: ReturnType<typeof environment>; url: string } | undefined;
  function dispose() {
    const env = current?.env;
    current = undefined;
    env?.dispose();
  }
  async function start() {
    const env = environment(sessionId("verify"));
    try {
      return { env, url: await env.up(image, ["web"]) };
    } catch (error) {
      env.dispose();
      throw error;
    }
  }
  // New containers drop sessions, login limits, logs and temporary files.
  async function reset({ env, url }: NonNullable<typeof current>) {
    const files = "chmod 755 /attachments && find /attachments -mindepth 1 -delete";
    env.compose("exec", "-T", "-u", "root", "bot", "sh", "-c", files);
    env.compose("rm", "--stop", "--force", "api", "bot", "migrate");
    for (const sql of ["drop database archive with (force)", "create database archive"])
      env.compose("exec", "-T", "db", "psql", "-U", "archive", "-d", "postgres", "-c", sql);
    env.compose("up", "--no-build", "--wait", "--wait-timeout", "210", "web");
    // The web server finds the new API container a moment after it is ready.
    const healthy = () =>
      fetch(`${url}/api/health`)
        .then((r) => r.ok)
        .catch(() => false);
    await until(healthy, "使い回す環境のAPIに届く");
  }
  return {
    dispose,
    async lend() {
      if (current) await reset(current);
      else current = await start();
      const { env, url } = current;
      let disturbed = false;
      const demo: Demo = {
        image,
        url,
        env: {
          ...env,
          compose: (...args) => {
            disturbed ||= disruptive.has(args[0] ?? "");
            return env.compose(...args);
          },
          up: (...args) => {
            disturbed = true;
            return env.up(...args);
          },
        },
      };
      return { demo, disturbed: () => disturbed };
    },
  };
}
export type SharedDemo = ReturnType<typeof reusable>;
