import test from 'node:test';
import assert from 'node:assert/strict';

import { installDomGlobals } from './_dom_shim.mjs';
import { CustomSelect } from '../../frontend/components/custom_select.js';
import {
  mountSegmentedControl,
  mountStepper,
  mountSwitch
} from '../../frontend/components/custom_controls.js';
import { openItemDetailModal } from '../../frontend/components/item_detail_modal.js';
import { AppStore } from '../../frontend/state.js';
import { AppRouter } from '../../frontend/router.js';
import { BridgeApiError } from '../../frontend/services/api_bridge.js';
import { mountSettingsPage } from '../../frontend/pages/settings.js';
import { mountWorkspacePage } from '../../frontend/pages/workspace.js';
import { mountResultsPage } from '../../frontend/pages/results.js';

function createSampleProviders() {
  return [
    { id: 'gemini', name: 'Gemini', base_url: 'https://gemini.invalid/v1beta/openai', requires_api_key: true, is_custom: false, has_saved_keys: true, saved_key_count: 1, selected_model: 'test-vision-model', cached_models_count: 1 },
    { id: 'openai', name: 'OpenAI', base_url: 'https://openai.invalid/v1', requires_api_key: true, is_custom: false, has_saved_keys: false, saved_key_count: 0, selected_model: '', cached_models_count: 0 },
    { id: 'custom', name: 'Custom', base_url: '', requires_api_key: false, is_custom: true, has_saved_keys: false, saved_key_count: 0, selected_model: '', cached_models_count: 0 }
  ];
}

test('CustomSelect filters items, handles keyboard ArrowDown+Enter, and closes on outside click', () => {
  const dom = installDomGlobals();
  try {
    const host = dom.document.createElement('div');
    dom.document.body.appendChild(host);
    const changes = [];
    const sel = new CustomSelect(host, {
      searchable: true,
      items: [
        { value: 'alpha', label: 'Alpha Vision' },
        { value: 'beta', label: 'Beta Fast' },
        { value: 'gamma', label: 'Gamma Pro' }
      ],
      value: 'alpha',
      onChange: (val) => changes.push(val)
    });

    sel.open();
    assert.equal(sel.isOpen, true);
    sel.searchInput.value = 'gamma';
    sel.searchInput.dispatchEvent({ type: 'input', target: sel.searchInput });
    assert.equal(host.querySelectorAll('.custom-select-option').length, 1);

    sel.searchInput.dispatchEvent({ type: 'keydown', key: 'ArrowDown' });
    sel.searchInput.dispatchEvent({ type: 'keydown', key: 'Enter' });
    assert.equal(sel.getValue(), 'gamma');
    assert.deepEqual(changes, ['gamma']);
    assert.equal(sel.isOpen, false);

    sel.open();
    assert.equal(sel.isOpen, true);
    dom.document.dispatchEvent({ type: 'click', target: dom.document.body });
    assert.equal(sel.isOpen, false);
    sel.destroy();
  } finally {
    dom.cleanup();
  }
});

test('custom controls clamp stepper bounds, toggle switch, and switch segmented modes', () => {
  const dom = installDomGlobals();
  try {
    const host = dom.document.createElement('div');
    const stepChanges = [];
    const stepper = mountStepper(host, { min: 1, max: 10, value: 9, onChange: (v) => stepChanges.push(v) });
    const btns = host.querySelectorAll('.stepper-btn');
    btns[1].click();
    assert.equal(stepper.getValue(), 10);
    btns[1].click();
    assert.equal(stepper.getValue(), 10);
    assert.deepEqual(stepChanges, [10]);

    const swHost = dom.document.createElement('div');
    let checked = false;
    const sw = mountSwitch(swHost, { label: 'Auto', checked: false, onChange: (v) => { checked = v; } });
    swHost.querySelector('.switch-btn').click();
    assert.equal(checked, true);
    assert.equal(sw.getChecked(), true);

    const segHost = dom.document.createElement('div');
    let segVal = 'Balanced';
    mountSegmentedControl(segHost, {
      items: ['Detailed', 'Balanced', 'Custom'],
      value: 'Balanced',
      onChange: (v) => { segVal = v; }
    });
    segHost.querySelector('[data-value="Custom"]').click();
    assert.equal(segVal, 'Custom');
  } finally {
    dom.cleanup();
  }
});

