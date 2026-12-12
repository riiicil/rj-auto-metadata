import assert from 'node:assert/strict';
import test from 'node:test';
import { installDomGlobals } from './_dom_shim.mjs';
import {
  ApiBridge,
  BridgeApiError,
  DEFAULT_REQUEST_TIMEOUT_MS,
  ROUTE_TIMEOUTS_MS,
  resolveRouteTimeoutMs
} from '../../frontend/services/api_bridge.js';
import { BridgeWsClient } from '../../frontend/services/ws_client.js';
import { SettingsAutosave } from '../../frontend/services/settings_autosave.js';
import { CANONICAL_THUMB_SIZE, ThumbnailLoader } from '../../frontend/services/thumbnail_loader.js';
import { AppStore, UI_SESSION_STORAGE_KEY } from '../../frontend/state.js';
import {
  bootstrapApp,
  evaluateSafeStorageWarning,
  mergeSafeStorageStatus,
  refreshBootstrapData
} from '../../frontend/app.js';
import { paginateItems } from '../../frontend/components/pagination.js';
import { AppRouter, normalizeRoute, routeToHash } from '../../frontend/router.js';

test('ApiBridge enforces X-Bridge-Token, multi-source/thumbnail/re-embed endpoints, and 423 lock metadata', async () => {
  const calls = [];
  const bridge = new ApiBridge({
    rjMetaProvider: () => ({
      bridgeUrl: 'http://127.0.0.1:8777',
      getBridgeToken: async () => 'secret-bridge-token'
    }),
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      if (url.endsWith('/health')) {
        return {
          ok: true,
          status: 200,
          headers: new Map([['content-type', 'application/json']]),
          json: async () => ({ status: 'ok', db_ok: true })
        };
      }
      if (url.includes('/thumbnail')) {
        return {
          ok: true,
          status: 200,
          headers: new Map([['content-type', 'image/jpeg']]),
          blob: async () => ({ size: 128, type: 'image/jpeg' })
        };
      }
      if (url.endsWith('/api/exports/10') && init.method === 'POST') {
        return {
          ok: false,
          status: 423,
          headers: new Map([
            ['content-type', 'application/json'],
            ['X-Error-Code', 'CSV_FILE_LOCKED']
          ]),
          json: async () => ({
            detail: 'Target CSV is open in another program',
            code: 'CSV_FILE_LOCKED',
            locked_files: [{ platform: 'adobe_stock', filename: 'adobe_stock_export.csv' }]
          })
        };
      }
      return {
        ok: true,
        status: 200,
        headers: new Map([['content-type', 'application/json']]),
        json: async () => ({ ok: true })
      };
    }
  });

  const health = await bridge.health();
  assert.equal(health.status, 'ok');
  assert.equal(calls[0].init.headers['X-Bridge-Token'], undefined);

  await bridge.inspectSources({ source_paths: ['C:\\Media\\a.jpg', 'C:\\Media\\Sub'] });
  assert.equal(calls[1].url, 'http://127.0.0.1:8777/api/folders/inspect-sources');
  assert.equal(calls[1].init.headers['X-Bridge-Token'], 'secret-bridge-token');

  await bridge.reEmbedAssetExif(7);
  assert.equal(calls[2].url, 'http://127.0.0.1:8777/api/assets/7/re-embed');
  assert.equal(calls[2].init.method, 'POST');

  await bridge.deleteAsset(7);
  assert.equal(calls[3].url, 'http://127.0.0.1:8777/api/assets/7');
  assert.equal(calls[3].init.method, 'DELETE');

  await bridge.bulkDeleteAssets([7, 8]);
  assert.equal(calls[4].url, 'http://127.0.0.1:8777/api/assets/bulk-delete');
  assert.equal(calls[4].init.method, 'POST');
  assert.deepEqual(JSON.parse(calls[4].init.body), { item_ids: [7, 8] });

  await bridge.revealProviderKeys('Gemini');
  assert.equal(calls[5].url, 'http://127.0.0.1:8777/api/settings/reveal-keys');
  assert.equal(calls[5].init.method, 'POST');
  assert.equal(calls[5].init.headers['X-Bridge-Token'], 'secret-bridge-token');
  assert.deepEqual(JSON.parse(calls[5].init.body), { provider: 'Gemini' });

  const blob = await bridge.fetchThumbnailBlob('/api/assets/7/thumbnail', { size: 320 });
  assert.equal(blob.type, 'image/jpeg');
  assert.equal(calls[6].url, 'http://127.0.0.1:8777/api/assets/7/thumbnail?size=320');
  assert.equal(calls[6].init.headers['X-Bridge-Token'], 'secret-bridge-token');

  assert.equal(typeof bridge.importLegacySettings, 'undefined');
  assert.equal(typeof bridge.retryFailed, 'function');
  await bridge.retryFailed(12, { include_cancelled: true, auto_start: true });
  assert.equal(calls[7].url, 'http://127.0.0.1:8777/api/jobs/12/retry-failed');
  assert.equal(calls[7].init.method, 'POST');
  assert.deepEqual(JSON.parse(calls[7].init.body), { include_cancelled: true, auto_start: true });

  await assert.rejects(
    () => bridge.exportJobCsvs(10, { output_dir: 'C:\\Out', platforms: ['adobe_stock'] }),
    (err) => {
      assert.ok(err instanceof BridgeApiError);
      assert.equal(err.status, 423);
      assert.equal(err.code, 'CSV_FILE_LOCKED');
      assert.equal(err.payload.locked_files[0].filename, 'adobe_stock_export.csv');
      return true;
    }
  );
});

test('SettingsAutosave coalesces debounced edits, refreshes providers on demand, and flushes cleanly', async () => {
  const store = new AppStore();
  const savedPayloads = [];
  let providerCalls = 0;

  const api = {
    async saveSettings(payload) {
      savedPayloads.push(payload);
      return { settings: { ...store.getState().settings, ...payload } };
    },
    async getProviders() {
      providerCalls += 1;
      return { providers: [{ name: 'Gemini', has_key: true }] };
    }
  };

  const autosave = new SettingsAutosave({ api, store, delayMs: 50 });
  const p1 = autosave.queuePatch({ workers: 6 });
  const p2 = autosave.queuePatch({ delay: 12 }, { refreshProviders: true });
  assert.equal(store.getState().autosaveStatus, 'saving');
  assert.equal(autosave.hasPending(), true);

  await Promise.all([p1, p2]);
  assert.equal(savedPayloads.length, 1);
  assert.deepEqual(savedPayloads[0], { workers: 6, delay: 12 });
  assert.equal(providerCalls, 1);
  assert.equal(store.getState().autosaveStatus, 'saved');
  assert.equal(autosave.hasPending(), false);

  void autosave.queuePatch({ country_123rf: 'JP' });
  assert.equal(autosave.hasPending(), true);
  await autosave.flush();
  assert.equal(savedPayloads.length, 2);
  assert.equal(savedPayloads[1].country_123rf, 'JP');
  autosave.dispose();

  const timedAutosave = new SettingsAutosave({ api, store, delayMs: 50, savedDisplayMs: 45 });
  await timedAutosave.queuePatch({ workers: 4 });
  assert.equal(store.getState().autosaveStatus, 'saved');
  await new Promise((r) => setTimeout(r, 90));
  assert.equal(store.getState().autosaveStatus, 'idle');

  await timedAutosave.queuePatch({ workers: 5 });
  assert.equal(store.getState().autosaveStatus, 'saved');
  void timedAutosave.queuePatch({ workers: 6 });
  assert.equal(store.getState().autosaveStatus, 'saving');
  await new Promise((r) => setTimeout(r, 90));
  assert.equal(store.getState().autosaveStatus, 'saved');

  // No-op flush while already 'saved' (e.g., route navigation) must not cancel auto-hide timer
  await timedAutosave.queuePatch({ workers: 7 });
  assert.equal(store.getState().autosaveStatus, 'saved');
  await timedAutosave.flush();
  await new Promise((r) => setTimeout(r, 90));
  assert.equal(store.getState().autosaveStatus, 'idle');
  timedAutosave.dispose();
});

test('ThumbnailLoader caches blob URLs, deduplicates inflight requests, and revokes LRU evictions', async () => {
  const dom = installDomGlobals();
  try {
    let fetches = 0;
    const loader = new ThumbnailLoader({
      maxEntries: 20,
      api: {
        async fetchThumbnailBlob(endpoint) {
          fetches += 1;
          await new Promise((r) => setTimeout(r, 10));
          return { endpoint };
        }
      }
    });

    const [u1, u2] = await Promise.all([loader.loadAsset(5, 320), loader.loadAsset(5, 320)]);
    assert.equal(u1, u2);
    assert.equal(fetches, 1);

    const u3 = await loader.loadAsset(5, 320);
    assert.equal(u3, u1);
    assert.equal(fetches, 1);

    for (let i = 10; i < 32; i += 1) {
      await loader.loadSource(`C:\\Media\\file_${i}.jpg`, 240);
    }
    assert.ok(dom.revokedUrls.length >= 2, 'Expected LRU eviction to call URL.revokeObjectURL');

    loader.clear();
    assert.ok(dom.revokedUrls.length >= 20, 'Expected clear() to revoke cached URLs');
  } finally {
    dom.cleanup();
  }
});

