import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";

// Only preloaded in disposable environments. Check real mounts but keep available space deterministic.
if (process.argv[1]?.match(/^\/app\/apps\/(bot|api)\/dist\/main\.js$/)) {
  const original = fs.statfsSync;
  Object.assign(fs, {
    statfsSync(path: string, options?: { bigint?: false }) {
      const index = ["/usage/db", "/attachments", "/usage/search"].indexOf(path);
      const data = original(path, options);
      if (index < 0) return data;
      const levels = fs.existsSync("/attachments/usage.json")
        ? JSON.parse(fs.readFileSync("/attachments/usage.json", "utf8"))
        : [20, 20, 20];
      return { ...data, blocks: 100, bavail: 100 - levels[index] };
    },
  });
  syncBuiltinESMExports();
}
