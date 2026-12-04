import { decodeToolChangePreviewPresentation } from "@sortedyuan/coding-tools";
import { isLspRenamePreviewPresentationKind } from "@sortedyuan/lsp-tools";
import type { DelegationEvent } from "@sortedyuan/coordination/delegation/types";
import type { AgentApplicationEvent } from "@sortedyuan/may";
import { AsyncEventQueue, isStreamingMayEvent } from "@sortedyuan/may/core";
import type { MaybeCodeSessionEvent } from "./events.js";

export class MaybeCodeApplicationEvents {
  readonly events = this.read();
  private readonly queue = new AsyncEventQueue<MaybeCodeSessionEvent>({
    maxBufferedValues: 1024,
    isDroppable: (value) => value.type === "run.event" && isStreamingMayEvent(value.event),
  });
  private readonly backgroundTasks = new Set<Promise<void>>();
  private readonly backgroundErrors: unknown[] = [];

  push(event: MaybeCodeSessionEvent): void {
    this.queue.push(event);
  }

  close(): void {
    this.queue.close();
  }

  track(operation: Promise<unknown>): void {
    const task = operation.then(
      () => {
        this.backgroundTasks.delete(task);
      },
      (error) => {
        this.backgroundTasks.delete(task);
        this.backgroundErrors.push(error);
        this.queue.close();
      },
    );
    this.backgroundTasks.add(task);
  }

  async settle(results: readonly PromiseSettledResult<unknown>[]): Promise<void> {
    while (this.backgroundTasks.size) await Promise.all(this.backgroundTasks);
    const failures = [
      ...new Set([
        ...this.backgroundErrors,
        ...results.flatMap((result) => (result.status === "rejected" ? [result.reason] : [])),
      ]),
    ];
    if (failures.length) throw new AggregateError(failures, "MaybeCode background operations failed");
  }

  async relaySubagents(events: AsyncIterable<DelegationEvent>): Promise<void> {
    for await (const event of events) this.push(event);
  }

  async relay(events: AsyncIterable<AgentApplicationEvent>): Promise<void> {
    for await (const event of events) {
      if (event.type !== "tool.presentation" || isLspRenamePreviewPresentationKind(event.presentation.kind)) {
        this.push(event);
        continue;
      }
      const value = event.presentation;
      const preview = decodeToolChangePreviewPresentation(value.kind, value.version, value.data);
      if (preview === undefined) continue;
      this.push({
        type: "change.preview",
        runId: value.runId,
        step: value.step,
        toolCallId: value.toolCallId,
        preview,
      });
    }
  }

  private async *read(): AsyncIterable<MaybeCodeSessionEvent> {
    for await (const event of this.queue) yield event;
    if (this.backgroundErrors.length)
      throw new AggregateError(this.backgroundErrors, "MaybeCode background operations failed");
  }
}
