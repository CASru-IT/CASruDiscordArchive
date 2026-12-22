import { project, type SearchDocument, type Snapshot } from "../domain/document.js";

export type Job = { id: string; sequence: bigint };
type Stage = "read" | "project" | "write";
export type Source = {
  read(id: string): Promise<Snapshot>;
  retry(sequence: bigint, stage: Stage): Promise<void>;
  complete(sequence: bigint): Promise<void>;
};

// Resolve only after this version or a newer one is present in every target index.
export type Write = (document: SearchDocument, sequence: bigint) => Promise<void>;

export async function sync({ id, sequence }: Job, source: Source, write: Write) {
  let stage: Stage = "read";
  try {
    const snapshot = await source.read(id);
    stage = "project";
    const document = project(snapshot);
    stage = "write";
    await write(document, sequence);
  } catch {
    await source.retry(sequence, stage);
    return "retry";
  }
  await source.complete(sequence);
  return "done";
}
