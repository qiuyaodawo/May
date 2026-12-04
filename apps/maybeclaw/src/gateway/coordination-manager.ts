import type { CoordinationRuntime } from "@sortedyuan/coordination";
import {
  coordinationAgents,
  coordinationStore,
  launch,
  policy,
  type GatewayCoordinationOwner,
} from "./coordination.js";

type OwnedCoordinationState =
  | "graphs"
  | "jobs"
  | "relays"
  | "taskJobs"
  | "dialogueJobs"
  | "activeBindings"
  | "slotWaiters"
  | "runningCount"
  | "error";

export class GatewayCoordinationManager {
  readonly graphs = new Map<string, CoordinationRuntime>();
  readonly jobs = new Map<string, Promise<void>>();
  readonly relays = new Map<string, Promise<void>>();
  readonly taskJobs = new Map<string, Promise<void>>();
  readonly dialogueJobs = new Map<string, Promise<void>>();
  readonly activeBindings = new Map<string, string>();
  private readonly slotWaiters: Array<() => void> = [];
  private runningCount = 0;
  private readonly operations: GatewayCoordinationOwner;
  error: string | undefined;

  constructor(access: Omit<GatewayCoordinationOwner, OwnedCoordinationState>) {
    const manager = this;
    this.operations = {
      ...access,
      graphs: this.graphs,
      jobs: this.jobs,
      relays: this.relays,
      taskJobs: this.taskJobs,
      dialogueJobs: this.dialogueJobs,
      activeBindings: this.activeBindings,
      slotWaiters: this.slotWaiters,
      get runningCount() {
        return manager.runningCount;
      },
      set runningCount(value) {
        manager.runningCount = value;
      },
      get error() {
        return manager.error;
      },
      set error(value) {
        manager.error = value;
      },
    };
  }

  store() {
    return coordinationStore.call(this.operations);
  }

  agents(...args: Parameters<typeof coordinationAgents>) {
    return coordinationAgents.call(this.operations, ...args);
  }

  policy(...args: Parameters<typeof policy>) {
    return policy.call(this.operations, ...args);
  }

  launch(runtime: CoordinationRuntime, id: string): void {
    launch.call(this.operations, runtime, id);
  }
}
