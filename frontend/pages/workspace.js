import { renderIcon } from '../components/icons.js';
import { CustomSelect } from '../components/custom_select.js';
import {
  escapeHtml,
  formatByteSize,
  mountSegmentedControl,
  mountStepper,
  mountSwitch
} from '../components/custom_controls.js';
import { openWorkspacePreviewModal } from '../components/workspace_preview_modal.js';
import { showToast } from '../components/toast.js';
import {
  DEFAULT_SETTINGS,
  EXPORT_PLATFORMS,
  MEDIA_EXTENSIONS,
  PRIORITY_PRESETS,
  isActiveJobStatus,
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
    models_by_provider: cloneMap(merged.models_by_provider),
    selected_model_by_provider: { ...(merged.selected_model_by_provider || {}) },
    csv_export_platforms: Array.isArray(merged.csv_export_platforms)
      ? [...merged.csv_export_platforms]
      : EXPORT_PLATFORMS.map((p) => p.id)
  };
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

export function mountWorkspacePage(container, ctx) {
  const { store, api, router, autosave, thumbnailLoader } = ctx;
  const cleanupFns = [];

  const initialState = store.getState();
  let lastSeenSettingsRef = initialState.settings;
  let draft = cloneSettings(initialState.settings);
  let activeProvider = draft.provider || 'Gemini';
  let keysMasked = true;
  let showAllModels = false;
  let verifyResults = [];
  let aiBanner = null;
  let lastClickedIdx = -1;
  let stageErrorMsg = '';
  let lastJobSnapshotKey = '';
  let lastQueueRenderKey = '';
  let lastFooterRenderKey = '';

  const wsInit = initialState.workspace || {};
  let openSections = {
    ai: wsInit.openSections?.ai ?? true,
    output: wsInit.openSections?.output ?? true,
    pipeline: wsInit.openSections?.pipeline ?? false,
    prompt: wsInit.openSections?.prompt ?? false
  };

  container.innerHTML = `
    <div class="page-shell">
      <div class="workspace-layout">
        <div class="workspace-left" id="wsLeftDropArea">
          <div class="studio-toolbar">
            <div class="studio-toolbar-group" style="flex-wrap:wrap;">
              <button type="button" class="btn btn--sm" id="wsAddFilesBtn">
                ${renderIcon('filePlus')}<span>Add Files</span>
              </button>
              <button type="button" class="btn btn--sm" id="wsAddFolderBtn">
                ${renderIcon('folderPlus')}<span>Add Folder</span>
              </button>
              <div id="wsRecursiveHost"></div>
              <div class="rc-studio-selection-bar" id="wsSelectionBar" hidden>
                <span class="toolbar-sep" aria-hidden="true"></span>
                <span class="badge badge--teal tabular-nums" id="wsSelectedCountBadge">0 selected</span>
                <button type="button" class="btn btn--sm btn--ghost" id="wsSelectAllBtn">All</button>
                <button type="button" class="btn btn--sm btn--ghost" id="wsClearSelectionBtn">Clear</button>
                <button type="button" class="btn btn--sm btn--danger" id="wsRemoveSelectedBtn">
                  ${renderIcon('trash')}<span>Remove</span>
                </button>
              </div>
            </div>

            <div class="studio-toolbar-group">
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
            </div>
          </div>

          <div class="studio-stage-body" id="wsStageBody">
            <div id="wsPreflightBannerHost"></div>
            <div id="wsProgressStrip" hidden></div>
            <div id="wsQueueHost" style="flex:1;display:flex;flex-direction:column;"></div>
          </div>
        </div>

        <aside class="workspace-inspector" id="wsInspector">
          <div class="hud-sidebar-scroll">
          <div class="hud-section-box ${openSections.ai ? 'is-open' : ''}" data-section="ai">
            <button type="button" class="hud-section-header" data-toggle-section="ai">
              <div class="hud-section-title-wrap">
                ${renderIcon('cpu')}
                <span class="eyebrow-label">AI Engine</span>
              </div>
              <span class="hud-section-chevron">${renderIcon('chevronRight')}</span>
            </button>
            <div class="hud-section-body">
              <div id="wsAiBannerHost"></div>

              <div class="field-group">
                <span class="field-label">Provider Preset</span>
                <div id="wsProviderSelectHost"></div>
              </div>

              <div class="field-group">
                <label class="field-label" for="wsCustomUrlInput">
                  <span>Endpoint Base URL</span>
                  <span class="field-hint" id="wsEndpointModeHint">Preset</span>
                </label>
                <input
                  type="text"
                  class="input-control"
                  id="wsCustomUrlInput"
                  placeholder="https://api.example.com/v1"
                />
              </div>

              <div class="field-group">
                <div class="field-label">
                  <label for="wsApiKeysInput">API Keys</label>
                  <div style="display:flex;align-items:center;gap:4px;">
                    <button type="button" class="btn btn--sm btn--ghost" id="wsToggleKeysMaskBtn" title="Show or hide keys">
                      ${renderIcon('eye')}
                    </button>
                    <button type="button" class="btn btn--sm" id="wsImportKeysBtn">${renderIcon('upload')}<span>.txt</span></button>
                    <button type="button" class="btn btn--sm" id="wsClearKeysBtn">Clear</button>
                    <button type="button" class="btn btn--sm" id="wsVerifyKeysBtn">${renderIcon('key')}<span>Verify</span></button>
                  </div>
                </div>
                <textarea
                  class="textarea-control mono"
                  id="wsApiKeysInput"
                  rows="2"
                  placeholder="Paste API key(s) one per line or comma-separated..."
                ></textarea>
                <div class="key-verify-list" id="wsVerifyResultsHost"></div>
              </div>

              <div class="field-group">
                <div class="field-label">
                  <span>Vision Model</span>
                  <button type="button" class="btn btn--sm" id="wsFetchModelsBtn">${renderIcon('sparkles')}<span>Fetch</span></button>
                </div>
                <div id="wsModelFilterHost"></div>
                <div id="wsModelSelectHost"></div>
                <span class="field-hint" id="wsModelStatsHint">No models loaded yet. Click Fetch after setting keys.</span>
              </div>
            </div>
          </div>

          <div class="hud-section-box ${openSections.output ? 'is-open' : ''}" data-section="output">
            <button type="button" class="hud-section-header" data-toggle-section="output">
              <div class="hud-section-title-wrap">
                ${renderIcon('folderOpen')}
                <span class="eyebrow-label">Output & Export</span>
              </div>
              <span class="hud-section-chevron">${renderIcon('chevronRight')}</span>
            </button>
            <div class="hud-section-body">
              <div class="field-group">
                <label class="field-label" for="wsOutputDirInput">
                  <span>Output Destination Folder</span>
                  <span class="field-hint">Required</span>
                </label>
                <div class="path-row">
                  <input type="text" class="input-control" id="wsOutputDirInput" placeholder="Select output directory..." />
                  <button type="button" class="btn btn--sm btn--icon" id="wsBrowseOutputBtn" title="Browse output folder">${renderIcon('folder')}</button>
                  <button type="button" class="btn btn--sm btn--icon" id="wsOpenOutputBtn" title="Open output folder">${renderIcon('folderOpen')}</button>
                </div>
              </div>

              <div id="wsAutoExportSwitchHost"></div>

              <div class="field-group" id="wsQuickPlatformsWrap">
                <div class="field-label">
                  <span>Synced CSV Platforms</span>
                  <span class="tabular-nums" id="wsQuickPlatformsCount">6/6</span>
                </div>
                <div class="platform-quick-grid" id="wsQuickPlatformsHost"></div>
              </div>
            </div>
          </div>

          <div class="hud-section-box ${openSections.pipeline ? 'is-open' : ''}" data-section="pipeline">
            <button type="button" class="hud-section-header" data-toggle-section="pipeline">
              <div class="hud-section-title-wrap">
                ${renderIcon('sliders')}
                <span class="eyebrow-label">Pipeline & Concurrency</span>
              </div>
              <span class="hud-section-chevron">${renderIcon('chevronRight')}</span>
            </button>
            <div class="hud-section-body">
              <div class="settings-two-col">
                <div class="field-group">
                  <span class="field-label">Workers (1-32)</span>
                  <div id="wsWorkersHost"></div>
                </div>
                <div class="field-group">
                  <span class="field-label">Delay (s)</span>
                  <div id="wsDelayHost"></div>
                </div>
              </div>
              <div id="wsPipelineSwitchesHost" style="display:flex;flex-direction:column;gap:4px;"></div>
              <div class="banner banner--warning" id="wsMoveOriginalsWarning" hidden>
                ${renderIcon('alertTriangle')}
                <span>Opt-in destructive cleanup enabled: originals are removed only after copy, EXIF, DB, and CSV verification succeed.</span>
              </div>
            </div>
          </div>

          <div class="hud-section-box ${openSections.prompt ? 'is-open' : ''}" data-section="prompt">
            <button type="button" class="hud-section-header" data-toggle-section="prompt">
              <div class="hud-section-title-wrap">
                ${renderIcon('sparkles')}
                <span class="eyebrow-label">Prompt & Length Bounds</span>
              </div>
              <span class="hud-section-chevron">${renderIcon('chevronRight')}</span>
            </button>
            <div class="hud-section-body">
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
                <label class="field-label" for="wsHintInput">Subject Hint (Optional)</label>
                <input type="text" class="input-control" id="wsHintInput" placeholder="e.g., studio flatlay, minimal..." />
              </div>
              <div class="field-group">
                <label class="field-label" for="wsInjectKwInput">Inject Fixed Keywords</label>
                <input type="text" class="input-control" id="wsInjectKwInput" placeholder="comma, separated, multi word allowed" />
              </div>
              <div class="field-group">
                <label class="field-label" for="wsCustomInstrInput">Custom Instruction</label>
                <textarea class="textarea-control" id="wsCustomInstrInput" rows="2" placeholder="Optional extra guidance..."></textarea>
              </div>
            </div>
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
          <span class="autosave-pill" id="wsAutosavePill" data-state="idle">Ready</span>
          <button type="button" class="btn btn--sm" id="wsOpenOutputFooterBtn">
            ${renderIcon('folderOpen')}<span>Open Output</span>
          </button>
        </div>
        <div class="hud-footer-actions" id="wsFooterActions"></div>
      </footer>
    </div>
  `;

  const leftDropArea = container.querySelector('#wsLeftDropArea');
  const searchInputEl = container.querySelector('#wsSearchInput');
  const customUrlInput = container.querySelector('#wsCustomUrlInput');
  const endpointHint = container.querySelector('#wsEndpointModeHint');
  const apiKeysInput = container.querySelector('#wsApiKeysInput');
  const toggleKeysMaskBtn = container.querySelector('#wsToggleKeysMaskBtn');
  const modelStatsHint = container.querySelector('#wsModelStatsHint');
  const outputDirEl = container.querySelector('#wsOutputDirInput');
  const hintInputEl = container.querySelector('#wsHintInput');
  const injectKwInputEl = container.querySelector('#wsInjectKwInput');
  const customInstrEl = container.querySelector('#wsCustomInstrInput');
  const moveWarnEl = container.querySelector('#wsMoveOriginalsWarning');

  function persistSettingPatch(patch, opts = {}) {
    if (autosave && typeof autosave.queuePatch === 'function') {
      return autosave.queuePatch(patch, opts);
    }
    const merged = { ...(store.getState().settings || {}), ...patch };
    store.setSettings(merged);
    return Promise.resolve(null);
  }

  function applyKeyMaskStyle() {
    if (!apiKeysInput) {
      return;
    }
    apiKeysInput.style.webkitTextSecurity = keysMasked ? 'disc' : 'none';
    if (toggleKeysMaskBtn) {
      toggleKeysMaskBtn.innerHTML = renderIcon(keysMasked ? 'eye' : 'eyeOff');
      toggleKeysMaskBtn.title = keysMasked ? 'Show API keys' : 'Hide API keys';
    }
  }
  applyKeyMaskStyle();

  toggleKeysMaskBtn?.addEventListener('click', () => {
    keysMasked = !keysMasked;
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
      label: entry.name,
      meta: entry.has_saved_keys ? `${entry.saved_key_count} key(s)` : entry.requires_api_key ? 'no keys' : 'optional'
    }));
  }

  function flushActiveProviderIntoDraft() {
    if (!activeProvider) {
      return;
    }
    const parsedKeys = parseApiKeysInput(apiKeysInput?.value || '');
    draft.api_keys_by_provider = {
      ...(draft.api_keys_by_provider || {}),
      [activeProvider]: parsedKeys
    };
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
      flushActiveProviderIntoDraft();
      const prevPatch = {
        api_keys_by_provider: draft.api_keys_by_provider,
        custom_base_url: draft.custom_base_url,
        selected_model_by_provider: draft.selected_model_by_provider
      };
      activeProvider = nextProvider;
      draft.provider = nextProvider;
      draft.model = draft.selected_model_by_provider?.[nextProvider] || '';
      verifyResults = [];
      aiBanner = null;
      hydrateProviderUi(nextProvider);
      renderAiBannerAndVerify();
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

  const modelFilterControl = mountSegmentedControl(container.querySelector('#wsModelFilterHost'), {
    id: 'wsModelFilterSegmented',
    items: [
      { value: 'recommended', label: 'Show recommended' },
      { value: 'all', label: 'Show all' }
    ],
    value: showAllModels ? 'all' : 'recommended',
    onChange: (mode) => {
      showAllModels = mode === 'all';
    }
  });
  cleanupFns.push(() => modelFilterControl.destroy());

  const recursiveSwitch = mountSwitch(container.querySelector('#wsRecursiveHost'), {
    id: 'wsRecursiveSwitch',
    label: 'Recursive',
    checked: Boolean(wsInit.recursive),
    onChange: (checked) => {
      store.patchWorkspace({ recursive: checked });
      const sources = store.getState().workspace?.sourcePaths || [];
      if (sources.length > 0 && !store.getState().activeJob) {
        void inspectAndStageSources(sources, { recursiveOverride: checked });
      }
    }
  });
  cleanupFns.push(() => recursiveSwitch.destroy());

  const autoExportSwitch = mountSwitch(container.querySelector('#wsAutoExportSwitchHost'), {
    id: 'wsAutoExportSwitch',
    label: 'Auto-Export CSV on Finish',
    checked: Boolean(draft.auto_export_csv ?? true),
    onChange: (checked) => {
      draft.auto_export_csv = checked;
      void persistSettingPatch({ auto_export_csv: checked });
    }
  });
  cleanupFns.push(() => autoExportSwitch.destroy());

  const steppers = {
    workers: mountStepper(container.querySelector('#wsWorkersHost'), {
      id: 'wsWorkersStepper',
      label: 'Workers',
      min: 1,
      max: 32,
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
      unit: 's',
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
      label: 'Move / Delete Source Originals (Opt-in)',
      description: 'Default stays non-destructive copy',
      checked: Boolean(draft.move_processed_originals),
      onChange: (val) => {
        draft.move_processed_originals = val;
        if (moveWarnEl) {
          moveWarnEl.hidden = !val;
        }
        void persistSettingPatch({ move_processed_originals: val });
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

    steppers.title_min_words.setDisabled(!isCustom);
    steppers.title_max_chars.setDisabled(!isCustom);
    steppers.desc_min_words.setDisabled(!isCustom);
    steppers.desc_max_chars.setDisabled(!isCustom);

    if (persist) {
      void persistSettingPatch({
        priority: draft.priority,
        title_min_words: draft.title_min_words,
        title_max_chars: draft.title_max_chars,
        desc_min_words: draft.desc_min_words,
        desc_max_chars: draft.desc_max_chars
      });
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

  function hydrateProviderUi(providerName) {
    const meta = findProviderMeta(providerName);
    const isCustom = Boolean(meta?.is_custom || String(providerName).toLowerCase() === 'custom');
    if (customUrlInput) {
      customUrlInput.disabled = !isCustom;
      customUrlInput.value = isCustom
        ? draft.custom_base_url || meta?.base_url || ''
        : meta?.base_url || '';
    }
    if (endpointHint) {
      endpointHint.textContent = isCustom ? 'Editable URL' : 'Preset URL';
    }

    const keys = draft.api_keys_by_provider?.[providerName] || [];
    if (apiKeysInput) {
      apiKeysInput.value = Array.isArray(keys) ? keys.join('\n') : String(keys || '');
    }

    const cachedModels = draft.models_by_provider?.[providerName] || [];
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
      modelStatsHint.textContent =
        items.length > 0
          ? `${items.length} model(s) ready for ${providerName}`
          : `No models loaded for ${providerName}. Click Fetch.`;
    }
  }

  function renderQuickPlatforms() {
    const host = container.querySelector('#wsQuickPlatformsHost');
    const countEl = container.querySelector('#wsQuickPlatformsCount');
    const activeSet = new Set(draft.csv_export_platforms || EXPORT_PLATFORMS.map((p) => p.id));

    if (countEl) {
      countEl.textContent = `${activeSet.size}/${EXPORT_PLATFORMS.length}`;
    }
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
        >
          <span style="width:6px;height:6px;border-radius:50%;flex-shrink:0;background:${active ? 'var(--accent-emerald)' : 'var(--text-disabled)'};"></span>
          <span style="font-size:11.5px;font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(plat.label)}</span>
        </button>
      `;
    }).join('');

    host.querySelectorAll('[data-ws-platform]').forEach((btn) => {
      btn.addEventListener('click', () => {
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
        void persistSettingPatch({ csv_export_platforms: nextList });
      });
    });
  }

  function hydrateInspectorFromSettings(nextSettings) {
    draft = cloneSettings(nextSettings);
    activeProvider = draft.provider || 'Gemini';
    providerSelect.setItems(buildProviderOptions(), true);
    providerSelect.setValue(activeProvider, true);
    hydrateProviderUi(activeProvider);

    if (outputDirEl && document.activeElement !== outputDirEl) {
      outputDirEl.value = draft.output_dir || '';
    }
    autoExportSwitch.setChecked(Boolean(draft.auto_export_csv ?? true), true);
    renderQuickPlatforms();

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
    if (moveWarnEl) {
      moveWarnEl.hidden = !draft.move_processed_originals;
    }

    priorityControl.setValue(draft.priority || 'Detailed', true);
    applyPriorityBoundsUi({ persist: false });

    if (hintInputEl && document.activeElement !== hintInputEl) {
      hintInputEl.value = draft.hint || '';
    }
    if (injectKwInputEl && document.activeElement !== injectKwInputEl) {
      injectKwInputEl.value = draft.inject_keywords || '';
    }
    if (customInstrEl && document.activeElement !== customInstrEl) {
      customInstrEl.value = draft.custom_instruction || '';
    }
  }

  function renderAiBannerAndVerify() {
    const bannerHost = container.querySelector('#wsAiBannerHost');
    if (bannerHost) {
      if (aiBanner) {
        const iconName =
          aiBanner.tone === 'success'
            ? 'checkCircle'
            : aiBanner.tone === 'warning'
              ? 'alertTriangle'
              : 'xCircle';
        bannerHost.innerHTML = `<div class="banner banner--${aiBanner.tone}">${renderIcon(iconName)}<span>${escapeHtml(aiBanner.message)}</span></div>`;
      } else {
        bannerHost.innerHTML = '';
      }
    }

    const verifyHost = container.querySelector('#wsVerifyResultsHost');
    if (verifyHost) {
      verifyHost.innerHTML = verifyResults
        .map(
          (row) => `
          <div class="key-verify-row">
            <span class="mono">${escapeHtml(row.masked_key || `#${row.index}`)}</span>
            <span class="badge badge--${row.valid ? 'green' : 'red'}">
              ${row.valid ? 'Valid' : `Invalid (${row.http_status ?? 'err'})`}
            </span>
          </div>
        `
        )
        .join('');
    }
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
    if (!thumbnailLoader) {
      return;
    }
    const queueHost = container.querySelector('#wsQueueHost');
    if (!queueHost) {
      return;
    }
    queueHost.querySelectorAll('[data-thumb-key]').forEach((box) => {
      const idx = Number(box.dataset.itemIdx);
      const item = records[idx];
      if (!item || box.dataset.loaded === '1') {
        return;
      }
      box.dataset.loaded = '1';
      const loaderPromise =
        item.id && item.job_id
          ? thumbnailLoader.loadAsset(item.id, 180)
          : thumbnailLoader.loadSource(item.source_path || item.path || '', 180);
      void loaderPromise.then((blobUrl) => {
        if (!blobUrl || !box.isConnected) {
          return;
        }
        box.innerHTML = `<img src="${escapeHtml(blobUrl)}" alt="${escapeHtml(item.filename || 'thumb')}" />`;
      });
    });
  }

  function syncSelectionUi(state) {
    const selectedSet = new Set(state.workspace?.selectedIds || []);
    const bar = container.querySelector('#wsSelectionBar');
    const badge = container.querySelector('#wsSelectedCountBadge');
    const removeBtn = container.querySelector('#wsRemoveSelectedBtn');
    const hasJob = Boolean(state.activeJob);

    if (bar) {
      bar.hidden = selectedSet.size === 0;
    }
    if (badge) {
      badge.textContent = `${selectedSet.size} selected`;
    }
    if (removeBtn) {
      removeBtn.hidden = hasJob;
    }

    container.querySelectorAll('#wsQueueHost [data-item-key]').forEach((el) => {
      el.classList.toggle('is-selected', selectedSet.has(el.dataset.itemKey));
    });
  }

  function renderPreflightAndProgress(state) {
    const preflightHost = container.querySelector('#wsPreflightBannerHost');
    const progressStrip = container.querySelector('#wsProgressStrip');
    const inspection = state.workspace?.inspection;

    if (preflightHost) {
      const banners = [];
      if (stageErrorMsg) {
        banners.push(`<div class="banner banner--danger">${renderIcon('xCircle')}<span>${escapeHtml(stageErrorMsg)}</span></div>`);
      }
      if (inspection) {
        for (const err of inspection.errors || []) {
          banners.push(`<div class="banner banner--danger">${renderIcon('xCircle')}<span>${escapeHtml(err)}</span></div>`);
        }
        for (const warn of inspection.warnings || []) {
          const isToolWarn = /exiftool|ghostscript|ffmpeg|settings/i.test(warn);
          banners.push(
            `<div class="banner banner--warning">${renderIcon('alertTriangle')}<span style="flex:1;">${escapeHtml(warn)}</span>${
              isToolWarn
                ? '<button type="button" class="btn btn--sm ws-open-settings-tools">External Tools</button>'
                : ''
            }</div>`
          );
        }
      }
      preflightHost.innerHTML = banners.join('');
      preflightHost.querySelectorAll('.ws-open-settings-tools').forEach((btn) => {
        btn.addEventListener('click', () => router.navigate('settings'));
      });
    }

    const job = state.activeJob;
    if (progressStrip) {
      if (!job && !state.circuitBreaker) {
        progressStrip.hidden = true;
        progressStrip.innerHTML = '';
        return;
      }
      progressStrip.hidden = false;
      const total = Number(job?.total_items ?? 0);
      const completed = Number(job?.completed_items ?? 0);
      const failed = Number(job?.failed_items ?? 0);
      const skipped = Number(job?.skipped_items ?? 0);
      const cancelled = Number(job?.cancelled_items ?? 0);
      const done = completed + failed + skipped + cancelled;
      const pct = total > 0 ? Math.min(100, Math.round((done / total) * 100)) : 0;
      const badge = normalizeStatusBadge(job?.status || 'idle');
      const cb = state.circuitBreaker;

      progressStrip.innerHTML = `
        <div class="card" style="padding:10px 12px;display:flex;flex-direction:column;gap:8px;">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
            <div style="display:flex;align-items:center;gap:8px;">
              <span class="eyebrow-label">Batch Progress</span>
              <span class="status-dot-badge status-dot-badge--${badge.tone}">${escapeHtml(badge.label)}</span>
            </div>
            <span class="mono tabular-nums" style="font-size:11.5px;color:var(--text-secondary);">
              ${done}/${total} (${pct}%) - OK:${completed}${failed > 0 ? ` Fail:${failed}` : ''}${cancelled > 0 ? ` Cancel:${cancelled}` : ''}
            </span>
          </div>
          <div class="progress-track">
            <div class="progress-fill" style="width:${pct}%;"></div>
          </div>
          ${
            cb
              ? `<div class="banner banner--danger">${renderIcon('alertTriangle')}<span><strong>${cb.fatal ? 'Fatal Stop' : 'Circuit Breaker'}</strong>: ${escapeHtml(cb.reason || '')}</span></div>`
              : job?.error_message && (job.status === 'failed' || job.status === 'aborted')
                ? `<div class="banner banner--danger">${renderIcon('xCircle')}<span>${escapeHtml(job.error_message)}</span></div>`
                : ''
          }
        </div>
      `;
    }
  }

  function renderQueueStage(state) {
    const queueHost = container.querySelector('#wsQueueHost');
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

    const renderSig = JSON.stringify({
      viewMode,
      hasJob: Boolean(state.activeJob),
      count: filtered.length,
      items: filtered.map((it, i) => [
        getQueueItemKey(it, i),
        it.status,
        it.exif_status,
        it.title,
        it.error_message
      ])
    });
    if (renderSig === lastQueueRenderKey) {
      syncSelectionUi(state);
      return;
    }
    lastQueueRenderKey = renderSig;

    if (allRecords.length === 0) {
      queueHost.innerHTML = `
        <div class="hud-empty-state">
          <div class="studio-dropzone" id="wsDropzone">
            <div class="empty-icon">
              ${renderIcon('upload')}
            </div>
            <div style="display:flex;flex-direction:column;gap:4px;">
              <strong style="font-size:13.5px;color:var(--text-primary);">Drop files or folders here</strong>
              <span class="field-hint">Mix individual assets or multiple folders from any path, or click Add Files / Add Folder above.</span>
            </div>
            <div style="display:flex;align-items:center;gap:8px;margin-top:4px;">
              <button type="button" class="btn btn--sm btn--primary" id="wsDropAddFilesBtn">${renderIcon('filePlus')}<span>Choose Files</span></button>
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

    if (filtered.length === 0) {
      queueHost.innerHTML = `<div class="empty-state">No staged or queued items match "${escapeHtml(state.workspace?.search || '')}".</div>`;
      syncSelectionUi(state);
      return;
    }

    const buildGlowHtml = () => `
      <div class="row-border-glow" aria-hidden="true">
        <svg class="border-glow-svg" viewBox="0 0 100 100" preserveAspectRatio="none">
          <rect class="glow-outline glow-blur" x="1" y="1" width="98" height="98" rx="4" pathLength="100"></rect>
          <rect class="glow-outline glow-sharp" x="1" y="1" width="98" height="98" rx="4" pathLength="100"></rect>
        </svg>
      </div>
    `;

    if (viewMode === 'grid') {
      queueHost.innerHTML = `<div class="studio-grid">${filtered
        .map((item, idx) => {
          const itemKey = getQueueItemKey(item, idx);
          const status = String(item.status || 'ready').toLowerCase();
          const isRunning = status === 'running';
          const stBadge = normalizeStatusBadge(status);
          const exifBadge = normalizeStatusBadge(item.exif_status || 'pending');
          const selectedCls = selectedSet.has(itemKey) ? 'is-selected' : '';
          const runningCls = isRunning ? 'is-running' : '';
          const glowSvg = isRunning ? buildGlowHtml() : '';
          return `
            <div class="studio-grid-card ${selectedCls} ${runningCls}" data-item-idx="${idx}" data-item-key="${escapeHtml(itemKey)}">
              ${glowSvg}
              <div class="gallery-thumb" data-thumb-key="${escapeHtml(itemKey)}" data-item-idx="${idx}">
                ${getMediaFallbackIcon(item.media_type)}
              </div>
              <div style="display:flex;flex-direction:column;gap:4px;min-width:0;">
                <span style="font-size:12px;font-weight:500;color:var(--text-primary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${escapeHtml(item.filename || '')}">
                  ${escapeHtml(item.filename || '')}
                </span>
                <div style="display:flex;align-items:center;justify-content:space-between;gap:4px;">
                  <span class="status-dot-badge status-dot-badge--${stBadge.tone}">${escapeHtml(stBadge.label)}</span>
                  ${
                    item.exif_status && item.exif_status !== 'pending'
                      ? `<span class="badge badge--${exifBadge.tone}" style="font-size:10px;padding:1px 6px;">${escapeHtml(exifBadge.label)}</span>`
                      : `<span class="badge badge--neutral" style="font-size:10px;padding:1px 6px;">${escapeHtml(item.media_type || '-')}</span>`
                  }
                </div>
              </div>
            </div>
          `;
        })
        .join('')}</div>`;
    } else {
      queueHost.innerHTML = `<div class="studio-list">${filtered
        .map((item, idx) => {
          const itemKey = getQueueItemKey(item, idx);
          const status = String(item.status || 'ready').toLowerCase();
          const isRunning = status === 'running';
          const stBadge = normalizeStatusBadge(status);
          const exifBadge = normalizeStatusBadge(item.exif_status || 'pending');
          const selectedCls = selectedSet.has(itemKey) ? 'is-selected' : '';
          const runningCls = isRunning ? 'is-running' : '';
          const glowSvg = isRunning ? buildGlowHtml() : '';
          const subLine =
            item.error_message || item.title || item.source_path || item.path || '';
          const sizeStr = Number(item.size_bytes) > 0 ? formatByteSize(item.size_bytes) : item.extension || '';

          return `
            <div class="hud-queue-row ${selectedCls} ${runningCls}" data-item-idx="${idx}" data-item-key="${escapeHtml(itemKey)}">
              ${glowSvg}
              <div class="studio-thumb" data-thumb-key="${escapeHtml(itemKey)}" data-item-idx="${idx}">
                ${getMediaFallbackIcon(item.media_type)}
              </div>
              <div style="display:flex;flex-direction:column;gap:3px;min-width:0;">
                <div style="display:flex;align-items:center;gap:8px;min-width:0;">
                  <span style="font-size:12.5px;font-weight:500;color:var(--text-primary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">
                    ${escapeHtml(item.filename || '')}
                  </span>
                  <span class="badge badge--neutral" style="font-size:10px;padding:1px 6px;">${escapeHtml(item.media_type || '-')}</span>
                  ${sizeStr ? `<span class="field-hint tabular-nums">${escapeHtml(sizeStr)}</span>` : ''}
                </div>
                <span class="field-hint" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(subLine)}</span>
              </div>
              <div style="display:flex;align-items:center;gap:6px;">
                ${
                  item.exif_status && item.exif_status !== 'pending'
                    ? `<span class="badge badge--${exifBadge.tone}">${escapeHtml(exifBadge.label)}</span>`
                    : ''
                }
                <span class="status-dot-badge status-dot-badge--${stBadge.tone}">${escapeHtml(stBadge.label)}</span>
              </div>
            </div>
          `;
        })
        .join('')}</div>`;
    }

    queueHost.querySelectorAll('[data-item-idx]').forEach((rowEl) => {
      rowEl.addEventListener('click', (evt) => {
        const idx = Number(rowEl.dataset.itemIdx);
        const itemKey = rowEl.dataset.itemKey;
        if (!itemKey) {
          return;
        }
        const currentSel = new Set(store.getState().workspace?.selectedIds || []);
        if (evt.shiftKey && lastClickedIdx >= 0) {
          const start = Math.min(lastClickedIdx, idx);
          const end = Math.max(lastClickedIdx, idx);
          if (!evt.ctrlKey && !evt.metaKey) {
            currentSel.clear();
          }
          for (let i = start; i <= end; i += 1) {
            const target = filtered[i];
            if (target) {
              currentSel.add(getQueueItemKey(target, i));
            }
          }
        } else if (evt.ctrlKey || evt.metaKey) {
          if (currentSel.has(itemKey)) {
            currentSel.delete(itemKey);
          } else {
            currentSel.add(itemKey);
          }
          lastClickedIdx = idx;
        } else {
          currentSel.clear();
          currentSel.add(itemKey);
          lastClickedIdx = idx;
        }
        store.patchWorkspace({ selectedIds: Array.from(currentSel) });
      });

      rowEl.addEventListener('dblclick', () => {
        const idx = Number(rowEl.dataset.itemIdx);
        const item = filtered[idx];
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
  }

  function renderFooter(state) {
    const summaryEl = container.querySelector('#wsFooterSummary');
    const footerBadgeEl = container.querySelector('#wsFooterBadge');
    const autosavePill = container.querySelector('#wsAutosavePill');
    const openOutBtn = container.querySelector('#wsOpenOutputFooterBtn');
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
        const done =
          Number(job.completed_items ?? 0) +
          Number(job.failed_items ?? 0) +
          Number(job.skipped_items ?? 0) +
          Number(job.cancelled_items ?? 0);
        summaryEl.textContent = `Job #${job.id} (${done}/${job.total_items ?? 0})`;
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
      autosavePill.textContent =
        asStatus === 'saving'
          ? 'Saving...'
          : asStatus === 'saved'
            ? 'Saved'
            : asStatus === 'error'
              ? 'Save Error'
              : 'Synced';
    }

    if (openOutBtn) {
      openOutBtn.disabled = !outPath;
    }

    if (!actionsHost) {
      return;
    }

    const isPostRun = job && isTerminalJobStatus(jobStatus);
    const canStart =
      stagedFiles.length > 0 &&
      Boolean(outPath) &&
      modelSelected &&
      state.bridgeStatus === 'connected';

    const footerPhaseKey = isStopping
      ? `stopping:${job?.id}`
      : isRunning
        ? `running:${job?.id}`
        : isPostRun
          ? `postrun:${job?.id}`
          : `idle:${canStart ? '1' : '0'}`;
    if (footerPhaseKey === lastFooterRenderKey) {
      return;
    }
    lastFooterRenderKey = footerPhaseKey;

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
        <button type="button" class="btn btn--warning btn--sm" id="wsStopBtn">
          ${renderIcon('square')}<span>Stop</span>
        </button>
      `;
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
        <button type="button" class="btn btn--primary btn--sm" id="wsResetBtn">
          ${renderIcon('rotateCcw')}<span>Reset</span>
        </button>
      `;
      actionsHost.querySelector('#wsClearBtn')?.addEventListener('click', () => {
        stageErrorMsg = '';
        store.clearWorkspaceQueue();
      });
      actionsHost.querySelector('#wsResetBtn')?.addEventListener('click', () => {
        stageErrorMsg = '';
        store.resetWorkspaceQueueToReady();
      });
      return;
    }

    actionsHost.innerHTML = `
      <button type="button" class="rj-btn-glow btn--sm" id="wsStartBtn" ${canStart ? '' : 'disabled'}>
        ${renderIcon('play')}<span>Start</span>
      </button>
    `;
    actionsHost.querySelector('#wsStartBtn')?.addEventListener('click', () => {
      void handleStartBatch();
    });
  }

  async function inspectAndStageSources(newSourcePaths, { append = false, recursiveOverride = null } = {}) {
    stageErrorMsg = '';
    const existingSources = append ? store.getState().workspace?.sourcePaths || [] : [];
    const mergedSources = Array.from(
      new Set([...existingSources, ...newSourcePaths].map((p) => String(p || '').trim()).filter(Boolean))
    );
    if (mergedSources.length === 0) {
      store.patchWorkspace({ sourcePaths: [], stagedFiles: [], inspection: null, selectedIds: [] });
      return;
    }
    const recursive = recursiveOverride !== null ? Boolean(recursiveOverride) : Boolean(store.getState().workspace?.recursive);
    const outputDir = (outputDirEl?.value || store.getState().settings?.output_dir || '').trim();
    try {
      const res = await api.inspectSources({
        source_paths: mergedSources,
        output_dir: outputDir,
        recursive
      });
      const files = (res?.files || []).map((f) => ({ ...f, source_path: f.path, status: 'ready' }));
      store.patchWorkspace({
        sourcePaths: mergedSources,
        stagedFiles: files,
        inspection: res,
        selectedIds: []
      });
    } catch (err) {
      stageErrorMsg = err?.detail || err?.message || 'Failed to inspect selected files/folders';
      showToast(stageErrorMsg, 'error');
      renderPreflightAndProgress(store.getState());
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

  async function handleStartBatch() {
    stageErrorMsg = '';
    const state = store.getState();
    const stagedFiles = state.workspace?.stagedFiles || [];
    if (stagedFiles.length === 0) {
      stageErrorMsg = 'Add at least one image, vector, or video file before starting.';
      renderPreflightAndProgress(state);
      return;
    }
    const outputDir = (outputDirEl?.value || state.settings?.output_dir || '').trim();
    if (!outputDir) {
      stageErrorMsg = 'Select an output destination folder in the Output & Export section.';
      renderPreflightAndProgress(state);
      return;
    }
    const meta = findProviderMeta(activeProvider);
    const isCustom = Boolean(meta?.is_custom || activeProvider.toLowerCase() === 'custom');
    if (isCustom) {
      const check = validateCustomBaseUrlClient(customUrlInput?.value || draft.custom_base_url);
      if (!check.valid) {
        aiBanner = { tone: 'danger', message: check.error };
        renderAiBannerAndVerify();
        showToast(check.error, 'error');
        return;
      }
    }

    flushActiveProviderIntoDraft();
    await autosave?.flush?.();

    const filePaths = stagedFiles.map((f) => f.source_path || f.path).filter(Boolean);
    const sourcePaths = filePaths.length > 0 ? filePaths : state.workspace?.sourcePaths || [];
    const override = {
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
      priority: priorityControl.getValue() || 'Detailed',
      keyword_count: steppers.keyword_count.getValue(),
      hint: hintInputEl?.value?.trim() || '',
      inject_keywords: injectKwInputEl?.value?.trim() || '',
      custom_instruction: customInstrEl?.value?.trim() || '',
      title_min_words: steppers.title_min_words.getValue(),
      title_max_chars: steppers.title_max_chars.getValue(),
      desc_min_words: steppers.desc_min_words.getValue(),
      desc_max_chars: steppers.desc_max_chars.getValue()
    };

    try {
      const created = await api.createJob({
        source_paths: sourcePaths,
        output_dir: outputDir,
        recursive: Boolean(state.workspace?.recursive),
        auto_start: true,
        settings_override: override
      });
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
      stageErrorMsg = err?.detail || err?.message || 'Unable to start batch job';
      renderPreflightAndProgress(store.getState());
      showToast(stageErrorMsg, 'error');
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

  container.querySelector('#wsAddFilesBtn')?.addEventListener('click', () => {
    void handlePickFiles();
  });
  container.querySelector('#wsAddFolderBtn')?.addEventListener('click', () => {
    void handlePickFolders();
  });

  searchInputEl?.addEventListener('input', () => {
    store.patchWorkspace({ search: searchInputEl.value });
  });

  container.querySelector('#wsViewListBtn')?.addEventListener('click', () => {
    store.patchWorkspace({ viewMode: 'list' });
  });
  container.querySelector('#wsViewGridBtn')?.addEventListener('click', () => {
    store.patchWorkspace({ viewMode: 'grid' });
  });

  container.querySelector('#wsSelectAllBtn')?.addEventListener('click', () => {
    const filtered = getFilteredRecords(store.getState());
    store.patchWorkspace({ selectedIds: filtered.map((it, idx) => getQueueItemKey(it, idx)) });
  });
  container.querySelector('#wsClearSelectionBtn')?.addEventListener('click', () => {
    store.patchWorkspace({ selectedIds: [] });
  });
  container.querySelector('#wsRemoveSelectedBtn')?.addEventListener('click', () => {
    const state = store.getState();
    if (state.activeJob) {
      return;
    }
    const sel = new Set(state.workspace?.selectedIds || []);
    const remainingFiles = (state.workspace?.stagedFiles || []).filter(
      (it, idx) => !sel.has(getQueueItemKey(it, idx))
    );
    const remainingPaths = remainingFiles.map((f) => f.source_path || f.path).filter(Boolean);
    store.patchWorkspace({
      sourcePaths: remainingPaths,
      stagedFiles: remainingFiles,
      inspection: remainingFiles.length === 0 ? null : state.workspace?.inspection,
      selectedIds: []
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

  customUrlInput?.addEventListener('input', () => {
    const meta = findProviderMeta(activeProvider);
    if (meta?.is_custom || activeProvider.toLowerCase() === 'custom') {
      draft.custom_base_url = customUrlInput.value.trim();
      const check = validateCustomBaseUrlClient(draft.custom_base_url);
      if (!check.valid) {
        aiBanner = { tone: 'danger', message: check.error };
        renderAiBannerAndVerify();
        return;
      }
      aiBanner = null;
      renderAiBannerAndVerify();
      void persistSettingPatch({ custom_base_url: draft.custom_base_url });
    }
  });

  apiKeysInput?.addEventListener('input', () => {
    const parsed = parseApiKeysInput(apiKeysInput.value);
    draft.api_keys_by_provider = {
      ...(draft.api_keys_by_provider || {}),
      [activeProvider]: parsed
    };
    void persistSettingPatch(
      { api_keys_by_provider: draft.api_keys_by_provider },
      { refreshProviders: true }
    );
  });

  container.querySelector('#wsClearKeysBtn')?.addEventListener('click', () => {
    if (apiKeysInput) {
      apiKeysInput.value = '';
    }
    draft.api_keys_by_provider = {
      ...(draft.api_keys_by_provider || {}),
      [activeProvider]: []
    };
    verifyResults = [];
    aiBanner = null;
    renderAiBannerAndVerify();
    void persistSettingPatch(
      { api_keys_by_provider: draft.api_keys_by_provider },
      { refreshProviders: true }
    );
  });

  container.querySelector('#wsImportKeysBtn')?.addEventListener('click', async () => {
    const filePath = await globalThis.window?.rjMeta?.selectFile?.(['txt']);
    if (!filePath) {
      return;
    }
    const content = await globalThis.window?.rjMeta?.readTextFile?.(filePath);
    if (content === null || content === undefined) {
      showToast('Unable to read selected key file', 'error');
      return;
    }
    const parsed = parseApiKeysInput(content);
    draft.api_keys_by_provider = {
      ...(draft.api_keys_by_provider || {}),
      [activeProvider]: parsed
    };
    if (apiKeysInput) {
      apiKeysInput.value = parsed.join('\n');
    }
    showToast(`Imported ${parsed.length} key(s)`, 'success');
    void persistSettingPatch(
      { api_keys_by_provider: draft.api_keys_by_provider },
      { refreshProviders: true }
    );
  });

  container.querySelector('#wsVerifyKeysBtn')?.addEventListener('click', async () => {
    flushActiveProviderIntoDraft();
    aiBanner = null;
    const meta = findProviderMeta(activeProvider);
    const isCustom = Boolean(meta?.is_custom || activeProvider.toLowerCase() === 'custom');
    if (isCustom) {
      const check = validateCustomBaseUrlClient(draft.custom_base_url);
      if (!check.valid) {
        aiBanner = { tone: 'danger', message: check.error };
        renderAiBannerAndVerify();
        showToast(check.error, 'error');
        return;
      }
    }
    const enteredKeys = draft.api_keys_by_provider?.[activeProvider] || [];
    try {
      const res = await api.verifyProviderKeys({
        provider: activeProvider,
        base_url: isCustom ? draft.custom_base_url : undefined,
        api_keys: enteredKeys.length > 0 ? enteredKeys : undefined,
        model: modelSelect.getValue() || undefined
      });
      verifyResults = res?.results || [];
      aiBanner = {
        tone: res.invalid_count > 0 ? 'warning' : 'success',
        message: `Verified ${res.total} key(s): ${res.valid_count} valid, ${res.invalid_count} invalid`
      };
      renderAiBannerAndVerify();
    } catch (err) {
      aiBanner = { tone: 'danger', message: err?.detail || err?.message || 'Key verification failed' };
      renderAiBannerAndVerify();
      showToast(aiBanner.message, 'error');
    }
  });

  container.querySelector('#wsFetchModelsBtn')?.addEventListener('click', async () => {
    flushActiveProviderIntoDraft();
    aiBanner = null;
    const meta = findProviderMeta(activeProvider);
    const isCustom = Boolean(meta?.is_custom || activeProvider.toLowerCase() === 'custom');
    if (isCustom) {
      const check = validateCustomBaseUrlClient(draft.custom_base_url);
      if (!check.valid) {
        aiBanner = { tone: 'danger', message: check.error };
        renderAiBannerAndVerify();
        showToast(check.error, 'error');
        return;
      }
    }
    const enteredKeys = draft.api_keys_by_provider?.[activeProvider] || [];
    try {
      const res = await api.fetchProviderModels({
        provider: activeProvider,
        base_url: isCustom ? draft.custom_base_url : undefined,
        api_keys: enteredKeys.length > 0 ? enteredKeys : undefined,
        show_all: showAllModels
      });
      const list = res?.displayed_models || [];
      draft.models_by_provider = {
        ...(draft.models_by_provider || {}),
        [activeProvider]: list
      };
      const items = list.map((id) => ({ value: id, label: id }));
      const prevSelected = modelSelect.getValue();
      const nextSelected = list.includes(prevSelected) ? prevSelected : list[0] || '';
      modelSelect.setItems(items, false);
      modelSelect.setValue(nextSelected, true);
      draft.selected_model_by_provider = {
        ...(draft.selected_model_by_provider || {}),
        [activeProvider]: nextSelected
      };
      draft.model = nextSelected;
      if (modelStatsHint) {
        modelStatsHint.textContent = `Showing ${list.length} of ${res.total_count ?? list.length} models (${res.recommended_count ?? list.length} recommended)`;
      }
      aiBanner = { tone: 'success', message: `Loaded ${list.length} model(s) from ${activeProvider}` };
      renderAiBannerAndVerify();
      void persistSettingPatch({
        models_by_provider: draft.models_by_provider,
        selected_model_by_provider: draft.selected_model_by_provider,
        model: draft.model
      });
      renderFooter(store.getState());
    } catch (err) {
      aiBanner = { tone: 'danger', message: err?.detail || err?.message || 'Failed to fetch models' };
      renderAiBannerAndVerify();
      showToast(aiBanner.message, 'error');
    }
  });

  outputDirEl?.addEventListener('input', () => {
    draft.output_dir = outputDirEl.value.trim();
    void persistSettingPatch({ output_dir: draft.output_dir });
    renderFooter(store.getState());
  });

  container.querySelector('#wsBrowseOutputBtn')?.addEventListener('click', async () => {
    const picked = await globalThis.window?.rjMeta?.selectFolder?.();
    if (!picked) {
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

  const openOutputHandler = () => {
    const target = (outputDirEl?.value || store.getState().activeJob?.output_dir || '').trim();
    if (target) {
      void globalThis.window?.rjMeta?.openPath?.(target);
    }
  };
  container.querySelector('#wsOpenOutputBtn')?.addEventListener('click', openOutputHandler);
  container.querySelector('#wsOpenOutputFooterBtn')?.addEventListener('click', openOutputHandler);

  hintInputEl?.addEventListener('input', () => {
    draft.hint = hintInputEl.value;
    void persistSettingPatch({ hint: draft.hint.trim() });
  });
  injectKwInputEl?.addEventListener('input', () => {
    draft.inject_keywords = injectKwInputEl.value;
    void persistSettingPatch({ inject_keywords: draft.inject_keywords.trim() });
  });
  customInstrEl?.addEventListener('input', () => {
    draft.custom_instruction = customInstrEl.value;
    void persistSettingPatch({ custom_instruction: draft.custom_instruction.trim() });
  });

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
    const jobKey = activeJob ? `${activeJob.id}:${activeJob.status}` : '';
    if (activeJob && jobKey !== lastJobSnapshotKey) {
      lastJobSnapshotKey = jobKey;
      if (isTerminalJobStatus(activeJob.status) && typeof api?.listJobItems === 'function') {
        void api
          .listJobItems(activeJob.id, { limit: 200, offset: 0 })
          .then((res) => {
            if (res?.items && store.getState().activeJob?.id === activeJob.id) {
              store.setActiveJob(store.getState().activeJob, res.items);
            }
          })
          .catch(() => {});
      }
    }

    providerSelect.setItems(buildProviderOptions(), true);
    renderPreflightAndProgress(state);
    renderQueueStage(state);
    renderFooter(state);
  }

  hydrateInspectorFromSettings(draft);
  renderAiBannerAndVerify();
  renderAll(store.getState());

  const unsubscribe = store.subscribe(renderAll);
  cleanupFns.push(unsubscribe);

  return () => {
    cleanupFns.forEach((fn) => fn());
  };
}