test('AppRouter handles 5 Studio routes, normalizes hashes, and triggers before-navigate hooks', () => {
  const dom = installDomGlobals();
  try {
    assert.equal(normalizeRoute('#/'), 'workspace');
    assert.equal(normalizeRoute('#/results'), 'results');
    assert.equal(normalizeRoute('#/logs'), 'logs');
    assert.equal(normalizeRoute('#/settings'), 'settings');
    assert.equal(normalizeRoute('#/about'), 'about');
    assert.equal(normalizeRoute('#/unknown'), 'workspace');
    assert.equal(routeToHash('workspace'), '#/');
    assert.equal(routeToHash('logs'), '#/logs');
    assert.equal(routeToHash('about'), '#/about');

    const store = new AppStore();
    const transitions = [];
    const mounts = [];
    const router = new AppRouter({
      rootEl: dom.document.getElementById('appViewRoot'),
      store,
      context: { store },
      onBeforeNavigate: (from, to) => transitions.push(`${from}->${to}`),
      routes: {
        workspace: () => {
          mounts.push('workspace');
          return () => mounts.push('unmount:workspace');
        },
        results: () => mounts.push('results'),
        logs: () => mounts.push('logs'),
        settings: () => mounts.push('settings'),
        about: () => mounts.push('about')
      }
    });

    router.start('workspace');
    router.navigate('logs');
    router.navigate('settings');
    router.navigate('about');
    assert.deepEqual(mounts, ['workspace', 'unmount:workspace', 'logs', 'settings', 'about']);
    assert.deepEqual(transitions, ['null->workspace', 'workspace->logs', 'logs->settings', 'settings->about']);
    assert.equal(dom.document.getElementById('routeBreadcrumb').textContent, 'About');
    router.stop();
  } finally {
    dom.cleanup();
  }
});

test('AppStore synchronizes platforms on setSettings, handles Workspace reset/clear, and merges WS events', () => {
  const store = new AppStore();
  assert.deepEqual(store.getState().workspace.checkedIds, []);
  assert.deepEqual(store.getState().results.checkedItemIds, []);
  assert.deepEqual(store.getState().workspace.openSections, {
    output: true,
    ai: true,
    prompt: false,
    pipeline: false,
    csv: false
  });

  store.setSettings({ csv_export_platforms: ['adobe_stock', 'shutterstock'] });
  assert.deepEqual(store.getState().results.selectedPlatforms, ['adobe_stock', 'shutterstock']);

  store.patchWorkspace({ checkedIds: ['file-1'] });
  store.patchResults({ selectedJobId: 42, items: [{ id: 100, status: 'pending', keywords: [] }] });
  store.setActiveJob(
    { id: 42, job_uid: 'uid-42', status: 'running', source_paths: ['C:\\Media\\one.jpg'], completed_items: 0, total_items: 1 },
    [{ id: 100, job_id: 42, filename: 'one.jpg', source_path: 'C:\\Media\\one.jpg', media_type: 'image', status: 'running' }]
  );

  store.applyWsEvent({
    type: 'item_update',
    job_id: 42,
    item_id: 100,
    status: 'running',
    pipeline_step: 'ai_completion',
    size_bytes: 2048,
    platform_meta: { shutterstock_illustration: 'no' }
  });
  assert.equal(store.getState().activeItems[0].pipeline_step, 'ai_completion');
  assert.equal(store.getState().activeItems[0].size_bytes, 2048);
  assert.equal(store.getState().results.items[0].pipeline_step, 'ai_completion');
  assert.equal(store.getState().results.items[0].platform_meta.shutterstock_illustration, 'no');

  store.applyWsEvent({
    type: 'item_update',
    job_id: 42,
    item_id: 100,
    status: 'completed',
    exif_status: 'exif_ok',
    title: 'Golden Hour'
  });
  assert.equal(store.getState().activeItems[0].pipeline_step, null);
  assert.equal(store.getState().results.items[0].pipeline_step, null);

  store.applyWsEvent({
    type: 'log',
    job_id: 42,
    level: 'WARNING',
    message: 'Rate limit retry scheduled'
  });
  store.applyWsEvent({ type: 'csv_export', job_id: 42, ok: true });
  store.applyWsEvent({ type: 'job_finished', job_id: 42, status: 'completed', completed_items: 1 });

  assert.equal(store.getState().activeJob.status, 'completed');
  assert.equal(store.getState().lastCsvExport.job_id, 42);
  assert.equal(store.getState().lastJobFinished.job_id, 42);
  assert.equal(store.getState().lastJobFinished.status, 'completed');
  assert.equal(store.getState().lastJobFinished.completed_items, 1);
  assert.equal(store.getState().results.items[0].title, 'Golden Hour');
  assert.equal(store.getState().logs.length, 1);

  store.resetWorkspaceQueueToReady();
  assert.equal(store.getState().activeJob, null);
  assert.equal(store.getState().workspace.stagedFiles[0].status, 'ready');
  assert.deepEqual(store.getState().workspace.sourcePaths, ['C:\\Media\\one.jpg']);
  assert.deepEqual(store.getState().workspace.checkedIds, []);

  store.patchWorkspace({ checkedIds: ['file-2'] });
  store.clearWorkspaceQueue();
  assert.equal(store.getState().workspace.stagedFiles.length, 0);
  assert.equal(store.getState().workspace.sourcePaths.length, 0);
  assert.deepEqual(store.getState().workspace.checkedIds, []);
});

test('BridgeWsClient emits parsed JSON events and disconnects cleanly', async () => {
  const sockets = [];
  class FakeSocket {
    constructor(url) {
      this.url = url;
      this.readyState = 0;
      this.sent = [];
      sockets.push(this);
      setTimeout(() => {
        this.readyState = 1;
        this.onopen?.();
      }, 5);
    }
    send(data) {
      this.sent.push(data);
    }
    close() {
      this.readyState = 3;
      this.onclose?.();
    }
  }

  const client = new BridgeWsClient({
    urlBuilder: async () => 'ws://127.0.0.1:8777/ws/jobs?token=abc',
    WebSocketImpl: (url) => new FakeSocket(url),
    pingIntervalMs: 50000
  });

  const events = [];
  client.on('message', (evt) => events.push(evt));
  await client.connect();
  try {
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(client.getStatus(), 'connected');
    sockets[0].onmessage({ data: JSON.stringify({ type: 'log', message: 'Hello WS' }) });
    assert.equal(events[0].message, 'Hello WS');
  } finally {
    client.disconnect();
  }
  assert.equal(client.getStatus(), 'disconnected');
});

test('Addendum 7: paginateItems slices/clamps bounds, ThumbnailLoader caps concurrency at 4 (400 LRU), and AppStore retains cross-job db_job_id logs', async () => {
  const sample = Array.from({ length: 120 }, (_, idx) => idx + 1);
  const p1 = paginateItems(sample, 1, 50);
  assert.equal(p1.page, 1);
  assert.equal(p1.totalPages, 3);
  assert.equal(p1.startIndex, 0);
  assert.equal(p1.endIndex, 50);
  assert.deepEqual(p1.items.slice(0, 3), [1, 2, 3]);

  const pClamped = paginateItems(sample, 99, 50);
  assert.equal(pClamped.page, 3);
  assert.equal(pClamped.items.length, 20);

  const pEmpty = paginateItems([], 2, 50);
  assert.equal(pEmpty.page, 1);
  assert.equal(pEmpty.totalPages, 1);
  assert.equal(pEmpty.items.length, 0);

  const prevUrl = globalThis.URL;
  let seq = 0;
  globalThis.URL = {
    createObjectURL: () => `blob:thumb-${++seq}`,
    revokeObjectURL: () => {}
  };
  let active = 0;
  let peakActive = 0;
  const dispatchOrder = [];
  const loader = new ThumbnailLoader({
    api: {
      async fetchThumbnailBlob(_endpoint, query) {
        active += 1;
        peakActive = Math.max(peakActive, active);
        dispatchOrder.push(query.path);
        await new Promise((r) => setTimeout(r, 15));
        active -= 1;
        return { ok: true };
      }
    }
  });

  try {
    assert.equal(loader._maxEntries, 400);
    assert.equal(loader._maxConcurrency, 4);
    const urls = await Promise.all(
      Array.from({ length: 10 }, (_, idx) => loader.loadSource(`C:\\Media\\clip_${idx}.mp4`, 180))
    );
    assert.equal(urls.length, 10);
    assert.equal(peakActive <= 4, true);
    assert.equal(peakActive >= 2, true);
    assert.deepEqual(
      dispatchOrder,
      Array.from({ length: 10 }, (_, idx) => `C:\\Media\\clip_${idx}.mp4`)
    );
  } finally {
    globalThis.URL = prevUrl;
    loader.clear();
  }

  const store = new AppStore();
  assert.equal(store.getState().workspace.page, 1);
  assert.equal(store.getState().workspace.pageSize, 50);
  assert.equal(store.getState().results.page, 1);
  assert.equal(store.getState().results.pageSize, 50);
  assert.equal(store.getState().logsUi.jobId, null);

  store.setActiveJob({ id: 10, job_uid: 'uid-10', status: 'running' }, []);
  store.applyWsEvent({
    type: 'log',
    job_id: 'uid-9',
    db_job_id: 9,
    level: 'SUCCESS',
    timestamp: '2026-12-01T06:00:01Z',
    message: 'Previous job log retained'
  });
  store.applyWsEvent({
    type: 'log',
    job_id: 'uid-10',
    db_job_id: 10,
    level: 'INFO',
    timestamp: '2026-12-01T06:00:02Z',
    message: 'Active job log entry'
  });
  assert.equal(store.getState().logs.length, 2);
  assert.equal(store.getState().logs[0].db_job_id, 9);
  assert.equal(store.getState().logs[1].db_job_id, 10);

  const bulkCalls = [];
  const bulkBridge = new ApiBridge({
    rjMetaProvider: () => ({
      bridgeUrl: 'http://127.0.0.1:8777',
      getBridgeToken: async () => 'bulk-token'
    }),
    fetchImpl: async (url, init) => {
      bulkCalls.push({ url, init, body: init?.body ? JSON.parse(init.body) : null });
      return {
        ok: true,
        status: 200,
        headers: new Map([['content-type', 'application/json']]),
        json: async () => ({ updated_count: 2, embedded: 2, skipped: 0, failed: 0, items: [] })
      };
    }
  });
  await bulkBridge.bulkPatchAssets([10, 11], {
    title: 'Shared Title',
    platform_meta: { miricanvas_content_type: 'SVG element' }
  });
  await bulkBridge.bulkReEmbedAssetsExif([10, 11]);
  assert.equal(bulkCalls[0].url, 'http://127.0.0.1:8777/api/assets/bulk-patch');
  assert.equal(bulkCalls[0].init.method, 'POST');
  assert.equal(bulkCalls[0].init.headers['X-Bridge-Token'], 'bulk-token');
  assert.deepEqual(bulkCalls[0].body.item_ids, [10, 11]);
  assert.equal(bulkCalls[0].body.patch.title, 'Shared Title');
  assert.equal(bulkCalls[1].url, 'http://127.0.0.1:8777/api/assets/bulk-reembed-exif');
  assert.deepEqual(bulkCalls[1].body.item_ids, [10, 11]);
});

