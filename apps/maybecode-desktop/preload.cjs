"use strict";

const { contextBridge, ipcRenderer, webUtils } = require("electron");

const api = {
  platform: process.platform,
  bootstrap: () => ipcRenderer.invoke("desktop:bootstrap"),
  listWorkspaces: () => ipcRenderer.invoke("desktop:workspaces:list"),
  listRuntimeStates: () => ipcRenderer.invoke("desktop:runtime:list"),
  pickDirectory: () => ipcRenderer.invoke("desktop:workspaces:pickDirectory"),
  addWorkspace: (directoryPath) => ipcRenderer.invoke("desktop:workspaces:add", directoryPath),
  removeWorkspace: (workspaceId) => ipcRenderer.invoke("desktop:workspaces:remove", workspaceId),
  togglePinWorkspace: (workspaceId) => ipcRenderer.invoke("desktop:workspaces:togglePin", workspaceId),
  openWorkspace: (workspaceId) => ipcRenderer.invoke("desktop:workspaces:open", workspaceId),
  setActiveWorkspace: (workspaceId) => ipcRenderer.invoke("desktop:workspaces:setActive", workspaceId),
  stopHost: (workspaceId) => ipcRenderer.invoke("desktop:host:stop", workspaceId),
  restartHost: (workspaceId) => ipcRenderer.invoke("desktop:host:restart", workspaceId),
  readHostLogs: (workspaceId) => ipcRenderer.invoke("desktop:host:readLogs", workspaceId),
  attachLoginUrl: (loginUrl) => ipcRenderer.invoke("desktop:attach:loginUrl", loginUrl),
  attachWithToken: (baseUrl, token) => ipcRenderer.invoke("desktop:attach:withToken", baseUrl, token),
  detachWorkspace: (workspaceId) => ipcRenderer.invoke("desktop:attach:detach", workspaceId),
  getPreferences: () => ipcRenderer.invoke("desktop:prefs:get"),
  setPreferences: (patch) => ipcRenderer.invoke("desktop:prefs:set", patch),
  pickMaybeCodeBinary: () => ipcRenderer.invoke("desktop:prefs:pickBinary"),
  clearMaybeCodeBinary: () => ipcRenderer.invoke("desktop:prefs:clearBinary"),
  setUiState: (key, value) => ipcRenderer.invoke("desktop:uiState:set", key, value),
  openInFolder: (workspaceId) => ipcRenderer.invoke("desktop:native:openInFolder", workspaceId),
  resolveDroppedPaths: (paths) => ipcRenderer.invoke("desktop:native:resolveDroppedPaths", paths),
  notify: (payload) => ipcRenderer.invoke("desktop:native:notify", payload),
  getConfigStatus: () => ipcRenderer.invoke("desktop:config:status"),
  saveInitialConfig: (input) => ipcRenderer.invoke("desktop:config:saveInitial", input),
  windowAction: (action) => ipcRenderer.invoke("desktop:window:action", action),
  onWindowStateChange: (listener) => {
    const handler = (_event, state) => listener(state);
    ipcRenderer.on("desktop:window-state", handler);
    return () => ipcRenderer.removeListener("desktop:window-state", handler);
  },
  onRuntimeChange: (listener) => {
    const handler = (_event, states) => listener(states);
    ipcRenderer.on("desktop:runtime-change", handler);
    return () => ipcRenderer.removeListener("desktop:runtime-change", handler);
  },
  onFocusWorkspace: (listener) => {
    const handler = (_event, workspaceId) => listener(workspaceId);
    ipcRenderer.on("desktop:focus-workspace", handler);
    return () => ipcRenderer.removeListener("desktop:focus-workspace", handler);
  },
  getPathForFile: (file) => webUtils.getPathForFile(file),
};

contextBridge.exposeInMainWorld("maybecodeDesktop", Object.freeze(api));
