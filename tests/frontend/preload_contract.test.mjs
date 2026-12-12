import { EventEmitter } from 'node:events';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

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
    'restartBridge',
    'onBridgeStatus',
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

test('Sub-Phase 8.2: Electron IPC sender validation, path/protocol guards, CSP, atomic writes, port exhaustion, and Fuses', async () => {
  const require = createRequire(import.meta.url);
  const builtMainPath = path.join(repoRoot, 'electron', 'dist', 'main.js');
  assert.ok(fs.existsSync(builtMainPath), 'Expected compiled electron/dist/main.js');
  const mainMod = require(builtMainPath);

  // 1. Source-level contracts for all IPC handlers, navigation guards, and Fuses config
  const handleMatches = [...mainSrc.matchAll(/ipcMain\.handle\(\s*'([^']+)'\s*,\s*(?:async\s*)?\(([^)]*)\)\s*=>\s*\{/g)];
  assert.equal(handleMatches.length, 16, `Expected 16 ipcMain.handle registrations, got ${handleMatches.length}`);
  for (const match of handleMatches) {
    const [, channel, params] = match;
    const bodyHead = mainSrc.slice(match.index, match.index + 240);
    assert.ok(
      /\bevent\b/.test(params) && !/\b_event\b/.test(params),
      `IPC handler "${channel}" must accept active event parameter`
    );
    assert.ok(
      bodyHead.includes(`assertTrustedIpcSender(event, '${channel}')`),
      `IPC handler "${channel}" must enforce assertTrustedIpcSender(event, '${channel}')`
    );
  }
  assert.ok(mainSrc.includes("webContents.on('will-attach-webview'"));
  assert.ok(mainSrc.includes("webContents.on('will-redirect'"));
  assert.ok(mainSrc.includes('dynamicAllowedFiles.add(chosen)'));
  assert.ok(mainSrc.includes('dynamicAllowedOpenFiles.add(chosen)'));
  assert.equal(mainSrc.includes('dynamicAllowedRoots.add(path.dirname(chosen))'), false);
  assert.match(mainSrc, /ipcMain\.handle\('read-text-file'[\s\S]*?Array\.from\(dynamicAllowedFiles\)/);
  assert.match(mainSrc, /ipcMain\.handle\('shell:openExternal'[\s\S]*?try\s*\{[\s\S]*?shell\.openExternal/);

  const fusesCfg = electronPkg.build?.electronFuses;
  assert.deepEqual(fusesCfg, {
    runAsNode: false,
    enableCookieEncryption: true,
    enableNodeOptionsEnvironmentVariable: false,
    enableNodeCliInspectArguments: false,
    enableEmbeddedAsarIntegrityValidation: true,
    onlyLoadAppFromAsar: true,
    grantFileProtocolExtraPrivileges: false
  });
  const buildPs1 = fs.readFileSync(path.join(repoRoot, 'scripts', 'build.ps1'), 'utf-8');
  assert.ok(buildPs1.includes('verify_electron_fuses.mjs'));

  // 2. Trusted IPC sender validation
  const expectedWc = { id: 1 };
  const validTopFrame = { url: 'app://rjam/index.html' };
  validTopFrame.top = validTopFrame;
  assert.equal(
    mainMod.isTrustedIpcSender({ sender: expectedWc, senderFrame: validTopFrame }, expectedWc),
    true
  );
  assert.doesNotThrow(() =>
    mainMod.assertTrustedIpcSender({ sender: expectedWc, senderFrame: validTopFrame }, 'test', expectedWc)
  );
  assert.equal(
    mainMod.isTrustedIpcSender({ sender: { id: 2 }, senderFrame: validTopFrame }, expectedWc),
    false
  );
  assert.equal(
    mainMod.isTrustedIpcSender({ sender: expectedWc, senderFrame: null }, expectedWc),
    false
  );
  const subFrame = { url: 'app://rjam/index.html', top: validTopFrame };
  assert.equal(
    mainMod.isTrustedIpcSender({ sender: expectedWc, senderFrame: subFrame }, expectedWc),
    false
  );
  for (const badUrl of [
    'app://evil/index.html',
    'app://rjam.evil.com/index.html',
    'https://example.com/',
    'file:///C:/index.html',
    ''
  ]) {
    const badFrame = { url: badUrl };
    badFrame.top = badFrame;
    assert.equal(
      mainMod.isTrustedIpcSender({ sender: expectedWc, senderFrame: badFrame }, expectedWc),
      false,
      `Expected untrusted sender URL "${badUrl}" to be rejected`
    );
    assert.throws(() =>
      mainMod.assertTrustedIpcSender({ sender: expectedWc, senderFrame: badFrame }, 'test', expectedWc)
    );
  }

  // 3. Port-pinned CSP builder
  const csp8770 = mainMod.buildContentSecurityPolicy(8770);
  assert.ok(csp8770.includes("default-src 'self' app://rjam"));
  assert.ok(csp8770.includes('http://127.0.0.1:8770'));
  assert.ok(csp8770.includes('ws://127.0.0.1:8770'));
  assert.ok(csp8770.includes("media-src 'self' app://rjam data: blob: http://127.0.0.1:8770"));
  assert.ok(csp8770.includes("frame-ancestors 'none'"));
  assert.equal(csp8770.includes('localhost'), false);
  assert.equal(csp8770.includes('127.0.0.1:*'), false);
  assert.equal(/\bapp:(?!\/\/rjam)/.test(csp8770), false);
  assert.ok(mainMod.buildContentSecurityPolicy(0).includes('http://127.0.0.1:8765'));
  assert.ok(mainMod.buildContentSecurityPolicy(70000).includes('http://127.0.0.1:8765'));

  // 4. Exact-file text read, root/UNC rejection, app://rjam realpath + isFile, atomic write, and port exhaustion
  const tempBase = fs.mkdtempSync(path.join(os.tmpdir(), 'rjam_sec82_'));
  const prevLogsDir = process.env.RJ_LOGS_DIR;
  process.env.RJ_LOGS_DIR = path.join(tempBase, 'logs');
  try {
    const textDir = path.join(tempBase, 'text');
    const nestedDir = path.join(textDir, 'nested');
    fs.mkdirSync(nestedDir, { recursive: true });
    const pickedTxt = path.join(textDir, 'keys.txt');
    const siblingTxt = path.join(textDir, 'other.txt');
    const nestedTxt = path.join(nestedDir, 'sub.txt');
    const pickedJson = path.join(textDir, 'keys.json');
    const disallowedEnv = path.join(textDir, 'secret.env');
    const oversizeTxt = path.join(textDir, 'big.txt');
    fs.writeFileSync(pickedTxt, 'sk-test-1234567890', 'utf8');
    fs.writeFileSync(siblingTxt, 'do-not-read', 'utf8');
    fs.writeFileSync(nestedTxt, 'do-not-read-nested', 'utf8');
    fs.writeFileSync(pickedJson, '{"keys":[]}', 'utf8');
    fs.writeFileSync(disallowedEnv, 'SECRET=1', 'utf8');
    fs.writeFileSync(oversizeTxt, 'A'.repeat(512 * 1024 + 10), 'utf8');

    assert.equal(mainMod.readAllowedTextFileSync(pickedTxt, [pickedTxt, pickedJson]), 'sk-test-1234567890');
    assert.equal(mainMod.readAllowedTextFileSync(pickedJson, [pickedTxt, pickedJson]), '{"keys":[]}');
    assert.equal(mainMod.readAllowedTextFileSync(siblingTxt, [pickedTxt]), null);
    assert.equal(mainMod.readAllowedTextFileSync(nestedTxt, [textDir]), null);
    assert.equal(mainMod.readAllowedTextFileSync(disallowedEnv, [disallowedEnv]), null);
    assert.equal(mainMod.readAllowedTextFileSync(oversizeTxt, [oversizeTxt]), null);
    assert.equal(
      mainMod.readAllowedTextFileSync('\\\\server\\share\\keys.txt', ['\\\\server\\share\\keys.txt']),
      null
    );

    const safeInputDir = path.join(tempBase, 'input');
    const safeOutputDir = path.join(tempBase, 'output');
    const safeSourceDir = path.join(tempBase, 'batch');
    fs.mkdirSync(safeInputDir, { recursive: true });
    fs.mkdirSync(safeOutputDir, { recursive: true });
    fs.mkdirSync(safeSourceDir, { recursive: true });
    const safeSourceFile = path.join(safeSourceDir, 'sample.jpg');
    fs.writeFileSync(safeSourceFile, 'stub', 'utf8');

    const extractedRoots = mainMod.extractAllowedJobRoots(
      [
        {
          input_dir: 'C:\\',
          output_dir: '\\\\fileserver\\share\\out',
          source_paths: ['C:\\root_photo.jpg', safeSourceFile]
        }
      ],
      {
        settings: {
          input_dir: safeInputDir,
          output_dir: 'C:/'
        }
      }
    );
    assert.deepEqual(extractedRoots.sort(), [path.resolve(safeInputDir), path.resolve(safeSourceDir)].sort());
    assert.equal(mainMod.isAllowedOpenPath(safeSourceFile, extractedRoots), true);
    assert.equal(mainMod.isAllowedOpenPath('C:\\Windows\\win.ini', ['C:\\']), false);
    assert.equal(mainMod.isAllowedOpenPath('C:\\Windows\\win.ini', ['C:']), false);
    assert.equal(mainMod.isAllowedOpenPath('C:\\Windows\\win.ini', ['C:/']), false);
    assert.equal(
      mainMod.isAllowedOpenPath('\\\\server\\share\\file.jpg', ['\\\\server\\share']),
      false
    );
    assert.equal(
      mainMod.isAllowedOpenPath('//server/share/file.jpg', ['//server/share']),
      false
    );
    assert.equal(
      mainMod.isAllowedOpenPath('\\\\?\\C:\\Windows\\win.ini', ['\\\\?\\C:\\Windows']),
      false
    );

    // app://rjam protocol handler: realpath + isFile + junction escape defense
    const fakeFrontend = path.join(tempBase, 'frontend');
    const stylesDir = path.join(fakeFrontend, 'styles');
    const outsideDir = path.join(tempBase, 'outside');
    fs.mkdirSync(stylesDir, { recursive: true });
    fs.mkdirSync(outsideDir, { recursive: true });
    fs.writeFileSync(path.join(fakeFrontend, 'index.html'), '<html></html>', 'utf8');
    fs.writeFileSync(path.join(stylesDir, 'tokens.css'), ':root{}', 'utf8');
    fs.writeFileSync(path.join(outsideDir, 'secret.txt'), 'secret', 'utf8');
    fs.symlinkSync(outsideDir, path.join(fakeFrontend, 'escape'), process.platform === 'win32' ? 'junction' : 'dir');

    assert.equal(
      mainMod.resolveAppProtocolPath('app://rjam/', fakeFrontend),
      fs.realpathSync(path.join(fakeFrontend, 'index.html'))
    );
    assert.equal(
      mainMod.resolveAppProtocolPath('app://rjam/styles/tokens.css', fakeFrontend),
      fs.realpathSync(path.join(stylesDir, 'tokens.css'))
    );
    assert.equal(mainMod.resolveAppProtocolPath('app://rjam/styles', fakeFrontend), null);
    assert.equal(mainMod.resolveAppProtocolPath('app://rjam/../outside/secret.txt', fakeFrontend), null);
    assert.equal(mainMod.resolveAppProtocolPath('app://rjam/%2e%2e/outside/secret.txt', fakeFrontend), null);
    assert.equal(mainMod.resolveAppProtocolPath('app://evil/index.html', fakeFrontend), null);
    assert.equal(mainMod.resolveAppProtocolPath('app://rjam/escape/secret.txt', fakeFrontend), null);

    // Atomic file write leaves zero temporary files behind
    const atomicTarget = path.join(tempBase, 'safe_storage.bin');
    mainMod.writeFileAtomicallySync(atomicTarget, 'sealed-v1', 0o600);
    mainMod.writeFileAtomicallySync(atomicTarget, 'sealed-v2', 0o600);
    assert.equal(fs.readFileSync(atomicTarget, 'utf8'), 'sealed-v2');
    const tmpLeftovers = fs.readdirSync(tempBase).filter((name) => name.includes('.tmp.'));
    assert.deepEqual(tmpLeftovers, []);

    // Port exhaustion throws instead of returning an occupied port
    const busyServer = net.createServer();
    await new Promise((resolve) => busyServer.listen(0, '127.0.0.1', resolve));
    const occupiedPort = busyServer.address().port;
    try {
      await assert.rejects(
        () => mainMod.pickAvailableBridgePort(occupiedPort, 0),
        /No available loopback bridge port found/
      );
    } finally {
      await new Promise((resolve) => busyServer.close(resolve));
    }

    // Fuse wire verification helper accepts hardened wire and rejects default unhardened wire
    const fuseScriptUrl = pathToFileURL(path.join(repoRoot, 'scripts', 'verify_electron_fuses.mjs')).href;
    const { FUSE_SENTINEL, verifyElectronBinaryFuses } = await import(fuseScriptUrl);
    const fakeAppDir = path.join(tempBase, 'app-dist');
    fs.mkdirSync(path.join(fakeAppDir, 'resources'), { recursive: true });
    fs.writeFileSync(path.join(fakeAppDir, 'resources', 'app.asar'), 'asar-stub', 'utf8');

    const hardenedExe = path.join(fakeAppDir, 'Hardened.exe');
    const hardenedWire = Buffer.concat([
      Buffer.from('MZ...', 'ascii'),
      Buffer.from(FUSE_SENTINEL, 'ascii'),
      Buffer.from([1, 9, 48, 49, 48, 48, 49, 49, 48, 48, 49])
    ]);
    fs.writeFileSync(hardenedExe, hardenedWire);
    assert.equal(verifyElectronBinaryFuses(hardenedExe).ok, true);

    const unhardenedExe = path.join(fakeAppDir, 'Unhardened.exe');
    const defaultWire = Buffer.concat([
      Buffer.from('MZ...', 'ascii'),
      Buffer.from(FUSE_SENTINEL, 'ascii'),
      Buffer.from([1, 9, 49, 48, 49, 49, 48, 48, 48, 49, 49])
    ]);
    fs.writeFileSync(unhardenedExe, defaultWire);
    const badReport = verifyElectronBinaryFuses(unhardenedExe);
    assert.equal(badReport.ok, false);
    assert.ok(badReport.errors.some((msg) => msg.includes('RunAsNode')));
    assert.ok(badReport.errors.some((msg) => msg.includes('OnlyLoadAppFromAsar')));
  } finally {
    if (prevLogsDir === undefined) {
      delete process.env.RJ_LOGS_DIR;
    } else {
      process.env.RJ_LOGS_DIR = prevLogsDir;
    }
    fs.rmSync(tempBase, { recursive: true, force: true });
  }
});

test('Sub-Phase 8.3: unified userData DPAPI migration, taskkill fallback, lifecycle guards, and bridge restart budget', async () => {
  const require = createRequire(import.meta.url);
  const builtMainPath = path.join(repoRoot, 'electron', 'dist', 'main.js');
  assert.ok(fs.existsSync(builtMainPath), 'Expected compiled electron/dist/main.js');
  const mainMod = require(builtMainPath);

  // 1. Source-level lifecycle, userData-before-lock, timeout cleanup, global errors, and push status guards
  const setUserDataIdx = mainSrc.indexOf("app.setPath('userData'");
  const lockIdx = mainSrc.indexOf('app.requestSingleInstanceLock()');
  assert.ok(setUserDataIdx !== -1 && lockIdx !== -1 && setUserDataIdx < lockIdx, 'app.setPath(userData) must run before requestSingleInstanceLock()');
  assert.match(mainSrc, /app\.on\('second-instance'[\s\S]*?!startupComplete/);
  assert.match(mainSrc, /app\.on\('activate'[\s\S]*?shouldHandleWindowActivation/);
  assert.match(mainSrc, /waitForBridgeHealth\(bridgeProcess\)[\s\S]*?stopManagedFastApiBridge\(bridgeProcess\)/);
  assert.ok(mainSrc.includes("process.on('uncaughtException'"));
  assert.ok(mainSrc.includes("process.on('unhandledRejection'"));
  assert.ok(preloadSrc.includes("ipcRenderer.on('bridge:status'"));
  assert.ok(preloadSrc.includes("ipcRenderer.invoke('bridge:restart')"));

  // 2. Unified userData and sessionData directory across dev and packaged builds
  assert.equal(mainMod.getElectronSessionDataDir(false), mainMod.getElectronUserDataDir());
  assert.equal(mainMod.getElectronSessionDataDir(true), mainMod.getElectronUserDataDir());
  assert.equal(
    mainMod.getElectronUserDataDir(),
    path.join(mainMod.getAppDataRoot(), 'electron-session')
  );

  const tempBase = fs.mkdtempSync(path.join(os.tmpdir(), 'rjam_sec83_'));
  try {
    // 2a. Migrates electron-session-dev/Local State into unified electron-session when missing
    const appDataDevFirst = path.join(tempBase, 'appdata-dev-first');
    const devSessionDir = path.join(appDataDevFirst, 'electron-session-dev');
    fs.mkdirSync(devSessionDir, { recursive: true });
    const devLocalStatePath = path.join(devSessionDir, 'Local State');
    const devLocalStateJson = JSON.stringify({ os_crypt: { encrypted_key: 'RFBBUEkxMjM=' } });
    fs.writeFileSync(devLocalStatePath, devLocalStateJson, 'utf8');

    const resDevMigrate = mainMod.prepareUnifiedElectronUserDataDir({
      appDataRoot: appDataDevFirst,
      roamingAppData: path.join(tempBase, 'roaming-empty'),
      hasCustomAppDataDir: true
    });
    const unifiedTarget = path.join(appDataDevFirst, 'electron-session', 'Local State');
    assert.equal(resDevMigrate.migratedLocalStateFrom, devLocalStatePath);
    assert.equal(fs.readFileSync(unifiedTarget, 'utf8'), devLocalStateJson);

    // 2b. Never overwrites existing electron-session/Local State
    fs.writeFileSync(devLocalStatePath, JSON.stringify({ os_crypt: { encrypted_key: 'OTHER' } }), 'utf8');
    const resNoOverwrite = mainMod.prepareUnifiedElectronUserDataDir({
      appDataRoot: appDataDevFirst,
      roamingAppData: path.join(tempBase, 'roaming-empty'),
      hasCustomAppDataDir: false
    });
    assert.equal(resNoOverwrite.migratedLocalStateFrom, null);
    assert.equal(fs.readFileSync(unifiedTarget, 'utf8'), devLocalStateJson);

    // 2c. Migrates roaming Local State only when !hasCustomAppDataDir and safe_storage.bin exists
    const appDataRoamingMigrate = path.join(tempBase, 'appdata-roaming');
    fs.mkdirSync(appDataRoamingMigrate, { recursive: true });
    fs.writeFileSync(path.join(appDataRoamingMigrate, 'safe_storage.bin'), 'sealed', 'utf8');
    const roamingBase = path.join(tempBase, 'roaming');
    const roamingPkgDir = path.join(roamingBase, '@rj-auto-metadata', 'electron');
    fs.mkdirSync(roamingPkgDir, { recursive: true });
    const roamingLocalStatePath = path.join(roamingPkgDir, 'Local State');
    const roamingJson = JSON.stringify({ os_crypt: { encrypted_key: 'Uk9BTUlORzE=' } });
    fs.writeFileSync(roamingLocalStatePath, roamingJson, 'utf8');

    const resCustomSkip = mainMod.prepareUnifiedElectronUserDataDir({
      appDataRoot: appDataRoamingMigrate,
      roamingAppData: roamingBase,
      hasCustomAppDataDir: true
    });
    assert.equal(resCustomSkip.migratedLocalStateFrom, null);
    assert.equal(
      fs.existsSync(path.join(appDataRoamingMigrate, 'electron-session', 'Local State')),
      false
    );

    // Invalid JSON in dev Local State is ignored cleanly in favor of valid roaming Local State
    const invalidDevDir = path.join(appDataRoamingMigrate, 'electron-session-dev');
    fs.mkdirSync(invalidDevDir, { recursive: true });
    fs.writeFileSync(path.join(invalidDevDir, 'Local State'), '{broken', 'utf8');

    const resRoamingMigrate = mainMod.prepareUnifiedElectronUserDataDir({
      appDataRoot: appDataRoamingMigrate,
      roamingAppData: roamingBase,
      hasCustomAppDataDir: false
    });
    assert.equal(resRoamingMigrate.migratedLocalStateFrom, roamingLocalStatePath);
    assert.equal(
      fs.readFileSync(path.join(appDataRoamingMigrate, 'electron-session', 'Local State'), 'utf8'),
      roamingJson
    );
  } finally {
    fs.rmSync(tempBase, { recursive: true, force: true });
  }

  // 3. stopManagedFastApiBridge falls back to proc.kill() on spawnSync error OR non-zero status
  for (const outcome of [
    { error: new Error('ENOENT'), status: null, expectKill: 1 },
    { error: undefined, status: 128, expectKill: 1 },
    { error: undefined, status: 0, expectKill: 0 }
  ]) {
    let killCount = 0;
    const child = new EventEmitter();
    child.pid = 55111;
    child.killed = false;
    child.exitCode = null;
    child.signalCode = null;
    child.kill = () => {
      killCount += 1;
      return true;
    };
    mainMod.stopManagedFastApiBridge(child, 'win32', () => outcome);
    assert.equal(killCount, outcome.expectKill);
  }

  // 4. Lifecycle activation gate requires startupComplete && !isQuitting
  assert.equal(mainMod.shouldHandleWindowActivation({ startupComplete: true, isQuitting: false }), true);
  assert.equal(mainMod.shouldHandleWindowActivation({ startupComplete: false, isQuitting: false }), false);
  assert.equal(mainMod.shouldHandleWindowActivation({ startupComplete: true, isQuitting: true }), false);
  assert.equal(mainMod.shouldHandleWindowActivation({ startupComplete: false, isQuitting: true }), false);

  // 5. Bounded bridge auto-restart budget (max 3 restarts in 60s with backoff, resets after window)
  const t0 = 1_000_000;
  const d1 = mainMod.evaluateBridgeAutoRestartBudget([], t0);
  assert.equal(d1.allowed, true);
  assert.equal(d1.attempt, 1);
  assert.equal(d1.delayMs, 750);

  const d2 = mainMod.evaluateBridgeAutoRestartBudget(d1.recentTimestamps, t0 + 5_000);
  assert.equal(d2.allowed, true);
  assert.equal(d2.attempt, 2);
  assert.equal(d2.delayMs, 2_000);

  const d3 = mainMod.evaluateBridgeAutoRestartBudget(d2.recentTimestamps, t0 + 10_000);
  assert.equal(d3.allowed, true);
  assert.equal(d3.attempt, 3);
  assert.equal(d3.delayMs, 5_000);

  const d4 = mainMod.evaluateBridgeAutoRestartBudget(d3.recentTimestamps, t0 + 20_000);
  assert.equal(d4.allowed, false);
  assert.equal(d4.recentTimestamps.length, 3);

  const dAfterWindow = mainMod.evaluateBridgeAutoRestartBudget(d3.recentTimestamps, t0 + 60_001);
  assert.equal(dAfterWindow.allowed, true);
  assert.equal(dAfterWindow.attempt, 3);

  const dAfterAllExpired = mainMod.evaluateBridgeAutoRestartBudget(d3.recentTimestamps, t0 + 70_001);
  assert.equal(dAfterAllExpired.allowed, true);
  assert.equal(dAfterAllExpired.attempt, 1);
  assert.equal(dAfterAllExpired.delayMs, 750);
});
