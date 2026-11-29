import assert from 'node:assert/strict';
import test from 'node:test';
import { installDomGlobals } from './_dom_shim.mjs';
import { AppStore } from '../../frontend/state.js';
import { SettingsAutosave } from '../../frontend/services/settings_autosave.js';
import { ThumbnailLoader } from '../../frontend/services/thumbnail_loader.js';
import { CustomSelect } from '../../frontend/components/custom_select.js';
import { mountWorkspacePage } from '../../frontend/pages/workspace.js';
import { mountResultsPage } from '../../frontend/pages/results.js';
import { mountLogsPage } from '../../frontend/pages/logs.js';
import { mountSettingsPage } from '../../frontend/pages/settings.js';
import { BridgeApiError } from '../../frontend/services/api_bridge.js';

function createMockCtx(dom, overrides = {}) {
  const store = new AppStore();
  store.setSettings({
    output_dir: 'C:\\Out',
    provider: 'Custom',
    custom_base_url: 'http://127.0.0.1:11434/v1',
    api_keys_by_provider: { Custom: ['key-custom-1'] },
    models_by_provider: { Custom: ['vision-alpha', 'vision-beta'] },
    selected_model_by_provider: { Custom: 'vision-alpha' },
    csv_export_platforms: ['adobe_stock', 'shutterstock', '123rf']
  });
  store.patch({
    bridgeStatus: 'connected',
    providers: [
      { name: 'Gemini', requires_key: true, has_key: false, is_custom: false, selected_model: '' },
      { name: 'Custom', requires_key: true, has_key: true, is_custom: true, custom_base_url: 'http://127.0.0.1:11434/v1', selected_model: 'vision-alpha' }
    ],
    dependencies: {
      exiftool: { installed: true, version: '12.99', path: 'C:\\Tools\\exiftool.exe', source: 'appdata' },
      ghostscript: { installed: false, version: '', path: null, source: null },
      ffmpeg: { installed: false, version: '', path: null, source: null }
    },
    downloadStatus: {
      exiftool: { status: 'idle', progress: '0%', error: null },
      ghostscript: { status: 'downloading', progress: '42%', error: null },
      ffmpeg: { status: 'idle', progress: '0%', error: null }
    },
    jobs: []
  });

  const savedPatches = [];
  const api = {
    async saveSettings(payload) {
      savedPatches.push(payload);
      return { settings: { ...store.getState().settings, ...payload } };
    },
    async getProviders() {
      return { providers: store.getState().providers };
    },
    async inspectSources() {
      return {
        files: [
          { path: 'C:\\In\\logo.svg', filename: 'logo.svg', extension: '.svg', media_type: 'vector', size_bytes: 1024 },
          { path: 'C:\\In\\clip.mp4', filename: 'clip.mp4', extension: '.mp4', media_type: 'video', size_bytes: 4096 }
        ],
        unsupported_count: 0
      };
    },
    async validateFolders() {
      return { valid: true, errors: [], warnings: [], output_writable: true };
    },
    async fetchThumbnailBlob() {
      return { ok: true, type: 'image/jpeg' };
    },
    async createJob(body) {
      const job = {
        id: 1,
        job_uid: 'job-1',
        status: body.auto_start ? 'running' : 'pending',
        source_paths: body.source_paths || [],
        output_dir: body.output_dir || 'C:\\Out',
        total_items: 2,
        completed_items: 0,
        failed_items: 0,
        skipped_items: 0,
        cancelled_items: 0
      };
      const items = [
        { id: 11, job_id: 1, filename: 'logo.svg', source_path: 'C:\\In\\logo.svg', output_path: 'C:\\Out\\logo.svg', media_type: 'vector', status: 'ready', exif_status: 'pending', size_bytes: 1024, title: '', description: '', keywords: [] },
        { id: 12, job_id: 1, filename: 'clip.mp4', source_path: 'C:\\In\\clip.mp4', output_path: 'C:\\Out\\clip.mp4', media_type: 'video', status: 'ready', exif_status: 'pending', size_bytes: 4096, title: '', description: '', keywords: [] }
      ];
      return { job, items };
    },
    async stopJob() {
      return { ok: true };
    },
    async listJobs() {
      return { jobs: store.getState().jobs };
    },
    async listJobItems(jobId) {
      return {
        items: store.getState().results.items,
        total: store.getState().results.items.length,
        job_id: jobId
      };
    },
    async getJobExports() {
      return { files: store.getState().results.exports || [] };
    },
    async patchAsset(id, body) {
      const existing = store.getState().results.items.find((it) => it.id === id) || {};
      return {
        ...existing,
        ...body,
        exif_status: body.re_embed_exif ? 'exif_ok' : existing.exif_status || 'pending'
      };
    },
    async exportJobCsvs() {
      return { ok: true, exported_files: { adobe_stock: 'C:\\Out\\adobe_stock_export.csv' }, failed_platforms: [] };
    },
    async deleteJob() {
      return { deleted: true };
    },
    async getDependencies() {
      return store.getState().dependencies;
    },
    async getDownloadStatus() {
      return store.getState().downloadStatus;
    },
    async downloadTool() {
      return { started: true };
    },
    async openLogsFolder() {
      return { status: 'ok' };
    },
    async importLegacySettings(body) {
      return { imported: true, settings: { ...store.getState().settings, country_123rf: 'GB', legacy_payload: body } };
    },
    ...overrides.api
  };

  const autosave = new SettingsAutosave({ api, store, delayMs: 25 });
  const thumbnailLoader = new ThumbnailLoader({ api });
  const navCalls = [];
  const router = {
    navigate: (route) => {
      navCalls.push(route);
      store.patch({ route });
    }
  };
  const refreshAll = async () => {};

  return {
    store,
    api,
    autosave,
    thumbnailLoader,
    router,
    refreshAll,
    savedPatches,
    navCalls,
    dom
  };
}

