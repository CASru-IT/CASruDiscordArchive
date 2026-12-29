import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { GenerationError, post } from "./transport.js";

export { GenerationError };

type Embedding = "conversation" | "image";
type Purpose = Embedding | "caption";
type Endpoint = { url?: string; key?: string };
type Target = Endpoint & { model: string; version: string; dimensions?: number };
export type GenerationConfig = { common?: Endpoint } & Partial<Record<Purpose, Target>>;
export type Photo = { mime: string; bytes: Uint8Array };
export type Generation = ReturnType<typeof generation>;
const instruction = "色と主な物を日本語で短く説明してください。";
const maxTokens = 128;
export const maxImageBytes = 8 * 1024 * 1024;

function valid(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}
export function resolve(config: GenerationConfig, purpose: Purpose, detecting = false) {
  const target = config?.[purpose];
  const endpoint = target?.url === undefined ? config?.common : target;
  const key = target?.key ?? (target?.url === undefined ? endpoint?.key : undefined);
  const url = endpoint?.url;
  if (
    !valid(url) ||
    !valid(target?.model) ||
    !valid(target?.version) ||
    (target.key !== undefined && !valid(target.key)) ||
    (key !== undefined && (!valid(key) || /[\r\n]/.test(key))) ||
    /[?#\\\s]/.test(url) ||
    !/^https?:\/\/[^/]/i.test(url) ||
    !URL.canParse(url)
  )
    throw new GenerationError("unconfigured");
  const parsed = new URL(url);
  if (parsed.username || parsed.password) throw new GenerationError("unconfigured");
  const dimensions = target.dimensions;
  if (
    !detecting &&
    purpose !== "caption" &&
    (!dimensions || !Number.isSafeInteger(dimensions) || dimensions < 1)
  )
    throw new GenerationError("unconfigured");
  return {
    base: parsed.href.replace(/\/+$/, ""),
    key,
    model: target.model,
    version: target.version,
    dimensions,
  };
}
function picture({ mime, bytes }: Photo) {
  if (!["image/png", "image/jpeg", "image/webp", "image/gif"].includes(mime) || !bytes.byteLength)
    throw new GenerationError("invalid");
  if (bytes.byteLength > maxImageBytes) throw new GenerationError("limit");
  return {
    type: "image_url",
    image_url: { url: "data:" + mime + ";base64," + Buffer.from(bytes).toString("base64") },
  };
}
function object(x: unknown): Record<string, unknown> {
  if (!x || typeof x !== "object" || Array.isArray(x)) throw new GenerationError("invalid");
  return x as Record<string, unknown>;
}
function vectors(data: unknown, count: number, dimensions: number | undefined) {
  if (!Array.isArray(data) || data.length !== count) throw new GenerationError("invalid");
  const output: number[][] = [];
  for (const item of data) {
    const { index, embedding } = object(item);
    if (
      typeof index !== "number" ||
      !Number.isInteger(index) ||
      index < 0 ||
      index >= count ||
      output[index] ||
      !Array.isArray(embedding) ||
      (dimensions !== undefined && embedding.length !== dimensions) ||
      (dimensions === undefined && embedding.length > 16000) ||
      !embedding.every(Number.isFinite)
    )
      throw new GenerationError("invalid");
    const norm = Math.sqrt(embedding.reduce((n, x) => n + x * x, 0));
    if (!norm || !Number.isFinite(norm)) throw new GenerationError("invalid");
    output[index] = embedding.map((x) => x / norm);
  }
  return output;
}
function checkText(inputs: string[]) {
  if (!inputs.length || !inputs.every(valid)) throw new GenerationError("invalid");
  if (inputs.reduce((size, input) => size + Buffer.byteLength(input), 0) > 256 * 1024)
    throw new GenerationError("limit");
}

export function generation(
  config: GenerationConfig,
  request: typeof fetch = fetch,
  detecting = false,
) {
  async function embed(purpose: Embedding, input: string | string[] | Photo, signal?: AbortSignal) {
    const target = resolve(config, purpose, detecting);
    const text = typeof input === "string" || Array.isArray(input);
    if (text) checkText(typeof input === "string" ? [input] : input);
    const body = text ? { input } : { messages: [{ role: "user", content: [picture(input)] }] };
    const result = object(await post(request, target, "embeddings", body, signal));
    const output = vectors(result.data, Array.isArray(input) ? input.length : 1, target.dimensions);
    const entry = config[purpose];
    if (detecting && entry && entry.dimensions === undefined)
      entry.dimensions = output[0]?.length ?? 0;
    return output;
  }
  return {
    dimensions(purpose: Embedding) {
      return Number(resolve(config, purpose).dimensions);
    },
    profile(purpose: Purpose) {
      const { model, version, dimensions } = resolve(config, purpose);
      const format =
        purpose === "caption"
          ? [instruction, maxTokens]
          : ["raw-query", "l2", dimensions, purpose === "image" ? "data-url" : "text"];
      return createHash("sha256")
        .update(JSON.stringify([purpose, model, version, format]))
        .digest("hex");
    },
    conversations: (inputs: string[]) => embed("conversation", inputs),
    async image(photo: Photo) {
      return (await embed("image", photo))[0] as number[];
    },
    async query(purpose: Embedding, input: string, signal?: AbortSignal) {
      return (await embed(purpose, input, signal))[0] as number[];
    },
    async caption(photo: Photo) {
      const target = resolve(config, "caption");
      const content = [picture(photo), { type: "text", text: instruction }];
      const { choices } = object(
        await post(request, target, "chat/completions", {
          messages: [{ role: "user", content }],
          max_tokens: maxTokens,
        }),
      );
      if (!Array.isArray(choices) || choices.length !== 1) throw new GenerationError("invalid");
      const choice = object(choices[0]);
      const value = object(choice.message).content;
      if (choice.finish_reason !== "stop" || !valid(value)) throw new GenerationError("invalid");
      return value.trim();
    },
  };
}

export function localUrls() {
  return [
    ...new Set(
      (process.env.GENERATION_LOCAL_URLS ?? "")
        .split(",")
        .map((s) => s.trim().replace(/\/+$/, ""))
        .filter(Boolean),
    ),
  ];
}

export function fileConfig(path: string | undefined, local = localUrls()): GenerationConfig {
  if (!path) return {};
  try {
    const config: GenerationConfig & { confirmedExternalUrls?: unknown } = JSON.parse(
      readFileSync(path, "utf8"),
    );
    const confirmed = config.confirmedExternalUrls;
    for (const purpose of ["conversation", "image", "caption"] as const) {
      try {
        const { base } = resolve(config, purpose);
        if (
          !local.includes(base) &&
          !(base.startsWith("https://") && Array.isArray(confirmed) && confirmed.includes(base))
        )
          delete config[purpose];
      } catch {
        delete config[purpose];
      }
    }
    return config;
  } catch {
    return {};
  }
}

export function configuredGeneration(
  path: string | undefined = process.env.GENERATION_CONFIG_FILE,
  request: typeof fetch = fetch,
) {
  return generation(fileConfig(path), request);
}
