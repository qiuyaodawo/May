import type { Model, ModelRequest, ModelEvent } from "./model.js";
import { RunCheckpointError } from "./errors.js";
import { omitUndefined } from "./omit-undefined.js";

/** @experimental */
export interface ModelRequestRecord {
  readonly version: 1;
  readonly adapter: string;
  readonly purpose: "generation" | "compaction";
  readonly request: ModelRequest;
  readonly body?: unknown;
  readonly endpoint?: string;
  readonly protocol?: Readonly<Record<string, string>>;
  readonly omittedPaths?: readonly string[];
  readonly externalResourcePaths?: readonly string[];
}

/** @experimental */
export type ModelRequestObservation =
  | { readonly type: "prepared"; readonly record: ModelRequestRecord }
  | { readonly type: "started" }
  | { readonly type: "completed"; readonly durationMs: number; readonly usage?: import("./types.js").Usage }
  | {
      readonly type: "failed";
      readonly cancelled: boolean;
      readonly errorName: string;
      readonly durationMs: number;
      readonly httpStatus?: number;
    };

/** @experimental */
export type ModelRequestRecorder = (event: ModelRequestObservation) => Promise<void>;

/** @experimental */
export type ModelRequestSink = (
  event: ModelRequestObservation & {
    readonly runId: string;
    readonly step: number;
    readonly modelCallId: string;
  },
) => Promise<void>;

/** 在发送请求前等待记录完成，执行时使用同一份序列化内容。
 * @experimental
 */
export async function* executeRecordedRequest(
  record: ModelRequestRecord,
  recorder: ModelRequestRecorder | undefined,
  signal: AbortSignal,
  execute: (body: string) => AsyncIterable<ModelEvent>,
): AsyncIterable<ModelEvent> {
  const body = JSON.stringify(record.body);
  await recorder?.({ type: "prepared", record: snapshotRequestRecord(record) });
  if (recorder !== undefined) signal.throwIfAborted();
  await recorder?.({ type: "started" });
  const started = performance.now();
  let usage: import("./types.js").Usage | undefined;
  try {
    for await (const event of execute(body)) {
      if (event.type === "response.completed") usage = event.usage;
      yield event;
    }
  } catch (error) {
    await recorder?.(requestFailure(error, signal, started));
    throw error;
  }
  await recorder?.(omitUndefined({ type: "completed", durationMs: performance.now() - started, usage }));
}

/** @experimental */
export async function executeRecordedOperation<T>(
  record: ModelRequestRecord,
  recorder: ModelRequestRecorder | undefined,
  signal: AbortSignal,
  execute: (body: string) => Promise<T>,
): Promise<T> {
  const body = JSON.stringify(record.body);
  await recorder?.({ type: "prepared", record: snapshotRequestRecord(record) });
  if (recorder !== undefined) signal.throwIfAborted();
  await recorder?.({ type: "started" });
  const started = performance.now();
  let result: T;
  try {
    result = await execute(body);
  } catch (error) {
    await recorder?.(requestFailure(error, signal, started));
    throw error;
  }
  await recorder?.({ type: "completed", durationMs: performance.now() - started });
  return result;
}

function requestFailure(
  error: unknown,
  signal: AbortSignal,
  started: number,
): Extract<ModelRequestObservation, { type: "failed" }> {
  const status = error instanceof Error && "status" in error ? error.status : undefined;
  return {
    type: "failed",
    cancelled: signal.aborted,
    errorName: error instanceof Error ? error.name : "Error",
    durationMs: performance.now() - started,
    ...(typeof status === "number" && Number.isInteger(status) ? { httpStatus: status } : {}),
  };
}

/** @experimental */
export function requestEndpoint(url: string): string {
  const parsed = new URL(url);
  return `${parsed.origin}${parsed.pathname}`;
}

const RECORDED_URL_KEYS = new Set([
  "url",
  "image_url",
  "file_url",
  "fileUrl",
  "uri",
  "fileUri",
  "file_uri",
  "baseURL",
  "baseUrl",
]);