test('AppStore persists UI session prefs and refreshBootstrapData restores lastDisplayedJobId or prunes staged sourcePaths', async () => {
  const mem = new Map();
  const mockStorage = {
    getItem: (k) => (mem.has(k) ? mem.get(k) : null),
    setItem: (k, v) => mem.set(k, String(v))
  };

  // Corrupt JSON degrades gracefully to defaults
  mem.set(UI_SESSION_STORAGE_KEY, '{corrupt-json');
  const store1 = new AppStore({ storage: mockStorage });
  assert.equal(store1.getState().workspace.viewMode, 'list');
  assert.equal(store1.getState().results.csvPlatform, 'adobe_stock');

  store1.patchWorkspace({
    openSections: { output: false, ai: true, prompt: true, pipeline: true, csv: false },
    viewMode: 'grid',
    pageSize: 100,
    sourcePaths: ['C:\\Media\\alive.jpg', 'C:\\Media\\missing.jpg']
  });
  store1.patchResults({
    viewMode: 'list',
    pageSize: 25,
    sortBy: 'title_len',
    sortDir: 'desc',
    activeTab: 'csv',
    csvPlatform: 'shutterstock'
  });
  store1.setActiveJob({ id: 42, job_uid: 'uid-42', status: 'completed', source_paths: ['C:\\Media\\alive.jpg'] }, []);

  // Fresh AppStore instance rehydrates persisted session preferences & lastDisplayedJobId
  const store2 = new AppStore({ storage: mockStorage });
  assert.deepEqual(store2.getState().workspace.openSections, {
    output: false,
    ai: true,
    prompt: true,
    pipeline: true,
    csv: false
  });
  assert.equal(store2.getState().workspace.viewMode, 'grid');
  assert.equal(store2.getState().workspace.pageSize, 100);
  assert.equal(store2.getState().workspace.lastDisplayedJobId, 42);
  assert.deepEqual(store2.getState().workspace.sourcePaths, ['C:\\Media\\alive.jpg', 'C:\\Media\\missing.jpg']);
  assert.equal(store2.getState().results.viewMode, 'list');
  assert.equal(store2.getState().results.pageSize, 25);
  assert.equal(store2.getState().results.sortBy, 'title_len');
  assert.equal(store2.getState().results.sortDir, 'desc');
  assert.equal(store2.getState().results.activeTab, 'csv');
  assert.equal(store2.getState().results.csvPlatform, 'shutterstock');

  // refreshBootstrapData restores saved completed job #42 + items
  const mockApiJob = {
    getSettings: async () => ({ output_dir: 'C:\\Out', csv_export_platforms: ['shutterstock'] }),
    getProviders: async () => ({ providers: [] }),
    getDependencies: async () => ({}),
    getDownloadStatus: async () => ({}),
    listJobs: async () => ({
      jobs: [{ id: 42, job_uid: 'uid-42', status: 'completed', output_dir: 'C:\\Out', source_paths: ['C:\\Media\\alive.jpg'], completed_items: 1, total_items: 1 }]
    }),
    listJobItems: async (jid) => ({
      items: [{ id: 901, job_id: jid, filename: 'alive.jpg', status: 'completed' }],
      total: 1
    })
  };
  await refreshBootstrapData(mockApiJob, store2);
  assert.equal(store2.getState().activeJob?.id, 42);
  assert.equal(store2.getState().activeItems.length, 1);

  // Reset returns to Ready while keeping sourcePaths and clearing lastDisplayedJobId
  store2.resetWorkspaceQueueToReady();
  assert.equal(store2.getState().activeJob, null);
  assert.equal(store2.getState().workspace.lastDisplayedJobId, null);
  assert.deepEqual(store2.getState().workspace.sourcePaths, ['C:\\Media\\alive.jpg']);

  // Reload with staged missing + alive file -> silently prunes missing path
  store2.patchWorkspace({ sourcePaths: ['C:\\Media\\alive.jpg', 'C:\\Media\\missing.jpg'] });
  const store3 = new AppStore({ storage: mockStorage });
  const inspectCalls = [];
  const mockApiInspect = {
    getSettings: async () => ({ output_dir: 'C:\\Out', csv_export_platforms: ['shutterstock'] }),
    getProviders: async () => ({ providers: [] }),
    getDependencies: async () => ({}),
    getDownloadStatus: async () => ({}),
    listJobs: async () => ({ jobs: [] }),
    inspectSources: async (body) => {
      inspectCalls.push(body.source_paths);
      if (body.source_paths.includes('C:\\Media\\missing.jpg')) {
        return {
          valid: false,
          errors: ['Source path does not exist: C:\\Media\\missing.jpg'],
          files: [{ path: 'C:\\Media\\alive.jpg', filename: 'alive.jpg', extension: '.jpg', media_type: 'image', size_bytes: 120 }]
        };
      }
      return {
        valid: true,
        errors: [],
        files: [{ path: 'C:\\Media\\alive.jpg', filename: 'alive.jpg', extension: '.jpg', media_type: 'image', size_bytes: 120 }]
      };
    }
  };
  await refreshBootstrapData(mockApiInspect, store3);
  assert.equal(inspectCalls.length, 2);
  assert.deepEqual(store3.getState().workspace.sourcePaths, ['C:\\Media\\alive.jpg']);
  assert.equal(store3.getState().workspace.stagedFiles.length, 1);
  assert.equal(store3.getState().workspace.inspection?.valid, true);

  store3.clearWorkspaceQueue();
  assert.equal(store3.getState().workspace.lastDisplayedJobId, null);
  assert.deepEqual(store3.getState().workspace.sourcePaths, []);
});

