import { contextBridge, ipcRenderer, webUtils } from 'electron';

const bridgeUrl = process.env.RJ_META_BRIDGE_URL || 'http://127.0.0.1:8765';

contextBridge.exposeInMainWorld('rjMeta', {
  bridgeUrl,
  getBridgeToken: () => ipcRenderer.invoke('get-bridge-token') as Promise<string>,
  getVersion: () => ipcRenderer.invoke('app:getVersion') as Promise<string>,
  getPlatform: () => ipcRenderer.invoke('app:getPlatform') as Promise<string>,
  windowControls: {
    minimize: () => ipcRenderer.invoke('rjam-window:minimize') as Promise<void>,
    maximizeOrRestore: () => ipcRenderer.invoke('rjam-window:maximize-or-restore') as Promise<boolean>,
    close: () => ipcRenderer.invoke('rjam-window:close') as Promise<void>
  },
  safeStorage: {
    isAvailable: () => ipcRenderer.invoke('safe-storage:is-available') as Promise<boolean>,
    encrypt: (plainText: string) => ipcRenderer.invoke('safe-storage:encrypt', plainText) as Promise<string>,
    decrypt: (cipherText: string) => ipcRenderer.invoke('safe-storage:decrypt', cipherText) as Promise<string>
  },
  encryptSecret: (plainText: string) => ipcRenderer.invoke('safe-storage:encrypt', plainText) as Promise<string>,
  decryptSecret: (cipherText: string) => ipcRenderer.invoke('safe-storage:decrypt', cipherText) as Promise<string>,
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
  openExternal: (url: string) => ipcRenderer.invoke('shell:openExternal', url) as Promise<boolean>,
  readImageDataUrl: (targetPath: string) =>
    ipcRenderer.invoke('read-image-data-url', targetPath) as Promise<string | null>
});
