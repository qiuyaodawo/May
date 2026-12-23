import {
  hasPendingServerToolInteraction,
  userMessage,
  type ModelRequest,
  type RunBudgetProgress,
  type ToolInputHook,
} from "@sortedyuan/may/core";
import type { SubagentConfiguration, SubagentSoftBudget } from "./subagents.js";

export function stagesEnabled(config: SubagentConfiguration): boolean {
  return !!(config.scheduling || config.defaultBudget || config.roles.some((role) => role.budget));
}

// Compare consecutive whole steps. Repeated polls are useful even when their
// output is unchanged, as are writes and side-effecting shell commands.
function stalled(request: ModelRequest, steps: number): boolean {
  if (steps < 4) return false;
  let previous: string | undefined;
  for (let i = 1; i <= 3; i++) {
    const output = request.messages.at(1 - 2 * i);
    const assistant = request.messages.at(-2 * i);
    if (output?.role !== "tool" || assistant?.role !== "assistant" || assistant.toolCalls?.length !== 1) return false;
    const call = assistant.toolCalls[0];
    if (!call || call.id !== output.toolCallId || (!["read", "glob", "grep"].includes(call.name) && !output.isError))
      return false;
    const key = JSON.stringify([call.name, call.input, output.isError, output.content]);
    if (previous !== undefined && previous !== key) return false;
    previous = key;
  }
  return true;
}

function launchesWork(name: string, input: unknown) {
  return (
    name === "delegate_tasks" ||
    name === "continue_delegated_task" ||
    (name === "shell_job" &&
      typeof input === "object" &&
      input !== null &&
      "action" in input &&
      input.action === "start")
  );
}

// One instance per Run. Soft allowances are advisory and never change the
// authoritative Run limits or the request-wide ledger.
export class StageDelivery {
  private finishing = false;
  private final = false;
  private lastThreshold = 1;
  private noticeStep = 0;
  private notice = "";

  constructor(private readonly soft?: SubagentSoftBudget) {}

  before(request: ModelRequest, budget: RunBudgetProgress | undefined): ModelRequest {
    if (!budget || hasPendingServerToolInteraction(request.messages)) return request;
    const { used, remaining } = budget;
    const calls = used.modelCalls;
    const soft = this.soft;
    const repeated = stalled(request, used.steps);
    this.finishing ||= budget.finalizing || (soft !== undefined && calls >= soft.softModelCalls);
    this.final ||=
      repeated ||
      remaining.steps === 0 ||
      remaining.modelCalls === 0 ||
      remaining.toolCalls === 0 ||
      (soft !== undefined && calls >= Math.ceil(soft.softModelCalls * (soft.finalizeMultiplier ?? 1.5)));
    const tools = request.tools.filter((tool) =>
      this.final
        ? remaining.toolCalls !== 0 && tool.name === "submit_result"
        : !this.finishing || !launchesWork(tool.name, undefined),
    );
    if (this.noticeStep !== used.steps) {
      this.noticeStep = used.steps;
      this.notice = "";
      if (this.final) {
        this.notice =
          (repeated ? "No progress after three identical results. " : "") +
          "Final delivery now. Return verified findings in text" +
          (tools.length ? " or call submit_result alone with partial=true for unfinished work" : "") +
          ".";
      } else if (this.finishing) {
        this.notice =
          "Finish the current step, save your results, then report evidence and gaps. No new delegation or long jobs.";
      } else if (soft) {
        const fraction = 1 - calls / soft.softModelCalls;
        const crossed = (soft.warningThresholds ?? [0.5, 0.25, 0.1]).filter(
          (t) => t < this.lastThreshold && fraction <= t,
        );
        if (crossed.length || calls === 1) {
          this.lastThreshold = Math.min(this.lastThreshold, ...crossed);
          this.notice = `Role soft budget: request ${calls} of ${soft.softModelCalls}. Save useful work early. Report progress before a costly step.`;
        }
      }
    }
    if (!this.notice) return request;
    const last = request.messages.at(-1);
    const text = "[Host child budget] " + this.notice;
    return {
      ...request,
      tools,
      messages:
        last?.role === "tool"
          ? [
              ...request.messages.slice(0, -1),
              { ...last, content: [...last.content, { type: "text", text: "\n" + text }] },
            ]
          : [...request.messages, { ...userMessage(text), hostInstructionDelta: true }],
    };
  }

  restrict(original: ModelRequest, filtered: ModelRequest): void {
    if (original.tools === filtered.tools) return;
    const retained = new Set(filtered.tools.map((tool) => tool.name));
    this.finishing ||= original.tools.some((tool) => tool.name === "delegate_tasks") && !retained.has("delegate_tasks");
    this.final ||= filtered.tools.every((tool) => tool.name === "submit_result");
  }

  check(tool: ToolInputHook): ToolInputHook {
    const name = tool.toolName ?? tool.call.name;
    if (tool.denyReason !== undefined) return tool;
    return (this.final && name !== "submit_result") || (this.finishing && launchesWork(name, tool.input))
      ? { ...tool, denyReason: "Delivery is in progress. Report existing results and any remaining work." }
      : tool;
  }
}
