import type { BrowserWindow as BrowserWindowType, IpcMainInvokeEvent } from 'electron';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import netMod from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

const isElectronRuntime = Boolean(process.versions && process.versions.electron);
const electronMod = (isElectronRuntime ? require('electron') : {}) as typeof import('electron');
const {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  net,
  protocol,
  safeStorage,
  session,
  shell
} = electronMod;

export const BRIDGE_HOST = '127.0.0.1';
export const BRIDGE_PORT = 8765;
export const BRIDGE_BASE_URL = `http://${BRIDGE_HOST}:${BRIDGE_PORT}`;

export function parseConfiguredBridgePort(
  env: NodeJS.ProcessEnv = process.env,
  fallbackPort: number = BRIDGE_PORT
): number {
  const rawPort = (env.RJ_BRIDGE_PORT || '').trim();
  if (/^\d{1,5}$/.test(rawPort)) {
    const parsed = Number.parseInt(rawPort, 10);
    if (parsed >= 1 && parsed <= 65535) {
      return parsed;
    }
  }
  const rawUrl = (env.RJ_META_BRIDGE_URL || '').trim();
  if (rawUrl) {
    try {
      const parsedUrl = new URL(rawUrl);
      const host = parsedUrl.hostname.toLowerCase();
      if (parsedUrl.protocol === 'http:' && (host === '127.0.0.1' || host === 'localhost')) {
        const portNum = parsedUrl.port ? Number.parseInt(parsedUrl.port, 10) : 80;
        if (Number.isInteger(portNum) && portNum >= 1 && portNum <= 65535) {
          return portNum;
        }
      }
    } catch {
      // Ignore malformed bridge URL and fall back to loopback default
    }
  }
  return fallbackPort;
}

const configuredBridgePort = parseConfiguredBridgePort(process.env, BRIDGE_PORT);
let activeBridgePort = configuredBridgePort;
let activeBridgeBaseUrl = `http://${BRIDGE_HOST}:${activeBridgePort}`;

const getBridgeHealthUrl = (): string => `${activeBridgeBaseUrl}/health`;
const getBridgeSettingsUrl = (): string => `${activeBridgeBaseUrl}/api/settings`;
const getBridgeJobsUrl = (): string => `${activeBridgeBaseUrl}/api/jobs`;
const getBridgeShutdownUrl = (): string => `${activeBridgeBaseUrl}/api/system/shutdown`;

export const getBridgeStartupTimeoutMs = (isPackagedOverride?: boolean): number => {
  const packaged = isPackagedOverride ?? Boolean(app && app.isPackaged);
  return packaged ? 60_000 : 20_000;
};

const bridgeHealthPollMs = 400;
const bridgeHealthRequestTimeoutMs = 3_000;
export const BRIDGE_SHUTDOWN_TIMEOUT_MS = 9_000;
export const BRIDGE_CLEAN_EXIT_WAIT_MS = 2_000;

export const EXPECTED_APP_NAME = 'RJ Auto Metadata';
export const APP_USER_MODEL_ID = 'com.rjautometadata.desktop';
export const APP_PROTOCOL_SCHEME = 'app';
export const APP_PROTOCOL_HOST = 'rjam';
export const DEFAULT_FALLBACK_VERSION = '0.0.0-dev';

export const DEFAULT_MEDIA_EXTENSIONS: readonly string[] = [
  'jpg',
  'jpeg',
  'png',
  'tiff',
  'tif',
  'psd',
  'svg',
  'eps',
  'ai',
  'mp4',
  'mov',
  'mkv',
  'avi',
  'flv',
  'wmv',
  'mpeg',
  'mpg',
  'm2ts',
  'asf',
  'dv',
  'gif',
  '3gp'
];

export const ALLOWED_OPEN_FILE_EXTENSIONS = new Set([
  '.jpg',
  '.jpeg',
  '.png',
  '.tiff',
  '.tif',
  '.psd',
  '.gif',
  '.svg',
  '.eps',
  '.ai',
  '.mp4',
  '.mov',
  '.mkv',
  '.avi',
  '.flv',
  '.wmv',
  '.mpeg',
  '.mpg',
  '.m2ts',
  '.asf',
  '.dv',
  '.3gp',
  '.csv',
  '.txt',
  '.json',
  '.log',
  '.sqlite3',
  '.db'
]);

const ALLOWED_TEXT_READ_EXTENSIONS = new Set(['.txt', '.json']);
const MAX_READ_TEXT_BYTES = 512 * 1024;

const bridgeToken: string =
  (process.env.RJ_BRIDGE_TOKEN || '').trim() || crypto.randomBytes(32).toString('hex');
process.env.RJ_BRIDGE_TOKEN = bridgeToken;
process.env.RJ_META_BRIDGE_URL = activeBridgeBaseUrl;

let mainWindow: BrowserWindowType | null = null;
let managedBridgeProcess: ChildProcess | null = null;
let isQuitting = false;
let quitCleanupDone = false;
let startupComplete = false;
let pendingSecondInstanceFocus = false;
let quitShutdownInProgress = false;
let bridgeRestartTimer: ReturnType<typeof setTimeout> | null = null;
let bridgeRestartPromise: Promise<BridgeRestartResult> | null = null;
let bridgeAutoRestartTimestamps: number[] = [];
const intentionalBridgeExits = new WeakSet<ChildProcess>();
const failedBridgeProcesses = new WeakSet<ChildProcess>();
const dynamicAllowedRoots = new Set<string>();
const dynamicAllowedFiles = new Set<string>();
const dynamicAllowedOpenFiles = new Set<string>();

if (isElectronRuntime && protocol && typeof protocol.registerSchemesAsPrivileged === 'function') {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: APP_PROTOCOL_SCHEME,
      privileges: {
        standard: true,
        secure: true,
        supportFetchAPI: true,
        corsEnabled: true,
        stream: true
      }
    }
  ]);
}

function setActiveBridgePort(port: number): void {
  activeBridgePort = port;
  activeBridgeBaseUrl = `http://${BRIDGE_HOST}:${port}`;
  process.env.RJ_META_BRIDGE_URL = activeBridgeBaseUrl;
}

function isLocalPortFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const server = netMod.createServer();
    server.unref();
    server.once('error', () => resolve(false));
    server.once('listening', () => {
      server.close(() => resolve(true));
    });
    server.listen(port, BRIDGE_HOST);
  });
}

export async function pickAvailableBridgePort(
  preferredPort = BRIDGE_PORT,
  maxScanSpan = 25
): Promise<number> {
  const startPort =
    Number.isInteger(preferredPort) && preferredPort >= 1 && preferredPort <= 65535
      ? preferredPort
      : BRIDGE_PORT;
  const span = Math.max(0, Math.floor(maxScanSpan));
  const maxPort = Math.min(65535, startPort + span);
  for (let port = startPort; port <= maxPort; port += 1) {
    if (await isLocalPortFree(port)) {
      return port;
    }
  }
  throw new Error(`No available loopback bridge port found in range ${startPort}-${maxPort}.`);
}

export function getBridgeToken(): string {
  return bridgeToken;
}

export function getRepositoryRoot(): string {
  return path.resolve(__dirname, '..', '..');
}

export function getAppVersion(
  isPackagedOverride?: boolean,
  repoRootOverride?: string
): string {
  const packaged = isPackagedOverride ?? Boolean(app && app.isPackaged);
  if (!packaged) {
    const repoRoot = repoRootOverride ? path.resolve(repoRootOverride) : getRepositoryRoot();
    const candidates = [
      path.join(repoRoot, 'package.json'),
      path.join(repoRoot, 'electron', 'package.json')
    ];
    for (const candidate of candidates) {
      try {
        if (fs.existsSync(candidate)) {
          const raw = fs.readFileSync(candidate, 'utf8');
          const parsed = JSON.parse(raw) as { version?: unknown };
          if (typeof parsed?.version === 'string' && parsed.version.trim()) {
            return parsed.version.trim();
          }
        }
      } catch {
        // Ignore malformed package.json candidate
      }
    }
  }
  if (app && typeof app.getVersion === 'function') {
    const ver = app.getVersion();
    if (ver) {
      return ver;
    }
  }
  return DEFAULT_FALLBACK_VERSION;
}

export function getFrontendRootDir(): string {
  if (app && app.isPackaged) {
    return path.join(app.getAppPath(), 'frontend');
  }
  return path.join(getRepositoryRoot(), 'frontend');
}

export function getFrontendEntryPath(): string {
  const rootDir = getFrontendRootDir();
  const directHtml = path.join(rootDir, 'index.html');
  if (fs.existsSync(directHtml)) {
    return directHtml;
  }
  return path.join(rootDir, 'dist', 'index.html');
}

export function getAppDataRoot(): string {
  const override = (process.env.RJ_APP_DATA_DIR || '').trim();
  if (override) {
    return path.resolve(override);
  }
  if (process.platform === 'win32') {
    const localAppData = (process.env.LOCALAPPDATA || '').trim() || os.homedir();
    return path.join(localAppData, '.rjautometadata');
  }
  if (process.platform === 'darwin') {
    return path.join(os.homedir(), 'Library', 'Application Support', EXPECTED_APP_NAME);
  }
  const xdg = (process.env.XDG_DATA_HOME || '').trim() || path.join(os.homedir(), '.local', 'share');
  return path.join(xdg, 'rj-auto-metadata');
}

export function getToolsDir(): string {
  const override = (process.env.RJ_TOOLS_DIR || '').trim();
  if (override) {
    return path.resolve(override);
  }
  return path.join(getAppDataRoot(), 'tools');
}

export function getLogsDir(): string {
  const envLogs = (process.env.RJ_LOGS_DIR || '').trim();
  return envLogs ? path.resolve(envLogs) : path.join(getAppDataRoot(), 'logs');
}

export function getElectronUserDataDir(appDataRootOverride?: string): string {
  const root = appDataRootOverride ? path.resolve(appDataRootOverride) : getAppDataRoot();
  return path.join(root, 'electron-session');
}

export function getElectronSessionDataDir(_isPackagedOverride?: boolean): string {
  return getElectronUserDataDir();
}

export function hasValidOsCryptLocalState(filePath: string): boolean {
  try {
    if (!filePath || !fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
      return false;
    }
    const raw = fs.readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(raw) as { os_crypt?: { encrypted_key?: unknown } };
    const encKey = parsed?.os_crypt?.encrypted_key;
    return typeof encKey === 'string' && encKey.trim().length > 0;
  } catch {
    return false;
  }
}

export interface PrepareUnifiedUserDataOptions {
  appDataRoot?: string;
  roamingAppData?: string;
  hasCustomAppDataDir?: boolean;
}

export interface PreparedUnifiedUserDataResult {
  userDataDir: string;
  migratedLocalStateFrom: string | null;
}

