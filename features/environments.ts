import { environment, sessionId } from "../tools/environment.ts";
import { until } from "../tools/until.integration.ts";
import type { Demo } from "./deployment.ts";

// Anything else may change which services run, and then the environment cannot be reset.
const harmless = new Set(["exec", "logs", "port", "ps"]);

// Starting every service is the slowest part of a scenario, so keep them and replace the data.
export function reusable(image: string) {
  let current:
    | { env: ReturnType<typeof environment>; url: string; withSearch: boolean }
    | undefined;
  function dispose() {
    const env = current?.env;
    current = undefined;
    env?.dispose();
  }
  async function start(withSearch: boolean) {
    const env = environment(sessionId("verify"));
    try {
      return {
        env,
        url: await env.up(image, withSearch ? ["web", "search"] : ["web"]),
        withSearch,
      };
    } catch (error) {
      env.dispose();
      throw error;
    }
  }
  // New containers drop sessions, login limits, logs and temporary files.
  async function reset({ env, withSearch }: NonNullable<typeof current>) {
    const files = "chmod 755 /attachments && find /attachments -mindepth 1 -delete";
    // Nothing may still be writing when the files go.
    env.compose("rm", "--stop", "--force", "web", "api", "bot", "migrate");
    if (withSearch) {
      const body = env.compose(
        "exec",
        "-T",
        "search",
        "curl",
        "-fsS",
        "http://localhost:9200/_cat/indices?format=json&h=index",
      );
      const indexes = JSON.parse(body) as { index: string }[];
      for (const { index } of indexes.filter((item) => item.index.startsWith("posts-"))) {
        if (!/^[a-z0-9-]+$/.test(index)) throw Error("検証用索引名が不正です");
        env.compose(
          "exec",
          "-T",
          "search",
          "curl",
          "-fsS",
          "-X",
          "DELETE",
          `http://localhost:9200/${index}`,
        );
      }
    }
    env.compose("run", "--rm", "--no-deps", "-T", "-u", "root", "bot", "sh", "-c", files);
    for (const sql of ["drop database archive with (force)", "create database archive"])
      env.compose("exec", "-T", "db", "psql", "-U", "archive", "-d", "postgres", "-c", sql);
    env.compose(
      "up",
      "--no-build",
      "--wait",
      "--wait-timeout",
      "210",
      "web",
      ...(withSearch ? ["search"] : []),
    );
    // A fresh web server has no cached DNS failures from the API outage.
    const address = env.compose("port", "web", "80");
    if (!/^127\.0\.0\.1:\d+$/.test(address)) throw Error("Webの公開先が不正です");
    const url = `http://${address}`;
    const healthy = () =>
      fetch(`${url}/api/health`)
        .then((r) => r.ok)
        .catch(() => false);
    await until(healthy, "使い回す環境のAPIに届く");
    return url;
  }
  return {
    dispose,
    async lend(withSearch = false) {
      if (current && current.withSearch !== withSearch) dispose();
      if (current) current.url = await reset(current);
      else current = await start(withSearch);
      const { env, url } = current;
      let disturbed = false;
      const demo: Demo = {
        image,
        url,
        env: {
          ...env,
          compose: (...args) => {
            disturbed ||= !harmless.has(args[0] ?? "");
            return env.compose(...args);
          },
          up: (...args) => {
            disturbed = true;
            return env.up(...args);
          },
          down: () => {
            disturbed = true;
            return env.down();
          },
          lost: () => {
            disturbed = true;
            env.lost();
          },
        },
      };
      return { demo, disturbed: () => disturbed };
    },
  };
}
export type SharedDemo = ReturnType<typeof reusable>;
