import { stat } from "node:fs/promises";
import { join } from "node:path";
import type { CoordinationRuntime, CoordinationSnapshot } from "@sortedyuan/coordination";
import { hasErrorCode, withFileAccess } from "@sortedyuan/may/storage";
import type { SelectedMaybeCodeModel } from "./model.js";

export function clampTeamOutput(selected: SelectedMaybeCodeModel): SelectedMaybeCodeModel {
  const maxOutputTokens = Math.min(
    4096,
    selected.limits?.maxOutputTokens ?? 4096,
    ...[selected.options.maxTokens, selected.options.maxOutputTokens].filter(
      (value): value is number => typeof value === "number" && Number.isSafeInteger(value) && value > 0,
    ),
  );
  return {
    ...selected,
    options: { ...selected.options, maxTokens: maxOutputTokens, maxOutputTokens },
    limits: { ...selected.limits, maxOutputTokens },
  };
}

export async function checkTeamCancellation(directory: string, cancel: () => void, fail = cancel): Promise<void> {
  const path = join(directory, "cancel.request.json");
  try {
    await withFileAccess(path, "shared", () => stat(path));
  } catch (error) {
    if (hasErrorCode(error, "ENOENT")) return;
    fail();
    throw error;
  }
  cancel();
}

interface TeamStatusOptions {
  readonly failureMessage: string;
  readonly includeDetail?: boolean;
  readonly writeStatus?: (snapshot: CoordinationSnapshot) => Promise<void>;
}

export class TeamRunnerSupport {
  private runtime: CoordinationRuntime | undefined;
  private relay: Promise<void> | undefined;
  private timer: ReturnType<typeof setInterval> | undefined;
  private cancelling: Promise<void> | undefined;
  private readonly tasks = new Set<Promise<void>>();
  private readonly errors: unknown[] = [];
  private readonly failure: Promise<unknown>;
  private readonly resolveFailure: (error: unknown) => void;

  constructor(
    private readonly id: string,
    private readonly directory: string,
    private readonly signal: AbortSignal | undefined,
  ) {
    let resolveFailure: ((error: unknown) => void) | undefined;
    this.failure = new Promise<unknown>((resolve) => {
      resolveFailure = resolve;
    });
    if (resolveFailure === undefined) throw new Error("Team failure handler is unavailable");
    this.resolveFailure = resolveFailure;
  }

  private readonly cancel = (): void => {
    if (this.runtime && !this.cancelling) {
      this.cancelling = this.runtime.cancel(`cancel-${this.id}`);
      this.track(this.cancelling);
    }
  };

  private track(operation: Promise<void>): void {
    const task = operation.then(
      () => {
        this.tasks.delete(task);
      },
      (error) => {
        this.tasks.delete(task);
        this.errors.push(error);
        this.resolveFailure(error);
        this.cancel();
      },
    );
    this.tasks.add(task);
  }

  attach(runtime: CoordinationRuntime, write: (text: string) => void, options: TeamStatusOptions): void {
    this.runtime = runtime;
    this.relay = this.relayEvents(runtime, write, options);
    this.track(this.relay);
  }

  private async relayEvents(
    runtime: CoordinationRuntime,
    write: (text: string) => void,
    options: TeamStatusOptions,
  ): Promise<void> {
    const statuses = new Map<string, string>();
    for await (const event of runtime.events) {
      if (event.type === "state.changed") {
        for (const task of event.snapshot.tasks) {
          if (statuses.get(task.id) === task.status) continue;
          statuses.set(task.id, task.status);
          const detail = options.includeDetail && task.detail ? `: ${task.detail}` : "";
          write(`[${task.id}] ${task.status}${detail}\n`);
        }
        if (options.writeStatus) await options.writeStatus(event.snapshot);
      } else if (
        event.type === "agent.event" &&
        event.event.type === "run.event" &&
        event.event.event.type === "tool.started"
      ) {
        write(`[${event.taskId}] tool ${event.event.event.call.name}\n`);
      } else if (event.type === "runtime.failed") write(options.failureMessage);
    }
  }

  async watchRuntimeCancellation(): Promise<void> {
    const check = () => checkTeamCancellation(this.directory, this.cancel);
    this.signal?.addEventListener("abort", this.cancel, { once: true });
    await check();
    if (this.signal?.aborted) this.cancel();
    this.pollCancellation(check);
    await this.cancelling;
  }

  pollCancellation(check: () => Promise<void>): void {
    this.timer = setInterval(() => this.track(check()), 300);
  }

  async wait(runtime: CoordinationRuntime): Promise<CoordinationSnapshot> {
    const result = await Promise.race([
      runtime.wait(),
      this.failure.then((error) => {
        throw error;
      }),
    ]);
    await this.cancelling;
    return result;
  }

  async close(runtime: CoordinationRuntime | undefined): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.signal?.removeEventListener("abort", this.cancel);
    const results = await Promise.allSettled([runtime?.close(), this.relay]);
    while (this.tasks.size) await Promise.all(this.tasks);
    const failures = [
      ...new Set([
        ...this.errors,
        ...results.flatMap((result) => (result.status === "rejected" ? [result.reason] : [])),
      ]),
    ];
    if (failures.length) throw new AggregateError(failures, "Team background operations failed");
  }
}
