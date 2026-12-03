import { apiBridge } from './services/api_bridge.js';
import { BridgeWsClient } from './services/ws_client.js';
import { SettingsAutosave } from './services/settings_autosave.js';
import { ThumbnailLoader } from './services/thumbnail_loader.js';
import { DEFAULT_SETTINGS, isActiveJobStatus } from './services/validators.js';
import { appStore } from './state.js';
import { AppRouter } from './router.js';
import { mountWorkspacePage } from './pages/workspace.js';
import { mountResultsPage } from './pages/results.js';
import { mountLogsPage } from './pages/logs.js';
import { mountSettingsPage } from './pages/settings.js';
import { mountAboutPage } from './pages/about.js';
import { initGlobalTooltips } from './components/tooltip.js';

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function updateBridgePill(status, text) {
  const pill = document.getElementById('bridgeStatusPill');
  const label = document.getElementById('bridgeStatusText');
  if (pill) {
    pill.dataset.state = status;
  }
  if (label) {
    label.textContent = text;
  }
  appStore.patch({ bridgeStatus: status, bridgeMessage: text });
}

function applyAppVersion(rawVersion) {
  const cleanVer = String(rawVersion || '')
    .trim()
    .replace(/^\(?v?/i, '')
    .replace(/\)$/, '');
  if (!cleanVer) {
    return;
  }
  const badge = document.getElementById('appVersionTag');
  if (badge) {
    badge.textContent = `(v${cleanVer})`;
  }
  appStore.patch({ appVersion: cleanVer });
}

function bindWindowChrome() {
  const rjMeta = globalThis.window?.rjMeta;

  document.getElementById('winMinimizeBtn')?.addEventListener('click', () => {
    void rjMeta?.windowControls?.minimize?.();
  });
  document.getElementById('winMaximizeBtn')?.addEventListener('click', () => {
    void rjMeta?.windowControls?.maximizeOrRestore?.();
  });
  document.getElementById('winCloseBtn')?.addEventListener('click', () => {
    void rjMeta?.windowControls?.close?.();
  });

  if (typeof rjMeta?.getVersion === 'function') {
    void rjMeta
      .getVersion()
      .then((ver) => {
        applyAppVersion(ver);
      })
      .catch(() => {});
  }

  if (typeof rjMeta?.getPlatform === 'function') {
    void rjMeta
      .getPlatform()
      .then((platform) => {
        if (platform) {
          appStore.patch({ platform });
        }
      })
      .catch(() => {});
  }
}

async function waitForBridgeHealth(api, { maxAttempts = 20, intervalMs = 400 } = {}) {
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      const payload = await api.health();
      if (payload?.status === 'ok') {
        return payload;
      }
    } catch {
      // Retry while FastAPI child process finishes binding port
    }
    if (attempt < maxAttempts) {
      await sleep(intervalMs);
    }
  }
  return null;
}

