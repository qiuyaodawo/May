import { createParser } from "eventsource-parser";
import { omitUndefined } from "@sortedyuan/may/core";
import { isRecord } from "./protocol-guards.js";

export function isLoopbackURL(url: string): boolean {
  return ["127.0.0.1", "localhost", "[::1]"].includes(new URL(url).hostname);
}

/** @experimental */
export async function* readSseData(
  response: Response,
  signal: AbortSignal,
  protocolError: (message: string, options?: ErrorOptions) => Error,
  providerName: string,
): AsyncGenerator<string> {
  if (!response.body) {
    throw protocolError(`${providerName} response has no body`);
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const dataEvents: string[] = [];
  const parser = createParser({
    onEvent: (event) => dataEvents.push(event.data),
  });
  const onAbort = () => {
    void reader.cancel(signal.reason).catch(() => undefined);
  };
  signal.addEventListener("abort", onAbort, { once: true });

  try {
    while (true) {
      throwIfAborted(signal);
      const { done, value } = await reader.read();
      throwIfAborted(signal);
      if (done) {
        // 流结束时补全事件终止符，以支持没有空白行的最后一个事件。
        parser.feed(`${decoder.decode()}\n\n`);
      } else {
        parser.feed(decoder.decode(value, { stream: true }));
      }
      for (const data of dataEvents) {
        throwIfAborted(signal);
        yield data;
      }
      dataEvents.length = 0;
      if (done) break;
    }

    throwIfAborted(signal);
  } finally {
    signal.removeEventListener("abort", onAbort);
    void reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

/** @experimental */
export function parseRetryAfterMs(value: string | null): number | undefined {
  if (value === null) return undefined;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.round(seconds * 1000);
  }
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? Math.max(0, timestamp - Date.now()) : undefined;
}

export async function parseProviderHttpError(response: Response, provider: string, requestIdHeader?: string) {
  const text = await response.text();
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
  }
  const body = isRecord(parsed) ? parsed : undefined;
  const error = isRecord(body?.error) ? body.error : undefined;
  return omitUndefined({
    text,
    status: response.status,
    message:
      typeof error?.message === "string"
        ? error.message
        : text || `${provider} request failed with status ${response.status}`,
    providerType: typeof error?.type === "string" ? error.type : undefined,
    providerCode: typeof error?.code === "string" || typeof error?.code === "number" ? error.code : undefined,
    requestId:
      requestIdHeader === undefined
        ? undefined
        : typeof body?.request_id === "string"
          ? body.request_id
          : (response.headers.get(requestIdHeader) ?? undefined),
    retryAfterMs: parseRetryAfterMs(response.headers.get("retry-after")),
  });
}

export function normalizeBaseURL(value: string, field = "baseURL"): string {
  const trimmed = value.replace(/\/+$/u, "");
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch (error) {
    throw new TypeError(`${field} must be a valid HTTP(S) URL`, { cause: error });
  }
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    trimmed.includes("?") ||
    trimmed.includes("#")
  ) {
    throw new TypeError(`${field} must be an HTTP(S) URL without credentials, query, or fragment`);
  }
  return trimmed;
}

export function sanitizeBaseURL(value: string): string {
  try {
    const url = new URL(value);
    const pathname = url.pathname.replace(/\/+$/u, "");
    return `${url.origin}${pathname}`;
  } catch {
    return value.replace(/\/+$/u, "");
  }
}

export async function cancelResponseBody(response: Response): Promise<void> {
  try {
    await response.body?.cancel();
  } catch {
    // Ignore cancellation failures when discarding non-2xx response bodies.
  }
}

function throwIfAborted(signal: AbortSignal): void {
  if (!signal.aborted) return;
  if (signal.reason instanceof Error) throw signal.reason;
  throw new DOMException("The operation was aborted", "AbortError");
}
