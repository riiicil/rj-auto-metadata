import { renderIcon } from '../components/icons.js';
import { CustomSelect } from '../components/custom_select.js';
import {
  destroyPaginationBar,
  mountPaginationBar,
  paginateItems
} from '../components/pagination.js';
import {
  escapeHtml,
  formatByteSize,
  mountSegmentedControl,
  mountStepper,
  mountSwitch
} from '../components/custom_controls.js';
import { openWorkspacePreviewModal } from '../components/workspace_preview_modal.js';
import { openConfirmDialog, openJobFinishedModal } from '../components/dialog_modal.js';
import { mountRotatingDonationButton } from '../components/donation.js';
import { showToast } from '../components/toast.js';
import { playCompletionSound } from '../services/sound.js';
import { CANONICAL_THUMB_SIZE } from '../services/thumbnail_loader.js';
import {
  DEFAULT_SETTINGS,
  EXPORT_PLATFORMS,
  MEDIA_EXTENSIONS,
  PRIORITY_PRESETS,
  extractFileExtension,
  isActiveJobStatus,
  isExtensionSupportedForPlatform,
  isTerminalJobStatus,
  normalizeStatusBadge,
  parseApiKeysInput,
  validateCustomBaseUrlClient
} from '../services/validators.js';

function cloneSettings(raw = {}) {
  const merged = { ...DEFAULT_SETTINGS, ...(raw || {}) };
  const cloneMap = (obj) => {
    const out = {};
    if (obj && typeof obj === 'object') {
      for (const [k, v] of Object.entries(obj)) {
        out[k] = Array.isArray(v) ? [...v] : v;
      }
    }
    return out;
  };
  return {
    ...merged,
    api_keys_by_provider: cloneMap(merged.api_keys_by_provider),
    api_key_lengths_by_provider: cloneMap(merged.api_key_lengths_by_provider),
    models_by_provider: cloneMap(merged.models_by_provider),
    selected_model_by_provider: { ...(merged.selected_model_by_provider || {}) },
    csv_export_platforms: Array.isArray(merged.csv_export_platforms)
      ? [...merged.csv_export_platforms]
      : EXPORT_PLATFORMS.map((p) => p.id)
  };
}

const BULLET_MASK_CHAR = '\u2022';
const DEFAULT_API_KEYS_PLACEHOLDER = 'Paste API key(s) one per line or comma-separated...';
const LOCKED_API_KEYS_UNAVAILABLE_PLACEHOLDER =
  'Stored key(s) locked (safeStorage unavailable). Paste new key(s) to replace...';
const LOCKED_API_KEYS_RESET_PLACEHOLDER =
  'Stored key(s) unreadable (encryption key rotated). Paste new key(s) to replace...';
const LOCKED_API_KEYS_DECRYPT_FAILED_PLACEHOLDER =
  'Stored key(s) could not be decrypted. Paste new key(s) to replace...';

function resolveLockedApiKeysDisplay(state, lockedCount) {
  const count = Math.max(1, Number(lockedCount) || 1);
  const safeStatus = state?.safeStorageStatus;
  if (safeStatus?.available === false) {
    return {
      placeholder: LOCKED_API_KEYS_UNAVAILABLE_PLACEHOLDER,
      labelText: `API Keys (0 \u00b7 ${count} locked)`
    };
  }
  if (safeStatus?.key_reset || safeStatus?.keyReset) {
    return {
      placeholder: LOCKED_API_KEYS_RESET_PLACEHOLDER,
      labelText: `API Keys (0 \u00b7 ${count} unreadable)`
    };
  }
  return {
    placeholder: LOCKED_API_KEYS_DECRYPT_FAILED_PLACEHOLDER,
    labelText: `API Keys (0 \u00b7 ${count} unreadable)`
  };
}

function containsBulletMaskChar(value) {
  return String(value || '').includes(BULLET_MASK_CHAR);
}

function splitKeyLinesPreserveOrder(rawText) {
  return String(rawText || '')
    .split(/[\r\n,]+/)
    .map((chunk) => chunk.trim())
    .filter(Boolean);
}

function isPlaintextKeyList(keys) {
  if (!Array.isArray(keys) || keys.length === 0) {
    return false;
  }
  return keys.every((key) => {
    const trimmed = String(key || '').trim();
    return (
      Boolean(trimmed) &&
      !isMaskedKeyPlaceholder(trimmed) &&
      !containsBulletMaskChar(trimmed) &&
      !trimmed.startsWith('enc:v1:')
    );
  });
}

function getMediaFallbackIcon(mediaType) {
  if (mediaType === 'video') {
    return renderIcon('film');
  }
  if (mediaType === 'vector') {
    return renderIcon('fileCode');
  }
  return renderIcon('image');
}

function getQueueItemKey(item, index) {
  if (item?.id !== undefined && item?.id !== null) {
    return `job:${item.id}`;
  }
  const pathStr = item?.source_path || item?.path || '';
  return pathStr ? `path:${pathStr}` : `idx:${index}`;
}

function isMaskedKeyPlaceholder(key) {
  const trimmed = String(key || '').trim();
  if (!trimmed) {
    return false;
  }
  return trimmed.startsWith('****') || (trimmed.includes('...') && trimmed.length <= 16);
}

function maskKeyForDisplay(key) {
  const trimmed = String(key || '').trim();
  if (!trimmed) {
    return '';
  }
  if (trimmed.startsWith('enc:v1:')) {
    return '****';
  }
  if (isMaskedKeyPlaceholder(trimmed)) {
    return trimmed;
  }
  if (trimmed.length <= 8) {
    return '****';
  }
  return `${trimmed.slice(0, 4)}...${trimmed.slice(-4)}`;
}