export function prepareUnifiedElectronUserDataDir(
  options: PrepareUnifiedUserDataOptions = {}
): PreparedUnifiedUserDataResult {
  const appDataRoot = options.appDataRoot
    ? path.resolve(options.appDataRoot)
    : getAppDataRoot();
  const hasCustomAppDataDir =
    options.hasCustomAppDataDir ?? Boolean((process.env.RJ_APP_DATA_DIR || '').trim());
  const roamingAppData =
    options.roamingAppData !== undefined
      ? options.roamingAppData.trim()
      : (process.env.APPDATA || '').trim();

  const userDataDir = getElectronUserDataDir(appDataRoot);
  fs.mkdirSync(userDataDir, { recursive: true });

  const targetLocalState = path.join(userDataDir, 'Local State');
  if (!fs.existsSync(targetLocalState)) {
    const candidates: string[] = [
      path.join(appDataRoot, 'electron-session-dev', 'Local State')
    ];
    const hasExistingSafeStorageKey = fs.existsSync(path.join(appDataRoot, 'safe_storage.bin'));
    if (!hasCustomAppDataDir && hasExistingSafeStorageKey && roamingAppData) {
      candidates.push(
        path.join(roamingAppData, '@rj-auto-metadata', 'electron', 'Local State'),
        path.join(roamingAppData, EXPECTED_APP_NAME, 'Local State'),
        path.join(roamingAppData, 'Electron', 'Local State')
      );
    }
    for (const candidate of candidates) {
      if (hasValidOsCryptLocalState(candidate)) {
        try {
          const rawLocalState = fs.readFileSync(candidate, 'utf8');
          writeFileAtomicallySync(targetLocalState, rawLocalState, 0o600);
          return { userDataDir, migratedLocalStateFrom: candidate };
        } catch {
          // Try next candidate if migration copy fails
        }
      }
    }
  }

  return { userDataDir, migratedLocalStateFrom: null };
}

export function getSafeStorageMasterKeyPath(_isPackagedOverride?: boolean): string {
  return path.join(getAppDataRoot(), 'safe_storage.bin');
}

export function getLegacyDevSafeStorageMasterKeyPath(): string {
  return path.join(getAppDataRoot(), 'safe_storage-dev.bin');
}

export interface SafeStorageStatus {
  available: boolean;
  keyReset: boolean;
  migratedFromDevKey: boolean;
  reason: string;
}

export interface SafeStorageKeyResolution {
  key: string;
  status: SafeStorageStatus;
}

let activeSafeStorageKey = '';
let lastSafeStorageStatus: SafeStorageStatus = {
  available: false,
  keyReset: false,
  migratedFromDevKey: false,
  reason: 'not_initialized'
};

export function getSafeStorageStatus(): SafeStorageStatus {
  return { ...lastSafeStorageStatus };
}

export function getAppIconPath(): string | undefined {
  const iconFile = process.platform === 'win32' ? 'app.ico' : 'app.png';
  const candidates = [
    ...(app && app.isPackaged
      ? [path.join(process.resourcesPath, 'icons', iconFile)]
      : []),
    path.join(getRepositoryRoot(), 'resources', 'icons', iconFile),
    path.join(getRepositoryRoot(), 'resources', 'icons', 'app.png')
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return undefined;
}

function formatError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function writeFileAtomicallySync(
  filePath: string,
  data: string,
  mode = 0o600
): void {
  const targetPath = path.resolve(filePath);
  const parentDir = path.dirname(targetPath);
  fs.mkdirSync(parentDir, { recursive: true });
  const suffix = `${process.pid}.${Date.now()}.${crypto.randomBytes(6).toString('hex')}`;
  const tmpPath = path.join(parentDir, `.${path.basename(targetPath)}.tmp.${suffix}`);
  let fd: number | null = null;
  try {
    fd = fs.openSync(tmpPath, 'wx', mode);
    fs.writeFileSync(fd, data, { encoding: 'utf8' });
    try {
      fs.fsyncSync(fd);
    } catch {
      // Best-effort fsync before atomic rename
    }
    fs.closeSync(fd);
    fd = null;
    fs.renameSync(tmpPath, targetPath);
  } catch (error) {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // Ignore close error during cleanup
      }
    }
    try {
      if (fs.existsSync(tmpPath)) {
        fs.unlinkSync(tmpPath);
      }
    } catch {
      // Ignore temp cleanup error
    }
    throw error;
  }
}

export interface SafeStorageLike {
  isAsyncEncryptionAvailable?: () => Promise<boolean>;
  encryptStringAsync?: (plainText: string) => Promise<Buffer>;
  decryptStringAsync?: (encrypted: Buffer) => Promise<{ result: string; shouldReEncrypt: boolean }>;
  isEncryptionAvailable?: () => boolean;
  encryptString?: (plainText: string) => Buffer;
  decryptString?: (encrypted: Buffer) => string;
}

async function isSafeStorageAvailable(api?: SafeStorageLike): Promise<boolean> {
  if (!api) {
    return false;
  }
  if (typeof api.isAsyncEncryptionAvailable === 'function') {
    return Boolean(await api.isAsyncEncryptionAvailable());
  }
  if (typeof api.isEncryptionAvailable === 'function') {
    return Boolean(api.isEncryptionAvailable());
  }
  return false;
}

async function encryptSafeStorageString(api: SafeStorageLike, plainText: string): Promise<Buffer> {
  if (typeof api.encryptStringAsync === 'function') {
    return await api.encryptStringAsync(plainText);
  }
  if (typeof api.encryptString === 'function') {
    return api.encryptString(plainText);
  }
  throw new Error('safeStorage encryption API is unavailable.');
}

async function decryptSafeStorageString(
  api: SafeStorageLike,
  encrypted: Buffer
): Promise<{ result: string; shouldReEncrypt: boolean }> {
  if (typeof api.decryptStringAsync === 'function') {
    const out = await api.decryptStringAsync(encrypted);
    return {
      result: String(out?.result ?? ''),
      shouldReEncrypt: Boolean(out?.shouldReEncrypt)
    };
  }
  if (typeof api.decryptString === 'function') {
    return {
      result: String(api.decryptString(encrypted) ?? ''),
      shouldReEncrypt: false
    };
  }
  throw new Error('safeStorage decryption API is unavailable.');
}

export async function resolveSafeStorageKeyWithStatus(
  safeStorageApi: SafeStorageLike | undefined = safeStorage,
  keyFileOverride?: string
): Promise<SafeStorageKeyResolution> {
  const envKey = (process.env.RJ_SAFE_STORAGE_KEY || '').trim();
  if (envKey) {
    activeSafeStorageKey = envKey;
    lastSafeStorageStatus = {
      available: true,
      keyReset: false,
      migratedFromDevKey: false,
      reason: 'env_override'
    };
    return { key: envKey, status: getSafeStorageStatus() };
  }
  if (!safeStorageApi || !(await isSafeStorageAvailable(safeStorageApi))) {
    activeSafeStorageKey = '';
    lastSafeStorageStatus = {
      available: false,
      keyReset: false,
      migratedFromDevKey: false,
      reason: 'os_encryption_unavailable'
    };
    const warnMsg = 'OS safeStorage encryption is unavailable; secret persistence is disabled.';
    appendDailyDebugLog('electron:security', warnMsg);
    console.warn(`[RJ Auto Metadata bridge] ${warnMsg}`);
    return { key: '', status: getSafeStorageStatus() };
  }

  const keyFile = keyFileOverride || getSafeStorageMasterKeyPath();
  let keyReset = false;

  if (fs.existsSync(keyFile)) {
    try {
      const encoded = fs.readFileSync(keyFile, 'utf8').trim();
      if (encoded) {
        const { result, shouldReEncrypt } = await decryptSafeStorageString(
          safeStorageApi,
          Buffer.from(encoded, 'base64')
        );
        const decrypted = result.trim();
        if (decrypted) {
          if (shouldReEncrypt) {
            try {
              const reSealed = (await encryptSafeStorageString(safeStorageApi, decrypted)).toString(
                'base64'
              );
              writeFileAtomicallySync(keyFile, reSealed, 0o600);
            } catch {
              // Best-effort re-encryption when OS keychain indicates key upgrade
            }
          }
          activeSafeStorageKey = decrypted;
          lastSafeStorageStatus = {
            available: true,
            keyReset: false,
            migratedFromDevKey: false,
            reason: 'ok'
          };
          return { key: decrypted, status: getSafeStorageStatus() };
        }
      }
      keyReset = true;
    } catch (error) {
      const msg = `Regenerating safeStorage key after decrypt mismatch: ${formatError(error)}`;
      appendDailyDebugLog('electron:security', msg);
      console.warn(`[RJ Auto Metadata bridge] ${msg}`);
      try {
        const backupFile = `${keyFile}.bak.${Date.now()}`;
        fs.copyFileSync(keyFile, backupFile);
      } catch {
        // Best-effort backup before key regeneration
      }
      keyReset = true;
    }
  } else if (!keyFileOverride) {
    const legacyDevKeyFile = getLegacyDevSafeStorageMasterKeyPath();
    if (fs.existsSync(legacyDevKeyFile)) {
      try {
        const encoded = fs.readFileSync(legacyDevKeyFile, 'utf8').trim();
        if (encoded) {
          const { result } = await decryptSafeStorageString(
            safeStorageApi,
            Buffer.from(encoded, 'base64')
          );
          const decrypted = result.trim();
          if (decrypted) {
            fs.mkdirSync(path.dirname(keyFile), { recursive: true });
            const sealed = (await encryptSafeStorageString(safeStorageApi, decrypted)).toString('base64');
            writeFileAtomicallySync(keyFile, sealed, 0o600);
            appendDailyDebugLog(
              'electron:security',
              'Migrated legacy safe_storage-dev.bin master key to shared safe_storage.bin.'
            );
            activeSafeStorageKey = decrypted;
            lastSafeStorageStatus = {
              available: true,
              keyReset: false,
              migratedFromDevKey: true,
              reason: 'migrated_legacy_dev_key'
            };
            return { key: decrypted, status: getSafeStorageStatus() };
          }
        }
        keyReset = true;
      } catch (error) {
        const msg = `Legacy dev safeStorage key failed decrypt and was backed up: ${formatError(error)}`;
        appendDailyDebugLog('electron:security', msg);
        console.warn(`[RJ Auto Metadata bridge] ${msg}`);
        try {
          const backupFile = `${legacyDevKeyFile}.bak.${Date.now()}`;
          fs.copyFileSync(legacyDevKeyFile, backupFile);
        } catch {
          // Best-effort backup before rotating key
        }
        keyReset = true;
      }
    }
  }

  try {
    const generated = crypto.randomBytes(32).toString('hex');
    fs.mkdirSync(path.dirname(keyFile), { recursive: true });
    const sealed = (await encryptSafeStorageString(safeStorageApi, generated)).toString('base64');
    writeFileAtomicallySync(keyFile, sealed, 0o600);
    activeSafeStorageKey = generated;
    lastSafeStorageStatus = {
      available: true,
      keyReset,
      migratedFromDevKey: false,
      reason: keyReset ? 'decrypt_mismatch' : 'initialized'
    };
    return { key: generated, status: getSafeStorageStatus() };
  } catch (error) {
    const msg = `safeStorage key setup skipped: ${formatError(error)}`;
    appendDailyDebugLog('electron:security', msg);
    console.warn(`[RJ Auto Metadata bridge] ${msg}`);
    activeSafeStorageKey = '';
    lastSafeStorageStatus = {
      available: false,
      keyReset,
      migratedFromDevKey: false,
      reason: 'key_setup_failed'
    };
    return { key: '', status: getSafeStorageStatus() };
  }
}

export async function getOrCreateSafeStorageKey(
  safeStorageApi: SafeStorageLike | undefined = safeStorage,
  keyFileOverride?: string
): Promise<string> {
  return (await resolveSafeStorageKeyWithStatus(safeStorageApi, keyFileOverride)).key;
}

