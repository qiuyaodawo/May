import { type AgentApplication } from "@sortedyuan/may";
import { hasErrorCode } from "@sortedyuan/may/storage";
import { commandFilePath, readCommandFile } from "./command-files.js";

/** @experimental */
export type MaybeCodeAgentMode = "build" | "plan";

const MODE_KEY = "maybecode.agent-mode";

export function isAgentMode(value: unknown): value is MaybeCodeAgentMode {
  return value === "build" || value === "plan";
}

export class AgentModeState {
  private value: MaybeCodeAgentMode = "build";

  constructor(
    private readonly agent: AgentApplication,
    private readonly workspace: string,
  ) {}

  get current(): MaybeCodeAgentMode {
    return this.value;
  }

  get planPath(): string {
    const id = this.agent.sessionId;
    if (!/^[A-Za-z0-9_-]+$/u.test(id)) throw new Error("Invalid session ID for the plan file");
    return `.may/plans/${id}.md`;
  }

  get instructions(): string {
    return this.current === "plan"
      ? `You are in plan mode. Inspect the relevant files, identify requirements and risks, and describe the implementation and verification steps. Save the plan to ${this.planPath}. Leave implementation to build mode.`
      : "You are in build mode. Implement the requested changes and verify the outcome.";
  }

  async restore(): Promise<void> {
    for (const event of [...(await this.agent.history())].reverse()) {
      if (event.type === "state.updated" && event.key === MODE_KEY && isAgentMode(event.value)) {
        this.value = event.value;
        return;
      }
    }
  }

  async set(mode: MaybeCodeAgentMode): Promise<void> {
    if (!isAgentMode(mode)) throw new Error("Choose build or plan");
    if (this.value === mode) return;
    await this.agent.recordState(MODE_KEY, mode);
    this.value = mode;
  }

  async readPlan(): Promise<string | undefined> {
    try {
      return await readCommandFile(await commandFilePath(this.workspace, this.planPath), 256 * 1024);
    } catch (error) {
      if (hasErrorCode(error, "ENOENT")) return undefined;
      throw error;
    }
  }
}
