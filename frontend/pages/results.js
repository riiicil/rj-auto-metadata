import { renderIcon } from '../components/icons.js';
import { CustomSelect } from '../components/custom_select.js';
import { escapeHtml, formatByteSize, mountSegmentedControl } from '../components/custom_controls.js';
import { openItemDetailModal } from '../components/item_detail_modal.js';
import { openConfirmDialog, openCsvLockModal } from '../components/dialog_modal.js';
import { showToast } from '../components/toast.js';
import {
  EXPORT_PLATFORMS,
  normalizeStatusBadge,
  parseKeywordsText
} from '../services/validators.js';

function isJobExecuting(job) {
  const s = String(job?.status || '').toLowerCase();
  return s === 'running' || s === 'stopping';
}

function getMediaPlaceholderIcon(mediaType) {
  if (mediaType === 'video') {
    return renderIcon('film');
  }
  if (mediaType === 'vector') {
    return renderIcon('fileCode');
  }
  return renderIcon('image');
}

function getSelectedJob(state) {
  const jobs = state.jobs || [];
  const targetId = state.results?.selectedJobId || state.activeJob?.id || jobs[0]?.id || null;
  if (!targetId) {
    return null;
  }
  return jobs.find((j) => j.id === targetId) || (state.activeJob?.id === targetId ? state.activeJob : null);
}

function getPlatformColumns(platformId) {
  switch (platformId) {
    case 'shutterstock':
      return { showTitle: false, showDesc: true, showKeywords: true, catField: 'shutterstock_category', catLabel: 'Categories' };
    case '123rf':
      return { showTitle: true, showDesc: true, showKeywords: true, catField: 'country_123rf', catLabel: 'Country' };
    case 'vecteezy':
      return { showTitle: true, showDesc: true, showKeywords: true, catField: 'license_vecteezy', catLabel: 'License' };
    case 'depositphotos':
      return { showTitle: true, showDesc: true, showKeywords: true, catField: 'shutterstock_category', catLabel: 'Categories' };
    case 'miricanvas':
      return { showTitle: true, showDesc: false, showKeywords: true, catField: 'miri_prompt', catLabel: 'Style' };
    case 'adobe_stock':
    default:
      return { showTitle: true, showDesc: false, showKeywords: true, catField: 'adobe_category_id', catLabel: 'Category' };
  }
}

/**
 * Mount the Results & CSV Export workspace with live bidirectional SQLite synchronization.
 */
