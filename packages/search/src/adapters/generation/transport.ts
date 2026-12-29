type Failure = "unconfigured" | "invalid" | "unavailable" | "limit" | "timeout";
export class GenerationError extends Error {
  readonly code: Failure;
  constructor(code: Failure) {
    super(code);
    this.code = code;
  }
}

async function read(response: Response): Promise<unknown> {
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw new GenerationError("unavailable");
  }
  const chunks: Buffer[] = [];
  let size = 0;
  const reader = response.body.getReader();
  while (true) {
    const { done, value: chunk } = await reader.read();
    if (done) break;
    size += chunk.byteLength;
    if (size > 4 * 1024 * 1024) {
      await reader.cancel();
      throw new GenerationError("limit");
    }
    chunks.push(Buffer.from(chunk));
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new GenerationError("invalid");
  }
}

export async function post(
  request: typeof fetch,
  target: { base: string; model: string; key: string | undefined },
  path: string,
  body: object,
  signal?: AbortSignal,
) {
  try {
    const response = await request(target.base + "/" + path, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(target.key ? { authorization: "Bearer " + target.key } : {}),
      },
      body: JSON.stringify({ model: target.model, ...body }),
      redirect: "error",
      signal: signal
        ? AbortSignal.any([signal, AbortSignal.timeout(60000)])
        : AbortSignal.timeout(60000),
    });
    const result = await read(response);
    if (result && typeof result === "object" && "model" in result && result.model !== target.model)
      throw new GenerationError("invalid");
    return result;
  } catch (error) {
    if (error instanceof GenerationError) throw error;
    if (error instanceof Error && error.name === "TimeoutError")
      throw new GenerationError("timeout");
    throw new GenerationError("unavailable");
  }
}
