import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import openapiTS, { astToString } from "openapi-typescript";

const schema = execFileSync(process.execPath, ["apps/api/dist/openapi.js"], { encoding: "utf8" });
const types = astToString(await openapiTS(JSON.parse(schema)));
const artifacts = {
  "packages/api-client/openapi.json": schema,
  "packages/api-client/src/schema.ts": types,
};
for (const [path, content] of Object.entries(artifacts)) {
  if (process.argv[2] === "--write") writeFileSync(path, content);
  else if (readFileSync(path, "utf8") !== content)
    throw Error(`${path} が仕様と一致しません。pnpm api:generate を実行してください`);
}