export function buildContentSecurityPolicy(port: number = activeBridgePort): string {
  const safePort =
    Number.isInteger(port) && port >= 1 && port <= 65535 ? port : BRIDGE_PORT;
  const appOrigin = `${APP_PROTOCOL_SCHEME}://${APP_PROTOCOL_HOST}`;
  const httpOrigin = `http://${BRIDGE_HOST}:${safePort}`;
  const wsOrigin = `ws://${BRIDGE_HOST}:${safePort}`;
  return [
    `default-src 'self' ${appOrigin}`,
    `img-src 'self' ${appOrigin} data: blob: ${httpOrigin}`,
    `media-src 'self' ${appOrigin} data: blob: ${httpOrigin}`,
    `connect-src 'self' ${appOrigin} ${httpOrigin} ${wsOrigin}`,
    `script-src 'self' ${appOrigin}`,
    `style-src 'self' ${appOrigin} 'unsafe-inline'`,
    `font-src 'self' ${appOrigin} data:`,
    "object-src 'none'",
    "base-uri 'self'",
    "frame-ancestors 'none'"
  ].join('; ');
}

export function isAllowedAppNavigationUrl(targetUrl: string): boolean {
  if (!targetUrl || typeof targetUrl !== 'string') {
    return false;
  }
  const trimmed = targetUrl.trim();
  if (!trimmed) {
    return false;
  }
  try {
    const parsed = new URL(trimmed);
    return (
      parsed.protocol === `${APP_PROTOCOL_SCHEME}:` &&
      parsed.hostname.toLowerCase() === APP_PROTOCOL_HOST
    );
  } catch {
    return false;
  }
}

export interface IpcSenderFrameLike {
  url?: unknown;
  top?: unknown;
}

export interface IpcSenderEventLike {
  sender?: unknown;
  senderFrame?: IpcSenderFrameLike | null;
}

export function isTrustedIpcSender(
  event: IpcSenderEventLike | null | undefined,
  expectedWebContents?: unknown
): boolean {
  if (!event || !event.sender) {
    return false;
  }
  const targetWebContents =
    expectedWebContents !== undefined
      ? expectedWebContents
      : mainWindow && !mainWindow.isDestroyed()
        ? mainWindow.webContents
        : null;
  if (!targetWebContents || event.sender !== targetWebContents) {
    return false;
  }
  const frame = event.senderFrame;
  if (!frame || typeof frame !== 'object') {
    return false;
  }
  if ('top' in frame && frame.top !== undefined && frame.top !== null && frame.top !== frame) {
    return false;
  }
  return typeof frame.url === 'string' && isAllowedAppNavigationUrl(frame.url);
}

export function assertTrustedIpcSender(
  event: IpcSenderEventLike | null | undefined,
  channelName = 'unknown',
  expectedWebContents?: unknown
): void {
  if (isTrustedIpcSender(event, expectedWebContents)) {
    return;
  }
  const frameUrl =
    event?.senderFrame && typeof event.senderFrame.url === 'string'
      ? event.senderFrame.url
      : '<none>';
  const msg = `Blocked untrusted IPC sender on "${channelName}" (frame=${frameUrl}).`;
  appendDailyDebugLog('electron:security', msg);
  console.warn(`[RJ Auto Metadata security] ${msg}`);
  throw new Error(msg);
}

function toComparablePath(targetPath: string): string {
  return process.platform === 'win32' ? targetPath.toLowerCase() : targetPath;
}

export function resolveAppProtocolPath(requestUrl: string, frontendRootDir: string): string | null {
  try {
    if (
      !requestUrl ||
      typeof requestUrl !== 'string' ||
      requestUrl.includes('\0') ||
      requestUrl.includes('..') ||
      /%2e%2e/i.test(requestUrl)
    ) {
      return null;
    }
    const parsed = new URL(requestUrl);
    if (
      parsed.protocol !== `${APP_PROTOCOL_SCHEME}:` ||
      parsed.hostname.toLowerCase() !== APP_PROTOCOL_HOST
    ) {
      return null;
    }
    let relPath = decodeURIComponent(parsed.pathname || '/');
    if (relPath === '/' || relPath === '') {
      relPath = '/index.html';
    }
    if (relPath.includes('\0')) {
      return null;
    }
    const cleanRel = relPath.replace(/^\/+/, '');
    if (!cleanRel || cleanRel.split(/[\\/]/).includes('..')) {
      return null;
    }
    const resolvedRoot = path.resolve(frontendRootDir);
    const candidate = path.resolve(resolvedRoot, cleanRel);
    const compRoot = toComparablePath(resolvedRoot);
    const compCandidate = toComparablePath(candidate);
    const compRootPrefix = compRoot.endsWith(path.sep) ? compRoot : `${compRoot}${path.sep}`;
    if (compCandidate !== compRoot && !compCandidate.startsWith(compRootPrefix)) {
      return null;
    }
    const stats = fs.statSync(candidate);
    if (!stats.isFile()) {
      return null;
    }
    const realRoot = fs.realpathSync(resolvedRoot);
    const realCandidate = fs.realpathSync(candidate);
    const compRealRoot = toComparablePath(realRoot);
    const compRealCandidate = toComparablePath(realCandidate);
    const compRealRootPrefix = compRealRoot.endsWith(path.sep)
      ? compRealRoot
      : `${compRealRoot}${path.sep}`;
    if (!compRealCandidate.startsWith(compRealRootPrefix)) {
      return null;
    }
    return realCandidate;
  } catch {
    return null;
  }
}

export function isAllowedExternalUrl(rawUrl: string): boolean {
  if (!rawUrl || typeof rawUrl !== 'string') {
    return false;
  }
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return false;
  }
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

export function isUncOrDevicePath(rawPath: string): boolean {
  const trimmed = typeof rawPath === 'string' ? rawPath.trim() : '';
  return trimmed.startsWith('\\\\') || trimmed.startsWith('//');
}

export function isFilesystemRootPath(rawPath: string): boolean {
  const trimmed = typeof rawPath === 'string' ? rawPath.trim() : '';
  if (!trimmed) {
    return true;
  }
  if (/^[A-Za-z]:[\\/]*$/.test(trimmed)) {
    return true;
  }
  const resolved = path.resolve(trimmed);
  const parsedRoot = path.parse(resolved).root;
  if (!parsedRoot) {
    return false;
  }
  const stripTrailing = (p: string): string => {
    const normalized = toComparablePath(p);
    const trimmedEnd = normalized.replace(/[\\/]+$/, '');
    return trimmedEnd || normalized;
  };
  return stripTrailing(resolved) === stripTrailing(parsedRoot);
}

export function isSafeAllowedRootPath(rawPath: string): boolean {
  if (!rawPath || typeof rawPath !== 'string') {
    return false;
  }
  const trimmed = rawPath.trim();
  if (!trimmed || trimmed.includes('\0') || isUncOrDevicePath(trimmed) || isFilesystemRootPath(trimmed)) {
    return false;
  }
  const resolved = path.resolve(trimmed);
  if (isUncOrDevicePath(resolved) || isFilesystemRootPath(resolved)) {
    return false;
  }
  if (fs.existsSync(resolved)) {
    try {
      const canonical = fs.realpathSync(resolved);
      if (isUncOrDevicePath(canonical) || isFilesystemRootPath(canonical)) {
        return false;
      }
    } catch {
      return false;
    }
  }
  return true;
}

function normalizePathForComparison(targetPath: string): string {
  let resolved = path.resolve(targetPath);
  if (fs.existsSync(resolved)) {
    try {
      resolved = fs.realpathSync(resolved);
    } catch {
      // Keep path.resolve value if realpath fails
    }
  }
  return toComparablePath(resolved);
}

export function isAllowedOpenPath(targetPath: string, allowedRoots: string[]): boolean {
  const cleaned = typeof targetPath === 'string' ? targetPath.trim() : '';
  if (
    !cleaned ||
    cleaned.includes('\0') ||
    isUncOrDevicePath(cleaned) ||
    !Array.isArray(allowedRoots) ||
    allowedRoots.length === 0
  ) {
    return false;
  }

  const normalizedTarget = normalizePathForComparison(cleaned);
  if (isUncOrDevicePath(normalizedTarget)) {
    return false;
  }
  for (const rawRoot of allowedRoots) {
    const cleanRoot = typeof rawRoot === 'string' ? rawRoot.trim() : '';
    if (!isSafeAllowedRootPath(cleanRoot)) {
      continue;
    }
    const normalizedRoot = normalizePathForComparison(cleanRoot);
    if (isUncOrDevicePath(normalizedRoot) || isFilesystemRootPath(normalizedRoot)) {
      continue;
    }
    const rootPrefix = normalizedRoot.endsWith(path.sep) ? normalizedRoot : `${normalizedRoot}${path.sep}`;
    if (normalizedTarget === normalizedRoot || normalizedTarget.startsWith(rootPrefix)) {
      return true;
    }
  }
  return false;
}

export function isExactAllowedFile(targetPath: string, allowedFiles: string[]): boolean {
  const cleaned = typeof targetPath === 'string' ? targetPath.trim() : '';
  if (
    !cleaned ||
    cleaned.includes('\0') ||
    isUncOrDevicePath(cleaned) ||
    !Array.isArray(allowedFiles) ||
    allowedFiles.length === 0
  ) {
    return false;
  }
  let canonicalTarget: string;
  try {
    canonicalTarget = fs.realpathSync(path.resolve(cleaned));
  } catch {
    return false;
  }
  if (isUncOrDevicePath(canonicalTarget)) {
    return false;
  }
  const comparableTarget = toComparablePath(canonicalTarget);
  for (const rawFile of allowedFiles) {
    const cleanFile = typeof rawFile === 'string' ? rawFile.trim() : '';
    if (!cleanFile || cleanFile.includes('\0') || isUncOrDevicePath(cleanFile)) {
      continue;
    }
    if (comparableTarget === normalizePathForComparison(cleanFile)) {
      return true;
    }
  }
  return false;
}

export function readAllowedTextFileSync(
  targetPath: string,
  allowedFiles: string[]
): string | null {
  if (!targetPath || typeof targetPath !== 'string') {
    return null;
  }
  const cleaned = targetPath.trim();
  if (!cleaned || cleaned.includes('\0') || isUncOrDevicePath(cleaned)) {
    return null;
  }
  const resolved = path.resolve(cleaned);
  if (!isExactAllowedFile(resolved, allowedFiles)) {
    return null;
  }
  let canonicalPath: string;
  try {
    canonicalPath = fs.realpathSync(resolved);
  } catch {
    return null;
  }
  if (isUncOrDevicePath(canonicalPath)) {
    return null;
  }
  const ext = path.extname(canonicalPath).toLowerCase();
  if (!ALLOWED_TEXT_READ_EXTENSIONS.has(ext) || !fs.existsSync(canonicalPath)) {
    return null;
  }
  try {
    const stats = fs.statSync(canonicalPath);
    if (!stats.isFile() || stats.size > MAX_READ_TEXT_BYTES) {
      return null;
    }
    return fs.readFileSync(canonicalPath, 'utf8');
  } catch {
    return null;
  }
}

