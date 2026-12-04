import type { MaybeCodeController } from "./controller.js";
import { isAgentMode } from "./agent-mode.js";
import {
  discoverCustomCommands,
  expandCustomCommand,
  splitCommandWords,
  type CustomCommand,
} from "./custom-commands.js";
import { exportSessionTranscript } from "./session-export.js";
import {
  maybeCodeSlashCommands,
  usage,
  type MaybeCodeSlashCommand,
  type MaybeCodeSlashCommandResult,
} from "./slash-commands.js";

export function customCommandArguments(input: string): string {
  return input
    .trimStart()
    .replace(/^\S+\s*/u, "")
    .trimEnd();
}

export function visibleCustomCommands(workspace: string): Promise<readonly CustomCommand[]> {
  return discoverCustomCommands(workspace, undefined, (name) => maybeCodeSlashCommands.find(name) !== undefined);
}

export async function invokeCustomCommand(
  input: string,
  name: string,
  controller: MaybeCodeController,
): Promise<MaybeCodeSlashCommandResult> {
  const command = (await visibleCustomCommands(controller.workspace)).find((item) => item.name === name.toLowerCase());
  if (!command) return { type: "unknown", command: name };
  const prompt = await expandCustomCommand(command, customCommandArguments(input), controller.workspace);
  const mode = command.mode;
  if (mode !== undefined && mode !== controller.agentMode) {
    await controller.setAgentMode(mode);
  }
  return { type: "skill.run-started", run: await controller.submit({ input: prompt }) };
}

export async function executeWorkflowCommand(
  definition: MaybeCodeSlashCommand,
  input: string,
  arguments_: readonly string[],
  controller: MaybeCodeController,
): Promise<MaybeCodeSlashCommandResult> {
  const argument = arguments_[0];
  switch (definition.name) {
    case "/mode":
    case "/plan": {
      if (arguments_.length > 1) return usage(definition);
      if (definition.name === "/plan" && argument === "show") {
        return display((await controller.readPlan()) ?? `No plan saved at ${controller.planPath}`);
      }
      if (definition.name === "/mode" && argument === undefined) return display(`Agent mode: ${controller.agentMode}`);
      const requested =
        definition.name === "/mode"
          ? argument
          : argument === "off" || argument === "exit"
            ? "build"
            : argument === undefined || argument === "on"
              ? "plan"
              : undefined;
      if (!isAgentMode(requested)) return usage(definition);
      await controller.setAgentMode(requested);
      return display(`Agent mode: ${requested}`);
    }
    case "/btw": {
      const question = customCommandArguments(input);
      if (!question) return usage(definition);
      return display(await controller.askAside(question));
    }
    case "/queue": {
      const text = customCommandArguments(input);
      if (!text || text === "list") {
        const items = controller.followUps.listFollowUps();
        return display(
          items.map((item) => `${item.id}  ${item.message}`).join("\n") || "The follow-up queue is empty.",
        );
      }
      if (text === "clear") {
        controller.followUps.clearFollowUps();
        return display("Cleared the follow-up queue.");
      }
      if (argument === "cancel" && arguments_.length <= 2) {
        const id = arguments_[1];
        const removed = controller.followUps.cancelFollowUp(id);
        return display(removed ? "Cancelled the queued follow-up." : "No matching follow-up.");
      }
      const item = controller.followUps.enqueueFollowUp(text);
      return display(`Queued follow-up ${item.id}.`);
    }
    case "/export": {
      const words = [...splitCommandWords(customCommandArguments(input))];
      const format = words[0] === "markdown" || words[0] === "json" ? words.shift() : undefined;
      const sanitize = words[0] === "--sanitize";
      if (sanitize) words.shift();
      const [outputPath] = words;
      if (words.length > 1 || outputPath?.startsWith("-")) return usage(definition);
      const path = await exportSessionTranscript({
        workspace: controller.workspace,
        sessionId: controller.sessionId,
        history: await controller.history(),
        sanitize,
        ...(format === "json" || format === "markdown" ? { format } : {}),
        ...(outputPath === undefined ? {} : { outputPath }),
      });
      return display(`Exported the session to ${path}`);
    }
    default:
      return usage(definition);
  }
}

function display(text: string): MaybeCodeSlashCommandResult {
  return { type: "display", text };
}
