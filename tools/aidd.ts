import { configSchema, planFor } from "./aidd/config.ts";
import { nextAction } from "./aidd/route.ts";

export function preview([task, ...events]: string[]) {
  const { candidates } = planFor(task);
  return { simulation: true, task, candidates, ...nextAction(candidates, events) };
}

if (import.meta.main) {
  const [command, ...args] = process.argv.slice(2);
  if (command === "schema") console.log(JSON.stringify(configSchema, null, 2));
  else if (command === "plan") console.log(JSON.stringify(preview(args), null, 2));
  else throw Error("pnpm aidd plan <作業名> または pnpm aidd schema");
}
