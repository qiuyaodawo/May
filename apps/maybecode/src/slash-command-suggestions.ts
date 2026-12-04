import type { SessionSummary } from "@sortedyuan/may/session";
import type { MaybeCodeController } from "./controller.js";
import {
  MAYBECODE_COMPACTION_STRATEGIES,
  maybeCodeSlashCommands,
  reasoningEffortChoices,
  reasoningEffortDescription,
  type MaybeCodeSlashCommandSuggester,
} from "./slash-commands.js";
import { visibleCustomCommands } from "./workflow-commands.js";

export function createMaybeCodeSlashCommandSuggester(
  controller: MaybeCodeController,
  options: { readonly sessionCacheMs?: number } = {},
): MaybeCodeSlashCommandSuggester {
  const sessionCacheMs = options.sessionCacheMs ?? 1_000;
  if (!Number.isFinite(sessionCacheMs) || sessionCacheMs < 0) {
    throw new RangeError("sessionCacheMs must be a non-negative finite number");
  }
  let cachedSessions: readonly SessionSummary[] | undefined;
  let cachedAt = 0;

  const sessions = async (): Promise<readonly SessionSummary[]> => {
    const now = Date.now();
    if (cachedSessions === undefined || now - cachedAt >= sessionCacheMs) {
      cachedSessions = await controller.listSessions();
      cachedAt = Date.now();
    }
    return cachedSessions;
  };

  const suggestBuiltIns = maybeCodeSlashCommands.createSuggester(async (argumentInput) => {
    const { definition, invokedAs: command, argumentPrefix } = argumentInput;
    const workflowChoices: Record<string, readonly string[]> = {
      "/mode": ["build", "plan"],
      "/plan": ["on", "off", "show", "exit"],
      "/queue": ["list", "clear", "cancel"],
      "/export": ["markdown", "json", "--sanitize"],
    };
    const choices = workflowChoices[definition.name];
    if (choices) {
      return choices
        .filter((value) => value.startsWith(argumentPrefix))
        .map((value) => ({
          value: `${command} ${value}`,
          label: value,
        }));
    }
    if (definition?.name === "/delegations") {
      const prefix = /^notifications\s+(\S*)$/u.exec(argumentPrefix)?.[1];
      if (prefix !== undefined)
        return ["on", "off", "status"]
          .filter((value) => value.startsWith(prefix))
          .map((value) => ({ value: `${command} notifications ${value}`, label: value }));
      return ["show", "notifications", "tools", "resolve"]
        .filter((value) => value.startsWith(argumentPrefix))
        .map((value) => ({ value: `${command} ${value}`, label: value }));
    }
    if (definition?.name === "/yolo") {
      return ["on", "off", "status"]
        .filter((value) => value.startsWith(argumentPrefix))
        .map((value) => ({ value: `${command} ${value}`, label: value, description: "Permission mode" }));
    }
    if (definition?.name === "/goal") {
      return ["start", "status", "pause", "resume", "cancel"]
        .filter((verb) => verb.startsWith(argumentPrefix))
        .map((verb) => ({ value: `${command} ${verb}`, label: verb }));
    }
    if (definition?.name === "/skills") {
      const [, action, skillPrefix] = /^(show|use)\s+(\S*)$/u.exec(argumentPrefix) ?? [];
      if (action !== undefined && skillPrefix !== undefined)
        return controller.skills
          .listSkills()
          .filter((skill) => skill.name.startsWith(skillPrefix))
          .map((skill) => ({
            value: `${command} ${action} ${skill.name}`,
            label: skill.name,
            description: skill.description,
          }));
      if (/\s/u.test(argumentPrefix)) return [];
      return ["show", "use"]
        .filter((verb) => verb.startsWith(argumentPrefix))
        .map((verb) => ({
          value: `${command} ${verb}`,
          label: verb,
          description: verb === "show" ? "Preview without activation" : "Activate for the current session",
        }));
    }
    if (definition?.name === "/compact") {
      if (/\s/u.test(argumentPrefix)) return [];
      return MAYBECODE_COMPACTION_STRATEGIES.filter((strategy) => strategy.startsWith(argumentPrefix)).map(
        (strategy) => ({
          value: `${command} ${strategy}`,
          label: strategy,
          description:
            strategy === "provider-native"
              ? "Compact with the active model's native compactor"
              : "Keep the current request and fresh saved work notes",
        }),
      );
    }

    if (definition?.name === "/resume") {
      if (/\s/u.test(argumentPrefix)) return [];
      return (await sessions())
        .filter((session) => session.id.startsWith(argumentPrefix))
        .map((session) => ({
          value: `${command} ${session.id}`,
          label: session.id,
          description:
            session.id === controller.sessionId
              ? "Current session"
              : `Last used ${new Date(session.lastUsedAt).toISOString()}`,
        }));
    }

    if (definition?.name === "/model") {
      const [, profile, optionPrefix] = /^(\S+)\s+(\S*)$/u.exec(argumentPrefix) ?? [];
      if (profile !== undefined && optionPrefix !== undefined) {
        return "--default".startsWith(optionPrefix)
          ? [
              {
                value: `${command} ${profile} --default`,
                label: "--default",
                description: "Switch to this profile and make it the default",
              },
            ]
          : [];
      }
      if (/\s/u.test(argumentPrefix)) return [];
      const normalized = argumentPrefix.toLowerCase();
      return (await controller.models.listModels())
        .filter((model) => model.name.toLowerCase().startsWith(normalized))
        .map((model) => ({
          value: `${command} ${model.name}`,
          label: model.name,
          description:
            model.name === controller.models.current?.profile
              ? `Current · ${model.provider}/${model.model}`
              : `${model.provider}/${model.model} · ${model.adapter}`,
        }));
    }

    if (definition?.name === "/effort") {
      if (/\s/u.test(argumentPrefix)) return [];
      const state = await controller.models.getReasoningEffort();
      if (state.status !== "known") return [];
      const normalized = argumentPrefix.toLowerCase();
      return reasoningEffortChoices(state)
        .filter((effort) => effort.toLowerCase().startsWith(normalized))
        .map((effort) => ({
          value: `${command} ${effort}`,
          label: effort,
          description: reasoningEffortDescription(effort, state),
        }));
    }

    return [];
  });
  return async (input) => {
    const builtIns = await suggestBuiltIns(input);
    if (!input.startsWith("/") || /\s/u.test(input)) return builtIns;
    const commands = await visibleCustomCommands(controller.workspace);
    const custom = commands
      .filter((command) => command.name.startsWith(input.toLowerCase()))
      .map(({ name, description }) => ({ value: name, label: name, description }));
    return [...builtIns, ...custom];
  };
}
