import { type Job, type Source, sync, type Write } from "./sync.js";

type Services = Source & {
  claim(): Promise<Job | undefined>;
  prepare(): Promise<void>;
  write: Write;
};
type Result = "done" | "idle" | "retry";

export function indexStep(services: Services) {
  let ready = false;
  return async (): Promise<Result> => {
    if (!ready) {
      await services.prepare();
      ready = true;
    }
    const job = await services.claim();
    if (!job) return "idle";
    const result = await sync(job, services, services.write);
    if (result === "retry") ready = false;
    return result;
  };
}

export function startIndexing(step: () => Promise<Result>) {
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;
  async function poll() {
    let delay = 1000;
    try {
      const status = await step();
      if (status === "done") delay = 0;
      if (status === "idle") delay = 750;
    } catch {
      console.error("検索更新の準備または依頼処理を再試行します");
    }
    if (!stopped) timer = setTimeout(poll, delay).unref();
  }
  void poll();
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}
