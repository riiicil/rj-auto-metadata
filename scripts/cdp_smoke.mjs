import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

// Valid 1x1 RGB PNG sample for folder-staging verification
const SAMPLE_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC';

function parseArgs(argv) {
  let mode = 'dev';
  let timeoutMs = 45_000;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--mode' && argv[i + 1]) {
      mode = String(argv[++i]).trim().toLowerCase();
    } else if (arg.startsWith('--mode=')) {
      mode = arg.slice('--mode='.length).trim().toLowerCase();
    } else if (arg === '--timeout' && argv[i + 1]) {
      timeoutMs = Math.max(10_000, Number.parseInt(argv[++i], 10) || 45_000);
    } else if (arg.startsWith('--timeout=')) {
      timeoutMs = Math.max(10_000, Number.parseInt(arg.slice('--timeout='.length), 10) || 45_000);
    }
  }
  if (mode !== 'dev' && mode !== 'dist') {
    throw new Error(`Unsupported --mode '${mode}'. Expected 'dev' or 'dist'.`);
  }
  return { mode, timeoutMs };
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      server.close(() => {
        if (port > 0) {
          resolve(port);
        } else {
          reject(new Error('Failed to allocate ephemeral port.'));
        }
      });
    });
  });
}

async function createCdpClient(wsUrl) {
  const ws = new WebSocket(wsUrl);
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Timed out connecting CDP WebSocket: ${wsUrl}`)), 10_000);
    ws.addEventListener('open', () => {
      clearTimeout(timer);
      resolve();
    });
    ws.addEventListener('error', (evt) => {
      clearTimeout(timer);
      reject(new Error(`CDP WebSocket error: ${evt?.message || 'connection failed'}`));
    });
  });

  let nextId = 1;
  const pending = new Map();
  const listeners = new Set();

  ws.addEventListener('message', (evt) => {
    let msg;
    try {
      msg = JSON.parse(String(evt.data));
    } catch {
      return;
    }
    if (typeof msg.id === 'number') {
      const entry = pending.get(msg.id);
      if (entry) {
        pending.delete(msg.id);
        if (msg.error) {
          entry.reject(new Error(`CDP ${entry.method}: ${msg.error.message || JSON.stringify(msg.error)}`));
        } else {
          entry.resolve(msg.result || {});
        }
      }
      return;
    }
    for (const cb of listeners) {
      cb(msg);
    }
  });

  ws.addEventListener('close', () => {
    for (const entry of pending.values()) {
      entry.reject(new Error(`CDP connection closed while awaiting ${entry.method}`));
    }
    pending.clear();
  });

  function send(method, params = {}, timeoutMs = 10_000) {
    const id = nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (pending.has(id)) {
          pending.delete(id);
          reject(new Error(`CDP call timed out (${timeoutMs}ms): ${method}`));
        }
      }, timeoutMs);
      pending.set(id, {
        method,
        resolve: (res) => {
          clearTimeout(timer);
          resolve(res);
        },
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        }
      });
      ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async function evaluate(expression) {
    const res = await send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true
    });
    if (res.exceptionDetails) {
      const msg =
        res.exceptionDetails.exception?.description ||
        res.exceptionDetails.text ||
        'Renderer evaluation exception';
      throw new Error(msg);
    }
    return res.result?.value;
  }

  function onEvent(cb) {
    listeners.add(cb);
    return () => listeners.delete(cb);
  }

  function close() {
    if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
      ws.close();
    }
  }

  return { send, evaluate, onEvent, close };
}

async function waitForAppPageTarget(cdpPort, childProc, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  const listUrl = `http://127.0.0.1:${cdpPort}/json/list`;
  while (Date.now() < deadline) {
    if (childProc.exitCode !== null) {
      throw new Error(`Electron exited prematurely with code ${childProc.exitCode} before CDP attached.`);
    }
    try {
      const resp = await fetch(listUrl);
      if (resp.ok) {
        const targets = await resp.json();
        const pageTarget = Array.isArray(targets)
          ? targets.find(
              (t) =>
                t?.type === 'page' &&
                typeof t?.url === 'string' &&
                t.url.startsWith('app://rjam/') &&
                typeof t?.webSocketDebuggerUrl === 'string'
            )
          : null;
        if (pageTarget) {
          return pageTarget;
        }
      }
    } catch {
      // Electron CDP listener not yet bound
    }
    await delay(250);
  }
  throw new Error(`Timed out waiting for app://rjam/ CDP target on port ${cdpPort}.`);
}

