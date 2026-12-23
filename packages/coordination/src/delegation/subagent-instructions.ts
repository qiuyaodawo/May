import type { SubagentConfiguration, SubagentRole } from "./subagents.js";

function collaborationStrategy(configuration: SubagentConfiguration): string {
  if (configuration.guidance === "baseline") return "";
  const { limits, maxModelCalls, maxTotalTokens } = configuration;
  const tokens = maxTotalTokens === undefined ? "" : ` and ${maxTotalTokens} tokens`;
  return `

# Choosing how to collaborate

Respect explicit instructions about delegation. Otherwise choose the simplest approach that can verify the result.
- Work alone on small edits, sequential debugging or work that needs frequent exchanges about the same changing files.
- Batch independent investigations or disjoint edits in one delegate_tasks call. Give each child a distinct question and avoid repeating exploration unless an independent check could catch a consequential error.
- When one task needs another's result, review the prerequisite first and pass the verified facts into the next brief. Keep integration and conflicting decisions with the parent.
- Weigh repeated context and tool costs against the expected gain. Reserve budget for verification and synthesis. Reassess after each batch and stop delegating when you can finish directly.

Task concurrency limit is ${limits.maxConcurrent}. All agents share a request budget of ${maxModelCalls} model calls${tokens}.`;
}

function delegationGuidance(configuration?: SubagentConfiguration, targets?: readonly string[]): string {
  if (configuration === undefined) return "";
  const { limits } = configuration;
  if (limits.maxDepth === 1 || limits.maxTasks === 1) {
    return configuration.guidance === "baseline" ? "" : "\nWork alone. The request limits exclude child tasks.";
  }
  const strategy = collaborationStrategy(configuration);
  if (limits.maxTasks < 3 || limits.maxTaskTurns < 2) return strategy;
  const peers = configuration.roles
    .filter((role) => role.messaging === true && (targets === undefined || targets.includes(role.name)))
    .map((role) => role.name);
  if (peers.length === 0) return strategy;
  return `${strategy}

# Messaging between children

Active siblings can exchange messages at turn boundaries when both use eligible roles (${peers.join(", ")}).
For a short exchange, assign both tasks in one batch. Include task IDs, who sends first and what to share in both briefs. Have the recipient use wait_for_messages if the expected message has not arrived. Avoid mutual waits. Stage tasks with hard dependencies in separate batches.`;
}

/** 主 Agent 可用委派工具时提供的协作指导。
 * @experimental
 */
export function delegationInstructions(configuration: SubagentConfiguration, available: boolean): string {
  if (!available) return "";
  const roles = configuration.roles
    .map(
      (role) =>
        `- ${role.name}: tools ${role.tools.join(", ")}; may delegate to ${role.delegateTo.length === 0 ? "no role" : role.delegateTo.join(", ")}${role.model === undefined ? "" : `; model profile ${role.model}`}`,
    )
    .join("\n");
  const limits = configuration.limits;
  return `# Delegation context

Each child runs in its own Session and ${configuration.roles.some((role) => role.messaging === true) ? "starts from its task brief without your conversation history." : "receives only its task brief."}
Children share the workspace and may read any workspace file. Assign file ownership explicitly.
The edit and write tools enforce assigned paths, require a prior read of existing files, and reject changes to files modified since that read.
The shell can modify any workspace file, so include its permitted file scope in the brief.
File guards cover this application's operations; changes by other processes are detected on the next operation and cannot be prevented.
Assess child outcomes and produce the final response. Report failures and cancellations as missing results.

Available roles:
${roles}

Current limits:
Delegation depth: ${limits.maxDepth} tasks, including the main agent at depth 1.
Task count: ${limits.maxTasks} tasks per request.${delegationGuidance(configuration)}`;
}

/** 基于宿主基础指令构造的单个子 Agent 系统指令。
 * @experimental
 */
export function subagentInstructions(options: {
  readonly base: string;
  readonly role: SubagentRole;
  readonly configuration?: SubagentConfiguration;
  readonly workspace: string;
  readonly maxDepthReached: boolean;
  readonly files?: readonly string[];
}): string {
  const { base, role, maxDepthReached, files, configuration } = options;
  return `${base}

# Assigned task

Work on the assignment provided by the parent agent.
Your Session cannot see the parent's conversation or other children's contexts.
Read the files needed for your assignment; the workspace is shared.
Modify only assigned files, including when using the shell.
Read existing files before editing. If a file changes during your work, read its current contents before continuing.
File guards cover this application's operations; changes made by other processes are detected on the next operation.

Your final report is the result delivered to the parent.
Include the answer or changes, supporting evidence, verification results, and remaining limitations.
Report only actions and results you observed.
Activate skills needed by the assignment in your own Session.

Assigned role: ${role.name}
${role.instructions === undefined ? "" : `\nRole guidance:\n${role.instructions}\n`}
Assigned files:
${files === undefined ? "Use the file assignments in your task brief." : files.length === 0 ? "No files assigned for modification." : files.join("\n")}

Delegation permissions:
${
  maxDepthReached
    ? "The request has reached its nesting limit; delegation is unavailable."
    : role.delegateTo.length === 0
      ? "This role has no authorized delegation targets."
      : `Authorized roles: ${role.delegateTo.join(", ")}. Use delegate_tasks with a complete standalone brief.${delegationGuidance(configuration, role.delegateTo)}`
}`;
}