test('ItemDetailModal uses 19 Shutterstock video categories, honors read-only lock, and saves edited keywords', async () => {
  const dom = installDomGlobals();
  try {
    const item = {
      id: 55,
      job_id: 2,
      filename: 'AerialClip.mp4',
      media_type: 'video',
      status: 'completed',
      exif_status: 'written',
      retry_count: 0,
      title: 'Aerial mountain lake view',
      description: 'Calm alpine reflection at sunrise',
      keywords: ['aerial lake', 'mountain valley'],
      adobe_category_id: '11',
      shutterstock_category: 'Nature'
    };

    const lockedModal = openItemDetailModal({ item, jobLocked: true, onSave: async () => {} });
    assert.equal(dom.document.getElementById('itemModalSaveBtn').disabled, true);
    assert.equal(dom.document.getElementById('itemModalTitleInput').disabled, true);
    // Video item excludes image-only Abstract category -> 19 video + 1 "None" option = 20
    const shutterOpts = dom.document.querySelectorAll('#itemModalShutterHost .custom-select-option');
    assert.equal(shutterOpts.length, 20);
    assert.ok(!shutterOpts.some((el) => el.dataset.value === 'Abstract'));
    lockedModal.close();

    let savedPayload = null;
    openItemDetailModal({
      item,
      jobLocked: false,
      onSave: async (_id, payload) => {
        savedPayload = payload;
      }
    });
    const kwEl = dom.document.getElementById('itemModalKeywordsInput');
    assert.equal(kwEl.value, 'aerial lake, mountain valley');
    kwEl.value = 'aerial lake, Sports/Recreation, sunrise mist';
    kwEl.dispatchEvent({ type: 'input', target: kwEl });
    assert.equal(dom.document.getElementById('itemModalKeywordsStats').textContent, '3 keywords');

    dom.document.getElementById('itemModalSaveBtn').click();
    await new Promise((r) => setTimeout(r, 10));
    assert.deepEqual(savedPayload.keywords, ['aerial lake', 'Sports/Recreation', 'sunrise mist']);
  } finally {
    dom.cleanup();
  }
});

test('Settings page preserves custom URL/models across provider switches, fetches models, and surfaces SSRF/409 errors', async () => {
  const dom = installDomGlobals();
  try {
    const store = new AppStore();
    store.patch({
      providers: createSampleProviders(),
      dependencies: {
        exiftool: { installed: true, source: 'path', path: 'exiftool', version: '13.64', required: false },
        ghostscript: { installed: false, source: 'missing', path: null, version: '', required: false },
        ffmpeg: { installed: false, source: 'missing', path: null, version: '', required: false }
      },
      downloadStatus: {
        exiftool: { status: 'idle', progress: '0%' },
        ghostscript: { status: 'idle', progress: '0%' },
        ffmpeg: { status: 'idle', progress: '0%' }
      }
    });
    store.setSettings({
      provider: 'Custom',
      custom_base_url: '',
      model: '',
      api_keys_by_provider: { Custom: ['raw-custom-key'] },
      models_by_provider: {},
      selected_model_by_provider: {}
    });

    const api = {
      getDependencies: async () => store.getState().dependencies,
      getDownloadStatus: async () => store.getState().downloadStatus,
      getProviders: async () => ({ providers: store.getState().providers }),
      fetchProviderModels: async () => ({
        provider: 'Custom',
        displayed_models: ['test-vision-alpha', 'test-vision-beta'],
        total_count: 2,
        recommended_count: 2
      }),
      verifyProviderKeys: async () => ({
        provider: 'Custom',
        total: 1,
        valid_count: 1,
        invalid_count: 0,
        results: [{ index: 0, masked_key: 'raw-...-key', valid: true, http_status: 200 }]
      }),
      saveSettings: async (payload) => {
        if (payload.custom_base_url.includes('169.254')) {
          throw new BridgeApiError('SSRF host rejected', {
            status: 400,
            code: 'SSRF_BLOCKED',
            detail: 'SSRF host rejected'
          });
        }
        return { status: 'ok', settings: { ...store.getState().settings, ...payload } };
      },
      downloadTool: async () => {
        throw new BridgeApiError('Download already in progress', {
          status: 409,
          detail: 'Download already in progress'
        });
      }
    };

    const viewRoot = dom.document.getElementById('appViewRoot');
    const unmount = mountSettingsPage(viewRoot, { store, api, router: { navigate: () => {} } });
    await new Promise((r) => setTimeout(r, 10));

    const urlInput = dom.document.getElementById('setCustomUrlInput');
    urlInput.value = 'https://custom.local.invalid/v1';
    urlInput.dispatchEvent({ type: 'input', target: urlInput });

    // Switch Custom -> Gemini -> Custom without losing custom_base_url or keys
    dom.document.querySelector('#setProviderSelectHost [data-value="Gemini"]').click();
    assert.equal(dom.document.getElementById('setCustomUrlInput').disabled, true);
    dom.document.querySelector('#setProviderSelectHost [data-value="Custom"]').click();
    assert.equal(dom.document.getElementById('setCustomUrlInput').value, 'https://custom.local.invalid/v1');
    assert.equal(dom.document.getElementById('setApiKeysTextarea').value, 'raw-custom-key');

    // Fetch models dynamically with zero hardcoded model names
    dom.document.getElementById('setFetchModelsBtn').click();
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(dom.document.querySelectorAll('#setModelSelectHost .custom-select-option').length, 2);

    // Verify keys renders green badge row
    dom.document.getElementById('setVerifyKeysBtn').click();
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(dom.document.querySelectorAll('#setVerifyResultsHost .key-verify-row').length, 1);

    // Trigger SSRF 400 surfacing
    urlInput.value = 'http://169.254.169.254/v1';
    urlInput.dispatchEvent({ type: 'input', target: urlInput });
    dom.document.getElementById('setSaveBtn').click();
    await new Promise((r) => setTimeout(r, 10));
    assert.ok(dom.document.getElementById('setBannerHost').textContent.includes('SSRF host rejected'));

    // Trigger tool 409 lock surfacing
    dom.document.querySelector('[data-tool="ghostscript"]').click();
    await new Promise((r) => setTimeout(r, 10));
    assert.ok(
      dom.document.getElementById('setToolsErrorBanner').textContent.includes('Download already in progress')
    );

    unmount();
  } finally {
    dom.cleanup();
  }
});

