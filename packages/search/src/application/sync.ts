import type { SearchDocument, Snapshot } from "../domain/document.js";
import { project } from "./project.js";

export type Job = { id: string; sequence: bigint; lease: string };
type Stage = "read" | "project" | "write";
export type Source = {
  read(id: string): Promise<Snapshot>;
  retry(job: Job, stage: Stage): Promise<void>;
  complete(sequence: bigint): Promise<void>;
};

// Resolve only after this version or a newer one is present in every target index.
export type Write = (document: SearchDocument, sequence: bigint) => Promise<void>;

export async function sync(job: Job, source: Source, write: Write) {
  const { id, sequence } = job;
  let stage: Stage = "read";
  try {
    const snapshot = await source.read(id);
    stage = "project";
    const document = project(snapshot);
    stage = "write";
    await write(document, sequence);
  } catch {
    await source.retry(job, stage);
    return "retry";
  }
  await source.complete(sequence);
  return "done";
}
