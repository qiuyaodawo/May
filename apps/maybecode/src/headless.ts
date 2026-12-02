import { omitUndefined, serializeError, type MayEvent } from "@sortedyuan/may/core";
import { MayConfigError } from "@sortedyuan/may/config";
import type { OpenConfiguredMaybeCodeOptions } from "./configured-options.js";
import type { MaybeCodeController } from "./controller.js";
import { MaybeCodeConfigError, MaybeCodeUsageError } from "./errors.js";
import { resolveWorkspace } from "./configured-resolvers.js";
import { createHeadlessWorktree } from "./headless-worktree.js";
import type { MaybeCodeHeadlessCommand } from "./noninteractive-args.js";
import { flushStdout, redirectConsoleToStderr } from "./stdio.js";

type OpenController = (options: OpenConfiguredMaybeCodeOptions) => Promise<MaybeCodeController>;

export async function runHeadless(
  command: MaybeCodeHeadlessCommand,
  loadController: () => Promise<OpenController>,
): Promise<number> {
  const restore = redirectConsoleToStderr();
  const cancellation = new AbortController();
  const interrupt = () => cancellation.abort(new Error("Interrupted by SIGINT"));
  process.once("SIGINT", interrupt);
  try {
    const prompt = await readPrompt(command.prompt, cancellation.signal);
    const requestedWorkspace = command.workspace ?? process.cwd();
    const root = await resolveWorkspace(requestedWorkspace).catch((error: unknown) => {
      throw new MaybeCodeConfigError(
        `Cannot open workspace "${requestedWorkspace}": ${serializeError(error).message}`,
        { cause: error },
      );
    });
    const workspace =
      command.worktree === undefined ? root : await createHeadlessWorktree(root, command.worktree, cancellation.signal);
    if (command.worktree !== undefined && command.format === "text") {
      process.stderr.write(`Using Git worktree ${workspace}\n`);
    }
    cancellation.signal.throwIfAborted();
    const open = await loadController();
    const app = await open(
      omitUndefined({
        workspace,
        configPath: command.configPath,
        model: command.model,
        permissionMode: command.permissionMode,
        autoResume: command.autoResume,
        sessionId: command.sessionId,
        maxSteps: command.maxSteps,
      }),
    );
    let approvalError: Error | undefined;
    let eventError: unknown;
    const session = { sessionId: app.sessionId, workspace: app.workspace };
    const streamedText = new Set<string>();
    const events = (async () => {
      for await (const item of app.events) {
        const observed = item.type === "delegation.event" ? item.event : item;
        if (observed.type === "permission.event" && observed.event.type === "approval.requested") {
          approvalError ??= new Error(
            `Tool "${observed.event.request.tool.name}" requires approval. Use --yolo to auto-approve eligible tools.`,
          );
          app.cancel(approvalError.message);
        }
        if (observed.type !== "run.event") continue;
        const event = observed.event;
        if (item.type === "delegation.event" && !event.type.startsWith("tool.")) continue;
        if (event.type === "model.text.delta") streamedText.add(event.runId);
        if (event.type === "model.completed" && !streamedText.delete(event.runId)) {
          const delta = event.message.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("");
          if (delta) writeEvent({ ...event, type: "model.text.delta", delta }, command.format, session);
        }
        writeEvent(event, command.format, session);
      }
    })().catch((error: unknown) => {
      eventError = error;
      app.cancel("Headless event stream failed");
    });
    try {
      const run = await app.submit({ input: prompt, signal: cancellation.signal });
      await run.result;
    } catch (error) {
      throw approvalError ?? eventError ?? error;
    } finally {
      try {
        await app.close();
      } finally {
        await events;
      }
    }
    if (eventError !== undefined) throw eventError;
    cancellation.signal.throwIfAborted();
    return 0;
  } catch (error) {
    if (command.format === "json") json({ type: "error", error: serializeError(error) });
    else process.stderr.write(`Error: ${serializeError(error).message}\n`);
    if (cancellation.signal.aborted) return 130;
    return error instanceof MaybeCodeUsageError ||
      error instanceof MaybeCodeConfigError ||
      error instanceof MayConfigError
      ? 2
      : 1;
  } finally {
    process.removeListener("SIGINT", interrupt);
    restore();
    await flushStdout();
  }
}

