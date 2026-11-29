import { renderIcon } from '../components/icons.js';
import { escapeHtml, mountStepper } from '../components/custom_controls.js';
import { showToast } from '../components/toast.js';
import { NUMERIC_BOUNDS } from '../services/validators.js';

const TOOL_METADATA = [
  { id: 'exiftool', name: 'ExifTool', purpose: 'IPTC/XMP embedding for JPG, PNG, MP4, MOV' },
  { id: 'ghostscript', name: 'Ghostscript', purpose: 'EPS and Adobe Illustrator (-dSAFER) rasterizer' },
  { id: 'ffmpeg', name: 'FFmpeg', purpose: 'Uniform multi-frame video sampler' }
];

const ACTIVE_DOWNLOAD_STATES = new Set([
  'connecting',
  'starting',
  'pending',
  'downloading',
  'extracting',
  'installing',
  'verifying',
  'running'
]);

function resolveDownloadPhaseLabel(dlState, isPendingLocal) {
  if (isPendingLocal || dlState === 'connecting' || dlState === 'starting' || dlState === 'pending') {
    return 'Connecting';
  }
  if (dlState === 'extracting' || dlState === 'installing') {
    return 'Extracting';
  }
  if (dlState === 'verifying') {
    return 'Verifying';
  }
  return 'Downloading';
}

function resolveProgressButtonLabel(dl) {
  const raw = dl?.progress ?? dl?.percent;
  const parsed = Number.parseFloat(String(raw ?? '').replace('%', '').trim());
  if (Number.isFinite(parsed) && parsed > 0) {
    return `${Math.round(parsed)}%`;
  }
  return '...';
}

/**
 * Mount the 2-tab global Settings view (Vision & Defaults | External Tools & Runtime).
 */
