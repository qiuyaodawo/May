import { AsyncStateSerializer, omitUndefined, type ModelRequestSink } from "../core/index.js";
import type { SessionEvent, SessionEventPayload } from "./events.js";
import { prepareModelRequest } from "./request-recorder.js";

interface RequestRecordingOptions {
  readonly providerBodyRecording: boolean;
  readonly record: (event: SessionEventPayload) => Promise<void>;
  readonly recordBatch: (events: readonly SessionEventPayload[]) => Promise<void>;
  readonly fail: () => void;
}

export class RequestRecordingController {
  private readonly operations = new AsyncStateSerializer();
  private readonly definitions = new Set<string>();
  private readonly attempts = new Map<string, number>();

  constructor(
    history: readonly SessionEvent[],
    private readonly options: RequestRecordingOptions,
  ) {
    for (const event of history) {
      if (event.type === "model.request.defined") this.definitions.add(event.id);
      if (event.type === "model.request.prepared") this.attempts.set(event.modelCallId, event.attempt);
    }
  }

  readonly record: ModelRequestSink = (observation) => {
    const operation = this.operations.run(async () => {
      const identity = { runId: observation.runId, step: observation.step, modelCallId: observation.modelCallId };
      if (observation.type === "prepared") {
        const { batch, added, attempt } = prepareModelRequest(
          observation,
          this.options.providerBodyRecording,
          this.definitions,
          this.attempts,
        );
        await this.options.recordBatch(batch);
        for (const definition of added) this.definitions.add(definition.id);
        this.attempts.set(observation.modelCallId, attempt);
        return;
      }
      const attempt = this.attempts.get(observation.modelCallId) ?? 0;
      if (attempt === 0) throw new Error("Model outcome has no prepared request");
      await this.options.record(
        observation.type === "started"
          ? { type: "model.attempt.started", ...identity, attempt }
          : observation.type === "completed"
            ? omitUndefined({
                type: "model.attempt.completed",
                ...identity,
                attempt,
                durationMs: observation.durationMs,
                usage: observation.usage,
              })
            : omitUndefined({
                type: "model.attempt.failed",
                ...identity,
                attempt,
                cancelled: observation.cancelled,
                errorName: observation.errorName,
                durationMs: observation.durationMs,
                httpStatus: observation.httpStatus,
              }),
      );
    });
    return operation.catch((error) => {
      this.options.fail();
      throw error;
    });
  };
}