test('Addendum 10: ApiBridge logs endpoints, AppStore.mergeLogs chronological dedup, and ThumbnailLoader 560px canonical default', async () => {
  const calls = [];
  const bridge = new ApiBridge({
    rjMetaProvider: () => ({
      bridgeUrl: 'http://127.0.0.1:8777',
      getBridgeToken: async () => 'tok-logs-539'
    }),
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      if (url.includes('/thumbnail')) {
        return {
          ok: true,
          status: 200,
          headers: new Map([['content-type', 'image/jpeg']]),
          blob: async () => ({ size: 64, type: 'image/jpeg' })
        };
      }
      return {
        ok: true,
        status: 200,
        headers: new Map([['content-type', 'application/json']]),
        json: async () => ({ logs: [], total: 0, source: 'sqlite' })
      };
    }
  });

  await bridge.getLogs({ job_id: 12, limit: 250 });
  assert.equal(calls[0].url, 'http://127.0.0.1:8777/api/logs?job_id=12&limit=250');
  assert.equal(calls[0].init.headers['X-Bridge-Token'], 'tok-logs-539');

  await bridge.getJobLogs(12, { limit: 100 });
  assert.equal(calls[1].url, 'http://127.0.0.1:8777/api/jobs/12/logs?limit=100');
  assert.equal(calls[1].init.headers['X-Bridge-Token'], 'tok-logs-539');

  const store = new AppStore();
  store.applyWsEvent({
    type: 'log',
    timestamp: '2026-12-02 10:00:05.000',
    level: 'SUCCESS',
    job_id: 'uid-12',
    db_job_id: 12,
    message: 'Done item'
  });
  store.mergeLogs([
    {
      id: 1,
      timestamp: '2026-12-02 10:00:01.000',
      level: 'INFO',
      job_id: 'uid-12',
      db_job_id: 12,
      message: 'Start item'
    },
    {
      id: 2,
      timestamp: '2026-12-02 10:00:05.000',
      level: 'SUCCESS',
      job_id: 'uid-12',
      db_job_id: 12,
      message: 'Done item'
    }
  ]);
  store.applyWsEvent({
    type: 'connected',
    recent_events: [
      {
        type: 'log',
        id: 2,
        timestamp: '2026-12-02 10:00:05.000',
        level: 'SUCCESS',
        job_id: 'uid-12',
        db_job_id: 12,
        message: 'Done item'
      },
      {
        type: 'log',
        timestamp: '2026-12-02 10:00:09.000',
        level: 'INFO',
        job_id: 'uid-12',
        db_job_id: 12,
        message: 'Tail event'
      }
    ]
  });
  const logs = store.getState().logs;
  assert.equal(logs.length, 3);
  assert.deepEqual(
    logs.map((l) => l.message),
    ['Start item', 'Done item', 'Tail event']
  );

  const origCreateObjUrl = globalThis.URL?.createObjectURL;
  const origRevokeObjUrl = globalThis.URL?.revokeObjectURL;
  globalThis.URL.createObjectURL = () => 'blob:mock-560';
  globalThis.URL.revokeObjectURL = () => {};
  try {
    const thumbCalls = [];
    const loader = new ThumbnailLoader({
      api: {
        fetchThumbnailBlob: async (endpoint, query) => {
          thumbCalls.push({ endpoint, query });
          return { size: 64, type: 'image/jpeg' };
        }
      }
    });
    assert.equal(CANONICAL_THUMB_SIZE, 560);
    await loader.loadAsset(99);
    await loader.loadSource('C:\\Media\\layered.psd');
    assert.equal(thumbCalls[0].query.size, 560);
    assert.equal(thumbCalls[1].query.size, 560);
  } finally {
    globalThis.URL.createObjectURL = origCreateObjUrl;
    globalThis.URL.revokeObjectURL = origRevokeObjUrl;
  }
});

test('Addendum 11: synced Results/Logs selectedJobId, removeJobLogs, finished popup guard, donation ticker, and Web Audio chime', async () => {
  const { DONATION_URL, DONATION_VARIANTS, mountRotatingDonationButton, openDonationUrl } = await import(
    '../../frontend/components/donation.js'
  );
  const { playCompletionSound } = await import('../../frontend/services/sound.js');

  const store = new AppStore({ storage: null });
  assert.equal(store.getState().results.selectedJobId, null);
  assert.equal(store.getState().logsUi.jobId, null);

  // Bidirectional sync Results <-> Logs
  store.patchResults({ selectedJobId: 15 });
  assert.equal(store.getState().results.selectedJobId, 15);
  assert.equal(store.getState().logsUi.jobId, 15);

  store.patchLogsUi({ jobId: '22' });
  assert.equal(store.getState().logsUi.jobId, 22);
  assert.equal(store.getState().results.selectedJobId, 22);

  // removeJobLogs clears deleted job entries cleanly while retaining sibling job logs
  store.mergeLogs([
    { id: 1, db_job_id: 15, job_id: 'uid-15', level: 'INFO', timestamp: '2026-12-03 10:00:00', message: 'Job 15 log' },
    { id: 2, db_job_id: 22, job_id: 'uid-22', level: 'SUCCESS', timestamp: '2026-12-03 10:01:00', message: 'Job 22 log' }
  ]);
  store.removeJobLogs(15, 'uid-15');
  assert.deepEqual(store.getState().logs.map((l) => l.db_job_id), [22]);

  // Finished popup guard prevents repeat modals for the same job finish
  assert.equal(store.hasSeenFinishedPopup('22:2026-12-03T10:01:00Z'), false);
  store.markFinishedPopupSeen('22:2026-12-03T10:01:00Z');
  assert.equal(store.hasSeenFinishedPopup('22:2026-12-03T10:01:00Z'), true);

  // Donation helper invariants + openExternal call
  assert.equal(DONATION_URL, 'https://s.id/rjsupport');
  assert.equal(DONATION_VARIANTS.length, 5);
  assert.deepEqual(
    DONATION_VARIANTS.map((v) => v.label),
    ['Send a coffee', 'Donate a coin', 'Support dev', 'Gift a pizza', 'Sponsor dev']
  );

  const openedUrls = [];
  const prevWin = globalThis.window;
  globalThis.window = {
    rjMeta: {
      openExternal: async (url) => {
        openedUrls.push(url);
        return true;
      }
    }
  };
  try {
    await openDonationUrl();
    assert.deepEqual(openedUrls, ['https://s.id/rjsupport']);

    const listeners = {};
    const fakeBtn = {
      isConnected: true,
      dataset: {},
      innerHTML: '',
      classList: { add() {}, remove() {} },
      setAttribute() {},
      addEventListener(evt, fn) { listeners[evt] = fn; },
      removeEventListener(evt) { delete listeners[evt]; }
    };
    const stop = mountRotatingDonationButton(fakeBtn, { intervalMs: 25, startIndex: 0 });
    assert.ok(fakeBtn.innerHTML.includes('Send a coffee'));
    listeners.click();
    assert.equal(openedUrls.length, 2);
    await new Promise((r) => setTimeout(r, 40));
    assert.ok(fakeBtn.innerHTML.includes('Donate a coin'));
    stop();

    // Headless Web Audio chime safely no-ops when AudioContext is absent
    assert.equal(playCompletionSound('success'), false);

    // Mocked AudioContext plays both success and neutral chimes cleanly
    let oscCount = 0;
    globalThis.window.AudioContext = class FakeAudioContext {
      constructor() {
        this.currentTime = 0;
        this.state = 'running';
        this.destination = {};
      }
      createOscillator() {
        oscCount += 1;
        return {
          type: 'sine',
          frequency: { setValueAtTime() {} },
          connect() {},
          start() {},
          stop() {}
        };
      }
      createGain() {
        return {
          gain: { setValueAtTime() {}, exponentialRampToValueAtTime() {} },
          connect() {}
        };
      }
    };
    assert.equal(playCompletionSound('success'), true);
    assert.equal(playCompletionSound('neutral'), true);
    assert.equal(oscCount, 4);
  } finally {
    globalThis.window = prevWin;
  }
});

test('Sub-Phase 6.4: all 5 Results sort keys persist across reload and WS item_update null clears stale errors', () => {
  const mem = new Map();
  const mockStorage = {
    getItem: (k) => (mem.has(k) ? mem.get(k) : null),
    setItem: (k, v) => mem.set(k, String(v))
  };

  for (const validSort of ['order', 'filename', 'title_len', 'kw_count', 'size']) {
    const s1 = new AppStore({ storage: mockStorage });
    s1.patchResults({ sortBy: validSort });
    assert.equal(s1.getState().results.sortBy, validSort);

    const s2 = new AppStore({ storage: mockStorage });
    assert.equal(s2.getState().results.sortBy, validSort);
  }

  // Unsupported/legacy sort key normalizes to 'order'
  const sInvalid = new AppStore({ storage: mockStorage });
  sInvalid.patchResults({ sortBy: 'title' });
  assert.equal(sInvalid.getState().results.sortBy, 'order');

  // WS item_update null clearing vs omitted property preservation
  const wsStore = new AppStore({ storage: null });
  wsStore.setActiveJob(
    { id: 9, job_uid: 'uid-9', status: 'running' },
    [
      {
        id: 91,
        job_id: 9,
        filename: 'broken.jpg',
        status: 'failed',
        error_code: 'EXIF_FAILED',
        error_message: 'ExifTool timeout'
      }
    ]
  );
  wsStore.patchResults({
    selectedJobId: 9,
    items: [
      {
        id: 91,
        job_id: 9,
        filename: 'broken.jpg',
        status: 'failed',
        error_code: 'EXIF_FAILED',
        error_message: 'ExifTool timeout'
      }
    ]
  });

  // Omitting error_code/error_message preserves existing errors
  wsStore.applyWsEvent({
    type: 'item_update',
    job_id: 9,
    item_id: 91,
    status: 'running',
    pipeline_step: 'embed_exif'
  });
  assert.equal(wsStore.getState().activeItems[0].error_code, 'EXIF_FAILED');
  assert.equal(wsStore.getState().activeItems[0].error_message, 'ExifTool timeout');
  assert.equal(wsStore.getState().results.items[0].error_code, 'EXIF_FAILED');
  assert.equal(wsStore.getState().results.items[0].error_message, 'ExifTool timeout');

  // Explicit null clears stale error fields across activeItems and results.items
  wsStore.applyWsEvent({
    type: 'item_update',
    job_id: 9,
    item_id: 91,
    status: 'completed',
    exif_status: 'exif_ok',
    error_code: null,
    error_message: null
  });
  assert.equal(wsStore.getState().activeItems[0].error_code, '');
  assert.equal(wsStore.getState().activeItems[0].error_message, '');
  assert.equal(wsStore.getState().results.items[0].error_code, '');
  assert.equal(wsStore.getState().results.items[0].error_message, '');
});