async function readPrompt(argument: string | undefined, signal: AbortSignal): Promise<string> {
  const usePipe = argument === "-" || !process.stdin.isTTY;
  let piped = "";
  if (usePipe) {
    if (process.stdin.isTTY) throw new MaybeCodeUsageError("Pipe a prompt to stdin when using -p -");
    using abort = addStdinAbort(signal);
    if (argument === undefined || argument === "-" || (await pipeHasInput(signal))) {
      process.stdin.setEncoding("utf8");
      for await (const chunk of process.stdin) {
        signal.throwIfAborted();
        if (typeof chunk === "string") piped += chunk;
      }
    } else {
      process.stdin.destroy();
    }
  }
  signal.throwIfAborted();
  const prompt = [piped.trimEnd(), argument === "-" ? undefined : argument].filter(Boolean).join("\n\n");
  if (!prompt.trim()) throw new MaybeCodeUsageError("Provide a prompt as an argument or through stdin");
  return prompt;
}

function pipeHasInput(signal: AbortSignal): Promise<boolean> {
  const input = process.stdin;
  if (input.readableLength || input.readableEnded) return Promise.resolve(input.readableLength !== 0);
  return new Promise((resolve, reject) => {
    const clean = () => {
      clearTimeout(timer);
      input.off("readable", ready);
      input.off("end", finished);
      input.off("error", failed);
      signal.removeEventListener("abort", aborted);
    };
    const complete = (value: boolean) => {
      clean();
      resolve(value);
    };
    const ready = () => complete(input.readableLength !== 0);
    const finished = () => complete(false);
    const failed = (error: Error) => {
      clean();
      reject(error);
    };
    const aborted = () => failed(new Error("Interrupted by SIGINT"));
    const timer = setTimeout(finished, 150);
    input.once("readable", ready);
    input.once("end", finished);
    input.once("error", failed);
    signal.addEventListener("abort", aborted, { once: true });
  });
}

function addStdinAbort(signal: AbortSignal): Disposable {
  signal.throwIfAborted();
  const abort = () => process.stdin.destroy();
  signal.addEventListener("abort", abort, { once: true });
  return { [Symbol.dispose]: () => signal.removeEventListener("abort", abort) };
}

function writeEvent(
  event: MayEvent,
  format: "text" | "json",
  session: { readonly sessionId: string; readonly workspace: string },
): void {
  if (format === "text") {
    if (event.type === "model.text.delta") process.stdout.write(event.delta);
    if (event.type === "run.completed" || event.type === "run.yielded") process.stdout.write("\n");
    return;
  }
  const { runId, seq, timestamp } = event;
  const common = { type: event.type, runId, seq, timestamp };
  if (event.type === "run.started") json({ ...common, ...session });
  if (event.type === "model.text.delta") json({ ...common, step: event.step, delta: event.delta });
  if (event.type === "tool.started" || event.type === "tool.completed" || event.type === "tool.failed") {
    json({
      ...common,
      type: event.type === "tool.failed" ? "tool.completed" : event.type,
      status: event.type === "tool.failed" ? "failed" : event.type === "tool.completed" ? "completed" : "in_progress",
      step: event.step,
      toolCallId: event.call.id,
      name: event.call.name,
      ...(event.type === "tool.failed" ? { error: event.error } : {}),
    });
  }
  if (event.type === "run.completed" || event.type === "run.yielded") {
    const { usage, steps, modelCalls, toolCalls, finishReason } = event.result;
    json({ ...common, type: "run.completed", usage, steps, modelCalls, toolCalls, finishReason });
  }
}

function json(value: unknown): void {
  process.stdout.write(JSON.stringify(value) + "\n");
}
