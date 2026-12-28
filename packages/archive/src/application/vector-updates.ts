export type AutoUnit = {
  key: string;
  primary: string[];
  due: number;
  state: "baseline" | "waiting" | "running" | "manual" | "done";
  reason?: string;
};
export type AutoScan = { since: number; now: number; units: AutoUnit[] };
