import type { CaptureGap, Job } from "@casru/api-client";
import { useEffect, useRef, useState } from "react";
import { ApiError, api } from "../../client";
import { createRequestScope } from "../../requestScope";

function active(job: Job) {
  return job.state === "queued" || job.state === "running";
}
export function useProgress(
  visible: boolean,
  refresh: () => Promise<void>,
  fail: (error: unknown) => void,
) {
  const [jobs, setJobs] = useState<Job[]>([]);
  const [gaps, setGaps] = useState<CaptureGap[]>([]);
  const [problem, setProblem] = useState(false);
  const [ready, setReady] = useState(false);
  const [version, setVersion] = useState(0);
  const pending = useRef(new Set<string>());
  const [scope, setScope] = useState(createRequestScope);
  const [watching, setWatching] = useState(false);
  function reload(id?: string) {
    scope.invalidate();
    if (id) {
      pending.current.add(id);
      setWatching(true);
    }
    setScope(createRequestScope());
  }
  useEffect(() => {
    if (!visible && !watching) return;
    const current = scope.track();
    let timer: number;
    async function poll() {
      try {
        const [next, windows] = await Promise.all([api.jobs(), api.gaps()]);
        if (!current()) return;
        const finished = next.some((j) => pending.current.has(j.id) && !active(j));
        const ongoing = next.filter(active);
        pending.current = new Set(ongoing.map((j) => j.id));
        setJobs(next);
        setGaps(windows);
        setReady(true);
        setProblem(false);
        setWatching(ongoing.length > 0);
        if (finished) {
          setVersion((v) => v + 1);
          await refresh();
        }
        if (current()) timer = window.setTimeout(poll, ongoing.length ? 850 : 6000);
      } catch (e) {
        if (!current()) return;
        if (e instanceof ApiError && e.status === 401) {
          fail(e);
          return;
        }
        setProblem(true);
        timer = window.setTimeout(poll, 4500);
      }
    }
    void poll();
    return () => {
      scope.invalidate();
      window.clearTimeout(timer);
    };
  }, [visible, watching, scope, refresh, fail]);
  return { jobs, gaps, ready, problem, reload, version };
}
