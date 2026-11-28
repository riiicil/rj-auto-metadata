import { renderIcon } from '../components/icons.js';
import { CustomSelect } from '../components/custom_select.js';
import { escapeHtml, formatByteSize, mountSwitch } from '../components/custom_controls.js';
import { openItemDetailModal } from '../components/item_detail_modal.js';
import { showToast } from '../components/toast.js';
import {
  ADOBE_CATEGORIES,
  EXPORT_PLATFORMS,
  isActiveJobStatus,
  normalizeStatusBadge
} from '../services/validators.js';

export function mountResultsPage(container, ctx) {
  const { store, api } = ctx;
  const cleanupFns = [];

  const initial = store.getState();
  let selectedJobId =
    initial.results.selectedJobId ?? initial.activeJob?.id ?? initial.jobs?.[0]?.id ?? null;
  let searchFilter = initial.results.filters?.search || '';
  let statusFilter = initial.results.filters?.status || '';
  let mediaFilter = initial.results.filters?.media_type || '';
  let selectedPlatforms = new Set(
    initial.results.selectedPlatforms?.length
      ? initial.results.selectedPlatforms
      : EXPORT_PLATFORMS.map((p) => p.id)
  );
  let exportAutoCategory = Boolean(initial.settings?.auto_kategori ?? true);
  let country123rf = String(initial.settings?.country_123rf || 'ID');
  let items = initial.results.items || [];
  let totalItems = initial.results.total || 0;
  let exportFiles = initial.results.exports || [];
  let exportErrorMsg = '';
  let exportSuccessMsg = '';
  let searchDebounce = null;

  container.innerHTML = `
    <div class="page-shell">
      <div style="padding:12px 16px;border-bottom:1px solid var(--border-hairline);background:var(--bg-surface);">
        <div class="results-toolbar">
          <div id="resJobSelectHost"></div>
          <input type="text" class="input-control" id="resSearchInput" placeholder="Search filename, title, or keywords..." value="${escapeHtml(searchFilter)}" />
          <div id="resStatusSelectHost"></div>
          <div id="resMediaSelectHost"></div>
          <div style="display:flex;align-items:center;gap:6px;">
            <button type="button" class="btn btn--sm" id="resRefreshBtn">${renderIcon('refresh')}<span>Refresh</span></button>
            <button type="button" class="btn btn--sm" id="resOpenOutputBtn">${renderIcon('folderOpen')}<span>Output</span></button>
            <button type="button" class="btn btn--danger btn--sm" id="resDeleteJobBtn">${renderIcon('trash')}<span>Delete Job</span></button>
          </div>
        </div>
      </div>

      <div class="results-layout">
        <section class="card items-table-card">
          <div class="items-table-header">
            <span class="section-title">Persisted Asset Metadata</span>
            <span class="badge badge--neutral" id="resItemsTotalBadge">0 assets</span>
          </div>
          <div class="items-table-scroll">
            <table class="data-table">
              <thead>
                <tr>
                  <th>Filename</th>
                  <th>Type</th>
                  <th>Status</th>
                  <th>EXIF</th>
                  <th>Title</th>
                  <th>KW</th>
                  <th>Categories</th>
                </tr>
              </thead>
              <tbody id="resItemsTbody"></tbody>
            </table>
          </div>
        </section>

        <aside class="card-elevated" style="display:flex;flex-direction:column;gap:12px;overflow-y:auto;">
          <div class="section-heading" style="margin-bottom:0;">
            <span class="section-title">6-Platform CSV Export</span>
            <span class="badge badge--teal" id="resSelectedPlatformsBadge">6/6</span>
          </div>

          <div class="csv-platform-list" id="resPlatformsHost"></div>

          <div class="field-group">
            <label class="field-label" for="resCountryInput">123RF Country Code</label>
            <input type="text" class="input-control mono" id="resCountryInput" maxlength="10" value="${escapeHtml(country123rf)}" />
          </div>

          <div id="resAutoCatHost"></div>
          <div id="resExportOutcomeHost"></div>

          <button type="button" class="btn btn--primary" id="resExportBtn">
            ${renderIcon('download')}<span>Export Selected CSVs</span>
          </button>
        </aside>
      </div>
    </div>
  `;

  function buildJobOptions() {
    const jobs = store.getState().jobs || [];
    return jobs.map((job) => ({
      value: String(job.id),
      label: `#${job.id} ${job.label || job.job_uid || ''}`.trim(),
      meta: `${job.status} (${job.completed_items ?? 0}/${job.total_items ?? 0})`
    }));
  }

  const jobSelect = new CustomSelect(container.querySelector('#resJobSelectHost'), {
    items: buildJobOptions(),
    value: selectedJobId ? String(selectedJobId) : '',
    placeholder: 'Select a batch job',
    searchable: true,
    onChange: (val) => {
      selectedJobId = val ? Number(val) : null;
      store.patchResults({ selectedJobId });
      void loadSelectedJobData();
    }
  });
  cleanupFns.push(() => jobSelect.destroy());

  const statusSelect = new CustomSelect(container.querySelector('#resStatusSelectHost'), {
    items: [
      { value: '', label: 'All statuses' },
      { value: 'completed', label: 'Completed' },
      { value: 'failed', label: 'Failed' },
      { value: 'skipped', label: 'Skipped' },
      { value: 'cancelled', label: 'Cancelled' },
      { value: 'queued', label: 'Queued' }
    ],
    value: statusFilter,
    onChange: (val) => {
      statusFilter = val;
      store.patchResults({ filters: { search: searchFilter, status: statusFilter, media_type: mediaFilter } });
      void loadJobItemsOnly();
    }
  });
  cleanupFns.push(() => statusSelect.destroy());

  const mediaSelect = new CustomSelect(container.querySelector('#resMediaSelectHost'), {
    items: [
      { value: '', label: 'All types' },
      { value: 'image', label: 'Images' },
      { value: 'vector', label: 'Vectors' },
      { value: 'video', label: 'Videos' }
    ],
    value: mediaFilter,
    onChange: (val) => {
      mediaFilter = val;
      store.patchResults({ filters: { search: searchFilter, status: statusFilter, media_type: mediaFilter } });
      void loadJobItemsOnly();
    }
  });
  cleanupFns.push(() => mediaSelect.destroy());

  const autoCatSwitch = mountSwitch(container.querySelector('#resAutoCatHost'), {
    id: 'resAutoCatSwitch',
    label: 'Resolve Platform Categories',
    checked: exportAutoCategory,
    onChange: (val) => {
      exportAutoCategory = val;
    }
  });
  cleanupFns.push(() => autoCatSwitch.destroy());

  const countryInput = container.querySelector('#resCountryInput');
  countryInput?.addEventListener('input', () => {
    country123rf = countryInput.value.trim() || 'ID';
  });

  function resolveAdobeLabel(catId) {
    const found = ADOBE_CATEGORIES.find((entry) => entry.value === String(catId || ''));
    return found ? found.label : catId || '-';
  }

  function getSelectedJob() {
    const jobs = store.getState().jobs || [];
    return jobs.find((entry) => entry.id === selectedJobId) || null;
  }

  function renderTable() {
    const tbody = container.querySelector('#resItemsTbody');
    const badge = container.querySelector('#resItemsTotalBadge');
    const deleteBtn = container.querySelector('#resDeleteJobBtn');
    const openOutBtn = container.querySelector('#resOpenOutputBtn');
    const exportBtn = container.querySelector('#resExportBtn');

    const selectedJob = getSelectedJob();
    const jobLocked = isActiveJobStatus(selectedJob?.status);
    if (deleteBtn) {
      deleteBtn.disabled = !selectedJob || jobLocked;
    }
    if (openOutBtn) {
      openOutBtn.disabled = !selectedJob?.output_dir;
    }
    if (exportBtn) {
      exportBtn.disabled = !selectedJob || selectedPlatforms.size === 0;
    }

    if (badge) {
      badge.textContent = `${totalItems} assets`;
    }
    if (!tbody) {
      return;
    }
    if (!selectedJobId) {
      tbody.innerHTML = `<tr><td colspan="7" class="empty-state">Select a completed or queued job to inspect items.</td></tr>`;
      return;
    }
    if (items.length === 0) {
      tbody.innerHTML = `<tr><td colspan="7" class="empty-state">No assets matched the current filter criteria.</td></tr>`;
      return;
    }

    tbody.innerHTML = items
      .map((item, idx) => {
        const st = normalizeStatusBadge(item.status);
        const exifTone = item.exif_status === 'written' ? 'green' : item.exif_status === 'failed' ? 'red' : 'neutral';
        const kwCount = Array.isArray(item.keywords) ? item.keywords.length : 0;
        const cats = [
          item.adobe_category_id ? `AS:${resolveAdobeLabel(item.adobe_category_id)}` : '',
          item.shutterstock_category ? `SS:${item.shutterstock_category}` : ''
        ]
          .filter(Boolean)
          .join(' | ');
        return `
          <tr data-res-index="${idx}">
            <td class="mono">${escapeHtml(item.filename)}</td>
            <td><span class="badge badge--neutral">${escapeHtml(item.media_type || '-')}</span></td>
            <td><span class="badge badge--${st.tone}">${escapeHtml(st.label)}</span></td>
            <td><span class="badge badge--${exifTone}">${escapeHtml(item.exif_status || '-')}</span></td>
            <td class="truncate-cell">${escapeHtml(item.title || item.error_message || '-')}</td>
            <td class="mono">${kwCount}</td>
            <td class="truncate-cell">${escapeHtml(cats || '-')}</td>
          </tr>
        `;
      })
      .join('');

    tbody.querySelectorAll('tr[data-res-index]').forEach((row) => {
      row.addEventListener('click', () => {
        const idx = Number(row.dataset.resIndex);
        const item = items[idx];
        const job = getSelectedJob();
        if (!item) {
          return;
        }
        openItemDetailModal({
          item,
          jobLocked: isActiveJobStatus(job?.status),
          onSave: async (itemId, payload) => {
            const updated = await api.patchAsset(itemId, payload);
            items = items.map((entry) => (entry.id === itemId ? updated : entry));
            store.patchResults({ items });
            renderTable();
          }
        });
      });
    });
  }

  function renderPlatformsPanel() {
    const host = container.querySelector('#resPlatformsHost');
    const badge = container.querySelector('#resSelectedPlatformsBadge');
    const outcomeHost = container.querySelector('#resExportOutcomeHost');

    if (badge) {
      badge.textContent = `${selectedPlatforms.size}/${EXPORT_PLATFORMS.length}`;
    }

    if (host) {
      host.innerHTML = EXPORT_PLATFORMS.map((plat) => {
        const fileInfo = exportFiles.find((entry) => entry.platform === plat.id);
        const exists = Boolean(fileInfo?.exists);
        const statusHtml = exists
          ? `<span class="badge badge--green">${formatByteSize(fileInfo.size_bytes)}</span>`
          : `<span class="badge badge--neutral">Not exported</span>`;
        const revealBtn = exists && fileInfo?.path
          ? `<button type="button" class="btn btn--ghost btn--sm res-reveal-csv" data-path="${escapeHtml(fileInfo.path)}" title="Reveal in Folder">${renderIcon('folderOpen')}</button>`
          : '';
        return `
          <div class="csv-platform-row">
            <label class="csv-platform-check">
              <input type="checkbox" class="res-platform-checkbox" data-platform="${plat.id}" ${selectedPlatforms.has(plat.id) ? 'checked' : ''} />
              <div style="display:flex;flex-direction:column;">
                <span style="font-size:12px;font-weight:500;">${escapeHtml(plat.label)}</span>
                <span class="mono" style="font-size:10.5px;color:var(--text-muted);">${escapeHtml(plat.filename)}</span>
              </div>
            </label>
            <div style="display:flex;align-items:center;gap:4px;">
              ${statusHtml}
              ${revealBtn}
            </div>
          </div>
        `;
      }).join('');

      host.querySelectorAll('.res-platform-checkbox').forEach((chk) => {
        chk.addEventListener('change', () => {
          const plat = chk.dataset.platform;
          if (!plat) {
            return;
          }
          if (chk.checked) {
            selectedPlatforms.add(plat);
          } else {
            selectedPlatforms.delete(plat);
          }
          store.patchResults({ selectedPlatforms: Array.from(selectedPlatforms) });
          renderPlatformsPanel();
          renderTable();
        });
      });

      host.querySelectorAll('.res-reveal-csv').forEach((btn) => {
        btn.addEventListener('click', () => {
          const targetPath = btn.dataset.path;
          if (targetPath) {
            void globalThis.window?.rjMeta?.showItemInFolder?.(targetPath);
          }
        });
      });
    }

    if (outcomeHost) {
      if (exportErrorMsg) {
        outcomeHost.innerHTML = `<div class="banner banner--danger" id="resExportErrorBanner">${renderIcon('xCircle')}<span>${escapeHtml(exportErrorMsg)}</span></div>`;
      } else if (exportSuccessMsg) {
        outcomeHost.innerHTML = `<div class="banner banner--success" id="resExportSuccessBanner">${renderIcon('checkCircle')}<span>${escapeHtml(exportSuccessMsg)}</span></div>`;
      } else {
        outcomeHost.innerHTML = '';
      }
    }
  }

  async function loadJobItemsOnly() {
    if (!selectedJobId) {
      items = [];
      totalItems = 0;
      renderTable();
      return;
    }
    try {
      const res = await api.listJobItems(selectedJobId, {
        search: searchFilter,
        status: statusFilter,
        media_type: mediaFilter,
        limit: 200,
        offset: 0
      });
      items = res?.items || [];
      totalItems = res?.total ?? items.length;
      store.patchResults({ items, total: totalItems });
      renderTable();
    } catch (err) {
      showToast(err?.detail || err?.message || 'Failed to load job items', 'error');
    }
  }

  async function loadJobExportsOnly() {
    if (!selectedJobId) {
      exportFiles = [];
      renderPlatformsPanel();
      return;
    }
    try {
      const job = getSelectedJob();
      const res = await api.getJobExports(selectedJobId, job?.output_dir || '');
      exportFiles = res?.files || [];
      store.patchResults({ exports: exportFiles });
      renderPlatformsPanel();
    } catch {
      exportFiles = [];
      renderPlatformsPanel();
    }
  }

  async function loadSelectedJobData() {
    exportErrorMsg = '';
    exportSuccessMsg = '';
    await Promise.all([loadJobItemsOnly(), loadJobExportsOnly()]);
  }

  async function refreshJobsAndData() {
    try {
      const jobsRes = await api.listJobs({ limit: 50, offset: 0 });
      const jobs = jobsRes?.jobs || [];
      store.patch({ jobs });
      if (!selectedJobId || !jobs.some((j) => j.id === selectedJobId)) {
        selectedJobId = jobs[0]?.id ?? null;
        store.patchResults({ selectedJobId });
      }
      jobSelect.setItems(buildJobOptions(), false);
      jobSelect.setValue(selectedJobId ? String(selectedJobId) : '', true);
      await loadSelectedJobData();
    } catch (err) {
      showToast(err?.detail || err?.message || 'Failed to refresh jobs list', 'error');
    }
  }

  container.querySelector('#resSearchInput')?.addEventListener('input', (evt) => {
    searchFilter = evt.target.value.trim();
    store.patchResults({ filters: { search: searchFilter, status: statusFilter, media_type: mediaFilter } });
    if (searchDebounce) {
      clearTimeout(searchDebounce);
    }
    searchDebounce = setTimeout(() => {
      void loadJobItemsOnly();
    }, 200);
  });

  container.querySelector('#resRefreshBtn')?.addEventListener('click', () => {
    void refreshJobsAndData();
  });

  container.querySelector('#resOpenOutputBtn')?.addEventListener('click', () => {
    const job = getSelectedJob();
    if (job?.output_dir) {
      void globalThis.window?.rjMeta?.openPath?.(job.output_dir);
    }
  });

  container.querySelector('#resDeleteJobBtn')?.addEventListener('click', async () => {
    const job = getSelectedJob();
    if (!job) {
      return;
    }
    try {
      await api.deleteJob(job.id);
      if (store.getState().activeJob?.id === job.id) {
        store.setActiveJob(null, []);
      }
      selectedJobId = null;
      showToast(`Deleted job #${job.id}`, 'success');
      await refreshJobsAndData();
    } catch (err) {
      showToast(err?.detail || err?.message || 'Unable to delete job', 'error');
    }
  });

  container.querySelector('#resExportBtn')?.addEventListener('click', async () => {
    if (!selectedJobId || selectedPlatforms.size === 0) {
      return;
    }
    exportErrorMsg = '';
    exportSuccessMsg = '';
    renderPlatformsPanel();
    const job = getSelectedJob();
    try {
      const res = await api.exportJobCsvs(selectedJobId, {
        output_dir: job?.output_dir || undefined,
        platforms: Array.from(selectedPlatforms),
        auto_category: exportAutoCategory,
        country_123rf: country123rf
      });
      if (res.failed_platforms?.length > 0 || res.ok === false) {
        const failedDetails = (res.failed_platforms || [])
          .map((plat) => `${plat}: ${res.outcomes?.[plat]?.error || 'Write failed'}`)
          .join('; ');
        exportErrorMsg = failedDetails || 'One or more platform CSV exports failed';
        showToast(exportErrorMsg, 'error');
      } else {
        exportSuccessMsg = `Exported ${res.exported_files?.length ?? 0} CSV file(s) to ${res.output_dir}`;
        showToast(exportSuccessMsg, 'success');
      }
      await loadJobExportsOnly();
    } catch (err) {
      exportErrorMsg = err?.detail || err?.message || 'CSV export failed';
      renderPlatformsPanel();
      showToast(exportErrorMsg, 'error');
    }
  });

  const unsubscribe = store.subscribe((nextState) => {
    jobSelect.setItems(
      (nextState.jobs || []).map((job) => ({
        value: String(job.id),
        label: `#${job.id} ${job.label || job.job_uid || ''}`.trim(),
        meta: `${job.status} (${job.completed_items ?? 0}/${job.total_items ?? 0})`
      })),
      true
    );
  });
  cleanupFns.push(unsubscribe);
  cleanupFns.push(() => {
    if (searchDebounce) {
      clearTimeout(searchDebounce);
    }
  });

  renderTable();
  renderPlatformsPanel();
  if (selectedJobId) {
    void loadSelectedJobData();
  } else {
    void refreshJobsAndData();
  }

  return () => {
    cleanupFns.forEach((fn) => fn());
  };
}
