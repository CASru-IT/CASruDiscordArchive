import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { parse } from "yaml";

it("検索の起動前後でAPIの検索接続先を変えない", () => {
  const compose = parse(readFileSync("compose.yaml", "utf8"));
  const url = compose.services.api.environment.OPENSEARCH_URL;
  // Compose の空文字にも既定値を適用する構文を検証する。
  expect(url).toBe(`\${OPENSEARCH_URL:-http://search:9200}`);
});
