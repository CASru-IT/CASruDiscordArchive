import type { CaptureGap, Job } from "@casru/api-client";
import { useEffect, useRef, useState } from "react";
import { ApiError, api } from "../../client";
import { createRequestScope } from "../../requestScope";

function active(job: Job) {
  return job.state === "queued" || job.state === "running";
}
export function useProgress(
  visible: boolean,
  refresh: (keepError?: boolean) => Promise<void>,
  fail: (error: unknown) => void,
) {
  const [jobs, setJobs] = useState<Job[]>([]);
  const [gaps, setGaps] = useState<CaptureGap[]>([]);
  const [problem, setProblem] = useState(false);
  const [ready, setReady] = useState(false);
  const [version, setVersion] = useState(0);
  const pending = useRef(new Set<string>());
  const [scope, setScope] = useState(createRequestScope);
  // Saved changes reach the open screen without the reader moving away and back.
  useEffect(() => {
    let closed = false;
    let timer: number;
    let seen: string | undefined;
    async function watch() {
      try {
        const { version: next } = await api.changes();
        if (closed) return;
        if (seen !== undefined && next !== seen) {
          await refresh(true);
          if (closed) return;
          setVersion((v) => v + 1);
        }
        seen = next;
      } catch (e) {
        if (closed) return;
        if (e instanceof ApiError && e.status === 401) {
          fail(e);
          return;
        }
      }
      timer = window.setTimeout(watch, 2000);
    }
    void watch();
    return () => {
      closed = true;
      window.clearTimeout(timer);
    };
  }, [refresh, fail]);
  function reload(id?: string) {
    scope.invalidate();
    if (id) {
      pending.current.add(id);
    }
    setScope(createRequestScope());
  }
  useEffect(() => {
    // Check once on mount so a reload can reconnect to an active job.
    const current = scope.track();
    let timer: number;
    async function poll() {
      try {
        const [next, windows] = await Promise.all([api.jobs(), visible ? api.gaps() : undefined]);
        if (!current()) return;
        const finished = next.some((j) => pending.current.has(j.id) && !active(j));
        const ongoing = next.filter(active);
        pending.current = new Set(ongoing.map((j) => j.id));
        setJobs(next);
        if (windows) {
          setGaps(windows);
          setReady(true);
        }
        setProblem(false);
        if (finished) {
          setVersion((v) => v + 1);
          await refresh();
        }
        if (current() && (visible || ongoing.length))
          timer = window.setTimeout(poll, ongoing.length ? 850 : 6000);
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
  }, [visible, scope, refresh, fail]);
  return { jobs, gaps, ready, problem, reload, version };
}
