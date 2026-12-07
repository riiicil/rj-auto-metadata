import { renderIcon } from '../components/icons.js';
import { escapeHtml, mountSegmentedControl, mountSwitch } from '../components/custom_controls.js';
import { CustomSelect } from '../components/custom_select.js';
import { openConfirmDialog } from '../components/dialog_modal.js';
import { showToast } from '../components/toast.js';
import { isActiveJobStatus } from '../services/validators.js';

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

function normalizeJobId(raw) {
  const num = Number(raw);
  return Number.isInteger(num) && num > 0 ? num : null;
}

function isJobExecuting(job) {
  return Boolean(job && isActiveJobStatus(job.status));
}

/**
 * Live & persisted session log stream view (#/logs) synced with Results job selection.
 */
export function mountLogsPage(container, ctx) {
  const { store, api } = ctx;
  const cleanupFns = [];

  const initial = store.getState();
  let levelFilter = initial.logsUi?.level || 'ALL';
  let searchFilter = initial.logsUi?.search || '';
  let autoScroll = initial.logsUi?.autoScroll !== false;
  let lastRenderSignature = '';
  let lastJobOptionsSignature = '';
  let lastHydratedJobId = null;
  let disposed = false;
  let hydrateSeq = 0;

  function resolveEffectiveJobId(state) {
    const jobList = Array.isArray(state.jobs) ? state.jobs : [];
    const sortedJobs = [...jobList]
      .filter((job) => job && normalizeJobId(job.id) !== null)
      .sort((a, b) => Number(b.id) - Number(a.id));
    if (sortedJobs.length === 0) {
      return null;
    }
    const candidate =
      normalizeJobId(state.logsUi?.jobId) ??
      normalizeJobId(state.results?.selectedJobId) ??
      normalizeJobId(state.activeJob?.id);
    if (candidate !== null && sortedJobs.some((j) => Number(j.id) === candidate)) {
      return candidate;
    }
    return Number(sortedJobs[0].id);
  }

  let selectedJobId = resolveEffectiveJobId(initial);

  container.innerHTML = `
    <div class="page-shell">
      <div class="studio-toolbar studio-toolbar--wrap">
        <div class="studio-toolbar-group" style="flex-wrap:wrap;">
          <div id="logsJobSelectHost" style="width:240px;"></div>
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
    const jobList = Array.isArray(state.jobs) ? state.jobs : [];
    const sorted = [...jobList]
      .filter((job) => job && normalizeJobId(job.id) !== null)
      .sort((a, b) => Number(b.id) - Number(a.id));

    return sorted.map((job) => {
      const executing = isJobExecuting(job);
      return {
        value: String(job.id),
        label: formatJobOptionLabel(job),
        actionIcon: 'trash',
        actionTitle: executing ? 'Cannot delete a running job' : `Delete Job #${job.id}`,
        actionTone: 'danger',
        actionDisabled: executing
      };
    });
  }

  function resolveJobUidForFilter(state, targetId) {
    if (targetId === null) {
      return '';
    }
    const matchedJob = (state.jobs || []).find((j) => Number(j?.id) === Number(targetId));
    return String(matchedJob?.job_uid || '');
  }

  function getJobScopedLogs(state, targetId) {
    if (targetId === null) {
      return [];
    }
    const targetJobUid = resolveJobUidForFilter(state, targetId);
    if (typeof store.getJobLogs === 'function') {
      return store.getJobLogs(targetId, targetJobUid);
    }
    const allLogs = state.logs || [];
    const targetStr = String(targetId);
    return allLogs.filter((entry) => {
      const entryDbId = entry?.db_job_id != null ? String(entry.db_job_id) : '';
      const entryUid = String(entry?.job_id || '');
      const matchesDb = entryDbId !== '' && entryDbId === targetStr;
      const matchesUid = targetJobUid !== '' && entryUid === targetJobUid;
      return matchesDb || matchesUid;
    });
  }

  function getFilteredLogs(state) {
    const scoped = getJobScopedLogs(state, selectedJobId);
    const q = searchFilter.trim().toLowerCase();

    return scoped.filter((entry) => {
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

  async function hydrateLogs(targetJobId) {
    if (typeof api?.getLogs !== 'function' || disposed || targetJobId === null) {
      return;
    }
    const seq = ++hydrateSeq;
    lastHydratedJobId = targetJobId;
    try {
      const res = await api.getLogs({ job_id: Number(targetJobId), limit: 500 });
      if (disposed || seq !== hydrateSeq) {
        return;
      }
      if (Array.isArray(res?.logs)) {
        lastRenderSignature = '';
        if (typeof store.setJobLogs === 'function') {
          store.setJobLogs(targetJobId, res.logs);
        } else if (res.logs.length > 0) {
          store.mergeLogs(res.logs);
        }
      }
    } catch {
      // Keep live WS logs intact when bridge is temporarily unavailable
    }
  }

  function confirmDeleteJob(targetJob) {
    if (!targetJob || isJobExecuting(targetJob)) {
      return;
    }
    openConfirmDialog({
      title: `Delete Job #${targetJob.id}?`,
      message: 'This deletes the job record and generated item rows from history. Source media and exported CSV files on disk remain untouched.',
      tone: 'danger',
      iconName: 'trash',
      confirmLabel: 'Delete Job',
      confirmIcon: 'trash',
      confirmVariant: 'danger',
      hideCancel: true,
      onConfirm: async () => {
        await api.deleteJob(targetJob.id);
        const cur = store.getState();
        const remaining = (cur.jobs || []).filter((j) => Number(j.id) !== Number(targetJob.id));
        const deletedSelected =
          Number(selectedJobId) === Number(targetJob.id) ||
          Number(cur.results?.selectedJobId) === Number(targetJob.id);
        const deletedWorkspaceJob =
          Number(cur.activeJob?.id) === Number(targetJob.id) ||
          Number(cur.workspace?.lastDisplayedJobId) === Number(targetJob.id);

        store.patch({ jobs: remaining });
        store.removeJobLogs?.(targetJob.id, targetJob.job_uid);
        if (deletedWorkspaceJob) {
          store.clearWorkspaceQueue();
        }
        if (deletedSelected) {
          const sortedRemaining = [...remaining].sort((a, b) => Number(b.id) - Number(a.id));
          const nextId = sortedRemaining[0]?.id ?? null;
          selectedJobId = normalizeJobId(nextId);
          lastHydratedJobId = null;
          lastRenderSignature = '';
          store.patchResults({
            selectedJobId: selectedJobId,
            items: [],
            total: 0,
            exports: [],
            focusItemId: null,
            selectedItemIds: [],
            checkedItemIds: []
          });
          if (selectedJobId !== null) {
            void hydrateLogs(selectedJobId);
          }
        }
        showToast(`Deleted Job #${targetJob.id}`, 'success');
      }
    });
  }

  const jobSelect = new CustomSelect(container.querySelector('#logsJobSelectHost'), {
    id: 'logsJobSelect',
    items: buildJobSelectOptions(initial),
    value: selectedJobId !== null ? String(selectedJobId) : '',
    searchable: true,
    placeholder: (initial.jobs || []).length === 0 ? 'No jobs yet' : 'Select job...',
    onAction: (item) => {
      const targetId = Number(item?.value);
      const targetJob = (store.getState().jobs || []).find((j) => Number(j.id) === targetId);
      confirmDeleteJob(targetJob);
    },
    onChange: (nextVal) => {
      const nextId = normalizeJobId(nextVal);
      if (nextId === null) {
        return;
      }
      selectedJobId = nextId;
      store.patchLogsUi({ jobId: nextId });
      lastRenderSignature = '';
      renderLogs(store.getState());
      void hydrateLogs(nextId);
    }
  });
  cleanupFns.push(() => jobSelect.destroy());

  function renderLogs(state) {
    const jobItems = buildJobSelectOptions(state);
    const resolvedId = resolveEffectiveJobId(state);
    const prevSelected = selectedJobId;
    selectedJobId = resolvedId;

    const jobOptSig = `${jobItems.map((it) => `${it.value}:${it.label}:${it.actionDisabled ? 1 : 0}`).join('|')}|sel:${selectedJobId ?? ''}`;
    if (jobOptSig !== lastJobOptionsSignature) {
      lastJobOptionsSignature = jobOptSig;
      jobSelect.placeholder = jobItems.length === 0 ? 'No jobs yet' : 'Select job...';
      jobSelect.setItems(jobItems, true);
      jobSelect.setValue(selectedJobId !== null ? String(selectedJobId) : '', true);
    }

    if (
      selectedJobId !== null &&
      normalizeJobId(state.logsUi?.jobId) !== selectedJobId
    ) {
      store.patchLogsUi({ jobId: selectedJobId });
      return;
    }

    if (selectedJobId !== null && (selectedJobId !== prevSelected || lastHydratedJobId !== selectedJobId)) {
      void hydrateLogs(selectedJobId);
    }

    const viewport = container.querySelector('#logsViewport');
    const countLabel = container.querySelector('#logsCountLabel');
    const scopedLogs = getJobScopedLogs(state, selectedJobId);
    const filtered = getFilteredLogs(state);
    const head = scopedLogs[0];
    const tail = scopedLogs[scopedLogs.length - 1];
    const hasJobs = jobItems.length > 0;
    const sig = `${hasJobs ? 1 : 0}:${scopedLogs.length}:${filtered.length}:${head?.timestamp || ''}:${head?.message || ''}:${tail?.timestamp || ''}:${tail?.message || ''}:${selectedJobId ?? 'none'}:${levelFilter}:${searchFilter}`;
    if (sig === lastRenderSignature) {
      return;
    }
    lastRenderSignature = sig;

    if (countLabel) {
      countLabel.textContent = `${filtered.length} / ${scopedLogs.length} entries`;
    }
    if (!viewport) {
      return;
    }

    viewport.classList.toggle('is-empty', filtered.length === 0);

    if (!hasJobs) {
      viewport.innerHTML = `<div class="empty-state logs-empty-state">No jobs yet. Run a batch in Workspace to view job logs here.</div>`;
      return;
    }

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
  if (selectedJobId !== null && lastHydratedJobId !== selectedJobId) {
    void hydrateLogs(selectedJobId);
  }

  return () => {
    disposed = true;
    cleanupFns.forEach((fn) => fn());
  };
}