export async function refreshBootstrapData(api, store) {
  const [settingsRes, providersRes, depsRes, dlStatusRes, jobsRes] = await Promise.all([
    api.getSettings().catch(() => null),
    api.getProviders().catch(() => null),
    api.getDependencies().catch(() => null),
    api.getDownloadStatus().catch(() => null),
    api.listJobs({ limit: 50, offset: 0 }).catch(() => null)
  ]);

  const patch = {};
  if (providersRes?.providers) {
    patch.providers = providersRes.providers;
  }
  if (depsRes) {
    patch.dependencies = depsRes;
  }
  if (dlStatusRes) {
    patch.downloadStatus = dlStatusRes;
  }
  if (settingsRes) {
    const mergedSettings = { ...DEFAULT_SETTINGS, ...settingsRes };
    patch.settings = mergedSettings;
    if (Array.isArray(mergedSettings.csv_export_platforms)) {
      store.patchResults({ selectedPlatforms: [...mergedSettings.csv_export_platforms] });
    }
  }
  let restoredJob = null;
  const savedJobId = store.getState().workspace?.lastDisplayedJobId ?? null;
  if (jobsRes?.jobs) {
    patch.jobs = jobsRes.jobs;
    restoredJob =
      jobsRes.jobs.find((job) => isActiveJobStatus(job.status)) ||
      (savedJobId !== null ? jobsRes.jobs.find((job) => Number(job.id) === Number(savedJobId)) : null) ||
      store.getState().activeJob ||
      null;
    if (!restoredJob && savedJobId !== null && typeof api.getJob === 'function') {
      restoredJob = await api.getJob(savedJobId).catch(() => null);
    }
    if (restoredJob) {
      const itemsPayload = await api.listJobItems(restoredJob.id, { limit: 5000, offset: 0 }).catch(
        () => null
      );
      patch.activeJob = restoredJob;
      if (itemsPayload?.items) {
        patch.activeItems = itemsPayload.items;
      }
    } else if (savedJobId !== null) {
      patch.workspace = {
        ...(store.getState().workspace || {}),
        lastDisplayedJobId: null
      };
    }
    if (!store.getState().results.selectedJobId && jobsRes.jobs.length > 0) {
      store.patchResults({ selectedJobId: jobsRes.jobs[0].id });
    }
  }

  const wsSnapshot = patch.workspace || store.getState().workspace || {};
  const savedSources = Array.isArray(wsSnapshot.sourcePaths) ? wsSnapshot.sourcePaths : [];
  if (!restoredJob && savedSources.length > 0 && (wsSnapshot.stagedFiles || []).length === 0) {
    const outDir = String((patch.settings || store.getState().settings)?.output_dir || '').trim();
    const inspected = await api
      .inspectSources({
        source_paths: savedSources,
        output_dir: outDir,
        recursive: Boolean(wsSnapshot.recursive)
      })
      .catch(() => null);
    if (inspected && Array.isArray(inspected.files) && inspected.files.length > 0) {
      const fileList = inspected.files;
      let survivingSources = savedSources;
      let cleanInspection = inspected;
      if (Array.isArray(inspected.errors) && inspected.errors.length > 0) {
        const norm = (p) => String(p || '').trim().replace(/[\\/]+$/, '').toLowerCase();
        const fileNorms = fileList.map((f) => norm(f.path));
        survivingSources = savedSources.filter((sp) => {
          const spNorm = norm(sp);
          if (!spNorm) return false;
          return fileNorms.some((fp) => fp === spNorm || fp.startsWith(`${spNorm}\\`) || fp.startsWith(`${spNorm}/`));
        });
        if (survivingSources.length === 0) {
          survivingSources = fileList.map((f) => f.path).filter(Boolean);
        }
        if (survivingSources.length > 0 && survivingSources.length < savedSources.length) {
          const reInspected = await api
            .inspectSources({
              source_paths: survivingSources,
              output_dir: outDir,
              recursive: Boolean(wsSnapshot.recursive)
            })
            .catch(() => null);
          if (reInspected && Array.isArray(reInspected.files)) {
            cleanInspection = reInspected;
          }
        }
      }
      const hydratedFiles = (cleanInspection.files || fileList).map((f) => ({
        ...f,
        source_path: f.path,
        status: 'ready'
      }));
      patch.workspace = {
        ...wsSnapshot,
        sourcePaths: survivingSources,
        stagedFiles: hydratedFiles,
        inspection: cleanInspection,
        page: 1
      };
    } else if (inspected !== null) {
      patch.workspace = {
        ...wsSnapshot,
        sourcePaths: [],
        stagedFiles: [],
        inspection: null,
        page: 1
      };
    }
  }
  store.patch(patch);
}

