export type AutoUnit = {
  key: string;
  primary: string[];
  replacement?: boolean;
  due: number;
  state: "baseline" | "waiting" | "running" | "manual" | "done";
  reason?: string;
};
export type AutoScan = { since: number; now: number; units: AutoUnit[] };
