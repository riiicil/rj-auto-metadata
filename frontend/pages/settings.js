import { renderIcon } from '../components/icons.js';
import { escapeHtml, mountStepper } from '../components/custom_controls.js';
import { openConfirmDialog } from '../components/dialog_modal.js';
import { showToast } from '../components/toast.js';
import { NUMERIC_BOUNDS } from '../services/validators.js';

const TOOL_METADATA = [
  { id: 'exiftool', name: 'ExifTool', purpose: 'IPTC/XMP embedding for JPG, PNG, PSD, MP4, MOV' },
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
 * Mount the consolidated single-page global Settings view.
 */
export function mountSettingsPage(container, ctx) {
  const { store, api, autosave } = ctx;
  const cleanupFns = [];

  let disposed = false;
  let pollTimer = null;
  let pendingToolId = null;
  let resetBusy = false;

  container.innerHTML = `
    <div class="page-shell">
      <div class="page-scroll">
        <div class="rc-settings-pane">
          <section class="rc-settings-section">
            <div class="rc-settings-section-head">
              <div>
                <div class="rc-settings-section-title">Vision Media Prep &amp; Global Defaults</div>
                <div class="rc-settings-section-desc">Changes autosave automatically</div>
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
                <div class="rc-settings-section-title">External CLI Dependencies</div>
                <div class="rc-settings-section-desc">On-demand local tools installed into %LOCALAPPDATA%\\.rjautometadata\\tools\\</div>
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
                <div class="rc-settings-section-title">Maintenance &amp; Reset</div>
                <div class="rc-settings-section-desc">Open diagnostic logs, restore default settings, or wipe all local app data</div>
              </div>
            </div>

            <div class="rc-settings-panel">
              <div class="rc-settings-row">
                <div class="rc-settings-row-info">
                  <span class="rc-settings-row-label">Diagnostic Logs Directory</span>
                  <span class="rc-settings-row-desc">Inspect local session logs and backend diagnostics (%LOCALAPPDATA%\\.rjautometadata\\logs)</span>
                </div>
                <div class="rc-settings-row-control">
                  <button type="button" class="btn btn--sm" id="setOpenLogsBtn">
                    ${renderIcon('folderOpen')}<span>Open Logs Folder</span>
                  </button>
                </div>
              </div>

              <div class="rc-settings-row">
                <div class="rc-settings-row-info">
                  <span class="rc-settings-row-label">Reset Settings</span>
                  <span class="rc-settings-row-desc">Restore AI providers, API keys, Workspace parameters, and Vision defaults back to factory values</span>
                </div>
                <div class="rc-settings-row-control">
                  <button type="button" class="btn btn--sm" id="setResetSettingsBtn">
                    ${renderIcon('rotateCcw')}<span>Reset Settings</span>
                  </button>
                </div>
              </div>

              <div class="rc-settings-row">
                <div class="rc-settings-row-info">
                  <span class="rc-settings-row-label">Factory Reset</span>
                  <span class="rc-settings-row-desc">Wipe all persisted jobs, results, logs, settings, caches, and AppData tools (keeps source media and output folders)</span>
                </div>
                <div class="rc-settings-row-control">
                  <button type="button" class="btn btn--sm btn--danger" id="setFactoryResetBtn">
                    ${renderIcon('trash')}<span>Factory Reset</span>
                  </button>
                </div>
              </div>
            </div>
          </section>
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
    if (disposed) {
      return;
    }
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
            disabled
            title="Installed"
            aria-label="Installed"
          >
            ${renderIcon('check')}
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
    if (!disposed && anyActive && !pollTimer) {
      pollTimer = setInterval(() => {
        void pollDownloadProgress();
      }, 800);
    } else if ((!anyActive || disposed) && pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
  }

  async function pollDownloadProgress() {
    if (disposed) {
      return;
    }
    try {
      const [dlRes, depRes] = await Promise.all([
        api.getDownloadStatus().catch(() => null),
        api.getDependencies().catch(() => null)
      ]);
      if (disposed) {
        return;
      }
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
    if (disposed) {
      return;
    }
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
      if (!disposed) {
        showToast(`Started ${toolId} installation`, 'info');
      }
    } catch (err) {
      if (!disposed) {
        showToast(err?.detail || err?.message || `Failed to start ${toolId} download`, 'error');
      }
    } finally {
      pendingToolId = null;
      if (disposed) {
        return;
      }
      await pollDownloadProgress();
      if (disposed) {
        return;
      }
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

  container.querySelector('#setRefreshDepsBtn')?.addEventListener('click', async () => {
    try {
      const [depRes, dlRes] = await Promise.all([
        api.getDependencies(),
        api.getDownloadStatus().catch(() => null)
      ]);
      if (disposed) {
        return;
      }
      store.patch({
        dependencies: depRes?.dependencies || depRes?.tools || (depRes && typeof depRes === 'object' ? depRes : {}),
        downloadStatus: dlRes?.downloads || (dlRes && typeof dlRes === 'object' ? dlRes : {})
      });
      showToast('Dependency status refreshed', 'success');
    } catch (err) {
      if (!disposed) {
        showToast(err?.detail || err?.message || 'Failed to inspect dependencies', 'error');
      }
    }
  });

  container.querySelector('#setOpenLogsBtn')?.addEventListener('click', async () => {
    try {
      await api.openLogsFolder();
    } catch (err) {
      if (!disposed) {
        showToast(err?.detail || err?.message || 'Failed to open logs folder', 'error');
      }
    }
  });

  container.querySelector('#setResetSettingsBtn')?.addEventListener('click', () => {
    if (disposed || resetBusy) {
      return;
    }
    openConfirmDialog({
      title: 'Reset All Settings?',
      message:
        'All saved AI provider keys, Workspace Inspector parameters, prompt bounds, and Vision Media Prep defaults will be restored to default values. Job history, results, and AppData tools are preserved.',
      tone: 'warning',
      iconName: 'rotateCcw',
      confirmLabel: 'Reset Settings',
      confirmVariant: 'warning',
      cancelLabel: 'Cancel',
      onConfirm: async () => {
        resetBusy = true;
        try {
          await autosave?.cancel?.();
          const res = await api.resetSettings();
          store.resetUiPreferences?.();
          if (res?.settings) {
            store.setSettings(res.settings);
          }
          if (!disposed && typeof api.getProviders === 'function') {
            const provRes = await api.getProviders().catch(() => null);
            if (!disposed && Array.isArray(provRes?.providers)) {
              store.patch({ providers: provRes.providers });
            }
          }
          if (!disposed) {
            showToast('Settings restored to defaults', 'success');
          }
        } catch (err) {
          if (!disposed) {
            showToast(err?.detail || err?.message || 'Failed to reset settings', 'error');
          }
          throw err;
        } finally {
          resetBusy = false;
        }
      }
    });
  });

  container.querySelector('#setFactoryResetBtn')?.addEventListener('click', () => {
    if (disposed || resetBusy) {
      return;
    }
    openConfirmDialog({
      title: 'Factory Reset All App Data?',
      message:
        'This permanently deletes all job history, generated metadata, diagnostic logs, saved settings, API keys, thumbnail caches, and AppData-installed CLI tools. Your original media files, output folders, and system PATH binaries remain untouched.',
      detailsHtml: `
        <div class="rc-inline-note rc-inline-note--warning">
          ${renderIcon('alertTriangle')}
          <span>This action cannot be undone.</span>
        </div>
      `,
      tone: 'danger',
      iconName: 'alertTriangle',
      confirmLabel: 'Wipe All App Data',
      confirmVariant: 'danger',
      cancelLabel: 'Cancel',
      onConfirm: async () => {
        resetBusy = true;
        try {
          await autosave?.cancel?.();
          const res = await api.factoryReset();
          ctx.thumbnailLoader?.clear?.();
          store.resetAllState?.(res?.settings);
          if (!disposed) {
            const resetPatch = {};
            if (res?.dependencies && typeof res.dependencies === 'object') {
              resetPatch.dependencies = res.dependencies;
            }
            if (res?.downloads && typeof res.downloads === 'object') {
              resetPatch.downloadStatus = res.downloads;
            }
            if (Object.keys(resetPatch).length > 0) {
              store.patch(resetPatch);
            }
            if (typeof ctx.refreshAll === 'function') {
              await ctx.refreshAll().catch(() => {});
            } else {
              const [provRes] = await Promise.all([
                typeof api.getProviders === 'function'
                  ? api.getProviders().catch(() => null)
                  : Promise.resolve(null),
                pollDownloadProgress()
              ]);
              if (!disposed && Array.isArray(provRes?.providers)) {
                store.patch({ providers: provRes.providers });
              }
            }
            if (!disposed) {
              showToast('Factory reset complete', 'success');
            }
          }
        } catch (err) {
          if (!disposed) {
            showToast(err?.detail || err?.message || 'Failed to factory reset app data', 'error');
          }
          throw err;
        } finally {
          resetBusy = false;
        }
      }
    });
  });

  function renderAll(state) {
    if (disposed) {
      return;
    }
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
    disposed = true;
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
    cleanupFns.forEach((fn) => fn());
  };
}
