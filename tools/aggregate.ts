import { readFileSync } from "node:fs";
import { complete, parseSelection } from "./suite.ts";

const selection = parseSelection(process.env.SELECTION ?? "");
if (
  process.env.PLAN !== "success" ||
  (process.env.GITHUB_REF_TYPE === "tag" && selection !== "all") ||
  !complete(
    selection,
    JSON.parse(readFileSync(0, "utf8")).jobs.map((job: { name: string }) => ({
      ...job,
      name: job.name.replace(/^validation \/ /, ""),
    })),
  )
)
  throw Error("計画に一致する検査の成功が必要です");