export function extractAllowedJobRoots(
  jobsPayload: unknown,
  settingsPayload?: unknown
): string[] {
  const dirs = new Set<string>();
  const addDir = (rawVal: unknown): void => {
    if (typeof rawVal === 'string' && rawVal.trim()) {
      const resolved = path.resolve(rawVal.trim());
      if (isSafeAllowedRootPath(resolved)) {
        dirs.add(resolved);
      }
    }
  };

  if (settingsPayload && typeof settingsPayload === 'object') {
    const rawSettings = settingsPayload as {
      settings?: { input_dir?: unknown; output_dir?: unknown };
      input_dir?: unknown;
      output_dir?: unknown;
    };
    const rootObj = rawSettings.settings ?? rawSettings;
    addDir(rootObj.input_dir);
    addDir(rootObj.output_dir);
  }

  const jobList = Array.isArray(jobsPayload)
    ? jobsPayload
    : (jobsPayload && typeof jobsPayload === 'object' && Array.isArray((jobsPayload as { jobs?: unknown }).jobs)
      ? (jobsPayload as { jobs: unknown[] }).jobs
      : []);

  for (const entry of jobList) {
    if (!entry || typeof entry !== 'object') {
      continue;
    }
    const job = entry as { input_dir?: unknown; output_dir?: unknown; source_paths?: unknown };
    addDir(job.input_dir);
    addDir(job.output_dir);
    if (Array.isArray(job.source_paths)) {
      for (const rawSource of job.source_paths) {
        if (typeof rawSource !== 'string' || !rawSource.trim()) {
          continue;
        }
        const trimmedSource = rawSource.trim();
        if (trimmedSource.includes('\0') || isUncOrDevicePath(trimmedSource)) {
          continue;
        }
        const resolvedSource = path.resolve(trimmedSource);
        try {
          if (fs.existsSync(resolvedSource)) {
            if (fs.statSync(resolvedSource).isFile()) {
              addDir(path.dirname(resolvedSource));
            } else {
              addDir(resolvedSource);
            }
          } else if (ALLOWED_OPEN_FILE_EXTENSIONS.has(path.extname(resolvedSource).toLowerCase())) {
            addDir(path.dirname(resolvedSource));
          } else {
            addDir(resolvedSource);
          }
        } catch {
          addDir(path.dirname(resolvedSource));
        }
      }
    }
  }
  return Array.from(dirs);
}

const ALLOWED_ROOTS_CACHE_TTL_MS = 5_000;
let cachedAllowedRoots: string[] = [];
let cachedAllowedRootsAt = 0;

async function resolveAllowedOpenRoots(forceRefresh = false): Promise<string[]> {
  if (
    !forceRefresh &&
    cachedAllowedRoots.length > 0 &&
    Date.now() - cachedAllowedRootsAt < ALLOWED_ROOTS_CACHE_TTL_MS
  ) {
    return Array.from(new Set([...cachedAllowedRoots, ...dynamicAllowedRoots]));
  }

  const roots = new Set<string>([
    getAppDataRoot(),
    getLogsDir(),
    getToolsDir(),
    ...dynamicAllowedRoots
  ]);

  try {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 1_500);
    const headers = { 'X-Bridge-Token': bridgeToken };
    try {
      const [settingsRes, jobsRes] = await Promise.allSettled([
        fetch(getBridgeSettingsUrl(), { signal: controller.signal, headers }),
        fetch(`${getBridgeJobsUrl()}?limit=200`, { signal: controller.signal, headers })
      ]);
      const settingsPayload =
        settingsRes.status === 'fulfilled' && settingsRes.value.ok
          ? await settingsRes.value.json()
          : undefined;
      const jobsPayload =
        jobsRes.status === 'fulfilled' && jobsRes.value.ok
          ? await jobsRes.value.json()
          : undefined;
      for (const dir of extractAllowedJobRoots(jobsPayload, settingsPayload)) {
        roots.add(dir);
      }
    } finally {
      clearTimeout(timeoutId);
    }
  } catch {
    // Fallback cleanly to local defaults when bridge is unavailable
  }

  const resolvedRoots = Array.from(roots);
  cachedAllowedRoots = resolvedRoots;
  cachedAllowedRootsAt = Date.now();
  return resolvedRoots;
}

async function isAllowedMediaPathWithRefresh(targetPath: string): Promise<boolean> {
  if (!targetPath || typeof targetPath !== 'string') {
    return false;
  }
  const cleaned = targetPath.trim();
  if (!cleaned || cleaned.includes('\0') || isUncOrDevicePath(cleaned)) {
    return false;
  }
  const resolved = path.resolve(cleaned);
  if (isExactAllowedFile(resolved, [...dynamicAllowedFiles, ...dynamicAllowedOpenFiles])) {
    return true;
  }
  const roots = await resolveAllowedOpenRoots(false);
  if (isAllowedOpenPath(resolved, roots)) {
    return true;
  }
  const refreshed = await resolveAllowedOpenRoots(true);
  return isAllowedOpenPath(resolved, refreshed);
}

export function formatLocalTimestamp(date: Date = new Date()): string {
  const pad2 = (n: number): string => String(n).padStart(2, '0');
  const pad3 = (n: number): string => String(n).padStart(3, '0');
  return (
    `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ` +
    `${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}.${pad3(date.getMilliseconds())}`
  );
}

export function getDailyDateFolder(date: Date = new Date()): string {
  const pad2 = (n: number): string => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

export interface BridgeStdoutFilterState {
  mode: 'normal' | 'python_log' | 'after_error';
}

const BRIDGE_SECRET_REDACTION_PATTERNS: ReadonlyArray<readonly [RegExp, string]> = [
  [/([?&](?:api[_-]?key|token|key|secret|password)=)[^&\s"'<>]+/gi, '$1[REDACTED]'],
  [/(Authorization\s*[:=]\s*Bearer\s+)[^\s,;"']+/gi, '$1[REDACTED]'],
  [/\bBearer\s+[A-Za-z0-9._\-+/=]{8,}/g, 'Bearer [REDACTED]'],
  [/(X-Bridge-Token\s*[:=]\s*)[^\s,;"']+/gi, '$1[REDACTED]'],
  [/((?:api[_-]?key|bridge[_-]?token|secret)\s*[:=]\s*['"]?)[^\s,;"']+/gi, '$1[REDACTED]'],
  [/\benc:v1:[A-Za-z0-9_\-=]{12,}/g, 'enc:v1:[REDACTED]'],
  [/\bsk-(?:or-v1-|proj-)?[A-Za-z0-9_\-]{10,}/g, '[REDACTED_KEY]'],
  [/\bgsk_[A-Za-z0-9_\-]{10,}/g, '[REDACTED_KEY]'],
  [/\bAIza[0-9A-Za-z\-_]{16,}/g, '[REDACTED_KEY]']
];

const PYTHON_STDLIB_LOG_RE =
  /^\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}:\d{2},\d{3}\s+\[(?:DEBUG|INFO|WARNING|ERROR|CRITICAL)\]\s+[A-Za-z0-9_.-]+:/;
const PYTHON_TRACEBACK_BODY_RE =
  /^(?:\s+|handle:|Traceback \(most recent call last\):|During handling of the above exception|The above exception was the direct cause|\^+~*$)/;
const PYTHON_EXCEPTION_TERMINAL_RE =
  /^[A-Za-z_][A-Za-z0-9_.]*(?:Error|Exception|Warning|Exit|Interrupt)(?::|$)/;
const PYTHON_CHAINED_EXC_RE =
  /^(?:During handling of the above exception|The above exception was the direct cause)/;

export function redactBridgeLogText(text: string, extraSecrets: readonly string[] = []): string {
  let output = String(text ?? '');
  if (!output) {
    return '';
  }
  for (const [pattern, replacement] of BRIDGE_SECRET_REDACTION_PATTERNS) {
    output = output.replace(pattern, replacement);
  }
  const secretLiterals = [
    bridgeToken,
    process.env.RJ_BRIDGE_TOKEN || '',
    process.env.RJ_SAFE_STORAGE_KEY || '',
    activeSafeStorageKey,
    ...extraSecrets
  ];
  for (const rawSecret of secretLiterals) {
    const secret = String(rawSecret || '').trim();
    if (secret.length >= 8 && output.includes(secret)) {
      output = output.split(secret).join('[REDACTED]');
    }
  }
  return output;
}

export function filterBridgeStdoutForDebugLog(
  chunk: string,
  state: BridgeStdoutFilterState = { mode: 'normal' }
): string {
  const lines = String(chunk ?? '').replace(/\r?\n$/, '').split(/\r?\n/);
  const kept: string[] = [];
  for (const line of lines) {
    if (PYTHON_STDLIB_LOG_RE.test(line)) {
      state.mode = 'python_log';
      continue;
    }
    if (state.mode === 'python_log') {
      if (line.trim() && PYTHON_TRACEBACK_BODY_RE.test(line)) {
        continue;
      }
      if (line.trim() && PYTHON_EXCEPTION_TERMINAL_RE.test(line)) {
        state.mode = 'after_error';
        continue;
      }
      state.mode = 'normal';
    } else if (state.mode === 'after_error') {
      if (line.trim() && PYTHON_CHAINED_EXC_RE.test(line)) {
        state.mode = 'python_log';
        continue;
      }
      state.mode = 'normal';
    }
    if (line.trim() || kept.length > 0) {
      kept.push(line);
    }
  }
  return kept.join('\n').trimEnd();
}

export function appendDailyDebugLog(source: string, message: string): void {
  try {
    const now = new Date();
    const dayDir = path.join(getLogsDir(), getDailyDateFolder(now));
    fs.mkdirSync(dayDir, { recursive: true });
    const logPath = path.join(dayDir, 'app_debug.log');
    const ts = formatLocalTimestamp(now);
    const cleaned = redactBridgeLogText(String(message ?? '')).replace(/\r?\n$/, '');
    const lines = cleaned ? cleaned.split(/\r?\n/) : [''];
    const block = lines.map((ln) => `[${ts}] [${source}] ${ln}\n`).join('');
    fs.appendFileSync(logPath, block, 'utf8');
  } catch {
    // Best-effort diagnostic log only
  }
}

export interface BridgeHealthProbeResult {
  ok: boolean;
  safeStorageOk: boolean | null;
}

export function buildExternalBridgeSafeStorageStatus(
  safeStorageOk: boolean | null,
  envSafeKey: string = (process.env.RJ_SAFE_STORAGE_KEY || '').trim()
): SafeStorageStatus {
  const available = typeof safeStorageOk === 'boolean' ? safeStorageOk : Boolean(envSafeKey);
  return {
    available,
    keyReset: false,
    migratedFromDevKey: false,
    reason: available
      ? envSafeKey
        ? 'env_override'
        : 'external_bridge'
      : 'external_bridge_safe_storage_unavailable'
  };
}

export async function probeBridgeHealth(
  fetchImpl: typeof fetch = fetch,
  tokenOverride: string = bridgeToken
): Promise<BridgeHealthProbeResult> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), bridgeHealthRequestTimeoutMs);

  try {
    const response = await fetchImpl(getBridgeHealthUrl(), {
      signal: controller.signal,
      headers: { 'X-Bridge-Token': tokenOverride }
    });
    if (!response.ok) {
      return { ok: false, safeStorageOk: null };
    }
    const payload = (await response.json()) as {
      status?: unknown;
      app_name?: unknown;
      safe_storage_ok?: unknown;
    };
    if (payload?.status !== 'ok' || payload?.app_name !== EXPECTED_APP_NAME) {
      return { ok: false, safeStorageOk: null };
    }

    const authProbe = await fetchImpl(getBridgeSettingsUrl(), {
      signal: controller.signal,
      headers: { 'X-Bridge-Token': tokenOverride }
    });
    if (!authProbe.ok) {
      return { ok: false, safeStorageOk: null };
    }
    return {
      ok: true,
      safeStorageOk: typeof payload.safe_storage_ok === 'boolean' ? payload.safe_storage_ok : null
    };
  } catch {
    return { ok: false, safeStorageOk: null };
  } finally {
    clearTimeout(timeoutId);
  }
}

export async function checkBridgeHealth(
  fetchImpl: typeof fetch = fetch,
  tokenOverride: string = bridgeToken
): Promise<boolean> {
  const probe = await probeBridgeHealth(fetchImpl, tokenOverride);
  return probe.ok;
}

export const BRIDGE_MAX_AUTO_RESTARTS = 3;
export const BRIDGE_RESTART_WINDOW_MS = 60_000;
export const BRIDGE_RESTART_BACKOFF_MS: readonly number[] = [750, 2_000, 5_000];

export type BridgeLifecycleStatus = 'starting' | 'connected' | 'restarting' | 'offline';

export interface BridgeLifecycleStatusPayload {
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

export interface BridgeRestartResult {
  ok: boolean;
  status: BridgeLifecycleStatus;
  bridgeUrl: string;
  port: number;
  attempt?: number;
  maxAttempts?: number;
  reason?: string;
}

export interface BridgeRestartBudgetDecision {
  allowed: boolean;
  attempt: number;
  maxAttempts: number;
  delayMs: number;
  recentTimestamps: number[];
}

export function evaluateBridgeAutoRestartBudget(
  recentTimestamps: readonly number[],
  nowMs: number = Date.now(),
  maxRestarts: number = BRIDGE_MAX_AUTO_RESTARTS,
  windowMs: number = BRIDGE_RESTART_WINDOW_MS,
  backoffSchedule: readonly number[] = BRIDGE_RESTART_BACKOFF_MS
): BridgeRestartBudgetDecision {
  const safeMax = Math.max(1, Math.floor(maxRestarts));
  const safeWindow = Math.max(1, Math.floor(windowMs));
  const activeTimestamps = recentTimestamps.filter(
    (ts) => Number.isFinite(ts) && ts <= nowMs && nowMs - ts < safeWindow
  );
  if (activeTimestamps.length >= safeMax) {
    return {
      allowed: false,
      attempt: safeMax,
      maxAttempts: safeMax,
      delayMs: 0,
      recentTimestamps: activeTimestamps
    };
  }
  const attempt = activeTimestamps.length + 1;
  const fallbackDelay = backoffSchedule[backoffSchedule.length - 1] ?? 5_000;
  const delayMs = backoffSchedule[attempt - 1] ?? fallbackDelay;
  return {
    allowed: true,
    attempt,
    maxAttempts: safeMax,
    delayMs,
    recentTimestamps: [...activeTimestamps, nowMs]
  };
}

export function shouldHandleWindowActivation(state: {
  startupComplete: boolean;
  isQuitting: boolean;
}): boolean {
  return state.startupComplete && !state.isQuitting;
}

function emitBridgeStatusEvent(payload: BridgeLifecycleStatusPayload): void {
  try {
    if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.webContents.isDestroyed()) {
      mainWindow.webContents.send('bridge:status', payload);
    }
  } catch {
    // Ignore renderer status push errors during shutdown/teardown
  }
}

function cancelScheduledBridgeRestart(): void {
  if (bridgeRestartTimer) {
    clearTimeout(bridgeRestartTimer);
    bridgeRestartTimer = null;
  }
}

async function waitForBridgeHealth(proc?: ChildProcess | null): Promise<boolean> {
  const deadline = Date.now() + getBridgeStartupTimeoutMs();
  while (Date.now() < deadline) {
    if (isQuitting) {
      return false;
    }
    if (proc && (proc.exitCode !== null || failedBridgeProcesses.has(proc))) {
      return false;
    }
    if (await checkBridgeHealth()) {
      return true;
    }
    await delay(bridgeHealthPollMs);
  }
  return false;
}

export async function requestGracefulBridgeShutdown(
  fetchImpl: typeof fetch = fetch,
  tokenOverride: string = bridgeToken,
  timeoutMs: number = BRIDGE_SHUTDOWN_TIMEOUT_MS
): Promise<boolean> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(getBridgeShutdownUrl(), {
      method: 'POST',
      signal: controller.signal,
      headers: {
        'X-Bridge-Token': tokenOverride,
        Connection: 'close'
      }
    });
    try {
      if (typeof response.text === 'function') {
        await response.text();
      }
    } catch {
      // Ignore body read error on closing shutdown socket
    }
    return response.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timeoutId);
  }
}

export function waitForProcessExit(
  proc: ChildProcess | null | undefined,
  timeoutMs: number = BRIDGE_CLEAN_EXIT_WAIT_MS
): Promise<boolean> {
  if (!proc || proc.killed || proc.exitCode !== null || proc.signalCode !== null) {
    return Promise.resolve(true);
  }
  if (timeoutMs <= 0) {
    return Promise.resolve(false);
  }
  return new Promise((resolve) => {
    let settled = false;
    const onDone = (): void => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      proc.removeListener('exit', onDone);
      proc.removeListener('close', onDone);
      resolve(true);
    };
    const timer = setTimeout(() => {
      if (settled) {
        return;
      }
      settled = true;
      proc.removeListener('exit', onDone);
      proc.removeListener('close', onDone);
      resolve(proc.exitCode !== null || proc.signalCode !== null);
    }, timeoutMs);
    proc.once('exit', onDone);
    proc.once('close', onDone);
  });
}

