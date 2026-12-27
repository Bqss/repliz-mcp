import type { Config } from "./config.js";

type QueryValue = string | number | string[] | undefined;

export interface RequestOptions {
  query?: Record<string, QueryValue>;
  body?: unknown;
}

const TIMEOUT_MS = 30_000;
const MAX_GET_RETRIES = 2;
const RETRYABLE = new Set([429, 502, 503, 504]);

const HINTS: Record<number, string> = {
  401: "Check REPLIZ_ACCESS_KEY and REPLIZ_SECRET_KEY.",
  402: "The Repliz plan or addon quota does not cover this.",
  403: "The key lacks permission, or the plan does not include this feature.",
  429: "Rate limited. Wait before trying again.",
};

export class ReplizError extends Error {
  constructor(message: string, readonly status?: number) {
    super(message);
    this.name = "ReplizError";
  }
}

export class ReplizClient {
  constructor(private readonly config: Config) {}

  async request<T = any>(method: string, path: string, options: RequestOptions = {}): Promise<T> {
    const { accessKey, secretKey, baseUrl } = this.config;
    if (!accessKey || !secretKey) {
      throw new ReplizError(
        "Repliz credentials are missing. Set REPLIZ_ACCESS_KEY and REPLIZ_SECRET_KEY in repliz-mcp/.env, then restart the MCP server.",
      );
    }

    const url = new URL(baseUrl + path);
    for (const [key, value] of Object.entries(options.query ?? {})) {
      if (Array.isArray(value)) value.forEach((item) => url.searchParams.append(`${key}[]`, item));
      else if (value !== undefined) url.searchParams.set(key, String(value));
    }

    const headers: Record<string, string> = {
      Accept: "application/json",
      Authorization: `Basic ${Buffer.from(`${accessKey}:${secretKey}`).toString("base64")}`,
    };
    if (options.body !== undefined) headers["Content-Type"] = "application/json";

    // Only reads are retried: repeating a write could publish the same post twice.
    const retries = method === "GET" ? MAX_GET_RETRIES : 0;
    for (let attempt = 0; ; attempt++) {
      let response: Response;
      let text: string;
      try {
        response = await fetch(url, {
          method,
          headers,
          body: options.body === undefined ? undefined : JSON.stringify(options.body),
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
        text = await response.text();
      } catch (error) {
        if (attempt < retries) {
          await sleep(500 * 2 ** attempt);
          continue;
        }
        const reason = error instanceof Error ? error.message : String(error);
        const warning =
          method === "GET" ? "" : " The change may still have been applied: check the current state before repeating it.";
        throw new ReplizError(`Could not get a response from Repliz (${reason}).${warning}`);
      }

      if (response.ok) return parseJson(text) as T;

      if (attempt < retries && RETRYABLE.has(response.status)) {
        const retryAfter = Number(response.headers.get("retry-after"));
        await sleep(retryAfter > 0 ? Math.min(retryAfter, 10) * 1000 : 500 * 2 ** attempt);
        continue;
      }
      throw new ReplizError(describeFailure(response.status, text), response.status);
    }
  }
}

function parseJson(text: string): unknown {
  if (!text) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

function describeFailure(status: number, text: string): string {
  const body = parseJson(text);
  const message = (body as { message?: unknown } | undefined)?.message;
  const detail = Array.isArray(message)
    ? message.join("; ")
    : typeof message === "string"
      ? message
      : text.slice(0, 300);
  return [`Repliz returned ${status}${detail ? `: ${detail}` : ""}.`, HINTS[status]].filter(Boolean).join(" ");
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
