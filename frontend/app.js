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
import { renderIcon } from './components/icons.js';
import { escapeHtml } from './components/custom_controls.js';
import { showToast } from './components/toast.js';

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function mergeSafeStorageStatus(backendStatus, electronStatus) {
  const b = backendStatus && typeof backendStatus === 'object' ? backendStatus : null;
  const e = electronStatus && typeof electronStatus === 'object' ? electronStatus : null;
  if (!b && !e) {
    return null;
  }
  const eAvail = typeof e?.available === 'boolean' ? e.available : undefined;
  const bAvail = typeof b?.available === 'boolean' ? b.available : undefined;
  const available = bAvail !== undefined ? bAvail : eAvail !== undefined ? eAvail : true;
  const keyReset = Boolean(b?.key_reset || e?.keyReset || e?.key_reset);
  const decryptFailures = Number(b?.decrypt_failures ?? e?.decrypt_failures ?? 0) || 0;
  const plaintextFallbackAllowed = Boolean(
    b?.plaintext_fallback_allowed ?? e?.plaintext_fallback_allowed
  );
  const reason = String(b?.reason || e?.reason || '').trim();
  return {
    available,
    key_reset: keyReset,
    decrypt_failures: decryptFailures,
    plaintext_fallback_allowed: plaintextFallbackAllowed,
    reason
  };
}

export function evaluateSafeStorageWarning(status) {
  if (!status || typeof status !== 'object') {
    return null;
  }
  const available = status.available !== false;
  const keyReset = Boolean(status.key_reset || status.keyReset);
  const decryptFailures = Number(status.decrypt_failures || 0) || 0;
  const plaintextFallbackAllowed = Boolean(status.plaintext_fallback_allowed);

  if (available && !keyReset && decryptFailures <= 0) {
    return null;
  }

  const key = `${available}|${keyReset}|${decryptFailures}|${plaintextFallbackAllowed}`;
  if (!available) {
    return plaintextFallbackAllowed
      ? {
          key,
          tone: 'warning',
          title: 'Credential encryption unavailable.',
          message: 'OS safeStorage encryption is unavailable; plaintext fallback override is enabled.'
        }
      : {
          key,
          tone: 'danger',
          title: 'Credential encryption unavailable.',
          message:
            'OS safeStorage encryption is unavailable. Saving API keys is disabled until OS encryption is restored.'
        };
  }

  if (keyReset) {
    const suffix =
      decryptFailures > 0
        ? ` (${decryptFailures} stored secret(s) could not be decrypted.)`
        : '';
    return {
      key,
      tone: 'warning',
      title: 'Encryption key rotated.',
      message: `Master encryption key was reset after a credential mismatch. Re-enter your API keys in Workspace -> AI Engine.${suffix}`
    };
  }

  return {
    key,
    tone: 'warning',
    title: 'Stored credentials unreadable.',
    message: `${decryptFailures} stored API key(s) could not be decrypted. Re-enter your API keys in Workspace -> AI Engine.`
  };
}

function applyAppVersion(rawVersion, store = appStore) {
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
  store.patch({ appVersion: cleanVer });
}