export function stopManagedFastApiBridge(
  procOverride: ChildProcess | null = managedBridgeProcess,
  platformOverride: NodeJS.Platform = process.platform,
  spawnSyncImpl: typeof spawnSync = spawnSync
): void {
  if (!procOverride || procOverride.killed) {
    return;
  }
  if (typeof procOverride === 'object') {
    intentionalBridgeExits.add(procOverride);
  }
  if (procOverride.exitCode !== null || procOverride.signalCode !== null) {
    if (procOverride === managedBridgeProcess) {
      managedBridgeProcess = null;
    }
    return;
  }

  const pid = procOverride.pid;
  console.log(`[RJ Auto Metadata bridge] Stopping managed FastAPI bridge process ${pid}.`);

  if (platformOverride === 'win32' && typeof pid === 'number' && pid > 0) {
    let taskkillFailed = false;
    try {
      const res = spawnSyncImpl('taskkill', ['/pid', String(pid), '/T', '/F'], {
        windowsHide: true,
        stdio: 'ignore'
      });
      if (!res || res.error || res.status !== 0) {
        taskkillFailed = true;
      }
    } catch {
      taskkillFailed = true;
    }
    if (taskkillFailed) {
      try {
        procOverride.kill();
      } catch {
        // Ignore already-exited child errors
      }
    }
  } else {
    try {
      procOverride.kill('SIGTERM');
    } catch {
      // Ignore already-exited child errors
    }
  }

  if (procOverride === managedBridgeProcess) {
    managedBridgeProcess = null;
  }
}

export interface ShutdownBridgeOptions {
  procOverride?: ChildProcess | null;
  fetchImpl?: typeof fetch;
  tokenOverride?: string;
  timeoutMs?: number;
  cleanExitWaitMs?: number;
  platformOverride?: NodeJS.Platform;
  spawnSyncImpl?: typeof spawnSync;
}

export async function shutdownAndStopManagedBridge(
  options: ShutdownBridgeOptions = {}
): Promise<void> {
  const proc = options.procOverride !== undefined ? options.procOverride : managedBridgeProcess;
  if (!proc || proc.killed || proc.exitCode !== null || proc.signalCode !== null) {
    if (proc && proc === managedBridgeProcess) {
      managedBridgeProcess = null;
    }
    return;
  }

  if (typeof proc === 'object') {
    intentionalBridgeExits.add(proc);
  }

  await requestGracefulBridgeShutdown(
    options.fetchImpl ?? fetch,
    options.tokenOverride ?? bridgeToken,
    options.timeoutMs ?? BRIDGE_SHUTDOWN_TIMEOUT_MS
  );

  const exitedCleanly = await waitForProcessExit(
    proc,
    options.cleanExitWaitMs ?? BRIDGE_CLEAN_EXIT_WAIT_MS
  );
  if (exitedCleanly) {
    if (proc === managedBridgeProcess) {
      managedBridgeProcess = null;
    }
    return;
  }

  stopManagedFastApiBridge(
    proc,
    options.platformOverride ?? process.platform,
    options.spawnSyncImpl ?? spawnSync
  );
}

function getPythonExecutablePath(): string {
  const repositoryRoot = getRepositoryRoot();
  if (process.platform === 'win32') {
    return path.join(repositoryRoot, '.venv', 'Scripts', 'python.exe');
  }
  return path.join(repositoryRoot, '.venv', 'bin', 'python');
}

export function resolvePackagedBackendExePath(resourcesPathOverride?: string): string {
  const resourcesDir = resourcesPathOverride ? path.resolve(resourcesPathOverride) : process.resourcesPath;
  const candidates = [
    path.join(resourcesDir, 'backend', 'rj-auto-metadata-backend.exe'),
    path.join(resourcesDir, 'backend', 'backend.exe'),
    path.join(resourcesDir, 'backend.exe')
  ];
  return candidates.find((candidate) => fs.existsSync(candidate)) || candidates[0];
}

function scheduleBridgeAutoRestart(details: {
  exitCode: number | null;
  signal: string | null;
}): void {
  if (isQuitting || !startupComplete || bridgeRestartPromise || bridgeRestartTimer) {
    return;
  }
  const decision = evaluateBridgeAutoRestartBudget(bridgeAutoRestartTimestamps);
  if (!decision.allowed) {
    const exhaustMsg = `FastAPI bridge auto-restart budget exhausted (${decision.maxAttempts} restarts in ${Math.round(BRIDGE_RESTART_WINDOW_MS / 1000)}s).`;
    appendDailyDebugLog('electron:bridge', exhaustMsg);
    console.error(`[RJ Auto Metadata bridge] ${exhaustMsg}`);
    emitBridgeStatusEvent({
      status: 'offline',
      bridgeUrl: activeBridgeBaseUrl,
      port: activeBridgePort,
      attempt: decision.attempt,
      maxAttempts: decision.maxAttempts,
      reason: 'restart_budget_exhausted',
      exitCode: details.exitCode,
      signal: details.signal,
      timestamp: new Date().toISOString()
    });
    return;
  }

  bridgeAutoRestartTimestamps = decision.recentTimestamps;
  appendDailyDebugLog(
    'electron:bridge',
    `Scheduling FastAPI bridge auto-restart attempt ${decision.attempt}/${decision.maxAttempts} in ${decision.delayMs}ms.`
  );
  emitBridgeStatusEvent({
    status: 'restarting',
    bridgeUrl: activeBridgeBaseUrl,
    port: activeBridgePort,
    attempt: decision.attempt,
    maxAttempts: decision.maxAttempts,
    reason: 'unexpected_exit',
    exitCode: details.exitCode,
    signal: details.signal,
    timestamp: new Date().toISOString()
  });

  bridgeRestartTimer = setTimeout(() => {
    bridgeRestartTimer = null;
    if (isQuitting) {
      return;
    }
    void restartManagedBridge({
      reason: 'auto_restart',
      resetBudget: false,
      attempt: decision.attempt,
      maxAttempts: decision.maxAttempts
    });
  }, decision.delayMs);
}

