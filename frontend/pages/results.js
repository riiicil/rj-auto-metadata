import { renderIcon } from '../components/icons.js';
import { CustomSelect } from '../components/custom_select.js';
import { escapeHtml, formatByteSize } from '../components/custom_controls.js';
import {
  DEFAULT_PAGE_SIZE,
  destroyPaginationBar,
  mountPaginationBar,
  paginateItems
} from '../components/pagination.js';
import { openBulkItemDetailModal, openItemDetailModal } from '../components/item_detail_modal.js';
import { openConfirmDialog, openCsvLockModal, openExportCompleteModal } from '../components/dialog_modal.js';
import { showToast } from '../components/toast.js';
import { CANONICAL_THUMB_SIZE } from '../services/thumbnail_loader.js';
import {
  ADOBE_CATEGORIES,
  EXPORT_PLATFORMS,
  ISO_3166_COUNTRIES,
  MIRICANVAS_CONTENT_TYPES,
  SHUTTERSTOCK_IMAGE_CATEGORIES,
  SHUTTERSTOCK_VIDEO_CATEGORIES,
  VECTEEZY_LICENSES,
  formatShutterstockEditorialDescription,
  isActiveJobStatus,
  isExtensionSupportedForPlatform,
  normalizeStatusBadge,
  parseKeywordsText,
  resolveDefaultCsvOutputDir,
  resolveItemPlatformMeta,
  stripFileExtension,
  stripShutterstockEditorialPrefix
} from '../services/validators.js';