function bindWindowChrome(store = appStore) {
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
        applyAppVersion(ver, store);
      })
      .catch(() => {});
  }

  if (typeof rjMeta?.getPlatform === 'function') {
    void rjMeta
      .getPlatform()
      .then((platform) => {
        if (platform) {
          store.patch({ platform });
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
  let backendSafeStatus = settingsRes?.safe_storage_status || null;
  if (!backendSafeStatus && typeof api.getSecurityStatus === 'function') {
    const secRes = await api.getSecurityStatus().catch(() => null);
    backendSafeStatus = secRes?.safe_storage || null;
  }
  if (backendSafeStatus) {
    patch.safeStorageStatus = mergeSafeStorageStatus(
      backendSafeStatus,
      store.getState().safeStorageStatus
    );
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

export async function bootstrapApp(options = {}) {
  const api = options.api || apiBridge;
  const store = options.store || appStore;
  const healthCheckOptions = options.healthCheckOptions || { maxAttempts: 20, intervalMs: 400 };
  const retryHealthOptions = options.retryHealthOptions || { maxAttempts: 8, intervalMs: 300 };
  const wsOfflineFailureThreshold = Math.max(
    1,
    Number(options.wsOfflineFailureThreshold ?? 2) || 2
  );

  bindWindowChrome(store);
  initGlobalTooltips();
  store.patch({ bridgeStatus: 'connecting', bridgeMessage: 'Connecting' });

  const wsClient =
    options.wsClient ||
    new BridgeWsClient({
      urlBuilder: (jobId = null) => api.buildWsUrl(jobId)
    });

  const autosave = new SettingsAutosave({ api, store, delayMs: 500 });
  const thumbnailLoader = new ThumbnailLoader({ api, maxEntries: 400, maxConcurrency: 4 });

  let retryingBridge = false;
  let restoringBridgeFromMain = false;
  let hasConnectedWsOnce = false;
  let skipNextWsResync = false;
  let resyncSeq = 0;
  let dismissedSafeStorageKey = '';
  let lastBannerSignature = '';
  let destroyed = false;

  const ensureBannersHost = () => {
    let host = document.getElementById('appSystemBanners');
    if (!host) {
      const mainStage = document.getElementById('mainStage');
      if (mainStage) {
        host = document.createElement('div');
        host.className = 'app-system-banners';
        host.id = 'appSystemBanners';
        host.hidden = true;
        mainStage.insertBefore(host, mainStage.firstChild);
      }
    }
    return host;
  };

  async function handleBridgeRestoredFromMain() {
    if (destroyed || retryingBridge || restoringBridgeFromMain) {
      return;
    }
    restoringBridgeFromMain = true;
    const prevStatus = store.getState().bridgeStatus;
    try {
      api.clearCachedToken?.();
      await refreshBootstrapData(api, store);
      if (destroyed) {
        return;
      }
      store.patch({ bridgeStatus: 'connected', bridgeMessage: 'Bridge connected' });
      if (hasConnectedWsOnce && wsClient.getStatus?.() !== 'connected') {
        skipNextWsResync = true;
      }
      await wsClient.connect();
      if (!destroyed && (prevStatus === 'offline' || prevStatus === 'restarting')) {
        showToast('Local backend restored', 'success');
      }
    } finally {
      restoringBridgeFromMain = false;
      if (!destroyed) {
        renderSystemBanners(store.getState());
      }
    }
  }

  async function retryBridgeConnection() {
    if (destroyed || retryingBridge) {
      return;
    }
    retryingBridge = true;
    store.patch({
      bridgeStatus: 'offline',
      bridgeMessage: 'Retrying local backend connection...'
    });
    renderSystemBanners(store.getState());
    try {
      api.clearCachedToken?.();
      if (typeof globalThis.window?.rjMeta?.restartBridge === 'function') {
        await globalThis.window.rjMeta.restartBridge().catch(() => null);
        if (destroyed) {
          return;
        }
        api.clearCachedToken?.();
      }
      const healthPayload = await waitForBridgeHealth(api, retryHealthOptions);
      if (destroyed) {
        return;
      }
      if (healthPayload) {
        if (healthPayload.version && !store.getState().appVersion) {
          applyAppVersion(healthPayload.version, store);
        }
        await refreshBootstrapData(api, store);
        if (destroyed) {
          return;
        }
        store.patch({ bridgeStatus: 'connected', bridgeMessage: 'Bridge connected' });
        if (hasConnectedWsOnce && wsClient.getStatus?.() !== 'connected') {
          skipNextWsResync = true;
        }
        await wsClient.connect();
        showToast('Reconnected to local backend', 'success');
      } else {
        store.patch({ bridgeStatus: 'offline', bridgeMessage: 'Local backend offline' });
        showToast('Local backend is still offline. Check app_debug.log for details.', 'error');
      }
    } finally {
      retryingBridge = false;
      if (!destroyed) {
        renderSystemBanners(store.getState());
      }
    }
  }

  function renderSystemBanners(state) {
    if (destroyed) {
      return;
    }
    const host = ensureBannersHost();
    if (!host) {
      return;
    }

    const isRestarting = state?.bridgeStatus === 'restarting';
    const isOffline = state?.bridgeStatus === 'offline' || isRestarting;
    const safeWarn = evaluateSafeStorageWarning(state?.safeStorageStatus);
    const showSafeWarn = Boolean(safeWarn && safeWarn.key !== dismissedSafeStorageKey);

    const nextSignature = JSON.stringify({
      isOffline,
      isRestarting,
      retryingBridge,
      bridgeMessage: isOffline ? String(state?.bridgeMessage || '') : '',
      safeWarnKey: showSafeWarn ? safeWarn.key : ''
    });

    if (nextSignature === lastBannerSignature) {
      return;
    }
    lastBannerSignature = nextSignature;

    if (!isOffline && !showSafeWarn) {
      host.hidden = true;
      host.innerHTML = '';
      return;
    }

    const blocks = [];
    if (isOffline) {
      const bannerTitle = isRestarting ? 'Local backend restarting.' : 'Local backend offline.';
      const bannerDetail = isRestarting
        ? escapeHtml(state?.bridgeMessage || 'Restarting local backend service...')
        : 'Unable to reach the local service. Check <code>app_debug.log</code> in <code>%LOCALAPPDATA%\\.rjautometadata\\logs\\</code> and retry.';
      const btnDisabledAttr = retryingBridge || isRestarting ? 'disabled' : '';
      const btnLabel = retryingBridge
        ? 'Reconnecting...'
        : isRestarting
          ? 'Restarting...'
          : 'Retry Connection';
      blocks.push(`
        <div class="banner banner--danger app-system-banner" id="bridgeOfflineBanner" role="alert">
          <div class="app-system-banner-content">
            ${renderIcon('xCircle')}
            <div class="app-system-banner-text">
              <strong>${bannerTitle}</strong>
              <span>${bannerDetail}</span>
            </div>
          </div>
          <div class="app-system-banner-actions">
            <button
              type="button"
              class="btn btn--sm btn--danger"
              id="bridgeRetryConnectBtn"
              ${btnDisabledAttr}
            >
              ${renderIcon('refresh')}<span>${btnLabel}</span>
            </button>
          </div>
        </div>
      `);
    }

    if (showSafeWarn && safeWarn) {
      const toneClass = safeWarn.tone === 'danger' ? 'banner--danger' : 'banner--warning';
      const iconName = safeWarn.tone === 'danger' ? 'xCircle' : 'alertTriangle';
      blocks.push(`
        <div class="banner ${toneClass} app-system-banner" id="safeStorageWarningBanner" role="alert">
          <div class="app-system-banner-content">
            ${renderIcon(iconName)}
            <div class="app-system-banner-text">
              <strong>${escapeHtml(safeWarn.title)}</strong>
              <span>${escapeHtml(safeWarn.message)}</span>
            </div>
          </div>
          <div class="app-system-banner-actions">
            <button
              type="button"
              class="btn--ghost btn--sm banner-dismiss"
              id="safeStorageWarningDismissBtn"
              title="Dismiss security warning"
              aria-label="Dismiss security warning"
            >
              ${renderIcon('x')}
            </button>
          </div>
        </div>
      `);
    }

    host.hidden = false;
    host.innerHTML = blocks.join('');

    host.querySelector('#bridgeRetryConnectBtn')?.addEventListener('click', () => {
      void retryBridgeConnection();
    });
    host.querySelector('#safeStorageWarningDismissBtn')?.addEventListener('click', () => {
      if (safeWarn) {
        dismissedSafeStorageKey = safeWarn.key;
      }
      renderSystemBanners(store.getState());
    });
  }

  const unsubBanners = store.subscribe(renderSystemBanners);
  renderSystemBanners(store.getState());

  const electronSafeStatusPromise =
    typeof globalThis.window?.rjMeta?.getSafeStorageStatus === 'function'
      ? Promise.resolve(globalThis.window.rjMeta.getSafeStorageStatus())
          .then((electronSafeStatus) => {
            if (!destroyed && electronSafeStatus && typeof electronSafeStatus === 'object') {
              store.patch({
                safeStorageStatus: mergeSafeStorageStatus(
                  store.getState().safeStorageStatus,
                  electronSafeStatus
                )
              });
            }
            return electronSafeStatus;
          })
          .catch(() => null)
      : Promise.resolve(null);

  const unsubBridgeStatus =
    typeof globalThis.window?.rjMeta?.onBridgeStatus === 'function'
      ? globalThis.window.rjMeta.onBridgeStatus((evt) => {
          if (destroyed || !evt || typeof evt !== 'object') {
            return;
          }
          if (evt.status === 'restarting') {
            api.clearCachedToken?.();
            const msg =
              evt.attempt && evt.maxAttempts
                ? `Restarting local backend (${evt.attempt}/${evt.maxAttempts})...`
                : 'Restarting local backend...';
            store.patch({ bridgeStatus: 'restarting', bridgeMessage: msg });
            return;
          }
          if (evt.status === 'offline') {
            const msg =
              evt.reason === 'restart_budget_exhausted'
                ? 'Local backend stopped after repeated crashes. Check app_debug.log and click Retry Connection.'
                : 'Local backend offline';
            store.patch({ bridgeStatus: 'offline', bridgeMessage: msg });
            return;
          }
          if (evt.status === 'connected') {
            api.clearCachedToken?.();
            if (!retryingBridge) {
              void handleBridgeRestoredFromMain();
            }
          }
        })
      : null;

  const unsubApiUnreachable =
    typeof api.onUnreachable === 'function'
      ? api.onUnreachable(() => {
          if (destroyed) {
            return;
          }
          if (store.getState().bridgeStatus === 'connected') {
            store.patch({
              bridgeStatus: 'offline',
              bridgeMessage: 'Local backend unreachable'
            });
          }
        })
      : null;

  function refreshResultsAndJobsForEvent(jobId, { includeItems = false } = {}) {
    if (destroyed || !jobId) {
      return;
    }
    if (includeItems && typeof api.listJobs === 'function') {
      void api
        .listJobs({ limit: 50, offset: 0 })
        .then((jobsRes) => {
          if (!destroyed && Array.isArray(jobsRes?.jobs)) {
            store.patch({ jobs: jobsRes.jobs });
          }
        })
        .catch(() => {});
    }
    const curState = store.getState();
    if (curState.route !== 'results' && Number(curState.results?.selectedJobId) === Number(jobId)) {
      if (includeItems && typeof api.listJobItems === 'function') {
        void Promise.all([
          api.listJobItems(jobId, { limit: 5000, offset: 0 }),
          api.getJobExports(jobId).catch(() => null)
        ])
          .then(([itemsRes, expRes]) => {
            if (destroyed || Number(store.getState().results?.selectedJobId) !== Number(jobId)) {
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
              store.patchResults(patch);
            }
          })
          .catch(() => {});
      } else if (typeof api.getJobExports === 'function') {
        void api
          .getJobExports(jobId)
          .then((expRes) => {
            if (
              !destroyed &&
              Number(store.getState().results?.selectedJobId) === Number(jobId) &&
              Array.isArray(expRes?.files)
            ) {
              store.patchResults({ exports: expRes.files });
            }
          })
          .catch(() => {});
      }
    }
  }

  async function resyncStateOnReconnect() {
    if (destroyed) {
      return;
    }
    const seq = ++resyncSeq;
    const startState = store.getState();
    const activeJobId = startState.activeJob?.id ?? null;
    const selectedJobId = startState.results?.selectedJobId ?? null;
    const fetchActiveItemsSeparate = Boolean(activeJobId) && typeof api.listJobItems === 'function';
    const fetchSelectedItemsSeparate =
      Boolean(selectedJobId) &&
      Number(selectedJobId) !== Number(activeJobId) &&
      typeof api.listJobItems === 'function';

    try {
      const [jobsRes, depsRes, dlRes, freshJob, activeItemsRes, selectedItemsRes, selectedExportsRes] =
        await Promise.all([
          typeof api.listJobs === 'function'
            ? api.listJobs({ limit: 50, offset: 0 }).catch(() => null)
            : Promise.resolve(null),
          typeof api.getDependencies === 'function'
            ? api.getDependencies().catch(() => null)
            : Promise.resolve(null),
          typeof api.getDownloadStatus === 'function'
            ? api.getDownloadStatus().catch(() => null)
            : Promise.resolve(null),
          activeJobId && typeof api.getJob === 'function'
            ? api.getJob(activeJobId).catch(() => null)
            : Promise.resolve(null),
          fetchActiveItemsSeparate
            ? api.listJobItems(activeJobId, { limit: 5000, offset: 0 }).catch(() => null)
            : Promise.resolve(null),
          fetchSelectedItemsSeparate
            ? api.listJobItems(selectedJobId, { limit: 5000, offset: 0 }).catch(() => null)
            : Promise.resolve(null),
          selectedJobId && typeof api.getJobExports === 'function'
            ? api.getJobExports(selectedJobId).catch(() => null)
            : Promise.resolve(null)
        ]);

      if (destroyed || seq !== resyncSeq) {
        return;
      }

      const curState = store.getState();
      const statePatch = {};
      if (Array.isArray(jobsRes?.jobs)) {
        statePatch.jobs = jobsRes.jobs;
      }
      if (depsRes && typeof depsRes === 'object') {
        statePatch.dependencies = depsRes.dependencies || depsRes.tools || depsRes;
      }
      if (dlRes && typeof dlRes === 'object') {
        statePatch.downloadStatus = dlRes.downloads || dlRes;
      }

      if (activeJobId && freshJob && Number(curState.activeJob?.id) === Number(activeJobId)) {
        const nextItems = Array.isArray(activeItemsRes?.items)
          ? activeItemsRes.items
          : curState.activeItems;
        store.setActiveJob(freshJob, nextItems);
        if (Array.isArray(statePatch.jobs)) {
          statePatch.jobs = statePatch.jobs.some((j) => Number(j.id) === Number(freshJob.id))
            ? statePatch.jobs.map((j) => (Number(j.id) === Number(freshJob.id) ? freshJob : j))
            : [freshJob, ...statePatch.jobs];
        }
      }

      if (Object.keys(statePatch).length > 0) {
        store.patch(statePatch);
      }

      const currentSelectedId = store.getState().results?.selectedJobId ?? null;
      if (selectedJobId && Number(currentSelectedId) === Number(selectedJobId)) {
        const effectiveItemsRes =
          Number(selectedJobId) === Number(activeJobId) ? activeItemsRes : selectedItemsRes;
        const resultsPatch = {};
        if (Array.isArray(effectiveItemsRes?.items)) {
          resultsPatch.items = effectiveItemsRes.items;
          resultsPatch.total = effectiveItemsRes?.total ?? effectiveItemsRes.items.length;
        }
        if (Array.isArray(selectedExportsRes?.files)) {
          resultsPatch.exports = selectedExportsRes.files;
        }
        if (Object.keys(resultsPatch).length > 0) {
          store.patchResults(resultsPatch);
        }
      }
    } catch {
      // Non-fatal resync failure; live WS/next refresh will recover
    }
  }

  wsClient.on('reconnect_scheduled', (info) => {
    if (destroyed || !hasConnectedWsOnce) {
      return;
    }
    const consecutiveFailures = Number(info?.consecutiveFailures || 0);
    if (
      consecutiveFailures >= wsOfflineFailureThreshold &&
      store.getState().bridgeStatus === 'connected'
    ) {
      store.patch({
        bridgeStatus: 'offline',
        bridgeMessage: 'Lost connection to local backend'
      });
    }
  });

  wsClient.on('status', (wsStatus) => {
    store.patch({ wsStatus });
    if (wsStatus === 'connected') {
      if (store.getState().bridgeStatus !== 'connected') {
        store.patch({ bridgeStatus: 'connected', bridgeMessage: 'Bridge connected' });
      }
      if (hasConnectedWsOnce) {
        if (skipNextWsResync) {
          skipNextWsResync = false;
        } else {
          void resyncStateOnReconnect();
        }
      } else {
        skipNextWsResync = false;
      }
      hasConnectedWsOnce = true;
    }
  });
  wsClient.on('message', (evt) => {
    store.applyWsEvent(evt);
    if (evt?.type === 'csv_export' && evt.job_id) {
      refreshResultsAndJobsForEvent(evt.job_id, { includeItems: false });
    } else if (evt?.type === 'job_finished' && evt.job_id) {
      refreshResultsAndJobsForEvent(evt.job_id, { includeItems: true });
    } else if (evt?.type === 'connected' && Array.isArray(evt.recent_events)) {
      const activeId = store.getState().activeJob?.id ?? null;
      const selectedId = store.getState().results?.selectedJobId ?? null;
      const finishedJobIds = new Set();
      const csvExportJobIds = new Set();
      for (const item of evt.recent_events) {
        const jobId = item?.job_id;
        if (!jobId) {
          continue;
        }
        const relevant =
          (activeId !== null && Number(jobId) === Number(activeId)) ||
          (selectedId !== null && Number(jobId) === Number(selectedId));
        if (!relevant) {
          continue;
        }
        if (item.type === 'job_finished') {
          finishedJobIds.add(Number(jobId));
        } else if (item.type === 'csv_export') {
          csvExportJobIds.add(Number(jobId));
        }
      }
      for (const id of finishedJobIds) {
        refreshResultsAndJobsForEvent(id, { includeItems: true });
      }
      for (const id of csvExportJobIds) {
        if (!finishedJobIds.has(id)) {
          refreshResultsAndJobsForEvent(id, { includeItems: false });
        }
      }
    }
  });

  const viewRoot = document.getElementById('appViewRoot');
  const router = new AppRouter({
    rootEl: viewRoot,
    store,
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
    store,
    api,
    wsClient,
    router,
    autosave,
    thumbnailLoader,
    refreshAll: () => refreshBootstrapData(api, store)
  };
  router.context = context;

  document.querySelectorAll('.nav-btn[data-route]').forEach((btn) => {
    btn.addEventListener('click', () => {
      router.navigate(btn.dataset.route || 'workspace');
    });
  });

  const routeHotkeys = { 1: 'workspace', 2: 'results', 3: 'logs', 4: 'settings', 5: 'about' };
  const onKeyDown = (evt) => {
    if ((evt.ctrlKey || evt.metaKey) && !evt.altKey && !evt.shiftKey && routeHotkeys[evt.key]) {
      const modalRoot = document.getElementById('modalRoot');
      if (modalRoot && !modalRoot.hidden) {
        return;
      }
      evt.preventDefault();
      router.navigate(routeHotkeys[evt.key]);
    }
  };
  const onBeforeUnload = () => {
    void autosave.flush();
  };
  globalThis.window?.addEventListener?.('keydown', onKeyDown);
  globalThis.window?.addEventListener?.('beforeunload', onBeforeUnload);

  router.start('workspace');

  const healthPayload = await waitForBridgeHealth(api, healthCheckOptions);
  await electronSafeStatusPromise;
  if (healthPayload) {
    if (healthPayload.version && !store.getState().appVersion) {
      applyAppVersion(healthPayload.version, store);
    }
    store.patch({ bridgeStatus: 'connecting', bridgeMessage: 'Loading' });
    await refreshBootstrapData(api, store);
    store.patch({ bridgeStatus: 'connected', bridgeMessage: 'Bridge connected' });
    await wsClient.connect();
  } else {
    store.patch({ bridgeStatus: 'offline', bridgeMessage: 'Local backend offline' });
  }

  return {
    router,
    wsClient,
    store,
    api,
    autosave,
    thumbnailLoader,
    destroy() {
      destroyed = true;
      unsubBanners();
      unsubBridgeStatus?.();
      unsubApiUnreachable?.();
      router.stop();
      wsClient.disconnect();
      autosave.dispose();
      thumbnailLoader.clear();
      globalThis.window?.removeEventListener?.('keydown', onKeyDown);
      globalThis.window?.removeEventListener?.('beforeunload', onBeforeUnload);
    }
  };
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