function attachBridgeLogging(bridgeProcess: ChildProcess, label: string): void {
  bridgeProcess.stdout?.setEncoding('utf8');
  bridgeProcess.stderr?.setEncoding('utf8');

  const stdoutFilterState: BridgeStdoutFilterState = { mode: 'normal' };
  let stdoutPending = '';
  let stderrPending = '';

  const emitStdoutLines = (rawLines: string[]): void => {
    const nonEmpty = rawLines.map((ln) => ln.replace(/\r$/, '')).filter((ln) => ln.length > 0);
    if (nonEmpty.length === 0) {
      return;
    }
    const redactedLines = nonEmpty.map((ln) => redactBridgeLogText(ln));
    const filteredForDebug = filterBridgeStdoutForDebugLog(redactedLines.join('\n'), stdoutFilterState);
    if (filteredForDebug) {
      appendDailyDebugLog('bridge:stdout', filteredForDebug);
    }
    console.log(`[RJ Auto Metadata ${label}] ${redactedLines.join('\n')}`);
  };

  const emitStderrLines = (rawLines: string[]): void => {
    const nonEmpty = rawLines.map((ln) => ln.replace(/\r$/, '')).filter((ln) => ln.length > 0);
    if (nonEmpty.length === 0) {
      return;
    }
    const redactedBlock = nonEmpty.map((ln) => redactBridgeLogText(ln)).join('\n');
    appendDailyDebugLog('bridge:stderr', redactedBlock);
    console.error(`[RJ Auto Metadata ${label}] ${redactedBlock}`);
  };

  bridgeProcess.stdout?.on('data', (data: string) => {
    stdoutPending += data;
    const parts = stdoutPending.split(/\r?\n/);
    stdoutPending = parts.pop() ?? '';
    emitStdoutLines(parts);
  });

  bridgeProcess.stdout?.on('end', () => {
    if (stdoutPending) {
      emitStdoutLines([stdoutPending]);
      stdoutPending = '';
    }
  });

  bridgeProcess.stderr?.on('data', (data: string) => {
    stderrPending += data;
    const parts = stderrPending.split(/\r?\n/);
    stderrPending = parts.pop() ?? '';
    emitStderrLines(parts);
  });

  bridgeProcess.stderr?.on('end', () => {
    if (stderrPending) {
      emitStderrLines([stderrPending]);
      stderrPending = '';
    }
  });

  bridgeProcess.on('error', (error) => {
    failedBridgeProcesses.add(bridgeProcess);
    const safeMsg = redactBridgeLogText(error.message);
    appendDailyDebugLog('electron:bridge', `Failed to start FastAPI bridge: ${safeMsg}`);
    console.error(`[RJ Auto Metadata ${label}] Failed to start FastAPI bridge: ${safeMsg}`);
    const wasCurrentManaged = managedBridgeProcess === bridgeProcess;
    if (wasCurrentManaged) {
      managedBridgeProcess = null;
    }
    if (
      wasCurrentManaged &&
      !isQuitting &&
      startupComplete &&
      !intentionalBridgeExits.has(bridgeProcess) &&
      !bridgeRestartPromise
    ) {
      scheduleBridgeAutoRestart({ exitCode: null, signal: null });
    }
  });

  bridgeProcess.on('exit', (code, signal) => {
    if (stdoutPending) {
      emitStdoutLines([stdoutPending]);
      stdoutPending = '';
    }
    if (stderrPending) {
      emitStderrLines([stderrPending]);
      stderrPending = '';
    }
    const reason = signal ? `signal ${signal}` : `code ${code}`;
    appendDailyDebugLog('electron:bridge', `FastAPI bridge process exited with ${reason}.`);
    console.log(`[RJ Auto Metadata ${label}] FastAPI bridge process exited with ${reason}.`);
    const wasCurrentManaged = managedBridgeProcess === bridgeProcess;
    if (wasCurrentManaged) {
      managedBridgeProcess = null;
    }
    if (
      wasCurrentManaged &&
      !isQuitting &&
      startupComplete &&
      !intentionalBridgeExits.has(bridgeProcess) &&
      !bridgeRestartPromise
    ) {
      scheduleBridgeAutoRestart({ exitCode: code, signal });
    }
  });
}

interface SpawnBackendResult {
  proc: ChildProcess | null;
  label: string;
  errorReason?: string;
}

async function spawnBackendProcessForCurrentMode(
  showErrorDialogs: boolean
): Promise<SpawnBackendResult> {
  const packaged = Boolean(app && app.isPackaged);
  const safeStorageResolution = await resolveSafeStorageKeyWithStatus();
  const baseEnv: NodeJS.ProcessEnv = {
    ...process.env,
    PYTHONUTF8: '1',
    PYTHONUNBUFFERED: '1',
    RJ_BRIDGE_HOST: BRIDGE_HOST,
    RJ_BRIDGE_PORT: String(activeBridgePort),
    RJ_BRIDGE_TOKEN: bridgeToken,
    RJ_APP_VERSION: getAppVersion(),
    RJ_APP_DATA_DIR: getAppDataRoot(),
    RJ_TOOLS_DIR: getToolsDir(),
    RJ_LOGS_DIR: getLogsDir(),
    RJ_SAFE_STORAGE_AVAILABLE: safeStorageResolution.status.available ? '1' : '0',
    RJ_SAFE_STORAGE_KEY_RESET: safeStorageResolution.status.keyReset ? '1' : '0',
    RJ_SAFE_STORAGE_REASON: safeStorageResolution.status.reason,
    ...(safeStorageResolution.key ? { RJ_SAFE_STORAGE_KEY: safeStorageResolution.key } : {})
  };

  if (packaged) {
    const productionBackendPath = resolvePackagedBackendExePath();
    if (!fs.existsSync(productionBackendPath)) {
      appendDailyDebugLog('electron:bridge', `Missing packaged backend: ${productionBackendPath}`);
      if (showErrorDialogs) {
        dialog?.showErrorBox?.(
          'RJ Auto Metadata - Backend Missing',
          `The production backend executable was not found.\n\nExpected path: ${productionBackendPath}`
        );
      }
      return { proc: null, label: 'prod-bridge', errorReason: 'backend_missing' };
    }

    const bridgeProcess = spawn(productionBackendPath, [], {
      cwd: path.dirname(productionBackendPath),
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      env: baseEnv
    });
    return { proc: bridgeProcess, label: 'prod-bridge' };
  }

  const repositoryRoot = getRepositoryRoot();
  const pythonExecutable = getPythonExecutablePath();
  const backendEntryPath = path.join(repositoryRoot, 'backend', 'run.py');
  if (!fs.existsSync(pythonExecutable) || !fs.existsSync(backendEntryPath)) {
    const missingMsg = `Missing Python venv (${pythonExecutable}) or ${backendEntryPath}`;
    appendDailyDebugLog('electron:bridge', missingMsg);
    console.error(`[RJ Auto Metadata bridge] ${missingMsg}`);
    return { proc: null, label: 'bridge', errorReason: 'backend_missing' };
  }

  const venvScripts = path.join(repositoryRoot, '.venv', 'Scripts');
  const devEnv: NodeJS.ProcessEnv = {
    ...baseEnv,
    PATH: `${venvScripts}${path.delimiter}${process.env.PATH || ''}`
  };
  const bridgeProcess = spawn(pythonExecutable, [backendEntryPath], {
    cwd: repositoryRoot,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
    env: devEnv
  });
  return { proc: bridgeProcess, label: 'bridge' };
}

async function waitForPortRelease(
  port: number,
  maxAttempts = 10,
  intervalMs = 100
): Promise<boolean> {
  for (let i = 0; i < maxAttempts; i += 1) {
    if (await isLocalPortFree(port)) {
      return true;
    }
    if (isQuitting) {
      return false;
    }
    await delay(intervalMs);
  }
  return await isLocalPortFree(port);
}

async function startFastApiBridge(): Promise<void> {
  const packaged = Boolean(app && app.isPackaged);
  if (!packaged && (process.env.RJ_SKIP_BACKEND_SPAWN || '').trim() === '1') {
    return;
  }

  appendDailyDebugLog('electron:bridge', `Checking FastAPI health at ${getBridgeHealthUrl()}`);
  const existingHealth = await probeBridgeHealth();
  if (existingHealth.ok) {
    const envSafeKey = (process.env.RJ_SAFE_STORAGE_KEY || '').trim();
    activeSafeStorageKey = envSafeKey;
    lastSafeStorageStatus = buildExternalBridgeSafeStorageStatus(
      existingHealth.safeStorageOk,
      envSafeKey
    );
    appendDailyDebugLog(
      'electron:bridge',
      `Reusing existing FastAPI bridge at ${activeBridgeBaseUrl} (safe_storage_ok=${String(existingHealth.safeStorageOk)}).`
    );
    return;
  }

  let selectedPort: number;
  try {
    selectedPort = await pickAvailableBridgePort(activeBridgePort);
  } catch (error) {
    const msg = formatError(error);
    appendDailyDebugLog('electron:bridge', msg);
    console.error(`[RJ Auto Metadata bridge] ${msg}`);
    dialog?.showErrorBox?.(
      'RJ Auto Metadata - Backend Unavailable',
      `Could not allocate a local bridge port.\n\n${msg}`
    );
    return;
  }
  setActiveBridgePort(selectedPort);

  const spawned = await spawnBackendProcessForCurrentMode(true);
  if (!spawned.proc) {
    return;
  }

  const bridgeProcess = spawned.proc;
  managedBridgeProcess = bridgeProcess;
  attachBridgeLogging(bridgeProcess, spawned.label);

  if (await waitForBridgeHealth(bridgeProcess)) {
    appendDailyDebugLog(
      'electron:bridge',
      `${packaged ? 'Production ' : ''}FastAPI bridge is online at ${getBridgeHealthUrl()}`
    );
    return;
  }

  intentionalBridgeExits.add(bridgeProcess);
  stopManagedFastApiBridge(bridgeProcess);
  if (!isQuitting) {
    appendDailyDebugLog(
      'electron:bridge',
      `FastAPI bridge failed to become healthy within ${getBridgeStartupTimeoutMs()}ms.`
    );
    console.error(
      `[RJ Auto Metadata bridge] FastAPI bridge did not become healthy within ${getBridgeStartupTimeoutMs()}ms.`
    );
    dialog?.showErrorBox?.(
      'RJ Auto Metadata - Backend Unavailable',
      'The Python backend did not start within the expected time.\n\n' +
        `Health check endpoint: ${getBridgeHealthUrl()}`
    );
  }
}

