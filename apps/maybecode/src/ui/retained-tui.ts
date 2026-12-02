import { readFile, stat } from "node:fs/promises";
import { extname } from "node:path";
import {
  createTuiRenderer,
  NodeTerminalDriver,
  TuiRuntime,
  TerminalImages,
  createTerminalClipboard,
  type Clipboard,
  type ComposerAttachment,
  type RuntimeRenderer,
  type RuntimeTerminal,
  type TuiRenderMode,
} from "@sortedyuan/tui";
import { TranscriptStore } from "@sortedyuan/tui/transcript";
import { omitUndefined, type ContentPart, type UserMessage } from "@sortedyuan/may/core";
import type { MaybeCodeController } from "../controller.js";
import { createMaybeCodeSlashCommandSuggester } from "../slash-command-suggestions.js";
import { MaybeCodeTerminalView } from "./terminal-view.js";
import { MaybeCodeTerminalWeb } from "../terminal-web.js";
import type { MaybeCodeKeymapOptions } from "../keymap.js";
import { consumeEvents } from "./retained-events.js";
import { handleCommand } from "./retained-commands.js";
import { errorMessage, isCancellation, modelLabel, refreshModelLabel } from "./retained-labels.js";

export interface RunRetainedTerminalUIOptions {
  readonly terminal?: RuntimeTerminal;
  readonly renderer?: RuntimeRenderer;
  readonly renderMode?: TuiRenderMode;
  readonly clipboard?: Clipboard;
  readonly keymap?: MaybeCodeKeymapOptions;
}

