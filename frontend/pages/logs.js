import { renderIcon } from '../components/icons.js';
import { escapeHtml, mountSegmentedControl, mountSwitch } from '../components/custom_controls.js';
import { CustomSelect } from '../components/custom_select.js';
import { showToast } from '../components/toast.js';

function formatLogTimestamp(rawTimestamp) {
  const raw = String(rawTimestamp || '').trim();
  if (!raw) {
    return '[--:--:--]';
  }
  const normalized = raw.replace('T', ' ').replace(/Z$/, '');
  return `[${normalized.slice(0, 23)}]`;
}

const LEADING_LOG_PREFIX_RE = /^(?:\[[^\]]+\]\s*)+/;

export function formatUiLogMessage(rawMessage) {
  const raw = String(rawMessage || '').trim();
  if (!raw) {
    return '';
  }
  const stripped = raw.replace(LEADING_LOG_PREFIX_RE, '').trim();
  return stripped || raw;
}

/**
 * Live session log stream view (#/logs) isolated from Workspace.
 */
export function mountLogsPage(container, ctx) {
  const { store, api } = ctx;
  const cleanupFns = [];

  const initial = store.getState();
  let jobFilter = initial.logsUi?.jobId || 'all';
  let levelFilter = initial.logsUi?.level || 'ALL';
  let searchFilter = initial.logsUi?.search || '';
  let autoScroll = initial.logsUi?.autoScroll !== false;
  let lastRenderSignature = '';
  let lastJobOptionsSignature = '';
  let disposed = false;
  let hydrateSeq = 0;

  container.innerHTML = `
    <div class="page-shell">
      <div class="studio-toolbar studio-toolbar--wrap">
        <div class="studio-toolbar-group" style="flex-wrap:wrap;">
          <div id="logsJobSelectHost" style="width:220px;"></div>
          <div id="logsLevelHost" style="width:280px;"></div>
          <div class="rc-search-wrap" style="width:240px;">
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
        </div>
        <div class="hud-footer-actions">
          <button type="button" class="btn btn--sm" id="logsOpenFolderBtn">
            ${renderIcon('folderOpen')}<span>Open Logs Folder</span>
          </button>
        </div>
      </footer>
    </div>
  `;

  function formatJobOptionLabel(job) {
    const labelSource = job?.output_dir || job?.input_dir || job?.label || job?.job_uid || `Job #${job.id}`;
    const shortName = String(labelSource).split(/[\\/]/).filter(Boolean).pop() || `Job #${job.id}`;
    return `#${job.id} · ${shortName} (${job.completed_items ?? 0}/${job.total_items ?? 0})`;
  }

  function buildJobSelectOptions(state) {
    const byId = new Map();
    const jobList = Array.isArray(state.jobs) ? state.jobs : [];
    for (const job of jobList) {
      if (job && job.id != null) {
        byId.set(String(job.id), {
          id: Number(job.id),
          label: formatJobOptionLabel(job)
        });
      }
    }
    const logs = Array.isArray(state.logs) ? state.logs : [];
    for (const entry of logs) {
      if (entry?.db_job_id != null && !byId.has(String(entry.db_job_id))) {
        byId.set(String(entry.db_job_id), {
          id: Number(entry.db_job_id),
          label: `#${entry.db_job_id} · ${String(entry.job_id || `Job #${entry.db_job_id}`).trim()}`
        });
      }
    }

    const sorted = Array.from(byId.values()).sort((a, b) => b.id - a.id);
    const items = [{ value: 'all', label: 'All Jobs' }];
    for (const row of sorted) {
      items.push({
        value: String(row.id),
        label: row.label
      });
    }
    return items;
  }

  function resolveJobUidForFilter(state, selectedVal) {
    const clean = String(selectedVal || 'all');
    if (!clean || clean === 'all') {
      return '';
    }
    const numId = Number(clean);
    const matchedJob = (state.jobs || []).find((j) => Number(j?.id) === numId);
    return String(matchedJob?.job_uid || '');
  }

  function getFilteredLogs(state) {
    const allLogs = state.logs || [];
    const q = searchFilter.trim().toLowerCase();
    const targetJobId = String(jobFilter || 'all');
    const targetJobUid = resolveJobUidForFilter(state, targetJobId);

    return allLogs.filter((entry) => {
      if (targetJobId !== 'all') {
        const entryDbId = entry?.db_job_id != null ? String(entry.db_job_id) : '';
        const entryUid = String(entry?.job_id || '');
        const matchesDb = entryDbId !== '' && entryDbId === targetJobId;
        const matchesUid = targetJobUid !== '' && entryUid === targetJobUid;
        if (!matchesDb && !matchesUid) {
          return false;
        }
      }

      const lvl = String(entry.level || 'INFO').toUpperCase();
      if (levelFilter === 'ERROR') {
        if (lvl !== 'ERROR' && lvl !== 'CRITICAL') {
          return false;
        }
      } else if (levelFilter === 'WARNING') {
        if (lvl !== 'WARNING' && lvl !== 'WARN') {
          return false;
        }
      } else if (levelFilter === 'INFO') {
        if (lvl !== 'INFO' && lvl !== 'SUCCESS') {
          return false;
        }
      } else if (levelFilter !== 'ALL' && lvl !== levelFilter) {
        return false;
      }

      if (q) {
        const haystack = `${lvl} ${entry.job_id || ''} ${entry.db_job_id ?? ''} ${entry.message || ''}`.toLowerCase();
        if (!haystack.includes(q)) {
          return false;
        }
      }
      return true;
    });
  }

  async function hydrateLogs(selectedJobVal) {
    if (typeof api?.getLogs !== 'function' || disposed) {
      return;
    }
    const seq = ++hydrateSeq;
    const clean = String(selectedJobVal || 'all');
    const query =
      clean !== 'all' && Number.isFinite(Number(clean)) && Number(clean) > 0
        ? { job_id: Number(clean), limit: 500 }
        : { limit: 500 };
    try {
      const res = await api.getLogs(query);
      if (disposed || seq !== hydrateSeq) {
        return;
      }
      if (Array.isArray(res?.logs) && res.logs.length > 0) {
        lastRenderSignature = '';
        store.mergeLogs(res.logs);
      }
    } catch {
      // Keep live WS logs intact when bridge is temporarily unavailable
    }
  }

  const jobSelect = new CustomSelect(container.querySelector('#logsJobSelectHost'), {
    items: buildJobSelectOptions(initial),
    value: String(jobFilter || 'all'),
    searchable: true,
    placeholder: 'All Jobs',
    onChange: (nextJobId) => {
      jobFilter = String(nextJobId || 'all');
      store.patchLogsUi({ jobId: jobFilter });
      lastRenderSignature = '';
      renderLogs(store.getState());
      void hydrateLogs(jobFilter);
    }
  });
  cleanupFns.push(() => jobSelect.destroy());

  function renderLogs(state) {
    const jobItems = buildJobSelectOptions(state);
    const jobOptSig = jobItems.map((it) => `${it.value}:${it.label}`).join('|');
    if (jobOptSig !== lastJobOptionsSignature) {
      lastJobOptionsSignature = jobOptSig;
      jobSelect.setItems(jobItems, true);
      if (jobFilter !== 'all' && !jobItems.some((it) => it.value === String(jobFilter))) {
        jobFilter = 'all';
        store.patchLogsUi({ jobId: 'all' });
      }
      jobSelect.setValue(String(jobFilter || 'all'), true);
    }

    const viewport = container.querySelector('#logsViewport');
    const countLabel = container.querySelector('#logsCountLabel');
    const allLogs = state.logs || [];
    const filtered = getFilteredLogs(state);
    const tail = allLogs[allLogs.length - 1];
    const sig = `${allLogs.length}:${filtered.length}:${tail?.timestamp || ''}:${tail?.message || ''}:${jobFilter}:${levelFilter}:${searchFilter}`;
    if (sig === lastRenderSignature) {
      return;
    }
    lastRenderSignature = sig;

    if (countLabel) {
      countLabel.textContent = `${filtered.length} / ${allLogs.length} entries`;
    }
    if (!viewport) {
      return;
    }

    viewport.classList.toggle('is-empty', filtered.length === 0);

    if (filtered.length === 0) {
      viewport.innerHTML = `<div class="empty-state logs-empty-state">No logs match the active filters yet.</div>`;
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
              : level === 'SUCCESS'
                ? 'success'
                : 'info';
        const timePart = formatLogTimestamp(entry.timestamp);
        const cleanMsg = formatUiLogMessage(entry.message || '');
        return `
          <div class="log-line log-line--${cls}" data-level="${escapeHtml(level)}">
            <span class="log-line-time">${escapeHtml(timePart)}</span>
            <span class="log-line-message">${escapeHtml(cleanMsg)}</span>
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
      .map((e) => `${formatLogTimestamp(e.timestamp)} [${e.level || 'INFO'}] ${e.message || ''}`)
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

  const unsub = store.subscribe(renderLogs);
  cleanupFns.push(unsub);
  renderLogs(store.getState());
  void hydrateLogs(jobFilter);

  return () => {
    disposed = true;
    cleanupFns.forEach((fn) => fn());
  };
}
