import { useCallback, useLayoutEffect, useState } from "react";
import { ApiError } from "../client";
import { createRequestScope } from "../requestScope";

export type Fail = (error: unknown) => void;

export function useDialogTask(fail: Fail) {
  const [scope] = useState(createRequestScope);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useLayoutEffect(() => scope.invalidate, [scope]);
  const run = useCallback(
    async <T>(request: () => Promise<T>, apply: (result: T) => void) => {
      const active = scope.track();
      setBusy(true);
      setError("");
      try {
        const result = await request();
        if (active()) apply(result);
      } catch (e) {
        if (!active()) return;
        if (e instanceof ApiError && e.status === 401) fail(e);
        else setError(e instanceof ApiError ? e.message : "サーバーと通信できません。");
      } finally {
        if (active()) setBusy(false);
      }
    },
    [scope, fail],
  );
  return { run, busy, error };
}
