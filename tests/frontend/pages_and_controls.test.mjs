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

test('mountWorkspacePage enforces Addendum 5 toolbar, +Add popover, Curator dual selection, pixel-space glow, pipeline_step badges, and 5-accordion Inspector', async () => {
  let filePickCalls = 0;
  let folderPickCalls = 0;
  const inspectPayloads = [];
  const createPayloads = [];
  const dom = installDomGlobals({
    rjMeta: {
      selectFiles: async () => {
        filePickCalls += 1;
        return ['C:\\In\\logo.svg', 'C:\\In\\photo.jpg'];
      },
      selectFolders: async () => {
        folderPickCalls += 1;
        return ['C:\\In\\FolderA'];
      },
      selectFolder: async () => 'C:\\Out',
      openPath: async () => true
    }
  });
  try {
    const ctx = createMockCtx(dom, {
      api: {
        async inspectSources(body) {
          inspectPayloads.push(body);
          return {
            files: [
              { path: 'C:\\In\\logo.svg', filename: 'logo.svg', extension: '.svg', media_type: 'vector', size_bytes: 1024 },
              { path: 'C:\\In\\photo.jpg', filename: 'photo.jpg', extension: '.jpg', media_type: 'image', size_bytes: 2048 },
              { path: 'C:\\In\\clip.mp4', filename: 'clip.mp4', extension: '.mp4', media_type: 'video', size_bytes: 4096 }
            ],
            unsupported_count: 0
          };
        },
        async fetchProviderModels() {
          return {
            provider: 'Custom',
            models: ['vision-alpha', 'legacy-text'],
            recommended_models: ['vision-alpha'],
            displayed_models: ['vision-alpha'],
            total_count: 2,
            recommended_count: 1
          };
        },
        async createJob(body) {
          createPayloads.push(body);
          return {
            job: {
              id: 7,
              job_uid: 'job-7',
              status: 'running',
              source_paths: body.source_paths || [],
              output_dir: body.output_dir || 'C:\\Out',
              total_items: 3,
              completed_items: 0,
              failed_items: 0,
              skipped_items: 0,
              cancelled_items: 0
            },
            items: [
              { id: 71, job_id: 7, filename: 'logo.svg', media_type: 'vector', status: 'running', pipeline_step: 'prepare_media', exif_status: 'pending' },
              { id: 72, job_id: 7, filename: 'photo.jpg', media_type: 'image', status: 'running', pipeline_step: 'ai_completion', exif_status: 'pending' },
              { id: 73, job_id: 7, filename: 'clip.mp4', media_type: 'video', status: 'ready', exif_status: 'pending' }
            ]
          };
        }
      }
    });

    const unmount = mountWorkspacePage(dom.document.getElementById('appViewRoot'), ctx);
    const doc = dom.document;

    // 1. Removed #wsProgressStrip & #wsRecursiveSwitch
    assert.equal(doc.getElementById('wsProgressStrip'), null);
    assert.equal(doc.getElementById('wsRecursiveSwitch'), null);
    assert.equal(doc.getElementById('wsSelectedCountBadge'), null);
    assert.equal(doc.getElementById('wsQuickPlatformsCount'), null);
    assert.equal(doc.body.innerHTML.includes('Synced CSV Platforms'), false);

    // 2. 5 Inspector accordions order & defaults
    const boxes = doc.querySelectorAll('#wsInspector .hud-section-box[data-section]');
    assert.deepEqual(boxes.map((b) => b.dataset.section), ['output', 'ai', 'prompt', 'pipeline', 'csv']);
    assert.equal(boxes[0].classList.contains('is-open'), true);
    assert.equal(boxes[1].classList.contains('is-open'), true);
    assert.equal(boxes[2].classList.contains('is-open'), false);
    assert.equal(boxes[3].classList.contains('is-open'), false);
    assert.equal(boxes[4].classList.contains('is-open'), false);

    // 3. AI Engine side-by-side Provider + Endpoint & Select Model .rj-btn-link + refresh button
    const aiSection = boxes[1];
    assert.ok(aiSection.querySelector('.settings-two-col #wsProviderSelectHost'));
    assert.ok(aiSection.querySelector('.settings-two-col #wsCustomUrlInput'));
    const toggleBtn = doc.getElementById('wsModelFilterToggleBtn');
    assert.equal(toggleBtn.classList.contains('rj-btn-link'), true);
    assert.equal(toggleBtn.textContent, 'Show all');

    const fetchBtn = doc.getElementById('wsFetchModelsBtn');
    const fetchPromise = fetchBtn.click();
    assert.equal(fetchBtn.classList.contains('is-spinning'), true);
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(fetchBtn.classList.contains('is-spinning'), false);
    assert.equal(toggleBtn.textContent, '1 rec \u00b7 Show all (2)');
    toggleBtn.click();
    assert.equal(toggleBtn.textContent, '2 loaded \u00b7 Recommended (1)');
    assert.equal(doc.querySelectorAll('#wsModelSelectHost .custom-select-option').length, 2);
    toggleBtn.click();
    assert.equal(toggleBtn.textContent, '1 rec \u00b7 Show all (2)');
    assert.equal(doc.querySelectorAll('#wsModelSelectHost .custom-select-option').length, 1);
    void fetchPromise;

    // 4. Toolbar + Add popover closes open CustomSelect, dismisses on outside click, and routes Add Files / Add Folder
    const providerTrigger = doc.querySelector('#wsProviderSelectHost .custom-select-trigger');
    providerTrigger.click();
    assert.equal(doc.querySelector('#wsProviderSelectHost .custom-select').classList.contains('is-open'), true);
    const addMenuBtn = doc.getElementById('wsAddMenuBtn');
    const addPopover = doc.getElementById('wsAddPopover');
    assert.equal(addPopover.hidden, true);
    addMenuBtn.click();
    assert.equal(addPopover.hidden, false);
    assert.equal(doc.querySelector('#wsProviderSelectHost .custom-select').classList.contains('is-open'), false);

    doc.body.click();
    assert.equal(addPopover.hidden, true);

    addMenuBtn.click();
    doc.getElementById('wsAddFilesBtn').click();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(filePickCalls, 1);
    assert.equal(addPopover.hidden, true);

    addMenuBtn.click();
    doc.getElementById('wsAddFolderBtn').click();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(folderPickCalls, 1);
    assert.equal(inspectPayloads[0].recursive, false);
    assert.equal(inspectPayloads[1].recursive, false);

    // 5. CSV Settings hint, toggle hiding platforms, and mixed-format notice
    assert.ok(boxes[4].textContent.includes('<Output Folder>/output_csv'));
    assert.ok(doc.getElementById('wsCsvCompatNotice'));
    assert.ok(doc.getElementById('wsCsvCompatNotice').textContent.includes('Shutterstock skips .svg'));
    assert.equal(doc.getElementById('wsQuickPlatformsWrap').hidden, false);
    doc.getElementById('wsAutoExportSwitch').click();
    assert.equal(doc.getElementById('wsQuickPlatformsWrap').hidden, true);
    assert.equal(doc.getElementById('wsCsvCompatNotice'), null);
    doc.getElementById('wsAutoExportSwitch').click();
    assert.equal(doc.getElementById('wsQuickPlatformsWrap').hidden, false);

    // 6. Dual selection state machine: plain click highlight vs Ctrl+Click / Shift+Click / checkbox check & Delete (N)
    const rows = () => doc.querySelectorAll('#wsQueueHost .hud-queue-row.has-checkbox');
    assert.equal(rows().length, 3);
    assert.equal(doc.getElementById('wsSelectionBar').hidden, true);

    rows()[0].click();
    assert.deepEqual(ctx.store.getState().workspace.selectedIds, ['path:C:\\In\\logo.svg']);
    assert.deepEqual(ctx.store.getState().workspace.checkedIds, []);
    assert.equal(rows()[0].classList.contains('is-selected'), true);
    assert.equal(doc.getElementById('wsSelectionBar').hidden, true);

    // Plain click active item again clears highlight
    rows()[0].click();
    assert.deepEqual(ctx.store.getState().workspace.selectedIds, []);
    assert.equal(rows()[0].classList.contains('is-selected'), false);

    // Plain click item 0 then Ctrl+Click item 2 promotes item 0 and checks both
    rows()[0].click();
    rows()[2].dispatchEvent({ type: 'click', ctrlKey: true, bubbles: true });
    assert.deepEqual(ctx.store.getState().workspace.selectedIds, []);
    assert.deepEqual(ctx.store.getState().workspace.checkedIds, ['path:C:\\In\\logo.svg', 'path:C:\\In\\clip.mp4']);
    assert.equal(doc.getElementById('wsSelectionBar').hidden, false);
    assert.equal(doc.getElementById('wsRemoveSelectedBtn').textContent.trim(), 'Delete (2)');
    assert.equal(doc.getElementById('wsSelectAllBtn').textContent.trim(), 'Select All');

    // Select All toggles to Deselect All then Clear resets
    doc.getElementById('wsSelectAllBtn').click();
    assert.equal(ctx.store.getState().workspace.checkedIds.length, 3);
    assert.equal(doc.getElementById('wsSelectAllBtn').textContent.trim(), 'Deselect All');
    doc.getElementById('wsSelectAllBtn').click();
    assert.equal(ctx.store.getState().workspace.checkedIds.length, 0);
    assert.equal(doc.getElementById('wsSelectionBar').hidden, true);

    // Checkbox click + Shift+Click range checks in Grid view too
    doc.getElementById('wsViewGridBtn').click();
    await new Promise((r) => setTimeout(r, 20));
    const cards = () => doc.querySelectorAll('#wsQueueHost .studio-grid-card');
    cards()[0].querySelector('[data-row-select]').click();
    assert.deepEqual(ctx.store.getState().workspace.checkedIds, ['path:C:\\In\\logo.svg']);
    cards()[1].dispatchEvent({ type: 'click', shiftKey: true, bubbles: true });
    assert.deepEqual(ctx.store.getState().workspace.checkedIds, ['path:C:\\In\\logo.svg', 'path:C:\\In\\photo.jpg']);

    // Delete (2) removes checked items cleanly
    doc.getElementById('wsRemoveSelectedBtn').click();
    assert.equal(ctx.store.getState().workspace.stagedFiles.length, 1);
    assert.equal(ctx.store.getState().workspace.stagedFiles[0].filename, 'clip.mp4');
    assert.equal(doc.getElementById('wsSelectionBar').hidden, true);

    // 7. Start batch forces recursive=false, renders pixel-space .row-border-glow & live pipeline_step badges
    doc.getElementById('wsStartBtn').click();
    await new Promise((r) => setTimeout(r, 25));
    assert.equal(createPayloads[0].recursive, false);

    const gridGlowSvg = doc.querySelector('#wsQueueHost .studio-grid-card.is-running .border-glow-svg');
    assert.ok(gridGlowSvg);
    assert.equal(gridGlowSvg.getAttribute('viewBox'), null);
    assert.equal(gridGlowSvg.getAttribute('preserveAspectRatio'), null);
    const gridRect = gridGlowSvg.querySelector('.glow-sharp');
    assert.equal(gridRect.getAttribute('width'), '100%');
    assert.equal(gridRect.getAttribute('height'), '100%');
    assert.equal(gridRect.getAttribute('rx'), '8');

    doc.getElementById('wsViewListBtn').click();
    await new Promise((r) => setTimeout(r, 20));
    const listBadges = doc.querySelectorAll('#wsQueueHost .hud-queue-row .status-dot-badge').map((b) => b.textContent.trim());
    assert.deepEqual(listBadges, ['Preparing', 'Generating', 'Ready']);

    ctx.store.applyWsEvent({ type: 'item_update', job_id: 7, item_id: 71, status: 'running', pipeline_step: 'sanitize' });
    ctx.store.applyWsEvent({ type: 'item_update', job_id: 7, item_id: 72, status: 'running', pipeline_step: 'embed_exif' });
    const updatedBadges = doc.querySelectorAll('#wsQueueHost .hud-queue-row .status-dot-badge').map((b) => b.textContent.trim());
    assert.deepEqual(updatedBadges, ['Formatting', 'Embedding', 'Ready']);

    doc.querySelectorAll('#wsQueueHost .hud-queue-row')[1].dispatchEvent({ type: 'dblclick', bubbles: true });
    assert.equal(doc.querySelector('#modalRoot .status-dot-badge').textContent.trim(), 'Embedding');
    doc.getElementById('wsPreviewCloseBtn').click();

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
