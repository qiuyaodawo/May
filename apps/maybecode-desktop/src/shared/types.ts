export type WorkspaceKind = "managed" | "attached";

export interface DesktopWorkspaceEntry {
  readonly id: string;
  readonly name: string;
  readonly path: string;
  readonly kind: WorkspaceKind;
  readonly pinned?: boolean;
  readonly createdAt: number;
  readonly lastOpenedAt: number;
}

export type HostRunStatus = "stopped" | "starting" | "running" | "error";

export interface WorkspaceRuntimeSummary {
  readonly workspaceId: string;
  readonly status: HostRunStatus;
  readonly hostId?: string;
  readonly proxyPath?: string;
  readonly activeRun?: boolean;
  readonly pendingApprovals?: number;
  readonly error?: string;
}

export interface DesktopPreferences {
  readonly maxActiveHosts: number;
  readonly closeToTray: boolean;
  readonly maybecodeBin?: string;
}

export type EditableDesktopPreferencesPatch = Partial<Pick<DesktopPreferences, "maxActiveHosts" | "closeToTray">>;

export interface DesktopWindowBounds {
  readonly x?: number;
  readonly y?: number;
  readonly width: number;
  readonly height: number;
  readonly maximized?: boolean;
}

export interface DesktopNotificationPayload {
  readonly workspaceId: string;
  readonly title: string;
  readonly body: string;
}

export interface DroppedFileEntry {
  readonly path: string;
  readonly name: string;
  readonly isDirectory: boolean;
}

export interface DesktopWindowState {
  readonly maximized: boolean;
  readonly focused: boolean;
  readonly fullScreen: boolean;
}

export interface DesktopSessionBootstrap {
  readonly sessionToken: string;
  readonly platform: string;
  readonly uiState: Readonly<Record<string, string>>;
  readonly windowState?: DesktopWindowState;
}

export interface DesktopConfigStatus {
  readonly exists: boolean;
  readonly configPath: string;
}

export interface DesktopOnboardingConfigInput {
  readonly adapter: (typeof import("@sortedyuan/providers/presets").BUILTIN_PROVIDER_PRESETS)[number]["adapter"];
  readonly baseURL: string;
  readonly model: string;
  readonly credentialMode: "env" | "key";
  readonly apiKeyEnv?: string;
  readonly apiKey?: string;
  readonly profileName?: string;
}

export interface DesktopBridgeApi {
  readonly platform: string;
  bootstrap(): Promise<DesktopSessionBootstrap>;
  listWorkspaces(): Promise<readonly DesktopWorkspaceEntry[]>;
  listRuntimeStates(): Promise<readonly WorkspaceRuntimeSummary[]>;
  pickDirectory(): Promise<string | null>;
  addWorkspace(directoryPath: string): Promise<DesktopWorkspaceEntry>;
  removeWorkspace(workspaceId: string): Promise<boolean>;
  togglePinWorkspace(workspaceId: string): Promise<DesktopWorkspaceEntry | null>;
  openWorkspace(workspaceId: string): Promise<WorkspaceRuntimeSummary>;
  setActiveWorkspace(workspaceId: string | null): Promise<void>;
  stopHost(workspaceId: string): Promise<void>;
  restartHost(workspaceId: string): Promise<WorkspaceRuntimeSummary>;
  readHostLogs(workspaceId: string): Promise<readonly string[]>;
  attachLoginUrl(loginUrl: string): Promise<{ workspace: DesktopWorkspaceEntry; runtime: WorkspaceRuntimeSummary }>;
  attachWithToken(
    baseUrl: string,
    token: string,
  ): Promise<{ workspace: DesktopWorkspaceEntry; runtime: WorkspaceRuntimeSummary }>;
  detachWorkspace(workspaceId: string): Promise<void>;
  getPreferences(): Promise<DesktopPreferences>;
  setPreferences(patch: EditableDesktopPreferencesPatch): Promise<DesktopPreferences>;
  pickMaybeCodeBinary(): Promise<DesktopPreferences>;
  clearMaybeCodeBinary(): Promise<DesktopPreferences>;
  setUiState(key: string, value: string): Promise<void>;
  openInFolder(workspaceId: string): Promise<void>;
  resolveDroppedPaths(paths: readonly string[]): Promise<readonly DroppedFileEntry[]>;
  notify(payload: DesktopNotificationPayload): Promise<void>;
  getConfigStatus?(): Promise<DesktopConfigStatus>;
  saveInitialConfig?(input: DesktopOnboardingConfigInput): Promise<DesktopConfigStatus>;
  windowAction(action: "minimize" | "maximize" | "close"): Promise<void>;
  onWindowStateChange?(listener: (state: DesktopWindowState) => void): () => void;
  onRuntimeChange(listener: (states: readonly WorkspaceRuntimeSummary[]) => void): () => void;
  onFocusWorkspace(listener: (workspaceId: string) => void): () => void;
  getPathForFile(file: File): string;
}

declare global {
  interface Window {
    readonly maybecodeDesktop?: DesktopBridgeApi;
  }
}