export async function restartManagedBridge(options: {
  reason?: string;
  resetBudget?: boolean;
  attempt?: number;
  maxAttempts?: number;
} = {}): Promise<BridgeRestartResult> {
  if (bridgeRestartPromise) {
    return await bridgeRestartPromise;
  }

  bridgeRestartPromise = (async (): Promise<BridgeRestartResult> => {
    if (isQuitting) {
      return {
        ok: false,
        status: 'offline',
        bridgeUrl: activeBridgeBaseUrl,
        port: activeBridgePort,
        reason: 'quitting'
      };
    }

    cancelScheduledBridgeRestart();
    if (options.resetBudget) {
      bridgeAutoRestartTimestamps = [];
    }

    if (!app?.isPackaged && (process.env.RJ_SKIP_BACKEND_SPAWN || '').trim() === '1') {
      const probe = await probeBridgeHealth();
      const status: BridgeLifecycleStatus = probe.ok ? 'connected' : 'offline';
      emitBridgeStatusEvent({
        status,
        bridgeUrl: activeBridgeBaseUrl,
        port: activeBridgePort,
        reason: probe.ok ? 'external_bridge_online' : 'external_bridge_offline',
        timestamp: new Date().toISOString()
      });
      return {
        ok: probe.ok,
        status,
        bridgeUrl: activeBridgeBaseUrl,
        port: activeBridgePort,
        reason: probe.ok ? 'external_bridge_online' : 'external_bridge_offline'
      };
    }

    if (managedBridgeProcess) {
      intentionalBridgeExits.add(managedBridgeProcess);
      await shutdownAndStopManagedBridge();
    }

    emitBridgeStatusEvent({
      status: 'restarting',
      bridgeUrl: activeBridgeBaseUrl,
      port: activeBridgePort,
      ...(options.attempt !== undefined ? { attempt: options.attempt } : {}),
      ...(options.maxAttempts !== undefined ? { maxAttempts: options.maxAttempts } : {}),
      reason: options.reason || 'restarting',
      timestamp: new Date().toISOString()
    });

    const portReleased = await waitForPortRelease(activeBridgePort);
    if (!portReleased) {
      const existingProbe = await probeBridgeHealth();
      if (existingProbe.ok) {
        const envSafeKey = (process.env.RJ_SAFE_STORAGE_KEY || '').trim();
        activeSafeStorageKey = envSafeKey;
        lastSafeStorageStatus = buildExternalBridgeSafeStorageStatus(
          existingProbe.safeStorageOk,
          envSafeKey
        );
        emitBridgeStatusEvent({
          status: 'connected',
          bridgeUrl: activeBridgeBaseUrl,
          port: activeBridgePort,
          reason: 'external_bridge_online',
          timestamp: new Date().toISOString()
        });
        return {
          ok: true,
          status: 'connected',
          bridgeUrl: activeBridgeBaseUrl,
          port: activeBridgePort,
          reason: 'external_bridge_online'
        };
      }

      emitBridgeStatusEvent({
        status: 'offline',
        bridgeUrl: activeBridgeBaseUrl,
        port: activeBridgePort,
        ...(options.attempt !== undefined ? { attempt: options.attempt } : {}),
        ...(options.maxAttempts !== undefined ? { maxAttempts: options.maxAttempts } : {}),
        reason: 'port_unavailable',
        timestamp: new Date().toISOString()
      });
      return {
        ok: false,
        status: 'offline',
        bridgeUrl: activeBridgeBaseUrl,
        port: activeBridgePort,
        ...(options.attempt !== undefined ? { attempt: options.attempt } : {}),
        ...(options.maxAttempts !== undefined ? { maxAttempts: options.maxAttempts } : {}),
        reason: 'port_unavailable'
      };
    }

    const spawned = await spawnBackendProcessForCurrentMode(false);
    if (!spawned.proc) {
      emitBridgeStatusEvent({
        status: 'offline',
        bridgeUrl: activeBridgeBaseUrl,
        port: activeBridgePort,
        ...(options.attempt !== undefined ? { attempt: options.attempt } : {}),
        ...(options.maxAttempts !== undefined ? { maxAttempts: options.maxAttempts } : {}),
        reason: spawned.errorReason || 'spawn_failed',
        timestamp: new Date().toISOString()
      });
      return {
        ok: false,
        status: 'offline',
        bridgeUrl: activeBridgeBaseUrl,
        port: activeBridgePort,
        ...(options.attempt !== undefined ? { attempt: options.attempt } : {}),
        ...(options.maxAttempts !== undefined ? { maxAttempts: options.maxAttempts } : {}),
        reason: spawned.errorReason || 'spawn_failed'
      };
    }

    const bridgeProcess = spawned.proc;
    managedBridgeProcess = bridgeProcess;
    attachBridgeLogging(bridgeProcess, spawned.label);

    const healthy = await waitForBridgeHealth(bridgeProcess);
    if (isQuitting) {
      intentionalBridgeExits.add(bridgeProcess);
      stopManagedFastApiBridge(bridgeProcess);
      return {
        ok: false,
        status: 'offline',
        bridgeUrl: activeBridgeBaseUrl,
        port: activeBridgePort,
        reason: 'quitting'
      };
    }

    if (healthy) {
      appendDailyDebugLog(
        'electron:bridge',
        `FastAPI bridge recovered and is online at ${getBridgeHealthUrl()}`
      );
      emitBridgeStatusEvent({
        status: 'connected',
        bridgeUrl: activeBridgeBaseUrl,
        port: activeBridgePort,
        ...(options.attempt !== undefined ? { attempt: options.attempt } : {}),
        ...(options.maxAttempts !== undefined ? { maxAttempts: options.maxAttempts } : {}),
        reason: options.reason || 'restarted',
        timestamp: new Date().toISOString()
      });
      return {
        ok: true,
        status: 'connected',
        bridgeUrl: activeBridgeBaseUrl,
        port: activeBridgePort,
        ...(options.attempt !== undefined ? { attempt: options.attempt } : {}),
        ...(options.maxAttempts !== undefined ? { maxAttempts: options.maxAttempts } : {})
      };
    }

    intentionalBridgeExits.add(bridgeProcess);
    stopManagedFastApiBridge(bridgeProcess);
    appendDailyDebugLog(
      'electron:bridge',
      `FastAPI bridge restart failed health check at ${getBridgeHealthUrl()}`
    );
    emitBridgeStatusEvent({
      status: 'offline',
      bridgeUrl: activeBridgeBaseUrl,
      port: activeBridgePort,
      ...(options.attempt !== undefined ? { attempt: options.attempt } : {}),
      ...(options.maxAttempts !== undefined ? { maxAttempts: options.maxAttempts } : {}),
      reason: 'startup_timeout',
      timestamp: new Date().toISOString()
    });
    return {
      ok: false,
      status: 'offline',
      bridgeUrl: activeBridgeBaseUrl,
      port: activeBridgePort,
      ...(options.attempt !== undefined ? { attempt: options.attempt } : {}),
      ...(options.maxAttempts !== undefined ? { maxAttempts: options.maxAttempts } : {}),
      reason: 'startup_timeout'
    };
  })().finally(() => {
    bridgeRestartPromise = null;
  });

  return await bridgeRestartPromise;
}

function getWindowFromIpcEvent(event: IpcMainInvokeEvent): BrowserWindowType | null {
  return BrowserWindow.fromWebContents(event.sender);
}

export function buildFileDialogFilters(
  allowedExtensions?: string[],
  fallbackToMedia = false
): Electron.FileFilter[] {
  const source = Array.isArray(allowedExtensions) ? allowedExtensions : [];
  const normalized = Array.from(
    new Set(
      source
        .map((ext) => String(ext || '').replace(/^\.+/, '').trim().toLowerCase())
        .filter(Boolean)
    )
  );
  if (normalized.length > 0) {
    return [{ name: 'Allowed Files', extensions: normalized }];
  }
  if (fallbackToMedia) {
    return [{ name: 'Supported Media', extensions: [...DEFAULT_MEDIA_EXTENSIONS] }];
  }
  return [];
}

function registerWindowControlHandlers(): void {
  ipcMain.handle('rjam-window:minimize', (event) => {
    assertTrustedIpcSender(event, 'rjam-window:minimize');
    getWindowFromIpcEvent(event)?.minimize();
  });

  ipcMain.handle('rjam-window:maximize-or-restore', (event) => {
    assertTrustedIpcSender(event, 'rjam-window:maximize-or-restore');
    const win = getWindowFromIpcEvent(event);
    if (!win) {
      return false;
    }
    if (win.isMaximized()) {
      win.unmaximize();
      return false;
    }
    win.maximize();
    return true;
  });

  ipcMain.handle('rjam-window:close', (event) => {
    assertTrustedIpcSender(event, 'rjam-window:close');
    getWindowFromIpcEvent(event)?.close();
  });
}