test('Sub-Phase 6.4: bootstrapApp renders offline recovery banner with Retry Connection and safeStorage warning banners', async () => {
  let healthReady = false;
  let safeStatusFromElectron = { available: true, keyReset: false, reason: 'ok' };
  const dom = installDomGlobals({
    rjMeta: {
      getVersion: async () => '4.0.0-dev.0',
      getPlatform: async () => 'win32',
      getSafeStorageStatus: async () => safeStatusFromElectron
    }
  });
  const doc = dom.document;
  const store = new AppStore({ storage: null });
  let boot = null;
  try {
    const fakeWs = {
      status: 'disconnected',
      on() {},
      connect: async () => {
        fakeWs.status = 'connected';
      },
      disconnect() {
        fakeWs.status = 'disconnected';
      },
      getStatus: () => fakeWs.status
    };
    const fakeApi = {
      buildWsUrl: async () => 'ws://127.0.0.1:8777/ws/jobs?token=test',
      health: async () => {
        if (!healthReady) {
          throw new Error('ECONNREFUSED');
        }
        return { status: 'ok', version: '4.0.0-dev.0', safe_storage_ok: true };
      },
      getSettings: async () => ({
        output_dir: 'C:\\Out',
        csv_export_platforms: ['adobe_stock'],
        safe_storage_status: {
          available: true,
          key_reset: false,
          decrypt_failures: 2,
          plaintext_fallback_allowed: false,
          reason: 'ok'
        }
      }),
      getProviders: async () => ({ providers: [{ name: 'Gemini', has_key: false }] }),
      getDependencies: async () => ({}),
      getDownloadStatus: async () => ({}),
      listJobs: async () => ({ jobs: [] })
    };

    safeStatusFromElectron = { available: false, keyReset: false, reason: 'os_encryption_unavailable' };
    boot = await bootstrapApp({
      api: fakeApi,
      store,
      wsClient: fakeWs,
      healthCheckOptions: { maxAttempts: 1, intervalMs: 0 },
      retryHealthOptions: { maxAttempts: 1, intervalMs: 0 }
    });

    assert.equal(store.getState().bridgeStatus, 'offline');
    const bannersHost = doc.getElementById('appSystemBanners');
    assert.equal(bannersHost.hidden, false);
    const offlineBanner = doc.getElementById('bridgeOfflineBanner');
    assert.ok(offlineBanner);
    assert.ok(offlineBanner.textContent.includes('app_debug.log'));
    const safeBanner1 = doc.getElementById('safeStorageWarningBanner');
    assert.ok(safeBanner1);
    assert.ok(safeBanner1.textContent.includes('OS safeStorage encryption is unavailable'));

    // Retry Connection while backend wakes up recovers cleanly
    healthReady = true;
    doc.getElementById('bridgeRetryConnectBtn').click();
    await new Promise((r) => setTimeout(r, 30));

    assert.equal(store.getState().bridgeStatus, 'connected');
    assert.equal(doc.getElementById('bridgeOfflineBanner'), null);

    // Backend reported decrypt_failures=2 -> warning banner stays visible and can be dismissed
    const safeBanner2 = doc.getElementById('safeStorageWarningBanner');
    assert.ok(safeBanner2);
    assert.ok(safeBanner2.textContent.includes('2 stored API key(s) could not be decrypted'));
    doc.getElementById('safeStorageWarningDismissBtn').click();
    assert.equal(doc.getElementById('safeStorageWarningBanner'), null);
    assert.equal(bannersHost.hidden, true);

    // key_reset warning evaluates cleanly
    const resetWarn = evaluateSafeStorageWarning(
      mergeSafeStorageStatus({ available: true, key_reset: true, decrypt_failures: 0 }, null)
    );
    assert.equal(resetWarn?.tone, 'warning');
    assert.ok(resetWarn?.message.includes('Workspace -> AI Engine'));
  } finally {
    boot?.destroy?.();
    dom.cleanup();
  }
});

test('Sub-Phase 6.6: WS connected replays matching active-job events, blocks Ctrl+1..5 behind open modals, and resyncs active job on reconnect', async () => {
  // 1. AppStore connected event replay for matching activeJob vs null/unrelated isolation
  const replayStore = new AppStore({ storage: null });
  replayStore.setActiveJob(
    { id: 15, job_uid: 'uid-15', status: 'running', total_items: 2, completed_items: 0 },
    [{ id: 151, job_id: 15, filename: 'a.jpg', status: 'running', pipeline_step: 'prepare_media' }]
  );
  replayStore.applyWsEvent({
    type: 'connected',
    recent_events: [
      { type: 'job_started', job_id: 99, job_uid: 'uid-99', total_items: 5 },
      { type: 'item_update', job_id: 99, item_id: 991, status: 'completed', title: 'Ignore Me' },
      { type: 'log', timestamp: '2026-12-04 12:00:00.000', level: 'INFO', job_id: 'uid-15', db_job_id: 15, message: 'Replayed log' },
      { type: 'item_update', job_id: 15, item_id: 151, status: 'completed', exif_status: 'exif_ok', title: 'Replayed Title' },
      { type: 'job_progress', job_id: 15, status: 'running', total_items: 2, completed_items: 1 },
      { type: 'circuit_breaker', job_id: 15, fatal: false, error_code: 'RATE_LIMIT', reason: 'Transient' },
      { type: 'csv_export', job_id: 15, ok: true },
      { type: 'job_finished', job_id: 15, status: 'partial_failed', total_items: 2, completed_items: 1, failed_items: 1 }
    ]
  });

  assert.equal(replayStore.getState().activeItems.length, 1);
  assert.equal(replayStore.getState().activeItems[0].title, 'Replayed Title');
  assert.equal(replayStore.getState().activeItems[0].status, 'completed');
  assert.equal(replayStore.getState().activeJob.status, 'partial_failed');
  assert.equal(replayStore.getState().activeJob.completed_items, 1);
  assert.equal(replayStore.getState().circuitBreaker?.error_code, 'RATE_LIMIT');
  assert.equal(replayStore.getState().lastCsvExport?.job_id, 15);
  assert.equal(replayStore.getState().lastJobFinished?.job_id, 15);
  assert.equal(replayStore.getState().logs.length, 1);

  // Cleared workspace (activeJob === null) ignores buffered non-log events
  replayStore.clearWorkspaceQueue();
  replayStore.applyWsEvent({
    type: 'connected',
    recent_events: [
      { type: 'job_started', job_id: 15, total_items: 2 },
      { type: 'item_update', job_id: 15, item_id: 152, status: 'completed', title: 'Ghost' },
      { type: 'job_finished', job_id: 15, status: 'completed', completed_items: 2 }
    ]
  });
  assert.equal(replayStore.getState().activeJob, null);
  assert.equal(replayStore.getState().activeItems.length, 0);
  assert.equal(replayStore.getState().lastJobFinished, null);

  // 2. bootstrapApp blocks Ctrl+1..5 while modal is visible and resyncs active job on WS reconnect
  const dom = installDomGlobals();
  const doc = dom.document;
  const win = dom.window;
  const store = new AppStore({ storage: null });
  let boot = null;
  try {
    const wsHandlers = new Map();
    const fakeWs = {
      status: 'disconnected',
      on(eventName, fn) {
        if (!wsHandlers.has(eventName)) {
          wsHandlers.set(eventName, new Set());
        }
        wsHandlers.get(eventName).add(fn);
      },
      emit(eventName, payload) {
        if (eventName === 'status') {
          fakeWs.status = payload;
        }
        for (const fn of wsHandlers.get(eventName) || []) {
          fn(payload);
        }
      },
      connect: async () => {
        fakeWs.emit('status', 'connected');
      },
      disconnect() {
        fakeWs.status = 'disconnected';
      },
      getStatus: () => fakeWs.status
    };

    const getJobCalls = [];
    const listItemCalls = [];
    const fakeApi = {
      buildWsUrl: async () => 'ws://127.0.0.1:8777/ws/jobs?token=test',
      health: async () => ({ status: 'ok', version: '4.0.0-dev.0', safe_storage_ok: true }),
      getSettings: async () => ({ output_dir: 'C:\\Out', csv_export_platforms: ['adobe_stock'] }),
      getProviders: async () => ({ providers: [{ name: 'Gemini', has_key: false }] }),
      getDependencies: async () => ({}),
      getDownloadStatus: async () => ({}),
      listJobs: async () => ({
        jobs: [{ id: 88, job_uid: 'uid-88', status: 'running', total_items: 1, completed_items: 0 }]
      }),
      getJob: async (id) => {
        getJobCalls.push(id);
        return { id, job_uid: 'uid-88', status: 'completed', total_items: 1, completed_items: 1 };
      },
      listJobItems: async (id) => {
        listItemCalls.push(id);
        return { items: [{ id: 881, job_id: id, filename: 'synced.jpg', status: 'completed', title: 'Synced After Reconnect' }] };
      },
      getJobExports: async () => ({ files: [] })
    };

    boot = await bootstrapApp({
      api: fakeApi,
      store,
      wsClient: fakeWs,
      healthCheckOptions: { maxAttempts: 1, intervalMs: 0 }
    });

    // Initial connect must not redundantly call getJob beyond bootstrap
    assert.equal(getJobCalls.length, 0);
    assert.equal(store.getState().route, 'workspace');

    // Open modal -> Ctrl+2 / Ctrl+4 must NOT navigate away
    const modalRoot = doc.getElementById('modalRoot');
    modalRoot.hidden = false;
    win.dispatchEvent({ type: 'keydown', key: '2', ctrlKey: true, altKey: false, shiftKey: false, preventDefault: () => {} });
    assert.equal(store.getState().route, 'workspace');

    // Close modal -> Ctrl+2 navigates normally
    modalRoot.hidden = true;
    win.dispatchEvent({ type: 'keydown', key: '2', ctrlKey: true, altKey: false, shiftKey: false, preventDefault: () => {} });
    assert.equal(store.getState().route, 'results');

    // Simulate WS drop + reconnect while activeJob (88) is still marked running -> triggers resync
    const listCallsBeforeReconnect = listItemCalls.length;
    fakeWs.emit('status', 'reconnecting');
    fakeWs.emit('status', 'connected');
    await new Promise((r) => setTimeout(r, 25));

    assert.deepEqual(getJobCalls, [88]);
    assert.equal(listItemCalls.length, listCallsBeforeReconnect + 1);
    assert.equal(store.getState().activeJob.status, 'completed');
    assert.equal(store.getState().activeItems[0].title, 'Synced After Reconnect');
  } finally {
    boot?.destroy?.();
    dom.cleanup();
  }
});

