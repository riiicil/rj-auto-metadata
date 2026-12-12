import { EventEmitter } from 'node:events';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createRequire } from 'node:module';

const repoRoot = path.resolve(import.meta.dirname, '..', '..');
const preloadPath = path.join(repoRoot, 'electron', 'src', 'preload.ts');
const mainPath = path.join(repoRoot, 'electron', 'src', 'main.ts');
const electronPkgPath = path.join(repoRoot, 'electron', 'package.json');
const preloadSrc = fs.readFileSync(preloadPath, 'utf-8');
const mainSrc = fs.readFileSync(mainPath, 'utf-8');
const electronPkg = JSON.parse(fs.readFileSync(electronPkgPath, 'utf-8'));

test('electron preload contract exposes hardened bridge, multi-source pickers, and webUtils file path APIs', () => {
  assert.match(preloadSrc, /contextBridge\.exposeInMainWorld\('rjMeta'/);
  assert.match(preloadSrc, /webUtils/);
  assert.match(preloadSrc, /webUtils\.getPathForFile/);

  const expectedPreloadMembers = [
    'bridgeUrl',
    'getBridgeToken',
    'getVersion',
    'getPlatform',
    'getSafeStorageStatus',
    'selectFolder',
    'selectFolders',
    'selectFile',
    'selectFiles',
    'getPathForFile',
    'readTextFile',
    'openPath',
    'showItemInFolder',
    'openExternal',
    'windowControls'
  ];

  for (const name of expectedPreloadMembers) {
    assert.ok(
      preloadSrc.includes(name),
      `Expected preload.ts window.rjMeta contract to expose "${name}"`
    );
  }

  for (const removedMember of ['safeStorage', 'encryptSecret', 'decryptSecret', 'readImageDataUrl']) {
    assert.equal(
      preloadSrc.includes(removedMember),
      false,
      `Removed privileged preload member "${removedMember}" must not be exposed`
    );
  }

  assert.doesNotMatch(preloadSrc, /nodeIntegration\s*:\s*true/);
  assert.doesNotMatch(preloadSrc, /contextIsolation\s*:\s*false/);
  assert.doesNotMatch(preloadSrc, /exposeInMainWorld\(['"]ipcRenderer['"]/);
});

test('electron package pins supported non-EOL runtime and main process removes unused privileged IPC', () => {
  const rawElectronRange = String(electronPkg?.devDependencies?.electron || '').trim();
  const majorMatch = rawElectronRange.match(/(\d+)/);
  assert.ok(majorMatch, `Expected numeric Electron version range, got "${rawElectronRange}"`);
  const electronMajor = Number(majorMatch[1]);
  assert.ok(electronMajor >= 42, `Expected supported Electron major >= 42, got ${electronMajor}`);

  const invokeMatches = [...preloadSrc.matchAll(/ipcRenderer\.invoke\('([^']+)'/g)].map((m) => m[1]);
  assert.ok(invokeMatches.length >= 10, 'Expected preload.ts to invoke desktop IPC handlers');

  for (const channel of new Set(invokeMatches)) {
    assert.ok(
      mainSrc.includes(`'${channel}'`),
      `Expected main.ts to register ipcMain handler for "${channel}"`
    );
  }

  for (const removedChannel of [
    'safe-storage:is-available',
    'safe-storage:encrypt',
    'safe-storage:decrypt',
    'read-image-data-url'
  ]) {
    assert.equal(
      mainSrc.includes(`'${removedChannel}'`),
      false,
      `Removed privileged IPC handler "${removedChannel}" must not remain in main.ts`
    );
  }

  assert.ok(mainSrc.includes("ipcMain.handle('select-files'"));
  assert.ok(mainSrc.includes("ipcMain.handle('select-folders'"));
  assert.ok(mainSrc.includes("ipcMain.handle('app:getSafeStorageStatus'"));
  assert.match(mainSrc, /sandbox\s*:\s*true/);
  assert.match(mainSrc, /contextIsolation\s*:\s*true/);
  assert.match(mainSrc, /nodeIntegration\s*:\s*false/);
  assert.match(mainSrc, /isAsyncEncryptionAvailable/);
  assert.match(mainSrc, /encryptStringAsync/);
  assert.match(mainSrc, /decryptStringAsync/);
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

test('electron bridge shutdown budget waits cleanly before taskkill fallback and unifies/migrates safeStorage key', async () => {
  const require = createRequire(import.meta.url);
  const builtMainPath = path.join(repoRoot, 'electron', 'dist', 'main.js');
  assert.ok(fs.existsSync(builtMainPath), 'Expected compiled electron/dist/main.js for shutdown/secret test');

  const mainMod = require(builtMainPath);
  assert.ok(
    mainMod.BRIDGE_SHUTDOWN_TIMEOUT_MS >= 9000,
    `Expected BRIDGE_SHUTDOWN_TIMEOUT_MS >= 9000, got ${mainMod.BRIDGE_SHUTDOWN_TIMEOUT_MS}`
  );

  // 1. Clean exit within cleanExitWaitMs skips forced taskkill
  let cleanKills = 0;
  const cleanChild = new EventEmitter();
  cleanChild.pid = 42421;
  cleanChild.killed = false;
  cleanChild.exitCode = null;
  cleanChild.signalCode = null;
  cleanChild.kill = () => {
    cleanKills += 1;
    return true;
  };
  setTimeout(() => {
    cleanChild.exitCode = 0;
    cleanChild.emit('exit', 0, null);
  }, 15);
  await mainMod.shutdownAndStopManagedBridge({
    procOverride: cleanChild,
    fetchImpl: async () => new Response(JSON.stringify({ status: 'shutting_down' }), { status: 200 }),
    cleanExitWaitMs: 250,
    platformOverride: 'win32',
    spawnSyncImpl: () => {
      cleanKills += 1;
      return { status: 0 };
    }
  });
  assert.equal(cleanKills, 0);

  // 2. Hung process falls back to taskkill /pid <pid> /T /F after cleanExitWaitMs expires
  const taskkillCalls = [];
  const stuckChild = new EventEmitter();
  stuckChild.pid = 42422;
  stuckChild.killed = false;
  stuckChild.exitCode = null;
  stuckChild.signalCode = null;
  stuckChild.kill = () => true;
  await mainMod.shutdownAndStopManagedBridge({
    procOverride: stuckChild,
    fetchImpl: async () => new Response(JSON.stringify({ status: 'shutting_down' }), { status: 200 }),
    cleanExitWaitMs: 20,
    platformOverride: 'win32',
    spawnSyncImpl: (cmd, args) => {
      taskkillCalls.push({ cmd, args });
      return { status: 0 };
    }
  });
  assert.equal(taskkillCalls.length, 1);
  assert.equal(taskkillCalls[0].cmd, 'taskkill');
  assert.deepEqual(taskkillCalls[0].args, ['/pid', '42422', '/T', '/F']);

  // 3. Shared master key path across dev/packaged and safeStorage status / migration / rotation
  const prevAppDataDir = process.env.RJ_APP_DATA_DIR;
  const prevLogsDir = process.env.RJ_LOGS_DIR;
  const prevSafeKey = process.env.RJ_SAFE_STORAGE_KEY;
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'rjam_safe_key_'));
  process.env.RJ_APP_DATA_DIR = tempRoot;
  process.env.RJ_LOGS_DIR = path.join(tempRoot, 'logs');
  delete process.env.RJ_SAFE_STORAGE_KEY;

  try {
    assert.equal(mainMod.getSafeStorageMasterKeyPath(false), mainMod.getSafeStorageMasterKeyPath(true));
    assert.equal(path.basename(mainMod.getSafeStorageMasterKeyPath(false)), 'safe_storage.bin');

    const unavailRes = await mainMod.resolveSafeStorageKeyWithStatus({
      isAsyncEncryptionAvailable: async () => false,
      encryptStringAsync: async () => Buffer.alloc(0),
      decryptStringAsync: async () => ({ result: '', shouldReEncrypt: false })
    });
    assert.equal(unavailRes.key, '');
    assert.equal(unavailRes.status.available, false);
    assert.equal(unavailRes.status.reason, 'os_encryption_unavailable');
    assert.equal(fs.existsSync(mainMod.getSafeStorageMasterKeyPath()), false);

    let forceShouldReEncrypt = false;
    let encryptAsyncCalls = 0;
    const mockSafeStorageAsync = {
      isAsyncEncryptionAvailable: async () => true,
      encryptStringAsync: async (plain) => {
        encryptAsyncCalls += 1;
        return Buffer.from(`sealed:${plain}`, 'utf8');
      },
      decryptStringAsync: async (buf) => {
        const text = buf.toString('utf8');
        if (!text.startsWith('sealed:')) {
          throw new Error('DPAPI decrypt mismatch');
        }
        return {
          result: text.slice('sealed:'.length),
          shouldReEncrypt: forceShouldReEncrypt
        };
      }
    };

    // Legacy safe_storage-dev.bin migrates cleanly into safe_storage.bin without losing the key
    const legacyDevPath = mainMod.getLegacyDevSafeStorageMasterKeyPath();
    fs.writeFileSync(
      legacyDevPath,
      (await mockSafeStorageAsync.encryptStringAsync('legacy-dev-master-key-hex')).toString('base64'),
      'utf8'
    );
    const migrated = await mainMod.resolveSafeStorageKeyWithStatus(mockSafeStorageAsync);
    assert.equal(migrated.key, 'legacy-dev-master-key-hex');
    assert.equal(migrated.status.available, true);
    assert.equal(migrated.status.migratedFromDevKey, true);
    assert.equal(migrated.status.keyReset, false);
    assert.equal(migrated.status.reason, 'migrated_legacy_dev_key');
    assert.equal(fs.existsSync(mainMod.getSafeStorageMasterKeyPath()), true);

    // Subsequent resolution reads shared safe_storage.bin cleanly via async API
    const reloaded = await mainMod.resolveSafeStorageKeyWithStatus(mockSafeStorageAsync);
    assert.equal(reloaded.key, 'legacy-dev-master-key-hex');
    assert.equal(reloaded.status.migratedFromDevKey, false);
    assert.equal(reloaded.status.keyReset, false);
    assert.equal(reloaded.status.reason, 'ok');

    // shouldReEncrypt=true triggers best-effort async re-encryption on disk
    const callsBeforeReEncrypt = encryptAsyncCalls;
    forceShouldReEncrypt = true;
    const reEncrypted = await mainMod.resolveSafeStorageKeyWithStatus(mockSafeStorageAsync);
    assert.equal(reEncrypted.key, 'legacy-dev-master-key-hex');
    assert.equal(encryptAsyncCalls, callsBeforeReEncrypt + 1);
    forceShouldReEncrypt = false;

    // Sync-only mock fallback continues to resolve for compatibility
    const syncFallback = await mainMod.resolveSafeStorageKeyWithStatus({
      isEncryptionAvailable: () => true,
      encryptString: (plain) => Buffer.from(`sealed:${plain}`, 'utf8'),
      decryptString: (buf) => buf.toString('utf8').replace(/^sealed:/, '')
    });
    assert.equal(syncFallback.key, 'legacy-dev-master-key-hex');
    assert.equal(syncFallback.status.reason, 'ok');

    // Active master key is scrubbed from bridge debug log text
    const redactedActive = mainMod.redactBridgeLogText(`key=${reloaded.key}`);
    assert.equal(redactedActive.includes(reloaded.key), false);

    // Corrupt safe_storage.bin triggers backup, key rotation, and surfaces keyReset=true
    fs.writeFileSync(mainMod.getSafeStorageMasterKeyPath(), Buffer.from('corrupt-blob').toString('base64'), 'utf8');
    const rotated = await mainMod.resolveSafeStorageKeyWithStatus(mockSafeStorageAsync);
    assert.notEqual(rotated.key, '');
    assert.notEqual(rotated.key, 'legacy-dev-master-key-hex');
    assert.equal(rotated.status.available, true);
    assert.equal(rotated.status.keyReset, true);
    assert.equal(rotated.status.reason, 'decrypt_mismatch');
    assert.deepEqual(mainMod.getSafeStorageStatus(), rotated.status);
    const backups = fs.readdirSync(tempRoot).filter((f) => f.startsWith('safe_storage.bin.bak.'));
    assert.equal(backups.length, 1);

    // Sub-Phase 6.7: getToolsDir consolidates under getAppDataRoot()/tools and honors RJ_TOOLS_DIR
    const prevToolsDir = process.env.RJ_TOOLS_DIR;
    try {
      delete process.env.RJ_TOOLS_DIR;
      assert.equal(mainMod.getToolsDir(), path.join(mainMod.getAppDataRoot(), 'tools'));
      const customTools = path.join(tempRoot, 'custom-tools-override');
      process.env.RJ_TOOLS_DIR = customTools;
      assert.equal(mainMod.getToolsDir(), path.resolve(customTools));
    } finally {
      if (prevToolsDir === undefined) {
        delete process.env.RJ_TOOLS_DIR;
      } else {
        process.env.RJ_TOOLS_DIR = prevToolsDir;
      }
    }
  } finally {
    if (prevAppDataDir === undefined) {
      delete process.env.RJ_APP_DATA_DIR;
    } else {
      process.env.RJ_APP_DATA_DIR = prevAppDataDir;
    }
    if (prevLogsDir === undefined) {
      delete process.env.RJ_LOGS_DIR;
    } else {
      process.env.RJ_LOGS_DIR = prevLogsDir;
    }
    if (prevSafeKey === undefined) {
      delete process.env.RJ_SAFE_STORAGE_KEY;
    } else {
      process.env.RJ_SAFE_STORAGE_KEY = prevSafeKey;
    }
    fs.rmSync(tempRoot, { recursive: true, force: true });
  }
});

test('Sub-Phase 7.3: Electron main honors loopback RJ_BRIDGE_PORT / RJ_META_BRIDGE_URL and syncs /health safe_storage_ok', async () => {
  const require = createRequire(import.meta.url);
  const mainMod = require(path.join(repoRoot, 'electron', 'dist', 'main.js'));

  // Port parsing honors RJ_BRIDGE_PORT, falls back to loopback RJ_META_BRIDGE_URL, rejects non-loopback/invalid
  assert.equal(mainMod.parseConfiguredBridgePort({ RJ_BRIDGE_PORT: '8770' }), 8770);
  assert.equal(
    mainMod.parseConfiguredBridgePort({ RJ_META_BRIDGE_URL: 'http://127.0.0.1:8772' }),
    8772
  );
  assert.equal(
    mainMod.parseConfiguredBridgePort({ RJ_META_BRIDGE_URL: 'http://localhost:8773' }),
    8773
  );
  assert.equal(
    mainMod.parseConfiguredBridgePort({
      RJ_BRIDGE_PORT: '8775',
      RJ_META_BRIDGE_URL: 'http://127.0.0.1:8772'
    }),
    8775
  );
  assert.equal(
    mainMod.parseConfiguredBridgePort({ RJ_META_BRIDGE_URL: 'https://evil.example:9999' }),
    mainMod.BRIDGE_PORT
  );
  assert.equal(
    mainMod.parseConfiguredBridgePort({ RJ_META_BRIDGE_URL: 'http://192.168.1.50:8770' }),
    mainMod.BRIDGE_PORT
  );
  assert.equal(mainMod.parseConfiguredBridgePort({ RJ_BRIDGE_PORT: '0' }), mainMod.BRIDGE_PORT);
  assert.equal(mainMod.parseConfiguredBridgePort({ RJ_BRIDGE_PORT: '70000' }), mainMod.BRIDGE_PORT);
  assert.equal(mainMod.parseConfiguredBridgePort({ RJ_BRIDGE_PORT: 'abc' }), mainMod.BRIDGE_PORT);

  // probeBridgeHealth reads safe_storage_ok from /health and buildExternalBridgeSafeStorageStatus syncs accurately
  const mockFetchUnavailable = async (url) => {
    if (String(url).endsWith('/health')) {
      return {
        ok: true,
        async json() {
          return { status: 'ok', app_name: mainMod.EXPECTED_APP_NAME, safe_storage_ok: false };
        }
      };
    }
    return { ok: true, async json() { return {}; } };
  };
  const probeFalse = await mainMod.probeBridgeHealth(mockFetchUnavailable, 'test-token');
  assert.deepEqual(probeFalse, { ok: true, safeStorageOk: false });
  const statusFalse = mainMod.buildExternalBridgeSafeStorageStatus(probeFalse.safeStorageOk, '');
  assert.equal(statusFalse.available, false);
  assert.equal(statusFalse.reason, 'external_bridge_safe_storage_unavailable');

  const mockFetchAvailable = async (url) => {
    if (String(url).endsWith('/health')) {
      return {
        ok: true,
        async json() {
          return { status: 'ok', app_name: mainMod.EXPECTED_APP_NAME, safe_storage_ok: true };
        }
      };
    }
    return { ok: true, async json() { return {}; } };
  };
  const probeTrue = await mainMod.probeBridgeHealth(mockFetchAvailable, 'test-token');
  assert.deepEqual(probeTrue, { ok: true, safeStorageOk: true });
  const statusTrue = mainMod.buildExternalBridgeSafeStorageStatus(probeTrue.safeStorageOk, '');
  assert.equal(statusTrue.available, true);
  assert.equal(statusTrue.reason, 'external_bridge');
});
