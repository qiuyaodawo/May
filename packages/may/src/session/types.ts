import type { AgentRuntime, ContinueOptions, Message, RunOptions, RuntimeDescriptor } from "../core/index.js";
import type { SessionStore } from "./store.js";

/** Optional host delivery identity. Duplicates are rejected, not submitted again.
 * @experimental
 */
export interface SessionSubmitOptions extends Omit<RunOptions, "stepInputSource"> {
  readonly stepInputSource?: never;
  readonly inputId?: string;
}

/** Session 的补充输入统一通过 steer() 保存和交付。
 * @experimental
 */
export interface SessionContinueOptions extends Omit<ContinueOptions, "stepInputSource"> {
  readonly stepInputSource?: never;
  /** 宿主提供的持久执行身份，同一个 Session 内只能提交一次。 */
  readonly continuationId?: string;
}

/** @public */
export interface ResumeSessionOptions {
  providerBodyRecording?: boolean | undefined;
  requestRecording?: "off" | "required";
  id: string;
  store: SessionStore;
  deferBranchPositions?: boolean;
  createRuntime(messages: Message[], info: SessionRuntimeInfo): AgentRuntime | Promise<AgentRuntime>;
}

/** @experimental */
export interface SessionForkOptions extends Omit<ResumeSessionOptions, "id"> {
  readonly sourceId: string;
  readonly positionSeq: number;
  readonly id?: string;
  readonly metadata?: Record<string, unknown>;
  readonly stateKeys?: readonly string[];
  readonly transformState?: (key: string, value: unknown) => unknown;
  readonly deferForkReady?: boolean;
}

/** @experimental */
export interface SessionModelMeasurement {
  readonly inputTokens: number;
  readonly contextMessageCount: number;
}

/** @experimental */
export interface SessionRuntimeInfo {
  readonly state?: Readonly<Record<string, unknown>>;
  readonly latestModelMeasurement?: SessionModelMeasurement;
  readonly runtime?: RuntimeDescriptor;
  readonly runtimeState?: unknown;
}