function isJobExecuting(job) {
  return isActiveJobStatus(job?.status);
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

function getItemExtSource(item) {
  return item?.extension || item?.filename || item?.output_path || item?.source_path || '';
}

function getPlatformTableHeaders(platformId) {
  switch (platformId) {
    case 'shutterstock':
      return ['Filename', 'Description', 'Keywords', 'Categories', 'Editorial', 'Mature content', 'illustration', 'Action'];
    case '123rf':
      return ['oldfilename', 'description', 'keywords', 'country', 'Action'];
    case 'vecteezy':
      return ['Filename', 'Title', 'Description', 'Keywords', 'License', 'Action'];
    case 'depositphotos':
      return ['Filename', 'description', 'Keywords', 'Nudity', 'Editorial', 'Action'];
    case 'miricanvas':
      return ['fileName', 'elementName', 'keywords', 'tier', 'contentType', 'Action'];
    case 'adobe_stock':
    default:
      return ['Filename', 'Title', 'Keywords', 'Category', 'Releases', 'Action'];
  }
}

function getPlatformColWidths(platformId) {
  switch (platformId) {
    case 'shutterstock':
      return ['4%', '10%', '13%', '13%', '12%', '11%', '16%', '13%', '8%'];
    case '123rf':
      return ['4%', '16%', '31%', '30%', '11%', '8%'];
    case 'vecteezy':
      return ['4%', '14%', '21%', '23%', '20%', '10%', '8%'];
    case 'depositphotos':
      return ['4%', '15%', '27%', '25%', '10%', '11%', '8%'];
    case 'miricanvas':
      return ['4%', '15%', '25%', '25%', '10%', '13%', '8%'];
    case 'adobe_stock':
    default:
      return ['4%', '15%', '25%', '24%', '13%', '11%', '8%'];
  }
}

const CSV_LEFT_HEADERS = new Set([
  'filename',
  'oldfilename',
  'title',
  'elementname',
  'description',
  'keywords',
  'category',
  'categories',
  'country',
  'contenttype'
]);

function getCsvColAlignClass(headerLabel) {
  const clean = String(headerLabel || '').trim().toLowerCase();
  if (!clean) {
    return 'csv-col-center csv-checkbox-col';
  }
  return CSV_LEFT_HEADERS.has(clean) ? 'csv-col-left' : 'csv-col-center';
}

function getItemKeywordsPreview(item) {
  const list = Array.isArray(item?.keywords)
    ? item.keywords.map((kw) => String(kw || '').trim()).filter(Boolean)
    : parseKeywordsText(item?.keywords_text || '');
  return {
    count: list.length,
    preview: list.length > 0 ? list.join(', ') : 'No keywords'
  };
}

const STATUS_FILTER_OPTIONS = [
  { value: '', label: 'All Statuses' },
  { value: 'completed', label: 'Completed' },
  { value: 'failed', label: 'Failed' },
  { value: 'skipped', label: 'Skipped' },
  { value: 'cancelled', label: 'Cancelled' }
];

const MEDIA_FILTER_OPTIONS = [
  { value: '', label: 'All Media' },
  { value: 'image', label: 'Image' },
  { value: 'vector', label: 'Vector' },
  { value: 'video', label: 'Video' }
];

const SORT_FIELD_OPTIONS = [
  { value: 'order', label: 'Order' },
  { value: 'filename', label: 'Name' },
  { value: 'title_len', label: 'Title length' },
  { value: 'kw_count', label: 'Keywords' },
  { value: 'size', label: 'Size' }
];

/**
 * Mount the Results & CSV Export workspace with live bidirectional SQLite synchronization.
 */
export function mountResultsPage(container, ctx) {
  const { store, api, autosave, thumbnailLoader } = ctx;
  const cleanupFns = [];

  let disposed = false;
  let loadSeq = 0;
  let lastLoadedJobId = null;
  let lastJobItemsKey = '';
  let lastGridRenderKey = '';
  let lastCsvTableKey = '';
  let lastPaginationKey = '';
  let lastAnchorIndex = -1;
  let isExporting = false;
  let scrolledFocusId = null;
  let csvInlineSelects = [];
  let resThumbObserver = null;
  let lastSeenCsvExportRef = store.getState().lastCsvExport || null;
  let lastSeenJobFinishedRef = store.getState().lastJobFinished || null;

  function destroyCsvInlineSelects() {
    for (const inst of csvInlineSelects) {
      inst.destroy();
    }
    csvInlineSelects = [];
  }
  cleanupFns.push(() => {
    destroyCsvInlineSelects();
    resThumbObserver?.disconnect?.();
    resThumbObserver = null;
    lastPaginationKey = '';
    destroyPaginationBar(container.querySelector('#resPaginationHost'));
  });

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

      <div class="studio-toolbar res-studio-toolbar" id="resToolbar">
        <div class="studio-toolbar-group toolbar-left">
          <div id="resJobSelectHost" class="res-job-select-host"></div>
          <div class="rc-studio-selection-bar" id="resSelectionBar" hidden>
            <span class="toolbar-sep" aria-hidden="true"></span>
            <button type="button" class="btn btn--sm btn--ghost" id="resSelectAllBtn">Select All</button>
            <button type="button" class="btn btn--sm btn--teal" id="resEditCheckedBtn">
              ${renderIcon('sliders')}<span>Edit (0)</span>
            </button>
            <button type="button" class="btn btn--sm btn--danger" id="resDeleteCheckedBtn">
              ${renderIcon('trash')}<span>Delete (0)</span>
            </button>
            <button type="button" class="btn btn--sm btn--ghost" id="resClearSelectionBtn">Clear</button>
          </div>
        </div>
        <div class="studio-toolbar-group toolbar-right">
          <div class="rc-search-wrap res-search-wrap">
            ${renderIcon('search')}
            <input
              type="text"
              class="input-control"
              id="resSearchInput"
              placeholder="Filter filename, title, keyword..."
            />
          </div>
          <div id="resStatusHost" class="rc-explorer-menu-wrap">
            <button
              type="button"
              class="btn btn--sm rc-explorer-trigger"
              id="resStatusMenuBtn"
              aria-haspopup="menu"
              aria-expanded="false"
            >
              <span id="resStatusBtnLabel">All Statuses</span>${renderIcon('chevronDown')}
            </button>
            <div class="rc-explorer-menu" id="resStatusPopover" role="menu" hidden>
              ${STATUS_FILTER_OPTIONS.map(
                (opt) => `
                <button type="button" class="rc-explorer-menu-item" role="menuitemradio" aria-checked="false" data-status-filter="${escapeHtml(opt.value)}">
                  <span class="rc-explorer-check"></span>
                  <span>${escapeHtml(opt.label)}</span>
                </button>
              `
              ).join('')}
            </div>
          </div>
          <div id="resMediaHost" class="rc-explorer-menu-wrap">
            <button
              type="button"
              class="btn btn--sm btn--icon rc-explorer-trigger"
              id="resMediaMenuBtn"
              title="Filter by media type"
              aria-label="Filter by media type"
              aria-haspopup="menu"
              aria-expanded="false"
            >${renderIcon('filter')}</button>
            <div class="rc-explorer-menu" id="resMediaPopover" role="menu" hidden>
              ${MEDIA_FILTER_OPTIONS.map(
                (opt) => `
                <button type="button" class="rc-explorer-menu-item" role="menuitemradio" aria-checked="false" data-media-filter="${escapeHtml(opt.value)}">
                  <span class="rc-explorer-check"></span>
                  <span>${escapeHtml(opt.label)}</span>
                </button>
              `
              ).join('')}
            </div>
          </div>
          <div id="resSortHost" class="rc-explorer-menu-wrap">
            <button
              type="button"
              class="btn btn--sm rc-explorer-trigger"
              id="resSortMenuBtn"
              title="Sort assets"
              aria-haspopup="menu"
              aria-expanded="false"
            >
              ${renderIcon('arrowUpDown')}<span>Sort by</span>
            </button>
            <div class="rc-explorer-menu" id="resSortPopover" role="menu" hidden>
              ${SORT_FIELD_OPTIONS.map(
                (opt) => `
                <button type="button" class="rc-explorer-menu-item" role="menuitemradio" aria-checked="false" data-sort-field="${escapeHtml(opt.value)}">
                  <span class="rc-explorer-check"></span>
                  <span>${escapeHtml(opt.label)}</span>
                </button>
              `
              ).join('')}
              <div class="rc-explorer-menu-sep" role="separator"></div>
              <button type="button" class="rc-explorer-menu-item" role="menuitemradio" aria-checked="false" data-sort-dir="asc">
                <span class="rc-explorer-check"></span>
                <span>Ascending</span>
              </button>
              <button type="button" class="rc-explorer-menu-item" role="menuitemradio" aria-checked="false" data-sort-dir="desc">
                <span class="rc-explorer-check"></span>
                <span>Descending</span>
              </button>
            </div>
          </div>
          <div id="resViewModeHost">
            <div class="topbar-tabs" id="resViewModeSeg" style="padding:2px;">
              <button type="button" class="topbar-tab" id="resViewGridBtn" data-view-mode="grid" style="height:24px;padding:0 8px;" title="Grid View" aria-label="Grid View">
                ${renderIcon('grid')}
              </button>
              <button type="button" class="topbar-tab" id="resViewListBtn" data-view-mode="list" style="height:24px;padding:0 8px;" title="List View" aria-label="List View">
                ${renderIcon('list')}
              </button>
            </div>
          </div>
          <button type="button" class="btn btn--sm" id="resOpenOutBtn" title="Open job output folder">
            ${renderIcon('folderOpen')}<span>Output</span>
          </button>
        </div>
      </div>

      <div class="rc-inline-note rc-inline-note--warning res-truncation-notice" id="resTruncationNotice" hidden></div>

      <div class="page-scroll" id="resGalleryViewHost" style="padding:0;"></div>

      <div class="results-csv-layout" id="resCsvViewHost" hidden>
        <div class="card items-table-card" style="min-height:0;">
          <div class="items-table-header">
            <div style="display:flex;align-items:center;gap:10px;min-width:0;flex-wrap:wrap;">
              <span class="eyebrow-label" style="margin:0;">Platform Preview</span>
              <div id="resCsvPlatformHost" style="width:185px;"></div>
            </div>
            <span class="field-hint">Inline edits auto-save and mark affected CSVs as Needs Re-export</span>
          </div>
          <div class="items-table-scroll" id="resCsvTableScroll">
            <table class="data-table csv-preview-table">
              <colgroup id="resCsvColgroup"></colgroup>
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

          <div class="csv-platform-list" id="resPlatformList"></div>

          <div class="res-video-csv-note" id="resVideoCsvNote" hidden>
            ${renderIcon('alertTriangle')}
            <span>Video note: embedded metadata covers Adobe Stock and OS players; Shutterstock, 123RF, Depositphotos, and Vecteezy still require exported CSVs for videos.</span>
          </div>

          <div class="field-hint tabular-nums" id="resSelectedPlatSummary" style="margin-top:auto;padding-top:8px;border-top:1px solid var(--rc-border-subtle);">
            Selected: 0 / 6 platforms
          </div>
        </aside>
      </div>

      <div id="resPaginationHost" hidden></div>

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

  function getBaseOutputDir(state, job) {
    return (job?.output_dir || state.settings?.output_dir || '').trim();
  }

  function getFilteredAndSortedItems(state) {
    const items = state.results?.items || [];
    const filters = state.results?.filters || {};
    const search = String(filters.search || '').trim().toLowerCase();
    const statusFilter = String(filters.status || '').toLowerCase();
    const mediaFilter = String(filters.media_type || '').toLowerCase();
    const sortBy = state.results?.sortBy || 'order';
    const sortDir = state.results?.sortDir === 'desc' ? 'desc' : 'asc';
    const dir = sortDir === 'desc' ? -1 : 1;

    const indexed = items
      .map((item, idx) => ({ item, idx }))
      .filter(({ item }) => {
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

    indexed.sort((a, b) => {
      let cmp = 0;
      if (sortBy === 'filename') {
        cmp = String(a.item.filename || '').localeCompare(String(b.item.filename || ''));
      } else if (sortBy === 'title_len') {
        cmp = String(a.item.title || '').length - String(b.item.title || '').length;
      } else if (sortBy === 'kw_count') {
        cmp = getItemKeywordsPreview(a.item).count - getItemKeywordsPreview(b.item).count;
      } else if (sortBy === 'size') {
        cmp = Number(a.item.size_bytes || 0) - Number(b.item.size_bytes || 0);
      } else {
        cmp = a.idx - b.idx;
      }
      if (cmp !== 0) {
        return cmp * dir;
      }
      return (a.idx - b.idx) * dir;
    });

    return indexed.map((entry) => entry.item);
  }

  async function refreshExportsOnly(jobId) {
    if (!jobId) {
      if (!disposed) {
        store.patchResults({ exports: [] });
      }
      return;
    }
    const reqSeq = loadSeq;
    try {
      const expRes = await api.getJobExports(jobId);
      if (disposed || reqSeq !== loadSeq) {
        return;
      }
      if (store.getState().results.selectedJobId === jobId || getSelectedJob(store.getState())?.id === jobId) {
        store.patchResults({ exports: expRes?.files || [] });
      }
    } catch {
      // Non-fatal while browsing
    }
  }

  function getCompatibleCsvRows(state, filtered = getFilteredAndSortedItems(state)) {
    const platformId = state.results?.csvPlatform || 'adobe_stock';
    return filtered.filter((it) => isExtensionSupportedForPlatform(platformId, getItemExtSource(it)));
  }

  function getActiveTabSelectableRows(state, filtered = getFilteredAndSortedItems(state)) {
    return (state.results?.activeTab || 'gallery') === 'csv'
      ? getCompatibleCsvRows(state, filtered)
      : filtered;
  }

  async function refreshJobItemsAndExports(jobId) {
    if (!jobId) {
      return;
    }
    const reqSeq = loadSeq;
    try {
      const [itemsRes, expRes] = await Promise.all([
        api.listJobItems(jobId, { limit: 5000, offset: 0 }),
        api.getJobExports(jobId).catch(() => ({ files: [] }))
      ]);
      if (disposed || reqSeq !== loadSeq) {
        return;
      }
      if (store.getState().results.selectedJobId !== jobId && getSelectedJob(store.getState())?.id !== jobId) {
        return;
      }
      const items = itemsRes?.items || [];
      lastGridRenderKey = '';
      lastCsvTableKey = '';
      store.patchResults({
        items,
        total: itemsRes?.total ?? items.length,
        exports: expRes?.files || []
      });
    } catch {
      // Non-fatal background refresh
    }
  }

  async function loadJobData(jobId) {
    const reqSeq = ++loadSeq;
    if (!jobId) {
      lastAnchorIndex = -1;
      if (!disposed) {
        store.patchResults({
          items: [],
          total: 0,
          exports: [],
          selectedItemIds: [],
          checkedItemIds: [],
          page: 1
        });
      }
      return;
    }
    try {
      const [itemsRes, expRes] = await Promise.all([
        api.listJobItems(jobId, { limit: 5000, offset: 0 }),
        api.getJobExports(jobId).catch(() => ({ files: [], output_dir: '' }))
      ]);
      if (disposed || reqSeq !== loadSeq) {
        return;
      }
      const items = itemsRes?.items || [];
      lastAnchorIndex = -1;
      store.patchResults({
        selectedJobId: jobId,
        items,
        total: itemsRes?.total ?? items.length,
        exports: expRes?.files || [],
        selectedItemIds: [],
        checkedItemIds: [],
        page: 1
      });
      lastGridRenderKey = '';
      lastCsvTableKey = '';
    } catch (err) {
      if (disposed || reqSeq !== loadSeq) {
        return;
      }
      showToast(err?.detail || err?.message || 'Failed to load job results', 'error');
    }
  }

  function applyUpdatedItemsToStore(updatedItems) {
    const list = (Array.isArray(updatedItems) ? updatedItems : [updatedItems]).filter(Boolean);
    if (list.length === 0) {
      return;
    }
    const byId = new Map(list.map((entry) => [entry.id, entry]));
    const curState = store.getState();
    const nextResultsItems = (curState.results?.items || []).map((entry) =>
      byId.has(entry.id) ? { ...entry, ...byId.get(entry.id) } : entry
    );
    store.patchResults({ items: nextResultsItems });
    const touchedJobId = list[0].job_id;
    if (curState.activeJob && (!touchedJobId || curState.activeJob.id === touchedJobId)) {
      const nextActiveItems = (curState.activeItems || []).map((entry) =>
        byId.has(entry.id) ? { ...entry, ...byId.get(entry.id) } : entry
      );
      store.setActiveJob(curState.activeJob, nextActiveItems);
    }
    lastGridRenderKey = '';
    lastCsvTableKey = '';
    void refreshExportsOnly(touchedJobId || getSelectedJob(store.getState())?.id);
  }

  function applyUpdatedItemToStore(updatedItem) {
    applyUpdatedItemsToStore(updatedItem ? [updatedItem] : []);
  }

  function openEditorModalForItem(item) {
    if (!item) {
      return;
    }
    const cur = store.getState();
    const job = getSelectedJob(cur);
    const jobLocked = isJobExecuting(job);
    const targetJobId = job?.id ?? item?.job_id ?? null;
    const checkedIds = (cur.results?.checkedItemIds || []).filter((id) => id !== undefined && id !== null);
    const checkedSet = new Set(checkedIds);
    if (checkedSet.size >= 2 && checkedSet.has(item.id)) {
      const checkedItems = (cur.results?.items || []).filter((entry) => checkedSet.has(entry.id));
      if (checkedItems.length >= 2) {
        openBulkItemDetailModal({
          items: checkedItems,
          settings: cur.settings || {},
          api,
          thumbnailLoader,
          jobLocked,
          store,
          jobId: targetJobId,
          onApplied: (updatedItems) => {
            applyUpdatedItemsToStore(updatedItems);
          },
          onReEmbedded: (updatedItems) => {
            applyUpdatedItemsToStore(updatedItems);
          }
        });
        return;
      }
    }
    openItemDetailModal({
      item,
      settings: cur.settings || {},
      api,
      thumbnailLoader,
      jobLocked,
      store,
      jobId: targetJobId,
      onSaved: (updated) => {
        applyUpdatedItemToStore(updated);
      }
    });
  }

  function handleRowCheckboxClick(rowList, idx, itemId, evt) {
    evt.stopPropagation();
    const currentChecked = new Set(store.getState().results?.checkedItemIds || []);
    if (evt.shiftKey && lastAnchorIndex >= 0 && lastAnchorIndex < rowList.length) {
      const start = Math.min(lastAnchorIndex, idx);
      const end = Math.max(lastAnchorIndex, idx);
      for (let i = start; i <= end; i += 1) {
        const target = rowList[i];
        if (target?.id !== undefined) {
          currentChecked.add(target.id);
        }
      }
    } else if (currentChecked.has(itemId)) {
      currentChecked.delete(itemId);
    } else {
      currentChecked.add(itemId);
    }
    lastAnchorIndex = idx;
    store.patchResults({
      checkedItemIds: Array.from(currentChecked),
      selectedItemIds: [],
      focusItemId: null
    });
  }

  function handleRowContainerClick(rowList, idx, itemId, evt) {
    const resState = store.getState().results || {};
    const currentSelected = new Set(resState.selectedItemIds || []);
    const currentChecked = new Set(resState.checkedItemIds || []);

    if (evt.shiftKey) {
      let anchor = lastAnchorIndex;
      if (anchor < 0) {
        const activeId = resState.selectedItemIds?.[0];
        anchor = activeId !== undefined ? rowList.findIndex((it) => it.id === activeId) : -1;
      }
      if (anchor < 0) {
        anchor = idx;
      }
      const start = Math.min(anchor, idx);
      const end = Math.max(anchor, idx);
      for (let i = start; i <= end; i += 1) {
        const target = rowList[i];
        if (target?.id !== undefined) {
          currentChecked.add(target.id);
        }
      }
      lastAnchorIndex = idx;
      store.patchResults({
        checkedItemIds: Array.from(currentChecked),
        selectedItemIds: [],
        focusItemId: null
      });
      return;
    }

    if (evt.ctrlKey || evt.metaKey) {
      const nextChecked = new Set(currentChecked);
      for (const prevId of currentSelected) {
        if (prevId !== itemId) {
          nextChecked.add(prevId);
        }
      }
      if (nextChecked.has(itemId)) {
        nextChecked.delete(itemId);
      } else {
        nextChecked.add(itemId);
      }
      lastAnchorIndex = idx;
      store.patchResults({
        checkedItemIds: Array.from(nextChecked),
        selectedItemIds: [],
        focusItemId: null
      });
      return;
    }

    if (currentChecked.size > 0) {
      if (currentChecked.has(itemId)) {
        currentChecked.delete(itemId);
      } else {
        currentChecked.add(itemId);
      }
      lastAnchorIndex = idx;
      store.patchResults({
        checkedItemIds: Array.from(currentChecked),
        selectedItemIds: [],
        focusItemId: null
      });
      return;
    }

    if (currentSelected.size === 1 && currentSelected.has(itemId)) {
      lastAnchorIndex = -1;
      store.patchResults({ selectedItemIds: [], checkedItemIds: [], focusItemId: null });
    } else {
      lastAnchorIndex = idx;
      store.patchResults({ selectedItemIds: [itemId], checkedItemIds: [], focusItemId: null });
    }
  }

  function syncSelectionUi(state, filtered = getFilteredAndSortedItems(state)) {
    const job = getSelectedJob(state);
    const selectedSet = new Set(state.results?.selectedItemIds || []);
    const checkedSet = new Set(state.results?.checkedItemIds || []);
    const focusId = state.results?.focusItemId ?? null;
    const selectableRows = getActiveTabSelectableRows(state, filtered);
    const selectableIds = selectableRows.map((it) => it.id);
    const allSelectableChecked =
      selectableIds.length > 0 && selectableIds.every((id) => checkedSet.has(id));
    const someSelectableChecked =
      selectableIds.some((id) => checkedSet.has(id));

    const bar = container.querySelector('#resSelectionBar');
    const selectAllBtn = container.querySelector('#resSelectAllBtn');
    const editCheckedBtn = container.querySelector('#resEditCheckedBtn');
    const deleteCheckedBtn = container.querySelector('#resDeleteCheckedBtn');

    if (bar) {
      bar.hidden = checkedSet.size === 0;
    }
    if (selectAllBtn) {
      selectAllBtn.textContent = allSelectableChecked ? 'Deselect All' : 'Select All';
    }
    if (editCheckedBtn) {
      editCheckedBtn.disabled = !job || checkedSet.size === 0;
      editCheckedBtn.innerHTML = `${renderIcon('sliders')}<span>Edit (${checkedSet.size})</span>`;
    }
    if (deleteCheckedBtn) {
      deleteCheckedBtn.disabled = !job || isJobExecuting(job) || checkedSet.size === 0;
      deleteCheckedBtn.innerHTML = `${renderIcon('trash')}<span>Delete (${checkedSet.size})</span>`;
    }

    container.querySelectorAll('#resGalleryViewHost [data-item-id]').forEach((el) => {
      if (el.tagName === 'INPUT') {
        return;
      }
      const id = Number(el.dataset.itemId);
      const isChecked = checkedSet.has(id);
      el.classList.toggle('is-selected', selectedSet.has(id));
      el.classList.toggle('is-checked', isChecked);
      el.classList.toggle('is-focused', focusId === id);
      const cb = el.querySelector('[data-row-select]');
      if (cb) {
        cb.checked = isChecked;
      }
    });

    const csvSelectAll = container.querySelector('#resCsvSelectAll');
    if (csvSelectAll) {
      csvSelectAll.checked = allSelectableChecked;
      csvSelectAll.indeterminate = someSelectableChecked && !allSelectableChecked;
    }
    container.querySelectorAll('#resCsvTbody tr[data-csv-row-id]').forEach((tr) => {
      const id = Number(tr.dataset.csvRowId);
      const isChecked = checkedSet.has(id);
      tr.classList.toggle('is-selected', selectedSet.has(id));
      tr.classList.toggle('is-checked', isChecked);
      tr.classList.toggle('is-focused', focusId === id);
      const cb = tr.querySelector('[data-csv-check-id]');
      if (cb) {
        cb.checked = isChecked;
      }
    });
  }

  async function saveInlinePatchWithBulk(item, patch) {
    const curState = store.getState();
    const job = getSelectedJob(curState);
    if (isJobExecuting(job)) {
      showToast('Stop the active job before editing metadata', 'warning');
      return;
    }
    const checkedIds = (curState.results?.checkedItemIds || []).filter((id) => id !== undefined && id !== null);
    const shouldBulk =
      checkedIds.length >= 2 &&
      checkedIds.includes(item?.id) &&
      typeof api.bulkPatchAssets === 'function';
    try {
      if (shouldBulk) {
        const res = await api.bulkPatchAssets(checkedIds, patch);
        const updatedList = Array.isArray(res?.items) ? res.items : [];
        if (updatedList.length > 0) {
          applyUpdatedItemsToStore(updatedList);
        } else {
          void refreshJobItemsAndExports(job?.id || item?.job_id);
        }
        const count = res?.updated_count ?? (updatedList.length || checkedIds.length);
        showToast(`Saved changes to ${count} checked item(s)`, 'success');
      } else {
        const updated = await api.patchAsset(item.id, { ...patch, re_embed_exif: false });
        applyUpdatedItemToStore(updated);
        showToast(`Saved ${item.filename || 'item'}`, 'success');
      }
    } catch (err) {
      showToast(err?.detail || err?.message || 'Failed to update metadata', 'error');
      lastCsvTableKey = '';
      renderAll(store.getState());
    }
  }

  async function saveInlineField(item, fieldName, rawValue) {
    const patch =
      fieldName === 'keywords'
        ? { keywords: parseKeywordsText(rawValue) }
        : { [fieldName]: String(rawValue ?? '').trim() };
    await saveInlinePatchWithBulk(item, patch);
  }

  async function saveInlinePlatformMeta(item, metaKey, nextValue) {
    await saveInlinePatchWithBulk(item, {
      platform_meta: { [metaKey]: String(nextValue ?? '').trim() }
    });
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

    const requestBody = { platforms: selectedPlatforms };
    if (!(job.output_dir || '').trim() && state.settings?.output_dir) {
      requestBody.output_dir = resolveDefaultCsvOutputDir(state.settings.output_dir);
    }

    isExporting = true;
    renderCsvPanel(store.getState());
    try {
      const res = await api.exportJobCsvs(job.id, requestBody);
      const exportedCount = Object.keys(res?.exported_files || {}).length;
      store.patch({ lastCsvExport: res });
      await refreshExportsOnly(job.id);
      if (Array.isArray(res?.failed_platforms) && res.failed_platforms.length > 0) {
        showToast(`Exported ${exportedCount} CSV(s); failed: ${res.failed_platforms.join(', ')}`, 'warning');
      } else if (exportedCount === 0) {
        showToast('Skipped CSV export: 0 compatible completed assets for selected platform(s)', 'info');
      } else {
        showToast(`Exported ${exportedCount} platform CSV file(s)`, 'success');
      }
      if (exportedCount > 0) {
        const exportedPlatforms = Object.keys(res?.exported_files || {});
        const resolvedOutDir =
          String(res?.output_dir || '').trim() ||
          resolveDefaultCsvOutputDir(job.output_dir || state.settings?.output_dir || '');
        openExportCompleteModal({
          exportedPlatforms,
          exportedCount,
          outputDir: resolvedOutDir,
          failedPlatforms: Array.isArray(res?.failed_platforms) ? res.failed_platforms : [],
          onOpenOutputFolder: async () => {
            if (!resolvedOutDir || typeof globalThis.window?.rjMeta?.openPath !== 'function') {
              return;
            }
            try {
              const opened = await globalThis.window.rjMeta.openPath(resolvedOutDir);
              if (opened === false) {
                showToast('Unable to open export folder on disk', 'warning');
              }
            } catch {
              showToast('Unable to open export folder on disk', 'warning');
            }
          }
        });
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

  function hydrateGalleryThumbnails(host, items, size) {
    resThumbObserver?.disconnect?.();
    resThumbObserver = null;
    if (typeof thumbnailLoader?.loadAsset !== 'function' || !host) {
      return;
    }
    const fetchThumb = (item, box) => {
      if (!item?.id || !box?.isConnected || box.dataset.thumbLoaded === '1') {
        return;
      }
      box.dataset.thumbLoaded = '1';
      void thumbnailLoader.loadAsset(item.id, size).then((url) => {
        if (!url || !box.isConnected) {
          return;
        }
        const existingImg = box.querySelector('img');
        if (!existingImg || existingImg.src !== url) {
          box.innerHTML = `<img src="${url}" alt="${escapeHtml(item.filename || '')}" />`;
        }
      });
    };

    const itemsById = new Map(items.map((it) => [it.id, it]));
    const boxes = Array.from(host.querySelectorAll('[data-res-thumb-id]'));
    if (typeof IntersectionObserver !== 'function') {
      for (const box of boxes) {
        const item = itemsById.get(Number(box.dataset.resThumbId));
        if (item) {
          fetchThumb(item, box);
        }
      }
      return;
    }

    resThumbObserver = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) {
            continue;
          }
          const box = entry.target;
          resThumbObserver?.unobserve?.(box);
          const item = itemsById.get(Number(box.dataset.resThumbId));
          if (item) {
            fetchThumb(item, box);
          }
        }
      },
      { root: host, rootMargin: '120px' }
    );

    for (const box of boxes) {
      resThumbObserver.observe(box);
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
      resThumbObserver?.disconnect?.();
      resThumbObserver = null;
      return;
    }
    host.hidden = false;

    const viewMode = state.results?.viewMode === 'list' ? 'list' : 'grid';
    const focusId = state.results?.focusItemId;
    const pageInfo = paginateItems(
      filtered,
      state.results?.page || 1,
      state.results?.pageSize || DEFAULT_PAGE_SIZE
    );
    const pageItems = pageInfo.items;
    const renderKey = [
      job?.id || 'none',
      viewMode,
      pageInfo.page,
      pageInfo.pageSize,
      pageItems
        .map((it) => {
          const kwInfo = getItemKeywordsPreview(it);
          return `${it.id}:${it.status}:${it.title || ''}:${it.description || ''}:${kwInfo.count}:${kwInfo.preview}`;
        })
        .join('|')
    ].join('::');

    if (renderKey === lastGridRenderKey) {
      syncSelectionUi(state, filtered);
      return;
    }
    lastGridRenderKey = renderKey;

    if (!job) {
      resThumbObserver?.disconnect?.();
      resThumbObserver = null;
      host.innerHTML = `<div class="empty-state" style="margin-top:48px;">No processed jobs yet. Stage media in Workspace to generate metadata.</div>`;
      syncSelectionUi(state, filtered);
      return;
    }
    if (filtered.length === 0) {
      resThumbObserver?.disconnect?.();
      resThumbObserver = null;
      host.innerHTML = `<div class="empty-state" style="margin-top:48px;">No assets match the current job filters.</div>`;
      syncSelectionUi(state, filtered);
      return;
    }

    const selectedSet = new Set(state.results?.selectedItemIds || []);
    const checkedSet = new Set(state.results?.checkedItemIds || []);

    if (viewMode === 'list') {
      host.innerHTML = `
        <div class="gallery-grid view-list">
          ${pageItems
            .map((item, pagePos) => {
              const globalIdx = pageInfo.startIndex + pagePos;
              const stBadge = normalizeStatusBadge(item.status);
              const kwInfo = getItemKeywordsPreview(item);
              const titleText = item.title || item.description || 'No generated title';
              const isSelected = selectedSet.has(item.id);
              const isChecked = checkedSet.has(item.id);
              const selectedClass = isSelected ? 'is-selected' : '';
              const checkedClass = isChecked ? 'is-checked' : '';
              const focusedClass = focusId === item.id ? 'is-focused' : '';
              return `
                <div class="gallery-card rc-clip-card is-list ${selectedClass} ${checkedClass} ${focusedClass}" data-item-id="${item.id}" data-idx="${globalIdx}" tabindex="0">
                  <div class="rc-clip-select-wrap">
                    <input type="checkbox" class="rj-checkbox" data-row-select="1" data-item-id="${item.id}" aria-label="Select ${escapeHtml(item.filename || 'item')}" ${isChecked ? 'checked' : ''} />
                  </div>
                  <div class="gallery-thumb" data-res-thumb-id="${item.id}">
                    ${getMediaPlaceholderIcon(item.media_type)}
                  </div>
                  <div class="rc-clip-card-body">
                    <div class="gallery-card-title" title="${escapeHtml(item.filename || '')}">${escapeHtml(item.filename || '')}</div>
                    <span class="status-dot-badge status-dot-badge--${stBadge.tone}">${escapeHtml(stBadge.label)}</span>
                  </div>
                  <div class="rc-clip-card-keywords-col">
                    <div class="gallery-card-subtitle" title="${escapeHtml(titleText)}">${escapeHtml(titleText)}</div>
                    <span class="gallery-card-keywords-text" title="${escapeHtml(kwInfo.preview)}">${escapeHtml(kwInfo.preview)}</span>
                  </div>
                  <div class="rc-clip-card-actions">
                    <button type="button" class="btn btn--sm" data-edit-item-id="${item.id}">Edit</button>
                  </div>
                </div>
              `;
            })
            .join('')}
        </div>
      `;
    } else {
      host.innerHTML = `
        <div class="gallery-grid">
          ${pageItems
            .map((item, pagePos) => {
              const globalIdx = pageInfo.startIndex + pagePos;
              const stBadge = normalizeStatusBadge(item.status);
              const kwInfo = getItemKeywordsPreview(item);
              const titleText = item.title || item.description || 'No generated title';
              const isSelected = selectedSet.has(item.id);
              const isChecked = checkedSet.has(item.id);
              const selectedClass = isSelected ? 'is-selected' : '';
              const checkedClass = isChecked ? 'is-checked' : '';
              const focusedClass = focusId === item.id ? 'is-focused' : '';
              return `
                <div class="gallery-card rc-clip-card ${selectedClass} ${checkedClass} ${focusedClass}" data-item-id="${item.id}" data-idx="${globalIdx}" tabindex="0">
                  <div class="gallery-thumb-wrap">
                    <div class="rc-clip-select-wrap">
                      <input type="checkbox" class="rj-checkbox" data-row-select="1" data-item-id="${item.id}" aria-label="Select ${escapeHtml(item.filename || 'item')}" ${isChecked ? 'checked' : ''} />
                    </div>
                    <div class="gallery-thumb-badges">
                      <span class="status-dot-badge status-dot-badge--${stBadge.tone}">${escapeHtml(stBadge.label)}</span>
                    </div>
                    <div class="gallery-thumb" data-res-thumb-id="${item.id}">
                      ${getMediaPlaceholderIcon(item.media_type)}
                    </div>
                  </div>
                  <div class="gallery-card-details">
                    <div class="gallery-card-head">
                      <div class="gallery-card-title" title="${escapeHtml(item.filename || '')}">${escapeHtml(item.filename || '')}</div>
                      <button type="button" class="btn btn--sm gallery-card-edit-btn" data-edit-item-id="${item.id}">Edit</button>
                    </div>
                    <div class="gallery-card-subtitle" title="${escapeHtml(titleText)}">${escapeHtml(titleText)}</div>
                    <div class="gallery-card-keywords">
                      <span class="gallery-card-keywords-text" title="${escapeHtml(kwInfo.preview)}">${escapeHtml(kwInfo.preview)}</span>
                    </div>
                  </div>
                </div>
              `;
            })
            .join('')}
        </div>
      `;
    }

    host.querySelectorAll('[data-item-id]').forEach((el) => {
      if (el.tagName === 'INPUT') {
        return;
      }
      const itemId = Number(el.dataset.itemId);
      const idx = Number(el.dataset.idx);
      const item = filtered[idx];
      const checkbox = el.querySelector('[data-row-select]');
      const selectWrap = el.querySelector('.rc-clip-select-wrap');

      selectWrap?.addEventListener('click', (evt) => {
        if (evt.target !== checkbox) {
          evt.stopPropagation();
          checkbox?.click();
        }
      });

      checkbox?.addEventListener('click', (evt) => {
        handleRowCheckboxClick(filtered, idx, itemId, evt);
      });

      el.addEventListener('click', (evt) => {
        if (evt.target?.closest?.('[data-edit-item-id], [data-row-select], .rc-clip-select-wrap')) {
          return;
        }
        handleRowContainerClick(filtered, idx, itemId, evt);
      });

      el.addEventListener('dblclick', (evt) => {
        if (evt.target?.closest?.('button, [data-row-select], .rc-clip-select-wrap')) {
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
      const focusedEl = host.querySelector(`.rc-clip-card[data-item-id="${focusId}"]`);
      if (focusedEl && typeof focusedEl.scrollIntoView === 'function') {
        scrolledFocusId = focusId;
        focusedEl.scrollIntoView({ block: 'nearest' });
      }
    }

    syncSelectionUi(state, filtered);
    hydrateGalleryThumbnails(host, pageItems, CANONICAL_THUMB_SIZE);
  }

  function renderCsvTable(state, job, filtered) {
    const csvHost = container.querySelector('#resCsvViewHost');
    if (!csvHost) {
      return;
    }
    if ((state.results?.activeTab || 'gallery') !== 'csv') {
      csvHost.hidden = true;
      destroyCsvInlineSelects();
      lastCsvTableKey = '';
      return;
    }
    csvHost.hidden = false;

    const platformId = state.results?.csvPlatform || 'adobe_stock';
    const headers = getPlatformTableHeaders(platformId);
    const colWidths = getPlatformColWidths(platformId);
    const compatibleRows = getCompatibleCsvRows(state, filtered);
    const pageInfo = paginateItems(
      compatibleRows,
      state.results?.page || 1,
      state.results?.pageSize || DEFAULT_PAGE_SIZE
    );
    const pageRows = pageInfo.items;

    const videoNoteEl = container.querySelector('#resVideoCsvNote');
    if (videoNoteEl) {
      const hasVideoAssets = (state.results?.items || []).some(
        (it) => String(it?.media_type || '').toLowerCase() === 'video'
      );
      videoNoteEl.hidden = !job || !hasVideoAssets;
    }

    const tableKey = [
      job?.id || 'none',
      platformId,
      job?.status || '',
      state.settings?.country_123rf || 'ID',
      pageInfo.page,
      pageInfo.pageSize,
      pageRows
        .map(
          (it) =>
            `${it.id}:${it.filename || ''}:${it.title || ''}:${it.description || ''}:${(it.keywords || []).join(',')}:${it.adobe_category_id || ''}:${it.shutterstock_category || ''}:${JSON.stringify(it.platform_meta || {})}`
        )
        .join('|')
    ].join('::');

    if (tableKey === lastCsvTableKey) {
      return;
    }
    lastCsvTableKey = tableKey;

    const colgroup = container.querySelector('#resCsvColgroup');
    const thead = container.querySelector('#resCsvThead');
    const tbody = container.querySelector('#resCsvTbody');
    if (!thead || !tbody) {
      return;
    }

    if (colgroup) {
      colgroup.innerHTML = colWidths.map((w) => `<col style="width:${w};" />`).join('');
    }
    thead.innerHTML = `<tr><th class="csv-col-center csv-checkbox-col" title="Select all compatible rows"><input type="checkbox" class="rj-checkbox" id="resCsvSelectAll" aria-label="Select all CSV rows" /></th>${headers
      .map(
        (label) =>
          `<th class="${getCsvColAlignClass(label)}" title="${escapeHtml(label)}">${escapeHtml(label)}</th>`
      )
      .join('')}</tr>`;
    destroyCsvInlineSelects();

    const csvSelectAll = thead.querySelector('#resCsvSelectAll');
    csvSelectAll?.addEventListener('change', () => {
      const checkedSet = new Set(store.getState().results?.checkedItemIds || []);
      const rowIds = compatibleRows.map((it) => it.id);
      const allChecked = rowIds.length > 0 && rowIds.every((id) => checkedSet.has(id));
      lastAnchorIndex = -1;
      store.patchResults({
        checkedItemIds: allChecked ? [] : rowIds,
        selectedItemIds: [],
        focusItemId: null
      });
    });

    const totalCols = headers.length + 1;
    if (!job || compatibleRows.length === 0) {
      const emptyMsg = !job
        ? 'No persisted job selected.'
        : filtered.length === 0
          ? 'No rows match the current filter.'
          : `0 compatible assets for ${EXPORT_PLATFORMS.find((p) => p.id === platformId)?.label || platformId}.`;
      tbody.innerHTML = `<tr><td colspan="${totalCols}"><div class="empty-state">${escapeHtml(emptyMsg)}</div></td></tr>`;
      return;
    }

    const jobLocked = isJobExecuting(job);
    const disabledAttr = jobLocked ? 'disabled' : '';
    const selectedSet = new Set(state.results?.selectedItemIds || []);
    const checkedSet = new Set(state.results?.checkedItemIds || []);

    const buildCheckboxCell = (item, isChecked) => `
      <td class="csv-col-center csv-checkbox-col">
        <input type="checkbox" class="rj-checkbox" data-csv-check-id="${item.id}" aria-label="Select ${escapeHtml(item.filename || 'item')}" ${isChecked ? 'checked' : ''} />
      </td>
    `;

    const buildToggleBtn = (itemId, metaKey, currentVal) => {
      const val = currentVal === 'yes' ? 'yes' : 'no';
      const nextVal = val === 'yes' ? 'no' : 'yes';
      return `<button type="button" class="csv-pill-btn ${val === 'yes' ? 'is-accent' : ''}" data-csv-meta-toggle="${metaKey}" data-item-id="${itemId}" data-next-val="${nextVal}" ${disabledAttr}>${escapeHtml(val)}</button>`;
    };

    const buildCycleBtn = (itemId, metaKey, currentVal, options) => {
      const idx = Math.max(0, options.indexOf(currentVal));
      const nextVal = options[(idx + 1) % options.length];
      return `<button type="button" class="csv-pill-btn" data-csv-meta-toggle="${metaKey}" data-item-id="${itemId}" data-next-val="${escapeHtml(nextVal)}" ${disabledAttr}>${escapeHtml(currentVal)}</button>`;
    };

    const buildFilenameCell = (item) => {
      const fullName = String(item?.filename || '');
      const stemName = stripFileExtension(fullName) || fullName;
      return `
        <td class="csv-col-left csv-filename-cell">
          <div class="csv-filename-stem" title="${escapeHtml(fullName)}">${escapeHtml(stemName)}</div>
        </td>
      `;
    };

    const buildActionCell = (itemId) => `
      <td class="csv-col-center csv-action-cell">
        <button type="button" class="btn btn--sm" data-csv-open-modal="${itemId}">Edit</button>
      </td>
    `;

    tbody.innerHTML = pageRows
      .map((item, pagePos) => {
        const globalIdx = pageInfo.startIndex + pagePos;
        const kwText = Array.isArray(item.keywords) ? item.keywords.join(', ') : item.keywords_text || '';
        const itemLabelName = item.filename || 'item';
        const meta = resolveItemPlatformMeta(item, state.settings);
        const rowCls = [
          selectedSet.has(item.id) ? 'is-selected' : '',
          checkedSet.has(item.id) ? 'is-checked' : ''
        ]
          .filter(Boolean)
          .join(' ');
        const checkCell = buildCheckboxCell(item, checkedSet.has(item.id));

        if (platformId === 'shutterstock') {
          const ssDescription = formatShutterstockEditorialDescription(item.description || '', {
            editorial: meta.shutterstock_editorial,
            location: meta.shutterstock_editorial_location,
            editorialDate: meta.shutterstock_editorial_date
          });
          return `
            <tr data-csv-row-id="${item.id}" data-csv-idx="${globalIdx}" class="${rowCls}">
              ${checkCell}
              ${buildFilenameCell(item)}
              <td class="csv-col-left"><input type="text" class="csv-cell-input" data-csv-field="description" data-item-id="${item.id}" aria-label="${escapeHtml(`Description for ${itemLabelName}`)}" value="${escapeHtml(ssDescription)}" ${disabledAttr} /></td>
              <td class="csv-col-left"><input type="text" class="csv-cell-input" data-csv-field="keywords" data-item-id="${item.id}" aria-label="${escapeHtml(`Keywords for ${itemLabelName}`)}" value="${escapeHtml(kwText)}" ${disabledAttr} /></td>
              <td class="csv-col-left csv-select-cell"><div class="csv-inline-select-host" data-csv-select="shutterstock_category" data-item-id="${item.id}"></div></td>
              <td class="csv-col-center csv-toggle-cell">${buildToggleBtn(item.id, 'shutterstock_editorial', meta.shutterstock_editorial)}</td>
              <td class="csv-col-center csv-toggle-cell">${buildToggleBtn(item.id, 'shutterstock_mature', meta.shutterstock_mature)}</td>
              <td class="csv-col-center csv-toggle-cell">${buildToggleBtn(item.id, 'shutterstock_illustration', meta.shutterstock_illustration)}</td>
              ${buildActionCell(item.id)}
            </tr>
          `;
        }

        if (platformId === '123rf') {
          return `
            <tr data-csv-row-id="${item.id}" data-csv-idx="${globalIdx}" class="${rowCls}">
              ${checkCell}
              ${buildFilenameCell(item)}
              <td class="csv-col-left"><input type="text" class="csv-cell-input" data-csv-field="description" data-item-id="${item.id}" aria-label="${escapeHtml(`Description for ${itemLabelName}`)}" value="${escapeHtml(item.description || '')}" ${disabledAttr} /></td>
              <td class="csv-col-left"><input type="text" class="csv-cell-input" data-csv-field="keywords" data-item-id="${item.id}" aria-label="${escapeHtml(`Keywords for ${itemLabelName}`)}" value="${escapeHtml(kwText)}" ${disabledAttr} /></td>
              <td class="csv-col-left csv-select-cell"><div class="csv-inline-select-host" data-csv-select="country_123rf" data-item-id="${item.id}"></div></td>
              ${buildActionCell(item.id)}
            </tr>
          `;
        }

        if (platformId === 'vecteezy') {
          return `
            <tr data-csv-row-id="${item.id}" data-csv-idx="${globalIdx}" class="${rowCls}">
              ${checkCell}
              ${buildFilenameCell(item)}
              <td class="csv-col-left"><input type="text" class="csv-cell-input" data-csv-field="title" data-item-id="${item.id}" aria-label="${escapeHtml(`Title for ${itemLabelName}`)}" value="${escapeHtml(item.title || '')}" ${disabledAttr} /></td>
              <td class="csv-col-left"><input type="text" class="csv-cell-input" data-csv-field="description" data-item-id="${item.id}" aria-label="${escapeHtml(`Description for ${itemLabelName}`)}" value="${escapeHtml(item.description || '')}" ${disabledAttr} /></td>
              <td class="csv-col-left"><input type="text" class="csv-cell-input" data-csv-field="keywords" data-item-id="${item.id}" aria-label="${escapeHtml(`Keywords for ${itemLabelName}`)}" value="${escapeHtml(kwText)}" ${disabledAttr} /></td>
              <td class="csv-col-center csv-toggle-cell">${buildCycleBtn(item.id, 'vecteezy_license', meta.vecteezy_license, VECTEEZY_LICENSES)}</td>
              ${buildActionCell(item.id)}
            </tr>
          `;
        }

        if (platformId === 'depositphotos') {
          return `
            <tr data-csv-row-id="${item.id}" data-csv-idx="${globalIdx}" class="${rowCls}">
              ${checkCell}
              ${buildFilenameCell(item)}
              <td class="csv-col-left"><input type="text" class="csv-cell-input" data-csv-field="description" data-item-id="${item.id}" aria-label="${escapeHtml(`Description for ${itemLabelName}`)}" value="${escapeHtml(item.description || '')}" ${disabledAttr} /></td>
              <td class="csv-col-left"><input type="text" class="csv-cell-input" data-csv-field="keywords" data-item-id="${item.id}" aria-label="${escapeHtml(`Keywords for ${itemLabelName}`)}" value="${escapeHtml(kwText)}" ${disabledAttr} /></td>
              <td class="csv-col-center csv-toggle-cell">${buildToggleBtn(item.id, 'depositphotos_nudity', meta.depositphotos_nudity)}</td>
              <td class="csv-col-center csv-toggle-cell">${buildToggleBtn(item.id, 'depositphotos_editorial', meta.depositphotos_editorial)}</td>
              ${buildActionCell(item.id)}
            </tr>
          `;
        }

        if (platformId === 'miricanvas') {
          return `
            <tr data-csv-row-id="${item.id}" data-csv-idx="${globalIdx}" class="${rowCls}">
              ${checkCell}
              ${buildFilenameCell(item)}
              <td class="csv-col-left"><input type="text" class="csv-cell-input" data-csv-field="title" data-item-id="${item.id}" aria-label="${escapeHtml(`Title for ${itemLabelName}`)}" value="${escapeHtml(item.title || '')}" ${disabledAttr} /></td>
              <td class="csv-col-left"><input type="text" class="csv-cell-input" data-csv-field="keywords" data-item-id="${item.id}" aria-label="${escapeHtml(`Keywords for ${itemLabelName}`)}" value="${escapeHtml(kwText)}" ${disabledAttr} /></td>
              <td class="csv-col-center csv-toggle-cell">${buildCycleBtn(item.id, 'miricanvas_tier', meta.miricanvas_tier, ['Premium', 'Standard'])}</td>
              <td class="csv-col-left csv-select-cell"><div class="csv-inline-select-host" data-csv-select="miricanvas_content_type" data-item-id="${item.id}"></div></td>
              ${buildActionCell(item.id)}
            </tr>
          `;
        }

        return `
          <tr data-csv-row-id="${item.id}" data-csv-idx="${globalIdx}" class="${rowCls}">
            ${checkCell}
            ${buildFilenameCell(item)}
            <td class="csv-col-left"><input type="text" class="csv-cell-input" data-csv-field="title" data-item-id="${item.id}" aria-label="${escapeHtml(`Title for ${itemLabelName}`)}" value="${escapeHtml(item.title || '')}" ${disabledAttr} /></td>
            <td class="csv-col-left"><input type="text" class="csv-cell-input" data-csv-field="keywords" data-item-id="${item.id}" aria-label="${escapeHtml(`Keywords for ${itemLabelName}`)}" value="${escapeHtml(kwText)}" ${disabledAttr} /></td>
            <td class="csv-col-left csv-select-cell"><div class="csv-inline-select-host" data-csv-select="adobe_category_id" data-item-id="${item.id}"></div></td>
            <td class="csv-col-center"><input type="text" class="csv-cell-input" data-csv-meta-key="adobe_releases" data-item-id="${item.id}" aria-label="${escapeHtml(`Releases for ${itemLabelName}`)}" value="${escapeHtml(meta.adobe_releases)}" placeholder="Optional" ${disabledAttr} /></td>
            ${buildActionCell(item.id)}
          </tr>
        `;
      })
      .join('');

    const adobeCatOptions = [{ value: '', label: 'None' }, ...ADOBE_CATEGORIES];
    const ssImageCatOptions = [
      { value: '', label: 'None' },
      ...SHUTTERSTOCK_IMAGE_CATEGORIES.map((c) => ({ value: c, label: c }))
    ];
    const ssVideoCatOptions = [
      { value: '', label: 'None' },
      ...SHUTTERSTOCK_VIDEO_CATEGORIES.map((c) => ({ value: c, label: c }))
    ];
    const miriContentTypeOptions = MIRICANVAS_CONTENT_TYPES.map((ct) => ({ value: ct, label: ct }));

    tbody.querySelectorAll('[data-csv-select]').forEach((selectHost) => {
      const field = selectHost.dataset.csvSelect;
      const itemId = Number(selectHost.dataset.itemId);
      const item = pageRows.find((it) => it.id === itemId);
      if (!item) {
        return;
      }
      const meta = resolveItemPlatformMeta(item, state.settings);

      if (field === 'adobe_category_id') {
        const sel = new CustomSelect(selectHost, {
          items: adobeCatOptions,
          value: String(item.adobe_category_id || ''),
          placeholder: 'Category',
          searchPlaceholder: 'Filter category...',
          searchable: true,
          disabled: jobLocked,
          overlay: true,
          menuMinWidth: 220,
          ariaLabel: `Adobe Stock category for ${item.filename || 'item'}`,
          onChange: (nextVal) => {
            const latest = (store.getState().results?.items || []).find((it) => it.id === itemId) || item;
            void saveInlineField(latest, 'adobe_category_id', nextVal || '');
          }
        });
        csvInlineSelects.push(sel);
      } else if (field === 'shutterstock_category') {
        const isVid = String(item.media_type || '').toLowerCase() === 'video';
        const sel = new CustomSelect(selectHost, {
          items: isVid ? ssVideoCatOptions : ssImageCatOptions,
          value: String(item.shutterstock_category || ''),
          placeholder: 'Category',
          searchPlaceholder: 'Filter category...',
          searchable: true,
          disabled: jobLocked,
          overlay: true,
          menuMinWidth: 220,
          ariaLabel: `Shutterstock category for ${item.filename || 'item'}`,
          onChange: (nextVal) => {
            const latest = (store.getState().results?.items || []).find((it) => it.id === itemId) || item;
            void saveInlineField(latest, 'shutterstock_category', nextVal || '');
          }
        });
        csvInlineSelects.push(sel);
      } else if (field === 'country_123rf') {
        const curCountry = meta.country_123rf || 'ID';
        const countryOptions = ISO_3166_COUNTRIES.some((c) => c.value === curCountry)
          ? ISO_3166_COUNTRIES
          : [{ value: curCountry, label: curCountry }, ...ISO_3166_COUNTRIES];
        const sel = new CustomSelect(selectHost, {
          items: countryOptions,
          value: curCountry,
          placeholder: 'Country',
          searchPlaceholder: 'Search country or code...',
          searchable: true,
          disabled: jobLocked,
          overlay: true,
          menuMinWidth: 220,
          ariaLabel: `123RF country for ${item.filename || 'item'}`,
          onChange: (nextVal) => {
            const latest = (store.getState().results?.items || []).find((it) => it.id === itemId) || item;
            void saveInlinePlatformMeta(latest, 'country_123rf', String(nextVal || 'ID').toUpperCase());
          }
        });
        csvInlineSelects.push(sel);
      } else if (field === 'miricanvas_content_type') {
        const curCt = meta.miricanvas_content_type || 'Photo';
        const sel = new CustomSelect(selectHost, {
          items: miriContentTypeOptions,
          value: curCt,
          placeholder: 'Content Type',
          searchable: false,
          disabled: jobLocked,
          overlay: true,
          menuMinWidth: 180,
          ariaLabel: `MiriCanvas content type for ${item.filename || 'item'}`,
          onChange: (nextVal) => {
            const latest = (store.getState().results?.items || []).find((it) => it.id === itemId) || item;
            void saveInlinePlatformMeta(latest, 'miricanvas_content_type', nextVal || 'Photo');
          }
        });
        csvInlineSelects.push(sel);
      }
    });

    tbody.querySelectorAll('tr[data-csv-row-id]').forEach((tr) => {
      const itemId = Number(tr.dataset.csvRowId);
      const idx = Number(tr.dataset.csvIdx);
      const item = compatibleRows[idx];
      const checkbox = tr.querySelector('[data-csv-check-id]');
      const checkCell = tr.querySelector('.csv-checkbox-col');

      checkCell?.addEventListener('click', (evt) => {
        if (evt.target !== checkbox) {
          evt.stopPropagation();
          checkbox?.click();
        }
      });

      checkbox?.addEventListener('click', (evt) => {
        handleRowCheckboxClick(compatibleRows, idx, itemId, evt);
      });

      tr.addEventListener('click', (evt) => {
        if (
          evt.target?.closest?.(
            'input, textarea, button, .custom-select, .csv-pill-btn, [data-csv-open-modal], .csv-checkbox-col'
          )
        ) {
          return;
        }
        handleRowContainerClick(compatibleRows, idx, itemId, evt);
      });

      tr.addEventListener('dblclick', (evt) => {
        if (
          evt.target?.closest?.(
            'input, textarea, button, .custom-select, .csv-pill-btn, [data-csv-open-modal], .csv-checkbox-col'
          )
        ) {
          return;
        }
        openEditorModalForItem(item);
      });
    });

    tbody.querySelectorAll('[data-csv-field]').forEach((input) => {
      input.addEventListener('change', () => {
        const itemId = Number(input.dataset.itemId);
        const field = input.dataset.csvField;
        const curState = store.getState();
        const item = (curState.results?.items || []).find((it) => it.id === itemId);
        if (item) {
          let nextValue = input.value;
          if (curState.results?.csvPlatform === 'shutterstock' && field === 'description') {
            nextValue = stripShutterstockEditorialPrefix(nextValue);
            const curMeta = resolveItemPlatformMeta(item, curState.settings);
            const formatted = formatShutterstockEditorialDescription(nextValue, {
              editorial: curMeta.shutterstock_editorial,
              location: curMeta.shutterstock_editorial_location,
              editorialDate: curMeta.shutterstock_editorial_date
            });
            if (input.value !== formatted) {
              input.value = formatted;
            }
          }
          void saveInlineField(item, field, nextValue);
        }
      });
      input.addEventListener('keydown', (evt) => {
        if (evt.key === 'Enter') {
          input.blur();
        }
      });
    });

    tbody.querySelectorAll('[data-csv-meta-key]').forEach((input) => {
      input.addEventListener('change', () => {
        const itemId = Number(input.dataset.itemId);
        const metaKey = input.dataset.csvMetaKey;
        const item = (store.getState().results?.items || []).find((it) => it.id === itemId);
        if (item && metaKey) {
          void saveInlinePlatformMeta(item, metaKey, input.value);
        }
      });
      input.addEventListener('keydown', (evt) => {
        if (evt.key === 'Enter') {
          input.blur();
        }
      });
    });

    tbody.querySelectorAll('[data-csv-meta-toggle]').forEach((btn) => {
      btn.addEventListener('click', (evt) => {
        evt.stopPropagation();
        const itemId = Number(btn.dataset.itemId);
        const metaKey = btn.dataset.csvMetaToggle;
        const nextVal = btn.dataset.nextVal || '';
        const item = (store.getState().results?.items || []).find((it) => it.id === itemId);
        if (item && metaKey) {
          void saveInlinePlatformMeta(item, metaKey, nextVal);
        }
      });
    });

    tbody.querySelectorAll('[data-csv-open-modal]').forEach((btn) => {
      btn.addEventListener('click', (evt) => {
        evt.stopPropagation();
        const itemId = Number(btn.dataset.csvOpenModal);
        const item = (store.getState().results?.items || []).find((it) => it.id === itemId);
        openEditorModalForItem(item);
      });
    });
  }

  function renderCsvPanel(state) {
    const listHost = container.querySelector('#resPlatformList');
    const exportBtn = container.querySelector('#resExportCsvBtn');
    const job = getSelectedJob(state);

    const selectedPlatforms = new Set(state.results?.selectedPlatforms || state.settings?.csv_export_platforms || []);
    const exportsMap = new Map((state.results?.exports || []).map((f) => [f.platform, f]));
    const allItems = state.results?.items || [];
    const completedItems = allItems.filter((it) => String(it.status || '').toLowerCase() === 'completed');

    const summaryPlat = container.querySelector('#resSelectedPlatSummary');
    if (summaryPlat) {
      summaryPlat.textContent = `Selected: ${selectedPlatforms.size} / ${EXPORT_PLATFORMS.length} platforms synced`;
    }

    if (listHost) {
      listHost.innerHTML = EXPORT_PLATFORMS.map((plat) => {
        const active = selectedPlatforms.has(plat.id);
        const fileStatus = exportsMap.get(plat.id);
        const localCompatCount = completedItems.filter((it) =>
          isExtensionSupportedForPlatform(plat.id, getItemExtSource(it))
        ).length;
        const compatibleCount =
          typeof fileStatus?.compatible_count === 'number'
            ? fileStatus.compatible_count
            : localCompatCount;
        const totalCompleted =
          typeof fileStatus?.total_completed === 'number'
            ? fileStatus.total_completed
            : completedItems.length;

        let statusPill = `<span class="badge badge--neutral">Not Exported</span>`;
        if (job && compatibleCount === 0) {
          statusPill = `<span class="badge badge--neutral">0 compatible</span>`;
        } else if (fileStatus?.needs_reexport) {
          statusPill = `<span class="badge badge--amber">Needs Re-export</span>`;
        } else if (fileStatus?.exists) {
          statusPill = `<span class="badge badge--green tabular-nums">${escapeHtml(formatByteSize(fileStatus.size_bytes))}</span>`;
        }

        const compatLine = `${compatibleCount}/${totalCompleted} compatible`;

        return `
          <div class="platform-toggle-card ${active ? 'is-active' : ''}" data-platform-card="${plat.id}">
            <div class="platform-card-left">
              <input type="checkbox" class="rj-checkbox" data-platform-check="${plat.id}" ${active ? 'checked' : ''} />
              <div class="platform-card-info">
                <span class="platform-card-name">${escapeHtml(plat.label)}</span>
                <span class="platform-card-compat tabular-nums">${escapeHtml(compatLine)}</span>
                <span class="platform-card-filename mono">${escapeHtml(plat.filename)}</span>
              </div>
            </div>
            <div class="platform-card-status">
              ${statusPill}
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
          if (evt.target === checkbox) {
            return;
          }
          togglePlatform();
        });
        checkbox?.addEventListener('change', () => {
          togglePlatform();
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
    const viewMode = state.results?.viewMode === 'list' ? 'list' : 'grid';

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
    if (activeTab !== 'gallery') {
      closeAllExplorerMenus();
    }

    container.querySelector('#resViewGridBtn')?.classList.toggle('is-active', viewMode === 'grid');
    container.querySelector('#resViewListBtn')?.classList.toggle('is-active', viewMode === 'list');

    const exports = state.results?.exports || [];
    const dirtyCount = exports.filter((f) => f.needs_reexport).length;
    const topBadgeHost = container.querySelector('#resTopbarBadgeHost');
    if (topBadgeHost) {
      topBadgeHost.innerHTML =
        dirtyCount > 0
          ? `<span class="badge badge--amber tabular-nums">${dirtyCount} Needs Re-export</span>`
          : '';
    }

    const truncationEl = container.querySelector('#resTruncationNotice');
    if (truncationEl) {
      const loadedCount = (state.results?.items || []).length;
      const totalCount = Number(state.results?.total ?? loadedCount);
      const truncated = Boolean(job) && totalCount > loadedCount;
      truncationEl.hidden = !truncated;
      truncationEl.innerHTML = truncated
        ? `${renderIcon('alertTriangle')}<span>Showing first ${loadedCount.toLocaleString('en-US')} of ${totalCount.toLocaleString('en-US')} items in this job. Use search or filters to narrow results; CSV export includes all completed items.</span>`
        : '';
    }

    const summaryEl = container.querySelector('#resFooterSummary');
    const footerBadge = container.querySelector('#resFooterBadge');
    const badgesEl = container.querySelector('#resFooterBadges');
    const actionsEl = container.querySelector('#resFooterActions');

    if (summaryEl) {
      if (!job) {
        summaryEl.textContent = 'No persisted job selected';
      } else {
        const folderSource = job.output_dir || job.input_dir || '';
        const shortFolder = String(folderSource).split(/[\\/]/).filter(Boolean).pop() || '';
        summaryEl.textContent = shortFolder
          ? `Showing job #${job.id} · ${shortFolder}`
          : `Showing job #${job.id}`;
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
      badgesEl.innerHTML = '';
    }

    if (actionsEl) {
      if (activeTab === 'csv') {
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
      } else {
        actionsEl.innerHTML = '';
      }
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
        const remaining = (cur.jobs || []).filter((j) => j.id !== targetJob.id);
        const currentSelected = getSelectedJob(cur);
        const deletedSelected = currentSelected ? currentSelected.id === targetJob.id : cur.results?.selectedJobId === targetJob.id;
        const deletedWorkspaceJob =
          cur.activeJob?.id === targetJob.id || cur.workspace?.lastDisplayedJobId === targetJob.id;
        store.patch({ jobs: remaining });
        store.removeJobLogs?.(targetJob.id, targetJob.job_uid);
        if (deletedWorkspaceJob) {
          store.clearWorkspaceQueue();
        }
        if (deletedSelected) {
          const nextId = remaining[0]?.id || null;
          lastAnchorIndex = -1;
          store.patchResults({
            selectedJobId: nextId,
            items: [],
            total: 0,
            exports: [],
            focusItemId: null,
            selectedItemIds: [],
            checkedItemIds: []
          });
          lastLoadedJobId = null;
          if (nextId) {
            await loadJobData(nextId);
          }
        }
        showToast(`Deleted Job #${targetJob.id}`, 'success');
      }
    });
  }

  const jobSelect = new CustomSelect(container.querySelector('#resJobSelectHost'), {
    id: 'resJobSelect',
    items: [],
    value: '',
    placeholder: 'Select job...',
    searchable: true,
    onAction: (item) => {
      const targetId = Number(item?.value);
      const targetJob = (store.getState().jobs || []).find((j) => j.id === targetId);
      confirmDeleteJob(targetJob);
    },
    onChange: (nextVal) => {
      const id = Number(nextVal);
      if (id) {
        store.patchResults({ selectedJobId: id, focusItemId: null, selectedItemIds: [], checkedItemIds: [] });
      }
    }
  });
  cleanupFns.push(() => jobSelect.destroy());

  const statusMenuBtn = container.querySelector('#resStatusMenuBtn');
  const statusPopover = container.querySelector('#resStatusPopover');
  const statusBtnLabel = container.querySelector('#resStatusBtnLabel');
  const mediaMenuBtn = container.querySelector('#resMediaMenuBtn');
  const mediaPopover = container.querySelector('#resMediaPopover');
  const sortMenuBtn = container.querySelector('#resSortMenuBtn');
  const sortPopover = container.querySelector('#resSortPopover');

  const explorerMenus = [
    { key: 'status', btn: statusMenuBtn, menu: statusPopover },
    { key: 'media', btn: mediaMenuBtn, menu: mediaPopover },
    { key: 'sort', btn: sortMenuBtn, menu: sortPopover }
  ];

  function closeAllExplorerMenus(exceptKey = null) {
    for (const entry of explorerMenus) {
      if (entry.key !== exceptKey) {
        if (entry.menu) {
          entry.menu.hidden = true;
        }
        entry.btn?.setAttribute('aria-expanded', 'false');
      }
    }
  }

  function toggleExplorerMenu(targetKey) {
    const entry = explorerMenus.find((m) => m.key === targetKey);
    if (!entry?.menu) {
      return;
    }
    const willOpen = entry.menu.hidden;
    CustomSelect.closeAll();
    closeAllExplorerMenus(willOpen ? targetKey : null);
    entry.menu.hidden = !willOpen;
    entry.btn?.setAttribute('aria-expanded', willOpen ? 'true' : 'false');
  }

  function syncExplorerControls(state) {
    const statusFilter = String(state.results?.filters?.status || '').toLowerCase();
    const mediaFilter = String(state.results?.filters?.media_type || '').toLowerCase();
    const sortBy = state.results?.sortBy || 'order';
    const sortDir = state.results?.sortDir === 'desc' ? 'desc' : 'asc';

    const activeStatusOpt =
      STATUS_FILTER_OPTIONS.find((opt) => opt.value === statusFilter) || STATUS_FILTER_OPTIONS[0];
    if (statusBtnLabel) {
      statusBtnLabel.textContent = activeStatusOpt.label;
    }
    statusMenuBtn?.classList.toggle('is-active', Boolean(statusFilter));
    statusPopover?.querySelectorAll('[data-status-filter]').forEach((itemBtn) => {
      const active = itemBtn.dataset.statusFilter === statusFilter;
      itemBtn.classList.toggle('is-active', active);
      itemBtn.setAttribute('aria-checked', active ? 'true' : 'false');
      const checkHost = itemBtn.querySelector('.rc-explorer-check');
      if (checkHost) {
        checkHost.innerHTML = active ? renderIcon('check') : '';
      }
    });

    mediaMenuBtn?.classList.toggle('is-active', Boolean(mediaFilter));
    mediaPopover?.querySelectorAll('[data-media-filter]').forEach((itemBtn) => {
      const active = itemBtn.dataset.mediaFilter === mediaFilter;
      itemBtn.classList.toggle('is-active', active);
      itemBtn.setAttribute('aria-checked', active ? 'true' : 'false');
      const checkHost = itemBtn.querySelector('.rc-explorer-check');
      if (checkHost) {
        checkHost.innerHTML = active ? renderIcon('check') : '';
      }
    });

    sortMenuBtn?.classList.toggle('is-active', sortBy !== 'order' || sortDir !== 'asc');
    sortPopover?.querySelectorAll('[data-sort-field]').forEach((itemBtn) => {
      const active = itemBtn.dataset.sortField === sortBy;
      itemBtn.classList.toggle('is-active', active);
      itemBtn.setAttribute('aria-checked', active ? 'true' : 'false');
      const checkHost = itemBtn.querySelector('.rc-explorer-check');
      if (checkHost) {
        checkHost.innerHTML = active ? renderIcon('check') : '';
      }
    });
    sortPopover?.querySelectorAll('[data-sort-dir]').forEach((itemBtn) => {
      const active = itemBtn.dataset.sortDir === sortDir;
      itemBtn.classList.toggle('is-active', active);
      itemBtn.setAttribute('aria-checked', active ? 'true' : 'false');
      const checkHost = itemBtn.querySelector('.rc-explorer-check');
      if (checkHost) {
        checkHost.innerHTML = active ? renderIcon('check') : '';
      }
    });
  }

  statusMenuBtn?.addEventListener('click', (evt) => {
    evt.stopPropagation();
    toggleExplorerMenu('status');
  });
  mediaMenuBtn?.addEventListener('click', (evt) => {
    evt.stopPropagation();
    toggleExplorerMenu('media');
  });
  sortMenuBtn?.addEventListener('click', (evt) => {
    evt.stopPropagation();
    toggleExplorerMenu('sort');
  });

  statusPopover?.querySelectorAll('[data-status-filter]').forEach((itemBtn) => {
    itemBtn.addEventListener('click', (evt) => {
      evt.stopPropagation();
      const nextStatus = itemBtn.dataset.statusFilter || '';
      closeAllExplorerMenus();
      const filters = { ...(store.getState().results?.filters || {}), status: nextStatus };
      store.patchResults({ filters, page: 1 });
    });
  });

  mediaPopover?.querySelectorAll('[data-media-filter]').forEach((itemBtn) => {
    itemBtn.addEventListener('click', (evt) => {
      evt.stopPropagation();
      const nextMedia = itemBtn.dataset.mediaFilter || '';
      closeAllExplorerMenus();
      const filters = { ...(store.getState().results?.filters || {}), media_type: nextMedia };
      store.patchResults({ filters, page: 1 });
    });
  });

  sortPopover?.querySelectorAll('[data-sort-field]').forEach((itemBtn) => {
    itemBtn.addEventListener('click', (evt) => {
      evt.stopPropagation();
      const nextField = itemBtn.dataset.sortField || 'order';
      closeAllExplorerMenus();
      store.patchResults({ sortBy: nextField, page: 1 });
    });
  });

  sortPopover?.querySelectorAll('[data-sort-dir]').forEach((itemBtn) => {
    itemBtn.addEventListener('click', (evt) => {
      evt.stopPropagation();
      const nextDir = itemBtn.dataset.sortDir === 'desc' ? 'desc' : 'asc';
      closeAllExplorerMenus();
      store.patchResults({ sortDir: nextDir, page: 1 });
    });
  });

  const onDocClickExplorer = (evt) => {
    if (!evt.target?.closest?.('.rc-explorer-menu-wrap')) {
      closeAllExplorerMenus();
    }
  };
  const onDocKeyDownExplorer = (evt) => {
    if (evt.key === 'Escape') {
      closeAllExplorerMenus();
    }
  };
  document.addEventListener('click', onDocClickExplorer);
  document.addEventListener('keydown', onDocKeyDownExplorer);
  cleanupFns.push(() => document.removeEventListener('click', onDocClickExplorer));
  cleanupFns.push(() => document.removeEventListener('keydown', onDocKeyDownExplorer));

  jobSelect.triggerBtn?.addEventListener('click', () => {
    closeAllExplorerMenus();
  });

  const csvPlatformSelect = new CustomSelect(container.querySelector('#resCsvPlatformHost'), {
    id: 'resCsvPlatformSelect',
    items: EXPORT_PLATFORMS.map((p) => ({ value: p.id, label: p.label })),
    value: store.getState().results?.csvPlatform || 'adobe_stock',
    onChange: (nextPlat) => {
      store.patchResults({ csvPlatform: nextPlat || 'adobe_stock' });
    }
  });
  cleanupFns.push(() => csvPlatformSelect.destroy());

  container.querySelector('#resViewGridBtn')?.addEventListener('click', () => {
    store.patchResults({ viewMode: 'grid' });
  });
  container.querySelector('#resViewListBtn')?.addEventListener('click', () => {
    store.patchResults({ viewMode: 'list' });
  });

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
    store.patchResults({ filters, page: 1 });
  });

  container.querySelector('#resSelectAllBtn')?.addEventListener('click', () => {
    const state = store.getState();
    const activeRows = getActiveTabSelectableRows(state);
    const activeIds = activeRows.map((it) => it.id);
    const checkedSet = new Set(state.results?.checkedItemIds || []);
    const allChecked =
      activeIds.length > 0 && activeIds.every((id) => checkedSet.has(id));
    lastAnchorIndex = -1;
    store.patchResults({
      checkedItemIds: allChecked ? [] : activeIds,
      selectedItemIds: [],
      focusItemId: null
    });
  });

  container.querySelector('#resEditCheckedBtn')?.addEventListener('click', () => {
    const state = store.getState();
    const checkedIds = (state.results?.checkedItemIds || []).filter((id) => id !== undefined && id !== null);
    if (checkedIds.length === 0) {
      return;
    }
    const items = state.results?.items || [];
    const checkedSet = new Set(checkedIds);
    const targetItem = items.find((it) => checkedSet.has(it.id));
    if (targetItem) {
      openEditorModalForItem(targetItem);
    }
  });

  container.querySelector('#resClearSelectionBtn')?.addEventListener('click', () => {
    lastAnchorIndex = -1;
    store.patchResults({ selectedItemIds: [], checkedItemIds: [], focusItemId: null });
  });

  container.querySelector('#resDeleteCheckedBtn')?.addEventListener('click', () => {
    const state = store.getState();
    const job = getSelectedJob(state);
    const checkedIds = [...(state.results?.checkedItemIds || [])].filter((id) => id !== undefined && id !== null);
    if (!job || isJobExecuting(job) || checkedIds.length === 0) {
      return;
    }

    openConfirmDialog({
      title: `Delete ${checkedIds.length} Item(s)?`,
      message: 'This deletes the selected item rows from history and marks affected CSVs as Needs Re-export. Source and output media files on disk remain untouched.',
      tone: 'danger',
      confirmLabel: `Delete (${checkedIds.length})`,
      confirmVariant: 'danger',
      onConfirm: async () => {
        let deletedSet = new Set();
        let updatedJobs = [];

        if (checkedIds.length === 1 && typeof api.deleteAsset === 'function') {
          const res = await api.deleteAsset(checkedIds[0]);
          if (res?.deleted !== false) {
            deletedSet.add(res?.item_id ?? checkedIds[0]);
          }
          if (res?.job) {
            updatedJobs.push(res.job);
          }
        } else if (typeof api.bulkDeleteAssets === 'function') {
          const res = await api.bulkDeleteAssets(checkedIds);
          for (const id of res?.deleted_ids || checkedIds) {
            deletedSet.add(id);
          }
          if (Array.isArray(res?.updated_jobs)) {
            updatedJobs = res.updated_jobs;
          }
        } else if (typeof api.deleteAsset === 'function') {
          for (const id of checkedIds) {
            const res = await api.deleteAsset(id);
            if (res?.deleted !== false) {
              deletedSet.add(res?.item_id ?? id);
            }
            if (res?.job) {
              updatedJobs = [res.job];
            }
          }
        }

        if (deletedSet.size === 0) {
          deletedSet = new Set(checkedIds);
        }

        const cur = store.getState();
        const remainingItems = (cur.results?.items || []).filter((it) => !deletedSet.has(it.id));
        const updatedById = new Map(updatedJobs.map((j) => [j.id, j]));
        const nextJobs = (cur.jobs || []).map((j) => updatedById.get(j.id) || j);
        const nextFocus = deletedSet.has(cur.results?.focusItemId) ? null : cur.results?.focusItemId ?? null;

        lastAnchorIndex = -1;
        lastGridRenderKey = '';
        lastCsvTableKey = '';

        store.patch({ jobs: nextJobs });
        store.patchResults({
          items: remainingItems,
          total: remainingItems.length,
          selectedItemIds: [],
          checkedItemIds: [],
          focusItemId: nextFocus
        });

        if (cur.activeJob && updatedById.has(cur.activeJob.id)) {
          const nextActiveItems = (cur.activeItems || []).filter((it) => !deletedSet.has(it.id));
          store.setActiveJob(updatedById.get(cur.activeJob.id), nextActiveItems);
        }

        await refreshExportsOnly(job.id);
        showToast(`Deleted ${deletedSet.size} item(s) from Job #${job.id}`, 'success');
      }
    });
  });

  container.querySelector('#resOpenOutBtn')?.addEventListener('click', async () => {
    const state = store.getState();
    const dir = getBaseOutputDir(state, getSelectedJob(state));
    if (!dir || typeof globalThis.window?.rjMeta?.openPath !== 'function') {
      return;
    }
    try {
      const opened = await globalThis.window.rjMeta.openPath(dir);
      if (opened === false) {
        showToast('Unable to open output folder on disk', 'warning');
      }
    } catch {
      showToast('Unable to open output folder on disk', 'warning');
    }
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

  function syncPaginationBar(state, job, filtered) {
    const pagHost = container.querySelector('#resPaginationHost');
    if (!pagHost) {
      return;
    }
    const activeTab = state.results?.activeTab || 'gallery';
    const isCsv = activeTab === 'csv';
    const rows = isCsv ? getCompatibleCsvRows(state, filtered) : filtered;
    if (!job || rows.length === 0) {
      if (lastPaginationKey !== 'empty') {
        lastPaginationKey = 'empty';
        pagHost.hidden = true;
        destroyPaginationBar(pagHost);
      }
      return;
    }
    const pageSize = state.results?.pageSize || DEFAULT_PAGE_SIZE;
    const rawPage = state.results?.page || 1;
    const pageInfo = paginateItems(rows, rawPage, pageSize);
    const nextKey = `${activeTab}:${job.id}:${pageInfo.page}:${pageInfo.pageSize}:${pageInfo.totalItems}`;
    if (nextKey === lastPaginationKey) {
      return;
    }
    lastPaginationKey = nextKey;
    pagHost.hidden = false;
    mountPaginationBar(pagHost, {
      page: pageInfo.page,
      pageSize: pageInfo.pageSize,
      totalItems: pageInfo.totalItems,
      totalPages: pageInfo.totalPages,
      onPageChange: (nextPage) => {
        store.patchResults({ page: nextPage });
      },
      onPageSizeChange: (nextSize) => {
        store.patchResults({ pageSize: nextSize, page: 1 });
      }
    });
  }

  function renderAll(state) {
    const jobs = state.jobs || [];
    const jobItemsKey = jobs
      .map((j) => `${j.id}:${j.status || ''}:${j.completed_items ?? 0}:${j.total_items ?? 0}:${j.output_dir || j.input_dir || ''}`)
      .join('|');
    if (jobItemsKey !== lastJobItemsKey) {
      lastJobItemsKey = jobItemsKey;
      const jobItems = jobs.map((j) => {
        const labelSource = j.output_dir || j.input_dir || `Job #${j.id}`;
        const shortName = String(labelSource).split(/[\\/]/).filter(Boolean).pop() || `Job #${j.id}`;
        const executing = isJobExecuting(j);
        return {
          value: String(j.id),
          label: `#${j.id} · ${shortName} (${j.completed_items ?? 0}/${j.total_items ?? 0})`,
          actionIcon: 'trash',
          actionTitle: executing ? 'Cannot delete a running job' : `Delete Job #${j.id}`,
          actionTone: 'danger',
          actionDisabled: executing
        };
      });
      jobSelect.setItems(jobItems, true);
    }

    const job = getSelectedJob(state);
    if (job && String(jobSelect.getValue()) !== String(job.id)) {
      jobSelect.setValue(String(job.id), true);
    }

    if (job && job.id !== lastLoadedJobId) {
      lastLoadedJobId = job.id;
      lastSeenCsvExportRef = state.lastCsvExport || null;
      lastSeenJobFinishedRef = state.lastJobFinished || null;
      void loadJobData(job.id);
    } else if (!job && lastLoadedJobId !== null) {
      lastLoadedJobId = null;
    } else if (job) {
      if (state.lastCsvExport && state.lastCsvExport !== lastSeenCsvExportRef) {
        lastSeenCsvExportRef = state.lastCsvExport;
        const exportJobId = state.lastCsvExport.job_id ?? job.id;
        if (exportJobId === job.id) {
          void refreshExportsOnly(job.id);
        }
      }
      if (state.lastJobFinished && state.lastJobFinished !== lastSeenJobFinishedRef) {
        lastSeenJobFinishedRef = state.lastJobFinished;
        const finishedJobId = state.lastJobFinished.job_id ?? job.id;
        if (finishedJobId === job.id) {
          void refreshJobItemsAndExports(job.id);
        }
      }
    }

    csvPlatformSelect.setValue(state.results?.csvPlatform || 'adobe_stock', true);
    syncExplorerControls(state);

    const filtered = getFilteredAndSortedItems(state);
    renderGalleryView(state, job, filtered);
    renderCsvTable(state, job, filtered);
    renderCsvPanel(state);
    syncPaginationBar(state, job, filtered);
    renderFooterAndTopbar(state, job, filtered);
    syncSelectionUi(state, filtered);
  }

  const unsub = store.subscribe(renderAll);
  cleanupFns.push(unsub);

  void api.listJobs({ limit: 50, offset: 0 }).then((res) => {
    if (disposed) {
      return;
    }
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
    disposed = true;
    loadSeq += 1;
    cleanupFns.forEach((fn) => fn());
  };
}
