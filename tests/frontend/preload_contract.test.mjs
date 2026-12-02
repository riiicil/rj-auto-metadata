import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createRequire } from 'node:module';

const repoRoot = path.resolve(import.meta.dirname, '..', '..');
const preloadPath = path.join(repoRoot, 'electron', 'src', 'preload.ts');
const mainPath = path.join(repoRoot, 'electron', 'src', 'main.ts');
const preloadSrc = fs.readFileSync(preloadPath, 'utf-8');
const mainSrc = fs.readFileSync(mainPath, 'utf-8');

test('electron preload contract exposes hardened bridge, multi-source pickers, and webUtils file path APIs', () => {
  assert.match(preloadSrc, /contextBridge\.exposeInMainWorld\('rjMeta'/);
  assert.match(preloadSrc, /webUtils/);
  assert.match(preloadSrc, /webUtils\.getPathForFile/);

  const expectedPreloadMembers = [
    'bridgeUrl',
    'getBridgeToken',
    'getVersion',
    'getPlatform',
    'selectFolder',
    'selectFolders',
    'selectFile',
    'selectFiles',
    'getPathForFile',
    'readTextFile',
    'openPath',
    'showItemInFolder',
    'readImageDataUrl',
    'safeStorage',
    'encryptSecret',
    'decryptSecret',
    'windowControls'
  ];

  for (const name of expectedPreloadMembers) {
    assert.ok(
      preloadSrc.includes(name),
      `Expected preload.ts window.rjMeta contract to expose "${name}"`
    );
  }

  assert.doesNotMatch(preloadSrc, /nodeIntegration\s*:\s*true/);
  assert.doesNotMatch(preloadSrc, /contextIsolation\s*:\s*false/);
  assert.doesNotMatch(preloadSrc, /exposeInMainWorld\(['"]ipcRenderer['"]/);
});

test('electron main process registers every IPC channel invoked by preload', () => {
  const invokeMatches = [...preloadSrc.matchAll(/ipcRenderer\.invoke\('([^']+)'/g)].map((m) => m[1]);
  assert.ok(invokeMatches.length >= 10, 'Expected preload.ts to invoke desktop IPC handlers');

  for (const channel of new Set(invokeMatches)) {
    assert.ok(
      mainSrc.includes(`'${channel}'`),
      `Expected main.ts to register ipcMain handler for "${channel}"`
    );
  }

  assert.ok(mainSrc.includes("ipcMain.handle('select-files'"));
  assert.ok(mainSrc.includes("ipcMain.handle('select-folders'"));
  assert.match(mainSrc, /sandbox\s*:\s*true/);
  assert.match(mainSrc, /contextIsolation\s*:\s*true/);
  assert.match(mainSrc, /nodeIntegration\s*:\s*false/);
});

test('electron main process supports all expanded Addendum 5 and PSD media extensions and dynamic SemVer', () => {
  for (const ext of ['.tiff', '.tif', '.psd', '.mpg', '.m2ts', '.asf', '.dv', '.gif']) {
    assert.ok(
      mainSrc.includes(`'${ext}'`),
      `Expected main.ts ALLOWED_OPEN_FILE_EXTENSIONS to include "${ext}"`
    );
    const bare = ext.slice(1);
    assert.ok(
      mainSrc.includes(`'${bare}'`),
      `Expected main.ts DEFAULT_MEDIA_EXTENSIONS to include "${bare}"`
    );
  }
  assert.match(mainSrc, /export function buildFileDialogFilters/);
  assert.match(mainSrc, /RJ_APP_VERSION:\s*getAppVersion\(\)/);
  assert.doesNotMatch(mainSrc, /DEFAULT_FALLBACK_VERSION\s*=\s*['"]4\.0\.0/);
});

test('electron bridge logging redacts query tokens, bearer headers, and deduplicates python stdlib stdout', () => {
  const require = createRequire(import.meta.url);
  const builtMainPath = path.join(repoRoot, 'electron', 'dist', 'main.js');
  assert.ok(fs.existsSync(builtMainPath), 'Expected compiled electron/dist/main.js for logging contract test');

  const prevLogsDir = process.env.RJ_LOGS_DIR;
  const tempLogsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rjam_electron_log_'));
  process.env.RJ_LOGS_DIR = tempLogsDir;

  try {
    const mainMod = require(builtMainPath);
    const activeToken = mainMod.getBridgeToken();

    const redacted = mainMod.redactBridgeLogText(
      `127.0.0.1:61634 - "WebSocket /ws/jobs?token=${activeToken}&foo=1" [accepted]\n` +
        'Authorization: Bearer secret-bearer-12345\n' +
        `X-Bridge-Token: ${activeToken}`
    );
    assert.equal(redacted.includes(activeToken), false);
    assert.equal(redacted.includes('secret-bearer-12345'), false);
    assert.match(redacted, /\/ws\/jobs\?token=\[REDACTED\]&foo=1/);
    assert.match(redacted, /Authorization: Bearer \[REDACTED\]/);
    assert.match(redacted, /X-Bridge-Token: \[REDACTED\]/);

    const filterState = { mode: 'normal' };
    const filtered = mainMod.filterBridgeStdoutForDebugLog(
      [
        '2026-12-01 09:26:34,923 [INFO] uvicorn.error: 127.0.0.1:61634 - "WebSocket /ws/jobs?token=[REDACTED]" [accepted]',
        '2026-12-01 09:28:08,489 [ERROR] asyncio: Exception in callback _ProactorBasePipeTransport._call_connection_lost(None)',
        'Traceback (most recent call last):',
        '  File "proactor_events.py", line 165, in _call_connection_lost',
        'ConnectionResetError: [WinError 10054]',
        'Traceback (most recent call last):',
        '  File "bootstrap.py", line 12, in <module>',
        'RuntimeError: Genuine pre-logging crash'
      ].join('\n'),
      filterState
    );
    assert.equal(filtered.includes('uvicorn.error'), false);
    assert.equal(filtered.includes('_ProactorBasePipeTransport'), false);
    assert.match(filtered, /RuntimeError: Genuine pre-logging crash/);

    mainMod.appendDailyDebugLog(
      'bridge:stdout',
      `Startup probe /ws/jobs?token=${activeToken} ready`
    );
    const dayFolder = mainMod.getDailyDateFolder();
    const logContent = fs.readFileSync(path.join(tempLogsDir, dayFolder, 'app_debug.log'), 'utf-8');
    assert.equal(logContent.includes(activeToken), false);
    assert.match(logContent, /\/ws\/jobs\?token=\[REDACTED\]/);
  } finally {
    if (prevLogsDir === undefined) {
      delete process.env.RJ_LOGS_DIR;
    } else {
      process.env.RJ_LOGS_DIR = prevLogsDir;
    }
    fs.rmSync(tempLogsDir, { recursive: true, force: true });
  }
});
