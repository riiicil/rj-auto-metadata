import { apiBridge } from './services/api_bridge.js';
import { BridgeWsClient } from './services/ws_client.js';
import { DEFAULT_SETTINGS, isActiveJobStatus } from './services/validators.js';
import { showToast } from './components/toast.js';
import { appStore } from './state.js';
import { AppRouter } from './router.js';
import { mountWorkspacePage } from './pages/workspace.js';
import { mountResultsPage } from './pages/results.js';
import { mountSettingsPage } from './pages/settings.js';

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
}

function bindWindowChrome(api) {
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

  document.getElementById('navOpenLogsBtn')?.addEventListener('click', async () => {
    try {
      await api.openLogsFolder();
    } catch (err) {
      showToast(err?.detail || err?.message || 'Unable to open logs folder', 'error');
    }
  });

  if (typeof rjMeta?.getVersion === 'function') {
    void rjMeta
      .getVersion()
      .then((ver) => {
        if (!ver) {
          return;
        }
        const badge = document.getElementById('appVersionTag');
        if (badge) {
          badge.textContent = ver.startsWith('v') ? ver : `v${ver}`;
        }
        appStore.patch({ appVersion: ver });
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
    patch.settings = { ...DEFAULT_SETTINGS, ...settingsRes };
  }
  if (jobsRes?.jobs) {
    patch.jobs = jobsRes.jobs;
    const runningOrRecent =
      jobsRes.jobs.find((job) => isActiveJobStatus(job.status)) ||
      store.getState().activeJob ||
      jobsRes.jobs[0] ||
      null;
    if (runningOrRecent) {
      const itemsPayload = await api.listJobItems(runningOrRecent.id, { limit: 200, offset: 0 }).catch(
        () => null
      );
      patch.activeJob = runningOrRecent;
      if (itemsPayload?.items) {
        patch.activeItems = itemsPayload.items;
      }
    }
    if (!store.getState().results.selectedJobId && jobsRes.jobs.length > 0) {
      store.patchResults({ selectedJobId: jobsRes.jobs[0].id });
    }
  }
  store.patch(patch);
}

export async function bootstrapApp() {
  bindWindowChrome(apiBridge);
  updateBridgePill('connecting', 'Connecting');

  const wsClient = new BridgeWsClient({
    urlBuilder: (jobId = null) => apiBridge.buildWsUrl(jobId)
  });

  wsClient.on('status', (wsStatus) => {
    appStore.patch({ wsStatus });
  });
  wsClient.on('message', (evt) => {
    appStore.applyWsEvent(evt);
  });

  const viewRoot = document.getElementById('appViewRoot');
  const router = new AppRouter({
    rootEl: viewRoot,
    store: appStore,
    routes: {
      workspace: mountWorkspacePage,
      results: mountResultsPage,
      settings: mountSettingsPage
    },
    context: null
  });

  const context = {
    store: appStore,
    api: apiBridge,
    wsClient,
    router,
    refreshAll: () => refreshBootstrapData(apiBridge, appStore)
  };
  router.context = context;

  document.querySelectorAll('.nav-btn[data-route]').forEach((btn) => {
    btn.addEventListener('click', () => {
      router.navigate(btn.dataset.route || 'workspace');
    });
  });

  router.start('workspace');

  const healthPayload = await waitForBridgeHealth(apiBridge);
  if (healthPayload) {
    updateBridgePill('connecting', 'Loading');
    await refreshBootstrapData(apiBridge, appStore);
    appStore.patch({ bridgeStatus: 'connected', bridgeMessage: 'Bridge connected' });
    updateBridgePill('connected', 'Connected');
    await wsClient.connect();
  } else {
    appStore.patch({ bridgeStatus: 'offline', bridgeMessage: 'Local backend offline' });
    updateBridgePill('offline', 'Offline');
  }

  return { router, wsClient, store: appStore, api: apiBridge };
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