test('CustomSelect filters items and updates selected value cleanly', () => {
  const dom = installDomGlobals();
  try {
    const host = dom.document.createElement('div');
    dom.document.body.appendChild(host);
    const changes = [];
    const select = new CustomSelect(host, {
      id: 'csTest',
      items: [
        { value: 'Gemini', label: 'Gemini' },
        { value: 'Custom', label: 'Custom OpenAI-Compat' }
      ],
      value: 'Gemini',
      searchable: true,
      onChange: (val) => changes.push(val)
    });

    host.querySelector('.custom-select-trigger').click();
    const options = host.querySelectorAll('.custom-select-option');
    assert.equal(options.length, 2);
    options[1].click();
    assert.equal(select.getValue(), 'Custom');
    assert.deepEqual(changes, ['Custom']);
    select.destroy();
  } finally {
    dom.cleanup();
  }
});

test('CustomSelect enforces single-open registry, outside-click dismissal, and modal/viewport dropup & align-right positioning', () => {
  const dom = installDomGlobals();
  try {
    const doc = dom.document;
    const modalDialog = doc.createElement('div');
    modalDialog.className = 'modal-dialog';
    modalDialog.getBoundingClientRect = () => ({ top: 60, left: 200, right: 1080, bottom: 700, width: 880, height: 640 });

    const hostA = doc.createElement('div');
    const hostB = doc.createElement('div');
    modalDialog.appendChild(hostA);
    modalDialog.appendChild(hostB);
    doc.body.appendChild(modalDialog);

    const items = Array.from({ length: 8 }, (_, idx) => ({ value: `opt-${idx}`, label: `Option ${idx}` }));
    const selectA = new CustomSelect(hostA, { items, value: 'opt-0' });
    const selectB = new CustomSelect(hostB, { items, value: 'opt-1', searchable: true });

    selectA.triggerBtn.getBoundingClientRect = () => ({ top: 120, left: 240, right: 440, bottom: 152, width: 200, height: 32 });
    selectB.triggerBtn.getBoundingClientRect = () => ({ top: 630, left: 900, right: 1060, bottom: 662, width: 160, height: 32 });
    selectB.menuEl.getBoundingClientRect = () => ({ top: 0, left: 0, right: 240, bottom: 240, width: 240, height: 240 });

    assert.equal(CustomSelect.instances.has(selectA), true);
    assert.equal(CustomSelect.instances.has(selectB), true);

    selectA.triggerBtn.click();
    assert.equal(selectA.isOpen, true);
    assert.equal(selectB.isOpen, false);

    // Opening B closes A automatically and activates modal dropup + align-right positioning
    selectB.triggerBtn.click();
    assert.equal(selectA.isOpen, false);
    assert.equal(selectB.isOpen, true);
    assert.equal(selectB.menuEl.classList.contains('is-dropup'), true);
    assert.equal(selectB.menuEl.classList.contains('is-align-right'), true);
    assert.ok(selectB.listEl.style.maxHeight.endsWith('px'));

    // Outside click dismisses open dropdown cleanly and close resets directional classes
    doc.body.click();
    assert.equal(selectB.isOpen, false);
    assert.equal(selectB.menuEl.classList.contains('is-dropup'), false);
    assert.equal(selectB.menuEl.classList.contains('is-align-right'), false);
    assert.equal(selectB.listEl.style.maxHeight, '');

    selectA.destroy();
    selectB.destroy();
    assert.equal(CustomSelect.instances.has(selectA), false);
    assert.equal(CustomSelect.instances.has(selectB), false);
  } finally {
    dom.cleanup();
  }
});