test('Sub-Phase 6.7: ApiBridge reset endpoints, SettingsAutosave.cancel, and AppStore reset helpers', async () => {
  const calls = [];
  const bridge = new ApiBridge({
    tokenOverride: 'tok-67',
    fetchImpl: async (url, opts) => {
      calls.push({ url, method: opts.method });
      return {
        ok: true,
        status: 200,
        headers: { get: (name) => (name.toLowerCase() === 'content-type' ? 'application/json' : '') },
        json: async () => ({ status: 'ok', settings: { provider: 'Gemini', skip_move_originals_confirm: false } })
      };
    }
  });

  await bridge.resetSettings();
  await bridge.factoryReset();
  assert.deepEqual(
    calls.map((c) => `${c.method} ${new URL(c.url).pathname}`),
    ['POST /api/settings/reset', 'POST /api/system/factory-reset']
  );

  // SettingsAutosave.cancel aborts pending debounced saves without calling saveSettings
  let saveCalls = 0;
  const memMap = new Map();
  const mockStorage = {
    getItem: (k) => memMap.get(k) ?? null,
    setItem: (k, v) => memMap.set(k, String(v)),
    removeItem: (k) => memMap.delete(k)
  };
  const store = new AppStore({ storage: mockStorage });
  const autosave = new SettingsAutosave({
    api: {
      saveSettings: async () => {
        saveCalls += 1;
        return { settings: store.getState().settings };
      }
    },
    store,
    delayMs: 30
  });
  void autosave.queuePatch({ vision_max_edge_px: 1536 });
  assert.equal(autosave.hasPending(), true);
  await autosave.cancel();
  assert.equal(autosave.hasPending(), false);
  assert.equal(store.getState().autosaveStatus, 'idle');
  await new Promise((r) => setTimeout(r, 45));
  assert.equal(saveCalls, 0);

  // AppStore.resetUiPreferences removes storage & restores UI prefs while preserving jobs
  store.patch({ jobs: [{ id: 1, status: 'completed' }], appVersion: '4.0.0-dev.0', bridgeStatus: 'connected' });
  store.patchWorkspace({ viewMode: 'grid', pageSize: 100 });
  store.patchResults({ sortBy: 'size', activeTab: 'csv' });
  assert.ok(mockStorage.getItem(UI_SESSION_STORAGE_KEY));

  store.resetUiPreferences();
  assert.equal(mockStorage.getItem(UI_SESSION_STORAGE_KEY), null);
  assert.equal(store.getState().workspace.viewMode, 'list');
  assert.equal(store.getState().workspace.pageSize, 50);
  assert.equal(store.getState().results.sortBy, 'order');
  assert.equal(store.getState().results.activeTab, 'gallery');
  assert.equal(store.getState().jobs.length, 1);

  // AppStore.resetAllState clears jobs, activeJob, activeItems, logs, storage & resets settings
  store.setActiveJob({ id: 1, status: 'completed' }, [{ id: 10, filename: 'a.jpg' }]);
  store.mergeLogs([{ id: 1, message: 'log entry', level: 'INFO', timestamp: '2026-12-04 12:00:00' }]);
  store.resetAllState({ provider: 'Gemini', vision_max_edge_px: 1024, skip_move_originals_confirm: false });
  assert.equal(mockStorage.getItem(UI_SESSION_STORAGE_KEY), null);
  assert.deepEqual(store.getState().jobs, []);
  assert.equal(store.getState().activeJob, null);
  assert.deepEqual(store.getState().activeItems, []);
  assert.deepEqual(store.getState().logs, []);
  assert.deepEqual(store.getState().logsByJobId, {});
  assert.equal(store.getState().bridgeStatus, 'connected');
  assert.equal(store.getState().appVersion, '4.0.0-dev.0');
  assert.equal(store.getState().settings.skip_move_originals_confirm, false);
});

test('Sub-Phase 7.5: per-job hydrated logs survive 500+ newer live WS logs and item_update matches strictly by item_id', () => {
  const store = new AppStore({ storage: null });

  // 1. Pump 520 newer live WS log entries for Job #20 into the 500-entry live ring buffer
  for (let i = 1; i <= 520; i += 1) {
    const sec = String(i % 60).padStart(2, '0');
    const min = String(Math.floor(i / 60)).padStart(2, '0');
    store.applyWsEvent({
      type: 'log',
      job_id: 'uid-20',
      db_job_id: 20,
      level: 'INFO',
      timestamp: `2026-12-07 12:${min}:${sec}.000`,
      message: `Job 20 live line #${i}`
    });
  }
  assert.equal(store.getState().logs.length, 500);

  // Hydrating older Job #10 logs must NOT be evicted by Job #20's 500 live entries
  store.setJobLogs(10, [
    {
      id: 101,
      job_id: 'uid-10',
      db_job_id: 10,
      level: 'INFO',
      timestamp: '2026-12-06 08:00:01.000',
      message: 'Old Job 10 start'
    },
    {
      id: 102,
      job_id: 'uid-10',
      db_job_id: 10,
      level: 'SUCCESS',
      timestamp: '2026-12-06 08:00:05.000',
      message: 'Old Job 10 done'
    }
  ]);
  assert.equal(store.getState().logs.length, 500, 'live ring buffer stays intact');
  assert.deepEqual(
    store.getJobLogs(10, 'uid-10').map((e) => e.message),
    ['Old Job 10 start', 'Old Job 10 done']
  );

  // Additional live WS logs for Job #20 must not evict hydrated Job #10 logs
  for (let i = 521; i <= 540; i += 1) {
    store.applyWsEvent({
      type: 'log',
      job_id: 'uid-20',
      db_job_id: 20,
      level: 'INFO',
      timestamp: `2026-12-07 13:00:${String(i - 520).padStart(2, '0')}.000`,
      message: `Job 20 live line #${i}`
    });
  }
  assert.deepEqual(
    store.getJobLogs(10, 'uid-10').map((e) => e.message),
    ['Old Job 10 start', 'Old Job 10 done']
  );

  // Duplicate WS log for Job #10 deduplicates cleanly against hydrated bucket
  store.applyWsEvent({
    type: 'log',
    job_id: 'uid-10',
    db_job_id: 10,
    level: 'SUCCESS',
    timestamp: '2026-12-06 08:00:05.000',
    message: 'Old Job 10 done'
  });
  assert.equal(store.getJobLogs(10, 'uid-10').length, 2);

  // removeJobLogs removes hydrated bucket as well as live entries
  store.removeJobLogs(10, 'uid-10');
  assert.deepEqual(store.getJobLogs(10, 'uid-10'), []);
  assert.equal(store.getState().logsByJobId['10'], undefined);

  // clearLogs clears both live ring buffer and hydrated per-job buckets
  store.setJobLogs(20, [{ id: 201, db_job_id: 20, job_id: 'uid-20', level: 'INFO', timestamp: '2026-12-07 14:00:00.000', message: 'Persisted 20' }]);
  store.clearLogs();
  assert.deepEqual(store.getState().logs, []);
  assert.deepEqual(store.getState().logsByJobId, {});

  // 2. item_update matches strictly by evt.item_id when present (multi-folder duplicate filenames)
  store.setActiveJob({ id: 50, job_uid: 'uid-50', status: 'running', total_items: 2 }, [
    { id: 1, job_id: 50, filename: 'IMG_001.jpg', source_path: 'C:\\FolderA\\IMG_001.jpg', status: 'pending', title: 'Keep A', keywords: ['a'] },
    { id: 2, job_id: 50, filename: 'IMG_001.jpg', source_path: 'C:\\FolderB\\IMG_001.jpg', status: 'pending', title: '', keywords: [] }
  ]);
  store.applyWsEvent({
    type: 'item_update',
    job_id: 50,
    item_id: 2,
    filename: 'IMG_001.jpg',
    status: 'completed',
    title: 'Folder B Title',
    keywords: ['folder-b']
  });
  const itemsAfterId2 = store.getState().activeItems;
  assert.equal(itemsAfterId2.length, 2);
  assert.equal(itemsAfterId2[0].id, 1);
  assert.equal(itemsAfterId2[0].status, 'pending');
  assert.equal(itemsAfterId2[0].title, 'Keep A');
  assert.equal(itemsAfterId2[1].id, 2);
  assert.equal(itemsAfterId2[1].status, 'completed');
  assert.equal(itemsAfterId2[1].title, 'Folder B Title');

  // New unseen item_id sharing duplicate filename appends instead of overwriting id=1
  store.applyWsEvent({
    type: 'item_update',
    job_id: 50,
    item_id: 3,
    filename: 'IMG_001.jpg',
    status: 'running',
    title: 'Folder C Title'
  });
  const itemsAfterId3 = store.getState().activeItems;
  assert.equal(itemsAfterId3.length, 3);
  assert.equal(itemsAfterId3[0].id, 1);
  assert.equal(itemsAfterId3[0].title, 'Keep A');
  assert.equal(itemsAfterId3[2].id, 3);
  assert.equal(itemsAfterId3[2].title, 'Folder C Title');

  // Filename fallback still works ONLY when evt.item_id is absent
  store.applyWsEvent({
    type: 'item_update',
    job_id: 50,
    filename: 'IMG_001.jpg',
    status: 'running',
    pipeline_step: 'prepare_media'
  });
  assert.equal(store.getState().activeItems[0].id, 1);
  assert.equal(store.getState().activeItems[0].status, 'running');
  assert.equal(store.getState().activeItems[0].pipeline_step, 'prepare_media');
});

