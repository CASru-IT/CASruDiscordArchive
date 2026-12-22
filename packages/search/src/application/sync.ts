import { project, type SearchDocument, type Snapshot } from "../domain/document.js";

export type Job = { id: string; sequence: bigint };
export type Source = {
  read(id: string): Promise<Snapshot>;
  retry(sequence: bigint): Promise<void>;
  complete(sequence: bigint): Promise<void>;
};

// Resolve only after this version or a newer one is present in every target index.
export type Write = (document: SearchDocument, sequence: bigint) => Promise<void>;

export async function sync({ id, sequence }: Job, source: Source, write: Write) {
  try {
    const snapshot = await source.read(id);
    await write(project(snapshot), sequence);
  } catch {
    await source.retry(sequence);
    return "retry";
  }
  await source.complete(sequence);
  return "done";
}