test('Workspace page handles validation, priority bounds, destructive toggle warning, batch stop/breaker, and retry', async () => {
  const dom = installDomGlobals();
  try {
    const store = new AppStore();
    store.patch({ bridgeStatus: 'connected', providers: createSampleProviders() });
    store.setSettings({
      provider: 'Gemini',
      model: 'test-vision-model',
      input_dir: 'C:/in',
      output_dir: 'C:/out',
      priority: 'Detailed'
    });

    let stopModes = [];
    let retried = false;
    const api = {
      validateFolders: async () => ({
        valid: true,
        errors: [],
        warnings: ['Ghostscript missing: EPS files require Ghostscript'],
        inventory: { total_files: 3, supported_files: 2, images: 1, vectors: 1, videos: 0, unsupported: 1 }
      }),
      createJob: async () => ({
        job: { id: 10, job_uid: 'job-010', status: 'running', total_items: 2, completed_items: 0, failed_items: 0, skipped_items: 0, cancelled_items: 0 },
        items: [{ id: 1, job_id: 10, filename: 'photo.jpg', media_type: 'image', status: 'queued', exif_status: 'pending' }],
        total_items: 2
      }),
      stopJob: async (_id, mode) => {
        stopModes.push(mode);
        return { id: 10, job_uid: 'job-010', status: 'stopping', total_items: 2, completed_items: 0, failed_items: 0, skipped_items: 0, cancelled_items: 0 };
      },
      retryFailed: async () => {
        retried = true;
        return { id: 10, job_uid: 'job-010', status: 'running', total_items: 2, completed_items: 1, failed_items: 0, skipped_items: 0, cancelled_items: 0 };
      },
      listJobs: async () => ({ jobs: [] }),
      listJobItems: async () => ({ items: [] })
    };

    const viewRoot = dom.document.getElementById('appViewRoot');
    const unmount = mountWorkspacePage(viewRoot, { store, api, router: { navigate: () => {} } });

    dom.document.getElementById('wsValidateBtn').click();
    await new Promise((r) => setTimeout(r, 10));
    assert.ok(dom.document.getElementById('wsValidationPanel').textContent.includes('Supported: 2'));

    // Priority segmented control toggles Custom bounds steppers vs Balanced
    dom.document.querySelector('#wsPrioritySegmented [data-value="Custom"]').click();
    assert.equal(dom.document.querySelector('#wsTitleMinStepper input').disabled, false);
    dom.document.querySelector('#wsPrioritySegmented [data-value="Balanced"]').click();
    assert.equal(dom.document.querySelector('#wsTitleMaxStepper input').value, '165');
    assert.equal(dom.document.querySelector('#wsTitleMaxStepper input').disabled, true);

    // Move originals switch displays inline warning
    assert.equal(dom.document.getElementById('wsMoveOriginalsWarning').hidden, true);
    dom.document.getElementById('wsMoveOriginalsSwitch').click();
    assert.equal(dom.document.getElementById('wsMoveOriginalsWarning').hidden, false);

    // Start batch, trigger stop, then simulate breaker + failed terminal item to reveal Retry Failed
    dom.document.getElementById('wsStartBatchBtn').click();
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(dom.document.getElementById('wsGracefulStopBtn').disabled, false);
    dom.document.getElementById('wsGracefulStopBtn').click();
    await new Promise((r) => setTimeout(r, 10));
    assert.deepEqual(stopModes, ['graceful']);

    store.applyWsEvent({
      type: 'circuit_breaker',
      fatal: false,
      error_code: 'RATE_LIMIT',
      reason: '3 consecutive errors',
      consecutive_failures: 3
    });
    assert.ok(dom.document.getElementById('wsCircuitBreakerHost').textContent.includes('3 consecutive errors'));

    store.applyWsEvent({ type: 'job_finished', status: 'failed', failed_items: 1, completed_items: 1 });
    assert.equal(dom.document.getElementById('wsRetryFailedBtn').hidden, false);
    dom.document.getElementById('wsRetryFailedBtn').click();
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(retried, true);

    unmount();
  } finally {
    dom.cleanup();
  }
});

