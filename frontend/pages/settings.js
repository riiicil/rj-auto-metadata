import { renderIcon } from '../components/icons.js';
import { escapeHtml, mountStepper } from '../components/custom_controls.js';
import { showToast } from '../components/toast.js';
import { NUMERIC_BOUNDS } from '../services/validators.js';

const TOOL_METADATA = [
  { id: 'exiftool', name: 'ExifTool', purpose: 'IPTC/XMP embedding for JPG, PNG, MP4, MOV' },
  { id: 'ghostscript', name: 'Ghostscript', purpose: 'EPS and Adobe Illustrator (-dSAFER) rasterizer' },
  { id: 'ffmpeg', name: 'FFmpeg', purpose: 'Uniform multi-frame video sampler' }
];

/**
 * Mount the 2-tab global Settings view (Vision & Defaults | External Tools & Runtime).
 */
export function mountSettingsPage(container, ctx) {
  const { store, api, autosave, router, refreshAll } = ctx;
  const cleanupFns = [];

  let activeTab = store.getState().settingsTab === 'tools' ? 'tools' : 'vision';
  let pollTimer = null;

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
        <div class="settings-centered-container">
          <div id="setVisionPane" style="display:flex;flex-direction:column;gap:14px;">
            <section class="card" style="display:flex;flex-direction:column;gap:14px;">
              <div>
                <div class="card-title">Vision Media Prep &amp; Global Defaults</div>
                <div class="card-subtitle">Changes autosave automatically to SQLite settings</div>
              </div>

              <div class="settings-two-col">
                <div class="field-group">
                  <span class="field-label">Vision Max Edge (px)</span>
                  <div id="setMaxEdgeHost"></div>
                  <span class="field-hint">Longest edge resize cap sent to AI vision models (512-2048 px)</span>
                </div>

                <div class="field-group">
                  <span class="field-label">Vision JPEG Quality</span>
                  <div id="setJpegQualityHost"></div>
                  <span class="field-hint">Encoding quality for AI vision frame preparation (50-95)</span>
                </div>
              </div>

              <div class="field-group" style="max-width:260px;">
                <label class="field-label" for="setCountry123rfInput">123RF Country Code</label>
                <input
                  type="text"
                  class="input-control mono"
                  id="setCountry123rfInput"
                  maxlength="4"
                  placeholder="ID"
                />
                <span class="field-hint">ISO 3166-1 alpha-2 country column written in 123RF CSV exports</span>
              </div>

              <div class="banner banner--info">
                ${renderIcon('cpu')}
                <span style="flex:1;">AI Engine providers, API keys, models, prompt bounds, output folder, and platform toggles live inside the Workspace Studio Inspector and autosave there as well.</span>
                <button type="button" class="btn btn--sm" id="setGoWorkspaceBtn">Open Workspace</button>
              </div>
            </section>

            <section class="card" style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;">
              <div>
                <div class="card-title">Import Legacy v3 Config</div>
                <div class="card-subtitle">Migrate settings from a legacy v3 rjmetadata_config.json without writing plaintext secrets back</div>
              </div>
              <button type="button" class="btn" id="setImportLegacyBtn">
                ${renderIcon('upload')}<span>Import Legacy Config</span>
              </button>
            </section>
          </div>

          <div id="setToolsPane" style="display:flex;flex-direction:column;gap:14px;" hidden>
            <section class="card" style="display:flex;flex-direction:column;gap:12px;">
              <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;">
                <div>
                  <div class="card-title">External CLI Dependencies</div>
                  <div class="card-subtitle">On-demand local tools installed into %LOCALAPPDATA%\RJ Auto Metadata\tools\</div>
                </div>
                <button type="button" class="btn btn--sm" id="setRefreshDepsBtn">
                  ${renderIcon('refresh')}<span>Refresh Status</span>
                </button>
              </div>

              <table class="rc-dep-table">
                <thead>
                  <tr>
                    <th>Tool</th>
                    <th>Status</th>
                    <th>Version / Source</th>
                    <th>Resolved Path</th>
                    <th style="width:120px;">Action</th>
                  </tr>
                </thead>
                <tbody id="setDepsTbody"></tbody>
              </table>
            </section>

            <section class="card" style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;">
              <div>
                <div class="card-title">App Data &amp; Diagnostic Logs</div>
                <div class="card-subtitle">Open the rotating diagnostic log directory in Explorer (%LOCALAPPDATA%\.rjautometadata\logs)</div>
              </div>
              <button type="button" class="btn" id="setOpenLogsBtn">
                ${renderIcon('folderOpen')}<span>Open Logs Folder</span>
              </button>
            </section>
          </div>
        </div>
      </div>

      <footer class="hud-footer">
        <div class="hud-footer-meta">
          <span class="autosave-pill" id="setAutosavePill" data-state="idle">Autosave ready</span>
          <span class="mono tabular-nums" id="setFooterStatus">0 / 3 external tools ready</span>
        </div>
        <div class="hud-footer-actions">
          <button type="button" class="btn btn--sm" id="setViewLiveLogsBtn">
            ${renderIcon('terminal')}<span>Live Logs</span>
          </button>
        </div>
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
    pill.textContent =
      status === 'saving'
        ? 'Saving...'
        : status === 'saved'
          ? 'Saved'
          : status === 'error'
            ? 'Save Error'
            : 'Autosave ready';
  }

  function renderDepsTable(state) {
    const tbody = container.querySelector('#setDepsTbody');
    const footerStatus = container.querySelector('#setFooterStatus');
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

    if (!tbody) {
      return;
    }

    tbody.innerHTML = TOOL_METADATA.map((tool) => {
      const info = deps[tool.id] || {};
      const dl = dlMap[tool.id] || {};
      const dlState = String(dl.state || dl.status || '').toLowerCase();
      const isDownloading = dlState === 'downloading' || dlState === 'extracting' || dlState === 'running';
      const installed = Boolean(info.installed ?? info.available);
      const errorMsg = dl.error || info.error || '';

      let statusBadge = installed
        ? `<span class="status-dot-badge status-dot-badge--green">Installed</span>`
        : `<span class="status-dot-badge status-dot-badge--amber">Missing</span>`;
      if (isDownloading) {
        const rawProgress = dl.progress ?? dl.percent;
        const pctLabel =
          typeof rawProgress === 'string' && rawProgress.trim()
            ? ` ${rawProgress.trim()}`
            : Number.isFinite(Number(rawProgress))
              ? ` ${Math.round(Number(rawProgress))}%`
              : '';
        statusBadge = `<span class="status-dot-badge status-dot-badge--teal">Installing${escapeHtml(pctLabel)}</span>`;
      } else if (dlState === 'error' || dlState === 'failed') {
        statusBadge = `<span class="status-dot-badge status-dot-badge--red">Error</span>`;
      }

      const verSrc = [info.version, info.source].filter(Boolean).join(' · ') || '-';
      const resolvedPath = info.path || info.executable || '-';

      return `
        <tr data-tool-row="${tool.id}">
          <td>
            <div style="font-weight:600;color:var(--text-primary);">${escapeHtml(tool.name)}</div>
            <div style="font-size:11px;color:var(--text-muted);">${escapeHtml(tool.purpose)}</div>
            ${errorMsg ? `<div style="font-size:11px;color:var(--status-red);margin-top:2px;">${escapeHtml(errorMsg)}</div>` : ''}
          </td>
          <td>${statusBadge}</td>
          <td class="mono" style="font-size:11px;">${escapeHtml(verSrc)}</td>
          <td class="mono" style="font-size:11px;max-width:220px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${escapeHtml(resolvedPath)}">${escapeHtml(resolvedPath)}</td>
          <td>
            <button
              type="button"
              class="btn btn--sm ${installed ? '' : 'btn--primary'}"
              data-download-tool="${tool.id}"
              data-force-download="${installed ? '1' : '0'}"
              ${isDownloading ? 'disabled' : ''}
            >
              ${renderIcon('download')}<span>${isDownloading ? 'Working...' : installed ? 'Reinstall' : 'Download'}</span>
            </button>
          </td>
        </tr>
      `;
    }).join('');

    tbody.querySelectorAll('[data-download-tool]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const toolId = btn.dataset.downloadTool;
        const force = btn.dataset.forceDownload === '1';
        void triggerDownload(toolId, force);
      });
    });

    const anyActive = Object.values(dlMap).some((entry) => {
      const st = String(entry?.state || entry?.status || '').toLowerCase();
      return st === 'downloading' || st === 'extracting' || st === 'running';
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

  async function triggerDownload(toolId, force) {
    try {
      await api.downloadTool(toolId, force);
      showToast(`Started ${toolId} installation`, 'info');
      await pollDownloadProgress();
    } catch (err) {
      showToast(err?.detail || err?.message || `Failed to start ${toolId} download`, 'error');
      await pollDownloadProgress();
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

  const countryInput = container.querySelector('#setCountry123rfInput');
  countryInput.value = store.getState().settings?.country_123rf || 'ID';
  countryInput.addEventListener('input', () => {
    const clean = countryInput.value.toUpperCase().replace(/[^A-Z]/g, '').slice(0, 4);
    countryInput.value = clean;
    if (autosave) {
      void autosave.queuePatch({ country_123rf: clean || 'ID' });
    }
  });

  container.querySelector('#setTabVisionBtn')?.addEventListener('click', () => setTab('vision'));
  container.querySelector('#setTabToolsBtn')?.addEventListener('click', () => setTab('tools'));

  container.querySelector('#setGoWorkspaceBtn')?.addEventListener('click', () => {
    router?.navigate?.('workspace');
  });

  container.querySelector('#setViewLiveLogsBtn')?.addEventListener('click', () => {
    router?.navigate?.('logs');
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
    if (document.activeElement !== countryInput) {
      countryInput.value = settings.country_123rf || 'ID';
    }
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
