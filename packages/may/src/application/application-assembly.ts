import type { ContextCompactionStrategy, ContextController } from "../context/index.js";
import {
  endTraceSpan,
  startTraceSpan,
  traceError,
  type AgentRuntime,
  type HookContext,
  type Tracer,
} from "../core/index.js";
import type { PermissionToolExecutor } from "../permissions/index.js";
import type { PluginHost } from "../plugin/index.js";
import { createSessionId, type Session } from "../session/index.js";
import { connectRuntimeHooks } from "./application-events.js";
import type { AgentApplicationEvent } from "./events.js";
import { completeApplicationOpening } from "./opening-completion.js";
import { openApplicationPlugins } from "./opening-plugins.js";
import { connectPermissionEvents, openApplicationSession, validateOpenedSession } from "./opening-session.js";
import { assembleOpeningTools, recordToolPresentation } from "./opening-tools.js";
import type { AgentApplicationSettings } from "./options.js";
import type { ApplicationFacade } from "./plugin-access.js";
import { assembleRuntime } from "./runtime-assembly.js";

export type ApplicationPluginScope = Awaited<ReturnType<PluginHost["createScope"]>>;

export interface OpenedApplication {
  readonly session: Session;
  readonly permissions: PermissionToolExecutor;
  readonly contextController: ContextController | undefined;
  readonly readCompactionStrategy: () => ContextCompactionStrategy | undefined;
  readonly closeReason: string;
  readonly tracer: Tracer | undefined;
  readonly pluginHost: PluginHost;
  readonly applicationScope: ApplicationPluginScope;
  readonly sessionScope: ApplicationPluginScope;
  readonly createRuntime: ReturnType<typeof assembleRuntime>["createRuntime"];
  readonly readContextController: () => ContextController | undefined;
  readonly reconfigurePlugins: Awaited<ReturnType<typeof openApplicationPlugins>>["reconfigurePlugins"];
  readonly validatePlugins: Awaited<ReturnType<typeof openApplicationPlugins>>["validatePlugins"];
  readonly validateToolCatalog: () => void;
}

interface OpeningApplication<A extends ApplicationFacade> {
  readonly application: A;
  readonly stateRecordingClosed: () => boolean;
  readonly activeRunScope: () => ApplicationPluginScope | undefined;
  readonly runStartBarrier: () => Promise<void> | undefined;
  readonly emit: (event: AgentApplicationEvent) => void;
  readonly connectCompactionSinks: () => void;
  readonly hookContext: () => HookContext;
  readonly pendingStateWrites: ReadonlySet<Promise<void>>;
  readonly close: () => Promise<void>;
}

export async function assembleApplication<A extends ApplicationFacade>(
  options: AgentApplicationSettings,
  create: (opened: OpenedApplication) => OpeningApplication<A>,
): Promise<A> {
  const sessionId = options.sessionId ?? createSessionId();
  if (options.resume === true && options.sessionId === undefined)
    throw new Error("sessionId is required when resuming a session");
  if (options.resume === true && options.fork !== undefined)
    throw new Error("Session resume and fork cannot be combined");

  let current: OpeningApplication<A> | undefined;
  let contextController: ContextController | undefined;
  let openedSession: Session | undefined;
  const plugins = await openApplicationPlugins(
    options,
    sessionId,
    () => {
      if (current === undefined) throw new Error("AgentApplication is unavailable before application.created");
      if (current.stateRecordingClosed()) throw new Error("Agent application is closed");
      return current.application;
    },
    () => openedSession,
    () => contextController,
  );
  options = plugins.options;
  const { pluginHost, applicationScope, sessionScope, transformForkState } = plugins;
  const hooks = connectRuntimeHooks(
    sessionId,
    () => current?.activeRunScope() ?? sessionScope,
    () => current?.runStartBarrier(),
  );

  let cleanupPermissions: PermissionToolExecutor | undefined;
  let pendingRuntime: AgentRuntime | undefined;
  let openSpan: ReturnType<typeof startTraceSpan>;
  try {
    const { configuredTools, validateToolCatalog, tracer, permissions } = assembleOpeningTools(
      options,
      sessionScope,
      () => openedSession,
      async (check, presentation) => {
        const application = current;
        const session = openedSession;
        if (application === undefined || session === undefined) {
          throw new Error("Tool presentation requested before session creation");
        }
        await recordToolPresentation(session, check, presentation, application.emit);
      },
    );
    cleanupPermissions = permissions;
    const { createRuntime, readCompactionStrategy } = assembleRuntime(
      options,
      sessionId,
      sessionScope,
      hooks,
      configuredTools,
      permissions,
      tracer,
      validateToolCatalog,
      () => openedSession,
      plugins.configuredPlugins,
      (controller) => {
        contextController = controller;
      },
      (runtime) => {
        if (runtime === undefined || openedSession === undefined) pendingRuntime = runtime;
      },
    );

    openSpan = startTraceSpan(tracer, "may.application.open", {
      attributes: {
        ...(options.traceAttributes ?? {}),
        "may.application.resume": options.resume === true,
        ...(options.sessionId === undefined ? {} : { "may.session.id": options.sessionId }),
      },
    });
    const session = await openApplicationSession(options, sessionId, transformForkState, createRuntime, () => {
      pendingRuntime = undefined;
    });
    openedSession = session;
    pendingRuntime = undefined;
    await validateOpenedSession(options, session);
    connectPermissionEvents(permissions, session, hooks, sessionId);
    const instance = create({
      session,
      permissions,
      contextController,
      readCompactionStrategy,
      closeReason: options.closeReason ?? "Agent application is closing",
      tracer,
      pluginHost,
      applicationScope,
      sessionScope,
      createRuntime,
      readContextController: () => contextController,
      reconfigurePlugins: plugins.reconfigurePlugins,
      validatePlugins: plugins.validatePlugins,
      validateToolCatalog,
    });
    current = instance;
    await completeApplicationOpening(
      session,
      sessionScope,
      plugins.persistInitialState,
      instance.connectCompactionSinks,
      instance.hookContext,
      validateToolCatalog,
      options.fork !== undefined,
      instance.pendingStateWrites,
    );
    endTraceSpan(openSpan, {
      status: "ok",
      attributes: { "may.session.id": session.id },
    });
    return instance.application;
  } catch (error) {
    endTraceSpan(openSpan, { status: "error", error: traceError(error) });
    const failures: unknown[] = [error];
    const cleanup = async (operation: () => void | Promise<void>) => {
      try {
        await operation();
      } catch (cleanupError) {
        failures.push(cleanupError);
      }
    };
    if (current !== undefined) await cleanup(current.close);
    else {
      await cleanup(() => cleanupPermissions?.close());
      await cleanup(() => openedSession?.closeRuntime());
      await cleanup(() => pendingRuntime?.close?.());
      await cleanup(() => pluginHost.close());
    }
    if (failures.length > 1)
      throw new AggregateError(failures, "Agent application initialization and cleanup failed", { cause: error });
    throw error;
  }
}
