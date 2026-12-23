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
  run_number: number;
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
) {
  try {
    const result = api(`workflows/pr.yml/runs?event=pull_request&head_sha=${sha}&per_page=100`) as {
      workflow_runs: Run[];
    };
    for (const run of result.workflow_runs
      .filter((r) => r.run_number < number)
      .sort((a, b) => b.run_number - a.run_number)) {
      if (
        run.head_sha !== sha ||
        run.status !== "completed" ||
        !["success", "cancelled"].includes(run.conclusion ?? "")
      )
        return false;
      const { jobs, total_count } = api(`runs/${run.id}/attempts/${run.run_attempt}/jobs`) as {
        jobs: Job[];
        total_count: number;
      };
      if (
        run.conclusion === "cancelled" &&
        run.run_attempt === 1 &&
        total_count === 0 &&
        jobs.length === 0
      )
        continue;
      return run.conclusion === "success" && reusable(identity, jobs);
    }
  } catch {
    console.warn("版の照合に失敗したため再検査します");
  }
  return false;
}
