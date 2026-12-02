import { omitUndefined } from "@sortedyuan/may/core";
import { MAYBE_CODE_USAGE, parseMaybeCodeArgs } from "./args.js";
import type { OpenConfiguredMaybeCodeOptions } from "./configured-options.js";
import { MaybeCodeUsageError } from "./errors.js";
import { createNodeTerminal, type TerminalIO } from "@sortedyuan/tui/node-terminal";
import type { MaybeCodeController } from "./controller.js";
import type { runMaybeCodeMcpCommand } from "./mcp-auth.js";
import type { runMaybeCodeTeamCommand } from "./team.js";
import type { runMaybeCodeWebUI } from "./web-ui.js";

/** @experimental */
export interface RunMaybeCodeDependencies {
  readonly terminal?: TerminalIO;
  readonly open?: (options: OpenConfiguredMaybeCodeOptions) => Promise<MaybeCodeController>;
  readonly runRetainedUI?: (
    app: MaybeCodeController,
    options?: { readonly renderMode?: "fullscreen" | "inline" },
  ) => Promise<void>;
  readonly mcpAuth?: typeof runMaybeCodeMcpCommand;
  readonly team?: typeof runMaybeCodeTeamCommand;
  readonly runWebUI?: typeof runMaybeCodeWebUI;
}

/** @experimental */
export async function runMaybeCode(
  args: readonly string[],
  dependencies: RunMaybeCodeDependencies = {},
): Promise<number> {
  let terminal = dependencies.terminal;
  const outputTerminal = (): TerminalIO => {
    terminal ??= createNodeTerminal();
    return terminal;
  };
  let command;

  try {
    command = parseMaybeCodeArgs(args);
  } catch (error) {
    if (error instanceof MaybeCodeUsageError) {
      if (args[0] === "acp") {
        process.stderr.write(`ACP: ${error.message}\n`);
      } else if (args[0] === "run" || args.includes("--print") || args.includes("-p")) {
        if (args.some((value, index) => value === "--format" && args[index + 1] === "json")) {
          const { flushStdout } = await import("./stdio.js");
          process.stdout.write(
            JSON.stringify({ type: "error", error: { name: error.name, message: error.message } }) + "\n",
          );
          await flushStdout();
        } else {
          process.stderr.write(`Error: ${error.message}\n`);
        }
      } else {
        outputTerminal().write(`Error: ${error.message}\n\n${MAYBE_CODE_USAGE}`);
        await outputTerminal().close();
      }
      return 2;
    }
    await terminal?.close();
    throw error;
  }

  if (command.type === "help") {
    outputTerminal().write(MAYBE_CODE_USAGE);
    await outputTerminal().close();
    return 0;
  }

  try {
    if (command.type === "run") {
      const { runHeadless } = await import("./headless.js");
      return await runHeadless(
        command,
        async () => dependencies.open ?? (await import("./configured.js")).openConfiguredMaybeCode,
      );
    }
    if (command.type === "acp") {
      const { runAcpServer } = await import("./acp/server.js");
      return await runAcpServer(
        command,
        async () => dependencies.open ?? (await import("./configured.js")).openConfiguredMaybeCode,
      );
    }
    if (command.type === "team") {
      const cancellation = new AbortController();
      const interrupt = () => cancellation.abort(new Error("Team cancelled by user"));
      process.once("SIGINT", interrupt);
      try {
        const team = dependencies.team ?? (await import("./team.js")).runMaybeCodeTeamCommand;
        return await team(command, {
          write: (text) => outputTerminal().write(text),
          signal: cancellation.signal,
        });
      } finally {
        process.removeListener("SIGINT", interrupt);
        await outputTerminal().close();
      }
    }
    if (command.type === "mcp") {
      const cancellation = new AbortController();
      const interrupt = () => cancellation.abort(new Error("MCP authentication cancelled"));
      process.once("SIGINT", interrupt);
      try {
        const mcpAuth = dependencies.mcpAuth ?? (await import("./mcp-auth.js")).runMaybeCodeMcpCommand;
        await mcpAuth(command, {
          write: (text) => outputTerminal().write(text),
          signal: cancellation.signal,
        });
      } finally {
        process.removeListener("SIGINT", interrupt);
      }
      await outputTerminal().close();
      return 0;
    }
    if (dependencies.open === undefined) {
      const { missingMaybeCodeConfig } = await import("./onboarding-check.js");
      const path = await missingMaybeCodeConfig(command);
      if (path !== undefined) {
        const { runMaybeCodeOnboarding } = await import("./onboarding.js");
        if (!(await runMaybeCodeOnboarding(path, command))) {
          await terminal?.close();
          return 130;
        }
      }
    }
    const open = dependencies.open ?? (await import("./configured.js")).openConfiguredMaybeCode;
    const webUiModule =
      command.ui === "web" && dependencies.runWebUI === undefined ? await import("./web-ui.js") : undefined;
    const runWebUI = command.ui === "web" ? (dependencies.runWebUI ?? webUiModule?.runMaybeCodeWebUI) : undefined;
    const runRetainedUI =
      command.ui === "retained" || command.ui === "inline"
        ? (dependencies.runRetainedUI ?? (await import("./ui/retained-tui.js")).runRetainedTerminalUI)
        : undefined;
    if (webUiModule !== undefined) webUiModule.captureMaybeCodeControlToken();
    let app: MaybeCodeController;
    try {
      app = await open(
        omitUndefined({
          permissionMode: command.permissionMode,
          mcpInteractions: true,
          workspace: command.workspace,
          configPath: command.configPath,
          model: command.model,
          sessionId: command.sessionId,
          autoResume: command.autoResume,
        }),
      );
    } catch (error) {
      webUiModule?.clearCapturedMaybeCodeControlToken();
      throw error;
    }
    if (command.ui === "web") {
      if (runWebUI !== undefined) {
        await runWebUI(app, {
          ...omitUndefined({ port: command.port, readyJson: command.readyJson }),
          write: (text) => outputTerminal().write(text),
        });
      }
      await terminal?.close();
    } else {
      await terminal?.close();
      if (runRetainedUI !== undefined) {
        if (command.ui === "inline") {
          await runRetainedUI(app, { renderMode: "inline" });
        } else {
          await runRetainedUI(app);
        }
      }
    }
    return 0;
  } catch (error) {
    outputTerminal().write(`\nError: ${errorMessage(error)}\n`);
    await outputTerminal().close();
    return 1;
  }
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return typeof error === "string" ? error : "Unknown error";
}
