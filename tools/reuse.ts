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
