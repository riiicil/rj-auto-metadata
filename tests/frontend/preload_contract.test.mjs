import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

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

test('electron main process supports all expanded Addendum 5 media extensions', () => {
  for (const ext of ['.tiff', '.tif', '.mpg', '.m2ts', '.asf', '.dv', '.gif']) {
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
});