test('mountWorkspacePage supports multi-source staging, List/Grid thumbnails, AI config preservation, preview modal, and footer state machine', async () => {
  const dom = installDomGlobals({
    rjMeta: {
      selectFiles: async () => ['C:\\In\\logo.svg', 'C:\\In\\clip.mp4'],
      selectFolders: async () => [],
      selectFolder: async () => 'C:\\Out',
      openPath: async () => true
    }
  });
  try {
    const ctx = createMockCtx(dom);
    const unmount = mountWorkspacePage(dom.document.getElementById('appViewRoot'), ctx);
    const doc = dom.document;

    assert.ok(doc.getElementById('wsDropzone'));
    assert.equal(doc.querySelector('.log-drawer'), null);
    assert.equal(doc.getElementById('wsStartBtn').disabled, true);

    doc.getElementById('wsDropAddFilesBtn').click();
    await new Promise((r) => setTimeout(r, 30));

    assert.equal(doc.querySelectorAll('#wsQueueHost .hud-queue-row').length, 2);
    assert.equal(doc.getElementById('wsStartBtn').disabled, false);

    doc.getElementById('wsViewGridBtn').click();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(doc.querySelectorAll('#wsQueueHost .studio-grid-card').length, 2);
    doc.getElementById('wsViewListBtn').click();
    await new Promise((r) => setTimeout(r, 20));

    // Double-click staged item opens read-only preview modal with Show in Gallery disabled while ready
    doc.querySelector('#wsQueueHost .hud-queue-row').dispatchEvent({ type: 'dblclick', bubbles: true });
    assert.equal(doc.getElementById('modalRoot').hidden, false);
    assert.equal(doc.getElementById('wsPreviewShowGalleryBtn').disabled, true);
    doc.getElementById('wsPreviewCloseBtn').click();

    // Custom -> Gemini -> Custom retains URL & keys and triggers debounced autosave
    const geminiOpt = doc.querySelector('#wsProviderSelectHost [data-value="Gemini"]');
    geminiOpt.click();
    assert.equal(doc.getElementById('wsCustomUrlInput').disabled, true);
    doc.querySelector('#wsProviderSelectHost [data-value="Custom"]').click();
    assert.equal(doc.getElementById('wsCustomUrlInput').value, 'http://127.0.0.1:11434/v1');
    assert.equal(doc.getElementById('wsApiKeysInput').value, 'key-custom-1');

    await ctx.autosave.flush();
    assert.ok(ctx.savedPatches.length >= 1);

    // State machine: Running (Stop) -> Stopping (Stopping + Force Stop) -> Completed (Clear + Reset) -> Gallery link
    ctx.store.setActiveJob(
      { id: 1, status: 'running', source_paths: ['C:\\In\\logo.svg'], completed_items: 0, total_items: 2 },
      [{ id: 11, job_id: 1, filename: 'logo.svg', media_type: 'vector', status: 'running', output_path: 'C:\\Out\\logo.svg' }]
    );
    assert.ok(doc.getElementById('wsStopBtn'));
    assert.ok(doc.querySelector('#wsQueueHost .row-border-glow'));

    ctx.store.applyWsEvent({ type: 'job_stopping', job_id: 1 });
    assert.ok(doc.getElementById('wsStoppingBtn'));
    assert.ok(doc.getElementById('wsForceStopBtn'));

    ctx.store.applyWsEvent({ type: 'job_finished', job_id: 1, status: 'completed', completed_items: 2 });
    await new Promise((r) => setTimeout(r, 20));
    ctx.store.applyWsEvent({ type: 'item_update', job_id: 1, item_id: 11, status: 'completed', title: 'Minimal Teal Badge' });
    assert.ok(doc.getElementById('wsClearBtn'));
    assert.ok(doc.getElementById('wsResetBtn'));

    doc.querySelector('#wsQueueHost .hud-queue-row').dispatchEvent({ type: 'dblclick', bubbles: true });
    assert.equal(doc.getElementById('wsPreviewShowGalleryBtn').disabled, false);
    doc.getElementById('wsPreviewShowGalleryBtn').click();
    assert.equal(ctx.navCalls.includes('results'), true);
    assert.equal(ctx.store.getState().results.focusItemId, 11);

    doc.getElementById('wsResetBtn').click();
    assert.equal(ctx.store.getState().workspace.stagedFiles[0].status, 'ready');
    assert.ok(doc.getElementById('wsStartBtn'));

    unmount();
    ctx.autosave.dispose();
  } finally {
    dom.cleanup();
  }
});