async function waitForCondition(fn, timeoutMs, label) {
  const deadline = Date.now() + timeoutMs;
  let lastError = null;
  while (Date.now() < deadline) {
    try {
      const val = await fn();
      if (val) {
        return val;
      }
    } catch (err) {
      lastError = err;
    }
    await delay(200);
  }
  throw new Error(`Timed out waiting for ${label}${lastError ? `: ${lastError.message}` : ''}`);
}

function collectFilesRecursive(dirPath) {
  if (!fs.existsSync(dirPath)) {
    return [];
  }
  const found = [];
  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
    const full = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      found.push(...collectFilesRecursive(full));
    } else if (entry.isFile()) {
      found.push(full);
    }
  }
  return found;
}

function killProcessTree(pid) {
  if (!pid || pid <= 0) {
    return;
  }
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], {
      windowsHide: true,
      stdio: 'ignore'
    });
  } else {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      // Ignore already exited
    }
  }
}

async function waitForProcessExit(proc, timeoutMs) {
  if (!proc || proc.exitCode !== null || proc.signalCode !== null) {
    return proc?.exitCode ?? 0;
  }
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`Electron process did not exit cleanly within ${timeoutMs}ms.`));
    }, timeoutMs);
    proc.once('exit', (code) => {
      clearTimeout(timer);
      resolve(code);
    });
  });
}

