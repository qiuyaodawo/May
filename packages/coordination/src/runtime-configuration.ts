import { omitUndefined } from "@sortedyuan/may/core";
import type { CoordinationAgent, CoordinationPolicy } from "./types.js";
import { name } from "./validation.js";

interface RuntimeConfiguration {
  readonly id: string;
  readonly agents: Readonly<Record<string, CoordinationAgent>>;
  readonly policy: CoordinationPolicy;
}

export function captureOptions<T extends RuntimeConfiguration>(options: T): T {
  name(options.id, "coordination id");
  name(options.policy.version, "policy version");
  const agents = Object.fromEntries(
    Object.entries(options.agents).map(([key, agent]) => {
      name(key, "agent name");
      name(agent.version, "agent version");
      if (
        agent.recoveryVersion !== undefined &&
        (!Number.isSafeInteger(agent.recoveryVersion) || agent.recoveryVersion < 1)
      ) {
        throw new TypeError("Agent recoveryVersion must be a positive safe integer");
      }
      return [key, snapshotAgent(agent)];
    }),
  );
  return { ...options, agents, policy: snapshotPolicy(options.policy) };
}

export function snapshotAgent(agent: CoordinationAgent): CoordinationAgent {
  return Object.freeze(
    omitUndefined({
      version: agent.version,
      execute: agent.execute.bind(agent),
      recover: agent.recover.bind(agent),
      recoveryVersion: agent.recoveryVersion,
      cancel: agent.cancel?.bind(agent),
      steer: agent.steer?.bind(agent),
      resolveApproval: agent.resolveApproval?.bind(agent),
    }),
  );
}

export function snapshotPolicy(policy: CoordinationPolicy): CoordinationPolicy {
  return Object.freeze(
    omitUndefined({
      version: policy.version,
      authorize: policy.authorize.bind(policy),
      checkDispatch: policy.checkDispatch?.bind(policy),
      authorizeContinuation: policy.authorizeContinuation?.bind(policy),
      authorizeDelegation: policy.authorizeDelegation?.bind(policy),
      authorizeMessage: policy.authorizeMessage?.bind(policy),
      canSendToWaitingTask: policy.canSendToWaitingTask?.bind(policy),
      authorizeSteering: policy.authorizeSteering?.bind(policy),
      authorizeHandoff: policy.authorizeHandoff?.bind(policy),
      authorizeRetry: policy.authorizeRetry?.bind(policy),
      authorizeGraphRewrite: policy.authorizeGraphRewrite?.bind(policy),
    }),
  );
}
