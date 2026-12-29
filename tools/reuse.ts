type Job = {
  name: string;
  conclusion: string | null;
  steps?: { name: string; conclusion: string | null }[];
};
export function reusable(identity: string, jobs: Job[]) {
  const gates = jobs.filter((job) => job.name === "pr-ci");
  return (
    gates.length === 1 &&
    gates[0]?.conclusion === "success" &&
    gates[0].steps?.some((step) => step.name === identity && step.conclusion === "success") === true
  );
}

type Run = {
  id: number;
  display_title: string;
  run_number: number;
  run_started_at: string;
  run_attempt: number;
  head_sha: string;
  status: string;
  conclusion: string | null;
};
export function previousSuccess(
  number: number,
  sha: string,
  identity: string,
  api: (path: string) => unknown,
  confirmed?: (id: number) => void,
) {
  try {
    const result = api(`workflows/pr.yml/runs?event=pull_request&head_sha=${sha}&per_page=100`) as {
      total_count: number;
      workflow_runs: Run[];
    };
    if (result.total_count !== result.workflow_runs.length) return false;
    const earlier = result.workflow_runs.filter((r) => r.run_number < number);
    if (
      earlier.some(
        (run) =>
          run.head_sha !== sha ||
          run.status !== "completed" ||
          !Number.isFinite(Date.parse(run.run_started_at)),
      )
    )
      return false;
    // Reruns retain the original number. Ambiguous timestamps require a fresh check.
    earlier.sort(
      (a, b) =>
        Date.parse(b.run_started_at) - Date.parse(a.run_started_at) || b.run_number - a.run_number,
    );
    for (const [index, run] of earlier.entries()) {
      if (!["success", "cancelled"].includes(run.conclusion ?? "")) return false;
      const next = earlier[index + 1];
      if (
        next &&
        next.run_started_at === run.run_started_at &&
        (run.run_attempt > 1 || next.run_attempt > 1)
      )
        return false;
      const { jobs, total_count } = api(`runs/${run.id}/attempts/${run.run_attempt}/jobs`) as {
        jobs: Job[];
        total_count: number;
      };
      if (
        run.conclusion === "cancelled" &&
        run.run_attempt === 1 &&
        run.display_title === "Validation edited" &&
        total_count === 0 &&
        jobs.length === 0
      )
        continue;
      if (run.conclusion !== "success" || !reusable(identity, jobs)) return false;
      confirmed?.(run.id);
      return true;
    }
  } catch {
    console.warn("版の照合に失敗したため再検査します");
  }
  return false;
}

export function editOnly(action: string, baseChanged: boolean, attempt: string | undefined) {
  return action === "edited" && !baseChanged && attempt === "1";
}
