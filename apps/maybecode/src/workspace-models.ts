import { MayConfigWriteError } from "@sortedyuan/config";
import { omitUndefined } from "@sortedyuan/may/core";
import type { ModelCapabilities } from "@sortedyuan/providers";
import type { MaybeCodeModelInfo, MaybeCodeModelProfile, MaybeCodeReasoningEffortState } from "./controller.js";
import { unknownReasoningEffort, withModelConfiguration } from "./model-transition.js";
import type { BaseWorkspace, WorkspaceState } from "./workspace-state.js";

interface WorkspaceModelOperations {
  readonly throwIfClosed: () => void;
  readonly assertNoWorkspaceOperation: () => void;
  readonly assertModelChangeAllowed: () => void;
  readonly connectMcpEvents: () => void;
}

export class MaybeCodeWorkspaceModels {
  private readonly modelOptionOverrides = new Map<string, Readonly<Record<string, unknown>>>();

  constructor(
    private readonly state: WorkspaceState,
    private readonly manager: BaseWorkspace,
    private readonly operations: WorkspaceModelOperations,
  ) {}

  async listModels(): Promise<readonly MaybeCodeModelProfile[]> {
    this.operations.throwIfClosed();
    return [...(this.state.options.modelProfiles ?? [])];
  }

  async switchModel(profile: string): Promise<MaybeCodeModelInfo> {
    this.operations.assertNoWorkspaceOperation();
    if (!(this.state.options.modelProfiles ?? []).some((candidate) => candidate.name === profile))
      throw new Error(`Unknown model profile "${profile}"`);

    const result = await this.manager.runStateTransition(
      async (current) => {
        if (current.modelInfo?.profile === profile && !current.modelUpdateFailed) {
          this.manager.emit({ type: "model.changed", model: current.modelInfo });
          return current.modelInfo;
        }
        this.operations.assertModelChangeAllowed();
        const create = this.state.options.createModelConfiguration;
        if (create === undefined) throw new Error("The active MaybeCode workspace cannot switch models");
        const override = this.modelOptionOverrides.get(profile);
        const configuration = await create(profile, override);
        if (configuration.modelInfo.profile !== profile) {
          throw new Error(
            `Model configuration for "${profile}" returned profile ` +
              `"${configuration.modelInfo.profile ?? "unknown"}"`,
          );
        }
        const nextOptions = withModelConfiguration(this.state.options, configuration, override);
        this.operations.assertModelChangeAllowed();
        await current.updateModel({
          ...configuration,
          ...omitUndefined({ modelRuntimeOptions: nextOptions.modelRuntimeOptions }),
        });
        this.state.options = nextOptions;
        return this.emitModelChanged(current.modelInfo);
      },
      { activeOperationMessage: "Cannot switch models while an operation is active" },
    );
    this.operations.connectMcpEvents();
    return result;
  }

  setDefaultModel(profile: string): Promise<void> {
    this.operations.assertNoWorkspaceOperation();
    return this.manager.runStateTransition(
      async () => {
        const profiles = this.state.options.modelProfiles ?? [];
        if (!profiles.some((candidate) => candidate.name === profile))
          throw new Error(`Unknown model profile "${profile}"`);
        const persist = this.state.options.persistDefaultModel;
        if (persist === undefined) throw new Error("The active MaybeCode configuration is not writable");

        let durabilityError: MayConfigWriteError | undefined;
        try {
          await persist(profile);
        } catch (error) {
          if (!(error instanceof MayConfigWriteError && error.replaced)) throw error;
          durabilityError = error;
        }
        this.state.options = {
          ...this.state.options,
          modelProfiles: profiles.map((candidate) => ({ ...candidate, isDefault: candidate.name === profile })),
        };
        this.manager.emit({ type: "model.default.changed", profile });
        if (durabilityError !== undefined) throw durabilityError;
      },
      { requireIdle: false },
    );
  }

