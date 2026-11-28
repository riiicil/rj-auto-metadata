import { renderIcon } from '../components/icons.js';
import { CustomSelect } from '../components/custom_select.js';
import { escapeHtml, mountStepper, mountSwitch } from '../components/custom_controls.js';
import { showToast } from '../components/toast.js';
import {
  DEFAULT_SETTINGS,
  parseApiKeysInput,
  validateCustomBaseUrlClient
} from '../services/validators.js';

function cloneSettingsDraft(raw = {}) {
  const merged = { ...DEFAULT_SETTINGS, ...(raw || {}) };
  return {
    ...merged,
    api_keys_by_provider: structuredCloneMap(merged.api_keys_by_provider),
    models_by_provider: structuredCloneMap(merged.models_by_provider),
    selected_model_by_provider: { ...(merged.selected_model_by_provider || {}) }
  };
}

function structuredCloneMap(mapObj) {
  const out = {};
  if (!mapObj || typeof mapObj !== 'object') {
    return out;
  }
  for (const [key, val] of Object.entries(mapObj)) {
    out[key] = Array.isArray(val) ? [...val] : val;
  }
  return out;
}

const TOOL_ORDER = ['exiftool', 'ghostscript', 'ffmpeg'];

export function mountSettingsPage(container, ctx) {
  const { store, api } = ctx;
  const cleanupFns = [];

  const initialState = store.getState();
  let lastSeenSettingsRef = initialState.settings;
  let draft = cloneSettingsDraft(initialState.settings);
  let activeProvider = draft.provider || 'Gemini';
  let showAllModels = false;
  let isDirty = false;
  let verifyResults = [];
  let settingsBanner = null;
  let toolsErrorMsg = '';
  let downloadPollTimer = null;

  container.innerHTML = `
    <div class="page-shell">
      <div class="page-scroll">
        <div class="settings-grid">
          <section class="card" style="display:flex;flex-direction:column;gap:12px;">
            <div class="section-heading" style="margin-bottom:0;">
              <span class="section-title">AI Provider & Model Discovery</span>
              <button type="button" class="btn btn--primary btn--sm" id="setSaveBtn">
                ${renderIcon('check')}<span>Save Settings</span>
              </button>
            </div>

            <div id="setBannerHost"></div>

            <div class="field-group">
              <span class="field-label">Provider Preset</span>
              <div id="setProviderSelectHost"></div>
            </div>

            <div class="field-group">
              <label class="field-label" for="setCustomUrlInput">
                <span>Endpoint Base URL</span>
                <span class="field-hint" id="setEndpointModeHint">Preset endpoint</span>
              </label>
              <input
                type="text"
                class="input-control mono"
                id="setCustomUrlInput"
                placeholder="https://api.example.com/v1"
              />
            </div>

            <div class="field-group">
              <div class="field-label">
                <label for="setApiKeysTextarea">API Keys (one per line or comma-separated)</label>
                <div style="display:flex;align-items:center;gap:6px;">
                  <button type="button" class="btn btn--sm" id="setImportKeysBtn">${renderIcon('upload')}<span>Import .txt</span></button>
                  <button type="button" class="btn btn--sm" id="setClearKeysBtn">Clear</button>
                  <button type="button" class="btn btn--sm" id="setVerifyKeysBtn">${renderIcon('key')}<span>Verify Keys</span></button>
                </div>
              </div>
              <textarea
                class="textarea-control mono"
                id="setApiKeysTextarea"
                rows="3"
                placeholder="Paste one or more provider API keys..."
              ></textarea>
              <div class="key-verify-list" id="setVerifyResultsHost"></div>
            </div>

            <div class="field-group">
              <div class="field-label">
                <span>Vision Model Selection</span>
                <div style="display:flex;align-items:center;gap:8px;">
                  <div id="setShowAllModelsHost"></div>
                  <button type="button" class="btn btn--sm" id="setFetchModelsBtn">${renderIcon('sparkles')}<span>Fetch Models</span></button>
                </div>
              </div>
              <div id="setModelSelectHost"></div>
              <span class="field-hint" id="setModelStatsHint">No models loaded yet. Click Fetch Models after configuring keys.</span>
            </div>
          </section>

          <div style="display:flex;flex-direction:column;gap:14px;">
            <section class="card" style="display:flex;flex-direction:column;gap:12px;">
              <div class="section-heading" style="margin-bottom:0;">
                <span class="section-title">Vision Encoding & Export Defaults</span>
                <div style="display:flex;align-items:center;gap:6px;">
                  <button type="button" class="btn btn--sm" id="setImportLegacyBtn">${renderIcon('upload')}<span>Import v3 Config</span></button>
                  <button type="button" class="btn btn--sm" id="setOpenLogsBtn">${renderIcon('folderOpen')}<span>Logs</span></button>
                </div>
              </div>

              <div class="settings-two-col">
                <div class="field-group">
                  <span class="field-label">Max Preview Edge (512-2048 px)</span>
                  <div id="setMaxEdgeHost"></div>
                </div>
                <div class="field-group">
                  <span class="field-label">JPEG Quality (50-95%)</span>
                  <div id="setJpegQualityHost"></div>
                </div>
              </div>

              <div class="field-group">
                <label class="field-label" for="setCountryInput">Default 123RF Country Code</label>
                <input type="text" class="input-control mono" id="setCountryInput" maxlength="10" />
              </div>
            </section>

            <section class="card" style="display:flex;flex-direction:column;gap:10px;">
              <div class="section-heading" style="margin-bottom:0;">
                <span class="section-title">On-Demand External Tools</span>
                <button type="button" class="btn btn--sm" id="setRefreshToolsBtn">${renderIcon('refresh')}<span>Refresh</span></button>
              </div>
              <span class="field-hint">
                Resolves PATH or user AppData tools without bundling heavy installers. ExifTool is recommended for embedding; Ghostscript handles EPS vectors; FFmpeg extracts video frames.
              </span>
              <div id="setToolsErrorBanner"></div>
              <div id="setToolsListHost" style="display:flex;flex-direction:column;gap:8px;"></div>
            </section>
          </div>
        </div>
      </div>
    </div>
  `;

  const customUrlInput = container.querySelector('#setCustomUrlInput');
  const endpointHint = container.querySelector('#setEndpointModeHint');
  const keysTextarea = container.querySelector('#setApiKeysTextarea');
  const modelStatsHint = container.querySelector('#setModelStatsHint');
  const countryInput = container.querySelector('#setCountryInput');

  function findProviderMeta(name) {
    const providers = store.getState().providers || [];
    return providers.find(
      (entry) => entry.name === name || entry.id === String(name || '').toLowerCase()
    );
  }

  function flushCurrentProviderToDraft() {
    if (!activeProvider) {
      return;
    }
    const keys = parseApiKeysInput(keysTextarea?.value || '');
    draft.api_keys_by_provider = {
      ...(draft.api_keys_by_provider || {}),
      [activeProvider]: keys
    };
    const meta = findProviderMeta(activeProvider);
    if (meta?.is_custom || activeProvider.toLowerCase() === 'custom') {
      draft.custom_base_url = customUrlInput?.value?.trim() || '';
    }
    const selectedModel = modelSelect.getValue();
    draft.selected_model_by_provider = {
      ...(draft.selected_model_by_provider || {}),
      [activeProvider]: selectedModel
    };
    if (draft.provider === activeProvider) {
      draft.model = selectedModel;
    }
  }

  function buildProviderSelectItems() {
    const providers = store.getState().providers || [];
    if (providers.length === 0) {
      return [{ value: activeProvider || 'Gemini', label: activeProvider || 'Gemini' }];
    }
    return providers.map((entry) => ({
      value: entry.name,
      label: entry.name,
      meta: entry.has_saved_keys ? `${entry.saved_key_count} key(s)` : entry.requires_api_key ? 'no keys' : 'optional key'
    }));
  }

  const providerSelect = new CustomSelect(container.querySelector('#setProviderSelectHost'), {
    items: buildProviderSelectItems(),
    value: activeProvider,
    onChange: (nextProvider) => {
      flushCurrentProviderToDraft();
      isDirty = true;
      activeProvider = nextProvider;
      draft.provider = nextProvider;
      draft.model = draft.selected_model_by_provider?.[nextProvider] || '';
      verifyResults = [];
      settingsBanner = null;
      hydrateProviderControls(nextProvider);
      renderBannerAndVerify();
    }
  });
  cleanupFns.push(() => providerSelect.destroy());

  const modelSelect = new CustomSelect(container.querySelector('#setModelSelectHost'), {
    items: [],
    value: '',
    placeholder: 'Select or fetch an AI vision model',
    searchable: true,
    onChange: (nextModel) => {
      isDirty = true;
      draft.model = nextModel;
      draft.selected_model_by_provider = {
        ...(draft.selected_model_by_provider || {}),
        [activeProvider]: nextModel
      };
    }
  });
  cleanupFns.push(() => modelSelect.destroy());

  const showAllSwitch = mountSwitch(container.querySelector('#setShowAllModelsHost'), {
    id: 'setShowAllSwitch',
    label: 'Show all',
    checked: showAllModels,
    onChange: (checked) => {
      showAllModels = checked;
    }
  });
  cleanupFns.push(() => showAllSwitch.destroy());

  const maxEdgeStepper = mountStepper(container.querySelector('#setMaxEdgeHost'), {
    id: 'setMaxEdgeStepper',
    label: 'Max Edge Px',
    min: 512,
    max: 2048,
    step: 64,
    unit: 'px',
    value: draft.vision_max_edge_px,
    onChange: (val) => {
      isDirty = true;
      draft.vision_max_edge_px = val;
    }
  });
  cleanupFns.push(() => maxEdgeStepper.destroy());

  const jpegQualityStepper = mountStepper(container.querySelector('#setJpegQualityHost'), {
    id: 'setJpegQualityStepper',
    label: 'JPEG Quality',
    min: 50,
    max: 95,
    unit: '%',
    value: draft.vision_jpeg_quality,
    onChange: (val) => {
      isDirty = true;
      draft.vision_jpeg_quality = val;
    }
  });
  cleanupFns.push(() => jpegQualityStepper.destroy());

  function hydrateProviderControls(providerName) {
    const meta = findProviderMeta(providerName);
    const isCustom = Boolean(meta?.is_custom || String(providerName).toLowerCase() === 'custom');

    if (customUrlInput) {
      customUrlInput.disabled = !isCustom;
      customUrlInput.value = isCustom
        ? draft.custom_base_url || meta?.base_url || ''
        : meta?.base_url || '';
    }
    if (endpointHint) {
      endpointHint.textContent = isCustom ? 'Editable OpenAI-compatible URL' : 'Read-only preset URL';
    }

    const keys = draft.api_keys_by_provider?.[providerName] || [];
    if (keysTextarea) {
      keysTextarea.value = Array.isArray(keys) ? keys.join('\n') : String(keys || '');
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
          ? `${items.length} model(s) loaded for ${providerName}`
          : `No cached models for ${providerName}. Click Fetch Models.`;
    }
  }

  function hydrateNonProviderControls() {
    maxEdgeStepper.setValue(draft.vision_max_edge_px, true);
    jpegQualityStepper.setValue(draft.vision_jpeg_quality, true);
    if (countryInput) {
      countryInput.value = draft.country_123rf || 'ID';
    }
  }

  function renderBannerAndVerify() {
    const bannerHost = container.querySelector('#setBannerHost');
    if (bannerHost) {
      if (settingsBanner) {
        const iconName = settingsBanner.tone === 'success' ? 'checkCircle' : settingsBanner.tone === 'warning' ? 'alertTriangle' : 'xCircle';
        bannerHost.innerHTML = `<div class="banner banner--${settingsBanner.tone}">${renderIcon(iconName)}<span>${escapeHtml(settingsBanner.message)}</span></div>`;
      } else {
        bannerHost.innerHTML = '';
      }
    }

    const verifyHost = container.querySelector('#setVerifyResultsHost');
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

  function renderToolsPanel(state) {
    const host = container.querySelector('#setToolsListHost');
    const errHost = container.querySelector('#setToolsErrorBanner');
    if (errHost) {
      errHost.innerHTML = toolsErrorMsg
        ? `<div class="banner banner--danger">${renderIcon('xCircle')}<span>${escapeHtml(toolsErrorMsg)}</span></div>`
        : '';
    }
    if (!host) {
      return;
    }

    const deps = state.dependencies || {};
    const dlMap = state.downloadStatus || {};

    host.innerHTML = TOOL_ORDER.map((toolId) => {
      const info = deps[toolId] || {};
      const dl = dlMap[toolId] || {};
      const installed = Boolean(info.installed);
      const dlState = String(dl.status || 'idle').toLowerCase();
      const isDownloading = ['downloading', 'extracting', 'installing'].includes(dlState);

      const statusBadge = isDownloading
        ? `<span class="badge badge--teal">${escapeHtml(`${dlState} ${dl.progress || ''}`.trim())}</span>`
        : installed
          ? `<span class="badge badge--green">Installed (${escapeHtml(info.source || 'ready')})</span>`
          : `<span class="badge badge--${info.required ? 'red' : 'amber'}">Missing</span>`;

      const detailLine = installed
        ? `${info.version || 'detected'} — ${info.path || ''}`
        : dlState === 'failed' && dl.error
          ? `Last error: ${dl.error}`
          : info.required
            ? 'Required for metadata embedding'
            : 'Optional unless processing vectors or videos';

      return `
        <div class="tool-row" data-tool-row="${toolId}">
          <div style="min-width:0;display:flex;flex-direction:column;gap:3px;">
            <div style="display:flex;align-items:center;gap:8px;">
              <span style="font-weight:600;text-transform:capitalize;">${escapeHtml(toolId)}</span>
              ${statusBadge}
            </div>
            <span class="field-hint mono" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:420px;">${escapeHtml(detailLine)}</span>
          </div>
          <button type="button" class="btn btn--sm set-download-tool-btn" data-tool="${toolId}" ${isDownloading ? 'disabled' : ''}>
            ${renderIcon('download')}<span>${isDownloading ? 'Working...' : installed ? 'Reinstall' : 'Install'}</span>
          </button>
        </div>
      `;
    }).join('');

    host.querySelectorAll('.set-download-tool-btn').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const tool = btn.dataset.tool;
        if (!tool) {
          return;
        }
        const installed = Boolean(store.getState().dependencies?.[tool]?.installed);
        toolsErrorMsg = '';
        try {
          await api.downloadTool(tool, installed);
          showToast(`Started installing ${tool}`, 'info');
          await refreshToolsStatus();
          ensureDownloadPolling();
        } catch (err) {
          toolsErrorMsg = err?.detail || err?.message || `Failed to start download for ${tool}`;
          renderToolsPanel(store.getState());
          showToast(toolsErrorMsg, 'error');
        }
      });
    });
  }

  function hasActiveDownload(dlMap = {}) {
    return Object.values(dlMap).some((entry) =>
      ['downloading', 'extracting', 'installing'].includes(String(entry?.status || '').toLowerCase())
    );
  }

  function stopDownloadPolling() {
    if (downloadPollTimer !== null) {
      clearInterval(downloadPollTimer);
      downloadPollTimer = null;
    }
  }

  function ensureDownloadPolling() {
    if (downloadPollTimer !== null) {
      return;
    }
    downloadPollTimer = setInterval(async () => {
      try {
        const statusRes = await api.getDownloadStatus();
        store.patch({ downloadStatus: statusRes || {} });
        if (!hasActiveDownload(statusRes)) {
          stopDownloadPolling();
          const deps = await api.getDependencies().catch(() => null);
          if (deps) {
            store.patch({ dependencies: deps });
          }
        }
      } catch {
        stopDownloadPolling();
      }
    }, 1000);
  }

  async function refreshToolsStatus() {
    const [deps, dlStatus] = await Promise.all([
      api.getDependencies().catch(() => null),
      api.getDownloadStatus().catch(() => null)
    ]);
    const patch = {};
    if (deps) {
      patch.dependencies = deps;
    }
    if (dlStatus) {
      patch.downloadStatus = dlStatus;
    }
    store.patch(patch);
    if (hasActiveDownload(dlStatus)) {
      ensureDownloadPolling();
    }
  }

  providerSelect.setValue(activeProvider, true);
  hydrateProviderControls(activeProvider);
  hydrateNonProviderControls();
  renderBannerAndVerify();
  renderToolsPanel(store.getState());

  const unsubscribe = store.subscribe((nextState) => {
    if (nextState.settings !== lastSeenSettingsRef) {
      lastSeenSettingsRef = nextState.settings;
      if (!isDirty) {
        draft = cloneSettingsDraft(nextState.settings);
        activeProvider = draft.provider || 'Gemini';
        providerSelect.setValue(activeProvider, true);
        hydrateProviderControls(activeProvider);
        hydrateNonProviderControls();
      }
    }
    providerSelect.setItems(buildProviderSelectItems(), true);
    if (!isDirty) {
      hydrateProviderControls(activeProvider);
    }
    renderToolsPanel(nextState);
  });
  cleanupFns.push(unsubscribe);
  cleanupFns.push(stopDownloadPolling);

  customUrlInput?.addEventListener('input', () => {
    isDirty = true;
    const meta = findProviderMeta(activeProvider);
    if (meta?.is_custom || activeProvider.toLowerCase() === 'custom') {
      draft.custom_base_url = customUrlInput.value;
    }
  });

  keysTextarea?.addEventListener('input', () => {
    isDirty = true;
    draft.api_keys_by_provider = {
      ...(draft.api_keys_by_provider || {}),
      [activeProvider]: parseApiKeysInput(keysTextarea.value)
    };
  });

  countryInput?.addEventListener('input', () => {
    isDirty = true;
    draft.country_123rf = countryInput.value.trim();
  });

  container.querySelector('#setClearKeysBtn')?.addEventListener('click', () => {
    isDirty = true;
    if (keysTextarea) {
      keysTextarea.value = '';
    }
    draft.api_keys_by_provider = {
      ...(draft.api_keys_by_provider || {}),
      [activeProvider]: []
    };
    verifyResults = [];
    renderBannerAndVerify();
  });

  container.querySelector('#setImportKeysBtn')?.addEventListener('click', async () => {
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
    isDirty = true;
    draft.api_keys_by_provider = {
      ...(draft.api_keys_by_provider || {}),
      [activeProvider]: parsed
    };
    if (keysTextarea) {
      keysTextarea.value = parsed.join('\n');
    }
    showToast(`Imported ${parsed.length} key(s) from text file`, 'success');
  });

  container.querySelector('#setVerifyKeysBtn')?.addEventListener('click', async () => {
    flushCurrentProviderToDraft();
    settingsBanner = null;
    const meta = findProviderMeta(activeProvider);
    const isCustom = Boolean(meta?.is_custom || activeProvider.toLowerCase() === 'custom');
    if (isCustom) {
      const check = validateCustomBaseUrlClient(draft.custom_base_url);
      if (!check.valid) {
        settingsBanner = { tone: 'danger', message: check.error };
        renderBannerAndVerify();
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
      settingsBanner = {
        tone: res.invalid_count > 0 ? 'warning' : 'success',
        message: `Verified ${res.total} key(s): ${res.valid_count} valid, ${res.invalid_count} invalid`
      };
      renderBannerAndVerify();
    } catch (err) {
      settingsBanner = { tone: 'danger', message: err?.detail || err?.message || 'Key verification failed' };
      renderBannerAndVerify();
      showToast(settingsBanner.message, 'error');
    }
  });

  container.querySelector('#setFetchModelsBtn')?.addEventListener('click', async () => {
    flushCurrentProviderToDraft();
    settingsBanner = null;
    const meta = findProviderMeta(activeProvider);
    const isCustom = Boolean(meta?.is_custom || activeProvider.toLowerCase() === 'custom');
    if (isCustom) {
      const check = validateCustomBaseUrlClient(draft.custom_base_url);
      if (!check.valid) {
        settingsBanner = { tone: 'danger', message: check.error };
        renderBannerAndVerify();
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
      isDirty = true;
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
        modelStatsHint.textContent = `Showing ${list.length} of ${res.total_count ?? list.length} models (${res.recommended_count ?? list.length} vision-recommended)`;
      }
      settingsBanner = { tone: 'success', message: `Loaded ${list.length} model(s) from ${activeProvider}` };
      renderBannerAndVerify();
    } catch (err) {
      settingsBanner = { tone: 'danger', message: err?.detail || err?.message || 'Failed to fetch models' };
      renderBannerAndVerify();
      showToast(settingsBanner.message, 'error');
    }
  });

  container.querySelector('#setSaveBtn')?.addEventListener('click', async () => {
    flushCurrentProviderToDraft();
    settingsBanner = null;
    const check = validateCustomBaseUrlClient(draft.custom_base_url);
    if (!check.valid) {
      settingsBanner = { tone: 'danger', message: check.error };
      renderBannerAndVerify();
      showToast(check.error, 'error');
      return;
    }

    const payload = {
      provider: activeProvider,
      custom_base_url: draft.custom_base_url || '',
      model: draft.selected_model_by_provider?.[activeProvider] || draft.model || '',
      api_keys_by_provider: draft.api_keys_by_provider || {},
      models_by_provider: draft.models_by_provider || {},
      selected_model_by_provider: draft.selected_model_by_provider || {},
      vision_max_edge_px: maxEdgeStepper.getValue(),
      vision_jpeg_quality: jpegQualityStepper.getValue(),
      country_123rf: countryInput?.value?.trim() || 'ID'
    };

    try {
      const res = await api.saveSettings(payload);
      isDirty = false;
      if (res?.settings) {
        draft = cloneSettingsDraft(res.settings);
        activeProvider = draft.provider || activeProvider;
        store.setSettings(res.settings);
      }
      const providersRes = await api.getProviders().catch(() => null);
      if (providersRes?.providers) {
        store.patch({ providers: providersRes.providers });
      }
      settingsBanner = { tone: 'success', message: 'Settings persisted securely.' };
      hydrateProviderControls(activeProvider);
      hydrateNonProviderControls();
      renderBannerAndVerify();
      showToast('Settings saved', 'success');
    } catch (err) {
      settingsBanner = { tone: 'danger', message: err?.detail || err?.message || 'Failed to save settings' };
      renderBannerAndVerify();
      showToast(settingsBanner.message, 'error');
    }
  });

  container.querySelector('#setImportLegacyBtn')?.addEventListener('click', async () => {
    const filePath = await globalThis.window?.rjMeta?.selectFile?.(['json']);
    if (!filePath) {
      return;
    }
    try {
      const res = await api.importLegacySettings({ source_path: filePath, overwrite: true });
      isDirty = false;
      if (res?.settings) {
        draft = cloneSettingsDraft(res.settings);
        activeProvider = draft.provider || 'Gemini';
        store.setSettings(res.settings);
        providerSelect.setValue(activeProvider, true);
        hydrateProviderControls(activeProvider);
        hydrateNonProviderControls();
      }
      const providersRes = await api.getProviders().catch(() => null);
      if (providersRes?.providers) {
        store.patch({ providers: providersRes.providers });
      }
      settingsBanner = {
        tone: 'success',
        message: `Imported ${res.imported_keys?.length ?? 0} setting(s) from legacy config.`
      };
      renderBannerAndVerify();
      showToast(settingsBanner.message, 'success');
    } catch (err) {
      settingsBanner = { tone: 'danger', message: err?.detail || err?.message || 'Legacy import failed' };
      renderBannerAndVerify();
      showToast(settingsBanner.message, 'error');
    }
  });

  container.querySelector('#setOpenLogsBtn')?.addEventListener('click', async () => {
    try {
      await api.openLogsFolder();
    } catch (err) {
      showToast(err?.detail || err?.message || 'Failed to open logs folder', 'error');
    }
  });

  container.querySelector('#setRefreshToolsBtn')?.addEventListener('click', () => {
    toolsErrorMsg = '';
    void refreshToolsStatus();
  });

  void refreshToolsStatus();

  return () => {
    cleanupFns.forEach((fn) => fn());
  };
}
