import { renderIcon } from '../components/icons.js';
import { escapeHtml, mountSegmentedControl, mountSwitch } from '../components/custom_controls.js';
import { showToast } from '../components/toast.js';

/**
 * Live session log stream view (#/logs) isolated from Workspace.
 */
export function mountLogsPage(container, ctx) {
  const { store, api, router } = ctx;
  const cleanupFns = [];

  const initial = store.getState();
  let levelFilter = initial.logsUi?.level || 'ALL';
  let searchFilter = initial.logsUi?.search || '';
  let autoScroll = initial.logsUi?.autoScroll !== false;
  let lastRenderSignature = '';

  container.innerHTML = `
    <div class="page-shell">
      <div class="studio-toolbar studio-toolbar--wrap">
        <div class="studio-toolbar-group" style="flex-wrap:wrap;">
          <div id="logsLevelHost" style="width:280px;"></div>
          <div class="rc-search-wrap" style="width:260px;">
            ${renderIcon('search')}
            <input
              type="text"
              class="input-control"
              id="logsSearchInput"
              placeholder="Filter session log messages..."
              value="${escapeHtml(searchFilter)}"
            />
          </div>
        </div>
        <div class="studio-toolbar-group">
          <div id="logsAutoScrollHost"></div>
          <button type="button" class="btn btn--sm" id="logsCopyBtn">${renderIcon('copy')}<span>Copy</span></button>
          <button type="button" class="btn btn--sm" id="logsClearBtn">${renderIcon('trash')}<span>Clear</span></button>
        </div>
      </div>

      <div class="page-scroll" style="padding:14px 16px;">
        <div class="logs-viewport tabular-nums" id="logsViewport"></div>
      </div>

      <footer class="hud-footer">
        <div class="hud-footer-meta">
          <span class="hud-stats-badge is-ready" id="logsFooterBadge">
            <span class="hud-status-dot" aria-hidden="true"></span>
            <span id="logsCountLabel">0 / 0 entries</span>
          </span>
          <span class="badge" id="logsWsBadge">WS: disconnected</span>
        </div>
        <div class="hud-footer-actions">
          <button type="button" class="btn btn--sm" id="logsOpenFolderBtn">
            ${renderIcon('folderOpen')}<span>Open Logs Folder</span>
          </button>
          <button type="button" class="btn btn--sm" id="logsOpenSettingsToolsBtn">
            ${renderIcon('wrench')}<span>External Tools &amp; Runtime</span>
          </button>
        </div>
      </footer>
    </div>
  `;

  function getFilteredLogs(state) {
    const allLogs = state.logs || [];
    const q = searchFilter.trim().toLowerCase();
    return allLogs.filter((entry) => {
      const lvl = String(entry.level || 'INFO').toUpperCase();
      if (levelFilter !== 'ALL' && lvl !== levelFilter) {
        return false;
      }
      if (q) {
        const haystack = `${lvl} ${entry.job_id || ''} ${entry.message || ''}`.toLowerCase();
        if (!haystack.includes(q)) {
          return false;
        }
      }
      return true;
    });
  }

  function renderLogs(state) {
    const viewport = container.querySelector('#logsViewport');
    const countLabel = container.querySelector('#logsCountLabel');
    const wsBadge = container.querySelector('#logsWsBadge');
    const allLogs = state.logs || [];
    const filtered = getFilteredLogs(state);
    const tail = allLogs[allLogs.length - 1];
    const sig = `${allLogs.length}:${filtered.length}:${tail?.timestamp || ''}:${tail?.message || ''}:${levelFilter}:${searchFilter}:${state.wsStatus}`;
    if (sig === lastRenderSignature) {
      return;
    }
    lastRenderSignature = sig;

    if (countLabel) {
      countLabel.textContent = `${filtered.length} / ${allLogs.length} entries`;
    }
    if (wsBadge) {
      const wsSt = String(state.wsStatus || 'disconnected');
      wsBadge.textContent = `WS: ${wsSt}`;
      wsBadge.className = `badge badge--${wsSt === 'connected' ? 'green' : wsSt === 'reconnecting' ? 'amber' : 'neutral'}`;
    }
    if (!viewport) {
      return;
    }

    if (filtered.length === 0) {
      viewport.innerHTML = `<div class="empty-state">No live session logs match the active filters yet.</div>`;
      return;
    }

    viewport.innerHTML = filtered
      .map((entry) => {
        const level = String(entry.level || 'INFO').toUpperCase();
        const cls =
          level === 'ERROR' || level === 'CRITICAL'
            ? 'error'
            : level === 'WARNING' || level === 'WARN'
              ? 'warning'
              : 'info';
        const timePart = entry.timestamp ? String(entry.timestamp).slice(11, 19) : '--:--:--';
        return `
          <div class="log-line log-line--${cls}">
            <span class="log-line-time">${escapeHtml(timePart)}</span>
            <span>[${escapeHtml(level)}]</span>
            ${entry.job_id ? `<span class="badge badge--neutral">#${escapeHtml(String(entry.job_id))}</span>` : ''}
            <span>${escapeHtml(entry.message || '')}</span>
          </div>
        `;
      })
      .join('');

    if (autoScroll) {
      viewport.scrollTop = viewport.scrollHeight;
    }
  }

  const levelControl = mountSegmentedControl(container.querySelector('#logsLevelHost'), {
    id: 'logsLevelSegmented',
    items: ['ALL', 'INFO', 'WARNING', 'ERROR'],
    value: levelFilter,
    onChange: (nextLevel) => {
      levelFilter = nextLevel;
      store.patchLogsUi({ level: levelFilter });
      renderLogs(store.getState());
    }
  });
  cleanupFns.push(() => levelControl.destroy());

  const autoScrollSwitch = mountSwitch(container.querySelector('#logsAutoScrollHost'), {
    id: 'logsAutoScrollSwitch',
    label: 'Auto-scroll',
    checked: autoScroll,
    onChange: (checked) => {
      autoScroll = checked;
      store.patchLogsUi({ autoScroll: checked });
      if (checked) {
        lastRenderSignature = '';
        renderLogs(store.getState());
      }
    }
  });
  cleanupFns.push(() => autoScrollSwitch.destroy());

  container.querySelector('#logsSearchInput')?.addEventListener('input', (evt) => {
    searchFilter = evt.target.value;
    store.patchLogsUi({ search: searchFilter });
    renderLogs(store.getState());
  });

  container.querySelector('#logsCopyBtn')?.addEventListener('click', async () => {
    const filtered = getFilteredLogs(store.getState());
    if (filtered.length === 0) {
      showToast('No log entries to copy', 'warning');
      return;
    }
    const text = filtered
      .map((e) => `[${String(e.timestamp || '').slice(11, 19)}] [${e.level || 'INFO'}] ${e.message || ''}`)
      .join('\n');
    try {
      await globalThis.navigator?.clipboard?.writeText?.(text);
      showToast(`Copied ${filtered.length} log entries`, 'success');
    } catch {
      showToast('Clipboard copy failed', 'error');
    }
  });

  container.querySelector('#logsClearBtn')?.addEventListener('click', () => {
    store.clearLogs();
  });

  container.querySelector('#logsOpenFolderBtn')?.addEventListener('click', async () => {
    try {
      await api.openLogsFolder();
    } catch (err) {
      showToast(err?.detail || err?.message || 'Failed to open logs folder', 'error');
    }
  });

  container.querySelector('#logsOpenSettingsToolsBtn')?.addEventListener('click', () => {
    store.patch({ settingsTab: 'tools' });
    router?.navigate?.('settings');
  });

  const unsub = store.subscribe(renderLogs);
  cleanupFns.push(unsub);
  renderLogs(store.getState());

  return () => {
    cleanupFns.forEach((fn) => fn());
  };
}