test('Sub-Phase 8.4: ApiBridge enforces per-route AbortController timeouts, clears cached token on 401, and emits onUnreachable', async () => {
  assert.equal(DEFAULT_REQUEST_TIMEOUT_MS, 15_000);
  assert.equal(resolveRouteTimeoutMs('GET', '/health'), ROUTE_TIMEOUTS_MS.health);
  assert.equal(resolveRouteTimeoutMs('POST', '/api/folders/inspect-sources'), 30_000);
  assert.equal(resolveRouteTimeoutMs('POST', '/api/jobs'), 30_000);
  assert.equal(resolveRouteTimeoutMs('POST', '/api/system/factory-reset'), 30_000);
  assert.equal(resolveRouteTimeoutMs('POST', '/api/providers/models'), 45_000);
  assert.equal(resolveRouteTimeoutMs('POST', '/api/providers/verify-keys'), 45_000);
  assert.equal(resolveRouteTimeoutMs('POST', '/api/exports/12'), 60_000);
  assert.equal(resolveRouteTimeoutMs('POST', '/api/assets/9/re-embed'), 60_000);
  assert.equal(resolveRouteTimeoutMs('PATCH', '/api/assets/9', { re_embed_exif: true }), 60_000);
  assert.equal(resolveRouteTimeoutMs('PATCH', '/api/assets/9', { title: 'Hi' }), 15_000);
  assert.equal(resolveRouteTimeoutMs('POST', '/api/assets/bulk-reembed-exif'), 120_000);

  let tokenSeq = 0;
  let mode = 'normal';
  const seenTokens = [];
  const seenSignals = [];
  const bridge = new ApiBridge({
    defaultTimeoutMs: 60,
    rjMetaProvider: () => ({
      bridgeUrl: 'http://127.0.0.1:8784',
      getBridgeToken: async () => `tok-${++tokenSeq}`
    }),
    fetchImpl: async (url, init) => {
      seenSignals.push(Boolean(init?.signal));
      if (!url.endsWith('/health')) {
        seenTokens.push(init?.headers?.['X-Bridge-Token'] || '');
      }
      if (mode === 'hang') {
        return await new Promise((resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            const err = new Error('Aborted');
            err.name = 'AbortError';
            reject(err);
          });
        });
      }
      if (mode === 'network_fail') {
        throw new Error('ECONNREFUSED');
      }
      if (mode === '401_once') {
        mode = 'normal';
        return {
          ok: false,
          status: 401,
          headers: new Map([['content-type', 'application/json']]),
          json: async () => ({ detail: 'Invalid bridge token' })
        };
      }
      if (url.includes('/thumbnail')) {
        return {
          ok: true,
          status: 200,
          headers: new Map([['content-type', 'image/jpeg']]),
          blob: async () => ({ size: 64, type: 'image/jpeg' })
        };
      }
      return {
        ok: true,
        status: 200,
        headers: new Map([['content-type', 'application/json']]),
        json: async () => ({ status: 'ok' })
      };
    }
  });

  const unreachableEvents = [];
  const unsub = bridge.onUnreachable((evt) => unreachableEvents.push(evt));

  // 1. 401 invalidates cached token so subsequent request re-fetches getBridgeToken()
  mode = '401_once';
  await assert.rejects(
    () => bridge.getSettings(),
    (err) => err instanceof BridgeApiError && err.status === 401
  );
  await bridge.getSettings();
  assert.deepEqual(seenTokens, ['tok-1', 'tok-2']);

  // 401 on fetchThumbnailBlob also clears cached token
  mode = '401_once';
  const nullBlob = await bridge.fetchThumbnailBlob('/api/assets/1/thumbnail', { size: 560 });
  assert.equal(nullBlob, null);
  const okBlob = await bridge.fetchThumbnailBlob('/api/assets/1/thumbnail', { size: 560 });
  assert.equal(okBlob.size, 64);
  assert.deepEqual(seenTokens, ['tok-1', 'tok-2', 'tok-2', 'tok-3']);

  // 2. AbortController timeout rejects deterministically with BRIDGE_TIMEOUT without firing onUnreachable
  mode = 'hang';
  await assert.rejects(
    () => bridge.request('GET', '/api/jobs', { timeoutMs: 25 }),
    (err) => err instanceof BridgeApiError && err.status === 0 && err.code === 'BRIDGE_TIMEOUT'
  );
  assert.equal(unreachableEvents.length, 0);
  assert.equal(seenSignals.every(Boolean), true);

  // 3. Network failure suppresses onUnreachable for /health, but emits for API routes
  mode = 'network_fail';
  await assert.rejects(
    () => bridge.health(),
    (err) => err instanceof BridgeApiError && err.code === 'BRIDGE_UNREACHABLE'
  );
  assert.equal(unreachableEvents.length, 0);

  await assert.rejects(
    () => bridge.getDependencies(),
    (err) => err instanceof BridgeApiError && err.code === 'BRIDGE_UNREACHABLE'
  );
  assert.equal(unreachableEvents.length, 1);
  assert.equal(unreachableEvents[0].path, '/api/system/dependencies');

  unsub();
});

test('Sub-Phase 8.4: BridgeWsClient pong watchdog closes wedged sockets and tracks consecutive reconnect failures', async () => {
  const sockets = [];
  let replyPong = false;

  class FakeWs {
    constructor(url) {
      this.url = url;
      this.readyState = 1;
      this.sent = [];
      this.closeCount = 0;
      sockets.push(this);
      queueMicrotask(() => this.onopen?.());
    }
    send(data) {
      this.sent.push(data);
      if (data === 'ping' && replyPong) {
        queueMicrotask(() => this.onmessage?.({ data: JSON.stringify({ type: 'pong' }) }));
      }
    }
    close() {
      this.closeCount += 1;
      this.readyState = 3;
      this.onclose?.();
    }
  }

  const statuses = [];
  const errors = [];
  const scheduled = [];
  const ws = new BridgeWsClient({
    urlBuilder: async () => 'ws://127.0.0.1:8784/ws/jobs?token=tok',
    WebSocketImpl: (url) => new FakeWs(url),
    pingIntervalMs: 25,
    pongTimeoutMs: 30,
    baseDelayMs: 40,
    maxDelayMs: 80
  });
  ws.on('status', (s) => statuses.push(s));
  ws.on('error', (e) => errors.push(e));
  ws.on('reconnect_scheduled', (r) => scheduled.push(r));

  try {
    await ws.connect();
    await new Promise((r) => setTimeout(r, 85));

    // Missed pong triggers pong_timeout, closes wedged socket, and schedules reconnect
    assert.ok(sockets.length >= 1);
    assert.ok(sockets[0].sent.includes('ping'));
    assert.equal(sockets[0].closeCount, 1);
    assert.ok(errors.some((e) => e.reason === 'pong_timeout'));
    assert.ok(scheduled.some((r) => r.consecutiveFailures >= 1));

    // With pong replies enabled, socket stays connected cleanly across heartbeat cycles
    replyPong = true;
    await new Promise((r) => setTimeout(r, 95));
    const latestSocket = sockets[sockets.length - 1];
    assert.equal(ws.getStatus(), 'connected');
    assert.equal(latestSocket.closeCount, 0);
    assert.ok(statuses.includes('connected'));
  } finally {
    ws.disconnect();
  }
});