export function mountResultsPage(container, ctx) {
  const { store, api, autosave, thumbnailLoader, refreshAll } = ctx;
  const cleanupFns = [];

  let customExportDir = '';
  let lastLoadedJobId = null;
  let lastGridRenderKey = '';
  let lastCsvTableKey = '';
  let lastAnchorIndex = -1;
  let isExporting = false;
  let scrolledFocusId = null;

  container.innerHTML = `
    <div class="page-shell">
      <div class="centered-topbar">
        <div class="topbar-tabs" role="tablist" aria-label="Results view mode">
          <button type="button" class="topbar-tab" id="resTabGalleryBtn" role="tab" data-tab="gallery">
            ${renderIcon('grid')}<span>Gallery</span>
          </button>
          <button type="button" class="topbar-tab" id="resTabCsvBtn" role="tab" data-tab="csv">
            ${renderIcon('table')}<span>CSV</span>
          </button>
        </div>
        <div id="resTopbarBadgeHost" style="position:absolute;right:16px;display:flex;align-items:center;gap:8px;"></div>
      </div>

      <div class="studio-toolbar studio-toolbar--wrap" id="resToolbar">
        <div class="studio-toolbar-group" style="flex:1;flex-wrap:wrap;">
          <div id="resJobSelectHost" style="width:240px;"></div>
          <div class="rc-search-wrap" style="width:205px;">
            ${renderIcon('search')}
            <input
              type="text"
              class="input-control"
              id="resSearchInput"
              placeholder="Filter filename, title, keyword..."
            />
          </div>
          <div id="resStatusHost" style="width:130px;"></div>
          <div id="resMediaHost" style="width:110px;"></div>
          <div id="resSortHost" style="width:130px;"></div>
        </div>
        <div class="studio-toolbar-group">
          <div id="resViewModeHost"></div>
          <button type="button" class="btn btn--sm" id="resRefreshBtn" title="Reload jobs and exports">
            ${renderIcon('refresh')}<span>Refresh</span>
          </button>
          <button type="button" class="btn btn--sm" id="resOpenOutBtn" title="Open job output folder">
            ${renderIcon('folderOpen')}<span>Output</span>
          </button>
          <button type="button" class="btn btn--sm btn--danger" id="resDeleteJobBtn" title="Delete selected job from history">
            ${renderIcon('trash')}<span>Delete</span>
          </button>
        </div>
      </div>

      <div class="page-scroll" id="resGalleryViewHost" style="padding:0;"></div>

      <div class="results-csv-layout" id="resCsvViewHost" hidden>
        <div class="card items-table-card" style="min-height:0;">
          <div class="items-table-header">
            <div style="display:flex;align-items:center;gap:10px;min-width:0;flex-wrap:wrap;">
              <span class="eyebrow-label" style="margin:0;">Platform Preview</span>
              <div id="resCsvPlatformHost" style="width:185px;"></div>
              <span class="badge tabular-nums" id="resCsvItemCount">0 items</span>
            </div>
            <span class="field-hint">Inline edits save to SQLite and mark existing CSVs as Needs Re-export</span>
          </div>
          <div class="items-table-scroll" id="resCsvTableScroll">
            <table class="data-table">
              <thead id="resCsvThead"></thead>
              <tbody id="resCsvTbody"></tbody>
            </table>
          </div>
        </div>

        <aside class="card" style="display:flex;flex-direction:column;gap:12px;overflow-y:auto;min-height:0;">
          <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:8px;">
            <div>
              <div class="card-title">Export Platforms</div>
              <div class="card-subtitle">Synced with Workspace Auto-Export</div>
            </div>
            <button type="button" class="btn btn--sm" id="resSelectAllPlatformsBtn">Toggle All</button>
          </div>

          <div class="field-group">
            <span class="field-label">Export Directory</span>
            <div style="display:flex;gap:6px;align-items:center;">
              <input type="text" class="input-control" id="resCsvOutInput" readonly placeholder="Default job output folder" style="flex:1;" />
              <button type="button" class="btn btn--sm" id="resBrowseCsvOutBtn">Browse</button>
              <button type="button" class="btn btn--sm btn--icon" id="resOpenCsvOutBtn" aria-label="Open export folder">${renderIcon('folderOpen')}</button>
            </div>
          </div>

          <div class="csv-platform-list" id="resPlatformList"></div>

          <div class="field-hint tabular-nums" id="resSelectedPlatSummary" style="margin-top:auto;padding-top:8px;border-top:1px solid var(--rc-border-subtle);">
            Selected: 0 / 6 platforms
          </div>
        </aside>
      </div>

      <footer class="hud-footer">
        <div class="hud-footer-meta">
          <span class="hud-stats-badge is-ready" id="resFooterBadge">
            <span class="hud-status-dot" aria-hidden="true"></span>
            <span id="resFooterSummary">No persisted job selected</span>
          </span>
          <span id="resFooterBadges" style="display:inline-flex;align-items:center;gap:6px;"></span>
        </div>
        <div class="hud-footer-actions" id="resFooterActions"></div>
      </footer>
    </div>
  `;

  function getExportDir(state, job) {
    return customExportDir || job?.output_dir || state.settings?.output_dir || '';
  }

  function getFilteredAndSortedItems(state) {
    const items = state.results?.items || [];
    const filters = state.results?.filters || {};
    const search = String(filters.search || '').trim().toLowerCase();
    const statusFilter = String(filters.status || '').toLowerCase();
    const mediaFilter = String(filters.media_type || '').toLowerCase();
    const sortBy = state.results?.sortBy || 'order';

    const filtered = items.filter((item) => {
      if (statusFilter && String(item.status || '').toLowerCase() !== statusFilter) {
        return false;
      }
      if (mediaFilter && String(item.media_type || '').toLowerCase() !== mediaFilter) {
        return false;
      }
      if (search) {
        const kws = Array.isArray(item.keywords) ? item.keywords.join(', ') : item.keywords_text || '';
        const haystack = `${item.filename || ''} ${item.title || ''} ${item.description || ''} ${kws}`.toLowerCase();
        if (!haystack.includes(search)) {
          return false;
        }
      }
      return true;
    });

    if (sortBy === 'filename') {
      filtered.sort((a, b) => String(a.filename || '').localeCompare(String(b.filename || '')));
    } else if (sortBy === 'title_len') {
      filtered.sort((a, b) => String(b.title || '').length - String(a.title || '').length);
    } else if (sortBy === 'kw_count') {
      filtered.sort((a, b) => (b.keywords?.length || 0) - (a.keywords?.length || 0));
    }
    return filtered;
  }

  async function refreshExportsOnly(jobId) {
    if (!jobId) {
      store.patchResults({ exports: [] });
      return;
    }
    const state = store.getState();
    const job = (state.jobs || []).find((j) => j.id === jobId) || state.activeJob;
    const outputDir = getExportDir(state, job);
    try {
      const expRes = await api.getJobExports(jobId, outputDir);
      if (store.getState().results.selectedJobId === jobId || getSelectedJob(store.getState())?.id === jobId) {
        store.patchResults({ exports: expRes?.files || [] });
      }
    } catch {
      // Non-fatal while browsing
    }
  }

  async function loadJobData(jobId) {
    if (!jobId) {
      store.patchResults({ items: [], total: 0, exports: [] });
      return;
    }
    const state = store.getState();
    const job = (state.jobs || []).find((j) => j.id === jobId) || state.activeJob;
    const outputDir = getExportDir(state, job);
    try {
      const [itemsRes, expRes] = await Promise.all([
        api.listJobItems(jobId, { limit: 200, offset: 0 }),
        api.getJobExports(jobId, outputDir).catch(() => ({ files: [] }))
      ]);
      const items = itemsRes?.items || [];
      store.patchResults({
        selectedJobId: jobId,
        items,
        total: itemsRes?.total ?? items.length,
        exports: expRes?.files || [],
        selectedItemIds: []
      });
      lastGridRenderKey = '';
      lastCsvTableKey = '';
    } catch (err) {
      showToast(err?.detail || err?.message || 'Failed to load job results', 'error');
    }
  }

  function applyUpdatedItemToStore(updatedItem) {
    if (!updatedItem) {
      return;
    }
    const curState = store.getState();
    const nextResultsItems = (curState.results?.items || []).map((entry) =>
      entry.id === updatedItem.id ? { ...entry, ...updatedItem } : entry
    );
    store.patchResults({ items: nextResultsItems });
    if (curState.activeJob && curState.activeJob.id === updatedItem.job_id) {
      const nextActiveItems = (curState.activeItems || []).map((entry) =>
        entry.id === updatedItem.id ? { ...entry, ...updatedItem } : entry
      );
      store.setActiveJob(curState.activeJob, nextActiveItems);
    }
    lastGridRenderKey = '';
    lastCsvTableKey = '';
    void refreshExportsOnly(updatedItem.job_id || getSelectedJob(store.getState())?.id);
  }

  function openEditorModalForItem(item) {
    if (!item) {
      return;
    }
    const cur = store.getState();
    const job = getSelectedJob(cur);
    const jobLocked = isJobExecuting(job);
    openItemDetailModal({
      item,
      settings: cur.settings || {},
      api,
      thumbnailLoader,
      jobLocked,
      onSaved: (updated) => {
        applyUpdatedItemToStore(updated);
      }
    });
  }

  function syncSelectionUi() {
    const selectedSet = new Set(store.getState().results?.selectedItemIds || []);
    container.querySelectorAll('#resGalleryViewHost [data-item-id]').forEach((el) => {
      const id = Number(el.dataset.itemId);
      el.classList.toggle('is-selected', selectedSet.has(id));
    });
  }

  function handleGallerySelection(itemId, idx, filtered, evt) {
    const current = [...(store.getState().results?.selectedItemIds || [])];
    if (evt.shiftKey && lastAnchorIndex >= 0 && lastAnchorIndex < filtered.length) {
      const start = Math.min(lastAnchorIndex, idx);
      const end = Math.max(lastAnchorIndex, idx);
      const rangeIds = filtered.slice(start, end + 1).map((it) => it.id);
      const nextSet = evt.ctrlKey || evt.metaKey ? new Set([...current, ...rangeIds]) : new Set(rangeIds);
      store.patchResults({ selectedItemIds: [...nextSet], focusItemId: itemId });
    } else if (evt.ctrlKey || evt.metaKey) {
      const nextSet = new Set(current);
      if (nextSet.has(itemId)) {
        nextSet.delete(itemId);
      } else {
        nextSet.add(itemId);
      }
      store.patchResults({ selectedItemIds: [...nextSet], focusItemId: itemId });
      lastAnchorIndex = idx;
    } else {
      store.patchResults({ selectedItemIds: [itemId], focusItemId: itemId });
      lastAnchorIndex = idx;
    }
    syncSelectionUi();
  }

  async function saveInlineField(item, fieldName, rawValue) {
    const job = getSelectedJob(store.getState());
    if (isJobExecuting(job)) {
      showToast('Stop the active job before editing metadata', 'warning');
      return;
    }
    const body = { re_embed_exif: false };
    if (fieldName === 'keywords') {
      body.keywords = parseKeywordsText(rawValue);
    } else {
      body[fieldName] = String(rawValue ?? '').trim();
    }
    try {
      const updated = await api.patchAsset(item.id, body);
      applyUpdatedItemToStore(updated);
      showToast(`Saved ${item.filename || 'item'} to SQLite`, 'success');
    } catch (err) {
      showToast(err?.detail || err?.message || 'Failed to update metadata', 'error');
      lastCsvTableKey = '';
      renderAll(store.getState());
    }
  }

  async function runCsvExport() {
    const state = store.getState();
    const job = getSelectedJob(state);
    if (!job) {
      return;
    }
    const selectedPlatforms = state.results?.selectedPlatforms || [];
    if (selectedPlatforms.length === 0) {
      showToast('Select at least one platform to export', 'warning');
      return;
    }
    if (isJobExecuting(job)) {
      showToast('Wait for active job to finish before exporting CSVs', 'warning');
      return;
    }
    const outputDir = getExportDir(state, job);
    isExporting = true;
    renderCsvPanel(store.getState());
    try {
      const res = await api.exportJobCsvs(job.id, {
        output_dir: outputDir,
        platforms: selectedPlatforms
      });
      const exportedCount = Object.keys(res?.exported_files || {}).length;
      store.patch({ lastCsvExport: res });
      await refreshExportsOnly(job.id);
      if (Array.isArray(res?.failed_platforms) && res.failed_platforms.length > 0) {
        showToast(`Exported ${exportedCount} CSV(s); failed: ${res.failed_platforms.join(', ')}`, 'warning');
      } else {
        showToast(`Exported ${exportedCount} platform CSV file(s)`, 'success');
      }
    } catch (err) {
      if (err?.status === 423 || err?.code === 'CSV_FILE_LOCKED') {
        openCsvLockModal({
          lockedFiles: err?.payload?.locked_files || [],
          message: err?.detail || err?.message,
          onRetry: async () => {
            await runCsvExport();
          }
        });
      } else {
        showToast(err?.detail || err?.message || 'CSV export failed', 'error');
      }
    } finally {
      isExporting = false;
      renderCsvPanel(store.getState());
    }
  }

  function hydrateGalleryThumbnails(items, size) {
    if (typeof thumbnailLoader?.loadAsset !== 'function') {
      return;
    }
    for (const item of items) {
      if (!item?.id) {
        continue;
      }
      const box = container.querySelector(`[data-res-thumb-id="${item.id}"]`);
      if (!box) {
        continue;
      }
      void thumbnailLoader.loadAsset(item.id, size).then((url) => {
        if (!url || !box.isConnected) {
          return;
        }
        const existingImg = box.querySelector('img');
        if (!existingImg || existingImg.src !== url) {
          box.innerHTML = `<img src="${url}" alt="${escapeHtml(item.filename || '')}" />`;
        }
      });
    }
  }

  function renderGalleryView(state, job, filtered) {
    const host = container.querySelector('#resGalleryViewHost');
    if (!host) {
      return;
    }
    const activeTab = state.results?.activeTab || 'gallery';
    if (activeTab !== 'gallery') {
      host.hidden = true;
      return;
    }
    host.hidden = false;

    const viewMode = state.results?.viewMode || 'grid';
    const focusId = state.results?.focusItemId;
    const renderKey = [
      job?.id || 'none',
      viewMode,
      focusId || 'nofocus',
      filtered.map((it) => `${it.id}:${it.status}:${it.exif_status}:${it.title || ''}:${(it.keywords || []).length}`).join('|')
    ].join('::');

    if (renderKey === lastGridRenderKey) {
      syncSelectionUi();
      return;
    }
    lastGridRenderKey = renderKey;

    if (!job) {
      host.innerHTML = `<div class="empty-state" style="margin-top:48px;">No processed jobs yet. Stage media in Workspace to generate metadata.</div>`;
      return;
    }
    if (filtered.length === 0) {
      host.innerHTML = `<div class="empty-state" style="margin-top:48px;">No assets match the current job filters.</div>`;
      return;
    }

    const selectedSet = new Set(state.results?.selectedItemIds || []);

    if (viewMode === 'list') {
      host.innerHTML = `
        <div style="padding:14px 16px;">
          <div class="card items-table-card" style="min-height:0;">
            <div class="items-table-scroll">
              <table class="data-table">
                <thead>
                  <tr>
                    <th style="width:58px;">Preview</th>
                    <th>Filename</th>
                    <th>Title</th>
                    <th style="width:90px;">Keywords</th>
                    <th style="width:150px;">Status</th>
                    <th style="width:90px;">Action</th>
                  </tr>
                </thead>
                <tbody>
                  ${filtered
                    .map((item, idx) => {
                      const stBadge = normalizeStatusBadge(item.status);
                      const exifBadge = normalizeStatusBadge(item.exif_status || 'pending');
                      const selectedClass = selectedSet.has(item.id) ? 'is-selected' : '';
                      const focusedClass = focusId === item.id ? 'is-focused' : '';
                      return `
                        <tr class="${selectedClass} ${focusedClass}" data-item-id="${item.id}" data-idx="${idx}">
                          <td>
                            <div class="studio-thumb" data-res-thumb-id="${item.id}">
                              ${getMediaPlaceholderIcon(item.media_type)}
                            </div>
                          </td>
                          <td>
                            <div style="font-weight:600;color:var(--text-primary);">${escapeHtml(item.filename || '')}</div>
                            <div class="mono" style="font-size:10.5px;color:var(--text-muted);">${escapeHtml(item.media_type || '')} · ${escapeHtml(formatByteSize(item.size_bytes))}</div>
                          </td>
                          <td class="truncate-cell">${escapeHtml(item.title || '-')}</td>
                          <td class="mono tabular-nums">${Array.isArray(item.keywords) ? item.keywords.length : 0}</td>
                          <td>
                            <div style="display:flex;gap:4px;flex-wrap:wrap;">
                              <span class="status-dot-badge status-dot-badge--${stBadge.tone}">${escapeHtml(stBadge.label)}</span>
                              <span class="badge badge--${exifBadge.tone}">${escapeHtml(exifBadge.label)}</span>
                            </div>
                          </td>
                          <td>
                            <button type="button" class="btn btn--sm" data-edit-item-id="${item.id}">Edit</button>
                          </td>
                        </tr>
                      `;
                    })
                    .join('')}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      `;
    } else {
      host.innerHTML = `
        <div class="gallery-grid">
          ${filtered
            .map((item, idx) => {
              const stBadge = normalizeStatusBadge(item.status);
              const exifBadge = normalizeStatusBadge(item.exif_status || 'pending');
              const kwCount = Array.isArray(item.keywords) ? item.keywords.length : 0;
              const selectedClass = selectedSet.has(item.id) ? 'is-selected' : '';
              const focusedClass = focusId === item.id ? 'is-focused' : '';
              return `
                <div class="gallery-card ${selectedClass} ${focusedClass}" data-item-id="${item.id}" data-idx="${idx}" tabindex="0">
                  <div class="rc-clip-select-wrap" aria-hidden="true">
                    <input type="checkbox" class="rj-checkbox" tabindex="-1" ${selectedSet.has(item.id) ? 'checked' : ''} />
                  </div>
                  <div class="gallery-thumb" data-res-thumb-id="${item.id}">
                    ${getMediaPlaceholderIcon(item.media_type)}
                  </div>
                  <div class="gallery-card-title" title="${escapeHtml(item.filename || '')}">${escapeHtml(item.filename || '')}</div>
                  <div class="gallery-card-subtitle">${escapeHtml(item.title || item.description || 'No generated title')}</div>
                  <div class="gallery-card-footer">
                    <span class="status-dot-badge status-dot-badge--${stBadge.tone}">${escapeHtml(stBadge.label)}</span>
                    <span class="badge badge--${exifBadge.tone}">${escapeHtml(exifBadge.label)}</span>
                    <span class="badge tabular-nums">${kwCount} kw</span>
                    <button type="button" class="btn btn--sm" data-edit-item-id="${item.id}" style="margin-left:auto;">Edit</button>
                  </div>
                </div>
              `;
            })
            .join('')}
        </div>
      `;
    }

    host.querySelectorAll('[data-item-id]').forEach((el) => {
      const itemId = Number(el.dataset.itemId);
      const idx = Number(el.dataset.idx);
      const item = filtered[idx];
      el.addEventListener('click', (evt) => {
        if (evt.target.closest('[data-edit-item-id]')) {
          return;
        }
        handleGallerySelection(itemId, idx, filtered, evt);
      });
      el.addEventListener('dblclick', (evt) => {
        if (evt.target.closest('button')) {
          return;
        }
        openEditorModalForItem(item);
      });
    });

    host.querySelectorAll('[data-edit-item-id]').forEach((btn) => {
      btn.addEventListener('click', (evt) => {
        evt.stopPropagation();
        const id = Number(btn.dataset.editItemId);
        const item = filtered.find((it) => it.id === id);
        openEditorModalForItem(item);
      });
    });

    if (focusId && scrolledFocusId !== focusId) {
      const focusedEl = host.querySelector(`[data-item-id="${focusId}"]`);
      if (focusedEl && typeof focusedEl.scrollIntoView === 'function') {
        scrolledFocusId = focusId;
        focusedEl.scrollIntoView({ block: 'nearest' });
      }
    }

    hydrateGalleryThumbnails(filtered, viewMode === 'grid' ? 320 : 120);
  }

  function renderCsvTable(state, job, filtered) {
    const csvHost = container.querySelector('#resCsvViewHost');
    if (!csvHost) {
      return;
    }
    if ((state.results?.activeTab || 'gallery') !== 'csv') {
      csvHost.hidden = true;
      return;
    }
    csvHost.hidden = false;

    const platformId = state.results?.csvPlatform || 'adobe_stock';
    const cols = getPlatformColumns(platformId);
    const countPill = container.querySelector('#resCsvItemCount');
    if (countPill) {
      countPill.textContent = `${filtered.length} items`;
    }

    const tableKey = [
      job?.id || 'none',
      platformId,
      state.settings?.country_123rf || 'ID',
      filtered.map((it) => `${it.id}:${it.title || ''}:${it.description || ''}:${(it.keywords || []).join(',')}:${it.adobe_category_id || ''}:${it.shutterstock_category || ''}`).join('|')
    ].join('::');

    if (tableKey === lastCsvTableKey) {
      return;
    }
    lastCsvTableKey = tableKey;

    const thead = container.querySelector('#resCsvThead');
    const tbody = container.querySelector('#resCsvTbody');
    if (!thead || !tbody) {
      return;
    }

    thead.innerHTML = `
      <tr>
        <th style="width:160px;">Filename</th>
        ${cols.showTitle ? '<th>Title</th>' : ''}
        ${cols.showDesc ? '<th>Description</th>' : ''}
        ${cols.showKeywords ? '<th>Keywords</th>' : ''}
        <th style="width:130px;">${escapeHtml(cols.catLabel)}</th>
        <th style="width:74px;">Studio</th>
      </tr>
    `;

    if (!job || filtered.length === 0) {
      tbody.innerHTML = `<tr><td colspan="6"><div class="empty-state">No rows available for CSV preview.</div></td></tr>`;
      return;
    }

    const jobLocked = isJobExecuting(job);

    tbody.innerHTML = filtered
      .map((item) => {
        const kwText = Array.isArray(item.keywords) ? item.keywords.join(', ') : item.keywords_text || '';
        let catCellHtml = '';
        if (cols.catField === 'adobe_category_id') {
          catCellHtml = `<input type="text" class="csv-cell-input mono" data-csv-field="adobe_category_id" data-item-id="${item.id}" value="${escapeHtml(item.adobe_category_id || '')}" placeholder="1..21" ${jobLocked ? 'disabled' : ''} />`;
        } else if (cols.catField === 'shutterstock_category') {
          catCellHtml = `<input type="text" class="csv-cell-input" data-csv-field="shutterstock_category" data-item-id="${item.id}" value="${escapeHtml(item.shutterstock_category || '')}" placeholder="Category" ${jobLocked ? 'disabled' : ''} />`;
        } else if (cols.catField === 'country_123rf') {
          catCellHtml = `<span class="badge badge--neutral mono">${escapeHtml(state.settings?.country_123rf || 'ID')}</span>`;
        } else if (cols.catField === 'license_vecteezy') {
          catCellHtml = `<span class="badge badge--neutral">Pro</span>`;
        } else {
          catCellHtml = `<span class="badge badge--neutral">Editorial/AI</span>`;
        }

        return `
          <tr data-csv-row-id="${item.id}">
            <td>
              <div style="font-weight:600;color:var(--text-primary);">${escapeHtml(item.filename || '')}</div>
              <div class="mono" style="font-size:10.5px;color:var(--text-muted);">${escapeHtml(item.media_type || '')}</div>
            </td>
            ${
              cols.showTitle
                ? `<td><input type="text" class="csv-cell-input" data-csv-field="title" data-item-id="${item.id}" value="${escapeHtml(item.title || '')}" ${jobLocked ? 'disabled' : ''} /></td>`
                : ''
            }
            ${
              cols.showDesc
                ? `<td><input type="text" class="csv-cell-input" data-csv-field="description" data-item-id="${item.id}" value="${escapeHtml(item.description || '')}" ${jobLocked ? 'disabled' : ''} /></td>`
                : ''
            }
            ${
              cols.showKeywords
                ? `<td><input type="text" class="csv-cell-input" data-csv-field="keywords" data-item-id="${item.id}" value="${escapeHtml(kwText)}" ${jobLocked ? 'disabled' : ''} /></td>`
                : ''
            }
            <td>${catCellHtml}</td>
            <td>
              <button type="button" class="btn btn--sm" data-csv-open-modal="${item.id}">Edit</button>
            </td>
          </tr>
        `;
      })
      .join('');

    tbody.querySelectorAll('[data-csv-field]').forEach((input) => {
      input.addEventListener('change', () => {
        const itemId = Number(input.dataset.itemId);
        const field = input.dataset.csvField;
        const item = (store.getState().results?.items || []).find((it) => it.id === itemId);
        if (item) {
          void saveInlineField(item, field, input.value);
        }
      });
      input.addEventListener('keydown', (evt) => {
        if (evt.key === 'Enter') {
          input.blur();
        }
      });
    });

    tbody.querySelectorAll('[data-csv-open-modal]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const itemId = Number(btn.dataset.csvOpenModal);
        const item = (store.getState().results?.items || []).find((it) => it.id === itemId);
        openEditorModalForItem(item);
      });
    });
  }

  function renderCsvPanel(state) {
    const listHost = container.querySelector('#resPlatformList');
    const outInput = container.querySelector('#resCsvOutInput');
    const exportBtn = container.querySelector('#resExportCsvBtn');
    const job = getSelectedJob(state);
    const exportDir = getExportDir(state, job);

    if (outInput) {
      outInput.value = exportDir;
    }

    const selectedPlatforms = new Set(state.results?.selectedPlatforms || state.settings?.csv_export_platforms || []);
    const exportsMap = new Map((state.results?.exports || []).map((f) => [f.platform, f]));
    const summaryPlat = container.querySelector('#resSelectedPlatSummary');
    if (summaryPlat) {
      summaryPlat.textContent = `Selected: ${selectedPlatforms.size} / ${EXPORT_PLATFORMS.length} platforms synced`;
    }

    if (listHost) {
      listHost.innerHTML = EXPORT_PLATFORMS.map((plat) => {
        const active = selectedPlatforms.has(plat.id);
        const fileStatus = exportsMap.get(plat.id);
        let statusPill = `<span class="badge badge--neutral">Not Exported</span>`;
        if (fileStatus?.needs_reexport) {
          statusPill = `<span class="badge badge--amber">Needs Re-export</span>`;
        } else if (fileStatus?.exists) {
          statusPill = `<span class="badge badge--green tabular-nums">${escapeHtml(formatByteSize(fileStatus.size_bytes))}</span>`;
        }

        return `
          <div class="platform-toggle-card ${active ? 'is-active' : ''}" data-platform-card="${plat.id}">
            <div style="display:flex;align-items:center;gap:10px;min-width:0;flex:1;">
              <input type="checkbox" class="rj-checkbox" data-platform-check="${plat.id}" ${active ? 'checked' : ''} />
              <div style="min-width:0;display:flex;flex-direction:column;gap:2px;">
                <span style="font-size:12px;font-weight:600;color:inherit;">${escapeHtml(plat.label)}</span>
                <span class="mono" style="font-size:10.5px;color:var(--text-muted);">${escapeHtml(plat.filename)}</span>
              </div>
            </div>
            <div style="display:flex;align-items:center;gap:6px;flex-shrink:0;">
              ${statusPill}
              ${
                fileStatus?.exists && fileStatus?.path
                  ? `<button type="button" class="btn btn--sm" data-reveal-csv="${escapeHtml(fileStatus.path)}" title="Reveal in folder">${renderIcon('folderOpen')}</button>`
                  : ''
              }
            </div>
          </div>
        `;
      }).join('');

      listHost.querySelectorAll('[data-platform-card]').forEach((card) => {
        const platId = card.dataset.platformCard;
        const checkbox = card.querySelector('[data-platform-check]');

        const togglePlatform = () => {
          const cur = new Set(store.getState().results?.selectedPlatforms || []);
          if (cur.has(platId)) {
            cur.delete(platId);
          } else {
            cur.add(platId);
          }
          const nextList = EXPORT_PLATFORMS.map((p) => p.id).filter((id) => cur.has(id));
          store.patchResults({ selectedPlatforms: nextList });
          if (autosave) {
            void autosave.queuePatch({ csv_export_platforms: nextList }, { immediate: true });
          }
        };

        card.addEventListener('click', (evt) => {
          if (evt.target.closest('[data-reveal-csv]') || evt.target === checkbox) {
            return;
          }
          togglePlatform();
        });
        checkbox?.addEventListener('change', () => {
          togglePlatform();
        });
      });

      listHost.querySelectorAll('[data-reveal-csv]').forEach((btn) => {
        btn.addEventListener('click', (evt) => {
          evt.stopPropagation();
          const p = btn.dataset.revealCsv;
          if (p && window.rjMeta?.showItemInFolder) {
            void window.rjMeta.showItemInFolder(p);
          }
        });
      });
    }

    if (exportBtn) {
      exportBtn.disabled =
        isExporting ||
        !job ||
        selectedPlatforms.size === 0 ||
        isJobExecuting(job);
    }
  }

  function renderFooterAndTopbar(state, job, filtered) {
    const activeTab = state.results?.activeTab || 'gallery';
    const galleryBtn = container.querySelector('#resTabGalleryBtn');
    const csvBtn = container.querySelector('#resTabCsvBtn');
    galleryBtn?.classList.toggle('is-active', activeTab === 'gallery');
    csvBtn?.classList.toggle('is-active', activeTab === 'csv');

    const statusHost = container.querySelector('#resStatusHost');
    const mediaHost = container.querySelector('#resMediaHost');
    const sortHost = container.querySelector('#resSortHost');
    const viewModeHost = container.querySelector('#resViewModeHost');
    const deleteJobBtn = container.querySelector('#resDeleteJobBtn');
    if (statusHost) {
      statusHost.hidden = activeTab !== 'gallery';
    }
    if (mediaHost) {
      mediaHost.hidden = activeTab !== 'gallery';
    }
    if (sortHost) {
      sortHost.hidden = activeTab !== 'gallery';
    }
    if (viewModeHost) {
      viewModeHost.hidden = activeTab !== 'gallery';
    }
    if (deleteJobBtn) {
      deleteJobBtn.hidden = activeTab !== 'gallery';
      deleteJobBtn.disabled = !job || isJobExecuting(job);
    }

    const exports = state.results?.exports || [];
    const dirtyCount = exports.filter((f) => f.needs_reexport).length;
    const topBadgeHost = container.querySelector('#resTopbarBadgeHost');
    if (topBadgeHost) {
      topBadgeHost.innerHTML =
        dirtyCount > 0
          ? `<span class="badge badge--amber tabular-nums">${dirtyCount} Needs Re-export</span>`
          : '';
    }

    const summaryEl = container.querySelector('#resFooterSummary');
    const footerBadge = container.querySelector('#resFooterBadge');
    const badgesEl = container.querySelector('#resFooterBadges');
    const actionsEl = container.querySelector('#resFooterActions');

    const totalItems = (state.results?.items || []).length;
    const exifEmbeddedCount = (state.results?.items || []).filter((it) => it.exif_status === 'exif_ok').length;
    const selectedCount = (state.results?.selectedItemIds || []).length;

    if (summaryEl) {
      if (!job) {
        summaryEl.textContent = 'No persisted job selected';
      } else {
        summaryEl.textContent = `Job #${job.id} · Showing ${filtered.length} / ${totalItems} items · ${exifEmbeddedCount} EXIF embedded${selectedCount > 0 ? ` · ${selectedCount} selected` : ''}`;
      }
    }

    if (footerBadge) {
      footerBadge.className = `hud-stats-badge ${
        state.bridgeStatus === 'offline' || state.bridgeStatus === 'error'
          ? 'is-error'
          : isJobExecuting(job)
            ? 'is-running'
            : dirtyCount > 0
              ? 'is-warn'
              : 'is-ready'
      }`;
    }

    if (badgesEl) {
      const parts = [];
      if (job) {
        const badge = normalizeStatusBadge(job.status);
        parts.push(`<span class="status-dot-badge status-dot-badge--${badge.tone}">${escapeHtml(badge.label)}</span>`);
      }
      if (dirtyCount > 0) {
        parts.push(`<span class="badge badge--amber">${dirtyCount} stale CSV</span>`);
      }
      badgesEl.innerHTML = parts.join('');
    }

    if (actionsEl) {
      if (activeTab === 'gallery') {
        const singleSelected =
          selectedCount === 1
            ? (state.results?.items || []).find((it) => it.id === state.results.selectedItemIds[0])
            : null;
        actionsEl.innerHTML = `
          ${
            singleSelected
              ? `<button type="button" class="btn btn--sm" id="resFooterEditBtn">${renderIcon('sliders')}<span>Edit Item</span></button>`
              : ''
          }
          <button type="button" class="btn rj-btn-primary btn--sm" id="resFooterGoCsvBtn">
            ${renderIcon('table')}<span>CSV &amp; Export</span>
          </button>
        `;
        actionsEl.querySelector('#resFooterEditBtn')?.addEventListener('click', () => {
          openEditorModalForItem(singleSelected);
        });
        actionsEl.querySelector('#resFooterGoCsvBtn')?.addEventListener('click', () => {
          store.patchResults({ activeTab: 'csv' });
        });
      } else {
        const selectedPlats = new Set(state.results?.selectedPlatforms || state.settings?.csv_export_platforms || []);
        const disabledAttr = isExporting || !job || selectedPlats.size === 0 || isJobExecuting(job) ? 'disabled' : '';
        actionsEl.innerHTML = `
          <button type="button" class="btn rj-btn-glow btn--sm" id="resExportCsvBtn" ${disabledAttr}>
            ${renderIcon('upload')}<span>Export / Re-export CSVs</span>
          </button>
        `;
        actionsEl.querySelector('#resExportCsvBtn')?.addEventListener('click', () => {
          void runCsvExport();
        });
      }
    }
  }

  const jobSelect = new CustomSelect(container.querySelector('#resJobSelectHost'), {
    id: 'resJobSelect',
    items: [],
    value: '',
    placeholder: 'Select job...',
    searchable: true,
    onChange: (nextVal) => {
      const id = Number(nextVal);
      if (id) {
        customExportDir = '';
        store.patchResults({ selectedJobId: id, focusItemId: null });
      }
    }
  });
  cleanupFns.push(() => jobSelect.destroy());

  const statusSelect = new CustomSelect(container.querySelector('#resStatusHost'), {
    id: 'resStatusFilterSelect',
    items: [
      { value: '', label: 'All Statuses' },
      { value: 'completed', label: 'Completed' },
      { value: 'failed', label: 'Failed' },
      { value: 'skipped', label: 'Skipped' },
      { value: 'cancelled', label: 'Cancelled' }
    ],
    value: store.getState().results?.filters?.status || '',
    onChange: (nextVal) => {
      const filters = { ...(store.getState().results?.filters || {}), status: nextVal };
      store.patchResults({ filters });
    }
  });
  cleanupFns.push(() => statusSelect.destroy());

  const mediaSelect = new CustomSelect(container.querySelector('#resMediaHost'), {
    id: 'resMediaFilterSelect',
    items: [
      { value: '', label: 'All Media' },
      { value: 'image', label: 'Image' },
      { value: 'vector', label: 'Vector' },
      { value: 'video', label: 'Video' }
    ],
    value: store.getState().results?.filters?.media_type || '',
    onChange: (nextVal) => {
      const filters = { ...(store.getState().results?.filters || {}), media_type: nextVal };
      store.patchResults({ filters });
    }
  });
  cleanupFns.push(() => mediaSelect.destroy());

  const sortSelect = new CustomSelect(container.querySelector('#resSortHost'), {
    id: 'resSortSelect',
    items: [
      { value: 'order', label: 'Sort: Order' },
      { value: 'filename', label: 'Sort: Filename' },
      { value: 'title_len', label: 'Sort: Title Length' },
      { value: 'kw_count', label: 'Sort: Keywords' }
    ],
    value: store.getState().results?.sortBy || 'order',
    onChange: (nextVal) => {
      store.patchResults({ sortBy: nextVal || 'order' });
    }
  });
  cleanupFns.push(() => sortSelect.destroy());

  const viewModeSeg = mountSegmentedControl(container.querySelector('#resViewModeHost'), {
    id: 'resViewModeSeg',
    items: [
      { value: 'grid', label: 'Grid' },
      { value: 'list', label: 'List' }
    ],
    value: store.getState().results?.viewMode || 'grid',
    onChange: (nextMode) => {
      store.patchResults({ viewMode: nextMode });
    }
  });
  cleanupFns.push(() => viewModeSeg.destroy());

  const csvPlatformSelect = new CustomSelect(container.querySelector('#resCsvPlatformHost'), {
    id: 'resCsvPlatformSelect',
    items: EXPORT_PLATFORMS.map((p) => ({ value: p.id, label: p.label })),
    value: store.getState().results?.csvPlatform || 'adobe_stock',
    onChange: (nextPlat) => {
      store.patchResults({ csvPlatform: nextPlat || 'adobe_stock' });
    }
  });
  cleanupFns.push(() => csvPlatformSelect.destroy());

  container.querySelector('#resTabGalleryBtn')?.addEventListener('click', () => {
    store.patchResults({ activeTab: 'gallery' });
  });
  container.querySelector('#resTabCsvBtn')?.addEventListener('click', () => {
    store.patchResults({ activeTab: 'csv' });
  });

  const searchInput = container.querySelector('#resSearchInput');
  searchInput.value = store.getState().results?.filters?.search || '';
  searchInput.addEventListener('input', () => {
    const filters = { ...(store.getState().results?.filters || {}), search: searchInput.value };
    store.patchResults({ filters });
  });

  container.querySelector('#resRefreshBtn')?.addEventListener('click', async () => {
    await refreshAll();
    const job = getSelectedJob(store.getState());
    if (job) {
      await loadJobData(job.id);
    }
  });

  container.querySelector('#resOpenOutBtn')?.addEventListener('click', () => {
    const state = store.getState();
    const dir = getExportDir(state, getSelectedJob(state));
    if (dir && window.rjMeta?.openPath) {
      void window.rjMeta.openPath(dir);
    }
  });

  container.querySelector('#resOpenCsvOutBtn')?.addEventListener('click', () => {
    const state = store.getState();
    const dir = getExportDir(state, getSelectedJob(state));
    if (dir && window.rjMeta?.openPath) {
      void window.rjMeta.openPath(dir);
    }
  });

  container.querySelector('#resBrowseCsvOutBtn')?.addEventListener('click', async () => {
    if (!window.rjMeta?.selectFolder) {
      return;
    }
    const chosen = await window.rjMeta.selectFolder();
    if (chosen) {
      customExportDir = chosen;
      const job = getSelectedJob(store.getState());
      if (job) {
        await refreshExportsOnly(job.id);
      }
      renderCsvPanel(store.getState());
    }
  });

  container.querySelector('#resDeleteJobBtn')?.addEventListener('click', () => {
    const job = getSelectedJob(store.getState());
    if (!job || isJobExecuting(job)) {
      return;
    }
    openConfirmDialog({
      title: `Delete Job #${job.id}?`,
      message: 'This deletes the SQLite job record and generated item rows from history. Source media and exported CSV files on disk remain untouched.',
      tone: 'danger',
      confirmLabel: 'Delete Job',
      confirmVariant: 'danger',
      onConfirm: async () => {
        await api.deleteJob(job.id);
        const cur = store.getState();
        const remaining = (cur.jobs || []).filter((j) => j.id !== job.id);
        const nextId = remaining[0]?.id || null;
        store.patch({ jobs: remaining });
        store.patchResults({ selectedJobId: nextId, items: [], total: 0, exports: [], focusItemId: null });
        lastLoadedJobId = null;
        if (nextId) {
          await loadJobData(nextId);
        }
        showToast(`Deleted Job #${job.id}`, 'success');
      }
    });
  });

  container.querySelector('#resSelectAllPlatformsBtn')?.addEventListener('click', () => {
    const current = store.getState().results?.selectedPlatforms || [];
    const nextList =
      current.length === EXPORT_PLATFORMS.length ? [] : EXPORT_PLATFORMS.map((p) => p.id);
    store.patchResults({ selectedPlatforms: nextList });
    if (autosave) {
      void autosave.queuePatch({ csv_export_platforms: nextList }, { immediate: true });
    }
  });

  function renderAll(state) {
    const jobs = state.jobs || [];
    const jobItems = jobs.map((j) => {
      const labelSource = j.output_dir || j.input_dir || `Job #${j.id}`;
      const shortName = String(labelSource).split(/[\\/]/).filter(Boolean).pop() || `Job #${j.id}`;
      return {
        value: String(j.id),
        label: `#${j.id} · ${shortName} (${j.completed_items ?? 0}/${j.total_items ?? 0})`
      };
    });
    jobSelect.setItems(jobItems, true);

    const job = getSelectedJob(state);
    if (job && String(jobSelect.getValue()) !== String(job.id)) {
      jobSelect.setValue(String(job.id), true);
    }

    if (job && job.id !== lastLoadedJobId) {
      lastLoadedJobId = job.id;
      void loadJobData(job.id);
    } else if (!job && lastLoadedJobId !== null) {
      lastLoadedJobId = null;
    }

    csvPlatformSelect.setValue(state.results?.csvPlatform || 'adobe_stock', true);
    viewModeSeg.setValue(state.results?.viewMode || 'grid', true);

    const filtered = getFilteredAndSortedItems(state);
    renderGalleryView(state, job, filtered);
    renderCsvTable(state, job, filtered);
    renderCsvPanel(state);
    renderFooterAndTopbar(state, job, filtered);
  }

  const unsub = store.subscribe(renderAll);
  cleanupFns.push(unsub);

  void api.listJobs({ limit: 50, offset: 0 }).then((res) => {
    if (Array.isArray(res?.jobs)) {
      const current = store.getState();
      const nextJobId =
        current.results?.selectedJobId || current.activeJob?.id || res.jobs[0]?.id || null;
      store.patch({ jobs: res.jobs });
      if (nextJobId && nextJobId !== current.results?.selectedJobId) {
        store.patchResults({ selectedJobId: nextJobId });
      }
    }
  }).catch(() => {});

  renderAll(store.getState());

  return () => {
    cleanupFns.forEach((fn) => fn());
  };
}
