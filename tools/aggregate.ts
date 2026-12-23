import { readFileSync } from "node:fs";
import { complete, parseSelection } from "./suite.ts";

const selection = parseSelection(process.env.SELECTION ?? "");
if (
  process.env.PLAN !== "success" ||
  (process.env.GITHUB_EVENT_NAME === "push" && selection !== "all") ||
  !complete(selection, JSON.parse(readFileSync(0, "utf8")).jobs)
)
  throw Error("計画に一致する検査の成功が必要です");