  async getReasoningEffort(): Promise<MaybeCodeReasoningEffortState> {
    this.operations.throwIfClosed();
    const profile = this.manager.activeApplication.modelInfo?.profile;
    const resolveCapabilities = this.state.options.resolveModelCapabilities;
    if (profile === undefined || resolveCapabilities === undefined) return unknownReasoningEffort();

    const capabilities = (await resolveCapabilities(profile)).reasoningEffort;
    const configured = this.state.options.modelProfiles?.find(
      (candidate) => candidate.name === profile,
    )?.reasoningEffort;
    const requested = this.modelOptionOverrides.get(profile)?.reasoningEffort;
    const restored = this.state.options.modelRuntimeOptions?.reasoningEffort;
    const override = typeof restored === "string" ? restored : requested;
    const overridden = typeof override === "string" && (override !== configured || requested === override);
    const effectiveEffort =
      typeof override === "string"
        ? override
        : (configured ?? (capabilities.status === "known" ? capabilities.defaultEffort : undefined));
    return {
      status: capabilities.status,
      source: capabilities.source,
      efforts: capabilities.status === "known" ? [...capabilities.efforts] : [],
      ...omitUndefined({
        defaultEffort: capabilities.status === "known" ? capabilities.defaultEffort : undefined,
        effectiveEffort,
      }),
      overridden,
    };
  }

  async getModelCapabilities(profile: string | undefined, refresh: boolean): Promise<ModelCapabilities> {
    const resolveCapabilities = this.state.options.resolveModelCapabilities;
    if (profile === undefined || resolveCapabilities === undefined)
      throw new Error("The active workspace does not provide model capability discovery");
    if (!(this.state.options.modelProfiles ?? []).some((model) => model.name === profile))
      throw new Error(`Unknown model profile: ${profile}`);
    return resolveCapabilities(profile, { refresh });
  }

  async setReasoningEffort(effort?: string): Promise<MaybeCodeReasoningEffortState> {
    this.operations.assertNoWorkspaceOperation();
    await this.manager.runStateTransition(async (current) => {
      this.operations.assertModelChangeAllowed();
      const profile = current.modelInfo?.profile;
      if (profile === undefined) throw new Error("The active model has no configurable profile");
      const state = await this.getReasoningEffort();
      if (effort !== undefined) {
        if (state.status === "unknown")
          throw new Error(`Reasoning effort capabilities are unknown for model profile "${profile}"`);
        if (state.status === "unsupported")
          throw new Error(`Model profile "${profile}" does not support effort-based reasoning`);
        if (!state.efforts.includes(effort)) {
          throw new Error(
            `Reasoning effort "${effort}" is unsupported by model profile ` +
              `"${profile}"; supported values: ${state.efforts.join(", ")}`,
          );
        }
      }

      const create = this.state.options.createModelConfiguration;
      if (create === undefined) throw new Error("The active MaybeCode workspace cannot tune models");
      const override = effort === undefined ? undefined : { reasoningEffort: effort };
      const configuration = await create(profile, override);
      const nextOptions = withModelConfiguration(this.state.options, configuration, override);
      this.operations.assertModelChangeAllowed();
      await current.updateModel({
        ...configuration,
        ...omitUndefined({ modelRuntimeOptions: nextOptions.modelRuntimeOptions }),
      });
      this.state.options = nextOptions;
      if (override === undefined) this.modelOptionOverrides.delete(profile);
      else this.modelOptionOverrides.set(profile, override);
      this.emitModelChanged(current.modelInfo);
    });
    this.operations.connectMcpEvents();
    return this.getReasoningEffort();
  }

  private emitModelChanged(model: MaybeCodeModelInfo | undefined): MaybeCodeModelInfo {
    if (model === undefined) throw new Error("Model identity is missing after replacement");
    this.manager.emit({ type: "model.changed", model });
    return model;
  }
}
