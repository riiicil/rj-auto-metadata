import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const repoRoot = path.resolve(import.meta.dirname, '..', '..');
const mainModule = require(path.join(repoRoot, 'electron', 'dist', 'main.js'));

const preloadTs = fs.readFileSync(path.join(repoRoot, 'electron', 'src', 'preload.ts'), 'utf-8');
const mainTs = fs.readFileSync(path.join(repoRoot, 'electron', 'src', 'main.ts'), 'utf-8');

test('preload.ts exposes flat window.rjMeta API with matching ipcMain.handle registrations in main.ts', () => {
  const invokeMatches = [...preloadTs.matchAll(/ipcRenderer\.invoke\(\s*'([^']+)'/g)].map((m) => m[1]);
  assert.ok(invokeMatches.length >= 16);

  for (const channel of new Set(invokeMatches)) {
    assert.ok(
      mainTs.includes(`ipcMain.handle('${channel}'`),
      `Missing ipcMain.handle('${channel}') in electron/src/main.ts`
    );
  }

  for (const apiProp of [
    'bridgeUrl',
    'getBridgeToken',
    'getVersion',
    'getPlatform',
    'windowControls',
    'safeStorage',
    'selectFolder',
    'selectFile',
    'readTextFile',
    'openPath',
    'showItemInFolder',
    'openExternal',
    'readImageDataUrl'
  ]) {
    assert.ok(preloadTs.includes(apiProp), `preload.ts missing rjMeta.${apiProp}`);
  }
  assert.match(preloadTs, /contextBridge\.exposeInMainWorld\(\s*'rjMeta'/);
});

test('Electron path-traversal jail, URL whitelist, open-path allowlist, CSP, and safeStorage behave safely', () => {
  const frontendRoot = mainModule.getFrontendRootDir();
  const safeHtml = mainModule.resolveAppProtocolPath('app://rjam/index.html#workspace', frontendRoot);
  assert.ok(safeHtml && safeHtml.endsWith(path.join('frontend', 'index.html')));

  assert.equal(mainModule.resolveAppProtocolPath('app://rjam/../package.json', frontendRoot), null);
  assert.equal(mainModule.resolveAppProtocolPath('app://other/index.html', frontendRoot), null);

  assert.equal(mainModule.isAllowedExternalUrl('https://github.com/riiicil/rj-auto-metadata'), true);
  assert.equal(mainModule.isAllowedExternalUrl('http://127.0.0.1:8765'), true);
  assert.equal(mainModule.isAllowedExternalUrl('file:///C:/Windows/win.ini'), false);
  assert.equal(mainModule.isAllowedExternalUrl('javascript:alert(1)'), false);

  const csp = mainModule.buildContentSecurityPolicy();
  assert.match(csp, /default-src 'self' app:/);
  assert.match(csp, /object-src 'none'/);
  assert.match(csp, /frame-ancestors 'none'/);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rjam-preload-test-'));
  try {
    const insideTxt = path.join(tmpDir, 'keys.txt');
    const outsideTxt = path.join(os.tmpdir(), 'outside.txt');
    fs.writeFileSync(insideTxt, 'key-one\n', 'utf-8');
    fs.writeFileSync(outsideTxt, 'should-not-read', 'utf-8');

    assert.equal(mainModule.isAllowedOpenPath(insideTxt, [tmpDir]), true);
    assert.equal(mainModule.isAllowedOpenPath(outsideTxt, [tmpDir]), false);
    assert.equal(mainModule.readAllowedTextFileSync(insideTxt, [tmpDir]), 'key-one\n');
    assert.equal(mainModule.readAllowedTextFileSync(outsideTxt, [tmpDir]), null);

    fs.unlinkSync(outsideTxt);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  const fakeStorage = {
    isEncryptionAvailable: () => true,
    encryptString: (plain) => Buffer.from(`sealed:${plain}`, 'utf-8'),
    decryptString: (buf) => buf.toString('utf-8').replace(/^sealed:/, '')
  };
  const cipher = mainModule.encryptSecretWithSafeStorage('api-secret-999', fakeStorage);
  assert.ok(cipher.startsWith('enc:v1:'));
  assert.equal(mainModule.decryptSecretWithSafeStorage(cipher, fakeStorage), 'api-secret-999');
});

test('stopManagedFastApiBridge kills child process tree via taskkill /T /F on Windows', () => {
  const calls = [];
  mainModule.stopManagedFastApiBridge(
    { pid: 43210, killed: false, kill: () => {} },
    'win32',
    (cmd, args) => {
      calls.push({ cmd, args });
      return { status: 0 };
    }
  );
  assert.equal(calls.length, 1);
  assert.equal(calls[0].cmd, 'taskkill');
  assert.deepEqual(calls[0].args, ['/pid', '43210', '/T', '/F']);
});