export async function bootstrapApp() {
  bindWindowChrome();
  initGlobalTooltips();
  updateBridgePill('connecting', 'Connecting');

  const wsClient = new BridgeWsClient({
    urlBuilder: (jobId = null) => apiBridge.buildWsUrl(jobId)
  });

  const autosave = new SettingsAutosave({ api: apiBridge, store: appStore, delayMs: 500 });
  const thumbnailLoader = new ThumbnailLoader({ api: apiBridge, maxEntries: 400, maxConcurrency: 4 });

  wsClient.on('status', (wsStatus) => {
    appStore.patch({ wsStatus });
  });
  wsClient.on('message', (evt) => {
    appStore.applyWsEvent(evt);
    if (evt?.type === 'csv_export' && evt.job_id) {
      const curState = appStore.getState();
      if (curState.route !== 'results' && curState.results?.selectedJobId === evt.job_id) {
        void apiBridge
          .getJobExports(evt.job_id)
          .then((expRes) => {
            if (appStore.getState().results?.selectedJobId === evt.job_id && Array.isArray(expRes?.files)) {
              appStore.patchResults({ exports: expRes.files });
            }
          })
          .catch(() => {});
      }
    } else if (evt?.type === 'job_finished' && evt.job_id) {
      void apiBridge
        .listJobs({ limit: 50, offset: 0 })
        .then((jobsRes) => {
          if (Array.isArray(jobsRes?.jobs)) {
            appStore.patch({ jobs: jobsRes.jobs });
          }
        })
        .catch(() => {});
      const curState = appStore.getState();
      if (curState.route !== 'results' && curState.results?.selectedJobId === evt.job_id) {
        void Promise.all([
          apiBridge.listJobItems(evt.job_id, { limit: 5000, offset: 0 }),
          apiBridge.getJobExports(evt.job_id).catch(() => null)
        ])
          .then(([itemsRes, expRes]) => {
            if (appStore.getState().results?.selectedJobId !== evt.job_id) {
              return;
            }
            const patch = {};
            if (Array.isArray(itemsRes?.items)) {
              patch.items = itemsRes.items;
              patch.total = itemsRes?.total ?? itemsRes.items.length;
            }
            if (Array.isArray(expRes?.files)) {
              patch.exports = expRes.files;
            }
            if (Object.keys(patch).length > 0) {
              appStore.patchResults(patch);
            }
          })
          .catch(() => {});
      }
    }
  });

  const viewRoot = document.getElementById('appViewRoot');
  const router = new AppRouter({
    rootEl: viewRoot,
    store: appStore,
    routes: {
      workspace: mountWorkspacePage,
      results: mountResultsPage,
      logs: mountLogsPage,
      settings: mountSettingsPage,
      about: mountAboutPage
    },
    onBeforeNavigate: () => autosave.flush(),
    context: null
  });

  const context = {
    store: appStore,
    api: apiBridge,
    wsClient,
    router,
    autosave,
    thumbnailLoader,
    refreshAll: () => refreshBootstrapData(apiBridge, appStore)
  };
  router.context = context;

  document.querySelectorAll('.nav-btn[data-route]').forEach((btn) => {
    btn.addEventListener('click', () => {
      router.navigate(btn.dataset.route || 'workspace');
    });
  });

  const routeHotkeys = { 1: 'workspace', 2: 'results', 3: 'logs', 4: 'settings', 5: 'about' };
  globalThis.window?.addEventListener?.('keydown', (evt) => {
    if ((evt.ctrlKey || evt.metaKey) && !evt.altKey && !evt.shiftKey && routeHotkeys[evt.key]) {
      evt.preventDefault();
      router.navigate(routeHotkeys[evt.key]);
    }
  });
  globalThis.window?.addEventListener?.('beforeunload', () => {
    void autosave.flush();
  });

  router.start('workspace');

  const healthPayload = await waitForBridgeHealth(apiBridge);
  if (healthPayload) {
    if (healthPayload.version && !appStore.getState().appVersion) {
      applyAppVersion(healthPayload.version);
    }
    updateBridgePill('connecting', 'Loading');
    await refreshBootstrapData(apiBridge, appStore);
    appStore.patch({ bridgeStatus: 'connected', bridgeMessage: 'Bridge connected' });
    updateBridgePill('connected', 'Connected');
    await wsClient.connect();
  } else {
    appStore.patch({ bridgeStatus: 'offline', bridgeMessage: 'Local backend offline' });
    updateBridgePill('offline', 'Offline');
  }

  return { router, wsClient, store: appStore, api: apiBridge, autosave, thumbnailLoader };
}

if (typeof document !== 'undefined' && !globalThis.__RJ_TEST_NO_AUTO_BOOT__) {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => {
      void bootstrapApp();
    });
  } else {
    void bootstrapApp();
  }
}
