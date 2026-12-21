import type { Channel } from "@casru/api-client";
import { CrossfadeText } from "../components/CrossfadeText";

const names = {
  disabled: "保存停止中",
  included: "保存対象",
  excluded: "保存対象外",
  denied: "権限なし",
  unknown: "階層不明",
};
export function CaptureStatus({ decision }: { decision: Channel["decision"] }) {
  return (
    <span className={`capture-status ${decision}`}>
      <i />
      <CrossfadeText>{names[decision]}</CrossfadeText>
    </span>
  );
}
