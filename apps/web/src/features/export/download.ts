export type ArchiveSink = {
  write: (chunk: Uint8Array) => Promise<void>;
  close: () => Promise<void>;
  abort: () => Promise<void>;
};

export async function receiveArchive(
  response: Response,
  open: () => Promise<ArchiveSink>,
  signal?: AbortSignal,
): Promise<"saved" | "interrupted" | "unknown" | "unavailable" | "unauthorized"> {
  if (response.status === 401 || response.status === 403) return "unauthorized";
  if (response.status === 422) return "unknown";
  if (
    !response.ok ||
    response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() !==
      "application/zip" ||
    !response.body
  )
    return "unavailable";
  let sink: ArchiveSink | undefined;
  const reader = response.body.getReader();
  try {
    sink = await open();
    const checkAbort = () => {
      if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
    };
    checkAbort();
    while (true) {
      checkAbort();
      const chunk = await reader.read();
      checkAbort();
      if (chunk.done) break;
      await sink.write(chunk.value);
    }
    checkAbort();
    await sink.close();
    checkAbort();
    return "saved";
  } catch {
    try {
      await reader.cancel();
    } catch {
      /* already closed */
    }
    try {
      await sink?.abort();
    } catch {
      /* preserve the original failure */
    }
    return "interrupted";
  } finally {
    reader.releaseLock();
  }
}
