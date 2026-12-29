export type Purpose = "conversation" | "image" | "caption";
export type ModelTarget = {
  purpose: Purpose;
  url: string;
  model: string;
  version: string;
  dimensions: number;
  key?: string | undefined;
};
export type VisibleTarget = Omit<ModelTarget, "key" | "version"> & { hasKey: boolean };
export type ModelSettings = {
  view(): Promise<{ revision: number; targets: VisibleTarget[]; local: string[] }>;
  test(
    actor: string,
    revision: number,
    targets: Omit<ModelTarget, "version" | "dimensions">[],
    reset?: boolean,
  ): Promise<{ token: string; error: string; targets: VisibleTarget[]; changes: string }>;
  apply(actor: string, token: string, verified: boolean): Promise<boolean>;
  history(before?: string): Promise<Record<string, string | number>[]>;
};
