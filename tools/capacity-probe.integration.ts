import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";

// Only preloaded in disposable environments. Leave real mounts alone unless a fixture is active.
if (process.argv[1]?.match(/^\/app\/apps\/(bot|api)\/dist\/main\.js$/)) {
  const original = fs.statfsSync;
  Object.assign(fs, {
    statfsSync(path: string, options?: { bigint?: false }) {
      const index = ["/usage/db", "/attachments", "/usage/search"].indexOf(path);
      const data = original(path, options);
      if (index < 0 || !fs.existsSync("/attachments/usage.json")) return data;
      const levels = JSON.parse(fs.readFileSync("/attachments/usage.json", "utf8"));
      return { ...data, blocks: 100, bavail: 100 - levels[index] };
    },
  });
  syncBuiltinESMExports();
}