test('mountResultsPage supports Gallery/CSV bidirectional sync, keyword chips, EXIF re-embed, synced emerald cards, and 423 retry modal', async () => {
  const dom = installDomGlobals();
  try {
    let lockFirstExport = true;
    const patchCalls = [];
    const exportCalls = [];
    let currentExports = [
      { platform: 'adobe_stock', filename: 'adobe_stock_export.csv', path: 'C:\\Out\\adobe_stock_export.csv', exists: true, size_bytes: 512, needs_reexport: false },
      { platform: 'shutterstock', filename: 'shutterstock_export.csv', path: 'C:\\Out\\shutterstock_export.csv', exists: true, size_bytes: 256, needs_reexport: false }
    ];

    const ctx = createMockCtx(dom, {
      api: {
        async patchAsset(id, body) {
          patchCalls.push({ id, body });
          currentExports = currentExports.map((e) => ({ ...e, needs_reexport: true }));
          const existing = ctx.store.getState().results.items.find((it) => it.id === id) || {};
          return {
            ...existing,
            ...body,
            exif_status: body.re_embed_exif ? 'exif_ok' : existing.exif_status
          };
        },
        async getJobExports() {
          return { files: currentExports };
        },
        async exportJobCsvs(jobId, body) {
          exportCalls.push({ jobId, body });
          if (lockFirstExport) {
            lockFirstExport = false;
            throw new BridgeApiError('Locked', {
              status: 423,
              code: 'CSV_FILE_LOCKED',
              detail: 'CSV file held open by Excel',
              payload: {
                code: 'CSV_FILE_LOCKED',
                locked_files: [{ platform: 'adobe_stock', filename: 'adobe_stock_export.csv' }]
              }
            });
          }
          currentExports = currentExports.map((e) => ({ ...e, needs_reexport: false, size_bytes: 640 }));
          return { ok: true, exported_files: { adobe_stock: 'C:\\Out\\adobe_stock_export.csv' }, failed_platforms: [] };
        }
      }
    });

    ctx.store.patch({
      jobs: [{ id: 1, status: 'completed', output_dir: 'C:\\Out', completed_items: 1, total_items: 1 }]
    });
    ctx.store.patchResults({
      selectedJobId: 1,
      items: [{
        id: 21,
        job_id: 1,
        filename: 'photo.jpg',
        output_path: 'C:\\Out\\photo.jpg',
        media_type: 'image',
        status: 'completed',
        exif_status: 'pending',
        size_bytes: 2048,
        title: 'Initial Title',
        description: 'Initial description text',
        keywords: ['initial'],
        adobe_category_id: '8',
        shutterstock_category: 'Objects'
      }],
      total: 1,
      exports: currentExports
    });

    const unmount = mountResultsPage(dom.document.getElementById('appViewRoot'), ctx);
    const doc = dom.document;
    await new Promise((r) => setTimeout(r, 30));

    // Double-click Gallery card -> ItemDetailModal -> add chip + Raw CSV sync + Save & Re-embed EXIF
    doc.querySelector('#resGalleryViewHost .gallery-card').dispatchEvent({ type: 'dblclick', bubbles: true });
    const chipInput = doc.getElementById('modalKwChipInput');
    chipInput.value = 'vector badge';
    chipInput.dispatchEvent({ type: 'keydown', key: 'Enter', bubbles: true });
    doc.querySelector('#modalKwModeSeg [data-value="raw"]').click();
    assert.ok(doc.getElementById('modalKwRawInput').value.includes('vector badge'));

    doc.getElementById('modalTitleInput').value = 'Updated Modal Title';
    doc.getElementById('modalSaveEmbedBtn').click();
    await new Promise((r) => setTimeout(r, 30));

    assert.equal(patchCalls[0].body.re_embed_exif, true);
    assert.deepEqual(patchCalls[0].body.keywords, ['initial', 'vector badge']);
    assert.equal(doc.querySelector('#resGalleryViewHost .gallery-card-subtitle').textContent, 'Updated Modal Title');

    // Switch to CSV tab: verify inline sync, dirty badge, emerald toggle card sync, and 423 retry modal
    doc.getElementById('resTabCsvBtn').click();
    const inlineTitle = doc.querySelector('#resCsvTbody [data-csv-field="title"]');
    assert.equal(inlineTitle.value, 'Updated Modal Title');

    inlineTitle.value = 'Synced Back To Gallery';
    inlineTitle.dispatchEvent({ type: 'change', bubbles: true });
    await new Promise((r) => setTimeout(r, 30));

    assert.ok(doc.body.innerHTML.includes('Needs Re-export'));
    doc.getElementById('resTabGalleryBtn').click();
    assert.equal(doc.querySelector('#resGalleryViewHost .gallery-card-subtitle').textContent, 'Synced Back To Gallery');

    doc.getElementById('resTabCsvBtn').click();
    const adobeCard = doc.querySelector('[data-platform-card="adobe_stock"]');
    assert.equal(adobeCard.classList.contains('is-active'), true);

    doc.querySelector('[data-platform-card="shutterstock"]').click();
    await ctx.autosave.flush();
    assert.equal(ctx.store.getState().settings.csv_export_platforms.includes('shutterstock'), false);

    doc.getElementById('resExportCsvBtn').click();
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(doc.getElementById('modalRoot').hidden, false);
    assert.equal(doc.getElementById('dialogConfirmBtn').textContent.trim(), 'Retry Export');

    doc.getElementById('dialogConfirmBtn').click();
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(doc.getElementById('modalRoot').hidden, true);
    assert.equal(exportCalls.length, 2);

    unmount();
    ctx.autosave.dispose();
  } finally {
    dom.cleanup();
  }
});