test('Sub-Phase 8.4: bootstrapApp handles onBridgeStatus, restartBridge, offline failure detection, and full WS reconnect resync', async () => {
  let bridgeStatusListener = null;
  let restartBridgeCalls = 0;
  let bridgeReachable = true;
  let activeJobStatus = 'running';
  let currentToken = 'tok-initial';
  const wsHandlers = new Map();
  const calls = [];

  const dom = installDomGlobals({
    rjMeta: {
      bridgeUrl: 'http://127.0.0.1:8784',
      getBridgeToken: async () => currentToken,
      getVersion: async () => '4.0.1',
      getPlatform: async () => 'win32',
      getSafeStorageStatus: async () => ({ available: true, keyReset: false, reason: 'ok' }),
      restartBridge: async () => {
        restartBridgeCalls += 1;
        bridgeReachable = true;
        currentToken = 'tok-restarted';
        return { ok: true, status: 'connected', bridgeUrl: 'http://127.0.0.1:8784', port: 8784 };
      },
      onBridgeStatus: (cb) => {
        bridgeStatusListener = cb;
        return () => {
          bridgeStatusListener = null;
        };
      }
    }
  });
  const doc = dom.document;
  const store = new AppStore({ storage: null });
  let boot = null;

  try {
    const fakeWs = {
      status: 'disconnected',
      on(evt, fn) {
        if (!wsHandlers.has(evt)) {
          wsHandlers.set(evt, new Set());
        }
        wsHandlers.get(evt).add(fn);
      },
      emit(evt, payload) {
        if (evt === 'status') {
          fakeWs.status = payload;
        }
        for (const fn of wsHandlers.get(evt) || []) {
          fn(payload);
        }
      },
      connect: async () => {
        fakeWs.emit('status', 'connected');
      },
      disconnect() {
        fakeWs.status = 'disconnected';
      },
      getStatus: () => fakeWs.status
    };

    const api = new ApiBridge({
      rjMetaProvider: () => dom.window.rjMeta,
      fetchImpl: async (url) => {
        calls.push(url);
        if (!bridgeReachable) {
          throw new Error('ECONNREFUSED');
        }
        if (url.endsWith('/health')) {
          return {
            ok: true,
            status: 200,
            headers: new Map([['content-type', 'application/json']]),
            json: async () => ({ status: 'ok', version: '4.0.1', safe_storage_ok: true })
          };
        }
        if (url.endsWith('/api/settings')) {
          return {
            ok: true,
            status: 200,
            headers: new Map([['content-type', 'application/json']]),
            json: async () => ({ output_dir: 'C:\\Out', csv_export_platforms: ['adobe_stock'] })
          };
        }
        if (url.endsWith('/api/providers')) {
          return {
            ok: true,
            status: 200,
            headers: new Map([['content-type', 'application/json']]),
            json: async () => ({ providers: [{ id: 'gemini', name: 'Gemini', has_key: false }] })
          };
        }
        if (url.endsWith('/api/system/dependencies')) {
          return {
            ok: true,
            status: 200,
            headers: new Map([['content-type', 'application/json']]),
            json: async () => ({ exiftool: { installed: true, version: '13.64' } })
          };
        }
        if (url.endsWith('/api/system/downloads/status')) {
          return {
            ok: true,
            status: 200,
            headers: new Map([['content-type', 'application/json']]),
            json: async () => ({ exiftool: { status: 'installed', progress: '100%' } })
          };
        }
        if (url.includes('/api/jobs?')) {
          return {
            ok: true,
            status: 200,
            headers: new Map([['content-type', 'application/json']]),
            json: async () => ({
              jobs: [{ id: 44, job_uid: 'uid-44', status: activeJobStatus, total_items: 1, completed_items: activeJobStatus === 'completed' ? 1 : 0 }]
            })
          };
        }
        if (url.endsWith('/api/jobs/44')) {
          return {
            ok: true,
            status: 200,
            headers: new Map([['content-type', 'application/json']]),
            json: async () => ({
              id: 44,
              job_uid: 'uid-44',
              status: activeJobStatus,
              total_items: 1,
              completed_items: activeJobStatus === 'completed' ? 1 : 0
            })
          };
        }
        if (url.includes('/api/jobs/44/items')) {
          return {
            ok: true,
            status: 200,
            headers: new Map([['content-type', 'application/json']]),
            json: async () => ({
              items: [{ id: 441, job_id: 44, filename: 'resynced.jpg', status: activeJobStatus === 'completed' ? 'completed' : 'running' }],
              total: 1
            })
          };
        }
        if (url.includes('/api/exports/44')) {
          return {
            ok: true,
            status: 200,
            headers: new Map([['content-type', 'application/json']]),
            json: async () => ({ files: [{ platform: 'adobe_stock', filename: 'adobe_stock_export.csv' }] })
          };
        }
        return {
          ok: true,
          status: 200,
          headers: new Map([['content-type', 'application/json']]),
          json: async () => ({})
        };
      }
    });

    boot = await bootstrapApp({
      api,
      store,
      wsClient: fakeWs,
      healthCheckOptions: { maxAttempts: 1, intervalMs: 0 },
      retryHealthOptions: { maxAttempts: 1, intervalMs: 0 },
      wsOfflineFailureThreshold: 2
    });

    assert.equal(store.getState().bridgeStatus, 'connected');
    assert.ok(typeof bridgeStatusListener === 'function');

    // 1. Main process bridge:status restarting -> offline -> Retry Connection calls restartBridge()
    bridgeStatusListener({ status: 'restarting', attempt: 1, maxAttempts: 3, bridgeUrl: 'http://127.0.0.1:8784', port: 8784 });
    assert.equal(store.getState().bridgeStatus, 'restarting');
    assert.ok(doc.getElementById('bridgeOfflineBanner'));
    assert.equal(doc.getElementById('bridgeRetryConnectBtn').disabled, true);

    bridgeStatusListener({ status: 'offline', reason: 'restart_budget_exhausted', bridgeUrl: 'http://127.0.0.1:8784', port: 8784 });
    assert.equal(store.getState().bridgeStatus, 'offline');
    assert.equal(doc.getElementById('bridgeRetryConnectBtn').disabled, false);

    bridgeReachable = false;
    doc.getElementById('bridgeRetryConnectBtn').click();
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(restartBridgeCalls, 1);
    assert.equal(store.getState().bridgeStatus, 'connected');
    assert.equal(doc.getElementById('bridgeOfflineBanner'), null);

    // 2. Post-boot API BRIDGE_UNREACHABLE surfaces #bridgeOfflineBanner
    bridgeReachable = false;
    await assert.rejects(() => api.getSettings(), (err) => err.code === 'BRIDGE_UNREACHABLE');
    assert.equal(store.getState().bridgeStatus, 'offline');
    assert.ok(doc.getElementById('bridgeOfflineBanner'));

    // Auto-restored from main process recovers cleanly
    bridgeReachable = true;
    bridgeStatusListener({ status: 'connected', bridgeUrl: 'http://127.0.0.1:8784', port: 8784 });
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(store.getState().bridgeStatus, 'connected');
    assert.equal(doc.getElementById('bridgeOfflineBanner'), null);

    // 3. Consecutive WS reconnect failures surface offline banner, and reconnect triggers full resync
    fakeWs.emit('reconnect_scheduled', { attempt: 1, consecutiveFailures: 1, delayMs: 800 });
    assert.equal(store.getState().bridgeStatus, 'connected');
    fakeWs.emit('reconnect_scheduled', { attempt: 2, consecutiveFailures: 2, delayMs: 1600 });
    assert.equal(store.getState().bridgeStatus, 'offline');
    assert.ok(doc.getElementById('bridgeOfflineBanner'));

    activeJobStatus = 'completed';
    calls.length = 0;
    fakeWs.emit('status', 'connected');
    await new Promise((r) => setTimeout(r, 30));

    assert.equal(store.getState().bridgeStatus, 'connected');
    assert.equal(store.getState().activeJob.status, 'completed');
    assert.equal(store.getState().results.items[0].status, 'completed');
    assert.equal(store.getState().results.exports[0].filename, 'adobe_stock_export.csv');
    assert.ok(calls.some((u) => u.includes('/api/system/dependencies')));
    assert.ok(calls.some((u) => u.includes('/api/system/downloads/status')));
    assert.ok(calls.some((u) => u.includes('/api/exports/44')));
  } finally {
    boot?.destroy?.();
    dom.cleanup();
  }
});
