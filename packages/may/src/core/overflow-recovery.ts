import { ModelResponseValidationError } from "./errors.js";
import type { MayEventPayload } from "./events.js";

const ratios = [0.85, 0.7, 0.5, 0.35];

export async function recoverModelOverflow<T>(
  invoke: (emit: (event: MayEventPayload) => void) => Promise<T>,
  recover: ((ratio: number) => Promise<boolean>) | undefined,
  emit: (event: MayEventPayload) => void,
  signal: AbortSignal,
): Promise<T> {
  if (recover === undefined) return invoke(emit);
  let stage = 0;
  for (;;) {
    let visible = false;
    try {
      return await invoke((event) => {
        if (
          event.type === "model.server_tool.updated" ||
          ((event.type === "model.text.delta" || event.type === "model.reasoning.delta") && event.delta !== "")
        ) {
          visible = true;
        }
        emit(event);
      });
    } catch (error) {
      if (visible || signal.aborted || !isOverflow(error)) throw error;
      let changed = false;
      while (stage < ratios.length && !changed) {
        const ratio = ratios[stage++];
        if (ratio === undefined) break;
        changed = await recover(ratio);
      }
      if (!changed) throw error;
    }
  }
}

function isOverflow(error: unknown): boolean {
  if (error instanceof ModelResponseValidationError || typeof error !== "object" || error === null) return false;
  const status = "status" in error ? error.status : undefined;
  if (status !== 400) return false;
  const code = "providerCode" in error ? error.providerCode : "code" in error ? error.code : undefined;
  if (code === "context_length_exceeded") return true;
  const message = "message" in error && typeof error.message === "string" ? error.message : "";
  return /context[_ ]length[_ ]exceeded|maximum context length|context window.{0,50}(exceed|too (long|large))|(?:prompt|input).{0,24}too (long|large)|(?:input )?token count.{0,30}exceeds.{0,22}limit/iu.test(
    message,
  );
}
