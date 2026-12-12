import { contextBridge, ipcRenderer, webUtils, type IpcRendererEvent } from 'electron';

export type BridgeLifecycleStatus = 'starting' | 'connected' | 'restarting' | 'offline';

export interface BridgeLifecycleStatusEvent {
  status: BridgeLifecycleStatus;
  bridgeUrl: string;
  port: number;
  attempt?: number;
  maxAttempts?: number;
  reason?: string;
  exitCode?: number | null;
  signal?: string | null;
  timestamp: string;
}

export interface BridgeRestartResponse {
  ok: boolean;
  status: BridgeLifecycleStatus;
  bridgeUrl: string;
  port: number;
  attempt?: number;
  maxAttempts?: number;
  reason?: string;
}

const bridgeUrl = process.env.RJ_META_BRIDGE_URL || 'http://127.0.0.1:8765';

contextBridge.exposeInMainWorld('rjMeta', {
  bridgeUrl,
  getBridgeToken: () => ipcRenderer.invoke('get-bridge-token') as Promise<string>,
  getVersion: () => ipcRenderer.invoke('app:getVersion') as Promise<string>,
  getPlatform: () => ipcRenderer.invoke('app:getPlatform') as Promise<string>,
  getSafeStorageStatus: () =>
    ipcRenderer.invoke('app:getSafeStorageStatus') as Promise<{
      available: boolean;
      keyReset: boolean;
      migratedFromDevKey: boolean;
      reason: string;
    }>,
  restartBridge: () => ipcRenderer.invoke('bridge:restart') as Promise<BridgeRestartResponse>,
  onBridgeStatus: (listener: (payload: BridgeLifecycleStatusEvent) => void): (() => void) => {
    if (typeof listener !== 'function') {
      return () => {};
    }
    const wrapped = (_event: IpcRendererEvent, payload: BridgeLifecycleStatusEvent) => {
      listener(payload);
    };
    ipcRenderer.on('bridge:status', wrapped);
    return () => {
      ipcRenderer.removeListener('bridge:status', wrapped);
    };
  },
  windowControls: {
    minimize: () => ipcRenderer.invoke('rjam-window:minimize') as Promise<void>,
    maximizeOrRestore: () => ipcRenderer.invoke('rjam-window:maximize-or-restore') as Promise<boolean>,
    close: () => ipcRenderer.invoke('rjam-window:close') as Promise<void>
  },
  selectFolder: () => ipcRenderer.invoke('select-folder') as Promise<string | null>,
  selectFolders: () => ipcRenderer.invoke('select-folders') as Promise<string[]>,
  selectFile: (allowedExtensions?: string[]) =>
    ipcRenderer.invoke('select-file', allowedExtensions) as Promise<string | null>,
  selectFiles: (allowedExtensions?: string[]) =>
    ipcRenderer.invoke('select-files', allowedExtensions) as Promise<string[]>,
  getPathForFile: (file: File): string => {
    try {
      return typeof webUtils?.getPathForFile === 'function' ? webUtils.getPathForFile(file) : '';
    } catch {
      return '';
    }
  },
  readTextFile: (targetPath: string) => ipcRenderer.invoke('read-text-file', targetPath) as Promise<string | null>,
  openPath: (targetPath: string) => ipcRenderer.invoke('open-path', targetPath) as Promise<boolean>,
  showItemInFolder: (targetPath: string) =>
    ipcRenderer.invoke('show-item-in-folder', targetPath) as Promise<boolean>,
  openExternal: (url: string) => ipcRenderer.invoke('shell:openExternal', url) as Promise<boolean>
});