test('mountLogsPage filters entries, copies to clipboard, clears, and routes to Settings External Tools tab', async () => {
  const dom = installDomGlobals();
  try {
    const ctx = createMockCtx(dom);
    ctx.store.appendLog({ job_id: 1, level: 'INFO', timestamp: '2026-11-29T12:00:00Z', message: 'Info line' });
    ctx.store.appendLog({ job_id: 1, level: 'ERROR', timestamp: '2026-11-29T12:00:01Z', message: 'Error line' });

    const unmount = mountLogsPage(dom.document.getElementById('appViewRoot'), ctx);
    const doc = dom.document;
    assert.equal(doc.querySelectorAll('#logsViewport .log-line').length, 2);

    doc.querySelector('#logsLevelSegmented [data-value="ERROR"]').click();
    assert.equal(doc.querySelectorAll('#logsViewport .log-line').length, 1);

    doc.getElementById('logsCopyBtn').click();
    await new Promise((r) => setTimeout(r, 15));
    assert.ok(dom.copiedTexts[0].includes('Error line'));

    doc.getElementById('logsOpenSettingsToolsBtn').click();
    assert.equal(ctx.store.getState().settingsTab, 'tools');
    assert.equal(ctx.navCalls.includes('settings'), true);

    doc.getElementById('logsClearBtn').click();
    assert.equal(ctx.store.getState().logs.length, 0);

    unmount();
  } finally {
    dom.cleanup();
  }
});