export function mountSettingsPage(container, ctx) {
  const { store, api, autosave, router, refreshAll } = ctx;
  const cleanupFns = [];

  let activeTab = store.getState().settingsTab === 'tools' ? 'tools' : 'vision';
  let pollTimer = null;
  let pendingToolId = null;

  container.innerHTML = `
    <div class="page-shell">
      <div class="centered-topbar">
        <div class="topbar-tabs" role="tablist" aria-label="Settings tabs">
          <button type="button" class="topbar-tab" id="setTabVisionBtn" role="tab" data-tab="vision">
            ${renderIcon('sliders')}<span>Vision &amp; Defaults</span>
          </button>
          <button type="button" class="topbar-tab" id="setTabToolsBtn" role="tab" data-tab="tools">
            ${renderIcon('wrench')}<span>External Tools &amp; Runtime</span>
          </button>
        </div>
      </div>

      <div class="page-scroll">
        <div class="rc-settings-pane">
          <div id="setVisionPane" style="display:flex;flex-direction:column;gap:20px;">
            <section class="rc-settings-section">
              <div class="rc-settings-section-head">
                <div>
                  <div class="rc-settings-section-title">Vision Media Prep &amp; Global Defaults</div>
                  <div class="rc-settings-section-desc">Changes autosave automatically to SQLite settings</div>
                </div>
              </div>

              <div class="rc-settings-panel">
                <div class="rc-settings-row">
                  <div class="rc-settings-row-info">
                    <span class="rc-settings-row-label">Vision Max Edge (px)</span>
                    <span class="rc-settings-row-desc">Longest edge resize cap sent to AI vision models (512-2048 px)</span>
                  </div>
                  <div class="rc-settings-row-control" style="width:140px;" id="setMaxEdgeHost"></div>
                </div>

                <div class="rc-settings-row">
                  <div class="rc-settings-row-info">
                    <span class="rc-settings-row-label">Vision JPEG Quality</span>
                    <span class="rc-settings-row-desc">Encoding quality for AI vision frame preparation (50-95)</span>
                  </div>
                  <div class="rc-settings-row-control" style="width:140px;" id="setJpegQualityHost"></div>
                </div>
              </div>
            </section>

            <section class="rc-settings-section">
              <div class="rc-settings-section-head">
                <div>
                  <div class="rc-settings-section-title">Workspace Studio &amp; Migration</div>
                  <div class="rc-settings-section-desc">AI Engine providers, keys, models, and prompt bounds autosave inside Workspace</div>
                </div>
              </div>

              <div class="rc-settings-panel">
                <div class="rc-settings-row">
                  <div class="rc-settings-row-info">
                    <span class="rc-settings-row-label">AI Engine &amp; Pipeline Settings</span>
                    <span class="rc-settings-row-desc">Configure API keys, models, output directory, and platform export toggles</span>
                  </div>
                  <div class="rc-settings-row-control">
                    <button type="button" class="btn btn--sm" id="setGoWorkspaceBtn">Open Workspace</button>
                  </div>
                </div>

                <div class="rc-settings-row">
                  <div class="rc-settings-row-info">
                    <span class="rc-settings-row-label">Import Legacy v3 Config</span>
                    <span class="rc-settings-row-desc">Migrate settings from a legacy v3 rjmetadata_config.json without writing plaintext secrets back</span>
                  </div>
                  <div class="rc-settings-row-control">
                    <button type="button" class="btn btn--sm" id="setImportLegacyBtn">
                      ${renderIcon('upload')}<span>Import Legacy Config</span>
                    </button>
                  </div>
                </div>
              </div>
            </section>
          </div>

          <div id="setToolsPane" style="display:flex;flex-direction:column;gap:20px;" hidden>
            <section class="rc-settings-section">
              <div class="rc-settings-section-head">
                <div>
                  <div class="rc-settings-section-title">External CLI Dependencies</div>
                  <div class="rc-settings-section-desc">On-demand local tools installed into %LOCALAPPDATA%\\RJ Auto Metadata\\tools\\</div>
                </div>
                <button type="button" class="btn btn--sm" id="setRefreshDepsBtn">
                  ${renderIcon('refresh')}<span>Refresh Status</span>
                </button>
              </div>

              <div class="rc-dep-table-wrap">
                <table class="rc-dep-table">
                  <colgroup>
                    <col style="width:28%;" />
                    <col style="width:30%;" />
                    <col style="width:12%;" />
                    <col style="width:15%;" />
                    <col style="width:15%;" />
                  </colgroup>
                  <thead>
                    <tr>
                      <th>Tool</th>
                      <th>Path</th>
                      <th>Version</th>
                      <th>Status</th>
                      <th>Action</th>
                    </tr>
                  </thead>
                  <tbody id="setDepsTbody"></tbody>
                </table>
              </div>
            </section>

            <section class="rc-settings-section">
              <div class="rc-settings-section-head">
                <div>
                  <div class="rc-settings-section-title">App Data &amp; Diagnostic Logs</div>
                  <div class="rc-settings-section-desc">Open the rotating diagnostic log directory in Explorer (%LOCALAPPDATA%\\.rjautometadata\\logs)</div>
                </div>
              </div>

              <div class="rc-settings-panel">
                <div class="rc-settings-row">
                  <div class="rc-settings-row-info">
                    <span class="rc-settings-row-label">Diagnostic Logs Directory</span>
                    <span class="rc-settings-row-desc">Inspect local session logs and backend diagnostics</span>
                  </div>
                  <div class="rc-settings-row-control">
                    <button type="button" class="btn btn--sm" id="setOpenLogsBtn">
                      ${renderIcon('folderOpen')}<span>Open Logs Folder</span>
                    </button>
                  </div>
                </div>
              </div>
            </section>
          </div>
        </div>
      </div>

      <footer class="hud-footer">
        <div class="hud-footer-meta">
          <span class="hud-stats-badge is-ready" id="setFooterBadge">
            <span class="hud-status-dot" aria-hidden="true"></span>
            <span id="setFooterStatus">0 / 3 external tools ready</span>
          </span>
          <span class="autosave-pill" id="setAutosavePill" data-state="idle" hidden></span>
        </div>
        <div class="hud-footer-actions"></div>
      </footer>
    </div>
  `;

  function setTab(nextTab) {
    activeTab = nextTab === 'tools' ? 'tools' : 'vision';
    store.patch({ settingsTab: activeTab });
    renderAll(store.getState());
  }

  function renderAutosavePill(state) {
    const pill = container.querySelector('#setAutosavePill');
    if (!pill) {
      return;
    }
    const status = state.autosaveStatus || 'idle';
    pill.dataset.state = status;
    pill.hidden = status === 'idle';
    pill.textContent =
      status === 'saving'
        ? 'Saving...'
        : status === 'saved'
          ? 'Saved'
          : status === 'error'
            ? 'Save Error'
            : '';
  }

  function renderDepsTable(state) {
    const tbody = container.querySelector('#setDepsTbody');
    const footerStatus = container.querySelector('#setFooterStatus');
    const footerBadge = container.querySelector('#setFooterBadge');
    const deps = state.dependencies || {};
    const dlMap = state.downloadStatus || {};

    let readyCount = 0;
    for (const tool of TOOL_METADATA) {
      const info = deps[tool.id] || {};
      if (info.installed || info.available) {
        readyCount += 1;
      }
    }
    if (footerStatus) {
      footerStatus.textContent = `${readyCount} / ${TOOL_METADATA.length} external tools ready`;
    }
    if (footerBadge) {
      footerBadge.className = `hud-stats-badge ${readyCount === TOOL_METADATA.length ? 'is-ready' : 'is-warn'}`;
    }

    if (!tbody) {
      return;
    }

    const anyDownloading =
      Boolean(pendingToolId) ||
      TOOL_METADATA.some((t) => {
        const entry = dlMap[t.id] || {};
        const st = String(entry.state || entry.status || '').trim().toLowerCase();
        return ACTIVE_DOWNLOAD_STATES.has(st);
      });

    tbody.innerHTML = TOOL_METADATA.map((tool) => {
      const info = deps[tool.id] || {};
      const dl = dlMap[tool.id] || {};
      const dlState = String(dl.state || dl.status || '').trim().toLowerCase();
      const isPendingLocal = pendingToolId === tool.id;
      const isDownloading = isPendingLocal || ACTIVE_DOWNLOAD_STATES.has(dlState);
      const installed = Boolean(info.installed ?? info.available);
      const errorMsg = dl.error || info.error || '';
      const resolvedPath = String(info.path || info.executable || '').trim() || '-';
      const versionText = String(info.version || '').trim() || '-';

      let statusBadge;
      let actionHtml;
      if (isDownloading) {
        const phaseLabel = resolveDownloadPhaseLabel(dlState, isPendingLocal);
        const progressLabel = resolveProgressButtonLabel(dl);
        statusBadge = `<span class="status-dot-badge status-dot-badge--amber">${escapeHtml(phaseLabel)}</span>`;
        actionHtml = `
          <button
            type="button"
            class="btn btn--sm btn--dep-progress tabular-nums"
            data-dep-state="downloading"
            style="white-space:nowrap;"
            disabled
          >
            ${renderIcon('refreshCw', 'icon is-spinning')}<span>${escapeHtml(progressLabel)}</span>
          </button>
        `;
      } else if (installed) {
        statusBadge = `<span class="status-dot-badge status-dot-badge--green">Installed</span>`;
        actionHtml = `
          <button
            type="button"
            class="btn btn--sm btn--dep-installed"
            data-dep-state="installed"
            style="white-space:nowrap;"
            disabled
            title="Already installed"
          >
            ${renderIcon('check')}<span>Installed</span>
          </button>
        `;
      } else if (dlState === 'failed' || dlState === 'error') {
        statusBadge = `<span class="status-dot-badge status-dot-badge--red">Failed</span>`;
        actionHtml = `
          <button
            type="button"
            class="btn btn--sm"
            data-download-tool="${tool.id}"
            data-dep-state="failed"
            style="white-space:nowrap;"
            ${anyDownloading ? 'disabled' : ''}
          >
            ${renderIcon('rotateCcw')}<span>Retry</span>
          </button>
        `;
      } else {
        statusBadge = `<span class="status-dot-badge status-dot-badge--amber">Missing</span>`;
        actionHtml = `
          <button
            type="button"
            class="btn btn--sm btn--teal"
            data-download-tool="${tool.id}"
            data-dep-state="missing"
            style="white-space:nowrap;"
            ${anyDownloading ? 'disabled' : ''}
          >
            ${renderIcon('download')}<span>Download</span>
          </button>
        `;
      }

      return `
        <tr data-tool-row="${tool.id}">
          <td>
            <div style="font-weight:600;color:var(--text-primary);">${escapeHtml(tool.name)}</div>
            <div style="font-size:11px;color:var(--text-muted);">${escapeHtml(tool.purpose)}</div>
            ${errorMsg ? `<div style="font-size:11px;color:var(--status-red);margin-top:2px;">${escapeHtml(errorMsg)}</div>` : ''}
          </td>
          <td class="mono" style="font-size:11px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${escapeHtml(resolvedPath)}">${escapeHtml(resolvedPath)}</td>
          <td class="mono" style="font-size:11px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${escapeHtml(versionText)}">${escapeHtml(versionText)}</td>
          <td>${statusBadge}</td>
          <td>${actionHtml}</td>
        </tr>
      `;
    }).join('');

    tbody.querySelectorAll('[data-download-tool]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (btn.disabled) {
          return;
        }
        const toolId = btn.dataset.downloadTool;
        if (toolId) {
          void triggerDownload(toolId);
        }
      });
    });

    const anyActive = Object.values(dlMap).some((entry) => {
      const st = String(entry?.state || entry?.status || '').trim().toLowerCase();
      return ACTIVE_DOWNLOAD_STATES.has(st);
    });
    if (anyActive && !pollTimer) {
      pollTimer = setInterval(() => {
        void pollDownloadProgress();
      }, 800);
    } else if (!anyActive && pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
  }

  async function pollDownloadProgress() {
    try {
      const [dlRes, depRes] = await Promise.all([
        api.getDownloadStatus().catch(() => null),
        api.getDependencies().catch(() => null)
      ]);
      const patch = {};
      if (dlRes && typeof dlRes === 'object') {
        patch.downloadStatus = dlRes.downloads || dlRes;
      }
      if (depRes && typeof depRes === 'object') {
        patch.dependencies = depRes.dependencies || depRes.tools || depRes;
      }
      if (Object.keys(patch).length > 0) {
        store.patch(patch);
      }
    } catch {
      // Ignore transient poll errors
    }
  }

  async function triggerDownload(toolId) {
    const currentDlMap = store.getState().downloadStatus || {};
    const alreadyActive =
      Boolean(pendingToolId) ||
      TOOL_METADATA.some((t) => {
        const entry = currentDlMap[t.id] || {};
        const st = String(entry.state || entry.status || '').trim().toLowerCase();
        return ACTIVE_DOWNLOAD_STATES.has(st);
      });
    if (alreadyActive) {
      return;
    }
    pendingToolId = toolId;
    renderDepsTable(store.getState());
    try {
      await api.downloadTool(toolId, false);
      showToast(`Started ${toolId} installation`, 'info');
    } catch (err) {
      showToast(err?.detail || err?.message || `Failed to start ${toolId} download`, 'error');
    } finally {
      pendingToolId = null;
      await pollDownloadProgress();
      renderDepsTable(store.getState());
    }
  }

  const maxEdgeStepper = mountStepper(container.querySelector('#setMaxEdgeHost'), {
    id: 'setMaxEdgeInput',
    min: NUMERIC_BOUNDS.vision_max_edge_px[0],
    max: NUMERIC_BOUNDS.vision_max_edge_px[1],
    step: 64,
    value: store.getState().settings?.vision_max_edge_px ?? 1024,
    onChange: (val) => {
      if (autosave) {
        void autosave.queuePatch({ vision_max_edge_px: val });
      }
    }
  });
  cleanupFns.push(() => maxEdgeStepper.destroy());

  const jpegQualityStepper = mountStepper(container.querySelector('#setJpegQualityHost'), {
    id: 'setJpegQualityInput',
    min: NUMERIC_BOUNDS.vision_jpeg_quality[0],
    max: NUMERIC_BOUNDS.vision_jpeg_quality[1],
    step: 1,
    value: store.getState().settings?.vision_jpeg_quality ?? 82,
    onChange: (val) => {
      if (autosave) {
        void autosave.queuePatch({ vision_jpeg_quality: val });
      }
    }
  });
  cleanupFns.push(() => jpegQualityStepper.destroy());

  container.querySelector('#setTabVisionBtn')?.addEventListener('click', () => setTab('vision'));
  container.querySelector('#setTabToolsBtn')?.addEventListener('click', () => setTab('tools'));

  container.querySelector('#setGoWorkspaceBtn')?.addEventListener('click', () => {
    router?.navigate?.('workspace');
  });

  container.querySelector('#setRefreshDepsBtn')?.addEventListener('click', async () => {
    try {
      const [depRes, dlRes] = await Promise.all([
        api.getDependencies(),
        api.getDownloadStatus().catch(() => null)
      ]);
      store.patch({
        dependencies: depRes?.dependencies || depRes?.tools || (depRes && typeof depRes === 'object' ? depRes : {}),
        downloadStatus: dlRes?.downloads || (dlRes && typeof dlRes === 'object' ? dlRes : {})
      });
      showToast('Dependency status refreshed', 'success');
    } catch (err) {
      showToast(err?.detail || err?.message || 'Failed to inspect dependencies', 'error');
    }
  });

  container.querySelector('#setOpenLogsBtn')?.addEventListener('click', async () => {
    try {
      await api.openLogsFolder();
    } catch (err) {
      showToast(err?.detail || err?.message || 'Failed to open logs folder', 'error');
    }
  });

  container.querySelector('#setImportLegacyBtn')?.addEventListener('click', async () => {
    if (!window.rjMeta?.selectFile) {
      showToast('Desktop file picker unavailable outside Electron', 'warning');
      return;
    }
    const chosen = await window.rjMeta.selectFile(['json']);
    if (!chosen) {
      return;
    }
    try {
      const res = await api.importLegacySettings({ source_path: chosen, overwrite: true });
      if (res?.settings) {
        store.setSettings(res.settings);
      }
      if (typeof refreshAll === 'function') {
        await refreshAll();
      }
      showToast('Imported legacy v3 configuration cleanly', 'success');
    } catch (err) {
      showToast(err?.detail || err?.message || 'Legacy config import failed', 'error');
    }
  });

  function renderAll(state) {
    if (state.settingsTab === 'tools' || state.settingsTab === 'vision') {
      activeTab = state.settingsTab;
    }

    container.querySelector('#setTabVisionBtn')?.classList.toggle('is-active', activeTab === 'vision');
    container.querySelector('#setTabToolsBtn')?.classList.toggle('is-active', activeTab === 'tools');
    container.querySelector('#setVisionPane').hidden = activeTab !== 'vision';
    container.querySelector('#setToolsPane').hidden = activeTab !== 'tools';

    const settings = state.settings || {};
    maxEdgeStepper.setValue(settings.vision_max_edge_px ?? 1024);
    jpegQualityStepper.setValue(settings.vision_jpeg_quality ?? 82);

    renderAutosavePill(state);
    renderDepsTable(state);
  }

  const unsub = store.subscribe(renderAll);
  cleanupFns.push(unsub);
  renderAll(store.getState());
  void pollDownloadProgress();

  return () => {
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
    cleanupFns.forEach((fn) => fn());
  };
}