function scrubRecordedUrl(raw: string): { readonly scrubbed: string; readonly omitted: boolean } | undefined {
  if (!URL.canParse(raw)) return undefined;
  const url = new URL(raw);
  if (url.protocol !== "http:" && url.protocol !== "https:") return undefined;
  if (!url.search && !url.username && !url.password && !url.hash && !raw.includes("?") && !raw.includes("#")) {
    return { scrubbed: raw, omitted: false };
  }
  url.username = "";
  url.password = "";
  url.search = "";
  url.hash = "";
  return { scrubbed: url.toString(), omitted: true };
}

function snapshotRequestRecord(record: ModelRequestRecord): ModelRequestRecord {
  const snapshot = JSON.parse(JSON.stringify(record)) as ModelRequestRecord;
  const omittedPaths: string[] = [];
  const externalResourcePaths: string[] = [];
  let endpoint = snapshot.endpoint;
  if (typeof endpoint === "string") {
    const scrubbedEndpoint = scrubRecordedUrl(endpoint);
    if (scrubbedEndpoint?.omitted === true) {
      endpoint = scrubbedEndpoint.scrubbed;
      omittedPaths.push("/endpoint");
    }
  }
  const visit = (value: unknown, path: string): void => {
    if (value === null || typeof value !== "object") return;
    for (const [key, item] of Object.entries(value)) {
      const location = `${path}/${key}`;
      if (RECORDED_URL_KEYS.has(key) && typeof item === "string") {
        const result = scrubRecordedUrl(item);
        if (result !== undefined) {
          externalResourcePaths.push(location);
          if (result.omitted) {
            (value as Record<string, unknown>)[key] = result.scrubbed;
            omittedPaths.push(location);
          }
        }
      } else visit(item, location);
    }
  };
  visit(snapshot.request, "/request");
  visit(snapshot.body, "/body");
  return {
    ...snapshot,
    ...(endpoint === undefined ? {} : { endpoint }),
    ...(omittedPaths.length === 0 ? {} : { omittedPaths }),
    ...(externalResourcePaths.length === 0 ? {} : { externalResourcePaths }),
  };
}

/** 让应用自行发起的摘要和原生压缩调用使用同一记录通道。
 * @experimental
 */
export function withModelRequestRecording(model: Model, sink: ModelRequestSink): Model {
  if (model.supportsRequestRecording !== true) throw new Error("Model does not support complete request recording");
  const recorder = (
    runId = "standalone",
    step = 1,
    purpose: "generation" | "compaction" = "generation",
  ): ModelRequestRecorder => {
    const modelCallId = `${runId}:${purpose}:${crypto.randomUUID()}`;
    return async (event) => {
      try {
        await sink({
          ...event,
          ...(event.type === "prepared" ? { record: { ...event.record, purpose } } : {}),
          runId,
          step,
          modelCallId,
        });
      } catch (error) {
        throw new RunCheckpointError(error);
      }
    };
  };
  return {
    supportsRequestRecording: true,
    get configuration() {
      return model.configuration;
    },
    get reportsAttempts() {
      return model.reportsAttempts;
    },
    get capabilityVersion() {
      return model.capabilityVersion;
    },
    get limits() {
      return model.limits;
    },
    get tokenPrices() {
      return model.tokenPrices;
    },
    ...(model.preflight === undefined ? {} : { preflight: model.preflight.bind(model) }),
    stream(request, options) {
      return model.stream(request, {
        ...options,
        recordRequest: options.recordRequest ?? recorder(options.runId, options.step, options.purpose),
      });
    },
    ...(model.contextCompactor === undefined
      ? {}
      : {
          contextCompactor: {
            name: model.contextCompactor.name,
            compact(snapshot, options) {
              return model.contextCompactor!.compact(snapshot, {
                ...options,
                recordRequest: options.recordRequest ?? recorder(options.runId, options.step, "compaction"),
              });
            },
          },
        }),
  };
}