export function mountWorkspacePage(container, ctx) {
  const { store, api, router, autosave, thumbnailLoader } = ctx;
  const cleanupFns = [];

  const initialState = store.getState();
  let lastSeenSettingsRef = initialState.settings;
  let draft = cloneSettings(initialState.settings);
  let activeProvider = draft.provider || 'Gemini';
  let keysMasked = true;
  let disposed = false;
  let revealSeq = 0;
  let hydrateKeysSeq = 0;
  let providerSeq = 0;
  let verifySeq = 0;
  let fetchModelsSeq = 0;
  const realKeysByProvider = Object.create(null);
  const keysDirtyByProvider = Object.create(null);
  const keysLockedByProvider = Object.create(null);
  const keysEditedDuringHydration = Object.create(null);
  const keyLengthsByProvider = {};
  let showAllModels = false;
  const modelCatalogByProvider = {};
  let verifyResults = [];
  let verifyDetailsOpen = false;
  let aiBanner = null;
  let aiBannerTimer = null;
  let lastAnchorIdx = -1;
  let stageErrorMsg = '';
  let lastJobSnapshotKey = '';
  let lastQueueStructureKey = '';
  let lastFooterRenderKey = '';
  let startingBatch = false;
  let retryingFailed = false;
  let verifyingKeys = false;
  let fetchingModels = false;
  let removingInvalidKeys = false;
  let stopDonationTicker = null;
  let thumbObserver = null;
  cleanupFns.push(() => {
    stopDonationTicker?.();
    stopDonationTicker = null;
    thumbObserver?.disconnect?.();
    thumbObserver = null;
    destroyPaginationBar(container.querySelector('#wsPaginationHost'));
  });

  const wsInit = initialState.workspace || {};
  let openSections = {
    output: wsInit.openSections?.output ?? true,
    ai: wsInit.openSections?.ai ?? true,
    prompt: wsInit.openSections?.prompt ?? false,
    pipeline: wsInit.openSections?.pipeline ?? false,
    csv: wsInit.openSections?.csv ?? false
  };

  container.innerHTML = `
    <div class="page-shell">
      <div class="workspace-layout">
        <div class="workspace-left" id="wsLeftDropArea">
          <div class="studio-toolbar">
            <div class="studio-toolbar-group toolbar-left">
              <div class="rc-studio-selection-bar" id="wsSelectionBar" hidden>
                <button type="button" class="btn btn--sm btn--ghost" id="wsSelectAllBtn">Select All</button>
                <button type="button" class="btn btn--sm btn--danger" id="wsRemoveSelectedBtn">
                  ${renderIcon('trash')}<span>Delete (0)</span>
                </button>
                <button type="button" class="btn btn--sm btn--ghost" id="wsClearSelectionBtn">Clear</button>
              </div>
            </div>

            <div class="studio-toolbar-group toolbar-right">
              <div class="rc-search-wrap" style="width:175px;">
                ${renderIcon('search')}
                <input
                  type="text"
                  class="input-control"
                  id="wsSearchInput"
                  placeholder="Filter queue..."
                  value="${escapeHtml(wsInit.search || '')}"
                />
              </div>
              <div class="topbar-tabs" style="padding:2px;">
                <button type="button" class="topbar-tab" id="wsViewListBtn" style="height:24px;padding:0 8px;" title="List View">
                  ${renderIcon('list')}
                </button>
                <button type="button" class="topbar-tab" id="wsViewGridBtn" style="height:24px;padding:0 8px;" title="Grid View">
                  ${renderIcon('grid')}
                </button>
              </div>
              <div class="rc-add-menu-wrap" id="wsAddMenuWrap">
                <button
                  type="button"
                  class="btn btn--sm"
                  id="wsAddMenuBtn"
                  title="Add files or folders"
                  aria-haspopup="menu"
                  aria-expanded="false"
                >
                  ${renderIcon('plus')}<span>Add</span>
                </button>
                <div class="rc-add-popover" id="wsAddPopover" role="menu" hidden>
                  <button type="button" class="rc-add-popover-item" id="wsAddFilesBtn" role="menuitem">
                    ${renderIcon('filePlus')}<span>Add Files</span>
                  </button>
                  <button type="button" class="rc-add-popover-item" id="wsAddFolderBtn" role="menuitem">
                    ${renderIcon('folderPlus')}<span>Add Folder</span>
                  </button>
                </div>
              </div>
            </div>
          </div>

          <div class="studio-stage-body" id="wsStageBody">
            <div class="ws-preflight-banners" id="wsPreflightBannerHost" hidden></div>
            <div id="wsQueueHost" style="flex:1;display:flex;flex-direction:column;"></div>
          </div>
          <div id="wsPaginationHost" hidden></div>
        </div>

        <aside class="workspace-inspector" id="wsInspector">
          <div class="hud-sidebar-scroll">
          <div class="hud-section-box ${openSections.output ? 'is-open' : ''}" data-section="output">
            <button type="button" class="hud-section-header" data-toggle-section="output" aria-expanded="${openSections.output ? 'true' : 'false'}">
              <div class="hud-section-title-wrap">
                ${renderIcon('folderOpen')}
                <span class="eyebrow-label">Output Setting</span>
              </div>
              <span class="hud-section-chevron">${renderIcon('chevronRight')}</span>
            </button>
            <div class="hud-section-collapse"><div class="hud-section-body">
              <div class="field-group">
                <label class="field-label" for="wsOutputDirInput">
                  <span>Output Folder</span>
                  <span class="field-hint">Required</span>
                </label>
                <div class="path-row">
                  <input type="text" class="input-control" id="wsOutputDirInput" placeholder="Select output directory..." />
                  <button type="button" class="btn btn--sm btn--icon" id="wsBrowseOutputBtn" title="Browse output folder" aria-label="Browse output folder">${renderIcon('folder')}</button>
                  <button type="button" class="btn btn--sm btn--icon" id="wsOpenOutputBtn" title="Open output folder" aria-label="Open output folder">${renderIcon('folderOpen')}</button>
                </div>
              </div>
            </div></div>
          </div>

          <div class="hud-section-box ${openSections.ai ? 'is-open' : ''}" data-section="ai">
            <button type="button" class="hud-section-header" data-toggle-section="ai" aria-expanded="${openSections.ai ? 'true' : 'false'}">
              <div class="hud-section-title-wrap">
                ${renderIcon('cpu')}
                <span class="eyebrow-label">AI Engine</span>
              </div>
              <span class="hud-section-chevron">${renderIcon('chevronRight')}</span>
            </button>
            <div class="hud-section-collapse"><div class="hud-section-body">
              <div id="wsAiBannerHost"></div>

              <div class="settings-two-col">
                <div class="field-group">
                  <span class="field-label">Provider Preset</span>
                  <div id="wsProviderSelectHost"></div>
                </div>

                <div class="field-group">
                  <label class="field-label" for="wsCustomUrlInput">Endpoint Base URL</label>
                  <input
                    type="text"
                    class="input-control"
                    id="wsCustomUrlInput"
                    placeholder="https://api.example.com/v1"
                  />
                </div>
              </div>

              <div class="field-group">
                <div class="field-label">
                  <label for="wsApiKeysInput" id="wsApiKeysLabel">API Keys (0)</label>
                  <div style="display:flex;align-items:center;gap:4px;">
                    <button type="button" class="btn btn--sm btn--ghost" id="wsToggleKeysMaskBtn" title="Show or hide keys" aria-label="Show or hide API keys">
                      ${renderIcon('eye')}
                    </button>
                    <button type="button" class="btn btn--sm" id="wsImportKeysBtn">${renderIcon('upload')}<span>.txt</span></button>
                    <button type="button" class="btn btn--sm btn--icon" id="wsClearKeysBtn" title="Clear API keys" aria-label="Clear API keys">${renderIcon('trash')}</button>
                    <button type="button" class="btn btn--sm" id="wsVerifyKeysBtn">${renderIcon('key')}<span>Verify</span></button>
                  </div>
                </div>
                <textarea
                  class="textarea-control mono"
                  id="wsApiKeysInput"
                  rows="2"
                  spellcheck="false"
                  autocomplete="off"
                  autocapitalize="off"
                  placeholder="Paste API key(s) one per line or comma-separated..."
                ></textarea>
                <div class="key-verify-list" id="wsVerifyResultsHost"></div>
              </div>

              <div class="field-group">
                <div class="field-label">
                  <span>Select Model</span>
                  <button type="button" class="rj-btn-link tabular-nums" id="wsModelFilterToggleBtn">Show all</button>
                </div>
                <div style="display:flex;align-items:center;gap:6px;">
                  <div id="wsModelSelectHost" style="flex:1;min-width:0;"></div>
                  <button
                    type="button"
                    class="btn btn--sm btn--icon"
                    id="wsFetchModelsBtn"
                    title="Fetch / Refresh models"
                    aria-label="Fetch or refresh models"
                    style="height:32px;width:32px;flex-shrink:0;"
                  >${renderIcon('refreshCw')}</button>
                </div>
                <span class="field-hint" id="wsModelStatsHint">No models loaded yet. Click refresh after setting keys.</span>
              </div>
            </div></div>
          </div>

          <div class="hud-section-box ${openSections.prompt ? 'is-open' : ''}" data-section="prompt">
            <button type="button" class="hud-section-header" data-toggle-section="prompt" aria-expanded="${openSections.prompt ? 'true' : 'false'}">
              <div class="hud-section-title-wrap">
                ${renderIcon('sparkles')}
                <span class="eyebrow-label">Prompt & Length Bounds</span>
              </div>
              <span class="hud-section-chevron">${renderIcon('chevronRight')}</span>
            </button>
            <div class="hud-section-collapse"><div class="hud-section-body">
              <div class="field-group">
                <span class="field-label">Priority Preset</span>
                <div id="wsPriorityHost"></div>
              </div>
              <div class="settings-two-col">
                <div class="field-group">
                  <span class="field-label">Title Min Words</span>
                  <div id="wsTitleMinHost"></div>
                </div>
                <div class="field-group">
                  <span class="field-label">Title Max Chars</span>
                  <div id="wsTitleMaxHost"></div>
                </div>
                <div class="field-group">
                  <span class="field-label">Desc Min Words</span>
                  <div id="wsDescMinHost"></div>
                </div>
                <div class="field-group">
                  <span class="field-label">Desc Max Chars</span>
                  <div id="wsDescMaxHost"></div>
                </div>
              </div>
              <div class="field-group">
                <span class="field-label">Keyword Count (5-50)</span>
                <div id="wsKeywordCountHost"></div>
              </div>
              <div class="field-group">
                <label class="field-label" for="wsInjectKwInput">Inject Fixed Keywords</label>
                <input type="text" class="input-control" id="wsInjectKwInput" placeholder="comma, separated, multi word allowed" />
              </div>
              <div class="field-group">
                <label class="field-label" for="wsCustomInstrInput">AI Guidance</label>
                <textarea class="textarea-control" id="wsCustomInstrInput" rows="2" placeholder="Optional context, style, or extra instructions for the AI..."></textarea>
              </div>
            </div></div>
          </div>

          <div class="hud-section-box ${openSections.pipeline ? 'is-open' : ''}" data-section="pipeline">
            <button type="button" class="hud-section-header" data-toggle-section="pipeline" aria-expanded="${openSections.pipeline ? 'true' : 'false'}">
              <div class="hud-section-title-wrap">
                ${renderIcon('sliders')}
                <span class="eyebrow-label">Pipeline & Concurrency</span>
              </div>
              <span class="hud-section-chevron">${renderIcon('chevronRight')}</span>
            </button>
            <div class="hud-section-collapse"><div class="hud-section-body">
              <div class="settings-two-col">
                <div class="field-group">
                  <span class="field-label">Workers (1-100)</span>
                  <div id="wsWorkersHost"></div>
                </div>
                <div class="field-group">
                  <span class="field-label">Delay (s)</span>
                  <div id="wsDelayHost"></div>
                </div>
              </div>
              <div id="wsPipelineSwitchesHost" style="display:flex;flex-direction:column;gap:4px;"></div>
              <div class="ws-editorial-fields" id="wsEditorialFieldsWrap" ${draft.editorial_content ? '' : 'hidden'}>
                <div class="field-group">
                  <label class="field-label" for="wsEditorialLocationInput">City, State / Country</label>
                  <input
                    type="text"
                    class="input-control"
                    id="wsEditorialLocationInput"
                    placeholder="e.g., Jakarta, Indonesia"
                  />
                </div>
                <div class="field-group">
                  <label class="field-label" for="wsEditorialDateInput">Editorial Date</label>
                  <input
                    type="date"
                    class="input-control"
                    id="wsEditorialDateInput"
                  />
                </div>
              </div>
              <div class="rc-inline-note rc-inline-note--warning" id="wsMoveOriginalsWarning" hidden>
                ${renderIcon('alertTriangle')}
                <span>Destructive cleanup enabled: originals are removed only after copy, EXIF, DB, and CSV verification succeed.</span>
              </div>
            </div></div>
          </div>

          <div class="hud-section-box ${openSections.csv ? 'is-open' : ''}" data-section="csv">
            <button type="button" class="hud-section-header" data-toggle-section="csv" aria-expanded="${openSections.csv ? 'true' : 'false'}">
              <div class="hud-section-title-wrap">
                ${renderIcon('table')}
                <span class="eyebrow-label">CSV Settings</span>
              </div>
              <span class="hud-section-chevron">${renderIcon('chevronRight')}</span>
            </button>
            <div class="hud-section-collapse"><div class="hud-section-body">
              <div id="wsAutoExportSwitchHost"></div>
              <div class="field-group" id="wsQuickPlatformsWrap" ${draft.auto_export_csv === false ? 'hidden' : ''}>
                <div class="platform-quick-grid" id="wsQuickPlatformsHost"></div>
              </div>
              <div id="wsCsvCompatNoticeHost"></div>
            </div></div>
          </div>
          </div>
        </aside>
      </div>

      <footer class="hud-footer">
        <div class="hud-footer-meta">
          <span class="hud-stats-badge is-ready" id="wsFooterBadge">
            <span class="hud-status-dot" aria-hidden="true"></span>
            <span id="wsFooterSummary">0 item(s) ready</span>
          </span>
          <span class="autosave-pill" id="wsAutosavePill" data-state="idle" hidden></span>
        </div>
        <div class="hud-footer-actions" id="wsFooterActions"></div>
      </footer>
    </div>
  `;

  const leftDropArea = container.querySelector('#wsLeftDropArea');
  const addMenuWrap = container.querySelector('#wsAddMenuWrap');
  const addMenuBtn = container.querySelector('#wsAddMenuBtn');
  const addPopover = container.querySelector('#wsAddPopover');
  const searchInputEl = container.querySelector('#wsSearchInput');
  const customUrlInput = container.querySelector('#wsCustomUrlInput');
  const apiKeysInput = container.querySelector('#wsApiKeysInput');
  const toggleKeysMaskBtn = container.querySelector('#wsToggleKeysMaskBtn');
  const importKeysBtn = container.querySelector('#wsImportKeysBtn');
  const clearKeysBtn = container.querySelector('#wsClearKeysBtn');
  const verifyKeysBtn = container.querySelector('#wsVerifyKeysBtn');
  const modelFilterToggleBtn = container.querySelector('#wsModelFilterToggleBtn');
  const fetchModelsBtn = container.querySelector('#wsFetchModelsBtn');
  const modelStatsHint = container.querySelector('#wsModelStatsHint');
  const outputDirEl = container.querySelector('#wsOutputDirInput');
  const browseOutputBtn = container.querySelector('#wsBrowseOutputBtn');
  const quickPlatformsWrap = container.querySelector('#wsQuickPlatformsWrap');
  const injectKwInputEl = container.querySelector('#wsInjectKwInput');
  const customInstrEl = container.querySelector('#wsCustomInstrInput');
  const editorialFieldsWrapEl = container.querySelector('#wsEditorialFieldsWrap');
  const editorialLocationEl = container.querySelector('#wsEditorialLocationInput');
  const editorialDateEl = container.querySelector('#wsEditorialDateInput');
  const moveWarnEl = container.querySelector('#wsMoveOriginalsWarning');

  function persistSettingPatch(patch, opts = {}) {
    if (autosave && typeof autosave.queuePatch === 'function') {
      return autosave.queuePatch(patch, opts);
    }
    const merged = { ...(store.getState().settings || {}), ...patch };
    store.setSettings(merged);
    return Promise.resolve(null);
  }

  function isBatchActiveForInspector(state = store.getState()) {
    if (startingBatch || retryingFailed) {
      return true;
    }
    if (isActiveJobStatus(state?.activeJob?.status)) {
      return true;
    }
    const activeId = state?.activeJob?.id != null ? Number(state.activeJob.id) : null;
    return (
      Array.isArray(state?.jobs) &&
      state.jobs.some((j) => {
        if (activeId !== null && Number(j?.id) === activeId) {
          return false;
        }
        return isActiveJobStatus(j?.status);
      })
    );
  }

  function updateApiKeysLabel(keysSource, providerName = activeProvider) {
    const labelEl = container.querySelector('#wsApiKeysLabel');
    if (!labelEl) {
      return;
    }
    const lockedCount = Number(keysLockedByProvider[providerName] || 0);
    if (lockedCount > 0) {
      labelEl.textContent = resolveLockedApiKeysDisplay(store.getState(), lockedCount).labelText;
      return;
    }
    const list = Array.isArray(keysSource)
      ? keysSource.filter((k) => String(k || '').trim())
      : splitKeyLinesPreserveOrder(keysSource || '');
    labelEl.textContent = `API Keys (${list.length})`;
  }

  function clearAiBannerTimer() {
    if (aiBannerTimer !== null) {
      clearTimeout(aiBannerTimer);
      aiBannerTimer = null;
    }
  }
  cleanupFns.push(clearAiBannerTimer);

  function setAiBanner(next, { autoDismissMs } = {}) {
    clearAiBannerTimer();
    aiBanner = next || null;
    renderAiBannerAndVerify();
    const delay =
      typeof autoDismissMs === 'number'
        ? autoDismissMs
        : aiBanner?.tone === 'success'
          ? 3500
          : 0;
    if (aiBanner && delay > 0) {
      const bannerRef = aiBanner;
      aiBannerTimer = setTimeout(() => {
        aiBannerTimer = null;
        if (aiBanner === bannerRef) {
          aiBanner = null;
          renderAiBannerAndVerify();
        }
      }, delay);
    }
  }

  function syncKnownKeyLengthsFromSettings(settingsObj) {
    const rawMap = settingsObj?.api_key_lengths_by_provider;
    if (!rawMap || typeof rawMap !== 'object') {
      return;
    }
    for (const [prov, lengths] of Object.entries(rawMap)) {
      if (Array.isArray(lengths)) {
        keyLengthsByProvider[prov] = lengths.map((n) => Number(n) || 0);
      }
    }
  }
  syncKnownKeyLengthsFromSettings(draft);

  function getKnownKeyLengths(providerName) {
    const direct = keyLengthsByProvider[providerName];
    if (Array.isArray(direct)) {
      return direct;
    }
    const fromDraft = draft.api_key_lengths_by_provider?.[providerName];
    if (Array.isArray(fromDraft)) {
      return fromDraft;
    }
    const fromStore = store.getState().settings?.api_key_lengths_by_provider?.[providerName];
    return Array.isArray(fromStore) ? fromStore : [];
  }

  function syncRealKeysCacheWithIncomingSettings(nextSettings) {
    const incomingMap = nextSettings?.api_keys_by_provider;
    for (const prov of Object.keys(realKeysByProvider)) {
      const cached = realKeysByProvider[prov];
      const incoming = Array.isArray(incomingMap?.[prov]) ? incomingMap[prov] : [];
      if (incoming.length === 0) {
        if (!keysDirtyByProvider[prov]) {
          delete realKeysByProvider[prov];
          delete keysLockedByProvider[prov];
        }
        continue;
      }
      const matchesCached =
        Array.isArray(cached) &&
        incoming.length === cached.length &&
        incoming.every((entry, idx) => {
          const maskedEntry = String(entry || '').trim();
          const realEntry = String(cached[idx] || '').trim();
          return (
            maskedEntry === realEntry ||
            maskedEntry === maskKeyForDisplay(realEntry) ||
            maskedEntry === '****'
          );
        });
      if (matchesCached) {
        draft.api_keys_by_provider = {
          ...(draft.api_keys_by_provider || {}),
          [prov]: [...cached]
        };
      } else if (!keysDirtyByProvider[prov]) {
        delete realKeysByProvider[prov];
        delete keysLockedByProvider[prov];
      }
    }
  }

  function resolveApiKeysFromInput(providerName, rawText) {
    const rawLines = splitKeyLinesPreserveOrder(rawText || '');
    const seen = new Set();
    const cleanKeys = [];
    let hadBulletChars = false;
    for (const line of rawLines) {
      if (containsBulletMaskChar(line)) {
        hadBulletChars = true;
        continue;
      }
      if (line === '****' || !seen.has(line)) {
        if (line !== '****') {
          seen.add(line);
        }
        cleanKeys.push(line);
      }
    }
    if (cleanKeys.length > 0 && isPlaintextKeyList(cleanKeys)) {
      keyLengthsByProvider[providerName] = cleanKeys.map((k) => k.length);
    } else if (cleanKeys.length === 0 && !hadBulletChars) {
      keyLengthsByProvider[providerName] = [];
    }
    return { keys: cleanKeys, hadBulletChars };
  }

  function applyKeyMaskStyle() {
    if (!apiKeysInput) {
      return;
    }
    apiKeysInput.readOnly = false;
    apiKeysInput.classList.toggle('is-keys-masked', keysMasked);
    apiKeysInput.style.webkitTextSecurity = keysMasked ? 'disc' : 'none';
    if (toggleKeysMaskBtn) {
      const maskLabel = keysMasked ? 'Show API keys' : 'Hide API keys';
      toggleKeysMaskBtn.innerHTML = renderIcon(keysMasked ? 'eye' : 'eyeOff');
      toggleKeysMaskBtn.title = maskLabel;
      toggleKeysMaskBtn.setAttribute('aria-label', maskLabel);
    }
  }
  applyKeyMaskStyle();

  const handleMaskedClipboard = (event) => {
    if (keysMasked) {
      event.preventDefault();
    }
  };
  apiKeysInput?.addEventListener('copy', handleMaskedClipboard);
  apiKeysInput?.addEventListener('cut', handleMaskedClipboard);
  cleanupFns.push(() => {
    apiKeysInput?.removeEventListener('copy', handleMaskedClipboard);
    apiKeysInput?.removeEventListener('cut', handleMaskedClipboard);
  });

  async function hydrateRealKeysForProvider(providerName, { showErrorToast = false } = {}) {
    if (typeof api?.revealProviderKeys !== 'function') {
      return null;
    }
    const seq = ++hydrateKeysSeq;
    const reqProviderSeq = providerSeq;
    keysEditedDuringHydration[providerName] = false;
    try {
      if (autosave?.hasPending?.() && !isBatchActiveForInspector(store.getState())) {
        await autosave.flush();
      }
      const res = await api.revealProviderKeys(providerName);
      if (
        disposed ||
        seq !== hydrateKeysSeq ||
        reqProviderSeq !== providerSeq ||
        activeProvider !== providerName
      ) {
        return null;
      }
      const revealedKeys = Array.isArray(res?.api_keys)
        ? res.api_keys
            .map((k) => String(k || '').trim())
            .filter((k) => Boolean(k) && !containsBulletMaskChar(k))
        : [];
      const storedKeys = Array.isArray(draft.api_keys_by_provider?.[providerName])
        ? draft.api_keys_by_provider[providerName]
        : [];
      if (revealedKeys.length === 0 && storedKeys.length > 0) {
        keysLockedByProvider[providerName] = storedKeys.length;
        const lockedDisplay = resolveLockedApiKeysDisplay(store.getState(), storedKeys.length);
        if (apiKeysInput && !keysEditedDuringHydration[providerName]) {
          apiKeysInput.value = '';
          apiKeysInput.placeholder = lockedDisplay.placeholder;
        }
        updateApiKeysLabel(storedKeys, providerName);
        return null;
      }
      delete keysLockedByProvider[providerName];
      realKeysByProvider[providerName] = [...revealedKeys];
      keyLengthsByProvider[providerName] = revealedKeys.map((k) => k.length);
      if (!keysEditedDuringHydration[providerName]) {
        draft.api_keys_by_provider = {
          ...(draft.api_keys_by_provider || {}),
          [providerName]: [...revealedKeys]
        };
        if (apiKeysInput) {
          apiKeysInput.placeholder = DEFAULT_API_KEYS_PLACEHOLDER;
          apiKeysInput.value = revealedKeys.join('\n');
        }
        updateApiKeysLabel(revealedKeys, providerName);
      }
      return revealedKeys;
    } catch (err) {
      if (showErrorToast && !disposed && activeProvider === providerName) {
        showToast(err?.detail || err?.message || 'Failed to reveal API keys', 'error');
      }
      return null;
    }
  }

  toggleKeysMaskBtn?.addEventListener('click', async () => {
    const targetProvider = activeProvider;
    const seq = ++revealSeq;

    if (keysMasked) {
      const needsHydrate =
        !Array.isArray(realKeysByProvider[targetProvider]) &&
        typeof api?.revealProviderKeys === 'function';
      if (needsHydrate) {
        toggleKeysMaskBtn.disabled = true;
        try {
          const revealed = await hydrateRealKeysForProvider(targetProvider, {
            showErrorToast: true
          });
          if (disposed || seq !== revealSeq || activeProvider !== targetProvider) {
            return;
          }
          if (revealed === null && (draft.api_keys_by_provider?.[targetProvider]?.length || 0) > 0) {
            keysMasked = true;
            applyKeyMaskStyle();
            return;
          }
        } finally {
          if (toggleKeysMaskBtn && !disposed && seq === revealSeq) {
            toggleKeysMaskBtn.disabled = false;
          }
        }
      }
      keysMasked = false;
      applyKeyMaskStyle();
      return;
    }

    keysMasked = true;
    applyKeyMaskStyle();
  });

  container.querySelectorAll('[data-toggle-section]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const key = btn.dataset.toggleSection;
      if (!key) {
        return;
      }
      openSections = { ...openSections, [key]: !openSections[key] };
      const box = container.querySelector(`.hud-section-box[data-section="${key}"]`);
      box?.classList.toggle('is-open', openSections[key]);
      btn.setAttribute('aria-expanded', openSections[key] ? 'true' : 'false');
      store.patchWorkspace({ openSections });
    });
  });

  function findProviderMeta(name) {
    const providers = store.getState().providers || [];
    return providers.find(
      (entry) => entry.name === name || entry.id === String(name || '').toLowerCase()
    );
  }

  function buildProviderOptions() {
    const providers = store.getState().providers || [];
    if (providers.length === 0) {
      return [{ value: activeProvider || 'Gemini', label: activeProvider || 'Gemini' }];
    }
    return providers.map((entry) => ({
      value: entry.name,
      label: entry.name
    }));
  }

  function flushActiveProviderIntoDraft() {
    if (!activeProvider) {
      return;
    }
    const rawVal = apiKeysInput?.value || '';
    const existingKeys = Array.isArray(draft.api_keys_by_provider?.[activeProvider])
      ? draft.api_keys_by_provider[activeProvider]
      : [];
    const awaitingHydration =
      !rawVal.trim() &&
      existingKeys.length > 0 &&
      (Boolean(keysLockedByProvider[activeProvider]) ||
        (!Array.isArray(realKeysByProvider[activeProvider]) &&
          typeof api?.revealProviderKeys === 'function'));

    if (!awaitingHydration) {
      const { keys: parsedKeys, hadBulletChars } = resolveApiKeysFromInput(activeProvider, rawVal);
      if (!(hadBulletChars && parsedKeys.length === 0 && existingKeys.length > 0)) {
        draft.api_keys_by_provider = {
          ...(draft.api_keys_by_provider || {}),
          [activeProvider]: parsedKeys
        };
        if (parsedKeys.length === 0 || isPlaintextKeyList(parsedKeys)) {
          realKeysByProvider[activeProvider] = [...parsedKeys];
        }
      }
    }
    const meta = findProviderMeta(activeProvider);
    if (meta?.is_custom || activeProvider.toLowerCase() === 'custom') {
      draft.custom_base_url = customUrlInput?.value?.trim() || '';
    }
    const currentModel = modelSelect.getValue();
    draft.selected_model_by_provider = {
      ...(draft.selected_model_by_provider || {}),
      [activeProvider]: currentModel
    };
    if (draft.provider === activeProvider) {
      draft.model = currentModel;
    }
  }

  const providerSelect = new CustomSelect(container.querySelector('#wsProviderSelectHost'), {
    items: buildProviderOptions(),
    value: activeProvider,
    onChange: (nextProvider) => {
      const prevProvider = activeProvider;
      flushActiveProviderIntoDraft();

      const prevPatch = {
        ...(keysDirtyByProvider[prevProvider]
          ? { api_keys_by_provider: draft.api_keys_by_provider }
          : {}),
        custom_base_url: draft.custom_base_url,
        selected_model_by_provider: draft.selected_model_by_provider
      };
      delete keysDirtyByProvider[prevProvider];

      revealSeq += 1;
      hydrateKeysSeq += 1;
      providerSeq += 1;
      verifySeq += 1;
      fetchModelsSeq += 1;
      verifyingKeys = false;
      fetchingModels = false;
      if (fetchModelsBtn) {
        fetchModelsBtn.classList.remove('is-spinning');
      }
      keysMasked = true;
      applyKeyMaskStyle();

      activeProvider = nextProvider;
      draft.provider = nextProvider;
      draft.model = draft.selected_model_by_provider?.[nextProvider] || '';
      verifyResults = [];
      verifyDetailsOpen = false;
      setAiBanner(null);
      hydrateProviderUi(nextProvider);
      syncInspectorLockState(store.getState());
      void persistSettingPatch(
        {
          ...prevPatch,
          provider: nextProvider,
          model: draft.model
        },
        { refreshProviders: true }
      );
      renderFooter(store.getState());
    }
  });
  cleanupFns.push(() => providerSelect.destroy());

  const modelSelect = new CustomSelect(container.querySelector('#wsModelSelectHost'), {
    items: [],
    value: '',
    placeholder: 'Select or fetch a vision model',
    searchable: true,
    onChange: (nextModel) => {
      draft.model = nextModel;
      draft.selected_model_by_provider = {
        ...(draft.selected_model_by_provider || {}),
        [activeProvider]: nextModel
      };
      void persistSettingPatch({
        model: nextModel,
        selected_model_by_provider: draft.selected_model_by_provider
      });
      renderFooter(store.getState());
    }
  });
  cleanupFns.push(() => modelSelect.destroy());

  const autoExportSwitch = mountSwitch(container.querySelector('#wsAutoExportSwitchHost'), {
    id: 'wsAutoExportSwitch',
    label: 'Auto-Export CSV on Finish',
    checked: Boolean(draft.auto_export_csv ?? true),
    onChange: (checked) => {
      draft.auto_export_csv = checked;
      if (quickPlatformsWrap) {
        quickPlatformsWrap.hidden = !checked;
      }
      renderCsvCompatNotice(store.getState());
      renderFooter(store.getState());
      void persistSettingPatch({ auto_export_csv: checked });
    }
  });
  cleanupFns.push(() => autoExportSwitch.destroy());

  const steppers = {
    workers: mountStepper(container.querySelector('#wsWorkersHost'), {
      id: 'wsWorkersStepper',
      label: 'Workers',
      min: 1,
      max: 100,
      value: draft.workers,
      onChange: (val) => {
        draft.workers = val;
        void persistSettingPatch({ workers: val });
      }
    }),
    delay: mountStepper(container.querySelector('#wsDelayHost'), {
      id: 'wsDelayStepper',
      label: 'Delay',
      min: 0,
      max: 3600,
      value: draft.delay,
      onChange: (val) => {
        draft.delay = val;
        void persistSettingPatch({ delay: val });
      }
    }),
    title_min_words: mountStepper(container.querySelector('#wsTitleMinHost'), {
      id: 'wsTitleMinStepper',
      label: 'Title Min Words',
      min: 1,
      max: 50,
      value: draft.title_min_words,
      onChange: (val) => {
        draft.title_min_words = val;
        const patch = { title_min_words: val };
        if (draft.priority === 'Custom') {
          draft.custom_title_min = val;
          patch.custom_title_min = val;
        }
        void persistSettingPatch(patch);
      }
    }),
    title_max_chars: mountStepper(container.querySelector('#wsTitleMaxHost'), {
      id: 'wsTitleMaxStepper',
      label: 'Title Max Chars',
      min: 20,
      max: 300,
      value: draft.title_max_chars,
      onChange: (val) => {
        draft.title_max_chars = val;
        const patch = { title_max_chars: val };
        if (draft.priority === 'Custom') {
          draft.custom_title_max = val;
          patch.custom_title_max = val;
        }
        void persistSettingPatch(patch);
      }
    }),
    desc_min_words: mountStepper(container.querySelector('#wsDescMinHost'), {
      id: 'wsDescMinStepper',
      label: 'Desc Min Words',
      min: 1,
      max: 100,
      value: draft.desc_min_words,
      onChange: (val) => {
        draft.desc_min_words = val;
        const patch = { desc_min_words: val };
        if (draft.priority === 'Custom') {
          draft.custom_desc_min = val;
          patch.custom_desc_min = val;
        }
        void persistSettingPatch(patch);
      }
    }),
    desc_max_chars: mountStepper(container.querySelector('#wsDescMaxHost'), {
      id: 'wsDescMaxStepper',
      label: 'Desc Max Chars',
      min: 20,
      max: 1000,
      value: draft.desc_max_chars,
      onChange: (val) => {
        draft.desc_max_chars = val;
        const patch = { desc_max_chars: val };
        if (draft.priority === 'Custom') {
          draft.custom_desc_max = val;
          patch.custom_desc_max = val;
        }
        void persistSettingPatch(patch);
      }
    }),
    keyword_count: mountStepper(container.querySelector('#wsKeywordCountHost'), {
      id: 'wsKeywordCountStepper',
      label: 'Keyword Count',
      min: 5,
      max: 50,
      value: draft.keyword_count,
      onChange: (val) => {
        draft.keyword_count = val;
        void persistSettingPatch({ keyword_count: val });
      }
    })
  };
  Object.values(steppers).forEach((s) => cleanupFns.push(() => s.destroy()));

  const switchesHost = container.querySelector('#wsPipelineSwitchesHost');
  const switches = {
    embedding: mountSwitch(switchesHost, {
      id: 'wsEmbeddingSwitch',
      label: 'Embed Metadata (ExifTool)',
      checked: draft.embedding !== 'Disable',
      onChange: (val) => {
        draft.embedding = val ? 'Enable' : 'Disable';
        void persistSettingPatch({ embedding: draft.embedding });
      }
    }),
    embed_png_xmp: mountSwitch(switchesHost, {
      id: 'wsEmbedPngXmpSwitch',
      label: 'Embed PNG XMP Sidecar/Tags',
      checked: Boolean(draft.embed_png_xmp),
      onChange: (val) => {
        draft.embed_png_xmp = val;
        void persistSettingPatch({ embed_png_xmp: val });
      }
    }),
    auto_kategori: mountSwitch(switchesHost, {
      id: 'wsAutoCategorySwitch',
      label: 'Auto Categorization',
      checked: Boolean(draft.auto_kategori),
      onChange: (val) => {
        draft.auto_kategori = val;
        void persistSettingPatch({ auto_kategori: val });
      }
    }),
    auto_foldering: mountSwitch(switchesHost, {
      id: 'wsAutoFolderingSwitch',
      label: 'Auto Foldering (Images / Vectors / Videos)',
      checked: Boolean(draft.auto_foldering),
      onChange: (val) => {
        draft.auto_foldering = val;
        void persistSettingPatch({ auto_foldering: val });
      }
    }),
    auto_retry: mountSwitch(switchesHost, {
      id: 'wsAutoRetrySwitch',
      label: 'Auto Retry Failed Files',
      checked: Boolean(draft.auto_retry),
      onChange: (val) => {
        draft.auto_retry = val;
        void persistSettingPatch({ auto_retry: val });
      }
    }),
    rename: mountSwitch(switchesHost, {
      id: 'wsRenameSwitch',
      label: 'Rename Output by AI Title',
      checked: Boolean(draft.rename),
      onChange: (val) => {
        draft.rename = val;
        void persistSettingPatch({ rename: val });
      }
    }),
    move_processed_originals: mountSwitch(switchesHost, {
      id: 'wsMoveOriginalsSwitch',
      label: 'Move / Delete Source Originals',
      checked: Boolean(draft.move_processed_originals),
      onChange: (val) => {
        if (!val) {
          draft.move_processed_originals = false;
          if (moveWarnEl) {
            moveWarnEl.hidden = true;
          }
          void persistSettingPatch({ move_processed_originals: false });
          return;
        }
        const skipConfirm = Boolean(
          draft.skip_move_originals_confirm ?? store.getState().settings?.skip_move_originals_confirm
        );
        if (skipConfirm) {
          switches.move_processed_originals.setChecked(true, true);
          draft.move_processed_originals = true;
          if (moveWarnEl) {
            moveWarnEl.hidden = false;
          }
          void persistSettingPatch({ move_processed_originals: true });
          return;
        }
        switches.move_processed_originals.setChecked(false, true);
        const handle = openConfirmDialog({
          title: 'Enable Destructive Source Cleanup?',
          message:
            'Original source media files will be permanently deleted after copy, EXIF embedding, database saving, and verified CSV export succeed.',
          detailsHtml: `
            <div class="rc-inline-note rc-inline-note--warning">
              ${renderIcon('alertTriangle')}
              <span>This setting persists across sessions and removes only files verified in at least one exported CSV.</span>
            </div>
          `,
          dontShowAgainLabel: "Don't show this dialog again",
          tone: 'danger',
          iconName: 'alertTriangle',
          confirmLabel: 'Enable Deletion',
          confirmVariant: 'danger',
          cancelLabel: 'Keep Originals',
          onConfirm: (dontShowAgain) => {
            if (disposed) {
              return;
            }
            switches.move_processed_originals.setChecked(true, true);
            draft.move_processed_originals = true;
            if (moveWarnEl) {
              moveWarnEl.hidden = false;
            }
            const patchPayload = { move_processed_originals: true };
            if (dontShowAgain) {
              draft.skip_move_originals_confirm = true;
              patchPayload.skip_move_originals_confirm = true;
            }
            void persistSettingPatch(patchPayload);
          }
        });
        if (!handle) {
          draft.move_processed_originals = false;
        }
      }
    }),
    auto_detect_mature_nudity: mountSwitch(switchesHost, {
      id: 'wsAutoMatureNuditySwitch',
      label: 'Auto-Detect Mature / Nudity',
      checked: Boolean(draft.auto_detect_mature_nudity),
      onChange: (val) => {
        draft.auto_detect_mature_nudity = val;
        void persistSettingPatch({ auto_detect_mature_nudity: val });
      }
    }),
    editorial_content: mountSwitch(switchesHost, {
      id: 'wsEditorialSwitch',
      label: 'Editorial Content',
      checked: Boolean(draft.editorial_content),
      onChange: (val) => {
        draft.editorial_content = val;
        if (editorialFieldsWrapEl) {
          editorialFieldsWrapEl.hidden = !val;
        }
        renderFooter(store.getState());
        renderPreflightBanners(store.getState());
        void persistSettingPatch({ editorial_content: val });
      }
    })
  };
  Object.values(switches).forEach((sw) => cleanupFns.push(() => sw.destroy()));

  function applyPriorityBoundsUi({ persist = false } = {}) {
    const isCustom = draft.priority === 'Custom';
    const preset = PRIORITY_PRESETS[draft.priority];
    if (preset) {
      draft.title_min_words = preset.title_min_words;
      draft.title_max_chars = preset.title_max_chars;
      draft.desc_min_words = preset.desc_min_words;
      draft.desc_max_chars = preset.desc_max_chars;
    } else if (isCustom) {
      draft.title_min_words = draft.custom_title_min ?? draft.title_min_words;
      draft.title_max_chars = draft.custom_title_max ?? draft.title_max_chars;
      draft.desc_min_words = draft.custom_desc_min ?? draft.desc_min_words;
      draft.desc_max_chars = draft.custom_desc_max ?? draft.desc_max_chars;
    }
    steppers.title_min_words.setValue(draft.title_min_words, true);
    steppers.title_max_chars.setValue(draft.title_max_chars, true);
    steppers.desc_min_words.setValue(draft.desc_min_words, true);
    steppers.desc_max_chars.setValue(draft.desc_max_chars, true);

    const locked = isBatchActiveForInspector(store.getState());
    steppers.title_min_words.setDisabled(locked || !isCustom);
    steppers.title_max_chars.setDisabled(locked || !isCustom);
    steppers.desc_min_words.setDisabled(locked || !isCustom);
    steppers.desc_max_chars.setDisabled(locked || !isCustom);

    if (persist) {
      const patch = {
        priority: draft.priority,
        title_min_words: draft.title_min_words,
        title_max_chars: draft.title_max_chars,
        desc_min_words: draft.desc_min_words,
        desc_max_chars: draft.desc_max_chars
      };
      if (isCustom) {
        draft.custom_title_min = draft.title_min_words;
        draft.custom_title_max = draft.title_max_chars;
        draft.custom_desc_min = draft.desc_min_words;
        draft.custom_desc_max = draft.desc_max_chars;
        patch.custom_title_min = draft.title_min_words;
        patch.custom_title_max = draft.title_max_chars;
        patch.custom_desc_min = draft.desc_min_words;
        patch.custom_desc_max = draft.desc_max_chars;
      }
      void persistSettingPatch(patch);
    }
  }

  const priorityControl = mountSegmentedControl(container.querySelector('#wsPriorityHost'), {
    id: 'wsPrioritySegmented',
    items: ['Detailed', 'Balanced', 'Less', 'Custom'],
    value: draft.priority || 'Detailed',
    onChange: (nextPriority) => {
      draft.priority = nextPriority;
      applyPriorityBoundsUi({ persist: true });
    }
  });
  cleanupFns.push(() => priorityControl.destroy());

  function syncInspectorLockState(state = store.getState()) {
    const locked = isBatchActiveForInspector(state);
    const meta = findProviderMeta(activeProvider);
    const isCustomProvider = Boolean(meta?.is_custom || String(activeProvider).toLowerCase() === 'custom');
    const isCustomPriority = draft.priority === 'Custom';

    if (outputDirEl) {
      outputDirEl.disabled = locked;
    }
    if (browseOutputBtn) {
      browseOutputBtn.disabled = locked;
    }

    providerSelect.setDisabled(locked);
    if (customUrlInput) {
      customUrlInput.disabled = locked || !isCustomProvider;
    }
    if (apiKeysInput) {
      apiKeysInput.disabled = locked;
    }
    if (importKeysBtn) {
      importKeysBtn.disabled = locked;
    }
    if (clearKeysBtn) {
      clearKeysBtn.disabled = locked;
    }
    if (verifyKeysBtn) {
      verifyKeysBtn.disabled = locked || verifyingKeys;
    }
    const removeInvalidBtn = container.querySelector('#wsRemoveInvalidKeysBtn');
    if (removeInvalidBtn) {
      removeInvalidBtn.disabled = locked || removingInvalidKeys;
    }
    modelSelect.setDisabled(locked);
    if (modelFilterToggleBtn) {
      modelFilterToggleBtn.disabled = locked;
    }
    if (fetchModelsBtn) {
      fetchModelsBtn.disabled = locked || fetchingModels;
    }

    priorityControl.setDisabled(locked);
    steppers.title_min_words.setDisabled(locked || !isCustomPriority);
    steppers.title_max_chars.setDisabled(locked || !isCustomPriority);
    steppers.desc_min_words.setDisabled(locked || !isCustomPriority);
    steppers.desc_max_chars.setDisabled(locked || !isCustomPriority);
    steppers.keyword_count.setDisabled(locked);
    if (injectKwInputEl) {
      injectKwInputEl.disabled = locked;
    }
    if (customInstrEl) {
      customInstrEl.disabled = locked;
    }

    steppers.workers.setDisabled(locked);
    steppers.delay.setDisabled(locked);
    Object.values(switches).forEach((sw) => sw.setDisabled(locked));
    if (editorialLocationEl) {
      editorialLocationEl.disabled = locked;
    }
    if (editorialDateEl) {
      editorialDateEl.disabled = locked;
    }

    autoExportSwitch.setDisabled(locked);
    container.querySelectorAll('#wsQuickPlatformsHost [data-ws-platform]').forEach((btn) => {
      btn.disabled = locked;
    });
  }

  function updateModelFilterToggleUi() {
    if (!modelFilterToggleBtn) {
      return;
    }
    const cat = modelCatalogByProvider[activeProvider];
    if (cat) {
      modelFilterToggleBtn.textContent = showAllModels
        ? `${cat.totalCount} loaded \u00b7 Recommended (${cat.recommendedCount})`
        : `${cat.recommendedCount} rec \u00b7 Show all (${cat.totalCount})`;
    } else {
      modelFilterToggleBtn.textContent = showAllModels ? 'Recommended' : 'Show all';
    }
  }

  function hydrateProviderUi(providerName) {
    const meta = findProviderMeta(providerName);
    const isCustom = Boolean(meta?.is_custom || String(providerName).toLowerCase() === 'custom');
    const locked = isBatchActiveForInspector(store.getState());
    if (customUrlInput) {
      customUrlInput.disabled = locked || !isCustom;
      customUrlInput.value = isCustom
        ? draft.custom_base_url || meta?.base_url || ''
        : meta?.base_url || '';
      customUrlInput.title = isCustom ? 'Editable custom endpoint URL' : 'Preset endpoint URL';
    }

    const keys = Array.isArray(draft.api_keys_by_provider?.[providerName])
      ? draft.api_keys_by_provider[providerName]
      : [];
    if (apiKeysInput) {
      applyKeyMaskStyle();
      if (Array.isArray(realKeysByProvider[providerName])) {
        const cached = realKeysByProvider[providerName];
        if (document.activeElement !== apiKeysInput) {
          apiKeysInput.placeholder = DEFAULT_API_KEYS_PLACEHOLDER;
          apiKeysInput.value = cached.join('\n');
        }
        draft.api_keys_by_provider = {
          ...(draft.api_keys_by_provider || {}),
          [providerName]: [...cached]
        };
        updateApiKeysLabel(cached, providerName);
      } else if (keys.length === 0) {
        realKeysByProvider[providerName] = [];
        delete keysLockedByProvider[providerName];
        if (document.activeElement !== apiKeysInput) {
          apiKeysInput.placeholder = DEFAULT_API_KEYS_PLACEHOLDER;
          apiKeysInput.value = '';
        }
        updateApiKeysLabel([], providerName);
      } else if (isPlaintextKeyList(keys)) {
        realKeysByProvider[providerName] = [...keys];
        delete keysLockedByProvider[providerName];
        if (document.activeElement !== apiKeysInput) {
          apiKeysInput.placeholder = DEFAULT_API_KEYS_PLACEHOLDER;
          apiKeysInput.value = keys.join('\n');
        }
        updateApiKeysLabel(keys, providerName);
      } else if (typeof api?.revealProviderKeys === 'function') {
        const lockedCount = Number(keysLockedByProvider[providerName] || 0);
        if (document.activeElement !== apiKeysInput) {
          apiKeysInput.placeholder =
            lockedCount > 0
              ? resolveLockedApiKeysDisplay(store.getState(), lockedCount).placeholder
              : DEFAULT_API_KEYS_PLACEHOLDER;
          apiKeysInput.value = '';
        }
        updateApiKeysLabel(keys, providerName);
        void hydrateRealKeysForProvider(providerName);
      } else {
        const cleanFallback = keys
          .map((k) => String(k || '').trim())
          .filter((k) => Boolean(k) && !containsBulletMaskChar(k));
        if (document.activeElement !== apiKeysInput) {
          apiKeysInput.placeholder = DEFAULT_API_KEYS_PLACEHOLDER;
          apiKeysInput.value = cleanFallback.join('\n');
        }
        updateApiKeysLabel(cleanFallback, providerName);
      }
    }

    const cat = modelCatalogByProvider[providerName];
    const cachedModels = cat
      ? (showAllModels ? cat.all : cat.recommended)
      : (draft.models_by_provider?.[providerName] || []);
    const selectedModel =
      draft.selected_model_by_provider?.[providerName] ||
      (draft.provider === providerName ? draft.model : '') ||
      '';
    const items = Array.isArray(cachedModels)
      ? cachedModels.map((id) => ({ value: id, label: id }))
      : [];
    if (selectedModel && !items.some((entry) => entry.value === selectedModel)) {
      items.unshift({ value: selectedModel, label: selectedModel, meta: 'selected' });
    }
    modelSelect.setItems(items, false);
    modelSelect.setValue(selectedModel, true);

    if (modelStatsHint) {
      if (cat) {
        modelStatsHint.textContent = `Showing ${cachedModels.length} of ${cat.totalCount} models`;
      } else {
        modelStatsHint.textContent =
          items.length > 0
            ? `${items.length} model(s) ready for ${providerName}`
            : `No models loaded for ${providerName}. Click refresh.`;
      }
    }
    updateModelFilterToggleUi();
  }

  let lastCsvNoticeHtml = null;

  function renderCsvCompatNotice(state) {
    const noticeHost = container.querySelector('#wsCsvCompatNoticeHost');
    if (!noticeHost) {
      return;
    }

    let nextHtml = '';
    const autoExportEnabled = Boolean(draft.auto_export_csv ?? true);
    const activePlatforms = Array.isArray(draft.csv_export_platforms)
      ? draft.csv_export_platforms
      : [];

    if (autoExportEnabled) {
      if (activePlatforms.length === 0) {
        nextHtml = `
        <div class="rc-inline-note rc-inline-note--warning" id="wsCsvZeroPlatformHint">
          ${renderIcon('alertTriangle')}
          <span>Auto-export is enabled, but 0 CSV platforms are selected. Select at least one platform to generate CSVs on finish.</span>
        </div>
      `;
      } else {
        const records = getActiveQueueRecords(state);
        if (records.length > 0) {
          const queuedExts = Array.from(
            new Set(
              records
                .map((item) =>
                  extractFileExtension(item.extension || item.filename || item.source_path || item.path || '')
                )
                .filter(Boolean)
            )
          );
          if (queuedExts.length > 0) {
            const warnings = [];
            for (const platId of activePlatforms) {
              const unsupported = queuedExts.filter((ext) => !isExtensionSupportedForPlatform(platId, ext));
              if (unsupported.length > 0) {
                const label = EXPORT_PLATFORMS.find((p) => p.id === platId)?.label || platId;
                warnings.push(`${label} skips ${unsupported.join(', ')}`);
              }
            }
            if (warnings.length > 0) {
              nextHtml = `
      <div class="rc-inline-note rc-inline-note--info" id="wsCsvCompatNotice">
        ${renderIcon('info')}
        <span>Format compatibility: ${escapeHtml(warnings.join('; '))}.</span>
      </div>
    `;
            }
          }
        }
      }
    }

    if (nextHtml === lastCsvNoticeHtml) {
      return;
    }
    lastCsvNoticeHtml = nextHtml;
    noticeHost.innerHTML = nextHtml;
  }

  function renderQuickPlatforms() {
    const host = container.querySelector('#wsQuickPlatformsHost');
    const activeSet = new Set(draft.csv_export_platforms || EXPORT_PLATFORMS.map((p) => p.id));
    const locked = isBatchActiveForInspector(store.getState());

    if (!host) {
      return;
    }

    host.innerHTML = EXPORT_PLATFORMS.map((plat) => {
      const active = activeSet.has(plat.id);
      return `
        <button
          type="button"
          class="platform-toggle-card ${active ? 'is-active' : ''}"
          data-ws-platform="${plat.id}"
          aria-pressed="${active ? 'true' : 'false'}"
          style="padding:0 9px;height:31px;justify-content:flex-start;gap:7px;"
          ${locked ? 'disabled' : ''}
        >
          <span style="width:6px;height:6px;border-radius:50%;flex-shrink:0;background:${active ? 'var(--accent-emerald)' : 'var(--text-disabled)'};"></span>
          <span style="font-size:11.5px;font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(plat.label)}</span>
        </button>
      `;
    }).join('');

    host.querySelectorAll('[data-ws-platform]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (isBatchActiveForInspector(store.getState())) {
          return;
        }
        const plat = btn.dataset.wsPlatform;
        if (!plat) {
          return;
        }
        const nextSet = new Set(draft.csv_export_platforms || []);
        if (nextSet.has(plat)) {
          nextSet.delete(plat);
        } else {
          nextSet.add(plat);
        }
        const nextList = EXPORT_PLATFORMS.map((p) => p.id).filter((id) => nextSet.has(id));
        draft.csv_export_platforms = nextList;
        renderQuickPlatforms();
        renderCsvCompatNotice(store.getState());
        renderFooter(store.getState());
        void persistSettingPatch({ csv_export_platforms: nextList });
      });
    });
  }

  function hydrateInspectorFromSettings(nextSettings) {
    draft = cloneSettings(nextSettings);
    syncKnownKeyLengthsFromSettings(draft);
    syncRealKeysCacheWithIncomingSettings(nextSettings);
    const nextProvider = draft.provider || 'Gemini';
    if (nextProvider !== activeProvider) {
      providerSeq += 1;
      verifySeq += 1;
      fetchModelsSeq += 1;
      revealSeq += 1;
      hydrateKeysSeq += 1;
      verifyingKeys = false;
      fetchingModels = false;
      if (fetchModelsBtn) {
        fetchModelsBtn.classList.remove('is-spinning');
      }
    }
    activeProvider = nextProvider;
    providerSelect.setItems(buildProviderOptions(), true);
    providerSelect.setValue(activeProvider, true);
    hydrateProviderUi(activeProvider);

    if (outputDirEl && document.activeElement !== outputDirEl) {
      outputDirEl.value = draft.output_dir || '';
    }
    const autoExportEnabled = Boolean(draft.auto_export_csv ?? true);
    autoExportSwitch.setChecked(autoExportEnabled, true);
    if (quickPlatformsWrap) {
      quickPlatformsWrap.hidden = !autoExportEnabled;
    }
    renderQuickPlatforms();
    renderCsvCompatNotice(store.getState());

    steppers.workers.setValue(draft.workers, true);
    steppers.delay.setValue(draft.delay, true);
    steppers.keyword_count.setValue(draft.keyword_count, true);

    switches.embedding.setChecked(draft.embedding !== 'Disable', true);
    switches.embed_png_xmp.setChecked(Boolean(draft.embed_png_xmp), true);
    switches.auto_kategori.setChecked(Boolean(draft.auto_kategori), true);
    switches.auto_foldering.setChecked(Boolean(draft.auto_foldering), true);
    switches.auto_retry.setChecked(Boolean(draft.auto_retry), true);
    switches.rename.setChecked(Boolean(draft.rename), true);
    switches.move_processed_originals.setChecked(Boolean(draft.move_processed_originals), true);
    switches.auto_detect_mature_nudity.setChecked(Boolean(draft.auto_detect_mature_nudity), true);
    switches.editorial_content.setChecked(Boolean(draft.editorial_content), true);
    if (editorialFieldsWrapEl) {
      editorialFieldsWrapEl.hidden = !draft.editorial_content;
    }
    if (editorialLocationEl && document.activeElement !== editorialLocationEl) {
      editorialLocationEl.value = draft.editorial_location || '';
    }
    if (editorialDateEl && document.activeElement !== editorialDateEl) {
      editorialDateEl.value = draft.editorial_date || '';
    }
    if (moveWarnEl) {
      moveWarnEl.hidden = !draft.move_processed_originals;
    }

    priorityControl.setValue(draft.priority || 'Detailed', true);
    applyPriorityBoundsUi({ persist: false });

    if (injectKwInputEl && document.activeElement !== injectKwInputEl) {
      injectKwInputEl.value = draft.inject_keywords || '';
    }
    if (customInstrEl && document.activeElement !== customInstrEl) {
      customInstrEl.value = draft.custom_instruction || draft.hint || '';
    }
    syncInspectorLockState(store.getState());
  }

  let lastAiBannerHtml = null;

  function renderAiBannerAndVerify() {
    const bannerHost = container.querySelector('#wsAiBannerHost');
    if (bannerHost) {
      let nextBannerHtml = '';
      if (aiBanner) {
        const iconName =
          aiBanner.tone === 'success'
            ? 'checkCircle'
            : aiBanner.tone === 'warning'
              ? 'alertTriangle'
              : 'xCircle';
        const dismissBtn =
          aiBanner.tone !== 'success'
            ? `<button type="button" class="btn btn--sm btn--ghost banner-dismiss" id="wsDismissAiBannerBtn" title="Dismiss" aria-label="Dismiss message">${renderIcon('x')}</button>`
            : '';
        nextBannerHtml = `<div class="banner banner--${aiBanner.tone}">${renderIcon(iconName)}<span style="flex:1;min-width:0;">${escapeHtml(aiBanner.message)}</span>${dismissBtn}</div>`;
      }
      if (nextBannerHtml !== lastAiBannerHtml) {
        lastAiBannerHtml = nextBannerHtml;
        bannerHost.innerHTML = nextBannerHtml;
        bannerHost.querySelector('#wsDismissAiBannerBtn')?.addEventListener('click', () => {
          setAiBanner(null);
        });
      }
    }

    const verifyHost = container.querySelector('#wsVerifyResultsHost');
    if (!verifyHost) {
      return;
    }
    if (verifyResults.length === 0) {
      verifyHost.innerHTML = '';
      return;
    }

    const validCount = verifyResults.filter((row) => Boolean(row.valid)).length;
    const invalidCount = verifyResults.length - validCount;
    const sortedRows = [...verifyResults].sort(
      (a, b) => Number(Boolean(a.valid)) - Number(Boolean(b.valid)) || (a.index ?? 0) - (b.index ?? 0)
    );

    verifyHost.innerHTML = `
      <div class="key-verify-summary" id="wsVerifySummaryBar">
        <span class="key-verify-counts">
          <span class="key-verify-count is-valid">${validCount} valid</span>
          <span class="key-verify-sep">&middot;</span>
          <span class="key-verify-count ${invalidCount > 0 ? 'is-invalid' : ''}">${invalidCount} invalid</span>
        </span>
        <div class="key-verify-actions">
          ${
            invalidCount > 0
              ? `<button type="button" class="rj-btn-link key-verify-remove-invalid" id="wsRemoveInvalidKeysBtn" ${isBatchActiveForInspector(store.getState()) || removingInvalidKeys ? 'disabled' : ''}>Remove Invalid</button>`
              : ''
          }
          <button
            type="button"
            class="rj-btn-link"
            id="wsToggleVerifyDetailsBtn"
            aria-expanded="${verifyDetailsOpen ? 'true' : 'false'}"
          >${verifyDetailsOpen ? 'Hide' : 'Details'}</button>
          <button
            type="button"
            class="btn btn--sm btn--ghost key-verify-dismiss"
            id="wsDismissVerifyBtn"
            title="Dismiss verification results"
            aria-label="Dismiss verification results"
          >${renderIcon('x')}</button>
        </div>
      </div>
      <div class="key-verify-details" id="wsVerifyDetailsList" ${verifyDetailsOpen ? '' : 'hidden'}>
        ${sortedRows
          .map(
            (row) => `
              <div class="key-verify-row">
                <span class="mono">${escapeHtml(row.masked_key || `#${(row.index ?? 0) + 1}`)}</span>
                <span class="badge badge--${row.valid ? 'green' : 'red'}">
                  ${row.valid ? 'Valid' : `Invalid (${escapeHtml(String(row.http_status ?? 'err'))})`}
                </span>
              </div>
            `
          )
          .join('')}
      </div>
    `;

    verifyHost.querySelector('#wsToggleVerifyDetailsBtn')?.addEventListener('click', () => {
      verifyDetailsOpen = !verifyDetailsOpen;
      const detailsList = verifyHost.querySelector('#wsVerifyDetailsList');
      const toggleBtn = verifyHost.querySelector('#wsToggleVerifyDetailsBtn');
      if (detailsList) {
        detailsList.hidden = !verifyDetailsOpen;
      }
      if (toggleBtn) {
        toggleBtn.setAttribute('aria-expanded', verifyDetailsOpen ? 'true' : 'false');
        toggleBtn.textContent = verifyDetailsOpen ? 'Hide' : 'Details';
      }
    });
    verifyHost.querySelector('#wsDismissVerifyBtn')?.addEventListener('click', () => {
      verifyResults = [];
      verifyDetailsOpen = false;
      renderAiBannerAndVerify();
    });
    verifyHost.querySelector('#wsRemoveInvalidKeysBtn')?.addEventListener('click', (evt) => {
      if (isBatchActiveForInspector(store.getState()) || removingInvalidKeys) {
        return;
      }
      const btn = evt.currentTarget;
      removingInvalidKeys = true;
      if (btn) {
        btn.disabled = true;
      }
      void handleRemoveInvalidKeys().finally(() => {
        removingInvalidKeys = false;
        if (btn && btn.isConnected) {
          btn.disabled = isBatchActiveForInspector(store.getState());
        }
      });
    });
  }

  function getActiveQueueRecords(state) {
    if (state.activeJob) {
      return state.activeItems || [];
    }
    return state.workspace?.stagedFiles || [];
  }

  function getFilteredRecords(state) {
    const raw = getActiveQueueRecords(state);
    const q = String(state.workspace?.search || '').trim().toLowerCase();
    if (!q) {
      return raw;
    }
    return raw.filter((item) => {
      const haystack = `${item.filename || ''} ${item.source_path || item.path || ''} ${item.title || ''} ${item.status || ''}`.toLowerCase();
      return haystack.includes(q);
    });
  }

  function hydrateThumbnailsInDom(records) {
    thumbObserver?.disconnect?.();
    thumbObserver = null;
    if (!thumbnailLoader) {
      return;
    }
    const queueHost = container.querySelector('#wsQueueHost');
    if (!queueHost) {
      return;
    }

    const triggerThumbLoad = (box) => {
      const idx = Number(box?.dataset?.itemIdx);
      const item = records[idx];
      if (!item || box.dataset.loaded === '1') {
        return;
      }
      box.dataset.loaded = '1';
      const loaderPromise =
        item.id && item.job_id
          ? thumbnailLoader.loadAsset(item.id, CANONICAL_THUMB_SIZE)
          : thumbnailLoader.loadSource(item.source_path || item.path || '', CANONICAL_THUMB_SIZE);
      void loaderPromise.then((blobUrl) => {
        if (!blobUrl || !box.isConnected) {
          return;
        }
        box.innerHTML = `<img src="${escapeHtml(blobUrl)}" alt="${escapeHtml(item.filename || 'thumb')}" />`;
      });
    };

    const boxes = queueHost.querySelectorAll('[data-thumb-key]');
    if (typeof IntersectionObserver === 'function') {
      const stageBody = container.querySelector('#wsStageBody');
      thumbObserver = new IntersectionObserver(
        (entries) => {
          entries.forEach((entry) => {
            if (entry.isIntersecting || entry.intersectionRatio > 0) {
              thumbObserver?.unobserve?.(entry.target);
              triggerThumbLoad(entry.target);
            }
          });
        },
        { root: stageBody || null, rootMargin: '120px' }
      );
      boxes.forEach((box) => thumbObserver.observe(box));
      return;
    }

    boxes.forEach((box) => triggerThumbLoad(box));
  }

  function syncSelectionUi(state) {
    const selectedSet = new Set(state.workspace?.selectedIds || []);
    const checkedSet = new Set(state.workspace?.checkedIds || []);
    const filtered = getFilteredRecords(state);
    const filteredKeys = filtered.map((it, idx) => getQueueItemKey(it, idx));
    const allFilteredChecked =
      filteredKeys.length > 0 && filteredKeys.every((key) => checkedSet.has(key));

    const bar = container.querySelector('#wsSelectionBar');
    const selectAllBtn = container.querySelector('#wsSelectAllBtn');
    const removeBtn = container.querySelector('#wsRemoveSelectedBtn');
    const hasJob = Boolean(state.activeJob);

    if (bar) {
      bar.hidden = checkedSet.size === 0;
    }
    if (selectAllBtn) {
      selectAllBtn.textContent = allFilteredChecked ? 'Deselect All' : 'Select All';
    }
    if (removeBtn) {
      removeBtn.hidden = hasJob;
      removeBtn.innerHTML = `${renderIcon('trash')}<span>Delete (${checkedSet.size})</span>`;
    }

    container
      .querySelectorAll('#wsQueueHost .hud-queue-row[data-item-key], #wsQueueHost .studio-grid-card[data-item-key]')
      .forEach((el) => {
      const key = el.dataset.itemKey;
      const isChecked = checkedSet.has(key);
      el.classList.toggle('is-selected', selectedSet.has(key));
      el.classList.toggle('is-checked', isChecked);
      const cb = el.querySelector('[data-row-select]');
      if (cb) {
        cb.checked = isChecked;
      }
    });
  }

  let lastPreflightHtml = null;

  const PREFLIGHT_TOOL_RULES = [
    { key: 'exiftool', name: 'ExifTool', purpose: 'EXIF embedding', regex: /exiftool/i },
    { key: 'ghostscript', name: 'Ghostscript', purpose: '.eps/.ai vectors', regex: /ghostscript/i },
    { key: 'ffmpeg', name: 'FFmpeg', purpose: 'video frames', regex: /ffmpeg/i }
  ];

  function joinReadableList(items) {
    if (items.length <= 1) {
      return items[0] || '';
    }
    if (items.length === 2) {
      return `${items[0]} and ${items[1]}`;
    }
    return `${items.slice(0, -1).join(', ')}, and ${items[items.length - 1]}`;
  }

  function renderPreflightBanners(state) {
    const preflightHost = container.querySelector('#wsPreflightBannerHost');
    const inspection = state.workspace?.inspection;
    const job = state.activeJob;
    const cb = state.circuitBreaker;

    if (!preflightHost) {
      return;
    }

    const banners = [];
    if (stageErrorMsg) {
      banners.push(
        `<div class="banner banner--danger">${renderIcon('xCircle')}<div class="ws-banner-body"><span class="ws-banner-title">${escapeHtml(stageErrorMsg)}</span></div></div>`
      );
    }
    if (inspection) {
      for (const err of inspection.errors || []) {
        banners.push(
          `<div class="banner banner--danger">${renderIcon('xCircle')}<div class="ws-banner-body"><span class="ws-banner-title">${escapeHtml(err)}</span></div></div>`
        );
      }

      const missingToolsMap = new Map();
      const otherToolWarnings = [];
      const generalWarnings = [];
      for (const warn of inspection.warnings || []) {
        const matchedRule = PREFLIGHT_TOOL_RULES.find((rule) => rule.regex.test(warn));
        if (matchedRule) {
          if (!missingToolsMap.has(matchedRule.key)) {
            missingToolsMap.set(matchedRule.key, matchedRule);
          }
        } else if (/settings/i.test(warn)) {
          otherToolWarnings.push(warn);
        } else {
          generalWarnings.push(warn);
        }
      }

      const missingTools = [...missingToolsMap.values()];
      if (missingTools.length > 0) {
        const title =
          missingTools.length === 1
            ? `Missing external tool: ${missingTools[0].name}`
            : `Missing external tools: ${missingTools.map((t) => t.name).join(', ')}`;
        const purposesText = joinReadableList(missingTools.map((t) => t.purpose));
        const exifHint =
          missingTools.length === 1 && missingTools[0].key === 'exiftool'
            ? ' or disable embedding'
            : '';
        const desc = `Required for ${purposesText}. Install in Settings -> External CLI Dependencies${exifHint}.`;
        banners.push(
          `<div class="banner banner--warning">${renderIcon('alertTriangle')}<div class="ws-banner-body"><div class="ws-banner-title">${escapeHtml(title)}</div><div class="ws-banner-desc">${escapeHtml(desc)}</div></div><button type="button" class="btn btn--sm ws-open-settings-tools">External Tools</button></div>`
        );
      }
      for (const warn of otherToolWarnings) {
        banners.push(
          `<div class="banner banner--warning">${renderIcon('alertTriangle')}<div class="ws-banner-body"><span class="ws-banner-title">${escapeHtml(warn)}</span></div><button type="button" class="btn btn--sm ws-open-settings-tools">External Tools</button></div>`
        );
      }
      for (const warn of generalWarnings) {
        banners.push(
          `<div class="banner banner--warning">${renderIcon('alertTriangle')}<div class="ws-banner-body"><span class="ws-banner-title">${escapeHtml(warn)}</span></div></div>`
        );
      }
    }
    if (cb) {
      const label = cb.fatal ? 'Fatal Stop' : 'Circuit Breaker';
      const statusTag = cb.http_status ? ` (${cb.http_status})` : '';
      const cleanedReason = String(cb.reason || '')
        .replace(/^(?:Fatal Stop|Fatal error|Circuit Breaker)(?:\s*\([^)]*\))?:\s*/i, '')
        .trim();
      banners.push(
        `<div class="banner banner--danger">${renderIcon('alertTriangle')}<div class="ws-banner-body"><span class="ws-banner-title"><strong>${label}${statusTag}:</strong> ${escapeHtml(cleanedReason || cb.reason || '')}</span></div></div>`
      );
    } else if (job?.error_message && (job.status === 'failed' || job.status === 'aborted')) {
      const rawErr = String(job.error_message || '');
      const prefixMatch = rawErr.match(/^((?:Fatal Stop|Circuit Breaker)(?:\s*\(\d+\))?):\s*(.*)$/i);
      const formattedErr = prefixMatch
        ? `<strong>${escapeHtml(prefixMatch[1])}:</strong> ${escapeHtml(prefixMatch[2])}`
        : escapeHtml(rawErr);
      banners.push(
        `<div class="banner banner--danger">${renderIcon('alertTriangle')}<div class="ws-banner-body"><span class="ws-banner-title">${formattedErr}</span></div></div>`
      );
    }

    preflightHost.hidden = banners.length === 0;
    const nextHtml = banners.join('');
    if (nextHtml === lastPreflightHtml) {
      return;
    }
    lastPreflightHtml = nextHtml;
    preflightHost.innerHTML = nextHtml;
    preflightHost.querySelectorAll('.ws-open-settings-tools').forEach((btn) => {
      btn.addEventListener('click', () => router.navigate('settings'));
    });
  }

  const buildGlowHtml = () => `
    <div class="row-border-glow" aria-hidden="true">
      <svg class="border-glow-svg" aria-hidden="true">
        <rect class="glow-outline glow-blur" width="100%" height="100%" fill="none" pathLength="100" rx="8" ry="8"></rect>
        <rect class="glow-outline glow-sharp" width="100%" height="100%" fill="none" pathLength="100" rx="8" ry="8"></rect>
      </svg>
    </div>
  `;

  function createGlowElement() {
    const tmp = document.createElement('div');
    tmp.innerHTML = buildGlowHtml().trim();
    return tmp.firstElementChild;
  }

  function computeRowPatchSig(item) {
    const status = String(item?.status || 'ready').toLowerCase();
    const pipelineStep = item?.pipeline_step || '';
    const exifStatus = item?.exif_status || '';
    const displayPath = item?.output_path || item?.source_path || item?.path || '';
    const errorMessage = item?.error_message || '';
    return JSON.stringify([status, pipelineStep, exifStatus, displayPath, errorMessage]);
  }

  function patchQueueRowsInPlace(queueHost, pageItems, startIndex) {
    if (!queueHost || pageItems.length === 0) {
      return;
    }
    const rowByKey = new Map();
    queueHost
      .querySelectorAll('.hud-queue-row[data-item-key], .studio-grid-card[data-item-key]')
      .forEach((rowEl) => {
        if (rowEl.dataset.itemKey) {
          rowByKey.set(rowEl.dataset.itemKey, rowEl);
        }
      });

    for (let pagePos = 0; pagePos < pageItems.length; pagePos += 1) {
      const item = pageItems[pagePos];
      const idx = startIndex + pagePos;
      const itemKey = getQueueItemKey(item, idx);
      const rowEl = rowByKey.get(itemKey);
      if (!rowEl) {
        continue;
      }
      const nextPatchSig = computeRowPatchSig(item);
      if (rowEl.dataset.patchSig === nextPatchSig) {
        continue;
      }
      rowEl.dataset.patchSig = nextPatchSig;

      const status = String(item.status || 'ready').toLowerCase();
      const isRunning = status === 'running';
      const stBadge = normalizeStatusBadge(status, item.pipeline_step);
      const displayPath = item.output_path || item.source_path || item.path || '';

      rowEl.classList.toggle('is-running', isRunning);
      const existingGlow = rowEl.querySelector('.row-border-glow');
      if (isRunning && !existingGlow) {
        const glowEl = createGlowElement();
        if (glowEl) {
          rowEl.insertBefore(glowEl, rowEl.firstElementChild);
        }
      } else if (!isRunning && existingGlow) {
        existingGlow.remove();
      }

      const badgeEl = rowEl.querySelector('[data-ws-status-badge]');
      if (badgeEl) {
        badgeEl.className = `status-dot-badge status-dot-badge--${stBadge.tone}`;
        badgeEl.textContent = stBadge.label;
      }

      const pathEl = rowEl.querySelector('[data-ws-path-label]');
      if (pathEl) {
        pathEl.textContent = displayPath || '-';
        pathEl.setAttribute('title', displayPath);
      }
    }
  }

  function renderQueueStage(state) {
    const queueHost = container.querySelector('#wsQueueHost');
    const paginationHost = container.querySelector('#wsPaginationHost');
    const viewMode = state.workspace?.viewMode === 'grid' ? 'grid' : 'list';
    const listBtn = container.querySelector('#wsViewListBtn');
    const gridBtn = container.querySelector('#wsViewGridBtn');
    listBtn?.classList.toggle('is-active', viewMode === 'list');
    gridBtn?.classList.toggle('is-active', viewMode === 'grid');

    if (!queueHost) {
      return;
    }

    const allRecords = getActiveQueueRecords(state);
    const filtered = getFilteredRecords(state);
    const selectedSet = new Set(state.workspace?.selectedIds || []);
    const checkedSet = new Set(state.workspace?.checkedIds || []);
    const {
      items: pageItems,
      page,
      pageSize,
      totalItems,
      totalPages,
      startIndex
    } = paginateItems(filtered, state.workspace?.page || 1, state.workspace?.pageSize || 50);

    const isEmptyAll = allRecords.length === 0;
    const isEmptyFiltered = !isEmptyAll && filtered.length === 0;
    const structureKey = JSON.stringify({
      viewMode,
      hasJob: Boolean(state.activeJob),
      jobId: state.activeJob?.id || null,
      isEmptyAll,
      isEmptyFiltered,
      searchQuery: isEmptyFiltered ? state.workspace?.search || '' : '',
      page,
      pageSize,
      totalItems,
      items: pageItems.map((it, pagePos) => [
        getQueueItemKey(it, startIndex + pagePos),
        it.filename || '',
        it.media_type || ''
      ])
    });
    if (structureKey === lastQueueStructureKey) {
      patchQueueRowsInPlace(queueHost, pageItems, startIndex);
      syncSelectionUi(state);
      return;
    }
    lastQueueStructureKey = structureKey;

    if (isEmptyAll) {
      thumbObserver?.disconnect?.();
      thumbObserver = null;
      destroyPaginationBar(paginationHost);
      if (paginationHost) {
        paginationHost.hidden = true;
        paginationHost.innerHTML = '';
      }
      queueHost.innerHTML = `
        <div class="hud-empty-state">
          <div class="studio-dropzone" id="wsDropzone">
            <div class="empty-icon">
              ${renderIcon('upload')}
            </div>
            <div style="display:flex;flex-direction:column;gap:4px;">
              <strong style="font-size:13.5px;color:var(--text-primary);">Drop files or folders here</strong>
              <span class="field-hint">Mix individual assets or multiple folders from any path, or use + Add above.</span>
            </div>
            <div style="display:flex;align-items:center;gap:8px;margin-top:4px;">
              <button type="button" class="btn btn--sm" id="wsDropAddFilesBtn">${renderIcon('filePlus')}<span>Choose Files</span></button>
              <button type="button" class="btn btn--sm" id="wsDropAddFolderBtn">${renderIcon('folderPlus')}<span>Choose Folder</span></button>
            </div>
          </div>
        </div>
      `;
      queueHost.querySelector('#wsDropAddFilesBtn')?.addEventListener('click', (e) => {
        e.stopPropagation();
        void handlePickFiles();
      });
      queueHost.querySelector('#wsDropAddFolderBtn')?.addEventListener('click', (e) => {
        e.stopPropagation();
        void handlePickFolders();
      });
      queueHost.querySelector('#wsDropzone')?.addEventListener('click', () => {
        void handlePickFiles();
      });
      syncSelectionUi(state);
      return;
    }

    if (isEmptyFiltered) {
      thumbObserver?.disconnect?.();
      thumbObserver = null;
      destroyPaginationBar(paginationHost);
      if (paginationHost) {
        paginationHost.hidden = true;
        paginationHost.innerHTML = '';
      }
      queueHost.innerHTML = `<div class="empty-state">No staged or queued items match "${escapeHtml(state.workspace?.search || '')}".</div>`;
      syncSelectionUi(state);
      return;
    }

    if (viewMode === 'grid') {
      queueHost.innerHTML = `<div class="studio-grid">${pageItems
        .map((item, pagePos) => {
          const idx = startIndex + pagePos;
          const itemKey = getQueueItemKey(item, idx);
          const status = String(item.status || 'ready').toLowerCase();
          const isRunning = status === 'running';
          const stBadge = normalizeStatusBadge(status, item.pipeline_step);
          const isSelected = selectedSet.has(itemKey);
          const isChecked = checkedSet.has(itemKey);
          const selectedCls = isSelected ? 'is-selected' : '';
          const checkedCls = isChecked ? 'is-checked' : '';
          const runningCls = isRunning ? 'is-running' : '';
          const glowSvg = isRunning ? buildGlowHtml() : '';
          const displayPath = item.output_path || item.source_path || item.path || '';
          const patchSig = computeRowPatchSig(item);
          return `
            <div class="studio-grid-card ${selectedCls} ${checkedCls} ${runningCls}" data-item-idx="${idx}" data-item-key="${escapeHtml(itemKey)}" data-patch-sig="${escapeHtml(patchSig)}">
              ${glowSvg}
              <div class="gallery-thumb-wrap">
                <div class="rc-clip-select-wrap">
                  <input
                    type="checkbox"
                    class="rj-checkbox"
                    data-row-select="1"
                    data-item-key="${escapeHtml(itemKey)}"
                    aria-label="Select ${escapeHtml(item.filename || 'item')}"
                    ${isChecked ? 'checked' : ''}
                  />
                </div>
                <div class="gallery-thumb-badges">
                  <span class="status-dot-badge status-dot-badge--${stBadge.tone}" data-ws-status-badge="1">${escapeHtml(stBadge.label)}</span>
                </div>
                <div class="gallery-thumb" data-thumb-key="${escapeHtml(itemKey)}" data-item-idx="${idx}">
                  ${getMediaFallbackIcon(item.media_type)}
                </div>
              </div>
              <div class="studio-grid-card-details">
                <span style="font-size:12px;font-weight:500;color:var(--text-primary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${escapeHtml(item.filename || '')}">
                  ${escapeHtml(item.filename || '')}
                </span>
                <span class="field-hint" data-ws-path-label="1" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${escapeHtml(displayPath)}">${escapeHtml(displayPath || '-')}</span>
              </div>
            </div>
          `;
        })
        .join('')}</div>`;
    } else {
      queueHost.innerHTML = `<div class="studio-list">${pageItems
        .map((item, pagePos) => {
          const idx = startIndex + pagePos;
          const itemKey = getQueueItemKey(item, idx);
          const status = String(item.status || 'ready').toLowerCase();
          const isRunning = status === 'running';
          const stBadge = normalizeStatusBadge(status, item.pipeline_step);
          const isSelected = selectedSet.has(itemKey);
          const isChecked = checkedSet.has(itemKey);
          const selectedCls = isSelected ? 'is-selected' : '';
          const checkedCls = isChecked ? 'is-checked' : '';
          const runningCls = isRunning ? 'is-running' : '';
          const glowSvg = isRunning ? buildGlowHtml() : '';
          const displayPath = item.output_path || item.source_path || item.path || '';
          const patchSig = computeRowPatchSig(item);

          return `
            <div class="hud-queue-row has-checkbox ${selectedCls} ${checkedCls} ${runningCls}" data-item-idx="${idx}" data-item-key="${escapeHtml(itemKey)}" data-patch-sig="${escapeHtml(patchSig)}">
              ${glowSvg}
              <input
                type="checkbox"
                class="rj-checkbox"
                data-row-select="1"
                data-item-key="${escapeHtml(itemKey)}"
                aria-label="Select ${escapeHtml(item.filename || 'item')}"
                ${isChecked ? 'checked' : ''}
              />
              <div class="studio-thumb" data-thumb-key="${escapeHtml(itemKey)}" data-item-idx="${idx}">
                ${getMediaFallbackIcon(item.media_type)}
              </div>
              <div style="display:flex;flex-direction:column;gap:3px;min-width:0;">
                <span style="font-size:12.5px;font-weight:500;color:var(--text-primary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${escapeHtml(item.filename || '')}">
                  ${escapeHtml(item.filename || '')}
                </span>
                <span class="field-hint" data-ws-path-label="1" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${escapeHtml(displayPath)}">${escapeHtml(displayPath || '-')}</span>
              </div>
              <div style="display:flex;align-items:center;gap:6px;">
                <span class="status-dot-badge status-dot-badge--${stBadge.tone}" data-ws-status-badge="1">${escapeHtml(stBadge.label)}</span>
              </div>
            </div>
          `;
        })
        .join('')}</div>`;
    }

    queueHost.querySelectorAll('.hud-queue-row[data-item-idx], .studio-grid-card[data-item-idx]').forEach((rowEl) => {
      const idx = Number(rowEl.dataset.itemIdx);
      const itemKey = rowEl.dataset.itemKey;
      const checkbox = rowEl.querySelector('[data-row-select]');
      const selectWrap = rowEl.querySelector('.rc-clip-select-wrap');

      selectWrap?.addEventListener('click', (evt) => {
        if (evt.target !== checkbox) {
          evt.stopPropagation();
          checkbox?.click();
        }
      });

      checkbox?.addEventListener('click', (evt) => {
        evt.stopPropagation();
        if (!itemKey) {
          return;
        }
        const curState = store.getState();
        const latestFiltered = getFilteredRecords(curState);
        const currentChecked = new Set(curState.workspace?.checkedIds || []);
        if (evt.shiftKey && lastAnchorIdx >= 0) {
          const start = Math.min(lastAnchorIdx, idx);
          const end = Math.max(lastAnchorIdx, idx);
          for (let i = start; i <= end; i += 1) {
            const target = latestFiltered[i];
            if (target) {
              currentChecked.add(getQueueItemKey(target, i));
            }
          }
        } else if (currentChecked.has(itemKey)) {
          currentChecked.delete(itemKey);
        } else {
          currentChecked.add(itemKey);
        }
        lastAnchorIdx = idx;
        store.patchWorkspace({
          checkedIds: Array.from(currentChecked),
          selectedIds: []
        });
      });

      rowEl.addEventListener('click', (evt) => {
        if (!itemKey || evt.target?.closest?.('[data-row-select], .rc-clip-select-wrap')) {
          return;
        }
        const curState = store.getState();
        const latestFiltered = getFilteredRecords(curState);
        const ws = curState.workspace || {};
        const currentSelected = new Set(ws.selectedIds || []);
        const currentChecked = new Set(ws.checkedIds || []);

        if (evt.shiftKey) {
          let anchor = lastAnchorIdx;
          if (anchor < 0) {
            const activeKey = ws.selectedIds?.[0];
            anchor = activeKey
              ? latestFiltered.findIndex((it, i) => getQueueItemKey(it, i) === activeKey)
              : -1;
          }
          if (anchor < 0) {
            anchor = idx;
          }
          const start = Math.min(anchor, idx);
          const end = Math.max(anchor, idx);
          for (let i = start; i <= end; i += 1) {
            const target = latestFiltered[i];
            if (target) {
              currentChecked.add(getQueueItemKey(target, i));
            }
          }
          lastAnchorIdx = idx;
          store.patchWorkspace({
            checkedIds: Array.from(currentChecked),
            selectedIds: []
          });
          return;
        }

        if (evt.ctrlKey || evt.metaKey) {
          const nextChecked = new Set(currentChecked);
          for (const key of currentSelected) {
            if (key !== itemKey) {
              nextChecked.add(key);
            }
          }
          if (nextChecked.has(itemKey)) {
            nextChecked.delete(itemKey);
          } else {
            nextChecked.add(itemKey);
          }
          lastAnchorIdx = idx;
          store.patchWorkspace({
            checkedIds: Array.from(nextChecked),
            selectedIds: []
          });
          return;
        }

        if (currentChecked.size > 0) {
          if (currentChecked.has(itemKey)) {
            currentChecked.delete(itemKey);
          } else {
            currentChecked.add(itemKey);
          }
          lastAnchorIdx = idx;
          store.patchWorkspace({
            checkedIds: Array.from(currentChecked),
            selectedIds: []
          });
          return;
        }

        if (currentSelected.size === 1 && currentSelected.has(itemKey)) {
          lastAnchorIdx = -1;
          store.patchWorkspace({ selectedIds: [], checkedIds: [] });
        } else {
          lastAnchorIdx = idx;
          store.patchWorkspace({ selectedIds: [itemKey], checkedIds: [] });
        }
      });

      rowEl.addEventListener('dblclick', (evt) => {
        if (evt.target?.closest?.('[data-row-select], .rc-clip-select-wrap')) {
          return;
        }
        const latestFiltered = getFilteredRecords(store.getState());
        const item = latestFiltered[idx];
        if (!item) {
          return;
        }
        openWorkspacePreviewModal({
          item,
          thumbnailLoader,
          onShowInGallery: (target) => {
            store.patchResults({
              selectedJobId: target.job_id || store.getState().activeJob?.id || null,
              activeTab: 'gallery',
              focusItemId: target.id || null
            });
            router.navigate('results');
          }
        });
      });
    });

    hydrateThumbnailsInDom(filtered);
    syncSelectionUi(state);
    mountPaginationBar(paginationHost, {
      page,
      totalPages,
      totalItems,
      pageSize,
      onPageChange: (nextPage) => {
        store.patchWorkspace({ page: nextPage });
      },
      onPageSizeChange: (nextSize) => {
        store.patchWorkspace({ pageSize: nextSize, page: 1 });
      }
    });
  }

  function renderFooter(state) {
    const summaryEl = container.querySelector('#wsFooterSummary');
    const footerBadgeEl = container.querySelector('#wsFooterBadge');
    const autosavePill = container.querySelector('#wsAutosavePill');
    const actionsHost = container.querySelector('#wsFooterActions');

    const job = state.activeJob;
    const stagedFiles = state.workspace?.stagedFiles || [];
    const outPath = (outputDirEl?.value || state.settings?.output_dir || job?.output_dir || '').trim();
    const modelSelected = Boolean(
      (draft.model || draft.selected_model_by_provider?.[activeProvider] || '').trim()
    );
    const jobStatus = String(job?.status || '').toLowerCase();
    const isStopping = jobStatus === 'stopping';
    const isRunning = job && isActiveJobStatus(jobStatus) && !isStopping;

    if (summaryEl) {
      if (job) {
        const total = Number(job.total_items ?? (state.activeItems || []).length ?? 0);
        const done =
          Number(job.completed_items ?? 0) +
          Number(job.failed_items ?? 0) +
          Number(job.skipped_items ?? 0) +
          Number(job.cancelled_items ?? 0);
        const running =
          isRunning || isStopping
            ? (state.activeItems || []).filter(
                (it) => String(it?.status || '').toLowerCase() === 'running'
              ).length
            : 0;
        const displayed =
          isRunning || isStopping ? Math.min(total, done + running) : Math.min(total, done);
        summaryEl.textContent = `Job #${job.id} (${displayed}/${total})`;
      } else {
        summaryEl.textContent = `${stagedFiles.length} item(s) ready`;
      }
    }

    if (footerBadgeEl) {
      const stateCls =
        state.bridgeStatus === 'offline' || state.bridgeStatus === 'error'
          ? 'is-error'
          : isRunning
            ? 'is-running'
            : isStopping || state.bridgeStatus !== 'connected'
              ? 'is-warn'
              : 'is-ready';
      footerBadgeEl.className = `hud-stats-badge ${stateCls}`;
      footerBadgeEl.title = state.bridgeMessage || 'Local FastAPI bridge';
    }

    if (autosavePill) {
      const asStatus = state.autosaveStatus || 'idle';
      autosavePill.dataset.state = asStatus;
      autosavePill.hidden = asStatus === 'idle';
      autosavePill.textContent =
        asStatus === 'saving'
          ? 'Saving...'
          : asStatus === 'saved'
            ? 'Saved'
            : asStatus === 'error'
              ? 'Save Error'
              : '';
    }

    if (!actionsHost) {
      return;
    }

    const autoCsvEnabled = Boolean(draft.auto_export_csv ?? state.settings?.auto_export_csv ?? true);
    const selectedCsvPlatforms = Array.isArray(draft.csv_export_platforms)
      ? draft.csv_export_platforms
      : (state.settings?.csv_export_platforms || []);
    const missingAutoCsvPlatforms = autoCsvEnabled && selectedCsvPlatforms.length === 0;
    const editorialEnabled = Boolean(draft.editorial_content);
    const editorialLocationVal = (editorialLocationEl ? editorialLocationEl.value : draft.editorial_location || '').trim();
    const editorialDateVal = (editorialDateEl ? editorialDateEl.value : draft.editorial_date || '').trim();
    const missingEditorialMeta = editorialEnabled && (!editorialLocationVal || !editorialDateVal);
    const isPostRun = job && isTerminalJobStatus(jobStatus);
    const { failedCount, cancelledCount, retryableCount } = isPostRun
      ? getPostRunRetryCounts(job, state.activeItems || [])
      : { failedCount: 0, cancelledCount: 0, retryableCount: 0 };
    const canRetryFailed =
      retryableCount > 0 &&
      !retryingFailed &&
      modelSelected &&
      !missingAutoCsvPlatforms &&
      !missingEditorialMeta &&
      state.bridgeStatus === 'connected';
    const retryLabel = retryingFailed
      ? 'Retrying...'
      : failedCount > 0
        ? `Retry Failed (${retryableCount})`
        : `Retry Cancelled (${cancelledCount})`;
    const retryTooltip = missingAutoCsvPlatforms
      ? 'Select at least one CSV export platform or turn off Auto-Export CSV on Finish'
      : missingEditorialMeta
        ? 'Enter City, State / Country and Editorial Date or turn off Editorial Content'
        : !modelSelected
          ? 'Select a vision model first'
          : state.bridgeStatus !== 'connected'
            ? 'Local backend offline'
            : 'Retry failed or cancelled items without re-running completed assets';
    const canStart =
      stagedFiles.length > 0 &&
      Boolean(outPath) &&
      modelSelected &&
      !missingAutoCsvPlatforms &&
      !missingEditorialMeta &&
      state.bridgeStatus === 'connected';

    const startTooltip = missingAutoCsvPlatforms
      ? 'Select at least one CSV export platform or turn off Auto-Export CSV on Finish'
      : missingEditorialMeta
        ? 'Enter City, State / Country and Editorial Date or turn off Editorial Content'
        : stagedFiles.length === 0
          ? 'Add at least one media file first'
          : !outPath
            ? 'Select an output folder first'
            : !modelSelected
              ? 'Select a vision model first'
              : 'Start batch generation';

    const footerPhaseKey = isStopping
      ? `stopping:${job?.id}`
      : isRunning
        ? `running:${job?.id}`
        : isPostRun
          ? `postrun:${job?.id}:${failedCount}:${cancelledCount}:${canRetryFailed ? '1' : '0'}:${retryingFailed ? '1' : '0'}:${retryTooltip}`
          : `idle:${canStart ? '1' : '0'}:${missingAutoCsvPlatforms ? 'noplat' : 'ok'}:${missingEditorialMeta ? 'noedit' : 'ok'}:${startTooltip}`;
    if (footerPhaseKey === lastFooterRenderKey) {
      return;
    }
    lastFooterRenderKey = footerPhaseKey;
    stopDonationTicker?.();
    stopDonationTicker = null;

    if (isStopping) {
      actionsHost.innerHTML = `
        <button type="button" class="btn btn--warning btn--sm" id="wsStoppingBtn" disabled>
          ${renderIcon('square')}<span>Stopping...</span>
        </button>
        <button type="button" class="btn btn--danger btn--sm" id="wsForceStopBtn">
          ${renderIcon('xCircle')}<span>Force Stop</span>
        </button>
      `;
      actionsHost.querySelector('#wsForceStopBtn')?.addEventListener('click', () => {
        void handleStopJob('force');
      });
      return;
    }

    if (isRunning) {
      actionsHost.innerHTML = `
        <button type="button" class="btn btn--sm btn--donation" id="wsDonationBtn"></button>
        <button type="button" class="btn btn--warning btn--sm" id="wsStopBtn">
          ${renderIcon('square')}<span>Stop</span>
        </button>
      `;
      const donationBtn = actionsHost.querySelector('#wsDonationBtn');
      if (donationBtn) {
        stopDonationTicker = mountRotatingDonationButton(donationBtn, { intervalMs: 3500 });
      }
      actionsHost.querySelector('#wsStopBtn')?.addEventListener('click', () => {
        void handleStopJob('graceful');
      });
      return;
    }

    if (isPostRun) {
      actionsHost.innerHTML = `
        <button type="button" class="btn btn--sm" id="wsClearBtn">
          ${renderIcon('trash')}<span>Clear</span>
        </button>
        <button type="button" class="btn btn--sm" id="wsResetBtn">
          ${renderIcon('rotateCcw')}<span>Reset</span>
        </button>
        ${
          retryableCount > 0
            ? `<button type="button" class="btn btn--teal btn--sm" id="wsRetryFailedBtn" title="${escapeHtml(retryTooltip)}" ${canRetryFailed ? '' : 'disabled'}>
                ${renderIcon('refresh')}<span>${escapeHtml(retryLabel)}</span>
              </button>`
            : ''
        }
      `;
      actionsHost.querySelector('#wsClearBtn')?.addEventListener('click', () => {
        stageErrorMsg = '';
        lastAnchorIdx = -1;
        store.clearWorkspaceQueue();
      });
      actionsHost.querySelector('#wsResetBtn')?.addEventListener('click', () => {
        stageErrorMsg = '';
        lastAnchorIdx = -1;
        store.resetWorkspaceQueueToReady();
      });
      actionsHost.querySelector('#wsRetryFailedBtn')?.addEventListener('click', () => {
        void handleRetryFailed();
      });
      return;
    }

    actionsHost.innerHTML = `
      <button type="button" class="rj-btn-glow btn--sm" id="wsStartBtn" title="${escapeHtml(startTooltip)}" ${canStart ? '' : 'disabled'}>
        ${renderIcon('play')}<span>Start</span>
      </button>
    `;
    actionsHost.querySelector('#wsStartBtn')?.addEventListener('click', () => {
      void handleStartBatch();
    });
  }

  async function inspectAndStageSources(newSourcePaths, { append = false } = {}) {
    stageErrorMsg = '';
    const existingSources = append ? store.getState().workspace?.sourcePaths || [] : [];
    const mergedSources = Array.from(
      new Set([...existingSources, ...newSourcePaths].map((p) => String(p || '').trim()).filter(Boolean))
    );
    if (mergedSources.length === 0) {
      lastAnchorIdx = -1;
      store.patchWorkspace({
        sourcePaths: [],
        stagedFiles: [],
        inspection: null,
        page: 1,
        selectedIds: [],
        checkedIds: []
      });
      return;
    }
    const outputDir = (outputDirEl?.value || store.getState().settings?.output_dir || '').trim();
    try {
      const res = await api.inspectSources({
        source_paths: mergedSources,
        output_dir: outputDir,
        recursive: false
      });
      const files = (res?.files || []).map((f) => ({ ...f, source_path: f.path, status: 'ready' }));
      const nextKeys = new Set(files.map((f, i) => getQueueItemKey(f, i)));
      const ws = store.getState().workspace || {};
      const nextSelected = append ? (ws.selectedIds || []).filter((k) => nextKeys.has(k)) : [];
      const nextChecked = append ? (ws.checkedIds || []).filter((k) => nextKeys.has(k)) : [];
      if (!append) {
        lastAnchorIdx = -1;
      }
      store.patchWorkspace({
        sourcePaths: mergedSources,
        stagedFiles: files,
        inspection: res,
        ...(append ? {} : { page: 1 }),
        selectedIds: nextSelected,
        checkedIds: nextChecked
      });
    } catch (err) {
      stageErrorMsg = err?.detail || err?.message || 'Failed to inspect selected files/folders';
      showToast(stageErrorMsg, 'error');
      renderPreflightBanners(store.getState());
    }
  }

  async function handlePickFiles() {
    if (store.getState().activeJob) {
      return;
    }
    const rjMeta = globalThis.window?.rjMeta;
    let picked = [];
    if (typeof rjMeta?.selectFiles === 'function') {
      picked = (await rjMeta.selectFiles([...MEDIA_EXTENSIONS])) || [];
    } else if (typeof rjMeta?.selectFile === 'function') {
      const single = await rjMeta.selectFile([...MEDIA_EXTENSIONS]);
      if (single) {
        picked = [single];
      }
    }
    if (picked.length > 0) {
      await inspectAndStageSources(picked, { append: true });
    }
  }

  async function handlePickFolders() {
    if (store.getState().activeJob) {
      return;
    }
    const rjMeta = globalThis.window?.rjMeta;
    let picked = [];
    if (typeof rjMeta?.selectFolders === 'function') {
      picked = (await rjMeta.selectFolders()) || [];
    } else if (typeof rjMeta?.selectFolder === 'function') {
      const single = await rjMeta.selectFolder();
      if (single) {
        picked = [single];
      }
    }
    if (picked.length > 0) {
      await inspectAndStageSources(picked, { append: true });
    }
  }

  function confirmDestructiveRun({
    actionLabel = 'Start & Delete Originals',
    itemCount = 0
  } = {}) {
    const skipConfirm = Boolean(
      draft.skip_move_originals_confirm ?? store.getState().settings?.skip_move_originals_confirm
    );
    if (skipConfirm) {
      return Promise.resolve(true);
    }
    const countLabel =
      itemCount > 0 ? `${itemCount} file(s)` : 'verified exported files in this batch';
    return new Promise((resolve) => {
      let settled = false;
      const finish = (accepted) => {
        if (settled) {
          return;
        }
        settled = true;
        resolve(accepted);
      };
      const handle = openConfirmDialog({
        title: 'Confirm Destructive Source Deletion',
        message: `Move / Delete Source Originals is enabled. Original source media for ${countLabel} will be permanently deleted after copy, EXIF embedding, database saving, and verified CSV export succeed.`,
        detailsHtml: `
          <div class="rc-inline-note rc-inline-note--warning">
            ${renderIcon('alertTriangle')}
            <span>You can turn this off under Pipeline &amp; Concurrency. Source deletion is skipped if Force Stop is triggered.</span>
          </div>
        `,
        dontShowAgainLabel: "Don't show this dialog again",
        tone: 'danger',
        iconName: 'alertTriangle',
        confirmLabel: actionLabel,
        confirmVariant: 'danger',
        cancelLabel: 'Cancel',
        onConfirm: (dontShowAgain) => {
          if (dontShowAgain && !disposed) {
            draft.skip_move_originals_confirm = true;
            void persistSettingPatch({ skip_move_originals_confirm: true });
          }
          finish(true);
        },
        onCancel: () => finish(false)
      });
      if (!handle) {
        finish(false);
      }
    });
  }

  function buildBatchSettingsOverride(outputDir) {
    const editorialEnabled = switches.editorial_content.getChecked();
    const editorialLocationVal = editorialLocationEl?.value?.trim() || '';
    const editorialDateVal = editorialDateEl?.value?.trim() || '';
    const selectedPriority = priorityControl.getValue() || 'Detailed';
    const titleMinWords = steppers.title_min_words.getValue();
    const titleMaxChars = steppers.title_max_chars.getValue();
    const descMinWords = steppers.desc_min_words.getValue();
    const descMaxChars = steppers.desc_max_chars.getValue();
    return {
      provider: activeProvider,
      model: draft.model || draft.selected_model_by_provider?.[activeProvider] || '',
      custom_base_url: draft.custom_base_url || '',
      output_dir: outputDir,
      auto_export_csv: Boolean(draft.auto_export_csv),
      csv_export_platforms: [...(draft.csv_export_platforms || [])],
      workers: steppers.workers.getValue(),
      delay: steppers.delay.getValue(),
      embedding: switches.embedding.getChecked() ? 'Enable' : 'Disable',
      embed_png_xmp: switches.embed_png_xmp.getChecked(),
      auto_kategori: switches.auto_kategori.getChecked(),
      auto_foldering: switches.auto_foldering.getChecked(),
      auto_retry: switches.auto_retry.getChecked(),
      rename: switches.rename.getChecked(),
      move_processed_originals: switches.move_processed_originals.getChecked(),
      auto_detect_mature_nudity: switches.auto_detect_mature_nudity.getChecked(),
      editorial_content: editorialEnabled,
      editorial_location: editorialLocationVal,
      editorial_date: editorialDateVal,
      priority: selectedPriority,
      keyword_count: steppers.keyword_count.getValue(),
      hint: '',
      inject_keywords: injectKwInputEl?.value?.trim() || '',
      custom_instruction: customInstrEl?.value?.trim() || '',
      title_min_words: titleMinWords,
      title_max_chars: titleMaxChars,
      desc_min_words: descMinWords,
      desc_max_chars: descMaxChars,
      ...(selectedPriority === 'Custom'
        ? {
            custom_title_min: titleMinWords,
            custom_title_max: titleMaxChars,
            custom_desc_min: descMinWords,
            custom_desc_max: descMaxChars
          }
        : {})
    };
  }

  function getPostRunRetryCounts(job, activeItems = []) {
    const failedFromItems = activeItems.filter(
      (it) => String(it?.status || '').toLowerCase() === 'failed'
    ).length;
    const cancelledFromItems = activeItems.filter(
      (it) => String(it?.status || '').toLowerCase() === 'cancelled'
    ).length;
    const failedCount = Math.max(Number(job?.failed_items ?? 0) || 0, failedFromItems);
    const cancelledCount = Math.max(Number(job?.cancelled_items ?? 0) || 0, cancelledFromItems);
    return {
      failedCount,
      cancelledCount,
      retryableCount: failedCount + cancelledCount
    };
  }

  function validateInspectorRunPreflight(state) {
    const autoCsvEnabled = Boolean(draft.auto_export_csv ?? state.settings?.auto_export_csv ?? true);
    const activeCsvPlatforms = Array.isArray(draft.csv_export_platforms)
      ? draft.csv_export_platforms
      : (state.settings?.csv_export_platforms || []);
    if (autoCsvEnabled && activeCsvPlatforms.length === 0) {
      stageErrorMsg = 'Select at least one export platform or turn off Auto-Export CSV on Finish.';
      renderPreflightBanners(state);
      return false;
    }
    const editorialEnabled = switches.editorial_content.getChecked();
    const editorialLocationVal = editorialLocationEl?.value?.trim() || '';
    const editorialDateVal = editorialDateEl?.value?.trim() || '';
    if (editorialEnabled && (!editorialLocationVal || !editorialDateVal)) {
      stageErrorMsg = 'Editorial Content requires both City, State / Country and Editorial Date.';
      renderPreflightBanners(state);
      return false;
    }
    const meta = findProviderMeta(activeProvider);
    const isCustom = Boolean(meta?.is_custom || activeProvider.toLowerCase() === 'custom');
    if (isCustom) {
      const check = validateCustomBaseUrlClient(customUrlInput?.value || draft.custom_base_url);
      if (!check.valid) {
        setAiBanner({ tone: 'danger', message: check.error });
        showToast(check.error, 'error');
        return false;
      }
    }
    return true;
  }

  async function handleStartBatch() {
    if (disposed || startingBatch) {
      return;
    }
    stageErrorMsg = '';
    const state = store.getState();
    const stagedFiles = state.workspace?.stagedFiles || [];
    if (stagedFiles.length === 0) {
      stageErrorMsg = 'Add at least one image, vector, or video file before starting.';
      renderPreflightBanners(state);
      return;
    }
    const outputDir = (outputDirEl?.value || state.settings?.output_dir || '').trim();
    if (!outputDir) {
      stageErrorMsg = 'Select an output destination folder in the Output Setting section.';
      renderPreflightBanners(state);
      return;
    }
    if (!validateInspectorRunPreflight(state)) {
      return;
    }

    startingBatch = true;
    syncInspectorLockState(store.getState());
    try {
      if (switches.move_processed_originals.getChecked()) {
        const confirmed = await confirmDestructiveRun({
          actionLabel: 'Start & Delete Originals',
          itemCount: stagedFiles.length
        });
        if (!confirmed || disposed) {
          return;
        }
      }

      flushActiveProviderIntoDraft();
      await autosave?.flush?.();
      if (disposed) {
        return;
      }

      const filePaths = stagedFiles.map((f) => f.source_path || f.path).filter(Boolean);
      const sourcePaths = filePaths.length > 0 ? filePaths : state.workspace?.sourcePaths || [];
      const override = buildBatchSettingsOverride(outputDir);

      const created = await api.createJob({
        source_paths: sourcePaths,
        output_dir: outputDir,
        recursive: false,
        auto_start: true,
        settings_override: override
      });
      if (disposed) {
        return;
      }
      store.patch({ circuitBreaker: null, lastCsvExport: null });
      store.setActiveJob(created.job, created.items || []);
      if (created.job?.id) {
        store.patchResults({ selectedJobId: created.job.id });
        const existingJobs = store.getState().jobs || [];
        store.patch({
          jobs: [created.job, ...existingJobs.filter((j) => j.id !== created.job.id)]
        });
      }
      showToast(`Started batch #${created.job?.id ?? ''}`, 'success');
    } catch (err) {
      if (disposed) {
        return;
      }
      stageErrorMsg = err?.detail || err?.message || 'Unable to start batch job';
      renderPreflightBanners(store.getState());
      showToast(stageErrorMsg, 'error');
    } finally {
      startingBatch = false;
      if (!disposed) {
        syncInspectorLockState(store.getState());
      }
    }
  }

  async function handleRetryFailed() {
    if (disposed || retryingFailed) {
      return;
    }
    stageErrorMsg = '';
    const state = store.getState();
    const job = state.activeJob;
    if (!job?.id) {
      return;
    }
    const { cancelledCount, retryableCount } = getPostRunRetryCounts(job, state.activeItems || []);
    if (retryableCount <= 0) {
      return;
    }
    const modelSelected = Boolean(
      (draft.model || draft.selected_model_by_provider?.[activeProvider] || '').trim()
    );
    if (!modelSelected) {
      stageErrorMsg = 'Select a vision model in AI Engine before retrying.';
      renderPreflightBanners(state);
      return;
    }
    if (!validateInspectorRunPreflight(state)) {
      return;
    }

    retryingFailed = true;
    syncInspectorLockState(store.getState());
    renderFooter(store.getState());
    try {
      if (switches.move_processed_originals.getChecked()) {
        const confirmed = await confirmDestructiveRun({
          actionLabel: 'Retry & Delete Originals',
          itemCount: retryableCount
        });
        if (!confirmed || disposed) {
          return;
        }
      }

      flushActiveProviderIntoDraft();
      await autosave?.flush?.();
      if (disposed) {
        return;
      }

      const outputDir = (
        outputDirEl?.value ||
        state.settings?.output_dir ||
        job?.output_dir ||
        ''
      ).trim();
      const override = buildBatchSettingsOverride(outputDir);
      const includeCancelled = cancelledCount > 0;
      const updatedJob = await api.retryFailed(job.id, {
        include_cancelled: includeCancelled,
        auto_start: true,
        settings_override: override
      });
      if (disposed) {
        return;
      }

      const retryStatuses = includeCancelled
        ? new Set(['failed', 'cancelled'])
        : new Set(['failed']);
      let nextItems = (store.getState().activeItems || []).map((it) =>
        retryStatuses.has(String(it?.status || '').toLowerCase())
          ? { ...it, status: 'pending', error_code: '', error_message: '', pipeline_step: null }
          : it
      );
      if (typeof api.listJobItems === 'function') {
        const freshItemsRes = await api
          .listJobItems(job.id, { limit: 5000, offset: 0 })
          .catch(() => null);
        if (disposed) {
          return;
        }
        if (Array.isArray(freshItemsRes?.items) && freshItemsRes.items.length > 0) {
          nextItems = freshItemsRes.items;
        }
      }

      lastJobSnapshotKey = '';
      store.patch({ circuitBreaker: null, lastCsvExport: null, lastJobFinished: null });
      store.setActiveJob(updatedJob, nextItems);
      const existingJobs = store.getState().jobs || [];
      store.patch({
        jobs: [updatedJob, ...existingJobs.filter((j) => Number(j.id) !== Number(updatedJob.id))]
      });
      showToast(`Retrying ${retryableCount} item(s) in batch #${job.id}`, 'success');
    } catch (err) {
      if (disposed) {
        return;
      }
      stageErrorMsg = err?.detail || err?.message || 'Unable to retry failed items';
      renderPreflightBanners(store.getState());
      showToast(stageErrorMsg, 'error');
    } finally {
      retryingFailed = false;
      if (!disposed) {
        syncInspectorLockState(store.getState());
        renderFooter(store.getState());
      }
    }
  }

  async function handleStopJob(mode) {
    const job = store.getState().activeJob;
    if (!job?.id) {
      return;
    }
    try {
      const updated = await api.stopJob(job.id, mode);
      store.setActiveJob({ ...job, ...updated });
      showToast(mode === 'force' ? 'Force Stop requested' : 'Graceful Stop requested', 'warning');
    } catch (err) {
      showToast(err?.detail || err?.message || 'Failed to stop job', 'error');
    }
  }

  function closeAddPopover() {
    if (addPopover) {
      addPopover.hidden = true;
    }
    addMenuBtn?.setAttribute('aria-expanded', 'false');
  }

  addMenuBtn?.addEventListener('click', () => {
    if (store.getState().activeJob || !addPopover) {
      closeAddPopover();
      return;
    }
    const willOpen = Boolean(addPopover.hidden);
    if (willOpen) {
      CustomSelect.closeAll();
      addPopover.hidden = false;
      addMenuBtn.setAttribute('aria-expanded', 'true');
    } else {
      closeAddPopover();
    }
  });

  const onDocClickAddMenu = (evt) => {
    if (addPopover && !addPopover.hidden && !addMenuWrap?.contains(evt.target)) {
      closeAddPopover();
    }
  };
  const onDocKeyDownAddMenu = (evt) => {
    if (evt.key === 'Escape' && addPopover && !addPopover.hidden) {
      evt.preventDefault();
      closeAddPopover();
      addMenuBtn?.focus?.();
    }
  };
  document.addEventListener('click', onDocClickAddMenu);
  document.addEventListener('keydown', onDocKeyDownAddMenu);
  cleanupFns.push(() => {
    document.removeEventListener('click', onDocClickAddMenu);
    document.removeEventListener('keydown', onDocKeyDownAddMenu);
  });

  container.querySelector('#wsAddFilesBtn')?.addEventListener('click', () => {
    closeAddPopover();
    void handlePickFiles();
  });
  container.querySelector('#wsAddFolderBtn')?.addEventListener('click', () => {
    closeAddPopover();
    void handlePickFolders();
  });

  searchInputEl?.addEventListener('input', () => {
    store.patchWorkspace({ search: searchInputEl.value, page: 1 });
  });

  container.querySelector('#wsViewListBtn')?.addEventListener('click', () => {
    store.patchWorkspace({ viewMode: 'list' });
  });
  container.querySelector('#wsViewGridBtn')?.addEventListener('click', () => {
    store.patchWorkspace({ viewMode: 'grid' });
  });

  container.querySelector('#wsSelectAllBtn')?.addEventListener('click', () => {
    const state = store.getState();
    const filtered = getFilteredRecords(state);
    const filteredKeys = filtered.map((it, idx) => getQueueItemKey(it, idx));
    const checkedSet = new Set(state.workspace?.checkedIds || []);
    const allChecked =
      filteredKeys.length > 0 && filteredKeys.every((key) => checkedSet.has(key));
    lastAnchorIdx = -1;
    store.patchWorkspace({
      checkedIds: allChecked ? [] : filteredKeys,
      selectedIds: []
    });
  });
  container.querySelector('#wsClearSelectionBtn')?.addEventListener('click', () => {
    lastAnchorIdx = -1;
    store.patchWorkspace({ selectedIds: [], checkedIds: [] });
  });
  container.querySelector('#wsRemoveSelectedBtn')?.addEventListener('click', () => {
    const state = store.getState();
    if (state.activeJob) {
      return;
    }
    const checkedSet = new Set(state.workspace?.checkedIds || []);
    if (checkedSet.size === 0) {
      return;
    }
    const remainingFiles = (state.workspace?.stagedFiles || []).filter(
      (it, idx) => !checkedSet.has(getQueueItemKey(it, idx))
    );
    const remainingPaths = remainingFiles.map((f) => f.source_path || f.path).filter(Boolean);
    lastAnchorIdx = -1;
    store.patchWorkspace({
      sourcePaths: remainingPaths,
      stagedFiles: remainingFiles,
      inspection: remainingFiles.length === 0 ? null : state.workspace?.inspection,
      selectedIds: [],
      checkedIds: []
    });
  });

  if (leftDropArea) {
    leftDropArea.addEventListener('dragover', (evt) => {
      evt.preventDefault();
      if (!store.getState().activeJob) {
        leftDropArea.classList.add('is-dragover');
      }
    });
    leftDropArea.addEventListener('dragleave', (evt) => {
      if (evt.target === leftDropArea) {
        leftDropArea.classList.remove('is-dragover');
      }
    });
    leftDropArea.addEventListener('drop', (evt) => {
      evt.preventDefault();
      leftDropArea.classList.remove('is-dragover');
      if (store.getState().activeJob) {
        showToast('Clear or reset the completed batch before adding new files', 'warning');
        return;
      }
      const droppedFiles = Array.from(evt.dataTransfer?.files || []);
      const rjMeta = globalThis.window?.rjMeta;
      const paths = droppedFiles
        .map((file) => {
          if (typeof rjMeta?.getPathForFile === 'function') {
            return rjMeta.getPathForFile(file);
          }
          return file?.path || '';
        })
        .map((p) => String(p || '').trim())
        .filter(Boolean);
      if (paths.length > 0) {
        void inspectAndStageSources(paths, { append: true });
      }
    });
  }

  async function handleRemoveInvalidKeys() {
    const invalidIndices = new Set(
      verifyResults
        .filter((r) => !r.valid && Number.isInteger(r.index))
        .map((r) => r.index)
    );
    if (invalidIndices.size === 0) {
      return;
    }

    const targetProvider = activeProvider;
    const { keys: parsedCurrent } = resolveApiKeysFromInput(targetProvider, apiKeysInput?.value || '');
    let baseKeys =
      parsedCurrent.length > 0
        ? parsedCurrent
        : [...(draft.api_keys_by_provider?.[targetProvider] || [])];
    const hadMaskedPlaceholders = baseKeys.some(isMaskedKeyPlaceholder);

    if (hadMaskedPlaceholders && typeof api?.revealProviderKeys === 'function') {
      try {
        const revealed = await api.revealProviderKeys(targetProvider);
        if (disposed || activeProvider !== targetProvider) {
          return;
        }
        if (Array.isArray(revealed?.api_keys) && revealed.api_keys.length === baseKeys.length) {
          baseKeys = revealed.api_keys;
        }
      } catch (err) {
        if (!disposed) {
          showToast(err?.detail || err?.message || 'Failed to resolve keys for removal', 'error');
        }
        return;
      }
    }

    const survivingKeys = baseKeys.filter((_, idx) => !invalidIndices.has(idx));
    const removedCount = baseKeys.length - survivingKeys.length;
    if (removedCount <= 0) {
      return;
    }

    const survivingLengths = survivingKeys.map((k, idx) =>
      !isMaskedKeyPlaceholder(k) && !containsBulletMaskChar(k)
        ? k.length
        : (getKnownKeyLengths(targetProvider)[idx] || 36)
    );
    keyLengthsByProvider[targetProvider] = survivingLengths;
    if (survivingKeys.length === 0 || isPlaintextKeyList(survivingKeys)) {
      realKeysByProvider[targetProvider] = [...survivingKeys];
    }
    delete keysLockedByProvider[targetProvider];
    keysDirtyByProvider[targetProvider] = false;

    draft.api_keys_by_provider = {
      ...(draft.api_keys_by_provider || {}),
      [targetProvider]: [...survivingKeys]
    };
    if (apiKeysInput) {
      apiKeysInput.placeholder = DEFAULT_API_KEYS_PLACEHOLDER;
      apiKeysInput.value = survivingKeys.join('\n');
      applyKeyMaskStyle();
    }
    updateApiKeysLabel(survivingKeys);

    let nextIdx = 0;
    verifyResults = verifyResults
      .filter((r) => !invalidIndices.has(r.index))
      .map((r) => ({ ...r, index: nextIdx++ }));
    if (verifyResults.length === 0) {
      verifyDetailsOpen = false;
    }
    renderAiBannerAndVerify();

    await persistSettingPatch(
      { api_keys_by_provider: draft.api_keys_by_provider },
      { immediate: true, refreshProviders: true }
    );
    showToast(`Removed ${removedCount} invalid key(s)`, 'success');
  }

  customUrlInput?.addEventListener('input', () => {
    const meta = findProviderMeta(activeProvider);
    if (meta?.is_custom || activeProvider.toLowerCase() === 'custom') {
      draft.custom_base_url = customUrlInput.value.trim();
      const check = validateCustomBaseUrlClient(draft.custom_base_url);
      if (!check.valid) {
        setAiBanner({ tone: 'danger', message: check.error });
        return;
      }
      setAiBanner(null);
      void persistSettingPatch({ custom_base_url: draft.custom_base_url });
    }
  });

  apiKeysInput?.addEventListener('input', () => {
    keysEditedDuringHydration[activeProvider] = true;
    const existingKeys = Array.isArray(draft.api_keys_by_provider?.[activeProvider])
      ? draft.api_keys_by_provider[activeProvider]
      : [];
    const { keys: parsed, hadBulletChars } = resolveApiKeysFromInput(
      activeProvider,
      apiKeysInput.value
    );
    if (hadBulletChars) {
      setAiBanner({
        tone: 'warning',
        message: 'API keys cannot contain bullet mask characters. Enter or paste valid API keys.'
      });
      if (parsed.length === 0 && existingKeys.length > 0) {
        return;
      }
    }
    if (parsed.length === 0 || isPlaintextKeyList(parsed)) {
      realKeysByProvider[activeProvider] = [...parsed];
    }
    delete keysLockedByProvider[activeProvider];
    keysDirtyByProvider[activeProvider] = true;
    apiKeysInput.placeholder = DEFAULT_API_KEYS_PLACEHOLDER;
    draft.api_keys_by_provider = {
      ...(draft.api_keys_by_provider || {}),
      [activeProvider]: parsed
    };
    updateApiKeysLabel(parsed);
    if (parsed.length === 0 && verifyResults.length > 0) {
      verifyResults = [];
      verifyDetailsOpen = false;
      renderAiBannerAndVerify();
    }
    void persistSettingPatch(
      { api_keys_by_provider: draft.api_keys_by_provider },
      { refreshProviders: true }
    );
  });

  clearKeysBtn?.addEventListener('click', () => {
    if (disposed || isBatchActiveForInspector(store.getState())) {
      return;
    }
    keysEditedDuringHydration[activeProvider] = true;
    if (apiKeysInput) {
      apiKeysInput.value = '';
      apiKeysInput.placeholder = DEFAULT_API_KEYS_PLACEHOLDER;
    }
    realKeysByProvider[activeProvider] = [];
    delete keysLockedByProvider[activeProvider];
    keysDirtyByProvider[activeProvider] = true;
    keyLengthsByProvider[activeProvider] = [];
    draft.api_keys_by_provider = {
      ...(draft.api_keys_by_provider || {}),
      [activeProvider]: []
    };
    updateApiKeysLabel([], activeProvider);
    verifyResults = [];
    verifyDetailsOpen = false;
    setAiBanner(null);
    void persistSettingPatch(
      { api_keys_by_provider: draft.api_keys_by_provider },
      { refreshProviders: true }
    );
  });

  importKeysBtn?.addEventListener('click', async () => {
    if (disposed || isBatchActiveForInspector(store.getState())) {
      return;
    }
    const filePath = await globalThis.window?.rjMeta?.selectFile?.(['txt']);
    if (!filePath || disposed || isBatchActiveForInspector(store.getState())) {
      return;
    }
    const content = await globalThis.window?.rjMeta?.readTextFile?.(filePath);
    if (disposed || isBatchActiveForInspector(store.getState())) {
      return;
    }
    if (content === null || content === undefined) {
      showToast('Unable to read selected key file', 'error');
      return;
    }
    const parsed = parseApiKeysInput(content).filter((k) => !containsBulletMaskChar(k));
    const importedLengths = parsed.map((k) => k.length);
    keysEditedDuringHydration[activeProvider] = true;
    keyLengthsByProvider[activeProvider] = importedLengths;
    realKeysByProvider[activeProvider] = [...parsed];
    delete keysLockedByProvider[activeProvider];
    keysDirtyByProvider[activeProvider] = true;
    draft.api_keys_by_provider = {
      ...(draft.api_keys_by_provider || {}),
      [activeProvider]: parsed
    };
    if (apiKeysInput) {
      apiKeysInput.placeholder = DEFAULT_API_KEYS_PLACEHOLDER;
      apiKeysInput.value = parsed.join('\n');
      applyKeyMaskStyle();
    }
    updateApiKeysLabel(parsed, activeProvider);
    showToast(`Imported ${parsed.length} key(s)`, 'success');
    void persistSettingPatch(
      { api_keys_by_provider: draft.api_keys_by_provider },
      { refreshProviders: true }
    );
  });

  verifyKeysBtn?.addEventListener('click', async () => {
    if (disposed || verifyKeysBtn.disabled || isBatchActiveForInspector(store.getState())) {
      return;
    }
    flushActiveProviderIntoDraft();
    setAiBanner(null);
    const targetProvider = activeProvider;
    const reqProviderSeq = providerSeq;
    const reqVerifySeq = ++verifySeq;
    const meta = findProviderMeta(targetProvider);
    const isCustom = Boolean(meta?.is_custom || targetProvider.toLowerCase() === 'custom');
    if (isCustom) {
      const check = validateCustomBaseUrlClient(draft.custom_base_url);
      if (!check.valid) {
        setAiBanner({ tone: 'danger', message: check.error });
        showToast(check.error, 'error');
        return;
      }
    }
    const enteredKeys = draft.api_keys_by_provider?.[targetProvider] || [];
    verifyingKeys = true;
    syncInspectorLockState(store.getState());
    try {
      const res = await api.verifyProviderKeys({
        provider: targetProvider,
        base_url: isCustom ? draft.custom_base_url : undefined,
        api_keys: enteredKeys.length > 0 ? enteredKeys : undefined,
        model: modelSelect.getValue() || undefined
      });
      if (
        disposed ||
        reqProviderSeq !== providerSeq ||
        reqVerifySeq !== verifySeq ||
        activeProvider !== targetProvider
      ) {
        return;
      }
      verifyResults = res?.results || [];
      verifyDetailsOpen = false;
      if (verifyResults.length === 0) {
        setAiBanner({ tone: 'warning', message: 'No API keys available to verify for this provider.' });
      } else {
        renderAiBannerAndVerify();
      }
    } catch (err) {
      if (
        disposed ||
        reqProviderSeq !== providerSeq ||
        reqVerifySeq !== verifySeq ||
        activeProvider !== targetProvider
      ) {
        return;
      }
      const msg = err?.detail || err?.message || 'Key verification failed';
      setAiBanner({ tone: 'danger', message: msg });
      showToast(msg, 'error');
    } finally {
      if (reqVerifySeq === verifySeq) {
        verifyingKeys = false;
      }
      if (!disposed) {
        syncInspectorLockState(store.getState());
      }
    }
  });

  modelFilterToggleBtn?.addEventListener('click', () => {
    if (disposed || isBatchActiveForInspector(store.getState())) {
      return;
    }
    showAllModels = !showAllModels;
    const cat = modelCatalogByProvider[activeProvider];
    if (cat) {
      const list = showAllModels ? cat.all : cat.recommended;
      const items = list.map((id) => ({ value: id, label: id }));
      const prevSelected = modelSelect.getValue();
      if (prevSelected && !list.includes(prevSelected)) {
        items.unshift({ value: prevSelected, label: prevSelected, meta: 'selected' });
      }
      modelSelect.setItems(items, false);
      modelSelect.setValue(prevSelected || list[0] || '', true);
      draft.models_by_provider = {
        ...(draft.models_by_provider || {}),
        [activeProvider]: list
      };
      if (modelStatsHint) {
        modelStatsHint.textContent = `Showing ${list.length} of ${cat.totalCount} models`;
      }
    }
    updateModelFilterToggleUi();
  });

  fetchModelsBtn?.addEventListener('click', async () => {
    if (disposed || fetchModelsBtn.disabled || isBatchActiveForInspector(store.getState())) {
      return;
    }
    flushActiveProviderIntoDraft();
    setAiBanner(null);
    const targetProvider = activeProvider;
    const reqProviderSeq = providerSeq;
    const reqFetchSeq = ++fetchModelsSeq;
    const meta = findProviderMeta(targetProvider);
    const isCustom = Boolean(meta?.is_custom || targetProvider.toLowerCase() === 'custom');
    if (isCustom) {
      const check = validateCustomBaseUrlClient(draft.custom_base_url);
      if (!check.valid) {
        setAiBanner({ tone: 'danger', message: check.error });
        showToast(check.error, 'error');
        return;
      }
    }
    const enteredKeys = draft.api_keys_by_provider?.[targetProvider] || [];
    fetchingModels = true;
    fetchModelsBtn.classList.add('is-spinning');
    syncInspectorLockState(store.getState());
    try {
      const res = await api.fetchProviderModels({
        provider: targetProvider,
        base_url: isCustom ? draft.custom_base_url : undefined,
        api_keys: enteredKeys.length > 0 ? enteredKeys : undefined,
        show_all: showAllModels
      });
      if (
        disposed ||
        reqProviderSeq !== providerSeq ||
        reqFetchSeq !== fetchModelsSeq ||
        activeProvider !== targetProvider
      ) {
        return;
      }
      const allList = Array.isArray(res?.models)
        ? res.models
        : Array.isArray(res?.displayed_models)
          ? res.displayed_models
          : [];
      const recList = Array.isArray(res?.recommended_models)
        ? res.recommended_models
        : Array.isArray(res?.displayed_models)
          ? res.displayed_models
          : allList;
      const totalCount = Number.isFinite(Number(res?.total_count))
        ? Number(res.total_count)
        : allList.length;
      const recommendedCount = Number.isFinite(Number(res?.recommended_count))
        ? Number(res.recommended_count)
        : recList.length;

      modelCatalogByProvider[targetProvider] = {
        all: allList,
        recommended: recList,
        totalCount,
        recommendedCount
      };

      const list = showAllModels
        ? allList
        : res?.displayed_models || recList;
      draft.models_by_provider = {
        ...(draft.models_by_provider || {}),
        [targetProvider]: list
      };
      const items = list.map((id) => ({ value: id, label: id }));
      const prevSelected = modelSelect.getValue();
      const nextSelected = list.includes(prevSelected) ? prevSelected : list[0] || '';
      modelSelect.setItems(items, false);
      modelSelect.setValue(nextSelected, true);
      draft.selected_model_by_provider = {
        ...(draft.selected_model_by_provider || {}),
        [targetProvider]: nextSelected
      };
      draft.model = nextSelected;
      if (modelStatsHint) {
        modelStatsHint.textContent = `Showing ${list.length} of ${totalCount} models`;
      }
      updateModelFilterToggleUi();
      setAiBanner(
        { tone: 'success', message: `Loaded ${list.length} model(s) from ${targetProvider}` },
        { autoDismissMs: 3500 }
      );
      void persistSettingPatch({
        models_by_provider: draft.models_by_provider,
        selected_model_by_provider: draft.selected_model_by_provider,
        model: draft.model
      });
      renderFooter(store.getState());
    } catch (err) {
      if (
        disposed ||
        reqProviderSeq !== providerSeq ||
        reqFetchSeq !== fetchModelsSeq ||
        activeProvider !== targetProvider
      ) {
        return;
      }
      const msg = err?.detail || err?.message || 'Failed to fetch models';
      setAiBanner({ tone: 'danger', message: msg });
      showToast(msg, 'error');
    } finally {
      if (reqFetchSeq === fetchModelsSeq) {
        fetchingModels = false;
        fetchModelsBtn.classList.remove('is-spinning');
      }
      if (!disposed) {
        syncInspectorLockState(store.getState());
      }
    }
  });

  outputDirEl?.addEventListener('input', () => {
    draft.output_dir = outputDirEl.value.trim();
    void persistSettingPatch({ output_dir: draft.output_dir });
    renderFooter(store.getState());
  });

  browseOutputBtn?.addEventListener('click', async () => {
    if (disposed || isBatchActiveForInspector(store.getState())) {
      return;
    }
    const picked = await globalThis.window?.rjMeta?.selectFolder?.();
    if (!picked || disposed || isBatchActiveForInspector(store.getState())) {
      return;
    }
    if (outputDirEl) {
      outputDirEl.value = picked;
    }
    draft.output_dir = picked;
    void persistSettingPatch({ output_dir: picked });
    const sources = store.getState().workspace?.sourcePaths || [];
    if (sources.length > 0 && !store.getState().activeJob) {
      void inspectAndStageSources(sources);
    }
    renderFooter(store.getState());
  });

  const openOutputHandler = async () => {
    const target = (outputDirEl?.value || store.getState().activeJob?.output_dir || '').trim();
    if (!target || typeof globalThis.window?.rjMeta?.openPath !== 'function') {
      return;
    }
    try {
      const opened = await globalThis.window.rjMeta.openPath(target);
      if (opened === false) {
        showToast('Unable to open output folder on disk', 'warning');
      }
    } catch {
      showToast('Unable to open output folder on disk', 'warning');
    }
  };
  container.querySelector('#wsOpenOutputBtn')?.addEventListener('click', () => {
    void openOutputHandler();
  });

  injectKwInputEl?.addEventListener('input', () => {
    draft.inject_keywords = injectKwInputEl.value;
    void persistSettingPatch({ inject_keywords: draft.inject_keywords.trim() });
  });
  customInstrEl?.addEventListener('input', () => {
    draft.custom_instruction = customInstrEl.value;
    draft.hint = '';
    void persistSettingPatch({
      custom_instruction: draft.custom_instruction.trim(),
      hint: ''
    });
  });
  const handleEditorialInput = () => {
    draft.editorial_location = editorialLocationEl?.value || '';
    draft.editorial_date = editorialDateEl?.value || '';
    renderFooter(store.getState());
    renderPreflightBanners(store.getState());
    void persistSettingPatch({
      editorial_location: draft.editorial_location.trim(),
      editorial_date: draft.editorial_date.trim()
    });
  };
  editorialLocationEl?.addEventListener('input', handleEditorialInput);
  editorialDateEl?.addEventListener('input', handleEditorialInput);
  editorialDateEl?.addEventListener('change', handleEditorialInput);

  function renderAll(state) {
    if (state.settings !== lastSeenSettingsRef) {
      lastSeenSettingsRef = state.settings;
      if (!autosave?.hasPending?.()) {
        hydrateInspectorFromSettings(state.settings);
      } else {
        draft.csv_export_platforms = Array.isArray(state.settings?.csv_export_platforms)
          ? [...state.settings.csv_export_platforms]
          : draft.csv_export_platforms;
        renderQuickPlatforms();
      }
    }

    const activeJob = state.activeJob;
    if (addMenuBtn) {
      addMenuBtn.disabled = Boolean(activeJob);
    }
    if (activeJob) {
      closeAddPopover();
    }

    const jobKey = activeJob ? `${activeJob.id}:${activeJob.status}` : '';
    if (activeJob && jobKey !== lastJobSnapshotKey) {
      lastJobSnapshotKey = jobKey;
      if (isTerminalJobStatus(activeJob.status) && typeof api?.listJobItems === 'function') {
        void api
          .listJobItems(activeJob.id, { limit: 5000, offset: 0 })
          .then((res) => {
            if (res?.items && store.getState().activeJob?.id === activeJob.id) {
              store.setActiveJob(store.getState().activeJob, res.items);
            }
          })
          .catch(() => {});
      }
    }

    const lockedCount = Number(keysLockedByProvider[activeProvider] || 0);
    if (
      lockedCount > 0 &&
      apiKeysInput &&
      !apiKeysInput.value.trim() &&
      document.activeElement !== apiKeysInput
    ) {
      const lockedDisplay = resolveLockedApiKeysDisplay(state, lockedCount);
      if (apiKeysInput.placeholder !== lockedDisplay.placeholder) {
        apiKeysInput.placeholder = lockedDisplay.placeholder;
      }
      updateApiKeysLabel([], activeProvider);
    }

    providerSelect.setItems(buildProviderOptions(), true);
    syncInspectorLockState(state);
    renderPreflightBanners(state);
    renderCsvCompatNotice(state);
    renderQueueStage(state);
    renderFooter(state);

    const finishedEvt = state.lastJobFinished;
    if (finishedEvt?.job_id) {
      const termStatus = String(finishedEvt.status || '').toLowerCase();
      const popupKey = `${finishedEvt.job_id}:${finishedEvt.finished_at || finishedEvt.timestamp || termStatus}`;
      if (
        ['completed', 'partial_failed', 'failed', 'stopped', 'cancelled'].includes(termStatus) &&
        !store.hasSeenFinishedPopup?.(popupKey)
      ) {
        store.markFinishedPopupSeen?.(popupKey);
        playCompletionSound(termStatus === 'completed' ? 'success' : 'neutral');
        const jobSummary =
          (state.activeJob?.id === finishedEvt.job_id ? state.activeJob : null) ||
          (state.jobs || []).find((j) => Number(j.id) === Number(finishedEvt.job_id)) ||
          finishedEvt;
        openJobFinishedModal({
          job: {
            ...jobSummary,
            id: finishedEvt.job_id,
            status: termStatus,
            completed_items: finishedEvt.completed_items ?? jobSummary?.completed_items ?? 0,
            failed_items: finishedEvt.failed_items ?? jobSummary?.failed_items ?? 0,
            skipped_items: finishedEvt.skipped_items ?? jobSummary?.skipped_items ?? 0,
            cancelled_items: finishedEvt.cancelled_items ?? jobSummary?.cancelled_items ?? 0
          },
          csvExport: state.lastCsvExport,
          onViewResults: () => {
            store.patchResults({
              selectedJobId: Number(finishedEvt.job_id),
              activeTab: 'gallery'
            });
            router.navigate('results');
          }
        });
      }
    }
  }

  hydrateInspectorFromSettings(draft);
  renderAiBannerAndVerify();
  renderAll(store.getState());

  const unsubscribe = store.subscribe(renderAll);
  cleanupFns.push(unsubscribe);

  return () => {
    disposed = true;
    providerSeq += 1;
    verifySeq += 1;
    fetchModelsSeq += 1;
    revealSeq += 1;
    hydrateKeysSeq += 1;
    for (const key of Object.keys(realKeysByProvider)) {
      delete realKeysByProvider[key];
    }
    if (apiKeysInput) {
      apiKeysInput.value = '';
    }
    cleanupFns.forEach((fn) => fn());
  };
}
