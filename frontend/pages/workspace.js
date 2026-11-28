import { renderIcon } from '../components/icons.js';
import { escapeHtml, mountSegmentedControl, mountStepper, mountSwitch } from '../components/custom_controls.js';
import { openItemDetailModal } from '../components/item_detail_modal.js';
import { showToast } from '../components/toast.js';
import {
  DEFAULT_SETTINGS,
  PRIORITY_PRESETS,
  isActiveJobStatus,
  isTerminalJobStatus,
  normalizeStatusBadge
} from '../services/validators.js';

const STEPPER_FIELDS = [
  'workers',
  'delay',
  'title_min_words',
  'title_max_chars',
  'desc_min_words',
  'desc_max_chars',
  'keyword_count'
];

export function mountWorkspacePage(container, ctx) {
  const { store, api, router } = ctx;
  const cleanupFns = [];

  const initialState = store.getState();
  let lastSeenSettingsRef = initialState.settings;
  let draft = { ...DEFAULT_SETTINGS, ...(initialState.settings || {}) };
  let recursiveScan = false;
  let isDirty = false;
  let logsCollapsed = false;
  let logFilter = 'ALL';
  let preflightError = '';
  let lastSyncedJobUid = '';

  container.innerHTML = `
    <div class="page-shell">
      <div class="workspace-layout">
        <div class="workspace-left">
          <section class="card">
            <div class="section-heading">
              <span class="section-title">Batch Folders & Preflight</span>
              <div style="display:flex;align-items:center;gap:8px;">
                <div id="wsRecursiveHost"></div>
                <button type="button" class="btn btn--sm" id="wsValidateBtn">
                  ${renderIcon('search')}<span>Validate Folders</span>
                </button>
              </div>
            </div>

            <div class="folder-grid">
              <div class="field-group">
                <label class="field-label" for="wsInputDir">
                  <span>Input Source Folder</span>
                  <span class="field-hint">Originals are never modified by default</span>
                </label>
                <div class="path-row">
                  <input type="text" class="input-control mono" id="wsInputDir" placeholder="Select folder containing images, vectors, or videos..." />
                  <button type="button" class="btn btn--sm" id="wsBrowseInputBtn">${renderIcon('folder')}<span>Browse</span></button>
                  <button type="button" class="btn btn--sm" id="wsOpenInputBtn">${renderIcon('folderOpen')}<span>Open</span></button>
                </div>
              </div>

              <div class="field-group">
                <label class="field-label" for="wsOutputDir">
                  <span>Output Destination Folder</span>
                  <span class="field-hint">Embedded copies & CSV exports target</span>
                </label>
                <div class="path-row">
                  <input type="text" class="input-control mono" id="wsOutputDir" placeholder="Select output directory..." />
                  <button type="button" class="btn btn--sm" id="wsBrowseOutputBtn">${renderIcon('folder')}<span>Browse</span></button>
                  <button type="button" class="btn btn--sm" id="wsOpenOutputDirBtn">${renderIcon('folderOpen')}<span>Open</span></button>
                </div>
              </div>
            </div>

            <div id="wsValidationPanel" style="margin-top:10px;"></div>
            <div id="wsPreflightErrorBanner" style="margin-top:8px;"></div>
          </section>

          <section class="card" id="wsProgressCard">
            <div class="section-heading">
              <span class="section-title">Batch Execution Status</span>
              <div style="display:flex;align-items:center;gap:6px;" id="wsJobMetaBadges"></div>
            </div>
            <div class="progress-track">
              <div class="progress-fill" id="wsProgressFill"></div>
            </div>
            <div class="inventory-chips" id="wsJobCountChips"></div>
            <div id="wsCircuitBreakerHost" style="margin-top:10px;"></div>
          </section>

          <section class="card items-table-card">
            <div class="items-table-header">
              <span class="section-title">Queue Items</span>
              <span class="badge badge--neutral" id="wsItemsCountBadge">0 items</span>
            </div>
            <div class="items-table-scroll">
              <table class="data-table">
                <thead>
                  <tr>
                    <th>Filename</th>
                    <th>Type</th>
                    <th>Status</th>
                    <th>EXIF</th>
                    <th>Title / Message</th>
                  </tr>
                </thead>
                <tbody id="wsItemsTbody"></tbody>
              </table>
            </div>
          </section>

          <section class="log-drawer">
            <div class="log-drawer-header">
              <div style="display:flex;align-items:center;gap:8px;">
                <button type="button" class="btn btn--ghost btn--sm" id="wsToggleLogsBtn">
                  ${renderIcon('terminal')}<span>Execution Logs</span>
                </button>
                <span class="badge badge--neutral" id="wsLogCountBadge">0</span>
              </div>
              <div style="display:flex;align-items:center;gap:6px;">
                <div id="wsLogFilterHost" style="display:inline-flex;gap:4px;"></div>
                <button type="button" class="btn btn--sm" id="wsClearLogsBtn">Clear</button>
                <button type="button" class="btn btn--sm" id="wsOpenLogsBtn">${renderIcon('folderOpen')}<span>Logs Folder</span></button>
              </div>
            </div>
            <div class="log-drawer-body" id="wsLogBody"></div>
          </section>
        </div>

        <aside class="workspace-inspector">
          <div class="card-elevated">
            <div class="section-heading">
              <span class="section-title">Active AI Provider</span>
              <button type="button" class="btn btn--sm" id="wsGoSettingsBtn">${renderIcon('settings')}<span>Configure</span></button>
            </div>
            <div id="wsProviderSummary"></div>
          </div>

          <div class="card-elevated" style="display:flex;flex-direction:column;gap:8px;">
            <div class="section-heading" style="margin-bottom:2px;">
              <span class="section-title">Pipeline Options</span>
            </div>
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
            <div id="wsSwitchesHost" style="display:flex;flex-direction:column;gap:4px;"></div>
            <div class="banner banner--warning" id="wsMoveOriginalsWarning" hidden>
              ${renderIcon('alertTriangle')}
              <span>Opt-in destructive cleanup enabled: source files will be removed only after copy, EXIF, DB, and CSV verification pass.</span>
            </div>
          </div>

          <div class="card-elevated" style="display:flex;flex-direction:column;gap:10px;">
            <div class="section-heading" style="margin-bottom:0;">
              <span class="section-title">Prompt & Length Bounds</span>
              <button type="button" class="btn btn--sm" id="wsSaveDefaultsBtn">${renderIcon('check')}<span>Save Defaults</span></button>
            </div>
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
              <input type="text" class="input-control" id="wsHintInput" placeholder="e.g., studio flatlay, Indonesian heritage..." />
            </div>
            <div class="field-group">
              <label class="field-label" for="wsInjectKwInput">Inject Fixed Keywords</label>
              <input type="text" class="input-control" id="wsInjectKwInput" placeholder="comma, separated, multi word allowed" />
            </div>
            <div class="field-group">
              <label class="field-label" for="wsCustomInstrInput">Custom Instruction</label>
              <textarea class="textarea-control" id="wsCustomInstrInput" rows="2" placeholder="Optional extra style or exclusion guidance..."></textarea>
            </div>
          </div>
        </aside>
      </div>

      <footer class="hud-footer">
        <div class="hud-footer-meta" id="wsFooterMeta"></div>
        <div class="hud-footer-actions">
          <button type="button" class="btn btn--sm" id="wsOpenOutputFooterBtn">${renderIcon('folderOpen')}<span>Open Output</span></button>
          <button type="button" class="btn btn--sm" id="wsRetryFailedBtn" hidden>${renderIcon('refresh')}<span>Retry Failed</span></button>
          <button type="button" class="btn btn--warning btn--sm" id="wsGracefulStopBtn" disabled>${renderIcon('square')}<span>Graceful Stop</span></button>
          <button type="button" class="btn btn--danger btn--sm" id="wsForceStopBtn" disabled>${renderIcon('xCircle')}<span>Force Stop</span></button>
          <button type="button" class="btn btn--primary btn--sm" id="wsStartBatchBtn">${renderIcon('play')}<span>Start Batch</span></button>
        </div>
      </footer>
    </div>
  `;

  const inputDirEl = container.querySelector('#wsInputDir');
  const outputDirEl = container.querySelector('#wsOutputDir');
  const hintInputEl = container.querySelector('#wsHintInput');
  const injectKwInputEl = container.querySelector('#wsInjectKwInput');
  const customInstrEl = container.querySelector('#wsCustomInstrInput');
  const moveWarnEl = container.querySelector('#wsMoveOriginalsWarning');

  const recursiveSwitch = mountSwitch(container.querySelector('#wsRecursiveHost'), {
    id: 'wsRecursiveSwitch',
    label: 'Recursive',
    checked: recursiveScan,
    onChange: (checked) => {
      recursiveScan = checked;
    }
  });
  cleanupFns.push(() => recursiveSwitch.destroy());

  const steppers = {
    workers: mountStepper(container.querySelector('#wsWorkersHost'), {
      id: 'wsWorkersStepper',
      label: 'Workers',
      min: 1,
      max: 32,
      value: draft.workers,
      onChange: (val) => {
        isDirty = true;
        draft.workers = val;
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
        isDirty = true;
        draft.delay = val;
      }
    }),
    title_min_words: mountStepper(container.querySelector('#wsTitleMinHost'), {
      id: 'wsTitleMinStepper',
      label: 'Title Min Words',
      min: 1,
      max: 50,
      value: draft.title_min_words,
      onChange: (val) => {
        isDirty = true;
        draft.title_min_words = val;
        if (draft.priority === 'Custom') {
          draft.custom_title_min = val;
        }
      }
    }),
    title_max_chars: mountStepper(container.querySelector('#wsTitleMaxHost'), {
      id: 'wsTitleMaxStepper',
      label: 'Title Max Chars',
      min: 20,
      max: 300,
      value: draft.title_max_chars,
      onChange: (val) => {
        isDirty = true;
        draft.title_max_chars = val;
        if (draft.priority === 'Custom') {
          draft.custom_title_max = val;
        }
      }
    }),
    desc_min_words: mountStepper(container.querySelector('#wsDescMinHost'), {
      id: 'wsDescMinStepper',
      label: 'Desc Min Words',
      min: 1,
      max: 100,
      value: draft.desc_min_words,
      onChange: (val) => {
        isDirty = true;
        draft.desc_min_words = val;
        if (draft.priority === 'Custom') {
          draft.custom_desc_min = val;
        }
      }
    }),
    desc_max_chars: mountStepper(container.querySelector('#wsDescMaxHost'), {
      id: 'wsDescMaxStepper',
      label: 'Desc Max Chars',
      min: 20,
      max: 1000,
      value: draft.desc_max_chars,
      onChange: (val) => {
        isDirty = true;
        draft.desc_max_chars = val;
        if (draft.priority === 'Custom') {
          draft.custom_desc_max = val;
        }
      }
    }),
    keyword_count: mountStepper(container.querySelector('#wsKeywordCountHost'), {
      id: 'wsKeywordCountStepper',
      label: 'Keyword Count',
      min: 5,
      max: 50,
      value: draft.keyword_count,
      onChange: (val) => {
        isDirty = true;
        draft.keyword_count = val;
      }
    })
  };
  STEPPER_FIELDS.forEach((key) => cleanupFns.push(() => steppers[key].destroy()));

  const switchesHost = container.querySelector('#wsSwitchesHost');
  const switches = {
    embedding: mountSwitch(switchesHost, {
      id: 'wsEmbeddingSwitch',
      label: 'Embed Metadata (ExifTool)',
      checked: draft.embedding !== 'Disable',
      onChange: (val) => {
        isDirty = true;
        draft.embedding = val ? 'Enable' : 'Disable';
      }
    }),
    embed_png_xmp: mountSwitch(switchesHost, {
      id: 'wsEmbedPngXmpSwitch',
      label: 'Embed PNG XMP Sidecar/Tags',
      checked: Boolean(draft.embed_png_xmp),
      onChange: (val) => {
        isDirty = true;
        draft.embed_png_xmp = val;
      }
    }),
    auto_kategori: mountSwitch(switchesHost, {
      id: 'wsAutoCategorySwitch',
      label: 'Auto Categorization',
      checked: Boolean(draft.auto_kategori),
      onChange: (val) => {
        isDirty = true;
        draft.auto_kategori = val;
      }
    }),
    auto_foldering: mountSwitch(switchesHost, {
      id: 'wsAutoFolderingSwitch',
      label: 'Auto Foldering (Images / Vectors / Videos)',
      checked: Boolean(draft.auto_foldering),
      onChange: (val) => {
        isDirty = true;
        draft.auto_foldering = val;
      }
    }),
    auto_retry: mountSwitch(switchesHost, {
      id: 'wsAutoRetrySwitch',
      label: 'Auto Retry Failed Files',
      checked: Boolean(draft.auto_retry),
      onChange: (val) => {
        isDirty = true;
        draft.auto_retry = val;
      }
    }),
    rename: mountSwitch(switchesHost, {
      id: 'wsRenameSwitch',
      label: 'Rename Output by AI Title',
      checked: Boolean(draft.rename),
      onChange: (val) => {
        isDirty = true;
        draft.rename = val;
      }
    }),
    move_processed_originals: mountSwitch(switchesHost, {
      id: 'wsMoveOriginalsSwitch',
      label: 'Move / Delete Source Originals (Opt-in)',
      description: 'Default stays non-destructive copy',
      checked: Boolean(draft.move_processed_originals),
      onChange: (val) => {
        isDirty = true;
        draft.move_processed_originals = val;
        if (moveWarnEl) {
          moveWarnEl.hidden = !val;
        }
      }
    })
  };
  Object.values(switches).forEach((sw) => cleanupFns.push(() => sw.destroy()));

  function applyPriorityBoundsUi() {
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
  }

  const priorityControl = mountSegmentedControl(container.querySelector('#wsPriorityHost'), {
    id: 'wsPrioritySegmented',
    items: ['Detailed', 'Balanced', 'Less', 'Custom'],
    value: draft.priority || 'Detailed',
    onChange: (nextPriority) => {
      isDirty = true;
      draft.priority = nextPriority;
      applyPriorityBoundsUi();
    }
  });
  cleanupFns.push(() => priorityControl.destroy());

  const logFilterControl = mountSegmentedControl(container.querySelector('#wsLogFilterHost'), {
    id: 'wsLogFilterSegmented',
    items: ['ALL', 'INFO', 'WARNING', 'ERROR'],
    value: logFilter,
    onChange: (nextLevel) => {
      logFilter = nextLevel;
      renderLogs(store.getState());
    }
  });
  cleanupFns.push(() => logFilterControl.destroy());

  function hydrateControlsFromSettings(nextSettings) {
    draft = { ...DEFAULT_SETTINGS, ...(nextSettings || {}) };
    if (inputDirEl) {
      inputDirEl.value = draft.input_dir || '';
    }
    if (outputDirEl) {
      outputDirEl.value = draft.output_dir || '';
    }
    if (hintInputEl) {
      hintInputEl.value = draft.hint || '';
    }
    if (injectKwInputEl) {
      injectKwInputEl.value = draft.inject_keywords || '';
    }
    if (customInstrEl) {
      customInstrEl.value = draft.custom_instruction || '';
    }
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
    applyPriorityBoundsUi();
  }

  hydrateControlsFromSettings(draft);

  function buildExecutionSettingsPayload() {
    const payload = {
      input_dir: inputDirEl?.value?.trim() || '',
      output_dir: outputDirEl?.value?.trim() || '',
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
    if (payload.priority === 'Custom') {
      payload.custom_title_min = payload.title_min_words;
      payload.custom_title_max = payload.title_max_chars;
      payload.custom_desc_min = payload.desc_min_words;
      payload.custom_desc_max = payload.desc_max_chars;
    }
    return payload;
  }

  function renderValidationPanel(validation) {
    const host = container.querySelector('#wsValidationPanel');
    const errHost = container.querySelector('#wsPreflightErrorBanner');
    if (errHost) {
      errHost.innerHTML = preflightError
        ? `<div class="banner banner--danger">${renderIcon('xCircle')}<span>${escapeHtml(preflightError)}</span></div>`
        : '';
    }
    if (!host) {
      return;
    }
    if (!validation) {
      host.innerHTML = '';
      return;
    }
    const inv = validation.inventory || {};
    const chipsHtml = `
      <div class="inventory-chips">
        <span class="badge badge--neutral">Total: ${inv.total_files ?? 0}</span>
        <span class="badge badge--teal">Supported: ${inv.supported_files ?? 0}</span>
        <span class="badge badge--neutral">Images: ${inv.images ?? 0}</span>
        <span class="badge badge--neutral">Vectors: ${inv.vectors ?? 0}</span>
        <span class="badge badge--neutral">Videos: ${inv.videos ?? 0}</span>
        ${(inv.unsupported ?? 0) > 0 ? `<span class="badge badge--amber">Unsupported: ${inv.unsupported}</span>` : ''}
      </div>
    `;
    const errBanners = (validation.errors || [])
      .map((msg) => `<div class="banner banner--danger" style="margin-top:6px;">${renderIcon('xCircle')}<span>${escapeHtml(msg)}</span></div>`)
      .join('');
    const warnBanners = (validation.warnings || [])
      .map(
        (msg) =>
          `<div class="banner banner--warning" style="margin-top:6px;">${renderIcon('alertTriangle')}<span style="flex:1;">${escapeHtml(msg)}</span><button type="button" class="btn btn--sm ws-open-tools-link">Open Settings</button></div>`
      )
      .join('');
    const okBanner =
      validation.valid && (inv.supported_files ?? 0) > 0
        ? `<div class="banner banner--success" style="margin-top:6px;">${renderIcon('checkCircle')}<span>Preflight passed (${inv.supported_files} ready to process).</span></div>`
        : '';

    host.innerHTML = `${chipsHtml}${errBanners}${warnBanners}${okBanner}`;
    host.querySelectorAll('.ws-open-tools-link').forEach((btn) => {
      btn.addEventListener('click', () => router.navigate('settings'));
    });
  }

  function renderProviderSummary(state) {
    const host = container.querySelector('#wsProviderSummary');
    if (!host) {
      return;
    }
    const s = state.settings || {};
    const provider = s.provider || 'Gemini';
    const model = (s.model || s.selected_model_by_provider?.[provider] || '').trim();
    const providerInfo = (state.providers || []).find(
      (p) => p.name === provider || p.id === provider.toLowerCase()
    );
    const keyCount = providerInfo?.saved_key_count ?? 0;

    host.innerHTML = `
      <div style="display:flex;flex-direction:column;gap:6px;">
        <div class="field-label">
          <span>Provider</span>
          <span class="badge badge--teal">${escapeHtml(provider)}</span>
        </div>
        <div class="field-label">
          <span>Selected Model</span>
          ${
            model
              ? `<span class="mono" style="color:var(--text-primary);max-width:210px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(model)}</span>`
              : `<span class="badge badge--red">Model required</span>`
          }
        </div>
        <div class="field-label">
          <span>Saved Keys</span>
          <span class="mono">${keyCount} key(s)</span>
        </div>
      </div>
    `;
  }

  function renderJobProgress(state) {
    const job = state.activeJob;
    const badgesHost = container.querySelector('#wsJobMetaBadges');
    const fill = container.querySelector('#wsProgressFill');
    const chipsHost = container.querySelector('#wsJobCountChips');
    const cbHost = container.querySelector('#wsCircuitBreakerHost');

    const total = Number(job?.total_items ?? 0);
    const completed = Number(job?.completed_items ?? 0);
    const failed = Number(job?.failed_items ?? 0);
    const skipped = Number(job?.skipped_items ?? 0);
    const cancelled = Number(job?.cancelled_items ?? 0);
    const done = completed + failed + skipped + cancelled;
    const pct = total > 0 ? Math.min(100, Math.round((done / total) * 100)) : 0;

    if (fill) {
      fill.style.width = `${pct}%`;
    }

    if (badgesHost) {
      if (!job) {
        badgesHost.innerHTML = `<span class="badge badge--neutral">No Batch Yet</span>`;
      } else {
        const badge = normalizeStatusBadge(job.status);
        badgesHost.innerHTML = `
          <span class="mono" style="font-size:11px;color:var(--text-muted);">${escapeHtml(job.job_uid || `Job #${job.id}`)}</span>
          <span class="badge badge--${badge.tone}">${escapeHtml(badge.label)}</span>
        `;
      }
    }

    if (chipsHost) {
      chipsHost.innerHTML = `
        <span class="badge badge--neutral">Progress: ${done}/${total} (${pct}%)</span>
        <span class="badge badge--green">Completed: ${completed}</span>
        ${failed > 0 ? `<span class="badge badge--red">Failed: ${failed}</span>` : ''}
        ${skipped > 0 ? `<span class="badge badge--amber">Skipped: ${skipped}</span>` : ''}
        ${cancelled > 0 ? `<span class="badge badge--amber">Cancelled: ${cancelled}</span>` : ''}
      `;
    }

    if (cbHost) {
      const cb = state.circuitBreaker;
      if (cb) {
        cbHost.innerHTML = `
          <div class="banner banner--danger">
            ${renderIcon('alertTriangle')}
            <span>
              <strong>${cb.fatal ? 'Fatal Circuit Breaker' : 'Circuit Breaker Tripped'}</strong>
              ${cb.error_code ? ` (${escapeHtml(cb.error_code)})` : ''}:
              ${escapeHtml(cb.reason || 'Execution halted after repeated failures.')}
            </span>
          </div>
        `;
      } else if (job?.error_message && (job.status === 'failed' || job.status === 'aborted')) {
        cbHost.innerHTML = `
          <div class="banner banner--danger">
            ${renderIcon('xCircle')}
            <span>${escapeHtml(job.error_message)}</span>
          </div>
        `;
      } else {
        cbHost.innerHTML = '';
      }
    }
  }

  function renderItemsTable(state) {
    const tbody = container.querySelector('#wsItemsTbody');
    const countBadge = container.querySelector('#wsItemsCountBadge');
    const items = state.activeItems || [];
    if (countBadge) {
      countBadge.textContent = `${items.length} items`;
    }
    if (!tbody) {
      return;
    }
    if (items.length === 0) {
      tbody.innerHTML = `
        <tr>
          <td colspan="5" class="empty-state">Validate folders and click Start Batch to inspect live file progress.</td>
        </tr>
      `;
      return;
    }

    tbody.innerHTML = items
      .map((item, idx) => {
        const st = normalizeStatusBadge(item.status);
        const exifBadge = item.exif_status === 'written' ? 'green' : item.exif_status === 'failed' ? 'red' : 'neutral';
        const previewText = item.error_message || item.title || '-';
        return `
          <tr data-item-index="${idx}">
            <td class="mono">${escapeHtml(item.filename)}</td>
            <td><span class="badge badge--neutral">${escapeHtml(item.media_type || '-')}</span></td>
            <td><span class="badge badge--${st.tone}">${escapeHtml(st.label)}</span></td>
            <td><span class="badge badge--${exifBadge}">${escapeHtml(item.exif_status || '-')}</span></td>
            <td class="truncate-cell">${escapeHtml(previewText)}</td>
          </tr>
        `;
      })
      .join('');

    tbody.querySelectorAll('tr[data-item-index]').forEach((row) => {
      row.addEventListener('click', () => {
        const idx = Number(row.dataset.itemIndex);
        const item = store.getState().activeItems?.[idx];
        const activeJob = store.getState().activeJob;
        if (!item) {
          return;
        }
        openItemDetailModal({
          item,
          jobLocked: isActiveJobStatus(activeJob?.status),
          onSave: async (itemId, payload) => {
            const targetJobId = item.job_id || activeJob?.id;
            const updated = await api.patchJobItem(targetJobId, itemId, payload);
            const nextItems = (store.getState().activeItems || []).map((entry) =>
              entry.id === itemId ? updated : entry
            );
            store.setActiveJob(store.getState().activeJob, nextItems);
          }
        });
      });
    });
  }

  function renderLogs(state) {
    const body = container.querySelector('#wsLogBody');
    const badge = container.querySelector('#wsLogCountBadge');
    const allLogs = state.logs || [];
    const filtered =
      logFilter === 'ALL' ? allLogs : allLogs.filter((entry) => String(entry.level || '').toUpperCase() === logFilter);

    if (badge) {
      badge.textContent = String(filtered.length);
    }
    if (!body) {
      return;
    }
    body.hidden = logsCollapsed;
    if (logsCollapsed) {
      return;
    }
    if (filtered.length === 0) {
      body.innerHTML = `<div class="field-hint">No log lines recorded in this session yet.</div>`;
      return;
    }
    body.innerHTML = filtered
      .slice(-200)
      .map((entry) => {
        const level = String(entry.level || 'INFO').toLowerCase();
        const cls = level === 'error' || level === 'critical' ? 'error' : level === 'warning' ? 'warning' : 'info';
        const timePart = entry.timestamp ? String(entry.timestamp).slice(11, 19) : '';
        return `
          <div class="log-line log-line--${cls}">
            <span class="log-line-time">${escapeHtml(timePart)}</span>
            <span>[${escapeHtml(entry.level || 'INFO')}]</span>
            <span>${escapeHtml(entry.message || '')}</span>
          </div>
        `;
      })
      .join('');
    body.scrollTop = body.scrollHeight;
  }

  function renderFooter(state) {
    const job = state.activeJob;
    const isActive = isActiveJobStatus(job?.status);
    const isRunningOrQueued = ['queued', 'running'].includes(String(job?.status || '').toLowerCase());
    const retryableCount = Number(job?.failed_items ?? 0) + Number(job?.cancelled_items ?? 0);

    const startBtn = container.querySelector('#wsStartBatchBtn');
    const gracefulBtn = container.querySelector('#wsGracefulStopBtn');
    const forceBtn = container.querySelector('#wsForceStopBtn');
    const retryBtn = container.querySelector('#wsRetryFailedBtn');
    const openOutBtn = container.querySelector('#wsOpenOutputFooterBtn');
    const metaHost = container.querySelector('#wsFooterMeta');

    if (startBtn) {
      startBtn.disabled = isActive || state.bridgeStatus !== 'connected';
    }
    if (gracefulBtn) {
      gracefulBtn.disabled = !isRunningOrQueued;
    }
    if (forceBtn) {
      forceBtn.disabled = !isActive;
    }
    if (retryBtn) {
      const canRetry = Boolean(job && isTerminalJobStatus(job.status) && retryableCount > 0);
      retryBtn.hidden = !canRetry;
      retryBtn.disabled = !canRetry || isActive;
    }
    if (openOutBtn) {
      const outPath = outputDirEl?.value?.trim() || job?.output_dir || '';
      openOutBtn.disabled = !outPath;
    }

    if (metaHost) {
      const wsBadge =
        state.wsStatus === 'connected'
          ? `<span class="badge badge--green">WS Live</span>`
          : `<span class="badge badge--amber">WS ${escapeHtml(state.wsStatus || 'disconnected')}</span>`;
      const summary = job
        ? `Job ${escapeHtml(job.job_uid || `#${job.id}`)}: ${escapeHtml(normalizeStatusBadge(job.status).label)}`
        : 'Ready to validate & start batch';
      const csvBadge = state.lastCsvExport
        ? `<span class="badge badge--${state.lastCsvExport.ok ? 'green' : 'amber'}">${
            state.lastCsvExport.ok ? 'CSVs exported' : 'CSV partial warning'
          }</span>`
        : '';
      metaHost.innerHTML = `${wsBadge}<span>${summary}</span>${csvBadge}`;
    }
  }

  function renderDynamic(state) {
    if (state.settings !== lastSeenSettingsRef) {
      lastSeenSettingsRef = state.settings;
      if (!isDirty) {
        hydrateControlsFromSettings(state.settings);
      }
    }

    const active = state.activeJob;
    if (active && isTerminalJobStatus(active.status) && active.job_uid !== lastSyncedJobUid) {
      lastSyncedJobUid = active.job_uid || '';
      void api.listJobItems(active.id, { limit: 200, offset: 0 }).then((res) => {
        if (res?.items && store.getState().activeJob?.id === active.id) {
          store.patch({ activeItems: res.items });
        }
      }).catch(() => {});
    }

    renderValidationPanel(state.folderValidation);
    renderProviderSummary(state);
    renderJobProgress(state);
    renderItemsTable(state);
    renderLogs(state);
    renderFooter(state);
  }

  renderDynamic(store.getState());
  const unsubscribe = store.subscribe(renderDynamic);
  cleanupFns.push(unsubscribe);

  [inputDirEl, outputDirEl, hintInputEl, injectKwInputEl, customInstrEl].forEach((el) => {
    el?.addEventListener('input', () => {
      isDirty = true;
      preflightError = '';
      renderFooter(store.getState());
    });
  });

  container.querySelector('#wsBrowseInputBtn')?.addEventListener('click', async () => {
    const selected = await globalThis.window?.rjMeta?.selectFolder?.();
    if (selected && inputDirEl) {
      inputDirEl.value = selected;
      isDirty = true;
      renderFooter(store.getState());
    }
  });

  container.querySelector('#wsBrowseOutputBtn')?.addEventListener('click', async () => {
    const selected = await globalThis.window?.rjMeta?.selectFolder?.();
    if (selected && outputDirEl) {
      outputDirEl.value = selected;
      isDirty = true;
      renderFooter(store.getState());
    }
  });

  container.querySelector('#wsOpenInputBtn')?.addEventListener('click', () => {
    const dir = inputDirEl?.value?.trim();
    if (dir) {
      void globalThis.window?.rjMeta?.openPath?.(dir);
    }
  });

  const openOutputHandler = () => {
    const dir = outputDirEl?.value?.trim() || store.getState().activeJob?.output_dir || '';
    if (dir) {
      void globalThis.window?.rjMeta?.openPath?.(dir);
    }
  };
  container.querySelector('#wsOpenOutputDirBtn')?.addEventListener('click', openOutputHandler);
  container.querySelector('#wsOpenOutputFooterBtn')?.addEventListener('click', openOutputHandler);

  container.querySelector('#wsGoSettingsBtn')?.addEventListener('click', () => {
    router.navigate('settings');
  });

  container.querySelector('#wsToggleLogsBtn')?.addEventListener('click', () => {
    logsCollapsed = !logsCollapsed;
    renderLogs(store.getState());
  });

  container.querySelector('#wsClearLogsBtn')?.addEventListener('click', () => {
    store.clearLogs();
  });

  container.querySelector('#wsOpenLogsBtn')?.addEventListener('click', async () => {
    try {
      await api.openLogsFolder();
    } catch (err) {
      showToast(err?.detail || err?.message || 'Unable to open logs folder', 'error');
    }
  });

  container.querySelector('#wsValidateBtn')?.addEventListener('click', async () => {
    const inputDir = inputDirEl?.value?.trim() || '';
    const outputDir = outputDirEl?.value?.trim() || '';
    preflightError = '';
    try {
      const result = await api.validateFolders({
        input_dir: inputDir,
        output_dir: outputDir,
        recursive: recursiveScan
      });
      store.patch({ folderValidation: result });
      if (result.valid) {
        showToast(`Validated ${result.inventory?.supported_files ?? 0} supported media files`, 'success');
      } else {
        showToast(result.errors?.[0] || 'Folder validation reported errors', 'warning');
      }
    } catch (err) {
      preflightError = err?.detail || err?.message || 'Folder validation failed';
      renderValidationPanel(store.getState().folderValidation);
      showToast(preflightError, 'error');
    }
  });

  container.querySelector('#wsSaveDefaultsBtn')?.addEventListener('click', async () => {
    try {
      const res = await api.saveSettings(buildExecutionSettingsPayload());
      isDirty = false;
      if (res?.settings) {
        store.setSettings(res.settings);
      }
      showToast('Workspace defaults saved', 'success');
    } catch (err) {
      showToast(err?.detail || err?.message || 'Failed to save workspace defaults', 'error');
    }
  });

  container.querySelector('#wsStartBatchBtn')?.addEventListener('click', async () => {
    preflightError = '';
    const override = buildExecutionSettingsPayload();
    if (!override.input_dir || !override.output_dir) {
      preflightError = 'Select both Input Source Folder and Output Destination Folder before starting.';
      renderValidationPanel(store.getState().folderValidation);
      showToast(preflightError, 'warning');
      return;
    }

    try {
      store.patch({ circuitBreaker: null, lastCsvExport: null });
      store.clearLogs();
      lastSyncedJobUid = '';
      const created = await api.createJob({
        input_dir: override.input_dir,
        output_dir: override.output_dir,
        recursive: recursiveScan,
        auto_start: true,
        settings_override: override
      });
      isDirty = false;
      store.setActiveJob(created.job, created.items || []);
      const jobsRes = await api.listJobs({ limit: 50, offset: 0 }).catch(() => null);
      if (jobsRes?.jobs) {
        store.patch({ jobs: jobsRes.jobs });
        store.patchResults({ selectedJobId: created.job.id });
      }
      showToast(`Started batch ${created.job.job_uid} (${created.total_items} items)`, 'success');
    } catch (err) {
      preflightError = err?.code ? `[${err.code}] ${err.detail}` : err?.detail || err?.message || 'Failed to start batch';
      renderValidationPanel(store.getState().folderValidation);
      showToast(preflightError, 'error');
    }
  });

  container.querySelector('#wsGracefulStopBtn')?.addEventListener('click', async () => {
    const job = store.getState().activeJob;
    if (!job) {
      return;
    }
    try {
      const updated = await api.stopJob(job.id, 'graceful');
      store.setActiveJob(updated);
      showToast('Graceful stop requested — finishing in-flight items', 'warning');
    } catch (err) {
      showToast(err?.detail || err?.message || 'Graceful stop failed', 'error');
    }
  });

  container.querySelector('#wsForceStopBtn')?.addEventListener('click', async () => {
    const job = store.getState().activeJob;
    if (!job) {
      return;
    }
    try {
      const updated = await api.stopJob(job.id, 'force');
      store.setActiveJob(updated);
      showToast('Force stop triggered — cancelling pending tasks', 'warning');
    } catch (err) {
      showToast(err?.detail || err?.message || 'Force stop failed', 'error');
    }
  });

  container.querySelector('#wsRetryFailedBtn')?.addEventListener('click', async () => {
    const job = store.getState().activeJob;
    if (!job) {
      return;
    }
    try {
      store.patch({ circuitBreaker: null });
      const updated = await api.retryFailed(job.id, {
        include_cancelled: true,
        auto_start: true,
        settings_override: buildExecutionSettingsPayload()
      });
      store.setActiveJob(updated);
      const itemsRes = await api.listJobItems(job.id, { limit: 200, offset: 0 }).catch(() => null);
      if (itemsRes?.items) {
        store.patch({ activeItems: itemsRes.items });
      }
      showToast(`Retrying failed items for ${updated.job_uid}`, 'info');
    } catch (err) {
      showToast(err?.detail || err?.message || 'Retry failed', 'error');
    }
  });

  return () => {
    cleanupFns.forEach((fn) => fn());
  };
}