async function main() {
  const { mode, timeoutMs } = parseArgs(process.argv.slice(2));
  const cdpPort = await getFreePort();
  const bridgeToken = crypto.randomBytes(32).toString('hex');
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'rjam-cdp-smoke-'));
  const appDataDir = path.join(tmpRoot, 'appdata');
  const toolsDir = path.join(appDataDir, 'tools');
  const logsDir = path.join(appDataDir, 'logs');
  const samplesDir = path.join(tmpRoot, 'samples');
  fs.mkdirSync(appDataDir, { recursive: true });
  fs.mkdirSync(samplesDir, { recursive: true });
  fs.writeFileSync(
    path.join(samplesDir, 'sample_smoke.png'),
    Buffer.from(SAMPLE_PNG_BASE64, 'base64')
  );

  let electronExe;
  let electronArgs;
  if (mode === 'dev') {
    electronExe = path.join(REPO_ROOT, 'electron', 'node_modules', 'electron', 'dist', 'electron.exe');
    const mainJs = path.join(REPO_ROOT, 'electron', 'dist', 'main.js');
    assert.ok(fs.existsSync(electronExe), `Missing Electron binary at ${electronExe}`);
    assert.ok(fs.existsSync(mainJs), `Missing compiled Electron main.js at ${mainJs}`);
    electronArgs = [`--remote-debugging-port=${cdpPort}`, mainJs];
  } else {
    electronExe = path.join(REPO_ROOT, 'dist', 'win-unpacked', 'RJ Auto Metadata.exe');
    assert.ok(fs.existsSync(electronExe), `Missing packaged Electron executable at ${electronExe}`);
    electronArgs = [`--remote-debugging-port=${cdpPort}`];
  }

  const childEnv = { ...process.env };
  delete childEnv.ELECTRON_RUN_AS_NODE;
  childEnv.RJ_APP_DATA_DIR = appDataDir;
  childEnv.RJ_TOOLS_DIR = toolsDir;
  childEnv.RJ_LOGS_DIR = logsDir;
  childEnv.RJ_BRIDGE_TOKEN = bridgeToken;

  const childProc = spawn(electronExe, electronArgs, {
    cwd: REPO_ROOT,
    env: childEnv,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe']
  });

  const electronOutput = [];
  childProc.stdout?.on('data', (d) => electronOutput.push(String(d)));
  childProc.stderr?.on('data', (d) => electronOutput.push(String(d)));

  let cdp = null;
  const runtimeErrors = [];

  try {
    const pageTarget = await waitForAppPageTarget(cdpPort, childProc, timeoutMs);
    cdp = await createCdpClient(pageTarget.webSocketDebuggerUrl);
    await cdp.send('Runtime.enable');
    await cdp.send('Log.enable');

    cdp.onEvent((msg) => {
      if (msg.method === 'Runtime.exceptionThrown') {
        const desc =
          msg.params?.exceptionDetails?.exception?.description ||
          msg.params?.exceptionDetails?.text ||
          'Unknown Runtime.exceptionThrown';
        runtimeErrors.push(`Runtime.exceptionThrown: ${desc}`);
      } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params?.type === 'error') {
        const argsText = (msg.params.args || [])
          .map((a) => a.value ?? a.description ?? '')
          .join(' ');
        runtimeErrors.push(`console.error: ${argsText}`);
      } else if (msg.method === 'Log.entryAdded' && msg.params?.entry?.level === 'error') {
        runtimeErrors.push(`Log.error: ${msg.params.entry.text || 'unknown error'}`);
      }
    });

    // 1. Wait for app bootstrap, preload IPC, and bridge health in renderer
    const bootState = await waitForCondition(
      async () => {
        const state = await cdp.evaluate(`(async () => {
          if (document.readyState !== 'complete') return null;
          if (!window.rjMeta || typeof window.rjMeta.getBridgeToken !== 'function') return null;
          const viewRoot = document.getElementById('appViewRoot');
          if (!viewRoot || viewRoot.children.length === 0) return null;
          const verTag = (document.getElementById('appVersionTag')?.textContent || '').trim();
          const offlineBanner = document.getElementById('bridgeOfflineBanner');
          if (!verTag) return null;
          if (offlineBanner && !offlineBanner.hidden) return null;
          return {
            href: window.location.href,
            bridgeUrl: String(window.rjMeta.bridgeUrl || '').replace(/\\/+$/, ''),
            token: await window.rjMeta.getBridgeToken(),
            version: await window.rjMeta.getVersion(),
            safeStorageStatus: await window.rjMeta.getSafeStorageStatus(),
            verTag,
            breadcrumb: (document.getElementById('routeBreadcrumb')?.textContent || '').trim()
          };
        })()`);
        return state;
      },
      timeoutMs,
      'app bootstrap completion'
    );

    assert.ok(bootState.href.startsWith('app://rjam/'), `Unexpected href: ${bootState.href}`);
    assert.equal(bootState.token, bridgeToken, 'Preload bridge token mismatch');
    assert.equal(bootState.breadcrumb, 'Workspace');
    assert.ok(bootState.bridgeUrl.startsWith('http://127.0.0.1:'), `Bad bridgeUrl: ${bootState.bridgeUrl}`);

    const bridgeUrl = bootState.bridgeUrl;

    // 2. Verify /health and bridge authentication enforcement
    const healthRes = await fetch(`${bridgeUrl}/health`);
    assert.equal(healthRes.status, 200);
    const healthJson = await healthRes.json();
    assert.equal(healthJson.status, 'ok');
    assert.equal(healthJson.app_name, 'RJ Auto Metadata');
    assert.equal(healthJson.safe_storage_ok, true);

    const unauthSettingsRes = await fetch(`${bridgeUrl}/api/settings`);
    assert.equal(unauthSettingsRes.status, 401, 'Unauthenticated /api/settings must return 401');

    const authHeaders = {
      'Content-Type': 'application/json',
      'X-Bridge-Token': bridgeToken
    };

    // 3. Verify folder staging (/api/folders/inspect-sources) and 5-route navigation
    const inspectRes = await fetch(`${bridgeUrl}/api/folders/inspect-sources`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ source_paths: [samplesDir] })
    });
    assert.equal(inspectRes.status, 200);
    const inspectJson = await inspectRes.json();
    assert.ok(
      Array.isArray(inspectJson.files) &&
        inspectJson.files.some((f) => f.filename === 'sample_smoke.png'),
      'Expected sample_smoke.png to be discovered during inspect-sources'
    );

    for (const [btnId, expectedTitle] of [
      ['navResultsBtn', 'Results'],
      ['navLogsBtn', 'Logs'],
      ['navSettingsBtn', 'Settings'],
      ['navAboutBtn', 'About'],
      ['navWorkspaceBtn', 'Workspace']
    ]) {
      const navResult = await cdp.evaluate(`(() => {
        const btn = document.getElementById(${JSON.stringify(btnId)});
        if (!btn) return null;
        btn.click();
        return {
          breadcrumb: (document.getElementById('routeBreadcrumb')?.textContent || '').trim(),
          hasContent: (document.getElementById('appViewRoot')?.children.length || 0) > 0
        };
      })()`);
      assert.ok(navResult, `Missing nav button #${btnId}`);
      assert.equal(navResult.breadcrumb, expectedTitle);
      assert.equal(navResult.hasContent, true, `Empty view root on ${expectedTitle}`);
    }

    // 4. Verify settings GET/PUT round-trip and restore
    const getSettings1 = await fetch(`${bridgeUrl}/api/settings`, { headers: authHeaders });
    assert.equal(getSettings1.status, 200);
    const settings1 = await getSettings1.json();
    const origEmbedPng = Boolean(settings1.embed_png_xmp);

    const putSettings = await fetch(`${bridgeUrl}/api/settings`, {
      method: 'PUT',
      headers: authHeaders,
      body: JSON.stringify({ embed_png_xmp: !origEmbedPng })
    });
    assert.equal(putSettings.status, 200);

    const getSettings2 = await fetch(`${bridgeUrl}/api/settings`, { headers: authHeaders });
    assert.equal(getSettings2.status, 200);
    const settings2 = await getSettings2.json();
    assert.equal(Boolean(settings2.embed_png_xmp), !origEmbedPng);

    const restoreSettings = await fetch(`${bridgeUrl}/api/settings`, {
      method: 'PUT',
      headers: authHeaders,
      body: JSON.stringify({ embed_png_xmp: origEmbedPng })
    });
    assert.equal(restoreSettings.status, 200);

    // 5. Verify zero unredacted bridge tokens in debug logs
    for (const logFile of collectFilesRecursive(logsDir)) {
      if (path.basename(logFile) === 'app_debug.log') {
        const text = fs.readFileSync(logFile, 'utf-8');
        assert.equal(text.includes(bridgeToken), false, `Unredacted bridge token found in ${logFile}`);
      }
    }

    // 6. Trigger clean window teardown and verify zero orphan FastAPI backend
    await cdp.evaluate(`void window.rjMeta.windowControls.close()`);
    cdp.close();
    cdp = null;

    const exitCode = await waitForProcessExit(childProc, 15_000);
    assert.equal(exitCode, 0, `Expected Electron exit code 0, got ${exitCode}`);

    // Verify FastAPI bridge shut down cleanly (with brief retry for socket teardown)
    let bridgeClosed = false;
    for (let attempt = 0; attempt < 15; attempt += 1) {
      try {
        await fetch(`${bridgeUrl}/health`);
        await delay(150);
      } catch {
        bridgeClosed = true;
        break;
      }
    }
    assert.equal(bridgeClosed, true, `FastAPI backend remained reachable at ${bridgeUrl} after Electron exit`);

    assert.deepEqual(runtimeErrors, [], `Renderer console/runtime errors detected:\n${runtimeErrors.join('\n')}`);

    console.log(
      `[CDP_SMOKE_OK] mode=${mode} version=${bootState.version} bridge=${bridgeUrl} routes=5 errors=0`
    );
  } catch (err) {
    console.error(`[CDP_SMOKE_FAIL] ${err?.stack || err}`);
    if (electronOutput.length > 0) {
      console.error('--- Electron output ---\n' + electronOutput.join(''));
    }
    process.exitCode = 1;
  } finally {
    if (cdp) {
      try {
        cdp.close();
      } catch {
        // Ignore
      }
    }
    if (childProc.exitCode === null) {
      killProcessTree(childProc.pid);
    }
    await delay(450);
    try {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    } catch {
      // Best-effort cleanup of temp dir
    }
  }
}

await main();