function registerIpcHandlers(): void {
  ipcMain.handle('get-bridge-token', (event) => {
    assertTrustedIpcSender(event, 'get-bridge-token');
    return bridgeToken;
  });
  ipcMain.handle('app:getVersion', (event) => {
    assertTrustedIpcSender(event, 'app:getVersion');
    return getAppVersion();
  });
  ipcMain.handle('app:getPlatform', (event) => {
    assertTrustedIpcSender(event, 'app:getPlatform');
    return process.platform;
  });
  ipcMain.handle('app:getSafeStorageStatus', (event) => {
    assertTrustedIpcSender(event, 'app:getSafeStorageStatus');
    return getSafeStorageStatus();
  });
  ipcMain.handle('bridge:restart', async (event) => {
    assertTrustedIpcSender(event, 'bridge:restart');
    return await restartManagedBridge({ reason: 'manual_restart', resetBudget: true });
  });

  ipcMain.handle('select-folder', async (event) => {
    assertTrustedIpcSender(event, 'select-folder');
    const win = getWindowFromIpcEvent(event);
    if (!win) {
      return null;
    }
    const result = await dialog.showOpenDialog(win, {
      properties: ['openDirectory']
    });
    if (result.canceled || result.filePaths.length === 0) {
      return null;
    }
    const chosen = result.filePaths[0];
    if (isSafeAllowedRootPath(chosen)) {
      dynamicAllowedRoots.add(chosen);
    }
    return chosen;
  });

  ipcMain.handle('select-folders', async (event) => {
    assertTrustedIpcSender(event, 'select-folders');
    const win = getWindowFromIpcEvent(event);
    if (!win) {
      return [];
    }
    const result = await dialog.showOpenDialog(win, {
      properties: ['openDirectory', 'multiSelections']
    });
    if (result.canceled || result.filePaths.length === 0) {
      return [];
    }
    for (const chosen of result.filePaths) {
      if (isSafeAllowedRootPath(chosen)) {
        dynamicAllowedRoots.add(chosen);
      }
    }
    return result.filePaths;
  });

  ipcMain.handle('select-file', async (event, allowedExtensions?: string[]) => {
    assertTrustedIpcSender(event, 'select-file');
    const win = getWindowFromIpcEvent(event);
    if (!win) {
      return null;
    }
    const filters = buildFileDialogFilters(allowedExtensions);
    const result = await dialog.showOpenDialog(win, {
      properties: ['openFile'],
      filters
    });
    if (result.canceled || result.filePaths.length === 0) {
      return null;
    }
    const chosen = result.filePaths[0];
    dynamicAllowedFiles.add(chosen);
    return chosen;
  });

  ipcMain.handle('select-files', async (event, allowedExtensions?: string[]) => {
    assertTrustedIpcSender(event, 'select-files');
    const win = getWindowFromIpcEvent(event);
    if (!win) {
      return [];
    }
    const filters = buildFileDialogFilters(allowedExtensions, true);
    const result = await dialog.showOpenDialog(win, {
      properties: ['openFile', 'multiSelections'],
      filters
    });
    if (result.canceled || result.filePaths.length === 0) {
      return [];
    }
    for (const chosen of result.filePaths) {
      dynamicAllowedOpenFiles.add(chosen);
    }
    return result.filePaths;
  });

  ipcMain.handle('read-text-file', async (event, targetPath: string) => {
    assertTrustedIpcSender(event, 'read-text-file');
    const allowedFiles = Array.from(dynamicAllowedFiles);
    const text = readAllowedTextFileSync(targetPath, allowedFiles);
    if (text === null) {
      console.warn(
        `[RJ Auto Metadata security] Blocked read-text-file outside allowed selections: ${String(targetPath)}`
      );
    }
    return text;
  });

  ipcMain.handle('open-path', async (event, targetPath: string) => {
    assertTrustedIpcSender(event, 'open-path');
    if (!targetPath || typeof targetPath !== 'string') {
      return false;
    }
    const cleaned = targetPath.trim();
    if (!cleaned || cleaned.includes('\0') || isUncOrDevicePath(cleaned)) {
      return false;
    }
    const resolved = path.resolve(cleaned);
    if (!fs.existsSync(resolved)) {
      return false;
    }
    let canonicalPath: string;
    try {
      canonicalPath = fs.realpathSync(resolved);
    } catch {
      return false;
    }
    if (isUncOrDevicePath(canonicalPath)) {
      return false;
    }
    if (!(await isAllowedMediaPathWithRefresh(canonicalPath))) {
      console.warn(
        `[RJ Auto Metadata security] Blocked open-path outside allowed directories: ${canonicalPath}`
      );
      return false;
    }

    let stats: fs.Stats;
    try {
      stats = fs.statSync(canonicalPath);
    } catch {
      return false;
    }

    if (stats.isFile()) {
      const ext = path.extname(canonicalPath).toLowerCase();
      if (!ALLOWED_OPEN_FILE_EXTENSIONS.has(ext)) {
        return false;
      }
    } else if (!stats.isDirectory()) {
      return false;
    }

    try {
      const openErr = await shell.openPath(canonicalPath);
      return !openErr;
    } catch (error) {
      appendDailyDebugLog('electron:security', `shell.openPath failed: ${formatError(error)}`);
      return false;
    }
  });

  ipcMain.handle('show-item-in-folder', async (event, targetPath: string) => {
    assertTrustedIpcSender(event, 'show-item-in-folder');
    if (!targetPath || typeof targetPath !== 'string') {
      return false;
    }
    const cleaned = targetPath.trim();
    if (!cleaned || cleaned.includes('\0') || isUncOrDevicePath(cleaned)) {
      return false;
    }
    const resolved = path.resolve(cleaned);
    if (!fs.existsSync(resolved)) {
      return false;
    }
    let canonicalPath: string;
    try {
      canonicalPath = fs.realpathSync(resolved);
    } catch {
      return false;
    }
    if (isUncOrDevicePath(canonicalPath)) {
      return false;
    }
    if (!(await isAllowedMediaPathWithRefresh(canonicalPath))) {
      console.warn(
        `[RJ Auto Metadata security] Blocked show-item-in-folder outside allowed directories: ${canonicalPath}`
      );
      return false;
    }
    try {
      shell.showItemInFolder(canonicalPath);
      return true;
    } catch (error) {
      appendDailyDebugLog(
        'electron:security',
        `shell.showItemInFolder failed: ${formatError(error)}`
      );
      return false;
    }
  });

  ipcMain.handle('shell:openExternal', async (event, url: string) => {
    assertTrustedIpcSender(event, 'shell:openExternal');
    if (!isAllowedExternalUrl(url)) {
      console.warn(`[RJ Auto Metadata security] Blocked external URL outside http/https: ${String(url)}`);
      return false;
    }
    try {
      await shell.openExternal(url.trim());
      return true;
    } catch (error) {
      appendDailyDebugLog('electron:security', `shell.openExternal failed: ${formatError(error)}`);
      return false;
    }
  });
}

function registerAppProtocolAndCsp(): void {
  const frontendRoot = getFrontendRootDir();
  if (protocol && typeof protocol.handle === 'function') {
    protocol.handle(APP_PROTOCOL_SCHEME, async (request) => {
      const safePath = resolveAppProtocolPath(request.url, frontendRoot);
      if (!safePath) {
        return new Response('Not Found', { status: 404 });
      }
      try {
        if (!fs.statSync(safePath).isFile()) {
          return new Response('Not Found', { status: 404 });
        }
      } catch {
        return new Response('Not Found', { status: 404 });
      }
      return net.fetch(pathToFileURL(safePath).toString());
    });
  }

  if (session?.defaultSession?.webRequest) {
    session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
      const isAppOrigin =
        isAllowedAppNavigationUrl(details.url) || details.url.startsWith('file://');
      if (!isAppOrigin) {
        callback({ responseHeaders: details.responseHeaders });
        return;
      }
      const nextHeaders: Record<string, string[]> = { ...(details.responseHeaders || {}) };
      for (const key of Object.keys(nextHeaders)) {
        if (key.toLowerCase() === 'content-security-policy') {
          delete nextHeaders[key];
        }
      }
      nextHeaders['Content-Security-Policy'] = [buildContentSecurityPolicy(activeBridgePort)];
      callback({ responseHeaders: nextHeaders });
    });
  }
}

function showAndFocusMainWindow(): void {
  if (!shouldHandleWindowActivation({ startupComplete, isQuitting })) {
    return;
  }
  if (!mainWindow || mainWindow.isDestroyed()) {
    createMainWindow();
  }
  if (!mainWindow) {
    return;
  }
  if (mainWindow.isMinimized()) {
    mainWindow.restore();
  }
  if (!mainWindow.isVisible()) {
    mainWindow.show();
  }
  mainWindow.focus();
}

function createMainWindow(): void {
  Menu.setApplicationMenu(null);

  const iconPath = getAppIconPath();
  mainWindow = new BrowserWindow({
    title: EXPECTED_APP_NAME,
    width: 1320,
    height: 840,
    minWidth: 1020,
    minHeight: 680,
    show: true,
    frame: false,
    autoHideMenuBar: true,
    backgroundColor: '#07080a',
    ...(iconPath ? { icon: iconPath } : {}),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false
    }
  });

  mainWindow.setMenuBarVisibility(false);

  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  mainWindow.webContents.on('will-attach-webview', (event) => {
    event.preventDefault();
  });
  mainWindow.webContents.on('will-navigate', (event, targetUrl) => {
    if (!isAllowedAppNavigationUrl(targetUrl)) {
      event.preventDefault();
    }
  });
  mainWindow.webContents.on('will-redirect', (event, targetUrl) => {
    if (!isAllowedAppNavigationUrl(targetUrl)) {
      event.preventDefault();
    }
  });

  const explicitRendererUrl = (process.env.RJ_META_RENDERER_URL || '').trim();
  if (explicitRendererUrl && isAllowedAppNavigationUrl(explicitRendererUrl)) {
    mainWindow.loadURL(explicitRendererUrl);
  } else {
    mainWindow.loadURL(`${APP_PROTOCOL_SCHEME}://${APP_PROTOCOL_HOST}/index.html`);
  }

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

if (isElectronRuntime && app && typeof app.whenReady === 'function') {
  const { userDataDir, migratedLocalStateFrom } = prepareUnifiedElectronUserDataDir();
  if (migratedLocalStateFrom) {
    appendDailyDebugLog(
      'electron:security',
      `Migrated Chromium Local State to unified userData directory (${path.basename(path.dirname(migratedLocalStateFrom))}).`
    );
  }
  try {
    if (typeof app.setPath === 'function') {
      app.setPath('userData', userDataDir);
      app.setPath('sessionData', userDataDir);
    }
  } catch {
    // Fallback cleanly to default userData/sessionData paths if setPath fails
  }
  if (app.commandLine && typeof app.commandLine.appendSwitch === 'function') {
    app.commandLine.appendSwitch('disable-gpu-shader-disk-cache');
    app.commandLine.appendSwitch('disk-cache-dir', path.join(userDataDir, 'Cache'));
  }

  process.on('uncaughtException', (error) => {
    const safeMsg = redactBridgeLogText(error?.stack || formatError(error));
    appendDailyDebugLog('electron:fatal', `Uncaught main exception: ${safeMsg}`);
    console.error(`[RJ Auto Metadata fatal] Uncaught main exception: ${safeMsg}`);
    isQuitting = true;
    cancelScheduledBridgeRestart();
    stopManagedFastApiBridge();
    process.exitCode = 1;
    try {
      app?.exit?.(1);
    } catch {
      process.exit(1);
    }
  });

  process.on('unhandledRejection', (reason) => {
    const safeMsg = redactBridgeLogText(
      reason instanceof Error ? reason.stack || reason.message : String(reason)
    );
    appendDailyDebugLog('electron:error', `Unhandled main promise rejection: ${safeMsg}`);
    console.error(`[RJ Auto Metadata error] Unhandled main promise rejection: ${safeMsg}`);
  });

  const hasSingleInstanceLock =
    typeof app.requestSingleInstanceLock === 'function' ? app.requestSingleInstanceLock() : true;
  if (!hasSingleInstanceLock) {
    isQuitting = true;
    app.quit();
  } else {
    app.on('second-instance', () => {
      if (isQuitting) {
        return;
      }
      if (!startupComplete) {
        pendingSecondInstanceFocus = true;
        return;
      }
      showAndFocusMainWindow();
    });

    app.whenReady().then(async () => {
      if (isQuitting) {
        return;
      }
      if (process.platform === 'win32' && typeof app.setAppUserModelId === 'function') {
        app.setAppUserModelId(APP_USER_MODEL_ID);
      }

      try {
        await startFastApiBridge();
      } catch (error) {
        console.error(`[RJ Auto Metadata bridge] Unexpected startup error: ${formatError(error)}`);
      }

      if (isQuitting) {
        cancelScheduledBridgeRestart();
        stopManagedFastApiBridge();
        return;
      }

      registerAppProtocolAndCsp();
      registerWindowControlHandlers();
      registerIpcHandlers();
      createMainWindow();
      startupComplete = true;

      if (pendingSecondInstanceFocus && !isQuitting) {
        pendingSecondInstanceFocus = false;
        showAndFocusMainWindow();
      }

      app.on('activate', () => {
        if (!shouldHandleWindowActivation({ startupComplete, isQuitting })) {
          return;
        }
        showAndFocusMainWindow();
      });
    });
  }

  app.on('before-quit', (event) => {
    isQuitting = true;
    cancelScheduledBridgeRestart();
    if (quitCleanupDone) {
      return;
    }
    if (managedBridgeProcess && !managedBridgeProcess.killed) {
      event.preventDefault();
      if (quitShutdownInProgress) {
        return;
      }
      quitShutdownInProgress = true;
      intentionalBridgeExits.add(managedBridgeProcess);
      void shutdownAndStopManagedBridge().finally(() => {
        quitCleanupDone = true;
        app.quit();
      });
      return;
    }
    quitCleanupDone = true;
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
      isQuitting = true;
      cancelScheduledBridgeRestart();
      app.quit();
    }
  });

  process.on('exit', () => {
    isQuitting = true;
    cancelScheduledBridgeRestart();
    stopManagedFastApiBridge();
  });

  process.on('SIGINT', () => {
    isQuitting = true;
    cancelScheduledBridgeRestart();
    stopManagedFastApiBridge();
    process.exit(0);
  });

  process.on('SIGTERM', () => {
    isQuitting = true;
    cancelScheduledBridgeRestart();
    stopManagedFastApiBridge();
    process.exit(0);
  });
}
