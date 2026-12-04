import type { JsonSchema, Message, Usage } from "./types.js";

/** @experimental */
export interface ToolDefinition {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: JsonSchema;
}

/** @experimental */
export interface ModelRequest {
  readonly messages: readonly Message[];
  readonly tools: readonly ToolDefinition[];
  readonly metadata?: Readonly<Record<string, unknown>>;
  readonly responseFormat?: ModelResponseFormat;
}

/** @experimental */
export type ModelResponseFormat =
  | { readonly type: "json" }
  | { readonly type: "jsonSchema"; readonly name: string; readonly schema: JsonSchema; readonly strict?: boolean };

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
  | { readonly type: "completed"; readonly durationMs: number; readonly usage?: Usage }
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
