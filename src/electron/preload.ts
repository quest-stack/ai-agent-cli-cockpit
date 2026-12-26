import { contextBridge, ipcRenderer, webUtils } from "electron";

import type {
  ClipboardPasteResult,
  IpcChannels,
  ProjectDirectoryPickResult,
} from "../shared/ipc";
import type {
  BootstrapPayload,
  CockpitApi,
  PersistedWorkspace,
  ProjectCandidate,
  PtyDataEvent,
  PtyResizeRequest,
  PtyStatusEvent,
  PtyWriteRequest,
  RemoteLaunchRequest,
  SpawnSessionRequest,
  SpawnSessionResult,
  UpdateNotice,
} from "../shared/types";

const CHANNELS = {
  previewRequest: "cockpit:preview-request",
  previewChanged: "cockpit:preview-changed",
  inspectDesk: "cockpit:inspect-desk",
  appVersion: "cockpit:app-version",
  bootstrap: "cockpit:bootstrap",
  clipboardRead: "cockpit:clipboard-read",
  clipboardWriteText: "cockpit:clipboard-write-text",
  diagnosticLog: "cockpit:diagnostic-log",
  gpuRecovered: "cockpit:gpu-recovered",
  notificationSelect: "cockpit:notification-select",
  notification: "cockpit:notification",
  openExternalWebLink: "cockpit:open-external-web-link",
  projectDirectoryPick: "cockpit:project-directory-pick",
  projectsRescan: "cockpit:projects-rescan",
  ptyData: "cockpit:pty-data",
  ptyKill: "cockpit:pty-kill",
  ptyResize: "cockpit:pty-resize",
  ptySpawn: "cockpit:pty-spawn",
  ptyStatus: "cockpit:pty-status",
  ptyWrite: "cockpit:pty-write",
  remoteLaunch: "cockpit:remote-launch",
  remoteLaunchInbox: "cockpit:remote-launch-inbox",
  updateAvailable: "cockpit:update-available",
  updateOpenDownload: "cockpit:update-open-download",
  workspaceSave: "cockpit:workspace-save",
} as const satisfies IpcChannels;

const api: CockpitApi = {
  preview: {
    request: (request) => ipcRenderer.invoke(CHANNELS.previewRequest, request) as Promise<import("../shared/preview").PreviewResult>,
    onChanged: (listener) => {
      const receive = (_event: Electron.IpcRendererEvent, payload: import("../shared/preview").PreviewSnapshot): void => listener(payload);
      ipcRenderer.on(CHANNELS.previewChanged, receive);
      return () => ipcRenderer.removeListener(CHANNELS.previewChanged, receive);
    },
  },
  inspectDesk: (kind,id) => ipcRenderer.invoke(CHANNELS.inspectDesk, kind,id) as Promise<import("../shared/desk").DeskReport>,
  platform: process.platform,
  diagnosticLog: (message) => {
    ipcRenderer.send(CHANNELS.diagnosticLog, message);
  },
  getAppVersion: () =>
    ipcRenderer.invoke(CHANNELS.appVersion) as Promise<string>,
  getBootstrap: () =>
    ipcRenderer.invoke(CHANNELS.bootstrap) as Promise<BootstrapPayload>,
  getPathForFile: (file) => webUtils.getPathForFile(file),
  getRemoteLaunchInbox: () =>
    ipcRenderer.invoke(CHANNELS.remoteLaunchInbox) as Promise<string>,
  killSession: (sessionId, idleConversationId) =>
    ipcRenderer.invoke(CHANNELS.ptyKill, sessionId, idleConversationId) as Promise<void>,
  onNotificationSelect: (listener) => {
    const select = (_event: unknown, id: string) => listener(id);
    ipcRenderer.on(CHANNELS.notificationSelect, select);
    return () => { ipcRenderer.removeListener(CHANNELS.notificationSelect, select); };
  },
  onGpuRecovered: (listener) => {
    const eventListener = (): void => {
      listener();
    };
    ipcRenderer.on(CHANNELS.gpuRecovered, eventListener);
    return () => {
      ipcRenderer.removeListener(CHANNELS.gpuRecovered, eventListener);
    };
  },
  onPtyData: (listener) => {
    const eventListener = (
      _event: Electron.IpcRendererEvent,
      payload: PtyDataEvent,
    ): void => {
      listener(payload);
    };
    ipcRenderer.on(CHANNELS.ptyData, eventListener);
    return () => {
      ipcRenderer.removeListener(CHANNELS.ptyData, eventListener);
    };
  },
  onPtyStatus: (listener) => {
    const eventListener = (
      _event: Electron.IpcRendererEvent,
      payload: PtyStatusEvent,
    ): void => {
      listener(payload);
    };
    ipcRenderer.on(CHANNELS.ptyStatus, eventListener);
    return () => {
      ipcRenderer.removeListener(CHANNELS.ptyStatus, eventListener);
    };
  },
  onRemoteLaunch: (listener) => {
    const eventListener = (
      _event: Electron.IpcRendererEvent,
      payload: RemoteLaunchRequest,
    ): void => {
      listener(payload);
    };
    ipcRenderer.on(CHANNELS.remoteLaunch, eventListener);
    return () => {
      ipcRenderer.removeListener(CHANNELS.remoteLaunch, eventListener);
    };
  },
  onUpdateAvailable: (listener) => {
    const eventListener = (
      _event: Electron.IpcRendererEvent,
      payload: UpdateNotice,
    ): void => {
      listener(payload);
    };
    ipcRenderer.on(CHANNELS.updateAvailable, eventListener);
    return () => {
      ipcRenderer.removeListener(CHANNELS.updateAvailable, eventListener);
    };
  },
  openExternalWebLink: (url) =>
    ipcRenderer.invoke(CHANNELS.openExternalWebLink, url) as Promise<boolean>,
  openUpdateDownload: () =>
    ipcRenderer.invoke(CHANNELS.updateOpenDownload) as Promise<boolean>,
  pickProjectDirectory: () =>
    ipcRenderer.invoke(
      CHANNELS.projectDirectoryPick,
    ) as Promise<ProjectDirectoryPickResult>,
  readClipboardForPaste: () =>
    ipcRenderer.invoke(
      CHANNELS.clipboardRead,
    ) as Promise<ClipboardPasteResult>,
  rescanProjects: () =>
    ipcRenderer.invoke(CHANNELS.projectsRescan) as Promise<ProjectCandidate[]>,
  resizeSession: (request: PtyResizeRequest) => {
    ipcRenderer.send(CHANNELS.ptyResize, request);
  },
  saveWorkspace: (workspace: PersistedWorkspace) =>
    ipcRenderer.invoke(CHANNELS.workspaceSave, workspace) as Promise<void>,
  showWaitingNotification: (sessionId, title, idle) =>
    ipcRenderer.invoke(CHANNELS.notification, {
      idle,
      sessionId,
      title,
    }) as Promise<void>,
  spawnSession: (request: SpawnSessionRequest) =>
    ipcRenderer.invoke(
      CHANNELS.ptySpawn,
      request,
    ) as Promise<SpawnSessionResult>,
  writeClipboardText: (text) =>
    ipcRenderer.invoke(CHANNELS.clipboardWriteText, text) as Promise<void>,
  writeSession: (request: PtyWriteRequest) => {
    ipcRenderer.send(CHANNELS.ptyWrite, request);
  },
};

contextBridge.exposeInMainWorld("cockpit", api);