/** Default retained-screen MaybeCode terminal frontend. */
export async function runRetainedTerminalUI(
  app: MaybeCodeController,
  options: RunRetainedTerminalUIOptions = {},
): Promise<void> {
  const terminal = options.terminal ?? new NodeTerminalDriver();
  const renderer =
    options.renderer ?? createTuiRenderer(terminal, { ...(options.renderMode ? { mode: options.renderMode } : {}) });
  const store = new TranscriptStore();
  const displayedSteering = new Set<string>();
  const images = new TerminalImages(undefined, terminal.imageSupport?.protocol, {
    cellSize: () => terminal.imageSupport?.cellSize,
  });
  try {
    const history = await app.history();
    for (const event of history)
      if (event.type === "assistant.completed" || event.type === "input.submitted")
        await images.prepare(event.message.content);
    for (const event of history)
      if (event.type === "tool.completed" && event.content) await images.prepare(event.content);
    store.loadHistory(history);
    if (app.application.modelInfo?.searchStatus) store.appendNotice("info", app.application.modelInfo.searchStatus);
    for (const event of history) {
      if (event.type === "input.submitted" && event.inputId) displayedSteering.add(event.inputId);
      if (event.type === "input.steering.delivered")
        for (const inputId of event.inputIds) displayedSteering.add(inputId);
    }
  } catch (error) {
    await app.close();
    throw error;
  }

  let runtime: TuiRuntime | undefined;
  let closing = false;
  let eventFailure: unknown;
  const pendingRuns = new Set<Promise<void>>();
  const observeRun = (result: Promise<unknown>): void => {
    const pending = result
      .then(
        () => undefined,
        (error) => {
          if (!closing && !isCancellation(error)) store.appendNotice("error", errorMessage(error));
        },
      )
      .finally(() => {
        pendingRuns.delete(pending);
        if (!closing) view.setStatus(app.isRunning ? "Running" : "Ready");
      });
    pendingRuns.add(pending);
  };
  let resolveExit!: () => void;
  const exited = new Promise<void>((resolve) => (resolveExit = resolve));
  const finish = (): void => {
    if (closing) return;
    closing = true;
    runtime?.stop();
    resolveExit();
  };
  const web = new MaybeCodeTerminalWeb(app, finish);
  const handleProcessSignal = (): void => {
    if (app.isRunning) app.cancel("Interrupted by process signal");
    finish();
  };
  const view = new MaybeCodeTerminalView({
    isRunning: () => app.isRunning,
    permissionMode: () => app.permissionMode,
    clipboard: options.clipboard ?? createTerminalClipboard({ output: terminal }),
    keymap: options.keymap ?? omitUndefined({ leader: process.env.MAY_TUI_LEADER }),
    images,
    store,
    workspace: app.workspace,
    model: modelLabel(app),
    suggestions: createMaybeCodeSlashCommandSuggester(app),
    recordInput: (value) => !value.trimStart().startsWith("/"),
    onInvalidate: () => runtime?.requestRender(),
    onCancel: () => {
      if (app.isRunning) {
        app.cancel("Interrupted");
        view.setStatus("Cancelling");
      } else {
        finish();
      }
    },
    onSubmit: async (value, accepted, attachments) => {
      if (value.trimStart().startsWith("/")) {
        await handleCommand(value, app, store, view, finish, web, observeRun);
        return;
      }
      try {
        const input = await buildTerminalSubmissionInput(value, attachments);
        const run = await app.submit({ input });
        accepted?.();
        observeRun(run.result);
      } catch (error) {
        if (!isCancellation(error)) throw error;
      }
    },
  });
  process.on("SIGINT", handleProcessSignal);
  process.on("SIGTERM", handleProcessSignal);
  const refreshContextUsage = async (): Promise<void> => {
    if (closing) return;
    try {
      const inspection = await app.inspectContext();
      if (
        inspection !== undefined &&
        inspection.contextWindowTokens !== undefined &&
        inspection.contextWindowTokens > 0
      ) {
        view.setContextUsage({
          usedTokens: inspection.effectiveTokens,
          maxTokens: inspection.contextWindowTokens,
        });
      }
    } catch {
      // Context inspection is best-effort for status display.
    }
  };
  await refreshModelLabel(view, app);
  await refreshContextUsage();
  const refreshWorkspace = async () => {
    if (!app.getWorkspaceGit || closing) return;
    try {
      view.setWorkspaceGit(await app.getWorkspaceGit());
    } catch (error) {
      view.setWorkspaceGit({ path: app.workspace, status: "error", autoCommit: false, error: errorMessage(error) });
    }
  };
  await refreshWorkspace();
  let refreshingWorkspace = false;
  let workspaceTask: Promise<void> | undefined;
  const workspaceTimer = app.getWorkspaceGit
    ? setInterval(() => {
        if (refreshingWorkspace || closing) return;
        refreshingWorkspace = true;
        workspaceTask = refreshWorkspace()
          .catch((error) => {
            eventFailure = error;
            finish();
          })
          .finally(() => {
            refreshingWorkspace = false;
          });
      }, 2_000)
    : undefined;

  runtime = new TuiRuntime({
    terminal,
    renderer,
    ...(options.renderMode ? { renderMode: options.renderMode } : {}),
    root: view,
  });
  let eventTask: Promise<void> | undefined;
  try {
    runtime.start();
    eventTask = consumeEvents(app, store, view, () => closing, web.events, images, displayedSteering, finish).catch(
      (error) => {
        eventFailure = error;
        store.appendNotice("error", `Event stream failed: ${errorMessage(error)}`);
        finish();
      },
    );
    await exited;
  } finally {
    closing = true;
    if (workspaceTimer) clearInterval(workspaceTimer);
    process.removeListener("SIGINT", handleProcessSignal);
    process.removeListener("SIGTERM", handleProcessSignal);
    runtime.stop();
    view.dispose();
    const results = await Promise.allSettled([
      web.close(),
      ...pendingRuns,
      ...(workspaceTask ? [workspaceTask] : []),
      ...(eventTask ? [eventTask] : []),
    ]);
    const failures = results.flatMap((result) => (result.status === "rejected" ? [result.reason] : []));
    if (failures.length) {
      if (eventFailure !== undefined) failures.push(eventFailure);
      throw new AggregateError(failures, "MaybeCode terminal failed to close");
    }
  }
  if (eventFailure !== undefined) throw eventFailure;
}

const MAX_TERMINAL_IMAGE_BYTES = 10 * 1024 * 1024;
const IMAGE_MIME_BY_EXT: Readonly<Record<string, string>> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
};

async function buildTerminalSubmissionInput(
  value: string,
  attachments?: readonly ComposerAttachment[],
): Promise<string | UserMessage> {
  if (!attachments || attachments.length === 0) return value;
  const parts: ContentPart[] = [];
  if (value.trim() !== "") parts.push({ type: "text", text: value });
  for (const attachment of attachments) {
    const mediaType = IMAGE_MIME_BY_EXT[extname(attachment.path).toLowerCase()];
    if (mediaType === undefined) throw new Error(`Unsupported image attachment format: ${attachment.label}`);
    const info = await stat(attachment.path);
    if (!info.isFile() || info.size <= 0 || info.size > MAX_TERMINAL_IMAGE_BYTES) {
      throw new Error(`Image attachment must be a regular file up to 10 MiB: ${attachment.label}`);
    }
    const bytes = await readFile(attachment.path);
    parts.push({ type: "image", source: { type: "base64", mediaType, data: bytes.toString("base64") } });
  }
  return { role: "user", content: parts };
}