test('mountSettingsPage renders 2 tabs with autosave, .rc-dep-table progress, Open Logs, legacy import payload, and zero AI/Save buttons', async () => {
  const dom = installDomGlobals({
    rjMeta: {
      selectFile: async () => 'C:\\Legacy\\rjmetadata_config.json'
    }
  });
  try {
    let legacyPayload = null;
    let logsFolderOpened = false;
    const ctx = createMockCtx(dom, {
      api: {
        async importLegacySettings(body) {
          legacyPayload = body;
          return { imported: true, settings: { ...ctx.store.getState().settings, country_123rf: 'JP' } };
        },
        async openLogsFolder() {
          logsFolderOpened = true;
          return { status: 'ok' };
        }
      }
    });

    const unmount = mountSettingsPage(dom.document.getElementById('appViewRoot'), ctx);
    const doc = dom.document;

    assert.equal(doc.getElementById('setVisionPane').hidden, false);
    assert.equal(doc.getElementById('setToolsPane').hidden, true);
    assert.equal(doc.querySelector('[data-provider-card]'), null);
    assert.equal(doc.querySelector('#setSaveBtn'), null);

    const countryInput = doc.getElementById('setCountry123rfInput');
    countryInput.value = 'uk';
    countryInput.dispatchEvent({ type: 'input', bubbles: true });
    await ctx.autosave.flush();
    assert.equal(ctx.store.getState().settings.country_123rf, 'UK');
    assert.equal(doc.getElementById('setAutosavePill').dataset.state, 'saved');

    doc.getElementById('setImportLegacyBtn').click();
    await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(legacyPayload, { source_path: 'C:\\Legacy\\rjmetadata_config.json', overwrite: true });

    doc.getElementById('setTabToolsBtn').click();
    assert.equal(doc.getElementById('setToolsPane').hidden, false);
    assert.equal(doc.querySelectorAll('#setDepsTbody [data-tool-row]').length, 3);
    assert.ok(doc.getElementById('setDepsTbody').innerHTML.includes('Installing 42%'));

    doc.getElementById('setOpenLogsBtn').click();
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(logsFolderOpened, true);

    unmount();
    ctx.autosave.dispose();
  } finally {
    dom.cleanup();
  }
});
