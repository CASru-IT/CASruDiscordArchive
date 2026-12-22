import { isDeepStrictEqual } from "node:util";
import type { Snapshot } from "../domain/document.js";
import { project } from "./project.js";

type Rebuild = {
  enqueue(): Promise<boolean>;
  ids(after: string): Promise<string[]>;
  read(id: string): Promise<Snapshot>;
  documents(ids: string[]): Promise<unknown[]>;
  count(): Promise<number>;
  finish(ok: boolean): Promise<void>;
};

async function matches(source: Rebuild) {
  let after = "",
    expected = 0;
  for (;;) {
    const ids = await source.ids(after);
    const last = ids.at(-1);
    if (!last) break;
    const docs = await source.documents(ids);
    for (const [index, id] of ids.entries()) {
      const doc = project(await source.read(id));
      if (!isDeepStrictEqual(doc, docs[index])) return false;
      if (!doc.erased) expected++;
    }
    after = last;
  }
  // All current IDs matched. An additional visible document must be stale.
  return expected === (await source.count());
}

export async function rebuild(source: Rebuild, retry?: () => Promise<boolean>) {
  while (await source.enqueue()) {
    /* cursor committed per page */
  }
  let ok = await matches(source);
  while (!ok && (await retry?.())) ok = await matches(source);
  await source.finish(ok);
  return ok;
}
