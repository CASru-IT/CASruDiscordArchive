import type { environment } from "./environment.ts";

type Environment = Pick<ReturnType<typeof environment>, "compose">;
const inBot = (env: Environment, script: string) =>
  env.compose("exec", "-T", "bot", "node", "-e", script);

// The probe loaded into the bot keeps its next search write waiting until the process dies.
export const holdIndexing = (env: Environment) =>
  inBot(env, "require('node:fs').writeFileSync('/tmp/search.hold','')");
export const indexingHeld = (env: Environment) =>
  inBot(env, "console.log(require('node:fs').existsSync('/tmp/search.started'))") === "true";
