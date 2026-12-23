import type { SubagentRequest } from "./subagent-request.js";

// A parent may retire a sibling after an early wake. Interrupting a model
// response before its usage arrives would block the parent's shared ledger.
// Delay only this targeted stop, only during the current model request.
export class ChildStop {
  private readonly controller = new AbortController();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private awaitingUsage = false;
  readonly signal: AbortSignal;

  constructor(
    private readonly source: AbortSignal,
    private readonly request: SubagentRequest,
  ) {
    this.signal = AbortSignal.any([this.controller.signal, request.stop.signal]);
    source.addEventListener("abort", this.cancel, { once: true });
    if (source.aborted) this.cancel();
  }

  private readonly cancel = () => {
    const state = this.request.runtime?.snapshot();
    if (this.awaitingUsage && state && state.stopReason === undefined && !this.signal.aborted) {
      const ms = this.request.report.remainingMs - (this.request.host.options.configuration.reserveMainDurationMs ?? 0);
      if (ms > 0) {
        this.timer = setTimeout(() => this.controller.abort(this.source.reason), ms);
        return;
      }
    }
    this.controller.abort(this.source.reason);
  };

  beforeModel(): void {
    if (this.source.aborted) this.controller.abort(this.source.reason);
    this.awaitingUsage = true;
  }

  afterModel(): void {
    this.awaitingUsage = false;
    if (this.source.aborted) this.controller.abort(this.source.reason);
  }

  close(): void {
    this.source.removeEventListener("abort", this.cancel);
    if (this.timer !== undefined) clearTimeout(this.timer);
  }
}