test('Results page and AppRouter load items, patch assets, export CSVs, and surface PermissionError', async () => {
  const dom = installDomGlobals();
  try {
    const store = new AppStore();
    store.patch({
      jobs: [{ id: 3, job_uid: 'job-003', label: 'Batch 3', status: 'completed', output_dir: 'C:/out', completed_items: 1, total_items: 1 }]
    });
    store.patchResults({ selectedJobId: 3 });

    const sampleItems = [
      {
        id: 21,
        job_id: 3,
        filename: 'flower.jpg',
        media_type: 'image',
        status: 'completed',
        exif_status: 'written',
        title: 'Pink lotus',
        description: 'Macro bloom',
        keywords: ['lotus', 'flower'],
        adobe_category_id: '14',
        shutterstock_category: 'Nature'
      }
    ];

    const api = {
      listJobs: async () => ({ jobs: store.getState().jobs }),
      listJobItems: async () => ({ items: sampleItems, total: 1 }),
      getJobExports: async () => ({
        files: [{ platform: 'adobe_stock', filename: 'adobe_stock.csv', path: 'C:/out/adobe_stock.csv', exists: true, size_bytes: 512 }]
      }),
      exportJobCsvs: async () => ({
        ok: false,
        failed_platforms: ['shutterstock'],
        exported_files: [],
        outcomes: { shutterstock: { ok: false, error: 'PermissionError: file open in Excel' } }
      }),
      patchAsset: async (_id, patch) => ({ ...sampleItems[0], ...patch })
    };

    const viewRoot = dom.document.getElementById('appViewRoot');
    const router = new AppRouter({
      rootEl: viewRoot,
      store,
      routes: {
        workspace: () => () => {},
        results: mountResultsPage,
        settings: () => () => {}
      },
      context: { store, api }
    });
    router.navigate('results');
    await new Promise((r) => setTimeout(r, 15));

    assert.equal(dom.document.getElementById('routeBreadcrumb').textContent, 'Results & CSV Export');
    assert.equal(dom.document.querySelectorAll('#resPlatformsHost .csv-platform-row').length, 6);
    assert.equal(dom.document.querySelectorAll('#resItemsTbody tr').length, 1);

    dom.document.getElementById('resExportBtn').click();
    await new Promise((r) => setTimeout(r, 15));
    assert.ok(
      dom.document.getElementById('resExportErrorBanner').textContent.includes('PermissionError: file open in Excel')
    );

    router.navigate('unknown-hash');
    assert.equal(store.getState().route, 'workspace');
    router.stop();
  } finally {
    dom.cleanup();
  }
});
