import assert from 'node:assert/strict';
import test from 'node:test';
import { installDomGlobals } from './_dom_shim.mjs';
import { AppStore } from '../../frontend/state.js';
import { SettingsAutosave } from '../../frontend/services/settings_autosave.js';
import { CANONICAL_THUMB_SIZE, ThumbnailLoader } from '../../frontend/services/thumbnail_loader.js';
import { CustomSelect } from '../../frontend/components/custom_select.js';
import { initGlobalTooltips } from '../../frontend/components/tooltip.js';
import { openBulkItemDetailModal, openItemDetailModal } from '../../frontend/components/item_detail_modal.js';
import {
  openConfirmDialog,
  openExportCompleteModal,
  openJobFinishedModal
} from '../../frontend/components/dialog_modal.js';
import { showToast } from '../../frontend/components/toast.js';
import { mountWorkspacePage } from '../../frontend/pages/workspace.js';
import { mountResultsPage } from '../../frontend/pages/results.js';
import { mountLogsPage, formatUiLogMessage } from '../../frontend/pages/logs.js';
import { mountSettingsPage } from '../../frontend/pages/settings.js';
import { mountAboutPage, ABOUT_SOCIAL_LINKS, buildSystemInfoText } from '../../frontend/pages/about.js';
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
      return { ok: true, output_dir: 'C:\\Out\\output_csv', exported_files: { adobe_stock: 'C:\\Out\\output_csv\\adobe_stock_export.csv' }, failed_platforms: [] };
    },
    async deleteAsset(id) {
      return { deleted: true, item_id: id, job_id: 1, job: null };
    },
    async bulkDeleteAssets(ids) {
      return { deleted_ids: ids, missing_ids: [], deleted_count: ids.length, updated_jobs: [] };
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
    async retryFailed(jobId) {
      return { id: jobId, status: 'running' };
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

    // Custom -> Gemini -> Custom retains URL & keys (backed by real key visually masked via webkitTextSecurity) and triggers debounced autosave
    const geminiOpt = doc.querySelector('#wsProviderSelectHost [data-value="Gemini"]');
    geminiOpt.click();
    assert.equal(doc.getElementById('wsCustomUrlInput').disabled, true);
    doc.querySelector('#wsProviderSelectHost [data-value="Custom"]').click();
    assert.equal(doc.getElementById('wsCustomUrlInput').value, 'http://127.0.0.1:11434/v1');
    const customKeysEl = doc.getElementById('wsApiKeysInput');
    assert.equal(customKeysEl.value, 'key-custom-1');
    assert.equal(customKeysEl.readOnly, false);
    assert.equal(customKeysEl.style.webkitTextSecurity, 'disc');
    assert.equal(customKeysEl.classList.contains('is-keys-masked'), true);

    await ctx.autosave.flush();
    assert.ok(ctx.savedPatches.length >= 1);

    // State machine: Running (Donation CTA + Stop) -> Stopping (Stopping + Force Stop) -> Completed (Clear + Reset + Job Finished Popup) -> Gallery link
    ctx.store.setActiveJob(
      { id: 1, status: 'running', source_paths: ['C:\\In\\logo.svg'], completed_items: 0, total_items: 2 },
      [{ id: 11, job_id: 1, filename: 'logo.svg', media_type: 'vector', status: 'running', output_path: 'C:\\Out\\logo.svg' }]
    );
    assert.ok(doc.getElementById('wsDonationBtn'));
    assert.ok(doc.getElementById('wsStopBtn'));
    assert.ok(doc.querySelector('#wsQueueHost .row-border-glow'));

    ctx.store.applyWsEvent({ type: 'job_stopping', job_id: 1 });
    assert.equal(doc.getElementById('wsDonationBtn'), null);
    assert.ok(doc.getElementById('wsStoppingBtn'));
    assert.ok(doc.getElementById('wsForceStopBtn'));

    ctx.store.applyWsEvent({ type: 'job_finished', job_id: 1, status: 'completed', completed_items: 2 });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(doc.getElementById('modalRoot').hidden, false);
    assert.ok(doc.getElementById('dialogDonationBtn'));
    assert.ok(doc.getElementById('dialogViewResultsBtn'));
    doc.getElementById('dialogCloseBtn').click();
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

    // 5. CSV Settings removes redundant output_csv hint while keeping toggle hiding platforms and mixed-format notice
    assert.equal(boxes[4].textContent.includes('<Output Folder>/output_csv'), false);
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
      { platform: 'adobe_stock', filename: 'adobe_stock_export.csv', path: 'C:\\Out\\output_csv\\adobe_stock_export.csv', exists: true, size_bytes: 512, needs_reexport: false, compatible_count: 1, total_completed: 1 },
      { platform: 'shutterstock', filename: 'shutterstock_export.csv', path: 'C:\\Out\\output_csv\\shutterstock_export.csv', exists: true, size_bytes: 256, needs_reexport: false, compatible_count: 1, total_completed: 1 }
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
            platform_meta: { ...(existing.platform_meta || {}), ...(body.platform_meta || {}) },
            exif_status: body.re_embed_exif ? 'exif_ok' : existing.exif_status
          };
        },
        async getJobExports() {
          return { output_dir: 'C:\\Out\\output_csv', files: currentExports };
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
          return { ok: true, output_dir: 'C:\\Out\\output_csv', exported_files: { adobe_stock: 'C:\\Out\\output_csv\\adobe_stock_export.csv' }, failed_platforms: [] };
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
        shutterstock_category: 'Objects',
        platform_meta: {}
      }],
      total: 1,
      exports: currentExports
    });

    const unmount = mountResultsPage(dom.document.getElementById('appViewRoot'), ctx);
    const doc = dom.document;
    await new Promise((r) => setTimeout(r, 30));

    // Double-click Gallery card -> split Metadata Studio Modal -> add chip + Raw CSV + Re-embed EXIF (Optional) + autosave flush on close
    doc.querySelector('#resGalleryViewHost .gallery-card').dispatchEvent({ type: 'dblclick', bubbles: true });
    assert.ok(doc.querySelector('.modal-dialog--studio .item-modal-grid--split'));
    assert.equal(doc.getElementById('modalCancelBtn'), null);
    assert.equal(doc.getElementById('modalSaveBtn'), null);
    assert.equal(doc.getElementById('modalReEmbedBtn').textContent.trim(), 'Re-embed EXIF (Optional)');

    const chipInput = doc.getElementById('modalKwChipInput');
    chipInput.value = 'vector badge';
    chipInput.dispatchEvent({ type: 'keydown', key: 'Enter', bubbles: true });
    doc.querySelector('#modalKwModeSeg [data-value="raw"]').click();
    assert.ok(doc.getElementById('modalKwRawInput').value.includes('vector badge'));

    const titleEl = doc.getElementById('modalTitleInput');
    titleEl.value = 'Updated Modal Title';
    titleEl.dispatchEvent({ type: 'input', bubbles: true });

    doc.getElementById('modalReEmbedBtn').click();
    await new Promise((r) => setTimeout(r, 30));
    doc.getElementById('modalCloseBtn').click();
    await new Promise((r) => setTimeout(r, 20));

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
    assert.equal(doc.getElementById('resCsvOutInput'), null);
    assert.equal(doc.getElementById('resBrowseCsvOutBtn'), null);
    assert.equal(doc.getElementById('resOpenCsvOutBtn'), null);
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
    assert.equal(exportCalls[0].body.output_dir, undefined);

    unmount();
    ctx.autosave.dispose();
  } finally {
    dom.cleanup();
  }
});

test('mountResultsPage enforces Addendum 5 Gallery cards, dual selection Delete (N) vs Delete Job, 6-platform filtered CSV previews, and split autosave Studio modal', async () => {
  const dom = installDomGlobals({
    rjMeta: {
      selectFolder: async () => 'D:\\CustomCsv',
      openPath: async () => true,
      showItemInFolder: async () => true
    }
  });
  try {
    const bulkDeleteCalls = [];
    const patchCalls = [];
    const exportCalls = [];
    const ctx = createMockCtx(dom, {
      api: {
        async patchAsset(id, body) {
          patchCalls.push({ id, body });
          const existing = ctx.store.getState().results.items.find((it) => it.id === id) || {};
          return {
            ...existing,
            ...body,
            platform_meta: { ...(existing.platform_meta || {}), ...(body.platform_meta || {}) }
          };
        },
        async bulkDeleteAssets(ids) {
          bulkDeleteCalls.push(ids);
          return {
            deleted_ids: ids,
            missing_ids: [],
            deleted_count: ids.length,
            updated_jobs: [{ id: 2, status: 'completed', output_dir: 'C:\\Out', completed_items: 1, total_items: 1 }]
          };
        },
        async getJobExports(_jobId, dirOverride) {
          const outDir = dirOverride || 'C:\\Out\\output_csv';
          return {
            output_dir: outDir,
            files: [
              { platform: 'adobe_stock', filename: 'adobe_stock_export.csv', path: `${outDir}\\adobe_stock_export.csv`, exists: false, size_bytes: 0, needs_reexport: false, compatible_count: 3, total_completed: 3 },
              { platform: 'shutterstock', filename: 'shutterstock_export.csv', path: `${outDir}\\shutterstock_export.csv`, exists: false, size_bytes: 0, needs_reexport: false, compatible_count: 1, total_completed: 3 },
              { platform: '123rf', filename: '123rf_export.csv', path: `${outDir}\\123rf_export.csv`, exists: false, size_bytes: 0, needs_reexport: false, compatible_count: 1, total_completed: 3 },
              { platform: 'vecteezy', filename: 'vecteezy_export.csv', path: `${outDir}\\vecteezy_export.csv`, exists: false, size_bytes: 0, needs_reexport: false, compatible_count: 2, total_completed: 3 },
              { platform: 'depositphotos', filename: 'depositphotos_export.csv', path: `${outDir}\\depositphotos_export.csv`, exists: false, size_bytes: 0, needs_reexport: false, compatible_count: 2, total_completed: 3 },
              { platform: 'miricanvas', filename: 'miri_canvas_export.csv', path: `${outDir}\\miri_canvas_export.csv`, exists: false, size_bytes: 0, needs_reexport: false, compatible_count: 3, total_completed: 3 }
            ]
          };
        },
        async exportJobCsvs(jobId, body) {
          exportCalls.push({ jobId, body });
          return { ok: true, output_dir: body.output_dir || 'C:\\Out\\output_csv', exported_files: {}, failed_platforms: [] };
        }
      }
    });

    ctx.store.patch({
      jobs: [{ id: 2, status: 'completed', output_dir: 'C:\\Out', completed_items: 3, total_items: 3 }]
    });
    ctx.store.patchResults({
      selectedJobId: 2,
      items: [
        {
          id: 31,
          job_id: 2,
          filename: 'hero.svg',
          extension: '.svg',
          output_path: 'C:\\Out\\hero.svg',
          media_type: 'vector',
          status: 'completed',
          exif_status: 'skipped_unsupported',
          size_bytes: 1536,
          title: 'Vector Logo',
          description: 'Clean geometric vector emblem',
          keywords: ['vector', 'logo'],
          adobe_category_id: '8',
          shutterstock_category: 'Signs/Symbols',
          platform_meta: {}
        },
        {
          id: 32,
          job_id: 2,
          filename: 'portrait.jpg',
          extension: '.jpg',
          output_path: 'C:\\Out\\portrait.jpg',
          media_type: 'image',
          status: 'completed',
          exif_status: 'exif_ok',
          size_bytes: 4096,
          title: 'Studio Portrait',
          description: 'Warm lighting portrait photograph',
          keywords: ['portrait', 'studio'],
          adobe_category_id: '13',
          shutterstock_category: 'People',
          platform_meta: { country_123rf: 'US', vecteezy_license: 'free' }
        },
        {
          id: 33,
          job_id: 2,
          filename: 'icon.png',
          extension: '.png',
          output_path: 'C:\\Out\\icon.png',
          media_type: 'image',
          status: 'completed',
          exif_status: 'skipped_csv_only',
          size_bytes: 1024,
          title: 'PNG Sticker',
          description: 'Isolated flat icon graphic',
          keywords: ['icon', 'sticker'],
          adobe_category_id: '8',
          shutterstock_category: 'Objects',
          platform_meta: {}
        }
      ],
      total: 3
    });

    const unmount = mountResultsPage(dom.document.getElementById('appViewRoot'), ctx);
    const doc = dom.document;
    await new Promise((r) => setTimeout(r, 30));

    // 1. Removed footer CSV/Edit buttons & Refresh toolbar button; icon-only Grid|List; removed standalone Delete Job
    assert.equal(doc.getElementById('resRefreshBtn'), null);
    assert.equal(doc.getElementById('resFooterGoCsvBtn'), null);
    assert.equal(doc.getElementById('resFooterEditBtn'), null);
    assert.equal(doc.getElementById('resFooterActions').innerHTML.trim(), '');
    assert.equal(doc.getElementById('resDeleteJobBtn'), null);
    assert.equal(doc.getElementById('resViewGridBtn').textContent.trim(), '');
    assert.equal(doc.getElementById('resViewListBtn').textContent.trim(), '');

    // 2. List view uses horizontal .rc-clip-card.is-list cards (zero <table> in Gallery, zero file size / kw badges)
    doc.getElementById('resViewListBtn').click();
    assert.equal(doc.querySelector('#resGalleryViewHost table'), null);
    const listCards = () => doc.querySelectorAll('#resGalleryViewHost .gallery-grid.view-list .rc-clip-card.is-list');
    assert.equal(listCards().length, 3);
    assert.equal(listCards()[0].textContent.includes('1.5 KB'), false);
    assert.ok(listCards()[0].querySelector('.rc-clip-card-body .status-dot-badge'));

    // 3. Split Studio Modal: no raw filepath, x/y chars counters, all 6 platform controls, searchable 123RF countries, autosave flush on Escape
    listCards()[0].dispatchEvent({ type: 'dblclick', bubbles: true });
    assert.equal(doc.querySelector('.item-modal-preview-pane').textContent.includes('C:\\Out\\hero.svg'), false);
    assert.equal(doc.getElementById('modalTitleCounter').textContent, '11/180 chars');
    assert.equal(doc.getElementById('modalDescCounter').textContent, '29/180 chars');
    assert.equal(doc.getElementById('modalTitleCounter').textContent.includes('words'), false);

    // Vector file defaults Shutterstock Illustration to yes and MiriCanvas Content Type to SVG element
    assert.equal(doc.querySelector('#modalSsIllustrationHost .custom-select-value').textContent, 'yes');
    assert.equal(doc.querySelector('#modalMiriContentTypeHost .custom-select-value').textContent, 'SVG element');
    assert.ok(doc.querySelectorAll('#modalCountry123rfHost .custom-select-option').length >= 249);

    doc.querySelector('#modalCountry123rfHost [data-value="JP"]').click();
    doc.querySelector('#modalVecteezyLicenseHost [data-value="editorial"]').click();
    doc.querySelector('#modalMiriTierHost [data-value="Standard"]').click();
    doc.querySelector('#modalDpNudityHost [data-value="yes"]').click();
    const releasesInput = doc.getElementById('modalAdobeReleasesInput');
    releasesInput.value = 'Model Release #1';
    releasesInput.dispatchEvent({ type: 'input', bubbles: true });

    doc.dispatchEvent({ type: 'keydown', key: 'Escape' });
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(doc.getElementById('modalRoot').hidden, true);
    const mergedMeta = Object.assign({}, ...patchCalls.map((p) => p.body.platform_meta || {}));
    assert.equal(mergedMeta.country_123rf, 'JP');
    assert.equal(mergedMeta.vecteezy_license, 'editorial');
    assert.equal(mergedMeta.miricanvas_tier, 'Standard');
    assert.equal(mergedMeta.depositphotos_nudity, 'yes');
    assert.equal(mergedMeta.adobe_releases, 'Model Release #1');
    assert.equal('shutterstock_editorial' in mergedMeta, false);
    assert.equal('depositphotos_editorial' in mergedMeta, false);
    assert.equal('miricanvas_content_type' in mergedMeta, false);
    const lastPatch = patchCalls[patchCalls.length - 1];
    assert.deepEqual(Object.keys(lastPatch.body).sort(), ['platform_meta', 're_embed_exif']);
    assert.deepEqual(lastPatch.body.platform_meta, {
      vecteezy_license: 'editorial',
      miricanvas_tier: 'Standard',
      depositphotos_nudity: 'yes',
      adobe_releases: 'Model Release #1'
    });

    // 4. CSV tab: Action header, exact 6-platform columns, format filtering & compatibility badges, custom Browse override
    doc.getElementById('resTabCsvBtn').click();
    const headerTexts = () => doc.querySelectorAll('#resCsvThead th').map((th) => th.textContent.trim());
    assert.deepEqual(headerTexts(), ['', 'Filename', 'Title', 'Keywords', 'Category', 'Releases', 'Action']);

    doc.querySelector('#resCsvPlatformHost [data-value="shutterstock"]').click();
    assert.deepEqual(headerTexts(), ['', 'Filename', 'Description', 'Keywords', 'Categories', 'Editorial', 'Mature content', 'illustration', 'Action']);
    assert.equal(doc.getElementById('resCsvItemCount'), null);
    assert.equal(doc.querySelectorAll('#resCsvTbody tr[data-csv-row-id]').length, 1);

    doc.querySelector('#resCsvPlatformHost [data-value="123rf"]').click();
    assert.deepEqual(headerTexts(), ['', 'oldfilename', 'description', 'keywords', 'country', 'Action']);
    assert.equal(headerTexts().includes('123rf_filename'), false);
    assert.equal(headerTexts().includes('Title'), false);

    doc.querySelector('#resCsvPlatformHost [data-value="vecteezy"]').click();
    assert.deepEqual(headerTexts(), ['', 'Filename', 'Title', 'Description', 'Keywords', 'License', 'Action']);
    assert.equal(headerTexts().includes('Id'), false);

    doc.querySelector('#resCsvPlatformHost [data-value="depositphotos"]').click();
    assert.deepEqual(headerTexts(), ['', 'Filename', 'description', 'Keywords', 'Nudity', 'Editorial', 'Action']);
    assert.equal(headerTexts().includes('Title'), false);
    assert.equal(headerTexts().includes('Categories'), false);

    doc.querySelector('#resCsvPlatformHost [data-value="miricanvas"]').click();
    assert.deepEqual(headerTexts(), ['', 'fileName', 'elementName', 'keywords', 'tier', 'contentType', 'Action']);
    assert.equal(headerTexts().includes('uniqueId'), false);
    assert.equal(doc.querySelectorAll('#resCsvTbody tr[data-csv-row-id]').length, 3);
    assert.equal(doc.querySelector('#resCsvTbody tr[data-csv-row-id="31"] .csv-filename-stem').textContent, 'hero');

    assert.equal(doc.getElementById('resCsvOutInput'), null);
    assert.equal(doc.getElementById('resBrowseCsvOutBtn'), null);
    doc.getElementById('resExportCsvBtn').click();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(exportCalls[0].body.output_dir, undefined);

    // 5. Gallery Curator dual selection & Delete (N)
    doc.getElementById('resTabGalleryBtn').click();
    assert.equal(doc.getElementById('resSelectionBar').hidden, true);
    listCards()[0].click();
    assert.deepEqual(ctx.store.getState().results.selectedItemIds, [31]);
    assert.deepEqual(ctx.store.getState().results.checkedItemIds, []);
    assert.equal(doc.getElementById('resSelectionBar').hidden, true);

    listCards()[2].dispatchEvent({ type: 'click', ctrlKey: true, bubbles: true });
    assert.deepEqual(ctx.store.getState().results.checkedItemIds, [31, 33]);
    assert.equal(doc.getElementById('resSelectionBar').hidden, false);
    assert.equal(doc.getElementById('resDeleteCheckedBtn').textContent.trim(), 'Delete (2)');

    doc.getElementById('resDeleteCheckedBtn').click();
    assert.equal(doc.getElementById('modalRoot').hidden, false);
    doc.getElementById('dialogConfirmBtn').click();
    await new Promise((r) => setTimeout(r, 30));

    assert.deepEqual(bulkDeleteCalls, [[31, 33]]);
    assert.equal(ctx.store.getState().results.items.length, 1);
    assert.equal(ctx.store.getState().results.items[0].id, 32);
    assert.equal(doc.getElementById('resSelectionBar').hidden, true);

    // Zero compatible status renders cleanly on CSV platform cards when only .jpg remains
    doc.getElementById('resTabCsvBtn').click();
    doc.querySelector('#resCsvPlatformHost [data-value="shutterstock"]').click();
    assert.equal(doc.querySelectorAll('#resCsvTbody tr[data-csv-row-id]').length, 1);
    assert.ok(doc.querySelector('[data-platform-card="shutterstock"] .platform-card-compat').textContent.includes('compatible'));

    unmount();
    ctx.autosave.dispose();
  } finally {
    dom.cleanup();
  }
});

test('mountLogsPage filters entries, copies to clipboard, clears, and opens logs folder without WS or Settings footer clutter', async () => {
  const dom = installDomGlobals();
  try {
    let logsFolderOpened = false;
    const ctx = createMockCtx(dom, {
      api: {
        async openLogsFolder() {
          logsFolderOpened = true;
          return { status: 'ok' };
        }
      }
    });
    ctx.store.patch({
      jobs: [{ id: 1, job_uid: 'job-1', status: 'completed', output_dir: 'C:\\Out\\Job1', total_items: 2, completed_items: 2 }]
    });
    ctx.store.appendLog({ job_id: 'job-1', db_job_id: 1, level: 'INFO', timestamp: '2026-11-29T12:00:00Z', message: 'Info line' });
    ctx.store.appendLog({ job_id: 'job-1', db_job_id: 1, level: 'ERROR', timestamp: '2026-11-29T12:00:01Z', message: 'Error line' });

    const unmount = mountLogsPage(dom.document.getElementById('appViewRoot'), ctx);
    const doc = dom.document;
    assert.equal(doc.getElementById('logsWsBadge'), null);
    assert.equal(doc.getElementById('logsOpenSettingsToolsBtn'), null);
    assert.ok(doc.getElementById('logsOpenFolderBtn'));
    assert.equal(doc.querySelectorAll('#logsViewport .log-line').length, 2);

    doc.querySelector('#logsLevelSegmented [data-value="ERROR"]').click();
    assert.equal(doc.querySelectorAll('#logsViewport .log-line').length, 1);

    doc.getElementById('logsCopyBtn').click();
    await new Promise((r) => setTimeout(r, 15));
    assert.ok(dom.copiedTexts[0].includes('Error line'));

    doc.getElementById('logsOpenFolderBtn').click();
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(logsFolderOpened, true);

    doc.getElementById('logsClearBtn').click();
    assert.equal(ctx.store.getState().logs.length, 0);
    assert.equal(doc.getElementById('logsViewport').classList.contains('is-empty'), true);
    assert.ok(doc.querySelector('#logsViewport .logs-empty-state'));

    unmount();
  } finally {
    dom.cleanup();
  }
});

test('mountSettingsPage renders single consolidated page without tabs or migration, supports autosave, .rc-dep-table progress, check-only installed icon, Open Logs, and zero AI/Save buttons', async () => {
  const dom = installDomGlobals();
  try {
    let logsFolderOpened = false;
    const ctx = createMockCtx(dom, {
      api: {
        async openLogsFolder() {
          logsFolderOpened = true;
          return { status: 'ok' };
        }
      }
    });

    const unmount = mountSettingsPage(dom.document.getElementById('appViewRoot'), ctx);
    const doc = dom.document;

    assert.equal(doc.querySelector('.centered-topbar'), null);
    assert.equal(doc.getElementById('setTabVisionBtn'), null);
    assert.equal(doc.getElementById('setTabToolsBtn'), null);
    assert.equal(doc.getElementById('setGoWorkspaceBtn'), null);
    assert.equal(doc.getElementById('setImportLegacyBtn'), null);
    assert.equal(doc.querySelector('[data-provider-card]'), null);
    assert.equal(doc.querySelector('#setSaveBtn'), null);
    assert.equal(doc.getElementById('setCountry123rfInput'), null);
    assert.equal(doc.getElementById('setViewLiveLogsBtn'), null);
    assert.equal(doc.getElementById('setAutosavePill').hidden, true);

    const sectionTitles = doc.querySelectorAll('.rc-settings-section-title').map((el) => el.textContent.trim());
    assert.deepEqual(sectionTitles, [
      'Vision Media Prep & Global Defaults',
      'External CLI Dependencies',
      'Maintenance & Reset'
    ]);

    const stepperIncBtn = doc.querySelectorAll('#setMaxEdgeHost .stepper-btn')[1];
    stepperIncBtn.click();
    await ctx.autosave.flush();
    assert.equal(ctx.store.getState().settings.vision_max_edge_px, 1088);
    assert.equal(doc.getElementById('setAutosavePill').dataset.state, 'saved');
    assert.equal(doc.getElementById('setAutosavePill').hidden, false);

    assert.equal(doc.querySelectorAll('#setDepsTbody [data-tool-row]').length, 3);
    assert.ok(doc.querySelector('[data-tool-row="exiftool"]').textContent.includes('PSD'));
    assert.equal(
      doc.querySelector('[data-tool-row="ghostscript"] .status-dot-badge--amber').textContent.trim(),
      'Downloading'
    );
    assert.equal(
      doc.querySelector('[data-tool-row="ghostscript"] [data-dep-state="downloading"]').disabled,
      true
    );
    assert.ok(
      doc.querySelector('[data-tool-row="ghostscript"] [data-dep-state="downloading"]').textContent.includes('42%')
    );
    const installedBtn = doc.querySelector('[data-tool-row="exiftool"] [data-dep-state="installed"]');
    assert.equal(installedBtn.disabled, true);
    assert.equal(installedBtn.textContent.trim(), '');
    assert.equal(installedBtn.getAttribute('title'), 'Installed');
    assert.equal(installedBtn.getAttribute('aria-label'), 'Installed');
    assert.ok(installedBtn.innerHTML.includes('<svg'));
    assert.equal(
      doc.querySelector('[data-tool-row="ffmpeg"] [data-dep-state="missing"]').disabled,
      true
    );

    doc.getElementById('setOpenLogsBtn').click();
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(logsFolderOpened, true);

    unmount();
    ctx.autosave.dispose();
  } finally {
    dom.cleanup();
  }
});

test('mountWorkspacePage enforces List Shift+Click, Clear button, checked-mode plain click, and +Add Escape dismissal', async () => {
  const dom = installDomGlobals({
    rjMeta: {
      selectFiles: async () => ['C:\\In\\one.jpg', 'C:\\In\\two.jpg', 'C:\\In\\three.jpg'],
      selectFolders: async () => [],
      selectFolder: async () => 'C:\\Out',
      openPath: async () => true
    }
  });
  try {
    const ctx = createMockCtx(dom, {
      api: {
        async inspectSources() {
          return {
            files: [
              { path: 'C:\\In\\one.jpg', filename: 'one.jpg', extension: '.jpg', media_type: 'image', size_bytes: 1024 },
              { path: 'C:\\In\\two.jpg', filename: 'two.jpg', extension: '.jpg', media_type: 'image', size_bytes: 2048 },
              { path: 'C:\\In\\three.jpg', filename: 'three.jpg', extension: '.jpg', media_type: 'image', size_bytes: 3072 }
            ],
            unsupported_count: 0
          };
        }
      }
    });

    const unmount = mountWorkspacePage(dom.document.getElementById('appViewRoot'), ctx);
    const doc = dom.document;

    // +Add popover opens then closes on Escape
    doc.getElementById('wsAddMenuBtn').click();
    assert.equal(doc.getElementById('wsAddPopover').hidden, false);
    doc.dispatchEvent({ type: 'keydown', key: 'Escape', preventDefault() {} });
    assert.equal(doc.getElementById('wsAddPopover').hidden, true);

    // Stage 3 items via Add Files
    doc.getElementById('wsAddMenuBtn').click();
    doc.getElementById('wsAddFilesBtn').click();
    await new Promise((r) => setTimeout(r, 25));

    const rows = () => doc.querySelectorAll('#wsQueueHost .hud-queue-row.has-checkbox');
    assert.equal(rows().length, 3);

    // Plain click highlights row 0, then Shift+Click row 2 range-checks 0..2
    rows()[0].click();
    assert.deepEqual(ctx.store.getState().workspace.selectedIds, ['path:C:\\In\\one.jpg']);
    rows()[2].dispatchEvent({ type: 'click', shiftKey: true, bubbles: true });
    assert.deepEqual(ctx.store.getState().workspace.checkedIds, [
      'path:C:\\In\\one.jpg',
      'path:C:\\In\\two.jpg',
      'path:C:\\In\\three.jpg'
    ]);

    // When checkedIds > 0, plain click toggles checked state directly
    rows()[1].click();
    assert.deepEqual(ctx.store.getState().workspace.checkedIds, [
      'path:C:\\In\\one.jpg',
      'path:C:\\In\\three.jpg'
    ]);

    // Clear resets checked selection without removing items
    doc.getElementById('wsClearSelectionBtn').click();
    assert.deepEqual(ctx.store.getState().workspace.checkedIds, []);
    assert.equal(ctx.store.getState().workspace.stagedFiles.length, 3);
    assert.equal(doc.getElementById('wsSelectionBar').hidden, true);

    unmount();
    ctx.autosave.dispose();
  } finally {
    dom.cleanup();
  }
});

test('mountResultsPage covers single Delete (1), Gallery SelectAll/Clear/Shift+Click, 0 compatible pills, and inline CSV toggles', async () => {
  const dom = installDomGlobals();
  try {
    const deleteCalls = [];
    const patchCalls = [];
    const ctx = createMockCtx(dom, {
      api: {
        async deleteAsset(itemId) {
          deleteCalls.push(itemId);
          return {
            deleted: true,
            item_id: itemId,
            job_id: 9,
            job: { id: 9, status: 'completed', output_dir: 'C:\\Out', completed_items: 2, total_items: 2 }
          };
        },
        async patchAsset(id, body) {
          patchCalls.push({ id, body });
          const existing = ctx.store.getState().results.items.find((it) => it.id === id) || {};
          return {
            ...existing,
            ...body,
            platform_meta: { ...(existing.platform_meta || {}), ...(body.platform_meta || {}) }
          };
        },
        async getJobExports() {
          return {
            output_dir: 'C:\\Out\\output_csv',
            files: [
              { platform: 'adobe_stock', filename: 'adobe_stock_export.csv', path: 'C:\\Out\\output_csv\\adobe_stock_export.csv', exists: false, size_bytes: 0, needs_reexport: false, compatible_count: 3, total_completed: 3 },
              { platform: 'shutterstock', filename: 'shutterstock_export.csv', path: 'C:\\Out\\output_csv\\shutterstock_export.csv', exists: false, size_bytes: 0, needs_reexport: false, compatible_count: 0, total_completed: 3 },
              { platform: '123rf', filename: '123rf_export.csv', path: 'C:\\Out\\output_csv\\123rf_export.csv', exists: false, size_bytes: 0, needs_reexport: false, compatible_count: 0, total_completed: 3 },
              { platform: 'vecteezy', filename: 'vecteezy_export.csv', path: 'C:\\Out\\output_csv\\vecteezy_export.csv', exists: false, size_bytes: 0, needs_reexport: false, compatible_count: 3, total_completed: 3 },
              { platform: 'depositphotos', filename: 'depositphotos_export.csv', path: 'C:\\Out\\output_csv\\depositphotos_export.csv', exists: false, size_bytes: 0, needs_reexport: false, compatible_count: 3, total_completed: 3 },
              { platform: 'miricanvas', filename: 'miri_canvas_export.csv', path: 'C:\\Out\\output_csv\\miri_canvas_export.csv', exists: false, size_bytes: 0, needs_reexport: false, compatible_count: 3, total_completed: 3 }
            ]
          };
        }
      }
    });

    ctx.store.patch({
      jobs: [{ id: 9, status: 'completed', output_dir: 'C:\\Out', completed_items: 3, total_items: 3 }]
    });
    ctx.store.patchResults({
      selectedJobId: 9,
      items: [
        { id: 91, job_id: 9, filename: 'a.png', extension: '.png', output_path: 'C:\\Out\\a.png', media_type: 'image', status: 'completed', exif_status: 'skipped_csv_only', size_bytes: 512, title: 'PNG Alpha', description: 'Alpha desc', keywords: ['png'], adobe_category_id: '8', shutterstock_category: 'Objects', platform_meta: {} },
        { id: 92, job_id: 9, filename: 'b.png', extension: '.png', output_path: 'C:\\Out\\b.png', media_type: 'image', status: 'completed', exif_status: 'skipped_csv_only', size_bytes: 1024, title: 'PNG Beta', description: 'Beta desc', keywords: ['png'], adobe_category_id: '8', shutterstock_category: 'Objects', platform_meta: {} },
        { id: 93, job_id: 9, filename: 'c.png', extension: '.png', output_path: 'C:\\Out\\c.png', media_type: 'image', status: 'completed', exif_status: 'skipped_csv_only', size_bytes: 2048, title: 'PNG Gamma', description: 'Gamma desc', keywords: ['png'], adobe_category_id: '8', shutterstock_category: 'Objects', platform_meta: {} }
      ],
      total: 3
    });

    const unmount = mountResultsPage(dom.document.getElementById('appViewRoot'), ctx);
    const doc = dom.document;
    await new Promise((r) => setTimeout(r, 25));

    // Shift+Click range-checks in Gallery, Select All toggles to Deselect All, Clear resets
    const cards = () => doc.querySelectorAll('#resGalleryViewHost .rc-clip-card');
    cards()[0].click();
    cards()[1].dispatchEvent({ type: 'click', shiftKey: true, bubbles: true });
    assert.deepEqual(ctx.store.getState().results.checkedItemIds, [91, 92]);

    doc.getElementById('resSelectAllBtn').click();
    assert.deepEqual(ctx.store.getState().results.checkedItemIds, [91, 92, 93]);
    assert.equal(doc.getElementById('resSelectAllBtn').textContent.trim(), 'Deselect All');

    doc.getElementById('resClearSelectionBtn').click();
    assert.deepEqual(ctx.store.getState().results.checkedItemIds, []);
    assert.equal(doc.getElementById('resSelectionBar').hidden, true);

    // Single checked item invokes deleteAsset (not bulkDeleteAssets)
    cards()[0].querySelector('[data-row-select]').click();
    assert.equal(doc.getElementById('resDeleteCheckedBtn').textContent.trim(), 'Delete (1)');
    doc.getElementById('resDeleteCheckedBtn').click();
    doc.getElementById('dialogConfirmBtn').click();
    await new Promise((r) => setTimeout(r, 25));
    assert.deepEqual(deleteCalls, [91]);
    assert.equal(ctx.store.getState().results.items.length, 2);

    // CSV tab: 0 compatible pills on Shutterstock/123RF + inline Releases & pill toggles
    doc.getElementById('resTabCsvBtn').click();
    assert.ok(doc.querySelector('[data-platform-card="shutterstock"]').textContent.includes('0 compatible'));
    assert.ok(doc.querySelector('[data-platform-card="123rf"]').textContent.includes('0 compatible'));

    const adobeRelInput = doc.querySelector('#resCsvTbody [data-csv-meta-key="adobe_releases"]');
    adobeRelInput.value = 'Property Release';
    adobeRelInput.dispatchEvent({ type: 'change', bubbles: true });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(patchCalls[0].body.platform_meta.adobe_releases, 'Property Release');

    doc.querySelector('#resCsvPlatformHost [data-value="vecteezy"]').click();
    doc.querySelector('#resCsvTbody [data-csv-meta-toggle="vecteezy_license"]').click();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(patchCalls[1].body.platform_meta.vecteezy_license, 'free');

    doc.querySelector('#resCsvPlatformHost [data-value="depositphotos"]').click();
    doc.querySelector('#resCsvTbody [data-csv-meta-toggle="depositphotos_nudity"]').click();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(patchCalls[2].body.platform_meta.depositphotos_nudity, 'yes');

    doc.querySelector('#resCsvPlatformHost [data-value="miricanvas"]').click();
    doc.querySelector('#resCsvTbody [data-csv-meta-toggle="miricanvas_tier"]').click();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(patchCalls[3].body.platform_meta.miricanvas_tier, 'Standard');

    unmount();
    ctx.autosave.dispose();
  } finally {
    dom.cleanup();
  }
});

test('openItemDetailModal supports debounced autosave, backdrop flush, searchable 123RF country + Escape precedence, non-vector defaults, and jobLocked mode', async () => {
  const dom = installDomGlobals();
  try {
    const doc = dom.document;
    const patches = [];
    const api = {
      async patchAsset(id, body) {
        patches.push({ id, body });
        return {
          id,
          job_id: 5,
          filename: 'photo.jpg',
          extension: '.jpg',
          media_type: 'image',
          status: 'completed',
          exif_status: 'exif_ok',
          size_bytes: 2048,
          ...body
        };
      }
    };

    // 1. Non-vector JPG defaults Shutterstock Illustration to no & MiriCanvas Content Type to Photo, debounced autosave fires automatically, searchable 123RF selects US via Enter, Escape closes dropdown before modal, backdrop click flushes
    openItemDetailModal({
      item: {
        id: 501,
        job_id: 5,
        filename: 'photo.jpg',
        extension: '.jpg',
        output_path: 'C:\\Out\\photo.jpg',
        media_type: 'image',
        status: 'completed',
        exif_status: 'exif_ok',
        size_bytes: 2048,
        title: 'Original Title',
        description: 'Original Desc',
        keywords: ['sunset'],
        adobe_category_id: '8',
        shutterstock_category: 'Nature',
        platform_meta: {}
      },
      settings: { title_max_chars: 180, desc_max_chars: 180 },
      api,
      jobLocked: false
    });

    assert.equal(doc.querySelector('#modalSsIllustrationHost .custom-select-value').textContent, 'no');
    assert.equal(doc.querySelector('#modalMiriContentTypeHost .custom-select-value').textContent, 'Photo');

    // Typing triggers debounced autosave -> Saved pill without closing
    const titleEl = doc.getElementById('modalTitleInput');
    titleEl.value = 'Debounced Saved Title';
    titleEl.dispatchEvent({ type: 'input', bubbles: true });
    assert.equal(doc.getElementById('modalAutosavePill').dataset.state, 'saving');
    await new Promise((r) => setTimeout(r, 340));
    assert.equal(patches.length, 1);
    assert.equal(patches[0].body.title, 'Debounced Saved Title');
    assert.equal(doc.getElementById('modalAutosavePill').dataset.state, 'saved');

    // Searchable 123RF Country filter + Enter selects US - United States
    const countryRoot = doc.querySelector('#modalCountry123rfHost .custom-select');
    doc.querySelector('#modalCountry123rfHost .custom-select-trigger').click();
    assert.equal(countryRoot.classList.contains('is-open'), true);
    const searchInput = doc.querySelector('#modalCountry123rfHost .custom-select-search input');
    searchInput.value = 'united states';
    searchInput.dispatchEvent({ type: 'input', bubbles: true });
    const filteredCountryOpts = doc.querySelectorAll('#modalCountry123rfHost .custom-select-option');
    assert.equal(filteredCountryOpts.length, 1);
    assert.equal(filteredCountryOpts[0].dataset.value, 'US');

    // First Escape closes only the open CustomSelect inside modal, keeping modal open
    doc.dispatchEvent({ type: 'keydown', key: 'Escape' });
    assert.equal(countryRoot.classList.contains('is-open'), false);
    assert.equal(doc.getElementById('modalRoot').hidden, false);

    // Re-open, select US via Enter, then edit Description and close via backdrop click -> flushes edits
    doc.querySelector('#modalCountry123rfHost .custom-select-trigger').click();
    searchInput.value = 'united states';
    searchInput.dispatchEvent({ type: 'input', bubbles: true });
    searchInput.dispatchEvent({ type: 'keydown', key: 'Enter', bubbles: true });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(doc.querySelector('#modalCountry123rfHost .custom-select-value').textContent, 'US - United States');

    const descEl = doc.getElementById('modalDescInput');
    descEl.value = 'Flushed via backdrop click';
    descEl.dispatchEvent({ type: 'input', bubbles: true });
    const modalRoot = doc.getElementById('modalRoot');
    modalRoot.dispatchEvent({ type: 'click', target: modalRoot, bubbles: true });
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(modalRoot.hidden, true);
    const countryPatch = patches[patches.length - 2];
    assert.deepEqual(Object.keys(countryPatch.body).sort(), ['platform_meta', 're_embed_exif']);
    assert.equal(countryPatch.body.platform_meta.country_123rf, 'US');
    const descPatch = patches[patches.length - 1];
    assert.deepEqual(Object.keys(descPatch.body).sort(), ['description', 're_embed_exif']);
    assert.equal(descPatch.body.description, 'Flushed via backdrop click');

    // 2. jobLocked: true renders Read-only pill and disables inputs, dropdowns, and Re-embed EXIF (Optional)
    openItemDetailModal({
      item: {
        id: 502,
        job_id: 5,
        filename: 'clip.mp4',
        extension: '.mp4',
        output_path: 'C:\\Out\\clip.mp4',
        media_type: 'video',
        status: 'running',
        exif_status: 'pending',
        size_bytes: 4096,
        title: 'Locked Video',
        description: 'Locked Video Desc',
        keywords: ['clip'],
        platform_meta: {}
      },
      settings: {},
      api,
      jobLocked: true
    });

    assert.equal(doc.getElementById('modalAutosavePill').textContent, 'Read-only');
    assert.equal(doc.getElementById('modalTitleInput').disabled, true);
    assert.equal(doc.getElementById('modalReEmbedBtn').disabled, true);
    assert.equal(doc.querySelector('#modalMiriContentTypeHost .custom-select-value').textContent, 'Video');
    assert.equal(doc.querySelector('#modalCountry123rfHost .custom-select-trigger').disabled, true);
    doc.getElementById('modalCloseBtn').click();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(doc.getElementById('modalRoot').hidden, true);
  } finally {
    dom.cleanup();
  }
});

test('mountWorkspacePage enforces Addendum 6 Workspace controls, key reveal, compact Verify summary, Custom bounds override, CSV 0-platform warning, and preview modal polish', async () => {
  const revealCalls = [];
  const createPayloads = [];
  const realKeysByProvider = {
    Gemini: ['AIzaSyRealAlpha1111', 'AIzaSyRealInvalid2222', 'AIzaSyRealGamma3333'],
    Custom: ['sk-custom-secret-9999']
  };
  const maskKey = (k) => `${k.slice(0, 4)}...${k.slice(-4)}`;

  const dom = installDomGlobals({
    rjMeta: {
      selectFiles: async () => ['C:\\In\\a.jpg', 'C:\\In\\b.jpg', 'C:\\In\\c.jpg'],
      selectFolders: async () => [],
      selectFolder: async () => 'C:\\Out',
      openPath: async () => true
    }
  });
  try {
    const ctx = createMockCtx(dom, {
      api: {
        async saveSettings(payload) {
          ctx.savedPatches.push(payload);
          const next = { ...ctx.store.getState().settings, ...payload };
          if (payload.api_keys_by_provider) {
            const maskedMap = {};
            for (const [prov, list] of Object.entries(payload.api_keys_by_provider)) {
              const rawList = Array.isArray(list) ? list : [];
              const prevReal = realKeysByProvider[prov] || [];
              const updatedReal = rawList.map((entry, idx) =>
                entry.includes('...') ? (prevReal[idx] || entry) : entry
              );
              realKeysByProvider[prov] = updatedReal;
              maskedMap[prov] = updatedReal.map((entry) =>
                entry.includes('...') ? entry : maskKey(entry)
              );
            }
            next.api_keys_by_provider = maskedMap;
          }
          return { settings: next };
        },
        async revealProviderKeys(provider) {
          revealCalls.push(provider);
          const keys = realKeysByProvider[provider] || [];
          return { provider, api_keys: [...keys], count: keys.length };
        },
        async verifyProviderKeys({ provider, api_keys }) {
          const list = Array.isArray(api_keys) ? api_keys : [];
          return {
            provider,
            total: list.length,
            valid_count: Math.max(0, list.length - 1),
            invalid_count: list.length > 0 ? 1 : 0,
            results: list.map((key, index) => ({
              index,
              masked_key: key.includes('...') ? key : maskKey(key),
              valid: index !== 1,
              http_status: index === 1 ? 401 : 200
            }))
          };
        },
        async fetchProviderModels() {
          return {
            provider: 'Gemini',
            models: ['vision-pro', 'text-only'],
            recommended_models: ['vision-pro'],
            displayed_models: ['vision-pro'],
            total_count: 2,
            recommended_count: 1
          };
        },
        async inspectSources() {
          return {
            files: [
              { path: 'C:\\In\\a.jpg', filename: 'a.jpg', extension: '.jpg', media_type: 'image', size_bytes: 1024 },
              { path: 'C:\\In\\b.jpg', filename: 'b.jpg', extension: '.jpg', media_type: 'image', size_bytes: 1024 },
              { path: 'C:\\In\\c.jpg', filename: 'c.jpg', extension: '.jpg', media_type: 'image', size_bytes: 1024 }
            ],
            unsupported_count: 0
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
              { id: 701, job_id: 7, filename: 'a.jpg', media_type: 'image', status: 'running', pipeline_step: 'prepare_media', exif_status: 'pending' },
              { id: 702, job_id: 7, filename: 'b.jpg', media_type: 'image', status: 'pending', exif_status: 'pending' },
              { id: 703, job_id: 7, filename: 'c.jpg', media_type: 'image', status: 'pending', exif_status: 'pending' }
            ]
          };
        }
      }
    });

    ctx.autosave.dispose();
    ctx.autosave = new SettingsAutosave({ api: ctx.api, store: ctx.store, delayMs: 50, savedDisplayMs: 45 });
    ctx.store.setSettings({
      output_dir: 'C:\\Out',
      provider: 'Gemini',
      api_keys_by_provider: {
        Gemini: realKeysByProvider.Gemini.map(maskKey),
        Custom: realKeysByProvider.Custom.map(maskKey)
      },
      models_by_provider: { Gemini: ['vision-pro'] },
      selected_model_by_provider: { Gemini: 'vision-pro' },
      model: 'vision-pro',
      priority: 'Detailed',
      auto_export_csv: true,
      csv_export_platforms: ['adobe_stock']
    });
    ctx.store.patch({ autosaveStatus: 'idle', autosaveError: '' });

    const unmount = mountWorkspacePage(dom.document.getElementById('appViewRoot'), ctx);
    const doc = dom.document;

    // 1. Neutral +Add, removed footer Open Output, subtle auto-hiding autosave pill
    const addBtn = doc.getElementById('wsAddMenuBtn');
    assert.equal(addBtn.classList.contains('btn--primary'), false);
    assert.equal(addBtn.classList.contains('btn--sm'), true);
    assert.equal(doc.getElementById('wsOpenOutputFooterBtn'), null);

    const autosavePill = doc.getElementById('wsAutosavePill');
    assert.equal(autosavePill.hidden, true);
    assert.equal(autosavePill.dataset.state, 'idle');

    // 2. Clean Provider dropdown (no key-count meta), API Keys (x) label, trash Clear icon, no spellcheck
    const providerMetas = doc.querySelectorAll('#wsProviderSelectHost .custom-select-option-meta');
    assert.equal(providerMetas.length, 0);
    assert.equal(doc.getElementById('wsApiKeysLabel').textContent, 'API Keys (3)');
    const clearBtn = doc.getElementById('wsClearKeysBtn');
    assert.equal(clearBtn.classList.contains('btn--icon'), true);
    assert.equal(clearBtn.textContent.trim(), '');

    const keysInput = doc.getElementById('wsApiKeysInput');
    assert.equal(keysInput.getAttribute('spellcheck'), 'false');
    assert.equal(keysInput.getAttribute('autocomplete'), 'off');
    assert.equal(keysInput.getAttribute('autocapitalize'), 'off');
    assert.equal(keysInput.readOnly, false);
    assert.equal(keysInput.style.webkitTextSecurity, 'disc');
    assert.equal(keysInput.classList.contains('is-keys-masked'), true);

    // Wait for async password-style real-key hydration while visually masked (zero literal bullet chars)
    await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(revealCalls, ['Gemini']);
    assert.equal(keysInput.value, 'AIzaSyRealAlpha1111\nAIzaSyRealInvalid2222\nAIzaSyRealGamma3333');
    assert.equal(keysInput.style.webkitTextSecurity, 'disc');

    // 3. Eye toggle reveals/hides visually via webkitTextSecurity without substituting literal bullets
    doc.getElementById('wsToggleKeysMaskBtn').click();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(keysInput.value, 'AIzaSyRealAlpha1111\nAIzaSyRealInvalid2222\nAIzaSyRealGamma3333');
    assert.equal(keysInput.style.webkitTextSecurity, 'none');
    assert.equal(keysInput.classList.contains('is-keys-masked'), false);

    doc.getElementById('wsToggleKeysMaskBtn').click();
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(keysInput.value, 'AIzaSyRealAlpha1111\nAIzaSyRealInvalid2222\nAIzaSyRealGamma3333');
    assert.equal(keysInput.style.webkitTextSecurity, 'disc');
    assert.equal(keysInput.classList.contains('is-keys-masked'), true);

    doc.getElementById('wsToggleKeysMaskBtn').click();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(keysInput.value, 'AIzaSyRealAlpha1111\nAIzaSyRealInvalid2222\nAIzaSyRealGamma3333');
    doc.querySelector('#wsProviderSelectHost [data-value="Custom"]').click();
    await new Promise((r) => setTimeout(r, 25));
    assert.equal(keysInput.style.webkitTextSecurity, 'disc');
    assert.equal(keysInput.value, 'sk-custom-secret-9999');
    doc.querySelector('#wsProviderSelectHost [data-value="Gemini"]').click();
    await new Promise((r) => setTimeout(r, 25));
    assert.equal(keysInput.style.webkitTextSecurity, 'disc');
    assert.equal(keysInput.value, 'AIzaSyRealAlpha1111\nAIzaSyRealInvalid2222\nAIzaSyRealGamma3333');

    // 4. Compact Verify summary bar + invalid-first Details + Remove Invalid + dismiss
    doc.getElementById('wsVerifyKeysBtn').click();
    await new Promise((r) => setTimeout(r, 25));
    const summaryBar = doc.getElementById('wsVerifySummaryBar');
    assert.ok(summaryBar);
    assert.ok(summaryBar.textContent.includes('2 valid'));
    assert.ok(summaryBar.textContent.includes('1 invalid'));
    const detailsList = doc.getElementById('wsVerifyDetailsList');
    assert.equal(detailsList.hidden, true);
    doc.getElementById('wsToggleVerifyDetailsBtn').click();
    assert.equal(doc.getElementById('wsVerifyDetailsList').hidden, false);
    const verifyRows = doc.querySelectorAll('#wsVerifyDetailsList .key-verify-row');
    assert.equal(verifyRows[0].textContent.includes('AIza...2222'), true);

    doc.getElementById('wsRemoveInvalidKeysBtn').click();
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(doc.getElementById('wsApiKeysLabel').textContent, 'API Keys (2)');
    assert.equal(keysInput.value, 'AIzaSyRealAlpha1111\nAIzaSyRealGamma3333');
    assert.equal(keysInput.style.webkitTextSecurity, 'disc');
    assert.ok(doc.getElementById('wsVerifySummaryBar').textContent.includes('2 valid'));
    assert.ok(doc.getElementById('wsVerifySummaryBar').textContent.includes('0 invalid'));
    doc.getElementById('wsDismissVerifyBtn').click();
    assert.equal(doc.getElementById('wsVerifySummaryBar'), null);

    // 5. Simplified model stats hint + autosave pill auto-hide after savedDisplayMs
    doc.getElementById('wsFetchModelsBtn').click();
    await new Promise((r) => setTimeout(r, 85));
    assert.equal(doc.getElementById('wsModelStatsHint').textContent, 'Showing 1 of 2 models');
    assert.ok(doc.getElementById('wsAiBannerHost').textContent.includes('Loaded 1 model(s) from Gemini'));
    assert.equal(doc.getElementById('wsAutosavePill').hidden, false);
    assert.equal(doc.getElementById('wsAutosavePill').dataset.state, 'saved');
    await new Promise((r) => setTimeout(r, 85));
    assert.equal(doc.getElementById('wsAutosavePill').hidden, true);
    assert.equal(doc.getElementById('wsAutosavePill').dataset.state, 'idle');

    // 6. 0-platform warning hint in CSV Settings + disabled Start guard until a platform is selected
    doc.querySelector('[data-ws-platform="adobe_stock"]').click();
    await new Promise((r) => setTimeout(r, 25));
    assert.ok(doc.getElementById('wsCsvZeroPlatformHint'));

    // 7. Custom bounds override in Start + 1/x active footer counter + polished Preview Modal
    doc.getElementById('wsAddMenuBtn').click();
    doc.getElementById('wsAddFilesBtn').click();
    await new Promise((r) => setTimeout(r, 25));
    assert.equal(doc.getElementById('wsStartBtn').disabled, true);

    doc.querySelector('[data-ws-platform="adobe_stock"]').click();
    assert.equal(doc.getElementById('wsStartBtn').disabled, false);

    doc.querySelector('#wsPriorityHost [data-value="Custom"]').click();
    doc.querySelectorAll('#wsTitleMaxHost .stepper-btn')[0].click();
    const expectedTitleMax = Number(doc.querySelector('#wsTitleMaxHost .stepper-input').value);

    doc.getElementById('wsStartBtn').click();
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(createPayloads[0].settings_override.priority, 'Custom');
    assert.equal(createPayloads[0].settings_override.custom_title_max, expectedTitleMax);
    assert.equal(createPayloads[0].settings_override.title_max_chars, expectedTitleMax);
    assert.equal(doc.getElementById('wsFooterSummary').textContent, 'Job #7 (1/3)');

    ctx.store.applyWsEvent({ type: 'item_update', job_id: 7, item_id: 702, status: 'running', pipeline_step: 'ai_completion' });
    assert.equal(doc.getElementById('wsFooterSummary').textContent, 'Job #7 (2/3)');

    doc.querySelector('#wsQueueHost .hud-queue-row').dispatchEvent({ type: 'dblclick', bubbles: true });
    assert.ok(doc.querySelector('.modal-dialog--preview'));
    assert.equal(doc.getElementById('wsPreviewCancelBtn'), null);
    const showGalleryBtn = doc.getElementById('wsPreviewShowGalleryBtn');
    assert.equal(showGalleryBtn.classList.contains('btn--primary'), false);
    assert.equal(showGalleryBtn.classList.contains('btn--teal'), true);
    doc.getElementById('wsPreviewCloseBtn').click();

    unmount();
    ctx.autosave.dispose();
  } finally {
    dom.cleanup();
  }
});

test('CustomSelect supports per-option actionIcon/onAction without selection side-effects and viewport-safe CSV overlay positioning', () => {
  const dom = installDomGlobals();
  try {
    const doc = dom.document;
    const changes = [];
    const actions = [];

    const actionHost = doc.createElement('div');
    doc.body.appendChild(actionHost);
    const actionSelect = new CustomSelect(actionHost, {
      items: [
        { value: '1', label: 'Job #1', actionIcon: 'trash', actionTitle: 'Delete Job #1', actionTone: 'danger' },
        { value: '2', label: 'Job #2 (Running)', actionIcon: 'trash', actionTitle: 'Cannot delete', actionDisabled: true }
      ],
      value: '1',
      onChange: (val) => changes.push(val),
      onAction: (item) => actions.push(item.value)
    });

    actionSelect.triggerBtn.click();
    assert.equal(actionSelect.isOpen, true);
    const rowBtns = actionHost.querySelectorAll('.custom-select-option.has-action');
    assert.equal(rowBtns.length, 2);

    const disabledActionBtn = rowBtns[1].querySelector('.custom-select-option-action');
    assert.equal(disabledActionBtn.disabled, true);
    disabledActionBtn.click();
    assert.deepEqual(actions, []);

    const activeActionBtn = rowBtns[0].querySelector('.custom-select-option-action');
    activeActionBtn.click();
    assert.deepEqual(actions, ['1']);
    assert.deepEqual(changes, []);
    assert.equal(actionSelect.isOpen, false);

    actionSelect.triggerBtn.click();
    rowBtns[1].click();
    assert.deepEqual(changes, ['2']);

    const scrollTable = doc.createElement('div');
    scrollTable.className = 'items-table-scroll';
    const cellHost = doc.createElement('div');
    scrollTable.appendChild(cellHost);
    doc.body.appendChild(scrollTable);

    const overlaySelect = new CustomSelect(cellHost, {
      items: Array.from({ length: 10 }, (_, idx) => ({ value: `cat-${idx}`, label: `Category ${idx}` })),
      value: 'cat-0',
      searchable: true,
      menuMinWidth: 210
    });
    overlaySelect.triggerBtn.getBoundingClientRect = () => ({
      top: 720,
      left: 1140,
      right: 1260,
      bottom: 752,
      width: 120,
      height: 32
    });
    overlaySelect.menuEl.getBoundingClientRect = () => ({
      top: 0,
      left: 0,
      right: 210,
      bottom: 240,
      width: 210,
      height: 240
    });

    overlaySelect.triggerBtn.click();
    assert.equal(overlaySelect.isOpen, true);
    assert.equal(overlaySelect.menuEl.classList.contains('is-viewport-overlay'), true);
    assert.equal(overlaySelect.menuEl.classList.contains('is-dropup'), true);
    assert.equal(overlaySelect.menuEl.classList.contains('is-align-right'), true);
    assert.equal(overlaySelect.menuEl.style.top, 'auto');
    assert.ok(overlaySelect.menuEl.style.bottom.endsWith('px'));
    assert.ok(overlaySelect.menuEl.style.left.endsWith('px'));
    assert.equal(overlaySelect.menuEl.style.minWidth, '210px');

    overlaySelect.close();
    assert.equal(overlaySelect.menuEl.classList.contains('is-viewport-overlay'), false);
    assert.equal(overlaySelect.menuEl.style.top, '');
    assert.equal(overlaySelect.menuEl.style.left, '');

    actionSelect.destroy();
    overlaySelect.destroy();
  } finally {
    dom.cleanup();
  }
});

test('mountResultsPage enforces Addendum 6 inline Delete Job, single-row toolbar & selection parity, RJ_Auto_Clipper popovers, card redesign without EXIF badges, and clean footer', async () => {
  const dom = installDomGlobals();
  try {
    const deletedJobs = [];
    const ctx = createMockCtx(dom, {
      api: {
        async deleteJob(jobId) {
          deletedJobs.push(jobId);
          return { deleted: true, job_id: jobId };
        }
      }
    });

    ctx.store.patch({
      jobs: [
        { id: 10, status: 'completed', output_dir: 'C:\\OutA', completed_items: 4, total_items: 4 },
        { id: 11, status: 'completed', output_dir: 'C:\\OutB', completed_items: 2, total_items: 2 },
        { id: 12, status: 'running', output_dir: 'C:\\OutC', completed_items: 0, total_items: 1 }
      ]
    });
    ctx.store.patchResults({
      selectedJobId: 10,
      items: [
        {
          id: 101,
          job_id: 10,
          filename: 'zeta.jpg',
          media_type: 'image',
          status: 'completed',
          exif_status: 'exif_timeout',
          size_bytes: 5120,
          title: 'Short',
          keywords: ['one', 'two', 'three', 'four'],
          platform_meta: {}
        },
        {
          id: 102,
          job_id: 10,
          filename: 'alpha.svg',
          media_type: 'vector',
          status: 'failed',
          exif_status: 'exif_failed',
          size_bytes: 1024,
          title: 'Very Long Vector Illustration Title',
          keywords: ['alpha'],
          platform_meta: {}
        },
        {
          id: 103,
          job_id: 10,
          filename: 'beta.mp4',
          media_type: 'video',
          status: 'completed',
          exif_status: 'exif_ok',
          size_bytes: 12288,
          title: 'Medium Video Title',
          keywords: ['video', 'motion'],
          platform_meta: {}
        }
      ],
      total: 3,
      exports: []
    });

    const unmount = mountResultsPage(dom.document.getElementById('appViewRoot'), ctx);
    const doc = dom.document;
    await new Promise((r) => setTimeout(r, 25));

    // 1. Standalone Delete Job button removed; inline hover trash exists per job option; running job delete disabled
    assert.equal(doc.getElementById('resDeleteJobBtn'), null);
    assert.equal(doc.querySelector('#resToolbar').classList.contains('res-studio-toolbar'), true);
    assert.ok(doc.querySelector('.toolbar-left #resSelectionBar'));
    assert.equal(doc.getElementById('resFooterBadges').textContent.includes('Completed'), false);

    doc.querySelector('#resJobSelectHost .custom-select-trigger').click();
    assert.equal(doc.querySelector('#resJobSelectHost [data-select-action="12"]').disabled, true);
    doc.querySelector('#resJobSelectHost [data-select-action="11"]').click();
    assert.equal(doc.getElementById('modalRoot').hidden, false);
    doc.getElementById('dialogConfirmBtn').click();
    await new Promise((r) => setTimeout(r, 25));
    assert.deepEqual(deletedJobs, [11]);
    assert.equal(ctx.store.getState().results.selectedJobId, 10);
    assert.equal(ctx.store.getState().jobs.length, 2);

    // 2. Grid and List cards showcase Filename, Title, Keywords preview, Status badge, Edit, and ZERO EXIF or N kw badges
    const gridCards = () => doc.querySelectorAll('#resGalleryViewHost .gallery-card');
    assert.equal(gridCards().length, 3);
    assert.ok(gridCards()[0].querySelector('.gallery-card-keywords-text').textContent.includes('one, two, three, four'));
    assert.equal(gridCards()[0].querySelector('.gallery-card-kw-count'), null);
    assert.equal(gridCards()[0].querySelector('.gallery-thumb-pill'), null);
    assert.ok(gridCards()[0].querySelector('.gallery-thumb-badges .status-dot-badge'));
    assert.equal(doc.getElementById('resGalleryViewHost').textContent.includes('EXIF Timeout'), false);
    assert.equal(doc.getElementById('resGalleryViewHost').textContent.includes('EXIF Failed'), false);

    doc.getElementById('resViewListBtn').click();
    const listCards = () => doc.querySelectorAll('#resGalleryViewHost .rc-clip-card.is-list');
    assert.equal(listCards().length, 3);
    assert.ok(listCards()[0].querySelector('.gallery-card-keywords-text').textContent.includes('one, two, three, four'));
    assert.equal(doc.getElementById('resGalleryViewHost').textContent.includes('EXIF Timeout'), false);

    // 3. Workspace 1:1 plain-click selection toggle (off clears highlight cleanly)
    listCards()[0].click();
    assert.deepEqual(ctx.store.getState().results.selectedItemIds, [101]);
    assert.equal(ctx.store.getState().results.focusItemId, null);
    assert.equal(listCards()[0].classList.contains('is-selected'), true);
    listCards()[0].click();
    assert.deepEqual(ctx.store.getState().results.selectedItemIds, []);
    assert.equal(listCards()[0].classList.contains('is-selected'), false);

    // 4. RJ_Auto_Clipper-style Sort by, icon-only Media Filter, and Status popovers with single-open mutual exclusion
    const mediaBtn = doc.getElementById('resMediaMenuBtn');
    assert.equal(mediaBtn.textContent.trim(), '');
    assert.equal(mediaBtn.classList.contains('btn--icon'), true);

    doc.getElementById('resSortMenuBtn').click();
    assert.equal(doc.getElementById('resSortPopover').hidden, false);
    assert.equal(doc.getElementById('resMediaPopover').hidden, true);
    assert.equal(doc.getElementById('resStatusPopover').hidden, true);

    mediaBtn.click();
    assert.equal(doc.getElementById('resMediaPopover').hidden, false);
    assert.equal(doc.getElementById('resSortPopover').hidden, true);

    doc.dispatchEvent({ type: 'keydown', key: 'Escape' });
    assert.equal(doc.getElementById('resMediaPopover').hidden, true);

    // Sort by Size Descending -> beta.mp4 (12KB), zeta.jpg (5KB), alpha.svg (1KB)
    doc.getElementById('resSortMenuBtn').click();
    doc.querySelector('#resSortPopover [data-sort-field="size"]').click();
    doc.getElementById('resSortMenuBtn').click();
    doc.querySelector('#resSortPopover [data-sort-dir="desc"]').click();
    assert.deepEqual(
      listCards().map((c) => c.querySelector('.gallery-card-title').textContent.trim()),
      ['beta.mp4', 'zeta.jpg', 'alpha.svg']
    );

    // Filter by Media = vector -> only alpha.svg
    mediaBtn.click();
    doc.querySelector('#resMediaPopover [data-media-filter="vector"]').click();
    assert.equal(mediaBtn.classList.contains('is-active'), true);
    assert.equal(listCards().length, 1);
    assert.equal(listCards()[0].querySelector('.gallery-card-title').textContent.trim(), 'alpha.svg');

    // Reset Media to All Media, then Filter by Status = completed -> beta.mp4, zeta.jpg
    mediaBtn.click();
    doc.querySelector('#resMediaPopover [data-media-filter=""]').click();
    assert.equal(mediaBtn.classList.contains('is-active'), false);

    doc.getElementById('resStatusMenuBtn').click();
    doc.querySelector('#resStatusPopover [data-status-filter="completed"]').click();
    assert.equal(doc.getElementById('resStatusBtnLabel').textContent, 'Completed');
    assert.equal(listCards().length, 2);

    unmount();
    ctx.autosave.dispose();
  } finally {
    dom.cleanup();
  }
});

test('openItemDetailModal enforces Addendum 6 Metadata Editor title, paired cards, btn--teal dirty-gating, EXIF error retry, and auto-hiding pill', async () => {
  const dom = installDomGlobals();
  try {
    const doc = dom.document;
    const patches = [];
    let nextExifStatus = 'exif_ok';
    let nextErrorMessage = '';
    const api = {
      async patchAsset(id, body) {
        patches.push({ id, body });
        return {
          id,
          job_id: 15,
          filename: 'photo.jpg',
          extension: '.jpg',
          output_path: 'C:\\Out\\photo.jpg',
          media_type: 'image',
          status: 'completed',
          exif_status: body.re_embed_exif ? nextExifStatus : 'exif_ok',
          error_message: body.re_embed_exif ? nextErrorMessage : '',
          size_bytes: 2048,
          ...body
        };
      }
    };

    openItemDetailModal({
      item: {
        id: 601,
        job_id: 15,
        filename: 'photo.jpg',
        extension: '.jpg',
        output_path: 'C:\\Out\\photo.jpg',
        media_type: 'image',
        status: 'completed',
        exif_status: 'exif_ok',
        size_bytes: 2048,
        title: 'Clean Title',
        description: 'Clean Description',
        keywords: ['clean'],
        adobe_category_id: '8',
        shutterstock_category: 'Objects',
        platform_meta: {}
      },
      settings: { title_max_chars: 180, desc_max_chars: 180 },
      api,
      jobLocked: false,
      savedDisplayMs: 40
    });

    assert.equal(doc.getElementById('modalItemTitle').textContent, 'Metadata Editor — photo.jpg');
    assert.equal(doc.querySelectorAll('.platform-meta-triple').length, 1);
    assert.equal(doc.querySelectorAll('.platform-meta-pair').length, 1);
    const reEmbedBtn = doc.getElementById('modalReEmbedBtn');
    assert.equal(reEmbedBtn.classList.contains('btn--teal'), true);
    assert.equal(reEmbedBtn.classList.contains('btn--primary'), false);
    assert.equal(reEmbedBtn.disabled, true);

    const pill = doc.getElementById('modalAutosavePill');
    assert.equal(pill.hidden, true);
    assert.equal(pill.dataset.state, 'idle');

    // Editing metadata enables Re-embed EXIF and triggers Saving -> Saved -> auto-hide idle
    const titleEl = doc.getElementById('modalTitleInput');
    titleEl.value = 'Edited Title';
    titleEl.dispatchEvent({ type: 'input', bubbles: true });
    assert.equal(reEmbedBtn.disabled, false);
    assert.equal(pill.hidden, false);
    assert.equal(pill.dataset.state, 'saving');

    await new Promise((r) => setTimeout(r, 340));
    assert.equal(pill.dataset.state, 'saved');
    assert.equal(pill.hidden, false);
    await new Promise((r) => setTimeout(r, 70));
    assert.equal(pill.dataset.state, 'idle');
    assert.equal(pill.hidden, true);

    // Re-embed succeeds -> button resets to disabled until next edit
    reEmbedBtn.click();
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(patches[patches.length - 1].body.re_embed_exif, true);
    assert.equal(reEmbedBtn.disabled, true);

    doc.getElementById('modalCloseBtn').click();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(doc.getElementById('modalRoot').hidden, true);

    // Prior exif_failed / exif_timeout enables Re-embed EXIF immediately and surfaces dynamic error banner
    nextExifStatus = 'exif_ok';
    nextErrorMessage = '';
    openItemDetailModal({
      item: {
        id: 602,
        job_id: 15,
        filename: 'renamed_webp.jpg',
        extension: '.jpg',
        output_path: 'C:\\Out\\renamed_webp.jpg',
        media_type: 'image',
        status: 'completed',
        exif_status: 'exif_failed',
        error_message: 'Format mismatch: file header is WebP, not .jpg',
        size_bytes: 1024,
        title: 'Mismatch Item',
        description: 'Desc',
        keywords: ['webp'],
        platform_meta: {}
      },
      settings: {},
      api,
      jobLocked: false,
      savedDisplayMs: 40
    });

    const retryBtn = doc.getElementById('modalReEmbedBtn');
    const errHost = doc.getElementById('modalErrorBannerHost');
    assert.equal(retryBtn.disabled, false);
    assert.equal(errHost.hidden, false);
    assert.ok(errHost.textContent.includes('Format mismatch: file header is WebP'));

    retryBtn.click();
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(errHost.hidden, true);
    assert.equal(retryBtn.disabled, true);

    doc.getElementById('modalCloseBtn').click();
    await new Promise((r) => setTimeout(r, 20));
  } finally {
    dom.cleanup();
  }
});

test('mountResultsPage enforces Addendum 6 fixed CSV table, extensionless stems, inline dropdowns, removed Export Directory, and reactive WS refresh', async () => {
  const dom = installDomGlobals();
  try {
    const patchCalls = [];
    let currentExports = [];
    let currentItems = [
      {
        id: 201,
        job_id: 20,
        filename: 'portrait.jpg',
        extension: '.jpg',
        output_path: 'C:\\Out\\portrait.jpg',
        media_type: 'image',
        status: 'completed',
        exif_status: 'exif_ok',
        size_bytes: 4096,
        title: 'Initial Portrait',
        description: 'Studio portrait desc',
        keywords: ['portrait'],
        adobe_category_id: '13',
        shutterstock_category: 'People',
        platform_meta: {}
      },
      {
        id: 202,
        job_id: 20,
        filename: 'hero.svg',
        extension: '.svg',
        output_path: 'C:\\Out\\hero.svg',
        media_type: 'vector',
        status: 'completed',
        exif_status: 'skipped_unsupported',
        size_bytes: 1024,
        title: 'Hero Vector',
        description: 'Clean icon',
        keywords: ['vector'],
        adobe_category_id: '8',
        shutterstock_category: 'Objects',
        platform_meta: {}
      },
      {
        id: 203,
        job_id: 20,
        filename: 'clip.mp4',
        extension: '.mp4',
        output_path: 'C:\\Out\\clip.mp4',
        media_type: 'video',
        status: 'completed',
        exif_status: 'exif_ok',
        size_bytes: 8192,
        title: 'Motion Clip',
        description: 'Aerial video loop',
        keywords: ['motion'],
        adobe_category_id: '20',
        shutterstock_category: 'Nature',
        platform_meta: {}
      }
    ];

    const ctx = createMockCtx(dom, {
      api: {
        async listJobItems(jobId) {
          return { job_id: jobId, items: currentItems, total: currentItems.length };
        },
        async getJobExports() {
          return { output_dir: 'C:\\Out\\output_csv', files: currentExports };
        },
        async patchAsset(id, body) {
          patchCalls.push({ id, body });
          const existing = currentItems.find((it) => it.id === id) || {};
          const updated = {
            ...existing,
            ...body,
            platform_meta: { ...(existing.platform_meta || {}), ...(body.platform_meta || {}) }
          };
          currentItems = currentItems.map((it) => (it.id === id ? updated : it));
          return updated;
        }
      }
    });

    ctx.store.patch({
      jobs: [{ id: 20, status: 'running', output_dir: 'C:\\Out', completed_items: 0, total_items: 3 }]
    });
    ctx.store.patchResults({
      selectedJobId: 20,
      activeTab: 'csv',
      items: currentItems,
      total: 3,
      exports: currentExports
    });

    const unmount = mountResultsPage(dom.document.getElementById('appViewRoot'), ctx);
    const doc = dom.document;
    await new Promise((r) => setTimeout(r, 30));

    // 1. Export Directory sidebar controls removed; fixed-width CSV table + proportional <colgroup>
    assert.equal(doc.getElementById('resCsvOutInput'), null);
    assert.equal(doc.getElementById('resBrowseCsvOutBtn'), null);
    assert.equal(doc.getElementById('resOpenCsvOutBtn'), null);
    assert.equal(doc.querySelector('#resCsvViewHost table').classList.contains('csv-preview-table'), true);

    const checkPlatformTable = (platId, expectedCount, expectedStems, expectedTitles) => {
      doc.querySelector(`#resCsvPlatformHost [data-value="${platId}"]`).click();
      const cols = doc.querySelectorAll('#resCsvColgroup col');
      const ths = doc.querySelectorAll('#resCsvThead th');
      assert.equal(cols.length, expectedCount);
      assert.equal(ths.length, expectedCount);
      const sumPct = cols.reduce((acc, col) => {
        const styleAttr = col.getAttribute('style') || '';
        const m = styleAttr.match(/width:\s*([\d.]+)%/i);
        return acc + (m ? Number.parseFloat(m[1]) : 0);
      }, 0);
      assert.equal(Math.round(sumPct), 100);

      const cells = doc.querySelectorAll('#resCsvTbody .csv-filename-cell');
      assert.equal(cells.length, expectedStems.length);
      for (let i = 0; i < cells.length; i += 1) {
        assert.equal(cells[i].querySelectorAll('div').length, 1);
        const stemEl = cells[i].querySelector('.csv-filename-stem');
        assert.equal(stemEl.textContent, expectedStems[i]);
        assert.equal(stemEl.getAttribute('title'), expectedTitles[i]);
      }
    };

    checkPlatformTable('adobe_stock', 7, ['portrait', 'hero', 'clip'], ['portrait.jpg', 'hero.svg', 'clip.mp4']);
    checkPlatformTable('shutterstock', 9, ['portrait', 'clip'], ['portrait.jpg', 'clip.mp4']);
    checkPlatformTable('123rf', 6, ['portrait', 'clip'], ['portrait.jpg', 'clip.mp4']);
    checkPlatformTable('vecteezy', 7, ['portrait', 'clip'], ['portrait.jpg', 'clip.mp4']);
    checkPlatformTable('depositphotos', 7, ['portrait', 'clip'], ['portrait.jpg', 'clip.mp4']);
    checkPlatformTable('miricanvas', 7, ['portrait', 'hero', 'clip'], ['portrait.jpg', 'hero.svg', 'clip.mp4']);

    // Finish job first so inline edits are unlocked
    currentItems = currentItems.map((it) =>
      it.id === 201 ? { ...it, title: 'Refreshed After Finish' } : it
    );
    ctx.store.applyWsEvent({ type: 'job_finished', job_id: 20, status: 'completed', completed_items: 3 });
    await new Promise((r) => setTimeout(r, 30));

    // Switch back to Adobe Stock -> reactive job_finished updated title and unlocked inline dropdowns
    doc.querySelector('#resCsvPlatformHost [data-value="adobe_stock"]').click();
    assert.equal(doc.querySelector('#resCsvTbody tr[data-csv-row-id="201"] [data-csv-field="title"]').value, 'Refreshed After Finish');

    // Inline Adobe Category searchable CustomSelect
    const adobeRowSelect = doc.querySelector('#resCsvTbody tr[data-csv-row-id="201"] [data-csv-select="adobe_category_id"]');
    adobeRowSelect.querySelector('.custom-select-trigger').click();
    assert.equal(adobeRowSelect.querySelector('.custom-select-menu').classList.contains('is-viewport-overlay'), true);
    adobeRowSelect.querySelector('[data-value="11"]').click();
    await new Promise((r) => setTimeout(r, 25));
    assert.equal(patchCalls[0].body.adobe_category_id, '11');

    // Inline Shutterstock Category CustomSelect distinguishes Image (26+None) vs Video (19+None)
    doc.querySelector('#resCsvPlatformHost [data-value="shutterstock"]').click();
    const ssImgSelect = doc.querySelector('#resCsvTbody tr[data-csv-row-id="201"] [data-csv-select="shutterstock_category"]');
    const ssVidSelect = doc.querySelector('#resCsvTbody tr[data-csv-row-id="203"] [data-csv-select="shutterstock_category"]');
    assert.equal(ssImgSelect.querySelectorAll('.custom-select-option').length, 27);
    assert.equal(ssVidSelect.querySelectorAll('.custom-select-option').length, 20);
    ssVidSelect.querySelector('[data-value="Technology"]').click();
    await new Promise((r) => setTimeout(r, 25));
    assert.equal(patchCalls[1].body.shutterstock_category, 'Technology');

    // Inline 123RF Country searchable CustomSelect
    doc.querySelector('#resCsvPlatformHost [data-value="123rf"]').click();
    assert.equal(doc.querySelectorAll('#resCsvThead th').some((th) => th.textContent.trim() === '123rf_filename'), false);
    const rfCountrySelect = doc.querySelector('#resCsvTbody tr[data-csv-row-id="201"] [data-csv-select="country_123rf"]');
    rfCountrySelect.querySelector('.custom-select-trigger').click();
    const rfSearch = rfCountrySelect.querySelector('.custom-select-search input');
    rfSearch.value = 'japan';
    rfSearch.dispatchEvent({ type: 'input', bubbles: true });
    rfSearch.dispatchEvent({ type: 'keydown', key: 'Enter', bubbles: true });
    await new Promise((r) => setTimeout(r, 25));
    assert.equal(patchCalls[2].body.platform_meta.country_123rf, 'JP');

    // Reactive csv_export WS event refreshes sidebar platform badges without switching jobs
    assert.ok(doc.querySelector('[data-platform-card="adobe_stock"]').textContent.includes('Not Exported'));
    currentExports = [
      {
        platform: 'adobe_stock',
        filename: 'adobe_stock_export.csv',
        path: 'C:\\Out\\output_csv\\adobe_stock_export.csv',
        exists: true,
        size_bytes: 768,
        needs_reexport: false,
        compatible_count: 3,
        total_completed: 3
      }
    ];
    ctx.store.applyWsEvent({ type: 'csv_export', job_id: 20, ok: true });
    await new Promise((r) => setTimeout(r, 30));
    assert.ok(doc.querySelector('[data-platform-card="adobe_stock"]').textContent.includes('768 B'));

    unmount();
    ctx.autosave.dispose();
  } finally {
    dom.cleanup();
  }
});

test('mountSettingsPage enforces Addendum 6 column order, 4-state dependency lock machine, auto-hiding autosave pill, and footer cleanup', async () => {
  const dom = installDomGlobals();
  try {
    let resolveDownload = null;
    const downloadCalls = [];
    const ctx = createMockCtx(dom, {
      api: {
        async downloadTool(toolId, force) {
          downloadCalls.push({ toolId, force });
          return await new Promise((resolve) => {
            resolveDownload = resolve;
          });
        }
      }
    });
    ctx.autosave.dispose();
    ctx.autosave = new SettingsAutosave({ api: ctx.api, store: ctx.store, delayMs: 50, savedDisplayMs: 40 });

    ctx.store.patch({
      dependencies: {
        exiftool: { installed: true, version: '13.26', path: 'C:\\exiftool\\exiftool.EXE', source: 'path' },
        ghostscript: { installed: false, version: '', path: null, source: null },
        ffmpeg: { installed: false, version: '', path: null, source: null }
      },
      downloadStatus: {
        exiftool: { status: 'idle', progress: '0%', error: null },
        ghostscript: { status: 'idle', progress: '0%', error: null },
        ffmpeg: { status: 'idle', progress: '0%', error: null }
      }
    });

    const unmount = mountSettingsPage(dom.document.getElementById('appViewRoot'), ctx);
    const doc = dom.document;
    await new Promise((r) => setTimeout(r, 20));

    // 1. Footer cleanup & auto-hiding autosave pill
    assert.equal(doc.getElementById('setViewLiveLogsBtn'), null);
    const pill = doc.getElementById('setAutosavePill');
    assert.equal(pill.hidden, true);
    assert.equal(pill.dataset.state, 'idle');

    const stepperIncBtn = doc.querySelectorAll('#setMaxEdgeHost .stepper-btn')[1];
    stepperIncBtn.click();
    assert.equal(pill.hidden, false);
    assert.equal(pill.dataset.state, 'saving');
    assert.equal(pill.textContent, 'Saving...');

    await new Promise((r) => setTimeout(r, 80));
    assert.equal(pill.dataset.state, 'saved');
    assert.equal(pill.textContent, 'Saved');
    assert.equal(pill.hidden, false);

    await new Promise((r) => setTimeout(r, 70));
    assert.equal(pill.dataset.state, 'idle');
    assert.equal(pill.hidden, true);

    // 2. Table columns: Tool | Version | Status | Action (centered Status & Action headers/cells, single-page visible immediately)
    const headerEls = doc.querySelectorAll('.rc-dep-table thead th');
    const headers = headerEls.map((th) => th.textContent.trim());
    assert.deepEqual(headers, ['Tool', 'Version', 'Status', 'Action']);
    assert.equal(headerEls[2].classList.contains('rc-dep-col-center'), true);
    assert.equal(headerEls[3].classList.contains('rc-dep-col-center'), true);

    const exifCells = doc.querySelectorAll('[data-tool-row="exiftool"] td');
    assert.equal(exifCells[1].textContent.trim(), '13.26');
    assert.equal(exifCells[1].textContent.includes('path'), false);
    assert.equal(exifCells[2].classList.contains('rc-dep-col-center'), true);
    assert.equal(exifCells[2].textContent.trim(), 'Installed');
    assert.equal(exifCells[3].classList.contains('rc-dep-col-center'), true);
    assert.ok(exifCells[3].querySelector('.rc-dep-action-cell'));

    // Installed row renders disabled check-only icon button (no "Installed" text, never triggers downloadTool)
    const installedBtn = doc.querySelector('[data-tool-row="exiftool"] [data-dep-state="installed"]');
    assert.equal(installedBtn.disabled, true);
    assert.equal(installedBtn.classList.contains('btn--dep-installed'), true);
    assert.equal(installedBtn.textContent.trim(), '');
    assert.equal(installedBtn.getAttribute('title'), 'Installed');
    assert.equal(installedBtn.getAttribute('aria-label'), 'Installed');
    assert.ok(installedBtn.innerHTML.includes('<svg'));
    installedBtn.click();
    assert.equal(downloadCalls.length, 0);

    // Missing rows start unlocked with Download buttons
    const gsDownloadBtn = () => doc.querySelector('[data-tool-row="ghostscript"] button');
    const ffDownloadBtn = () => doc.querySelector('[data-tool-row="ffmpeg"] button');
    assert.equal(gsDownloadBtn().disabled, false);
    assert.equal(gsDownloadBtn().textContent.trim(), 'Download');
    assert.equal(ffDownloadBtn().disabled, false);

    // 3. Clicking Download sets immediate Connecting state and locks sibling Missing tool
    gsDownloadBtn().click();
    assert.equal(downloadCalls.length, 1);
    assert.deepEqual(downloadCalls[0], { toolId: 'ghostscript', force: false });
    assert.equal(
      doc.querySelector('[data-tool-row="ghostscript"] .status-dot-badge--amber').textContent.trim(),
      'Connecting'
    );
    assert.equal(gsDownloadBtn().disabled, true);
    assert.equal(gsDownloadBtn().textContent.trim(), '...');
    assert.equal(ffDownloadBtn().disabled, true);

    // Finish initial POST and cycle active download phases: downloading -> extracting -> verifying
    resolveDownload({ status: 'started', tool: 'ghostscript' });
    await new Promise((r) => setTimeout(r, 20));

    for (const [phase, pct, expectedBadge, expectedBtn] of [
      ['downloading', '42%', 'Downloading', '42%'],
      ['extracting', '96%', 'Extracting', '96%'],
      ['verifying', '98%', 'Verifying', '98%']
    ]) {
      ctx.store.patch({
        downloadStatus: {
          ...ctx.store.getState().downloadStatus,
          ghostscript: { status: phase, progress: pct, error: null }
        }
      });
      assert.equal(
        doc.querySelector('[data-tool-row="ghostscript"] .status-dot-badge--amber').textContent.trim(),
        expectedBadge
      );
      assert.equal(gsDownloadBtn().disabled, true);
      assert.equal(gsDownloadBtn().textContent.trim(), expectedBtn);
      assert.equal(ffDownloadBtn().disabled, true);
    }

    // 4. Failed state renders red Failed badge + enabled Retry and unlocks sibling
    ctx.store.patch({
      downloadStatus: {
        ...ctx.store.getState().downloadStatus,
        ghostscript: { status: 'failed', progress: '0%', error: 'Checksum mismatch' }
      }
    });
    assert.equal(
      doc.querySelector('[data-tool-row="ghostscript"] .status-dot-badge--red').textContent.trim(),
      'Failed'
    );
    assert.equal(gsDownloadBtn().dataset.depState, 'failed');
    assert.equal(gsDownloadBtn().textContent.trim(), 'Retry');
    assert.equal(gsDownloadBtn().disabled, false);
    assert.equal(ffDownloadBtn().disabled, false);

    // Sibling active download locks Retry button on failed tool as well
    ctx.store.patch({
      downloadStatus: {
        ...ctx.store.getState().downloadStatus,
        ffmpeg: { status: 'downloading', progress: '15%', error: null }
      }
    });
    assert.equal(gsDownloadBtn().disabled, true);
    assert.equal(ffDownloadBtn().textContent.trim(), '15%');

    unmount();
    ctx.autosave.dispose();
  } finally {
    dom.cleanup();
  }
});

test('mountLogsPage enforces Addendum 6 footer cleanup, centered empty state, level filtering, and color hierarchy', () => {
  const dom = installDomGlobals();
  try {
    const ctx = createMockCtx(dom);
    ctx.store.patch({
      jobs: [{ id: 2, job_uid: 'uid-2', status: 'completed', output_dir: 'C:\\Out\\Job2', total_items: 4, completed_items: 4 }]
    });
    const unmount = mountLogsPage(dom.document.getElementById('appViewRoot'), ctx);
    const doc = dom.document;

    // 1. Footer cleanup & centered empty state
    assert.equal(doc.getElementById('logsWsBadge'), null);
    assert.equal(doc.getElementById('logsOpenSettingsToolsBtn'), null);
    assert.ok(doc.getElementById('logsOpenFolderBtn'));

    const viewport = doc.getElementById('logsViewport');
    assert.equal(viewport.classList.contains('is-empty'), true);
    assert.equal(
      viewport.querySelector('.logs-empty-state').textContent.trim(),
      'No logs match the active filters yet.'
    );

    // 2. Append INFO, SUCCESS, WARNING, ERROR entries -> clean timestamp/message format without #hash or [LEVEL] pills
    ctx.store.appendLog({ job_id: 'uid-2', db_job_id: 2, level: 'INFO', timestamp: '2026-11-30T06:00:01.100Z', message: 'Starting job' });
    ctx.store.appendLog({ job_id: 'uid-2', db_job_id: 2, level: 'SUCCESS', timestamp: '2026-11-30T06:00:02.200Z', message: 'Embedded EXIF' });
    ctx.store.appendLog({ job_id: 'uid-2', db_job_id: 2, level: 'WARNING', timestamp: '2026-11-30T06:00:03.300Z', message: 'No platforms selected' });
    ctx.store.appendLog({ job_id: 'uid-2', db_job_id: 2, level: 'ERROR', timestamp: '2026-11-30T06:00:04.400Z', message: 'Auth failed' });

    assert.equal(viewport.classList.contains('is-empty'), false);
    assert.equal(viewport.querySelectorAll('.log-line').length, 4);
    assert.equal(viewport.querySelector('.log-line-level'), null);
    assert.equal(viewport.querySelector('.log-line-job'), null);
    assert.ok(viewport.querySelector('.log-line--info .log-line-message'));
    assert.ok(viewport.querySelector('.log-line--success .log-line-message'));
    assert.ok(viewport.querySelector('.log-line--warning .log-line-message'));
    assert.ok(viewport.querySelector('.log-line--error .log-line-message'));
    assert.equal(viewport.querySelector('.log-line-time').textContent.trim(), '[2026-11-30 06:00:01.100]');

    // 3. Level filter coverage
    doc.querySelector('#logsLevelSegmented [data-value="INFO"]').click();
    assert.equal(viewport.querySelectorAll('.log-line').length, 2);
    doc.querySelector('#logsLevelSegmented [data-value="WARNING"]').click();
    assert.equal(viewport.querySelectorAll('.log-line').length, 1);
    doc.querySelector('#logsLevelSegmented [data-value="ERROR"]').click();
    assert.equal(viewport.querySelectorAll('.log-line').length, 1);
    doc.querySelector('#logsLevelSegmented [data-value="ALL"]').click();
    assert.equal(viewport.querySelectorAll('.log-line').length, 4);

    // 4. Clear restores empty state
    doc.getElementById('logsClearBtn').click();
    assert.equal(viewport.classList.contains('is-empty'), true);
    assert.ok(viewport.querySelector('.logs-empty-state'));

    unmount();
    ctx.autosave.dispose();
  } finally {
    dom.cleanup();
  }
});

test('mountWorkspacePage enforces Addendum 6 dismissible error banners and icon-only Clear API keys trash action', async () => {
  const dom = installDomGlobals();
  try {
    const ctx = createMockCtx(dom, {
      api: {
        async fetchProviderModels() {
          throw new BridgeApiError('Invalid API key', { status: 401 });
        }
      }
    });
    ctx.store.setSettings({
      output_dir: 'C:\\Out',
      provider: 'Gemini',
      api_keys_by_provider: { Gemini: ['AIza...1111', 'AIza...2222'] },
      models_by_provider: { Gemini: [] },
      selected_model_by_provider: { Gemini: '' }
    });

    const unmount = mountWorkspacePage(dom.document.getElementById('appViewRoot'), ctx);
    const doc = dom.document;

    assert.equal(doc.getElementById('wsApiKeysLabel').textContent, 'API Keys (2)');

    doc.getElementById('wsFetchModelsBtn').click();
    await new Promise((r) => setTimeout(r, 25));
    const bannerHost = doc.getElementById('wsAiBannerHost');
    assert.ok(bannerHost.querySelector('.banner--danger'));
    assert.ok(bannerHost.querySelector('.banner-dismiss'));

    bannerHost.querySelector('#wsDismissAiBannerBtn').click();
    assert.equal(bannerHost.innerHTML, '');

    doc.getElementById('wsClearKeysBtn').click();
    assert.equal(doc.getElementById('wsApiKeysInput').value, '');
    assert.equal(doc.getElementById('wsApiKeysLabel').textContent, 'API Keys (0)');
    await ctx.autosave.flush();
    assert.deepEqual(ctx.savedPatches[ctx.savedPatches.length - 1].api_keys_by_provider.Gemini, []);

    unmount();
    ctx.autosave.dispose();
  } finally {
    dom.cleanup();
  }
});

test('mountResultsPage enforces Title length/Keywords sorting, popover mutual exclusion, and active-job inline Delete Job fallback', async () => {
  const dom = installDomGlobals();
  try {
    const deletedJobs = [];
    const job10Items = [
      {
        id: 301,
        job_id: 10,
        filename: 'item_a.jpg',
        media_type: 'image',
        status: 'completed',
        size_bytes: 1024,
        title: 'Hi',
        keywords: ['one'],
        platform_meta: {}
      },
      {
        id: 302,
        job_id: 10,
        filename: 'item_b.jpg',
        media_type: 'image',
        status: 'completed',
        size_bytes: 2048,
        title: 'Medium Title',
        keywords: ['a', 'b', 'c'],
        platform_meta: {}
      },
      {
        id: 303,
        job_id: 10,
        filename: 'item_c.jpg',
        media_type: 'image',
        status: 'completed',
        size_bytes: 3072,
        title: 'Very Long Descriptive Title Here',
        keywords: ['x', 'y'],
        platform_meta: {}
      }
    ];
    const job11Items = [
      {
        id: 401,
        job_id: 11,
        filename: 'next_job.jpg',
        media_type: 'image',
        status: 'completed',
        size_bytes: 512,
        title: 'Job 11 Item',
        keywords: ['next'],
        platform_meta: {}
      }
    ];

    const ctx = createMockCtx(dom, {
      api: {
        async listJobItems(jobId) {
          const list = jobId === 11 ? job11Items : job10Items;
          return { job_id: jobId, items: list, total: list.length };
        },
        async deleteJob(jobId) {
          deletedJobs.push(jobId);
          return { deleted: true, job_id: jobId };
        }
      }
    });

    ctx.store.patch({
      jobs: [
        { id: 10, status: 'completed', output_dir: 'C:\\Out10', completed_items: 3, total_items: 3 },
        { id: 11, status: 'completed', output_dir: 'C:\\Out11', completed_items: 1, total_items: 1 }
      ]
    });
    ctx.store.patchResults({
      selectedJobId: 10,
      items: job10Items,
      total: 3,
      exports: []
    });

    const unmount = mountResultsPage(dom.document.getElementById('appViewRoot'), ctx);
    const doc = dom.document;
    await new Promise((r) => setTimeout(r, 25));

    const cardFilenames = () =>
      doc.querySelectorAll('#resGalleryViewHost .gallery-card .gallery-card-title').map((el) => el.textContent.trim());

    // Sort by Title length asc -> desc
    doc.getElementById('resSortMenuBtn').click();
    doc.querySelector('#resSortPopover [data-sort-field="title_len"]').click();
    assert.deepEqual(cardFilenames(), ['item_a.jpg', 'item_b.jpg', 'item_c.jpg']);

    doc.getElementById('resSortMenuBtn').click();
    doc.querySelector('#resSortPopover [data-sort-dir="desc"]').click();
    assert.deepEqual(cardFilenames(), ['item_c.jpg', 'item_b.jpg', 'item_a.jpg']);

    // Sort by Keywords desc -> asc
    doc.getElementById('resSortMenuBtn').click();
    doc.querySelector('#resSortPopover [data-sort-field="kw_count"]').click();
    assert.deepEqual(cardFilenames(), ['item_b.jpg', 'item_c.jpg', 'item_a.jpg']);

    doc.getElementById('resSortMenuBtn').click();
    doc.querySelector('#resSortPopover [data-sort-dir="asc"]').click();
    assert.deepEqual(cardFilenames(), ['item_a.jpg', 'item_c.jpg', 'item_b.jpg']);

    // Mutual exclusion between rc-explorer-menu popovers and Job CustomSelect
    doc.getElementById('resSortMenuBtn').click();
    assert.equal(doc.getElementById('resSortPopover').hidden, false);
    doc.querySelector('#resJobSelectHost .custom-select-trigger').click();
    assert.equal(doc.getElementById('resSortPopover').hidden, true);
    assert.equal(doc.querySelector('#resJobSelectHost .custom-select').classList.contains('is-open'), true);

    doc.getElementById('resSortMenuBtn').click();
    assert.equal(doc.querySelector('#resJobSelectHost .custom-select').classList.contains('is-open'), false);
    assert.equal(doc.getElementById('resSortPopover').hidden, false);

    // Inline Delete Job on currently selected Job #10 automatically switches to Job #11
    doc.querySelector('#resJobSelectHost .custom-select-trigger').click();
    doc.querySelector('#resJobSelectHost [data-select-action="10"]').click();
    assert.equal(doc.getElementById('modalRoot').hidden, false);
    doc.getElementById('dialogConfirmBtn').click();
    await new Promise((r) => setTimeout(r, 35));

    assert.deepEqual(deletedJobs, [10]);
    assert.equal(ctx.store.getState().results.selectedJobId, 11);
    assert.deepEqual(cardFilenames(), ['next_job.jpg']);

    unmount();
    ctx.autosave.dispose();
  } finally {
    dom.cleanup();
  }
});

test('openItemDetailModal and mountLogsPage cover exif_timeout retry, platform dropdown dirty-gating, WARN/CRITICAL aliases, and search empty state', async () => {
  const dom = installDomGlobals();
  try {
    const doc = dom.document;
    const patches = [];
    const api = {
      async patchAsset(id, body) {
        patches.push({ id, body });
        return {
          id,
          job_id: 22,
          filename: 'sample.jpg',
          extension: '.jpg',
          output_path: 'C:\\Out\\sample.jpg',
          media_type: 'image',
          status: 'completed',
          exif_status: 'exif_ok',
          error_message: '',
          size_bytes: 2048,
          ...body
        };
      }
    };

    // 1. exif_timeout enables Re-embed EXIF immediately and shows banner
    openItemDetailModal({
      item: {
        id: 701,
        job_id: 22,
        filename: 'timeout.jpg',
        extension: '.jpg',
        output_path: 'C:\\Out\\timeout.jpg',
        media_type: 'image',
        status: 'completed',
        exif_status: 'exif_timeout',
        error_message: 'ExifTool worker timed out',
        size_bytes: 2048,
        title: 'Timeout Title',
        description: 'Timeout Desc',
        keywords: ['timeout'],
        platform_meta: {}
      },
      settings: {},
      api,
      jobLocked: false
    });
    assert.equal(doc.getElementById('modalReEmbedBtn').disabled, false);
    assert.equal(doc.getElementById('modalErrorBannerHost').hidden, false);
    doc.getElementById('modalCloseBtn').click();
    await new Promise((r) => setTimeout(r, 20));

    // 2. exif_ok keeps Re-embed EXIF disabled until a platform dropdown changes
    openItemDetailModal({
      item: {
        id: 702,
        job_id: 22,
        filename: 'clean.jpg',
        extension: '.jpg',
        output_path: 'C:\\Out\\clean.jpg',
        media_type: 'image',
        status: 'completed',
        exif_status: 'exif_ok',
        size_bytes: 2048,
        title: 'Clean Title',
        description: 'Clean Desc',
        keywords: ['clean'],
        platform_meta: {}
      },
      settings: {},
      api,
      jobLocked: false
    });
    assert.equal(doc.getElementById('modalReEmbedBtn').disabled, true);
    doc.querySelector('#modalVecteezyLicenseHost [data-value="free"]').click();
    assert.equal(doc.getElementById('modalReEmbedBtn').disabled, false);
    doc.getElementById('modalCloseBtn').click();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(patches[patches.length - 1].body.platform_meta.vecteezy_license, 'free');

    // 3. Logs WARN/CRITICAL aliases and search empty state centering
    const ctx = createMockCtx(dom);
    ctx.store.patch({
      jobs: [{ id: 3, job_uid: 'job-3', status: 'completed', output_dir: 'C:\\Out\\Job3', total_items: 2, completed_items: 2 }]
    });
    const unmountLogs = mountLogsPage(doc.getElementById('appViewRoot'), ctx);
    ctx.store.appendLog({ job_id: 'job-3', db_job_id: 3, level: 'WARN', timestamp: '2026-11-30T07:00:01Z', message: 'Low disk space' });
    ctx.store.appendLog({ job_id: 'job-3', db_job_id: 3, level: 'CRITICAL', timestamp: '2026-11-30T07:00:02Z', message: 'Fatal backend crash' });

    const viewport = doc.getElementById('logsViewport');
    doc.querySelector('#logsLevelSegmented [data-value="WARNING"]').click();
    assert.equal(viewport.querySelectorAll('.log-line').length, 1);
    assert.ok(viewport.textContent.includes('Low disk space'));

    doc.querySelector('#logsLevelSegmented [data-value="ERROR"]').click();
    assert.equal(viewport.querySelectorAll('.log-line').length, 1);
    assert.ok(viewport.textContent.includes('Fatal backend crash'));

    doc.querySelector('#logsLevelSegmented [data-value="ALL"]').click();
    assert.equal(viewport.querySelectorAll('.log-line').length, 2);

    const searchInput = doc.getElementById('logsSearchInput');
    searchInput.value = 'nonexistent-query-token';
    searchInput.dispatchEvent({ type: 'input', bubbles: true });
    assert.equal(viewport.classList.contains('is-empty'), true);
    assert.ok(viewport.querySelector('.logs-empty-state'));

    unmountLogs();
    ctx.autosave.dispose();
  } finally {
    dom.cleanup();
  }
});

test('Addendum 7 Sub-Phase 5.24: Workspace pagination, 1-100 workers, neutral CTAs, CSV Start guard, and Logs db_job_id filter', async () => {
  const sixtyFiles = Array.from({ length: 60 }, (_, idx) => ({
    path: `C:\\Media\\batch_${idx + 1}.jpg`,
    filename: `batch_${idx + 1}.jpg`,
    extension: '.jpg',
    media_type: 'image',
    size_bytes: 1024
  }));
  const dom = installDomGlobals({
    rjMeta: {
      selectFiles: async () => sixtyFiles.map((f) => f.path),
      selectFolders: async () => [],
      selectFolder: async () => null,
      openPath: async () => {}
    }
  });
  try {
    const doc = dom.document;
    const ctx = createMockCtx(dom, {
      api: {
        async inspectSources() {
          return { files: sixtyFiles, counts: { image: 60 }, missing_tools: [] };
        },
        async fetchThumbnailBlob(_ep, q) {
          return { path: q?.path || '' };
        }
      }
    });
    ctx.store.setSettings({
      provider: 'Gemini',
      model: 'vision-pro',
      selected_model_by_provider: { Gemini: 'vision-pro' },
      api_keys_by_provider: { Gemini: ['g-key-1'] },
      output_dir: 'C:\\Out',
      workers: 100,
      auto_export_csv: true,
      csv_export_platforms: []
    });

    const unmountWs = mountWorkspacePage(doc.getElementById('appViewRoot'), ctx);

    // 1. Neutral empty-state Choose Files button + Workers (1-100) label & value=100
    const dropFilesBtn = doc.getElementById('wsDropAddFilesBtn');
    assert.ok(dropFilesBtn);
    assert.equal(dropFilesBtn.classList.contains('btn--primary'), false);
    assert.ok(doc.body.textContent.includes('Workers (1-100)'));
    assert.equal(doc.querySelector('#wsWorkersHost .stepper-input').value, '100');

    // Stage 60 files
    dropFilesBtn.click();
    await new Promise((r) => setTimeout(r, 40));

    // 2. Start is disabled when auto_export_csv=true and 0 platforms selected; toggling a platform enables it
    const startBtn = doc.getElementById('wsStartBtn');
    assert.ok(startBtn);
    assert.equal(startBtn.disabled, true);
    doc.querySelector('[data-ws-platform="adobe_stock"]').click();
    assert.equal(doc.getElementById('wsStartBtn').disabled, false);

    // 3. Docked pagination shows 50 of 60 on page 1, navigates to page 2 (10 rows), and changes pageSize cleanly
    assert.equal(doc.querySelectorAll('#wsQueueHost .hud-queue-row').length, 50);
    assert.ok(doc.getElementById('wsPaginationHost').textContent.includes('Showing 1-50 of 60'));
    assert.ok(doc.getElementById('wsPaginationHost').textContent.includes('Page 1 of 2'));

    doc.querySelector('#wsPaginationHost [data-page-action="next"]').click();
    assert.equal(doc.querySelectorAll('#wsQueueHost .hud-queue-row').length, 10);
    assert.ok(doc.getElementById('wsPaginationHost').textContent.includes('Showing 51-60 of 60'));

    doc.querySelector('#wsPaginationHost .rc-ac-page-size-select [data-value="25"]').click();
    assert.equal(ctx.store.getState().workspace.page, 1);
    assert.equal(doc.querySelectorAll('#wsQueueHost .hud-queue-row').length, 25);
    assert.ok(doc.getElementById('wsPaginationHost').textContent.includes('Page 1 of 3'));

    // Search resets pagination to page 1
    doc.querySelector('#wsPaginationHost [data-page-action="next"]').click();
    const searchInput = doc.getElementById('wsSearchInput');
    searchInput.value = 'batch_1';
    searchInput.dispatchEvent({ type: 'input', bubbles: true });
    assert.equal(ctx.store.getState().workspace.page, 1);

    // 4. Neutral dark Reset button on terminal job
    ctx.store.setActiveJob({ id: 50, job_uid: 'uid-50', status: 'completed', total_items: 60, completed_items: 60 }, []);
    const resetBtn = doc.getElementById('wsResetBtn');
    assert.ok(resetBtn);
    assert.equal(resetBtn.classList.contains('btn--primary'), false);

    unmountWs();
    ctx.autosave.dispose();

    // 5. Logs page db_job_id job filter + clean timestamp/message rows
    const logsCtx = createMockCtx(dom);
    logsCtx.store.patch({
      jobs: [
        { id: 1, job_uid: 'uid-1', label: 'Batch One' },
        { id: 2, job_uid: 'uid-2', label: 'Batch Two' }
      ]
    });
    logsCtx.store.appendLog({
      job_id: 'uid-1',
      db_job_id: 1,
      level: 'INFO',
      timestamp: '2026-12-01 10:00:01.123',
      message: 'First job starting'
    });
    logsCtx.store.appendLog({
      job_id: 'uid-2',
      db_job_id: 2,
      level: 'SUCCESS',
      timestamp: '2026-12-01 10:00:05.456',
      message: 'Second job completed clean'
    });

    const unmountLogs = mountLogsPage(doc.getElementById('appViewRoot'), logsCtx);
    const vp = doc.getElementById('logsViewport');
    // Without 'All Jobs', Logs defaults to latest job (#2)
    assert.equal(vp.querySelectorAll('.log-line').length, 1);
    assert.equal(vp.querySelector('.log-line-level'), null);
    assert.equal(vp.querySelector('.log-line-job'), null);
    assert.ok(vp.textContent.includes('[2026-12-01 10:00:05.456]'));
    assert.ok(vp.textContent.includes('Second job completed clean'));
    assert.equal(vp.textContent.includes('First job starting'), false);

    const jobOpt1 = doc.querySelector('#logsJobSelectHost [data-value="1"]');
    assert.ok(jobOpt1);
    jobOpt1.click();
    assert.equal(vp.querySelectorAll('.log-line').length, 1);
    assert.ok(vp.textContent.includes('First job starting'));
    assert.equal(vp.textContent.includes('Second job completed clean'), false);

    unmountLogs();
    logsCtx.autosave.dispose();
  } finally {
    dom.cleanup();
  }
});

test('Addendum 7 Sub-Phase 5.25: Results Gallery 5-col List & Grid cards, pagination >200 items, CSV alignment, MiriCanvas dropdown, CSV checkboxes & bulk inline edit', async () => {
  const dom = installDomGlobals();
  try {
    const doc = dom.document;
    const listItemCalls = [];
    const bulkPatchCalls = [];

    const mockItems = Array.from({ length: 65 }, (_, idx) => {
      const id = 500 + idx;
      const isVid = idx === 64;
      return {
        id,
        job_id: 77,
        filename: isVid ? `clip_${idx}.mp4` : `photo_${idx}.jpg`,
        extension: isVid ? '.mp4' : '.jpg',
        media_type: isVid ? 'video' : 'image',
        status: 'completed',
        size_bytes: 1024 + idx * 10,
        title: `Title ${idx}`,
        description: `Desc ${idx}`,
        keywords: [`kw_${idx}`, 'studio'],
        adobe_category_id: '11',
        shutterstock_category: '',
        platform_meta: { miricanvas_content_type: 'Photo', adobe_releases: '' }
      };
    });

    let liveItems = mockItems.map((it) => ({ ...it }));
    const ctx = createMockCtx(dom, {
      api: {
        async listJobs() {
          return {
            jobs: [{ id: 77, job_uid: 'uid-77', status: 'completed', total_items: 65, completed_items: 65, output_dir: 'C:\\Out' }]
          };
        },
        async listJobItems(jobId, opts) {
          listItemCalls.push({ jobId, ...(opts || {}) });
          return { items: liveItems.map((it) => ({ ...it })), total: liveItems.length };
        },
        async bulkPatchAssets(itemIds, patch) {
          bulkPatchCalls.push({ itemIds: [...itemIds], patch });
          const idSet = new Set(itemIds);
          const updated = [];
          liveItems = liveItems.map((it) => {
            if (!idSet.has(it.id)) {
              return it;
            }
            const next = {
              ...it,
              ...(patch.title !== undefined ? { title: patch.title } : {}),
              ...(patch.platform_meta ? { platform_meta: { ...(it.platform_meta || {}), ...patch.platform_meta } } : {})
            };
            updated.push(next);
            return next;
          });
          return { updated_ids: [...itemIds], updated_count: updated.length, items: updated };
        },
        async patchAsset(itemId, body) {
          const idx = liveItems.findIndex((it) => it.id === itemId);
          liveItems[idx] = {
            ...liveItems[idx],
            ...(body.platform_meta ? { platform_meta: { ...(liveItems[idx].platform_meta || {}), ...body.platform_meta } } : {})
          };
          return liveItems[idx];
        }
      }
    });
    ctx.store.patch({
      jobs: [{ id: 77, job_uid: 'uid-77', status: 'completed', total_items: 65, completed_items: 65, output_dir: 'C:\\Out' }]
    });
    ctx.store.patchResults({ selectedJobId: 77 });

    const unmount = mountResultsPage(doc.getElementById('appViewRoot'), ctx);
    await new Promise((r) => setTimeout(r, 40));

    // 1. Raises listJobItems ceiling to 5000 (removes limit: 200 truncation)
    assert.equal(listItemCalls[0].limit, 5000);
    assert.equal(doc.querySelectorAll('#resGalleryViewHost .gallery-card').length, 50);

    // 2. Redesigned Grid card layout + overlay badges + docked Gallery pagination
    const firstGridCard = doc.querySelector('#resGalleryViewHost .gallery-card');
    assert.ok(firstGridCard.querySelector('.gallery-thumb-wrap .rc-clip-select-wrap'));
    assert.ok(firstGridCard.querySelector('.gallery-thumb-wrap .gallery-thumb-badges'));
    assert.ok(firstGridCard.querySelector('.gallery-card-head .gallery-card-edit-btn'));
    assert.ok(firstGridCard.querySelector('.gallery-card-subtitle'));
    assert.ok(firstGridCard.querySelector('.gallery-card-keywords'));
    assert.equal(doc.getElementById('resPaginationHost').hidden, false);
    assert.ok(doc.getElementById('resPaginationHost').textContent.includes('Showing 1-50 of 65'));

    doc.querySelector('#resPaginationHost [data-page-action="next"]').click();
    assert.equal(doc.querySelectorAll('#resGalleryViewHost .gallery-card').length, 15);
    assert.ok(doc.getElementById('resPaginationHost').textContent.includes('Showing 51-65 of 65'));

    // 3. Redesigned 5-column List row structure: [Checkbox] [Thumb] [Filename + Status] [Title + Keywords] [Edit]
    doc.getElementById('resViewListBtn').click();
    const listRow = doc.querySelector('#resGalleryViewHost .rc-clip-card.is-list');
    assert.ok(listRow.querySelector('.rc-clip-select-wrap'));
    assert.ok(listRow.querySelector('.gallery-thumb'));
    assert.ok(listRow.querySelector('.rc-clip-card-body .gallery-card-title'));
    assert.ok(listRow.querySelector('.rc-clip-card-body .status-dot-badge'));
    assert.ok(listRow.querySelector('.rc-clip-card-keywords-col .gallery-card-subtitle'));
    assert.ok(listRow.querySelector('.rc-clip-card-keywords-col .gallery-card-keywords-text'));
    assert.equal(listRow.querySelector('.gallery-card-kw-count'), null);
    assert.ok(listRow.querySelector('.rc-clip-card-actions button'));
    assert.equal(listRow.querySelector('.rc-clip-card-actions .status-dot-badge'), null);

    // Reset back to Gallery page 1 via Per page selector
    doc.querySelector('#resPaginationHost .rc-ac-page-size-select [data-value="25"]').click();
    assert.equal(ctx.store.getState().results.page, 1);
    assert.equal(doc.querySelectorAll('#resGalleryViewHost .gallery-card').length, 25);

    // 4. Switch to CSV tab -> video CSV note visible, unified pagination stays at 25/page, text left vs control center alignment
    doc.getElementById('resTabCsvBtn').click();
    assert.equal(doc.getElementById('resVideoCsvNote').hidden, false);
    assert.ok(doc.getElementById('resVideoCsvNote').textContent.includes('Shutterstock'));
    assert.ok(doc.getElementById('resPaginationHost').textContent.includes('Showing 1-25 of 65'));

    const ths = doc.querySelectorAll('#resCsvThead th');
    assert.equal(ths[0].classList.contains('csv-col-center'), true);
    assert.equal(ths[1].classList.contains('csv-col-left'), true); // Filename
    assert.equal(ths[2].classList.contains('csv-col-left'), true); // Title
    assert.equal(ths[3].classList.contains('csv-col-left'), true); // Keywords
    assert.equal(ths[4].classList.contains('csv-col-left'), true); // Category
    assert.equal(ths[5].classList.contains('csv-col-center'), true); // Releases
    assert.equal(ths[6].classList.contains('csv-col-center'), true); // Action

    // 5. Gallery-parity CSV row selection & input exclusion + Edit (N) bar
    const row500 = doc.querySelector('#resCsvTbody tr[data-csv-row-id="500"]');
    const row501 = doc.querySelector('#resCsvTbody tr[data-csv-row-id="501"]');
    const titleInput500 = row500.querySelector('[data-csv-field="title"]');
    titleInput500.click(); // Excluded from row selection
    assert.deepEqual(ctx.store.getState().results.selectedItemIds, []);

    row500.click();
    assert.deepEqual(ctx.store.getState().results.selectedItemIds, [500]);
    assert.equal(doc.getElementById('resSelectionBar').hidden, true);

    row501.dispatchEvent({ type: 'click', ctrlKey: true, bubbles: true });
    assert.deepEqual(ctx.store.getState().results.checkedItemIds, [500, 501]);
    assert.equal(doc.getElementById('resSelectionBar').hidden, false);
    assert.equal(doc.getElementById('resEditCheckedBtn').textContent.trim(), 'Edit (2)');

    // 6. Bulk inline edit across checked CSV rows calls POST /api/assets/bulk-patch
    const updatedTitleInput500 = doc.querySelector('#resCsvTbody tr[data-csv-row-id="500"] [data-csv-field="title"]');
    updatedTitleInput500.value = 'Propagated Title';
    updatedTitleInput500.dispatchEvent({ type: 'change', bubbles: true });
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(bulkPatchCalls.length, 1);
    assert.deepEqual(bulkPatchCalls[0], { itemIds: [500, 501], patch: { title: 'Propagated Title' } });
    assert.equal(
      doc.querySelector('#resCsvTbody tr[data-csv-row-id="501"] [data-csv-field="title"]').value,
      'Propagated Title'
    );

    // 7. MiriCanvas inline contentType CustomSelect + bulk propagation on checked rows
    doc.querySelector('#resCsvPlatformHost [data-value="miricanvas"]').click();
    const ctSelect = doc.querySelector('#resCsvTbody tr[data-csv-row-id="500"] [data-csv-select="miricanvas_content_type"]');
    assert.ok(ctSelect);
    ctSelect.querySelector('.custom-select-trigger').click();
    assert.equal(ctSelect.querySelector('.custom-select-menu').classList.contains('is-viewport-overlay'), true);
    ctSelect
      .querySelectorAll('.custom-select-option')
      .find((opt) => opt.dataset.value === 'SVG element')
      .click();
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(bulkPatchCalls.length, 2);
    assert.equal(bulkPatchCalls[1].patch.platform_meta.miricanvas_content_type, 'SVG element');

    // Clear selection hides selection bar on CSV tab too
    doc.getElementById('resClearSelectionBtn').click();
    assert.equal(doc.getElementById('resSelectionBar').hidden, true);

    // 8. Shift+Click range across CSV rows + header Select All checkbox
    const freshRow500 = doc.querySelector('#resCsvTbody tr[data-csv-row-id="500"]');
    const freshRow503 = doc.querySelector('#resCsvTbody tr[data-csv-row-id="503"]');
    freshRow500.querySelector('[data-csv-check-id="500"]').click();
    freshRow503.dispatchEvent({ type: 'click', shiftKey: true, bubbles: true });
    assert.deepEqual(ctx.store.getState().results.checkedItemIds, [500, 501, 502, 503]);
    assert.equal(doc.getElementById('resEditCheckedBtn').textContent.trim(), 'Edit (4)');

    doc.getElementById('resCsvSelectAll').dispatchEvent({ type: 'change', bubbles: true });
    assert.equal(ctx.store.getState().results.checkedItemIds.length, 65);
    assert.equal(doc.getElementById('resSelectAllBtn').textContent.trim(), 'Deselect All');

    doc.getElementById('resClearSelectionBtn').click();
    assert.equal(doc.getElementById('resSelectionBar').hidden, true);

    unmount();
    ctx.autosave.dispose();
  } finally {
    dom.cleanup();
  }
});

test('Addendum 7 Sub-Phase 5.26: Single-Item modal anchor and Multi-Select Bulk Metadata Editor mixed values, All/Some keywords, pristine guard, and batch EXIF re-embed', async () => {
  const dom = installDomGlobals();
  try {
    const doc = dom.document;
    const bulkPatchCalls = [];
    const bulkExifCalls = [];

    let liveItems = [
      {
        id: 801,
        job_id: 99,
        filename: 'one.jpg',
        extension: '.jpg',
        media_type: 'image',
        status: 'completed',
        exif_status: 'exif_ok',
        output_path: 'C:\\Out\\one.jpg',
        size_bytes: 2048,
        title: 'Alpha Title',
        description: 'Same Caption',
        keywords: ['shared', 'alpha'],
        adobe_category_id: '11',
        shutterstock_category: 'Technology',
        platform_meta: {
          adobe_releases: 'Rel A',
          country_123rf: 'ID',
          miricanvas_tier: 'Premium',
          miricanvas_content_type: 'Photo'
        }
      },
      {
        id: 802,
        job_id: 99,
        filename: 'two.jpg',
        extension: '.jpg',
        media_type: 'image',
        status: 'completed',
        exif_status: 'exif_ok',
        output_path: 'C:\\Out\\two.jpg',
        size_bytes: 4096,
        title: 'Beta Title',
        description: 'Same Caption',
        keywords: ['shared', 'beta'],
        adobe_category_id: '14',
        shutterstock_category: 'Technology',
        platform_meta: {
          adobe_releases: 'Rel A',
          country_123rf: 'JP',
          miricanvas_tier: 'Premium',
          miricanvas_content_type: 'SVG element'
        }
      },
      {
        id: 803,
        job_id: 99,
        filename: 'three.jpg',
        extension: '.jpg',
        media_type: 'image',
        status: 'completed',
        exif_status: 'exif_ok',
        output_path: 'C:\\Out\\three.jpg',
        size_bytes: 1024,
        title: 'Third Title',
        description: 'Third Desc',
        keywords: ['unrelated'],
        adobe_category_id: '3',
        shutterstock_category: 'Business',
        platform_meta: { adobe_releases: '' }
      }
    ];

    const ctx = createMockCtx(dom, {
      api: {
        async listJobs() {
          return {
            jobs: [{ id: 99, job_uid: 'uid-99', status: 'completed', total_items: 3, completed_items: 3, output_dir: 'C:\\Out' }]
          };
        },
        async listJobItems() {
          return { items: liveItems.map((it) => ({ ...it })), total: liveItems.length };
        },
        async bulkPatchAssets(itemIds, patch) {
          bulkPatchCalls.push({ itemIds: [...itemIds], patch });
          const idSet = new Set(itemIds);
          const updated = [];
          liveItems = liveItems.map((it) => {
            if (!idSet.has(it.id)) {
              return it;
            }
            let nextKws = [...(it.keywords || [])];
            if (Array.isArray(patch.replace_keywords)) {
              nextKws = [...patch.replace_keywords];
            } else {
              if (Array.isArray(patch.remove_keywords)) {
                const rem = new Set(patch.remove_keywords.map((k) => k.toLowerCase()));
                nextKws = nextKws.filter((k) => !rem.has(k.toLowerCase()));
              }
              if (Array.isArray(patch.add_keywords)) {
                for (const addKw of patch.add_keywords) {
                  if (!nextKws.some((k) => k.toLowerCase() === addKw.toLowerCase())) {
                    nextKws.push(addKw);
                  }
                }
              }
            }
            const next = {
              ...it,
              ...(patch.title !== undefined ? { title: patch.title } : {}),
              ...(patch.description !== undefined ? { description: patch.description } : {}),
              ...(patch.adobe_category_id !== undefined ? { adobe_category_id: patch.adobe_category_id } : {}),
              ...(patch.platform_meta ? { platform_meta: { ...(it.platform_meta || {}), ...patch.platform_meta } } : {}),
              keywords: nextKws
            };
            updated.push(next);
            return next;
          });
          return { updated_ids: [...itemIds], updated_count: updated.length, items: updated };
        },
        async bulkReEmbedAssetsExif(itemIds) {
          bulkExifCalls.push([...itemIds]);
          return {
            total: itemIds.length,
            embedded: itemIds.length,
            skipped: 0,
            failed: 0,
            items: liveItems.filter((it) => itemIds.includes(it.id))
          };
        }
      }
    });
    ctx.store.patch({
      jobs: [{ id: 99, job_uid: 'uid-99', status: 'completed', total_items: 3, completed_items: 3, output_dir: 'C:\\Out' }]
    });
    ctx.store.patchResults({ selectedJobId: 99 });

    const unmount = mountResultsPage(doc.getElementById('appViewRoot'), ctx);
    await new Promise((r) => setTimeout(r, 40));

    // Check items 801 and 802 in Gallery
    doc.querySelector('#resGalleryViewHost [data-row-select][data-item-id="801"]').click();
    doc.querySelector('#resGalleryViewHost [data-row-select][data-item-id="802"]').click();
    assert.deepEqual(ctx.store.getState().results.checkedItemIds, [801, 802]);

    // 1. Clicking Edit on UNCHECKED item 803 still opens Single-Item modal with anchored Re-embed EXIF
    doc.querySelector('#resGalleryViewHost [data-edit-item-id="803"]').click();
    assert.equal(doc.getElementById('modalItemTitle').textContent, 'Metadata Editor — three.jpg');
    assert.ok((doc.getElementById('modalReEmbedBtn').getAttribute('style') || '').includes('margin-left:auto'));
    doc.getElementById('modalCloseBtn').click();
    await new Promise((r) => setTimeout(r, 20));

    // 2. Clicking Edit on CHECKED item 801 (or Edit (2)) opens Single-Column Bulk Metadata Editor
    doc.querySelector('#resGalleryViewHost [data-edit-item-id="801"]').click();
    assert.equal(doc.getElementById('modalPreviewBox'), null);
    assert.equal(doc.getElementById('bulkModalTitle').textContent, 'Metadata Editor — Multiple Items (2 selected)');
    assert.ok(doc.getElementById('bulkModalInfoBanner').textContent.includes('2 selected assets'));

    // Mixed vs Uniform values & Pristine initial Apply button disabled
    assert.equal(doc.getElementById('bulkModalTitleInput').value, '');
    assert.equal(doc.getElementById('bulkModalTitleInput').getAttribute('placeholder'), 'Multiple values');
    assert.equal(doc.getElementById('bulkModalDescInput').value, 'Same Caption');
    assert.equal(doc.getElementById('bulkModalAdobeReleasesInput').value, 'Rel A');
    assert.equal(doc.querySelector('#bulkModalAdobeCatHost .custom-select-value').textContent, 'Multiple values');
    assert.equal(doc.querySelector('#bulkModalCountry123rfHost .custom-select-value').textContent, 'Multiple values');
    assert.equal(doc.querySelector('#bulkModalMiriTierHost .custom-select-value').textContent, 'Premium');
    assert.equal(doc.getElementById('bulkModalApplyBtn').disabled, true);

    // 3. All vs Some keyword chips + promote + remove + add
    assert.equal(doc.getElementById('bulkKwAllCount').textContent, '1');
    assert.equal(doc.getElementById('bulkKwSomeCount').textContent, '2');
    assert.ok(doc.getElementById('bulkKwAllChips').textContent.includes('shared'));
    assert.ok(doc.getElementById('bulkKwSomeChips').textContent.includes('1/2'));

    doc.querySelector('[data-promote-some-kw="alpha"]').click();
    doc.querySelector('[data-remove-some-kw="beta"]').click();
    const bulkChipIn = doc.getElementById('bulkModalKwChipInput');
    bulkChipIn.value = 'studio';
    bulkChipIn.dispatchEvent({ type: 'keydown', key: 'Enter', bubbles: true });
    assert.equal(doc.getElementById('bulkKwAllCount').textContent, '3');
    assert.equal(doc.getElementById('bulkKwSomeCount').textContent, '0');

    // Edit ONLY Title -> untouched Description, Releases, Categories stay pristine!
    const bulkTitleIn = doc.getElementById('bulkModalTitleInput');
    bulkTitleIn.value = 'Unified Bulk Title';
    bulkTitleIn.dispatchEvent({ type: 'input', bubbles: true });
    assert.equal(doc.getElementById('bulkModalApplyBtn').disabled, false);

    doc.getElementById('bulkModalApplyBtn').click();
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(bulkPatchCalls.length, 1);
    assert.deepEqual(bulkPatchCalls[0].itemIds, [801, 802]);
    assert.equal(bulkPatchCalls[0].patch.title, 'Unified Bulk Title');
    assert.equal(bulkPatchCalls[0].patch.description, undefined);
    assert.equal(bulkPatchCalls[0].patch.adobe_category_id, undefined);
    assert.equal(bulkPatchCalls[0].patch.platform_meta, undefined);
    assert.deepEqual(bulkPatchCalls[0].patch.add_keywords.sort(), ['alpha', 'studio']);
    assert.deepEqual(bulkPatchCalls[0].patch.remove_keywords, ['beta']);
    assert.equal(doc.getElementById('modalRoot').hidden, true);

    // 4. CSV tab Edit button or double-click on checked row opens Bulk Mode -> Raw CSV Replace + Batch Re-embed EXIF
    doc.getElementById('resTabCsvBtn').click();
    doc.querySelector('#resCsvTbody tr[data-csv-row-id="801"]').dispatchEvent({ type: 'dblclick', bubbles: true });
    assert.equal(doc.getElementById('bulkModalTitle').textContent, 'Metadata Editor — Multiple Items (2 selected)');
    doc.getElementById('bulkModalCancelBtn').click();

    doc.querySelector('#resCsvTbody tr[data-csv-row-id="802"] [data-csv-open-modal="802"]').click();
    assert.equal(doc.getElementById('bulkModalTitle').textContent, 'Metadata Editor — Multiple Items (2 selected)');

    doc.querySelector('#bulkModalKwModeHost [data-value="raw"]').click();
    assert.ok(doc.getElementById('bulkKwRawWarnBadge').textContent.includes('Replace all keywords'));

    // While bulk edits are still clean, batch Re-embed EXIF is enabled and runs
    const bulkReEmbedBtn = doc.getElementById('bulkModalReEmbedBtn');
    assert.equal(bulkReEmbedBtn.disabled, false);
    bulkReEmbedBtn.click();
    await new Promise((r) => setTimeout(r, 30));
    assert.deepEqual(bulkExifCalls, [[801, 802]]);
    assert.equal(doc.getElementById('bulkModalExifBannerHost').hidden, false);
    assert.ok(doc.getElementById('bulkModalExifBannerHost').textContent.includes('2 embedded'));

    // Once bulk edits become dirty, Re-embed EXIF disables with tooltip until edits are applied
    const rawIn = doc.getElementById('bulkModalKwRawInput');
    rawIn.value = 'replaced one, replaced two';
    rawIn.dispatchEvent({ type: 'input', bubbles: true });
    assert.equal(bulkReEmbedBtn.disabled, true);
    assert.ok(bulkReEmbedBtn.title.includes('Apply pending changes first'));
    bulkReEmbedBtn.click();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(bulkExifCalls.length, 1);

    doc.getElementById('bulkModalApplyBtn').click();
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(bulkPatchCalls.length, 2);
    assert.deepEqual(bulkPatchCalls[1].patch.replace_keywords, ['replaced one', 'replaced two']);

    // 5. Cancel on dirty bulk edits prompts before discarding without calling bulkPatchAssets
    doc.getElementById('resEditCheckedBtn').click();
    const t2 = doc.getElementById('bulkModalTitleInput');
    t2.value = 'Discarded';
    t2.dispatchEvent({ type: 'input', bubbles: true });
    doc.getElementById('bulkModalCancelBtn').click();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(doc.getElementById('modalRoot').hidden, false);
    assert.equal(doc.getElementById('bulkModalConfirmHost').hidden, false);
    doc.getElementById('bulkModalConfirmProceedBtn').click();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(bulkPatchCalls.length, 2);
    assert.equal(doc.getElementById('modalRoot').hidden, true);

    unmount();
    ctx.autosave.dispose();
  } finally {
    dom.cleanup();
  }
});

test('Addendum 8 Sub-Phase 5.29: Restructured pagination clusters, unified Results page state, Logs job format parity & bracket stripping', async () => {
  const dom = installDomGlobals();
  try {
    const doc = dom.document;
    const mockItems = [
      ...Array.from({ length: 58 }, (_, idx) => ({
        id: 900 + idx,
        job_id: 77,
        filename: `scene_${idx}.jpg`,
        extension: '.jpg',
        media_type: 'image',
        size_bytes: 2048,
        status: 'completed',
        exif_status: 'ok',
        title: `Scene ${idx}`,
        description: `Description ${idx}`,
        keywords: ['scene', 'travel'],
        adobe_category_id: '11',
        shutterstock_category: 'Nature',
        platform_meta: {}
      })),
      ...Array.from({ length: 4 }, (_, idx) => ({
        id: 960 + idx,
        job_id: 77,
        filename: `vector_${idx}.svg`,
        extension: '.svg',
        media_type: 'vector',
        size_bytes: 1024,
        status: 'completed',
        exif_status: 'skipped_unsupported',
        title: `Vector ${idx}`,
        description: `Vector icon ${idx}`,
        keywords: ['vector', 'icon'],
        adobe_category_id: '8',
        shutterstock_category: 'Abstract',
        platform_meta: {}
      }))
    ];

    const ctx = createMockCtx(dom, {
      api: {
        listJobItems: async () => ({ items: mockItems, total: mockItems.length }),
        getJobExports: async () => ({ files: [], output_dir: 'C:\\Exports\\AutumnShoot' }),
        deleteJob: async () => ({ deleted: true })
      }
    });
    const jobsList = [
      {
        id: 77,
        job_uid: 'uid-77',
        label: 'multi-source (62 files)',
        output_dir: 'C:\\Exports\\AutumnShoot',
        input_dir: 'C:\\In\\Raw',
        status: 'completed',
        total_items: 62,
        completed_items: 62
      }
    ];
    ctx.store.patch({ jobs: jobsList });
    ctx.store.setActiveJob(jobsList[0], mockItems);
    ctx.store.patchResults({ selectedJobId: 77, pageSize: 50, page: 1 });

    const unmountRes = mountResultsPage(doc.getElementById('appViewRoot'), ctx);
    await new Promise((r) => setTimeout(r, 40));

    // 1. Pagination layout: Page X of Y sits inside right .rc-ac-page-controls between prev and next
    const pageMeta = doc.querySelector('#resPaginationHost .rc-ac-page-meta');
    const pageControls = doc.querySelector('#resPaginationHost .rc-ac-page-controls');
    assert.ok(pageMeta.querySelector('.rc-ac-page-size'));
    assert.ok(pageMeta.querySelector('.rc-ac-page-info'));
    assert.equal(pageMeta.querySelector('.rc-ac-page-indicator'), null);

    const ctrlChildren = Array.from(pageControls.children);
    assert.equal(ctrlChildren.length, 5);
    assert.equal(ctrlChildren[0].dataset.pageAction, 'first');
    assert.equal(ctrlChildren[1].dataset.pageAction, 'prev');
    assert.equal(ctrlChildren[2].classList.contains('rc-ac-page-indicator'), true);
    assert.equal(ctrlChildren[2].textContent, 'Page 1 of 2');
    assert.equal(ctrlChildren[3].dataset.pageAction, 'next');
    assert.equal(ctrlChildren[4].dataset.pageAction, 'last');

    // 2. Shared results.page advances to page 2 and clamps safely on smaller pageSize/filter
    doc.querySelector('#resPaginationHost [data-page-action="next"]').click();
    assert.equal(ctx.store.getState().results.page, 2);
    assert.equal(doc.querySelectorAll('#resGalleryViewHost .gallery-card').length, 12);

    doc.getElementById('resTabCsvBtn').click();
    assert.equal(ctx.store.getState().results.page, 2);
    doc.querySelector('#resCsvPlatformHost [data-value="shutterstock"]').click(); // .svg excluded -> 58 rows (2 pages)
    assert.ok(doc.querySelector('#resPaginationHost .rc-ac-page-info').textContent.includes('51-58'));

    // Switching pageSize resets page=1 cleanly; Deleting displayed job clears Workspace state
    doc.querySelector('#resPaginationHost .rc-ac-page-size-select [data-value="25"]').click();
    assert.equal(ctx.store.getState().results.page, 1);
    assert.equal(ctx.store.getState().results.pageSize, 25);

    unmountRes();
    ctx.autosave.dispose();

    // 3. Logs dropdown uses #N · shortFolder (done/total) without trash icon + strips bracket prefixes
    assert.equal(formatUiLogMessage('[Stage 2] [AI] Completed shot.jpg'), 'Completed shot.jpg');
    assert.equal(formatUiLogMessage('Plain line'), 'Plain line');

    const logsCtx = createMockCtx(dom);
    logsCtx.store.patch({ jobs: jobsList });
    logsCtx.store.appendLog({
      job_id: 'uid-77',
      db_job_id: 77,
      level: 'INFO',
      timestamp: '2026-12-01 15:00:00.000',
      message: '[Stage 1] [Worker-3] Started processing batch'
    });
    const unmountLogs = mountLogsPage(doc.getElementById('appViewRoot'), logsCtx);
    const jobOption = doc.querySelector('#logsJobSelectHost [data-value="77"]');
    assert.ok(jobOption);
    assert.equal(jobOption.textContent.trim(), '#77 · AutumnShoot (62/62)');
    assert.equal(jobOption.querySelector('.custom-select-opt-action'), null);
    assert.equal(
      doc.querySelector('#logsViewport .log-line-message').textContent,
      'Started processing batch'
    );

    unmountLogs();
    logsCtx.autosave.dispose();
  } finally {
    dom.cleanup();
  }
});

test('Addendum 8 Sub-Phase 5.30: Workspace cards cleanup, Preview Modal ASSET DETAILS & Inspector AI Guidance, Delay, Mature/Nudity & Editorial Start guard', async () => {
  const dom = installDomGlobals();
  try {
    const doc = dom.document;
    const createPayloads = [];
    const ctx = createMockCtx(dom, {
      api: {
        inspectSources: async (body) => ({
          valid: true,
          errors: [],
          warnings: [],
          output_writable: true,
          source_paths: body.source_paths,
          files: [
            {
              path: 'C:\\Media\\city_street.jpg',
              filename: 'city_street.jpg',
              extension: '.jpg',
              media_type: 'image',
              size_bytes: 512000
            }
          ]
        }),
        createJob: async (body) => {
          createPayloads.push(body);
          return {
            job: { id: 91, job_uid: 'uid-91', status: 'running', total_items: 1 },
            items: [
              {
                id: 910,
                job_id: 91,
                filename: 'city_street.jpg',
                extension: '.jpg',
                source_path: 'C:\\Media\\city_street.jpg',
                output_path: 'C:\\Out\\city_street.jpg',
                media_type: 'image',
                size_bytes: 512000,
                status: 'completed',
                exif_status: 'ok',
                title: 'City Dusk Street Scene'
              }
            ]
          };
        }
      },
      rjMeta: {
        selectFiles: async () => ['C:\\Media\\city_street.jpg']
      }
    });
    ctx.store.setSettings({
      output_dir: 'C:\\Out',
      provider: 'Custom',
      custom_base_url: 'http://127.0.0.1:11434/v1',
      api_keys_by_provider: { Custom: ['key-530'] },
      models_by_provider: { Custom: ['vision-alpha'] },
      selected_model_by_provider: { Custom: 'vision-alpha' },
      csv_export_platforms: ['shutterstock'],
      hint: 'legacy hint fallback',
      auto_detect_mature_nudity: false,
      editorial_content: false,
      editorial_location: '',
      editorial_date: ''
    });

    const unmount = mountWorkspacePage(doc.getElementById('appViewRoot'), ctx);

    // 1. Inspector controls cleanup: no #wsHintInput, AI Guidance, no Delay 's' unit, clean Move Originals
    assert.equal(doc.getElementById('wsHintInput'), null);
    assert.equal(doc.querySelector('label[for="wsCustomInstrInput"]').textContent.trim(), 'AI Guidance');
    assert.equal(doc.getElementById('wsCustomInstrInput').value, 'legacy hint fallback');
    assert.equal(doc.querySelector('#wsDelayStepper .stepper-unit'), null);
    const moveRow = doc.getElementById('wsMoveOriginalsSwitch').closest('.switch-row');
    assert.equal(
      moveRow.querySelector('.switch-label').textContent.trim(),
      'Move / Delete Source Originals'
    );
    assert.equal(moveRow.querySelector('.switch-desc'), null);

    // Edit AI Guidance -> clears legacy hint
    const instrEl = doc.getElementById('wsCustomInstrInput');
    instrEl.value = 'Focus on commuters';
    instrEl.dispatchEvent({ type: 'input', bubbles: true });
    assert.equal(ctx.store.getState().settings.custom_instruction, 'Focus on commuters');

    // Stage 1 file & test Failed row still keeping File Path without media-type/size/EXIF pills
    doc.getElementById('wsDropAddFilesBtn').click();
    await new Promise((r) => setTimeout(r, 30));

    ctx.store.setActiveJob(
      { id: 90, job_uid: 'uid-90', status: 'failed', total_items: 1, failed_items: 1 },
      [
        {
          id: 901,
          job_id: 90,
          filename: 'failed_clip.mp4',
          extension: '.mp4',
          source_path: 'C:\\Media\\failed_clip.mp4',
          media_type: 'video',
          size_bytes: 2048000,
          status: 'failed',
          exif_status: 'pending',
          error_code: 'AI_ERROR',
          error_message: 'Model timeout happened',
          title: 'Should not show'
        }
      ]
    );
    const listRow = doc.querySelector('#wsQueueHost .hud-queue-row');
    assert.ok(listRow);
    assert.equal(listRow.querySelectorAll('.badge').length, 0);
    assert.equal(listRow.textContent.includes('C:\\Media\\failed_clip.mp4'), true);
    assert.equal(listRow.textContent.includes('Model timeout happened'), false);
    assert.equal(listRow.textContent.includes('2048'), false);

    // Switch to Grid -> single top-right status pill on thumb wrap, File Path underneath Filename
    doc.getElementById('wsViewGridBtn').click();
    const gridCard = doc.querySelector('#wsQueueHost .studio-grid-card');
    const gridStatusBadge = gridCard.querySelector('.gallery-thumb-badges .status-dot-badge');
    assert.ok(gridStatusBadge);
    assert.equal(gridStatusBadge.parentNode.classList.contains('gallery-thumb-badges'), true);
    assert.equal(gridCard.querySelector('.gallery-thumb-pill'), null);
    assert.equal(gridCard.querySelectorAll('.badge').length, 0);
    assert.ok(gridCard.querySelector('.studio-grid-card-details').textContent.includes('C:\\Media\\failed_clip.mp4'));

    // Preview Modal: ASSET DETAILS card order, no header badge, no GENERATED TITLE (READ-ONLY)
    gridCard.dispatchEvent({ type: 'dblclick', bubbles: true });
    const modal = doc.querySelector('.modal-dialog--preview');
    assert.ok(modal);
    assert.equal(modal.querySelector('.modal-header .status-dot-badge'), null);
    assert.equal(modal.textContent.includes('Generated Title'), false);
    assert.equal(modal.textContent.includes('GENERATED TITLE'), false);
    const detailLabels = Array.from(modal.querySelectorAll('.ws-preview-grid .card .field-label')).map((el) =>
      el.textContent.trim().split(/\s+/)[0]
    );
    assert.ok(modal.querySelector('.ws-preview-grid .card .eyebrow-label').textContent.trim() === 'ASSET DETAILS');
    assert.equal(modal.querySelectorAll('.ws-preview-grid .card .status-dot-badge').length, 2);
    assert.ok(modal.querySelector('.ws-preview-grid .card').textContent.includes('.mp4'));
    assert.ok(modal.querySelector('.ws-preview-grid .card').textContent.includes('C:\\Media\\failed_clip.mp4'));
    assert.ok(detailLabels.length >= 5);
    doc.getElementById('wsPreviewCloseBtn').click();

    // Reset back to Ready staged item to verify Auto-Detect Mature/Nudity & Editorial Start guard
    doc.getElementById('wsResetBtn').click();
    assert.equal(doc.getElementById('wsStartBtn').disabled, false);

    doc.getElementById('wsAutoMatureNuditySwitch').click();
    doc.getElementById('wsEditorialSwitch').click();
    assert.equal(doc.getElementById('wsEditorialFieldsWrap').hidden, false);
    assert.equal(doc.getElementById('wsStartBtn').disabled, true);

    const locInput = doc.getElementById('wsEditorialLocationInput');
    const dateInput = doc.getElementById('wsEditorialDateInput');
    assert.equal(dateInput.getAttribute('type'), 'date');
    locInput.value = 'Jakarta, Indonesia';
    locInput.dispatchEvent({ type: 'input', bubbles: true });
    assert.equal(doc.getElementById('wsStartBtn').disabled, true);

    dateInput.value = '2026-12-01';
    dateInput.dispatchEvent({ type: 'input', bubbles: true });
    assert.equal(doc.getElementById('wsStartBtn').disabled, false);

    doc.getElementById('wsStartBtn').click();
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(createPayloads.length, 1);
    assert.equal(createPayloads[0].settings_override.auto_detect_mature_nudity, true);
    assert.equal(createPayloads[0].settings_override.editorial_content, true);
    assert.equal(createPayloads[0].settings_override.editorial_location, 'Jakarta, Indonesia');
    assert.equal(createPayloads[0].settings_override.editorial_date, '2026-12-01');
    assert.equal(createPayloads[0].settings_override.hint, '');

    unmount();
    ctx.autosave.dispose();
  } finally {
    dom.cleanup();
  }
});

test('Sub-Phase 5.31 Results footer, live reversible Shutterstock CSV dateline, MiriCanvas Video, and Modal 3-row layout', async () => {
  const dom = installDomGlobals();
  try {
    const doc = dom.document;
    const patchCalls = [];
    let currentItems = [
      {
        id: 701,
        job_id: 77,
        filename: 'street_parade.mp4',
        extension: '.mp4',
        output_path: 'C:\\ExportRoot\\BatchOut\\street_parade.mp4',
        media_type: 'video',
        status: 'completed',
        exif_status: 'exif_ok',
        size_bytes: 40960,
        title: 'Street Parade Scene',
        description: 'Colorful parade on main avenue',
        keywords: ['parade', 'street'],
        adobe_category_id: '12',
        shutterstock_category: 'Arts',
        platform_meta: {
          shutterstock_editorial: 'yes',
          shutterstock_editorial_location: 'Jakarta, Indonesia',
          shutterstock_editorial_date: '2026-12-01',
          depositphotos_editorial: 'yes',
          vecteezy_license: 'editorial'
        }
      },
      {
        id: 702,
        job_id: 77,
        filename: 'studio_frame.jpg',
        extension: '.jpg',
        output_path: 'C:\\ExportRoot\\BatchOut\\studio_frame.jpg',
        media_type: 'image',
        status: 'completed',
        exif_status: 'exif_ok',
        size_bytes: 12288,
        title: 'Studio Frame',
        description: 'Clean background frame',
        keywords: ['studio', 'frame'],
        adobe_category_id: '8',
        shutterstock_category: 'Objects',
        platform_meta: {
          shutterstock_editorial: 'no'
        }
      }
    ];
    const ctx = createMockCtx(dom, {
      api: {
        async getJob() {
          return {
            job: {
              id: 77,
              status: 'completed',
              total_items: 2,
              completed_items: 2,
              output_dir: 'C:\\ExportRoot\\BatchOut'
            }
          };
        },
        async getJobItems() {
          return { items: currentItems, total: currentItems.length };
        },
        async getJobExports() {
          return { files: [], output_dir: 'C:\\ExportRoot\\BatchOut\\output_csv' };
        },
        async patchAsset(itemId, body) {
          patchCalls.push({ kind: 'single', itemId, body });
          currentItems = currentItems.map((it) => {
            if (it.id !== itemId) {
              return it;
            }
            const nextMeta = body.platform_meta ? { ...(it.platform_meta || {}), ...body.platform_meta } : it.platform_meta;
            return {
              ...it,
              ...(body.description !== undefined ? { description: body.description } : {}),
              platform_meta: nextMeta
            };
          });
          return currentItems.find((it) => it.id === itemId);
        },
        async bulkPatchAssets(itemIds, body) {
          patchCalls.push({ kind: 'bulk', itemIds, body });
          currentItems = currentItems.map((it) => {
            if (!itemIds.includes(it.id)) {
              return it;
            }
            const nextMeta = body.platform_meta ? { ...(it.platform_meta || {}), ...body.platform_meta } : it.platform_meta;
            return { ...it, platform_meta: nextMeta };
          });
          return { updated_count: itemIds.length, items: currentItems };
        }
      }
    });
    ctx.store.setSettings({ title_max_chars: 180, desc_max_chars: 180 });
    ctx.store.patch({
      jobs: [
        {
          id: 77,
          status: 'completed',
          total_items: 2,
          completed_items: 2,
          output_dir: 'C:\\ExportRoot\\BatchOut'
        }
      ]
    });
    ctx.store.patchResults({
      selectedJobId: 77,
      items: currentItems,
      total: 2,
      activeTab: 'csv',
      csvPlatform: 'shutterstock',
      exports: []
    });

    const unmount = mountResultsPage(doc.getElementById('appViewRoot'), ctx);
    await new Promise((r) => setTimeout(r, 40));

    // 1. Results footer summary shows clean Job + short output folder only
    assert.equal(doc.getElementById('resFooterSummary').textContent, 'Showing job #77 · BatchOut');

    // 2. Shutterstock CSV displays formatted dateline live without mutating raw description
    const ssDescInput = doc.querySelector('#resCsvTbody tr[data-csv-row-id="701"] [data-csv-field="description"]');
    assert.equal(ssDescInput.value, 'Jakarta, Indonesia - December 1 2026: Colorful parade on main avenue');
    assert.equal(currentItems[0].description, 'Colorful parade on main avenue');

    // Editing Shutterstock CSV Description strips dateline before patching SQLite
    ssDescInput.value = 'Jakarta, Indonesia - December 1 2026: Updated parade crowd';
    ssDescInput.dispatchEvent({ type: 'change', bubbles: true });
    await new Promise((r) => setTimeout(r, 25));
    assert.equal(patchCalls[0].kind, 'single');
    assert.equal(patchCalls[0].body.description, 'Updated parade crowd');
    assert.equal(
      doc.querySelector('#resCsvTbody tr[data-csv-row-id="701"] [data-csv-field="description"]').value,
      'Jakarta, Indonesia - December 1 2026: Updated parade crowd'
    );

    // Toggling Editorial to 'no' immediately removes dateline preview without disturbing raw description
    doc.querySelector('#resCsvTbody tr[data-csv-row-id="701"] [data-csv-meta-toggle="shutterstock_editorial"]').click();
    await new Promise((r) => setTimeout(r, 25));
    assert.equal(patchCalls[1].body.platform_meta.shutterstock_editorial, 'no');
    assert.equal(
      doc.querySelector('#resCsvTbody tr[data-csv-row-id="701"] [data-csv-field="description"]').value,
      'Updated parade crowd'
    );

    // MiriCanvas CSV defaults .mp4 to "Video"
    doc.querySelector('#resCsvPlatformHost [data-value="miricanvas"]').click();
    assert.equal(
      doc.querySelector('#resCsvTbody tr[data-csv-row-id="701"] [data-csv-select="miricanvas_content_type"] .custom-select-value').textContent.trim(),
      'Video'
    );

    // 3. Single-Item Modal: ASSET DETAILS card order + 3-row Platform Metadata with disabled-when-no dateline
    doc.querySelector('#resCsvTbody tr[data-csv-row-id="701"] [data-csv-open-modal="701"]').click();
    const detailRows = Array.from(doc.querySelectorAll('.item-modal-preview-pane .card .field-label')).map((el) =>
      el.textContent.trim().replace(/\s+/g, ' ')
    );
    assert.ok(detailRows[0].startsWith('Asset Status'));
    assert.ok(detailRows[1].startsWith('EXIF Status'));
    assert.ok(detailRows[2].startsWith('Media Type video'));
    assert.ok(detailRows[3].startsWith('Media Format .mp4'));
    assert.ok(detailRows[4].startsWith('File Size'));

    const tripleTitles = Array.from(doc.querySelectorAll('.platform-meta-triple .platform-meta-group-title')).map((el) =>
      el.textContent.trim()
    );
    assert.deepEqual(tripleTitles, ['Adobe Stock', 'Depositphotos', 'MiriCanvas']);
    const pairTitles = Array.from(doc.querySelectorAll('.platform-meta-pair .platform-meta-group-title')).map((el) =>
      el.textContent.trim()
    );
    assert.deepEqual(pairTitles, ['123RF', 'Vecteezy']);

    const modalLoc = doc.getElementById('modalSsEditorialLocationInput');
    const modalDate = doc.getElementById('modalSsEditorialDateInput');
    assert.equal(modalLoc.disabled, true);
    assert.equal(modalDate.disabled, true);
    doc.querySelector('#modalSsEditorialHost [data-value="yes"]').click();
    assert.equal(modalLoc.disabled, false);
    assert.equal(modalDate.disabled, false);
    modalLoc.value = 'Bandung, Indonesia';
    modalLoc.dispatchEvent({ type: 'input', bubbles: true });
    modalDate.value = '2026-12-05';
    modalDate.dispatchEvent({ type: 'change', bubbles: true });
    await new Promise((r) => setTimeout(r, 340));
    doc.getElementById('modalCloseBtn').click();
    await new Promise((r) => setTimeout(r, 25));

    // Verify Bulk Modal supports mixed editorial state & location/date patch
    ctx.store.patchResults({ checkedItemIds: [701, 702], activeTab: 'csv', csvPlatform: 'shutterstock' });
    doc.getElementById('resEditCheckedBtn').click();
    assert.equal(doc.querySelectorAll('.modal-dialog--bulk .platform-meta-triple .platform-meta-group-title').length, 3);
    const bulkLoc = doc.getElementById('bulkModalSsEditorialLocationInput');
    const bulkDate = doc.getElementById('bulkModalSsEditorialDateInput');
    assert.equal(bulkLoc.disabled, false); // mixed yes/no -> enabled until explicitly 'no'
    assert.equal(bulkLoc.getAttribute('placeholder'), 'Multiple values');

    doc.querySelector('#bulkModalSsEditorialHost [data-value="no"]').click();
    assert.equal(bulkLoc.disabled, true);
    assert.equal(bulkDate.disabled, true);

    doc.querySelector('#bulkModalSsEditorialHost [data-value="yes"]').click();
    assert.equal(bulkLoc.disabled, false);
    bulkLoc.value = 'Surabaya, Indonesia';
    bulkLoc.dispatchEvent({ type: 'input', bubbles: true });
    bulkDate.value = '2026-12-10';
    bulkDate.dispatchEvent({ type: 'change', bubbles: true });
    doc.getElementById('bulkModalApplyBtn').click();
    await new Promise((r) => setTimeout(r, 30));
    const lastBulk = patchCalls[patchCalls.length - 1];
    assert.equal(lastBulk.kind, 'bulk');
    assert.equal(lastBulk.body.platform_meta.shutterstock_editorial, 'yes');
    assert.equal(lastBulk.body.platform_meta.shutterstock_editorial_location, 'Surabaya, Indonesia');
    assert.equal(lastBulk.body.platform_meta.shutterstock_editorial_date, '2026-12-10');

    unmount();
    ctx.autosave.dispose();
  } finally {
    dom.cleanup();
  }
});

test('Addendum 9 Sub-Phase 5.34: Workspace in-place row patching preserves thumbnails/glow across List and Grid views, and Results CSV uses 3-line cards & left-aligned dropdowns', async () => {
  const dom = installDomGlobals();
  try {
    const doc = dom.document;
    const ctx = createMockCtx(dom, {
      thumbnailLoader: {
        async loadAsset(itemId) {
          return `blob:test/asset-${itemId}`;
        },
        async loadSource(pathStr) {
          return `blob:test/src-${pathStr}`;
        }
      }
    });

    const job = {
      id: 55,
      job_uid: 'uid-55',
      status: 'running',
      total_items: 2,
      completed_items: 0,
      failed_items: 0,
      skipped_items: 0,
      cancelled_items: 0,
      input_dir: 'C:\\In',
      output_dir: 'C:\\Out'
    };
    const seedItems = [
      {
        id: 901,
        job_id: 55,
        filename: 'alpha.jpg',
        extension: '.jpg',
        media_type: 'image',
        status: 'running',
        pipeline_step: 'prepare_media',
        exif_status: 'pending',
        source_path: 'C:\\In\\alpha.jpg',
        output_path: '',
        size_bytes: 1200,
        title: 'Alpha',
        description: 'Alpha description',
        keywords: ['alpha', 'photo'],
        adobe_category_id: '11',
        shutterstock_category: 'Nature',
        platform_meta: {}
      },
      {
        id: 902,
        job_id: 55,
        filename: 'beta.mp4',
        extension: '.mp4',
        media_type: 'video',
        status: 'pending',
        pipeline_step: '',
        exif_status: 'pending',
        source_path: 'C:\\In\\beta.mp4',
        output_path: '',
        size_bytes: 4096,
        title: 'Beta',
        description: 'Beta description',
        keywords: ['beta', 'video'],
        adobe_category_id: '19',
        shutterstock_category: 'Technology',
        platform_meta: {}
      }
    ];

    ctx.store.patch({
      jobs: [job],
      activeJob: job,
      activeItems: seedItems.map((it) => ({ ...it }))
    });

    const unmountWs = mountWorkspacePage(doc.getElementById('appViewRoot'), ctx);
    await new Promise((r) => setTimeout(r, 25));

    // List view: capture exact row, img, and glow node references
    const row901 = doc.querySelector('#wsQueueHost .hud-queue-row[data-item-key="job:901"]');
    const img901 = row901?.querySelector('[data-thumb-key="job:901"] img');
    const glow901 = row901?.querySelector('.row-border-glow');
    const row902 = doc.querySelector('#wsQueueHost .hud-queue-row[data-item-key="job:902"]');
    const img902 = row902?.querySelector('[data-thumb-key="job:902"] img');
    assert.ok(row901 && img901 && glow901);
    assert.ok(row902 && img902);
    assert.equal(row901.querySelector('[data-ws-status-badge]').textContent, 'Preparing');

    for (const [step, expectedLabel] of [
      ['ai_completion', 'Generating'],
      ['sanitize', 'Formatting'],
      ['copy_output', 'Saving'],
      ['embed_exif', 'Embedding']
    ]) {
      ctx.store.applyWsEvent({
        type: 'item_update',
        job_id: 55,
        item_id: 901,
        status: 'running',
        pipeline_step: step
      });
      assert.equal(doc.querySelector('#wsQueueHost .hud-queue-row[data-item-key="job:901"]'), row901);
      assert.equal(row901.querySelector('[data-thumb-key="job:901"] img'), img901);
      assert.equal(row901.querySelector('.row-border-glow'), glow901);
      assert.equal(row901.querySelector('[data-ws-status-badge]').textContent, expectedLabel);
      assert.equal(doc.querySelector('#wsQueueHost .hud-queue-row[data-item-key="job:902"]'), row902);
      assert.equal(row902.querySelector('[data-thumb-key="job:902"] img'), img902);
    }

    // Transition 901 to completed -> row & img preserved, glow removed, path updated, dblclick reads live item
    ctx.store.applyWsEvent({
      type: 'item_update',
      job_id: 55,
      item_id: 901,
      status: 'completed',
      exif_status: 'exif_ok',
      output_path: 'C:\\Out\\alpha.jpg'
    });
    assert.equal(doc.querySelector('#wsQueueHost .hud-queue-row[data-item-key="job:901"]'), row901);
    assert.equal(row901.querySelector('[data-thumb-key="job:901"] img'), img901);
    assert.equal(row901.classList.contains('is-running'), false);
    assert.equal(row901.querySelector('.row-border-glow'), null);
    assert.equal(row901.querySelector('[data-ws-status-badge]').textContent, 'Completed');
    assert.equal(row901.querySelector('[data-ws-path-label]').textContent, 'C:\\Out\\alpha.jpg');

    row901.dispatchEvent({ type: 'dblclick', bubbles: true });
    assert.equal(doc.getElementById('modalRoot').hidden, false);
    assert.ok(doc.getElementById('modalRoot').textContent.includes('Completed'));
    doc.getElementById('wsPreviewCloseBtn')?.click();
    assert.equal(doc.getElementById('modalRoot').hidden, true);

    // Grid view: verify in-place step patching preserves card, img, and glow node references
    doc.getElementById('wsViewGridBtn').click();
    await new Promise((r) => setTimeout(r, 25));
    const card902 = doc.querySelector('#wsQueueHost .studio-grid-card[data-item-key="job:902"]');
    const gridImg902 = card902?.querySelector('[data-thumb-key="job:902"] img');
    assert.ok(card902 && gridImg902);

    ctx.store.applyWsEvent({
      type: 'item_update',
      job_id: 55,
      item_id: 902,
      status: 'running',
      pipeline_step: 'prepare_media'
    });
    const gridGlow902 = card902.querySelector('.row-border-glow');
    assert.ok(gridGlow902);
    assert.equal(card902.querySelector('[data-thumb-key="job:902"] img'), gridImg902);

    ctx.store.applyWsEvent({
      type: 'item_update',
      job_id: 55,
      item_id: 902,
      status: 'running',
      pipeline_step: 'ai_completion'
    });
    assert.equal(doc.querySelector('#wsQueueHost .studio-grid-card[data-item-key="job:902"]'), card902);
    assert.equal(card902.querySelector('[data-thumb-key="job:902"] img'), gridImg902);
    assert.equal(card902.querySelector('.row-border-glow'), gridGlow902);
    assert.equal(card902.querySelector('[data-ws-status-badge]').textContent, 'Generating');

    unmountWs();

    // Results CSV polish verification
    const completedJob = { ...job, status: 'completed', completed_items: 2 };
    const completedItems = [
      { ...seedItems[0], status: 'completed', output_path: 'C:\\Out\\alpha.jpg', exif_status: 'exif_ok' },
      { ...seedItems[1], status: 'completed', output_path: 'C:\\Out\\beta.mp4', exif_status: 'exif_ok' }
    ];
    const exportsList = [
      { platform: 'adobe_stock', filename: 'adobe_stock_export.csv', path: 'C:\\Out\\output_csv\\adobe_stock_export.csv', exists: true, size_bytes: 512, needs_reexport: false, compatible_count: 2, total_completed: 2 },
      { platform: 'shutterstock', filename: 'shutterstock_export.csv', path: 'C:\\Out\\output_csv\\shutterstock_export.csv', exists: true, size_bytes: 512, needs_reexport: false, compatible_count: 2, total_completed: 2 },
      { platform: '123rf', filename: '123rf_export.csv', path: 'C:\\Out\\output_csv\\123rf_export.csv', exists: true, size_bytes: 512, needs_reexport: false, compatible_count: 2, total_completed: 2 },
      { platform: 'vecteezy', filename: 'vecteezy_export.csv', path: 'C:\\Out\\output_csv\\vecteezy_export.csv', exists: true, size_bytes: 512, needs_reexport: false, compatible_count: 2, total_completed: 2 },
      { platform: 'depositphotos', filename: 'depositphotos_export.csv', path: 'C:\\Out\\output_csv\\depositphotos_export.csv', exists: true, size_bytes: 512, needs_reexport: false, compatible_count: 2, total_completed: 2 },
      { platform: 'miricanvas', filename: 'miri_canvas_export.csv', path: 'C:\\Out\\output_csv\\miri_canvas_export.csv', exists: true, size_bytes: 512, needs_reexport: true, compatible_count: 1, total_completed: 2 }
    ];
    ctx.store.patch({ jobs: [completedJob], activeJob: completedJob, activeItems: completedItems });
    ctx.store.patchResults({
      selectedJobId: 55,
      activeTab: 'csv',
      csvPlatform: 'adobe_stock',
      items: completedItems,
      total: 2,
      exports: exportsList
    });

    const unmountRes = mountResultsPage(doc.getElementById('appViewRoot'), ctx);
    await new Promise((r) => setTimeout(r, 25));

    assert.equal(doc.getElementById('resCsvItemCount'), null);
    assert.equal(doc.querySelectorAll('[data-reveal-csv]').length, 0);
    assert.equal(doc.getElementById('resFooterBadges').textContent.includes('stale CSV'), false);
    assert.equal(doc.getElementById('resTopbarBadgeHost').textContent.trim(), '1 Needs Re-export');
    assert.ok(
      doc.querySelector('#resCsvViewHost .items-table-header').textContent.includes(
        'Inline edits auto-save and mark affected CSVs as Needs Re-export'
      )
    );

    const cards = doc.querySelectorAll('#resPlatformList .platform-toggle-card');
    assert.equal(cards.length, 6);
    const dpCard = doc.querySelector('[data-platform-card="depositphotos"]');
    assert.equal(dpCard.querySelector('.platform-card-name').textContent, 'Depositphotos');
    assert.equal(dpCard.querySelector('.platform-card-compat').textContent, '2/2 compatible');
    assert.equal(dpCard.querySelector('.platform-card-filename').textContent, 'depositphotos_export.csv');
    assert.ok(dpCard.querySelector('.platform-card-status .badge'));

    // Check left-aligned inline dropdown header/cells & 100% colgroup sum across all 6 platforms
    for (const [platId, dropdownColIdx, expectedHeader] of [
      ['adobe_stock', 4, 'Category'],
      ['shutterstock', 4, 'Categories'],
      ['123rf', 4, 'country'],
      ['miricanvas', 5, 'contentType']
    ]) {
      doc.querySelector(`#resCsvPlatformHost [data-value="${platId}"]`).click();
      const ths = doc.querySelectorAll('#resCsvThead th');
      assert.equal(ths[dropdownColIdx].textContent.trim(), expectedHeader);
      assert.equal(ths[dropdownColIdx].classList.contains('csv-col-left'), true);
      const selectTd = doc.querySelector('#resCsvTbody tr[data-csv-row-id="901"] td.csv-select-cell');
      assert.equal(selectTd.classList.contains('csv-col-left'), true);
      assert.equal(selectTd.classList.contains('csv-col-center'), false);
      const cols = doc.querySelectorAll('#resCsvColgroup col');
      const sumPct = cols.reduce((acc, col) => {
        const m = (col.getAttribute('style') || '').match(/width:\s*([\d.]+)%/i);
        return acc + (m ? Number.parseFloat(m[1]) : 0);
      }, 0);
      assert.equal(Math.round(sumPct), 100);
    }

    // Check remaining platforms (depositphotos & vecteezy) for 100% colgroup sum + centered toggles/actions
    for (const platId of ['depositphotos', 'vecteezy']) {
      doc.querySelector(`#resCsvPlatformHost [data-value="${platId}"]`).click();
      const cols = doc.querySelectorAll('#resCsvColgroup col');
      const sumPct = cols.reduce((acc, col) => {
        const m = (col.getAttribute('style') || '').match(/width:\s*([\d.]+)%/i);
        return acc + (m ? Number.parseFloat(m[1]) : 0);
      }, 0);
      assert.equal(Math.round(sumPct), 100);
    }

    for (const [platId, centeredNames] of [
      ['shutterstock', ['Editorial', 'Mature content', 'illustration', 'Action']],
      ['depositphotos', ['Nudity', 'Editorial', 'Action']],
      ['miricanvas', ['tier', 'Action']]
    ]) {
      doc.querySelector(`#resCsvPlatformHost [data-value="${platId}"]`).click();
      const ths = doc.querySelectorAll('#resCsvThead th');
      for (const name of centeredNames) {
        const th = ths.find((el) => el.textContent.trim() === name);
        assert.ok(th, `Missing header ${name} on ${platId}`);
        assert.equal(th.classList.contains('csv-col-left'), false, `Header ${name} on ${platId} should stay centered`);
      }
    }

    // Vecteezy preview remains 5 data columns (+ checkbox + Action = 7 ths) without Id
    doc.querySelector('#resCsvPlatformHost [data-value="vecteezy"]').click();
    assert.deepEqual(
      doc.querySelectorAll('#resCsvThead th').map((th) => th.textContent.trim()),
      ['', 'Filename', 'Title', 'Description', 'Keywords', 'License', 'Action']
    );

    unmountRes();
    ctx.autosave.dispose();
  } finally {
    dom.cleanup();
  }
});

test('Phase 5.38: Logs hydration/dedup, canonical 560px thumbs, sidebar video note, Depositphotos widths, clean copy, and dirty-only modal PATCH', async () => {
  const dom = installDomGlobals();
  try {
    const doc = dom.document;
    const logApiCalls = [];
    const patchRequests = [];
    const thumbRequests = [];
    const resultsItems = [
      {
        id: 701,
        job_id: 10,
        filename: 'motion.mp4',
        extension: '.mp4',
        media_type: 'video',
        status: 'completed',
        exif_status: 'exif_ok',
        title: 'Clean sunset ocean clip',
        description: 'Ocean waves at sunset in smooth motion',
        keywords: ['ocean', 'sunset'],
        adobe_category_id: '10',
        shutterstock_category: 'Nature',
        platform_meta: { vecteezy_license: 'pro', country_123rf: 'ID' }
      }
    ];

    const ctx = createMockCtx(dom, {
      api: {
        getLogs: async (params = {}) => {
          logApiCalls.push(params);
          if (Number(params.job_id) === 11) {
            return {
              logs: [
                { id: 3, timestamp: '2026-12-02T11:00:00Z', level: 'WARN', job_id: 'job-11', db_job_id: 11, message: 'Retrying job 11 asset' }
              ],
              total: 1,
              job_id: 11,
              source: 'sqlite'
            };
          }
          return {
            logs: [
              { id: 1, timestamp: '2026-12-02T10:00:00Z', level: 'INFO', job_id: 'job-10', db_job_id: 10, message: 'Hydrated initial line' },
              { id: 2, timestamp: '2026-12-02T10:00:05Z', level: 'SUCCESS', job_id: 'job-10', db_job_id: 10, message: 'Completed item hero.jpg' }
            ],
            total: 2,
            job_id: null,
            source: 'sqlite'
          };
        },
        patchAsset: async (itemId, body) => {
          patchRequests.push({ itemId, body });
          return {
            ...resultsItems[0],
            platform_meta: { ...resultsItems[0].platform_meta, ...(body.platform_meta || {}) }
          };
        }
      }
    });
    ctx.thumbnailLoader = {
      loadAsset: async (id, size) => {
        thumbRequests.push({ kind: 'asset', id, size });
        return `blob://asset-${id}-${size}`;
      },
      loadSource: async (src, size) => {
        thumbRequests.push({ kind: 'source', src, size });
        return `blob://src-${size}`;
      }
    };
    const { store } = ctx;
    const job10 = { id: 10, job_uid: 'job-10', status: 'completed', output_dir: 'C:\\Out\\Set10', total_items: 2, completed_items: 2 };
    const job11 = { id: 11, job_uid: 'job-11', status: 'completed', output_dir: 'C:\\Out\\Set11', total_items: 1, completed_items: 1 };
    store.patch({ jobs: [job10, job11] });

    const unmountLogs = mountLogsPage(doc.getElementById('appViewRoot'), ctx);
    await new Promise((r) => setTimeout(r, 25));
    // Without 'All Jobs', Logs auto-selects latest job (#11) and fetches /api/logs?job_id=11&limit=500 into logsByJobId
    assert.deepEqual(logApiCalls[0], { job_id: 11, limit: 500 });
    assert.equal(store.getJobLogs(11, 'job-11').length, 1);
    assert.equal(doc.querySelectorAll('.log-line').length, 1);

    // Switching job selector to #10 fetches /api/logs?job_id=10&limit=500 and syncs Results selectedJobId
    doc.querySelector('#logsJobSelectHost [data-value="10"]').click();
    await new Promise((r) => setTimeout(r, 25));
    assert.deepEqual(logApiCalls[1], { job_id: 10, limit: 500 });
    assert.equal(store.getState().results.selectedJobId, 10);
    assert.equal(store.getJobLogs(10, 'job-10').length, 2);
    assert.equal(doc.querySelectorAll('.log-line').length, 2);

    // Duplicate WS log event matching DB timestamp+level+message+db_job_id must not duplicate
    store.applyWsEvent({
      type: 'log',
      timestamp: '2026-12-02T10:00:05Z',
      level: 'SUCCESS',
      job_id: 'job-10',
      db_job_id: 10,
      message: 'Completed item hero.jpg'
    });
    assert.equal(store.getJobLogs(10, 'job-10').length, 2);
    assert.equal(doc.querySelectorAll('.log-line').length, 2);

    // Filtered-out level shows updated empty text
    doc.querySelector('#logsLevelHost [data-value="ERROR"]').click();
    assert.ok(doc.getElementById('logsViewport').textContent.includes('No logs match the active filters yet.'));
    unmountLogs();

    // Results: Depositphotos column widths, sidebar #resVideoCsvNote, 560px canonical thumbs, and dirty-only modal PATCH
    store.setActiveJob(job10, resultsItems);
    store.patchResults({
      selectedJobId: 10,
      activeTab: 'csv',
      csvPlatform: 'depositphotos',
      viewMode: 'list',
      items: resultsItems,
      total: 1,
      exports: []
    });

    const unmountResults = mountResultsPage(doc.getElementById('appViewRoot'), ctx);
    await new Promise((r) => setTimeout(r, 25));

    const dpColWidths = doc.querySelectorAll('#resCsvColgroup col').map((c) => {
      const m = (c.getAttribute('style') || '').match(/width:\s*([\d.]+%)/i);
      return m ? m[1] : '';
    });
    assert.deepEqual(dpColWidths, ['4%', '15%', '27%', '25%', '10%', '11%', '8%']);
    const sidebarNote = doc.querySelector('.results-csv-layout aside.card #resVideoCsvNote');
    assert.ok(sidebarNote, '#resVideoCsvNote must live inside right Export Platforms sidebar card');
    assert.equal(sidebarNote.hidden, false);
    assert.equal(doc.querySelector('#resCsvViewHost .items-table-card #resVideoCsvNote'), null);
    assert.equal(doc.getElementById('appViewRoot').innerHTML.includes('SQLite'), false);

    // Switch to Gallery tab -> requests 560px canonical thumbnails
    doc.getElementById('resTabGalleryBtn').click();
    await new Promise((r) => setTimeout(r, 25));
    assert.ok(thumbRequests.some((t) => t.kind === 'asset' && t.id === 701 && t.size === CANONICAL_THUMB_SIZE && t.size === 560));

    // Single-Item Modal: changing only vecteezy_license sends only vecteezy_license + re_embed_exif
    openItemDetailModal({
      item: resultsItems[0],
      settings: { title_max_chars: 180, desc_max_chars: 180, keywords_max: 50 },
      api: ctx.api,
      thumbnailLoader: ctx.thumbnailLoader,
      modalRoot: doc.getElementById('modalRoot')
    });
    doc.querySelector('#modalVecteezyLicenseHost [data-value="free"]').click();
    await new Promise((r) => setTimeout(r, 25));
    assert.equal(patchRequests.length, 1);
    assert.deepEqual(patchRequests[0].body, {
      re_embed_exif: false,
      platform_meta: { vecteezy_license: 'free' }
    });
    assert.equal(thumbRequests.filter((t) => t.size === 560).length >= 2, true);
    doc.getElementById('modalCloseBtn').click();
    await new Promise((r) => setTimeout(r, 20));
    unmountResults();

    // Settings description must not leak SQLite branding
    const unmountSettings = mountSettingsPage(doc.getElementById('appViewRoot'), ctx);
    assert.equal(doc.getElementById('appViewRoot').innerHTML.includes('SQLite'), false);
    unmountSettings();

    // Toast markup exposes centered icon & close button classes
    showToast({ message: 'Verified toast layout', type: 'success', durationMs: 0 });
    const toastEl = doc.querySelector('#toastContainer .toast');
    assert.ok(toastEl.querySelector('.toast-icon'));
    assert.ok(toastEl.querySelector('.toast-close'));

    ctx.autosave.dispose();
  } finally {
    dom.cleanup();
  }
});

test('Addendum 11: full-length hidden key bullets w/ 1:1 placeholder save, synced Logs/Results inline delete, Workspace donation CTA -> Force Stop & 2-button Job Finished / Export Complete popups', async () => {
  const openedExternals = [];
  const openedPaths = [];
  const dom = installDomGlobals({
    rjMeta: {
      openExternal: async (url) => {
        openedExternals.push(url);
        return true;
      },
      openPath: async (p) => {
        openedPaths.push(p);
        return true;
      }
    }
  });

  try {
    const doc = dom.document;
    const deletedJobIds = [];
    const ctx = createMockCtx(dom, {
      api: {
        async deleteJob(id) {
          deletedJobIds.push(id);
          return { deleted: true, job_id: id };
        },
        async getLogs({ job_id }) {
          return {
            logs: [
              {
                id: job_id * 10,
                db_job_id: job_id,
                job_id: `uid-${job_id}`,
                level: 'SUCCESS',
                timestamp: '2026-12-03 11:00:00.000',
                message: `Log entry for job #${job_id}`
              }
            ]
          };
        },
        async exportJobCsvs(jobId) {
          return {
            ok: true,
            job_id: jobId,
            output_dir: 'C:\\Out\\Job21\\output_csv',
            exported_files: {
              adobe_stock: 'C:\\Out\\Job21\\output_csv\\adobe_stock_export.csv',
              vecteezy: 'C:\\Out\\Job21\\output_csv\\vecteezy_export.csv'
            },
            failed_platforms: []
          };
        }
      }
    });

    // 1. Workspace: two distinct 42-char keys render as two 42-bullet lines & map 1:1 back to canonical placeholders when appending a 3rd key
    ctx.store.patch({
      providers: [
        { id: 'gemini', name: 'Gemini', base_url: 'https://generativelanguage.googleapis.com/v1beta/openai/', is_custom: false },
        { id: 'aivene', name: 'Aivene', base_url: 'https://api.aivene.com/v1', is_custom: false },
        { id: 'koboillm', name: 'KoboiLLM', base_url: 'https://api.koboillm.com/v1', is_custom: false }
      ],
      settings: {
        ...ctx.store.getState().settings,
        provider: 'Aivene',
        api_keys_by_provider: {
          Aivene: ['av-a...1111', 'av-b...2222']
        },
        api_key_lengths_by_provider: {
          Aivene: [42, 42]
        }
      }
    });

    const unmountWs = mountWorkspacePage(doc.getElementById('appViewRoot'), ctx);
    const keysInput = doc.getElementById('wsApiKeysInput');
    assert.equal(doc.getElementById('wsApiKeysLabel').textContent, 'API Keys (2)');
    assert.equal(keysInput.style.webkitTextSecurity, 'disc');
    assert.equal(keysInput.classList.contains('is-keys-masked'), true);
    assert.equal(keysInput.value, 'av-a...1111\nav-b...2222');

    // Append a 3rd newly pasted key while hidden -> preserves canonical placeholders without literal bullet mapping
    keysInput.value = 'av-a...1111\nav-b...2222\nav-new-pasted-key-333333333333';
    keysInput.dispatchEvent({ type: 'input', bubbles: true });
    await ctx.autosave.flush();
    const lastSavedKeys = ctx.savedPatches[ctx.savedPatches.length - 1]?.api_keys_by_provider?.Aivene;
    assert.deepEqual(lastSavedKeys, ['av-a...1111', 'av-b...2222', 'av-new-pasted-key-333333333333']);

    // 2. Workspace footer Running -> Donation CTA -> Stopping -> Force Stop -> Job Finished 2-button popup (once-only)
    ctx.store.setActiveJob(
      { id: 21, job_uid: 'uid-21', status: 'running', total_items: 2, completed_items: 0, output_dir: 'C:\\Out\\Job21' },
      [{ id: 210, job_id: 21, filename: 'shot.jpg', media_type: 'image', status: 'running' }]
    );
    const wsDonationBtn = doc.getElementById('wsDonationBtn');
    assert.ok(wsDonationBtn);
    assert.ok(doc.getElementById('wsStopBtn'));
    wsDonationBtn.click();
    assert.deepEqual(openedExternals, ['https://s.id/rjsupport']);

    ctx.store.applyWsEvent({ type: 'job_stopping', job_id: 21 });
    assert.equal(doc.getElementById('wsDonationBtn'), null);
    assert.ok(doc.getElementById('wsStoppingBtn'));
    assert.ok(doc.getElementById('wsForceStopBtn'));

    ctx.store.applyWsEvent({
      type: 'job_finished',
      job_id: 21,
      status: 'completed',
      completed_items: 2,
      failed_items: 0,
      timestamp: '2026-12-03T11:05:00Z'
    });
    assert.equal(doc.getElementById('modalRoot').hidden, false);
    assert.equal(doc.getElementById('dialogModalTitle').textContent.trim(), 'Job Completed');
    assert.equal(doc.getElementById('modalRoot').textContent.includes('0 Failed'), false);
    const jobModalButtons = doc.querySelectorAll('.modal-footer button');
    assert.equal(jobModalButtons.length, 2);
    assert.equal(doc.getElementById('dialogCancelBtn'), null);
    doc.getElementById('dialogDonationBtn').click();
    assert.equal(openedExternals.length, 2);
    doc.getElementById('dialogViewResultsBtn').click();
    assert.equal(doc.getElementById('modalRoot').hidden, true);
    assert.equal(ctx.store.getState().results.selectedJobId, 21);
    assert.equal(ctx.navCalls[0], 'results');
    unmountWs();

    // Revisiting Workspace must NOT re-open the same Job Finished popup
    const unmountWsAgain = mountWorkspacePage(doc.getElementById('appViewRoot'), ctx);
    assert.equal(doc.getElementById('modalRoot').hidden, true);
    unmountWsAgain();

    // 3. Logs synced dropdown (zero 'All Jobs'), inline trash delete updates both Logs and Results
    const job20 = { id: 20, job_uid: 'uid-20', status: 'completed', output_dir: 'C:\\Out\\Job20', total_items: 1, completed_items: 1 };
    const job21 = { id: 21, job_uid: 'uid-21', status: 'completed', output_dir: 'C:\\Out\\Job21', total_items: 2, completed_items: 2 };
    ctx.store.patch({ jobs: [job21, job20] });
    ctx.store.patchResults({ selectedJobId: 21 });

    const unmountLogs = mountLogsPage(doc.getElementById('appViewRoot'), ctx);
    await new Promise((r) => setTimeout(r, 25));
    assert.equal(doc.querySelector('#logsJobSelectHost [data-value="all"]'), null);
    assert.equal(ctx.store.getState().logsUi.jobId, 21);

    // Inline delete job #20 from Logs dropdown: must render actual trash icon (not fallback info), danger tone, and single-button confirm
    doc.querySelector('#logsJobSelectHost .custom-select-trigger').click();
    const logsActionBtn = doc.querySelector('#logsJobSelectHost [data-select-action="20"]');
    assert.ok(logsActionBtn.classList.contains('is-danger'));
    assert.equal(logsActionBtn.innerHTML.includes('M3 6h18'), true);
    assert.equal(logsActionBtn.innerHTML.includes('cx="12"'), false);
    logsActionBtn.click();
    assert.equal(doc.getElementById('modalRoot').hidden, false);
    assert.equal(doc.getElementById('dialogCancelBtn'), null);
    doc.getElementById('dialogConfirmBtn').click();
    await new Promise((r) => setTimeout(r, 25));
    assert.deepEqual(deletedJobIds, [20]);
    assert.deepEqual(ctx.store.getState().jobs.map((j) => j.id), [21]);
    unmountLogs();

    // Empty jobs state in Logs renders 'No jobs yet' copy cleanly
    ctx.store.patch({ jobs: [] });
    ctx.store.patchResults({ selectedJobId: null });
    const unmountEmptyLogs = mountLogsPage(doc.getElementById('appViewRoot'), ctx);
    assert.ok(doc.getElementById('logsViewport').textContent.includes('No jobs yet'));
    unmountEmptyLogs();

    // 4. Results -> CSV Export triggers 2-button Export Complete popup without output folder box
    ctx.store.patch({ jobs: [job21] });
    ctx.store.patchResults({
      selectedJobId: 21,
      activeTab: 'csv',
      selectedPlatforms: ['adobe_stock', 'vecteezy'],
      items: [
        {
          id: 210,
          job_id: 21,
          filename: 'shot.jpg',
          extension: '.jpg',
          media_type: 'image',
          status: 'completed',
          title: 'Sunset Shot',
          description: 'Golden harbor sunset',
          keywords: ['sunset'],
          platform_meta: {}
        }
      ],
      total: 1,
      exports: []
    });
    const unmountRes = mountResultsPage(doc.getElementById('appViewRoot'), ctx);
    doc.getElementById('resExportCsvBtn').click();
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(doc.getElementById('modalRoot').hidden, false);
    assert.equal(doc.getElementById('dialogModalTitle').textContent.trim(), 'Export Complete');
    assert.equal(doc.querySelectorAll('.modal-footer button').length, 2);
    assert.equal(doc.querySelectorAll('.completion-platform-chip').length, 2);
    assert.equal(doc.querySelector('.completion-folder-box'), null);
    doc.getElementById('dialogOpenOutputBtn').click();
    assert.equal(doc.getElementById('modalRoot').hidden, true);
    assert.deepEqual(openedPaths, ['C:\\Out\\Job21\\output_csv']);
    unmountRes();

    ctx.autosave.dispose();
  } finally {
    dom.cleanup();
  }
});

test('Global non-native tooltip portal upgrades title attributes, preserves DOM title on leave, and skips sidebar nav tooltips', async () => {
  const dom = installDomGlobals();
  try {
    const doc = dom.document;
    const tooltips = initGlobalTooltips({ delayMs: 0 });
    const tipEl = doc.getElementById('rjTooltip');
    assert.ok(tipEl);

    const btn = doc.createElement('button');
    btn.setAttribute('title', 'Refresh models');
    btn.getBoundingClientRect = () => ({ top: 100, bottom: 130, left: 200, right: 230, width: 30, height: 30 });
    doc.body.appendChild(btn);

    btn.dispatchEvent({ type: 'mouseover', bubbles: true });
    assert.equal(tipEl.classList.contains('is-visible'), true);
    assert.equal(tipEl.textContent, 'Refresh models');
    assert.equal(btn.getAttribute('title'), null);

    btn.dispatchEvent({ type: 'mouseout', bubbles: true, relatedTarget: doc.body });
    assert.equal(tipEl.classList.contains('is-visible'), false);
    assert.equal(btn.getAttribute('title'), 'Refresh models');

    // Sidebar nav-btn[data-tooltip] is ignored by the floating portal (handled by left-rail CSS)
    const navBtn = doc.createElement('button');
    navBtn.className = 'nav-btn';
    navBtn.setAttribute('data-tooltip', 'Workspace (Ctrl+1)');
    doc.body.appendChild(navBtn);
    navBtn.dispatchEvent({ type: 'mouseover', bubbles: true });
    assert.equal(tipEl.classList.contains('is-visible'), false);

    tooltips.dispose();
    assert.equal(doc.getElementById('rjTooltip'), null);
  } finally {
    dom.cleanup();
  }
});

test('Workspace avoids re-mounting banners/notices during autosave cycles, never emits raw bullet keys, and Results video note uses alertTriangle icon', async () => {
  const dom = installDomGlobals();
  try {
    const doc = dom.document;
    let fetchedKeysPayload = null;
    const ctx = createMockCtx(dom, {
      api: {
        fetchProviderModels: async (payload) => {
          fetchedKeysPayload = payload.api_keys;
          return {
            models: ['vision-alpha'],
            recommended_models: ['vision-alpha'],
            displayed_models: ['vision-alpha'],
            total_count: 1,
            recommended_count: 1
          };
        }
      }
    });
    ctx.store.setSettings({
      ...ctx.store.getState().settings,
      provider: 'Custom',
      csv_export_platforms: [],
      auto_export_csv: true,
      api_keys_by_provider: { Custom: ['sk-a...1111'] },
      api_key_lengths_by_provider: { Custom: [42] }
    });
    ctx.store.patch({
      circuitBreaker: { fatal: true, reason: 'Payment required' }
    });

    const unmountWs = mountWorkspacePage(doc.getElementById('appViewRoot'), ctx);
    const initialZeroHint = doc.getElementById('wsCsvZeroPlatformHint');
    const initialFatalBanner = doc.querySelector('#wsPreflightBannerHost .banner');
    assert.ok(initialZeroHint);
    assert.ok(initialFatalBanner);

    // Autosave status transitions must NOT destroy/re-create identical notices or banners (no animation flicker)
    ctx.store.patch({ autosaveStatus: 'saving' });
    ctx.store.patch({ autosaveStatus: 'saved' });
    ctx.store.patch({ autosaveStatus: 'idle' });
    assert.equal(doc.getElementById('wsCsvZeroPlatformHint'), initialZeroHint);
    assert.equal(doc.querySelector('#wsPreflightBannerHost .banner'), initialFatalBanner);

    // Corrupted/orphan bullet lines typed while hidden must NEVER overwrite saved keys or leak into fetchProviderModels
    const keysInput = doc.getElementById('wsApiKeysInput');
    keysInput.value = `${'\u2022'.repeat(42)}\n${'\u2022'.repeat(18)}`;
    keysInput.dispatchEvent({ type: 'input', bubbles: true });
    await ctx.autosave.flush();
    assert.equal(ctx.savedPatches.length, 0);
    assert.ok(doc.getElementById('wsAiBannerHost').textContent.includes('bullet mask characters'));

    doc.getElementById('wsFetchModelsBtn').click();
    await new Promise((r) => setTimeout(r, 20));
    assert.ok(Array.isArray(fetchedKeysPayload));
    assert.equal(fetchedKeysPayload.some((k) => k.includes('\u2022')), false);
    assert.deepEqual(fetchedKeysPayload, ['sk-a...1111']);
    unmountWs();

    // Results #resVideoCsvNote uses alertTriangle SVG matching Inspector amber warnings
    const unmountRes = mountResultsPage(doc.getElementById('appViewRoot'), ctx);
    const videoNote = doc.getElementById('resVideoCsvNote');
    assert.ok(videoNote);
    assert.equal(videoNote.innerHTML.includes('m10.3 3.9-8 14'), true);
    unmountRes();

    ctx.autosave.dispose();
  } finally {
    dom.cleanup();
  }
});

test('Workspace renders concise HTTP-status Fatal Stop / Circuit Breaker banners without double prefixes, and About page renders socials & system info copy', async () => {
  const openedExternals = [];
  const dom = installDomGlobals({
    rjMeta: {
      openExternal: async (url) => {
        openedExternals.push(url);
      }
    }
  });
  try {
    const doc = dom.document;
    const ctx = createMockCtx(dom);
    ctx.store.patch({
      appVersion: '4.0.0-dev.0',
      platform: 'win32',
      circuitBreaker: {
        fatal: true,
        error_code: 'PAYMENT_REQUIRED',
        http_status: 402,
        reason: 'Fatal Stop (402): Payment required or insufficient provider credits. Run Verify in the AI Engine Inspector to check key status.'
      }
    });

    const unmountWs = mountWorkspacePage(doc.getElementById('appViewRoot'), ctx);
    const bannerText = doc.querySelector('#wsPreflightBannerHost .banner')?.textContent || '';
    assert.ok(bannerText.includes('Fatal Stop (402):'));
    assert.equal(bannerText.includes('Fatal error'), false);
    assert.equal(bannerText.includes('PAYMENT_REQUIRED'), false);

    ctx.store.patch({
      circuitBreaker: {
        fatal: false,
        error_code: 'RATE_LIMIT_EXCEEDED',
        http_status: 429,
        reason: 'Circuit Breaker (429): Stopped after 3 consecutive failures.'
      }
    });
    const cbText = doc.querySelector('#wsPreflightBannerHost .banner')?.textContent || '';
    assert.ok(cbText.includes('Circuit Breaker (429):'));
    assert.equal(cbText.includes('RATE_LIMIT_EXCEEDED'), false);
    unmountWs();

    // Mount About page and verify dynamic version, 5 social links, donation CTA, and Copy System Info
    const unmountAbout = mountAboutPage(doc.getElementById('appViewRoot'), ctx);
    try {
      assert.equal(doc.getElementById('aboutVersionBadge').textContent, 'v4.0.0-dev.0');
      assert.equal(doc.getElementById('aboutFooterLabel').textContent.trim(), '\u00a9 Riiicil 2026');
      assert.ok(doc.querySelector('.hud-footer-actions #aboutDonationBtn'));
      assert.ok(doc.querySelector('.about-hero-actions #aboutOpenRepoBtn'));
      assert.ok(doc.querySelector('.about-hero-actions #aboutReportIssueBtn'));
      const socialBtns = doc.querySelectorAll('#aboutSocialGrid .about-social-card');
      assert.equal(socialBtns.length, 5);
      assert.deepEqual(
        ABOUT_SOCIAL_LINKS.map((s) => s.url),
        [
          'https://www.youtube.com/@rj-auto',
          'https://www.tiktok.com/@rjriiicil',
          'https://www.instagram.com/riiicil/',
          'https://www.facebook.com/rjriiicilauto/',
          'https://github.com/riiicil'
        ]
      );
      socialBtns[0].click();
      doc.getElementById('aboutDonationBtn').click();
      assert.deepEqual(openedExternals, [
        'https://www.youtube.com/@rj-auto',
        'https://s.id/rjsupport'
      ]);

      doc.getElementById('aboutCopySysInfoBtn').click();
      await new Promise((r) => setTimeout(r, 15));
      const expectedInfo = buildSystemInfoText(ctx.store.getState());
      const copiedText = dom.copiedTexts[dom.copiedTexts.length - 1] || '';
      assert.equal(copiedText, expectedInfo);
      assert.ok(copiedText.includes('RJ Auto Metadata v4.0.0-dev.0'));
      assert.ok(copiedText.includes('ExifTool: installed'));
      assert.equal(copiedText.includes('key-custom-1'), false);
    } finally {
      unmountAbout();
    }

    ctx.autosave.dispose();
  } finally {
    dom.cleanup();
  }
});

test('Sub-Phase 6.4: Bulk Metadata Editor honors embed_png_xmp for PNG-only batches and dialog_modal cleans backdrop listeners', async () => {
  const dom = installDomGlobals();
  try {
    const doc = dom.document;
    const ctx = createMockCtx(dom);
    const pngItems = [
      {
        id: 901,
        job_id: 90,
        filename: 'sticker_one.png',
        extension: '.png',
        output_path: 'C:\\Out\\sticker_one.png',
        media_type: 'image',
        status: 'completed',
        title: 'Sticker One',
        description: 'Cute vector sticker one',
        keywords: ['sticker', 'png'],
        platform_meta: {}
      },
      {
        id: 902,
        job_id: 90,
        filename: 'sticker_two.png',
        extension: '.png',
        output_path: 'C:\\Out\\sticker_two.png',
        media_type: 'image',
        status: 'completed',
        title: 'Sticker Two',
        description: 'Cute vector sticker two',
        keywords: ['sticker', 'badge'],
        platform_meta: {}
      }
    ];

    // 1. PNG-only selection with embed_png_xmp=false disables Re-embed EXIF
    const mDisabled = openBulkItemDetailModal({
      items: pngItems,
      settings: { embed_png_xmp: false },
      api: ctx.api
    });
    assert.equal(doc.getElementById('bulkModalReEmbedBtn').disabled, true);
    mDisabled.close();

    // 2. PNG-only selection with embed_png_xmp=true enables Re-embed EXIF
    const mEnabled = openBulkItemDetailModal({
      items: pngItems,
      settings: { embed_png_xmp: true },
      api: ctx.api
    });
    assert.equal(doc.getElementById('bulkModalReEmbedBtn').disabled, false);
    mEnabled.close();

    // 3. dialog_modal removes #modalRoot backdrop click listeners across repeated open/close cycles
    const modalRoot = doc.getElementById('modalRoot');
    for (let i = 0; i < 3; i += 1) {
      const dlg = openConfirmDialog({ title: `Confirm ${i}`, message: 'Proceed?' });
      assert.equal(modalRoot._listeners.get('click')?.size, 1);
      if (i === 0) {
        modalRoot.dispatchEvent({ type: 'click', target: modalRoot });
      } else {
        dlg.close();
      }
      assert.equal(modalRoot._listeners.get('click')?.size || 0, 0);

      const jobDlg = openJobFinishedModal({ job: { id: i + 1, status: 'completed', completed_items: 1 } });
      assert.equal(modalRoot._listeners.get('click')?.size, 1);
      jobDlg.close();
      assert.equal(modalRoot._listeners.get('click')?.size || 0, 0);

      const expDlg = openExportCompleteModal({ exportedPlatforms: ['adobe_stock'], exportedCount: 1 });
      assert.equal(modalRoot._listeners.get('click')?.size, 1);
      modalRoot.dispatchEvent({ type: 'click', target: modalRoot });
      assert.equal(modalRoot._listeners.get('click')?.size || 0, 0);
    }

    ctx.autosave.dispose();
  } finally {
    dom.cleanup();
  }
});

test('Sub-Phase 6.4: Async race guards protect Results job switch, Workspace Verify/Fetch provider switch, and Settings download unmount', async () => {
  const dom = installDomGlobals();
  try {
    const doc = dom.document;

    // 1. Results loadJobData race: switching from slow Job 1 to fast Job 2 keeps Job 2
    let resolveJob1;
    const job1Promise = new Promise((resolve) => {
      resolveJob1 = resolve;
    });
    const resCtx = createMockCtx(dom, {
      api: {
        listJobs: async () => ({
          jobs: [
            { id: 1, job_uid: 'u1', status: 'completed', total_items: 2, completed_items: 2 },
            { id: 2, job_uid: 'u2', status: 'completed', total_items: 1, completed_items: 1 }
          ]
        }),
        listJobItems: async (jobId) => {
          if (Number(jobId) === 1) {
            await job1Promise;
            return { items: [{ id: 101, job_id: 1, filename: 'slow_job_item.jpg', status: 'completed', keywords: [] }], total: 1 };
          }
          return { items: [{ id: 201, job_id: 2, filename: 'fast_job_item.jpg', status: 'completed', keywords: [] }], total: 1 };
        },
        getJobExports: async () => ({ files: [] })
      }
    });
    resCtx.store.patch({
      jobs: [
        { id: 1, job_uid: 'u1', status: 'completed', total_items: 2, completed_items: 2 },
        { id: 2, job_uid: 'u2', status: 'completed', total_items: 1, completed_items: 1 }
      ]
    });
    resCtx.store.patchResults({ selectedJobId: 1 });
    const unmountRes = mountResultsPage(doc.getElementById('appViewRoot'), resCtx);
    // Switch rapidly to Job 2 while Job 1 is still pending
    resCtx.store.patchResults({ selectedJobId: 2 });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(resCtx.store.getState().results.selectedJobId, 2);
    assert.equal(resCtx.store.getState().results.items[0]?.filename, 'fast_job_item.jpg');

    // Now slow Job 1 resolves — must NOT overwrite Job 2
    resolveJob1();
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(resCtx.store.getState().results.selectedJobId, 2);
    assert.equal(resCtx.store.getState().results.items[0]?.filename, 'fast_job_item.jpg');
    unmountRes();
    resCtx.autosave.dispose();

    // 2. Workspace Verify + Fetch Models guards against duplicate clicks and mid-flight provider switch
    let resolveVerify;
    let resolveFetch;
    let verifyCalls = 0;
    let fetchCalls = 0;
    const wsCtx = createMockCtx(dom, {
      api: {
        verifyProviderKeys: async () => {
          verifyCalls += 1;
          return new Promise((resolve) => {
            resolveVerify = resolve;
          });
        },
        fetchProviderModels: async () => {
          fetchCalls += 1;
          return new Promise((resolve) => {
            resolveFetch = resolve;
          });
        }
      }
    });
    const unmountWs = mountWorkspacePage(doc.getElementById('appViewRoot'), wsCtx);
    const verifyBtn = doc.getElementById('wsVerifyKeysBtn');
    const fetchBtn = doc.getElementById('wsFetchModelsBtn');

    verifyBtn.click();
    assert.equal(verifyBtn.disabled, true);
    verifyBtn.click();
    assert.equal(verifyCalls, 1);

    fetchBtn.click();
    assert.equal(fetchBtn.disabled, true);
    assert.equal(fetchCalls, 1);

    // Switch provider mid-flight from Custom -> Gemini
    doc.querySelector('#wsProviderSelectHost [data-value="Gemini"]').click();
    assert.equal(verifyBtn.disabled, false);
    assert.equal(fetchBtn.disabled, false);

    // Resolve stale Custom Verify and Fetch calls -> must NOT leak onto Gemini UI or settings
    resolveVerify({ results: [{ index: 0, valid: false, message: 'Stale Custom invalid' }] });
    resolveFetch({
      models: ['custom-stale-vision'],
      recommended_models: ['custom-stale-vision'],
      displayed_models: ['custom-stale-vision'],
      total_count: 1,
      recommended_count: 1
    });
    await new Promise((r) => setTimeout(r, 25));
    assert.equal(doc.getElementById('wsVerifySummaryBar'), null);
    assert.equal(wsCtx.store.getState().settings?.models_by_provider?.Gemini, undefined);
    unmountWs();
    wsCtx.autosave.dispose();

    // 3. Settings triggerDownload unmount guard cancels post-await poll/render and leaves zero timers
    let resolveDownload;
    let getDlStatusCalls = 0;
    let getDepsCalls = 0;
    let downloadStarted = false;
    const setCtx = createMockCtx(dom, {
      api: {
        downloadTool: async () =>
          new Promise((resolve) => {
            resolveDownload = resolve;
          }),
        getDownloadStatus: async () => {
          getDlStatusCalls += 1;
          return {
            downloads: {
              exiftool: downloadStarted
                ? { state: 'downloading', progress: 50 }
                : { status: 'idle', progress: '0%', error: null },
              ghostscript: { status: 'idle', progress: '0%', error: null },
              ffmpeg: { status: 'idle', progress: '0%', error: null }
            }
          };
        },
        getDependencies: async () => {
          getDepsCalls += 1;
          return {
            dependencies: {
              exiftool: { installed: false, version: '', path: null, source: null },
              ghostscript: { installed: false, version: '', path: null, source: null },
              ffmpeg: { installed: false, version: '', path: null, source: null }
            }
          };
        }
      }
    });
    setCtx.store.patch({
      dependencies: {
        exiftool: { installed: false, version: '', path: null, source: null },
        ghostscript: { installed: false, version: '', path: null, source: null },
        ffmpeg: { installed: false, version: '', path: null, source: null }
      },
      downloadStatus: {
        exiftool: { status: 'idle', progress: '0%', error: null },
        ghostscript: { status: 'idle', progress: '0%', error: null },
        ffmpeg: { status: 'idle', progress: '0%', error: null }
      }
    });
    const unmountSettings = mountSettingsPage(doc.getElementById('appViewRoot'), setCtx);
    try {
      await new Promise((r) => setTimeout(r, 15));
      const initialDlCalls = getDlStatusCalls;
      const initialDepCalls = getDepsCalls;
      downloadStarted = true;
      doc.querySelector('[data-download-tool="exiftool"]').click();
      unmountSettings();

      resolveDownload({ started: true });
      await new Promise((r) => setTimeout(r, 30));
      assert.equal(getDlStatusCalls, initialDlCalls);
      assert.equal(getDepsCalls, initialDepCalls);
    } finally {
      unmountSettings();
      setCtx.autosave.dispose();
    }
  } finally {
    dom.cleanup();
  }
});

test('Sub-Phase 6.5: Workspace requires confirmation when enabling or running move_processed_originals (even when collapsed)', async () => {
  const dom = installDomGlobals();
  const doc = dom.document;
  try {
    const createPayloads = [];
    const ctx = createMockCtx(dom, {
      api: {
        createJob: async (payload) => {
          createPayloads.push(payload);
          return {
            job: {
              id: 501,
              job_uid: 'uid-501',
              status: 'running',
              total_items: 1,
              completed_items: 0,
              source_paths: payload.source_paths,
              output_dir: payload.output_dir
            },
            items: [
              {
                id: 5011,
                job_id: 501,
                filename: 'sample.jpg',
                source_path: 'C:\\Media\\sample.jpg',
                media_type: 'image',
                status: 'pending'
              }
            ]
          };
        }
      }
    });
    ctx.store.setSettings({
      provider: 'Gemini',
      model: 'gemini-test-vision',
      output_dir: 'C:\\Out',
      move_processed_originals: false
    });
    ctx.store.patchWorkspace({
      openSections: { output: true, ai: true, prompt: false, pipeline: false, csv: false },
      sourcePaths: ['C:\\Media\\sample.jpg'],
      stagedFiles: [
        {
          path: 'C:\\Media\\sample.jpg',
          source_path: 'C:\\Media\\sample.jpg',
          filename: 'sample.jpg',
          extension: '.jpg',
          media_type: 'image',
          status: 'ready'
        }
      ]
    });

    const unmount = mountWorkspacePage(doc.getElementById('appViewRoot'), ctx);
    try {
      const moveSwitch = doc.getElementById('wsMoveOriginalsSwitch');
      const warnNote = doc.getElementById('wsMoveOriginalsWarning');
      assert.equal(moveSwitch.classList.contains('is-checked'), false);
      assert.equal(warnNote.hidden, true);

      // 1. Toggling ON opens confirmation dialog; cancelling keeps switch OFF and does not persist
      moveSwitch.click();
      assert.equal(doc.getElementById('modalRoot').hidden, false);
      assert.equal(moveSwitch.classList.contains('is-checked'), false);
      doc.getElementById('dialogCancelBtn').click();
      await ctx.autosave.flush();
      assert.equal(doc.getElementById('modalRoot').hidden, true);
      assert.equal(moveSwitch.classList.contains('is-checked'), false);
      assert.equal(warnNote.hidden, true);
      assert.equal(
        ctx.savedPatches.some((p) => Object.prototype.hasOwnProperty.call(p, 'move_processed_originals')),
        false
      );

      // 2. Confirming enables the switch, shows warning note, and persists true
      moveSwitch.click();
      assert.equal(doc.getElementById('modalRoot').hidden, false);
      doc.getElementById('dialogConfirmBtn').click();
      await ctx.autosave.flush();
      assert.equal(doc.getElementById('modalRoot').hidden, true);
      assert.equal(moveSwitch.classList.contains('is-checked'), true);
      assert.equal(warnNote.hidden, false);
      assert.equal(
        ctx.savedPatches.some((p) => p.move_processed_originals === true),
        true
      );

      // 3. Turning OFF requires no confirmation dialog
      moveSwitch.click();
      await ctx.autosave.flush();
      assert.equal(doc.getElementById('modalRoot').hidden, true);
      assert.equal(moveSwitch.classList.contains('is-checked'), false);
      assert.equal(warnNote.hidden, true);
      assert.equal(
        ctx.savedPatches.some((p) => p.move_processed_originals === false),
        true
      );
    } finally {
      unmount();
      ctx.autosave.dispose();
    }

    // 4. Persisted move_processed_originals=true with collapsed Pipeline accordion still confirms before Start
    const startPayloads = [];
    const ctx2 = createMockCtx(dom, {
      api: {
        createJob: async (payload) => {
          startPayloads.push(payload);
          return {
            job: {
              id: 502,
              job_uid: 'uid-502',
              status: 'running',
              total_items: 1,
              completed_items: 0,
              source_paths: payload.source_paths,
              output_dir: payload.output_dir
            },
            items: []
          };
        }
      }
    });
    ctx2.store.setSettings({
      provider: 'Gemini',
      model: 'gemini-test-vision',
      output_dir: 'C:\\Out',
      move_processed_originals: true
    });
    ctx2.store.patchWorkspace({
      openSections: { output: true, ai: true, prompt: false, pipeline: false, csv: false },
      sourcePaths: ['C:\\Media\\sample.jpg'],
      stagedFiles: [
        {
          path: 'C:\\Media\\sample.jpg',
          source_path: 'C:\\Media\\sample.jpg',
          filename: 'sample.jpg',
          extension: '.jpg',
          media_type: 'image',
          status: 'ready'
        }
      ]
    });

    const unmount2 = mountWorkspacePage(doc.getElementById('appViewRoot'), ctx2);
    try {
      const pipelineSection = doc.querySelector('.hud-section-box[data-section="pipeline"]');
      assert.equal(pipelineSection.classList.contains('is-open'), false);

      // Cancelling Start confirmation blocks api.createJob
      doc.getElementById('wsStartBtn').click();
      await new Promise((r) => setTimeout(r, 10));
      assert.equal(doc.getElementById('modalRoot').hidden, false);
      assert.equal(startPayloads.length, 0);
      doc.getElementById('dialogCancelBtn').click();
      await new Promise((r) => setTimeout(r, 20));
      assert.equal(startPayloads.length, 0);

      // Confirming Start confirmation calls api.createJob with move_processed_originals: true
      doc.getElementById('wsStartBtn').click();
      await new Promise((r) => setTimeout(r, 10));
      assert.equal(doc.getElementById('modalRoot').hidden, false);
      doc.getElementById('dialogConfirmBtn').click();
      await new Promise((r) => setTimeout(r, 30));
      assert.equal(startPayloads.length, 1);
      assert.equal(startPayloads[0].settings_override.move_processed_originals, true);
    } finally {
      unmount2();
      ctx2.autosave.dispose();
    }
  } finally {
    dom.cleanup();
  }
});

test('Sub-Phase 6.5: Workspace post-run footer renders Retry Failed only on failed/cancelled runs and preserves completed assets', async () => {
  const dom = installDomGlobals();
  const doc = dom.document;
  try {
    const retryCalls = [];
    const jobItemsById = {
      700: [
        { id: 1, job_id: 700, filename: 'ok1.jpg', source_path: 'C:\\Media\\ok1.jpg', status: 'completed' },
        { id: 2, job_id: 700, filename: 'ok2.jpg', source_path: 'C:\\Media\\ok2.jpg', status: 'completed' }
      ],
      701: [
        { id: 11, job_id: 701, filename: 'ok.jpg', source_path: 'C:\\Media\\ok.jpg', status: 'completed' },
        {
          id: 12,
          job_id: 701,
          filename: 'bad.jpg',
          source_path: 'C:\\Media\\bad.jpg',
          status: 'failed',
          error_code: 'MODEL_REFUSAL',
          error_message: 'Policy refusal'
        }
      ],
      702: [
        { id: 21, job_id: 702, filename: 'a.jpg', source_path: 'C:\\Media\\a.jpg', status: 'completed' },
        { id: 22, job_id: 702, filename: 'b.jpg', source_path: 'C:\\Media\\b.jpg', status: 'failed', error_message: 'Timeout' },
        { id: 23, job_id: 702, filename: 'c.jpg', source_path: 'C:\\Media\\c.jpg', status: 'cancelled' }
      ]
    };
    const ctx = createMockCtx(dom, {
      api: {
        listJobItems: async (jobId) => {
          const list = jobItemsById[jobId] || [];
          return { items: list.map((it) => ({ ...it })), total: list.length };
        },
        retryFailed: async (jobId, body) => {
          retryCalls.push({ jobId, body });
          const targetStatuses = body?.include_cancelled ? new Set(['failed', 'cancelled']) : new Set(['failed']);
          jobItemsById[jobId] = (jobItemsById[jobId] || []).map((it) =>
            targetStatuses.has(it.status)
              ? { ...it, status: 'pending', error_code: '', error_message: '' }
              : it
          );
          return {
            id: jobId,
            job_uid: `uid-${jobId}`,
            status: 'running',
            total_items: jobItemsById[jobId].length,
            completed_items: jobItemsById[jobId].filter((it) => it.status === 'completed').length,
            failed_items: 0,
            cancelled_items: 0,
            output_dir: 'C:\\Out'
          };
        }
      }
    });
    ctx.store.setSettings({
      provider: 'Gemini',
      model: 'gemini-test-vision',
      output_dir: 'C:\\Out',
      move_processed_originals: false
    });

    const unmount = mountWorkspacePage(doc.getElementById('appViewRoot'), ctx);
    try {
      // 1. Clean 100% completed job shows Clear + Reset only (no Retry Failed button)
      ctx.store.setActiveJob(
        {
          id: 700,
          job_uid: 'uid-700',
          status: 'completed',
          total_items: 2,
          completed_items: 2,
          failed_items: 0,
          cancelled_items: 0
        },
        jobItemsById[700].map((it) => ({ ...it }))
      );
      assert.ok(doc.getElementById('wsClearBtn'));
      assert.ok(doc.getElementById('wsResetBtn'));
      assert.equal(doc.getElementById('wsRetryFailedBtn'), null);

      // 2. Partial failed job (1 completed, 1 failed) shows Retry Failed (1) with include_cancelled: false
      ctx.store.setActiveJob(
        {
          id: 701,
          job_uid: 'uid-701',
          status: 'partial_failed',
          total_items: 2,
          completed_items: 1,
          failed_items: 1,
          cancelled_items: 0,
          output_dir: 'C:\\Out'
        },
        jobItemsById[701].map((it) => ({ ...it }))
      );
      const retryBtn1 = doc.getElementById('wsRetryFailedBtn');
      assert.ok(retryBtn1);
      assert.equal(retryBtn1.disabled, false);
      assert.ok(retryBtn1.textContent.includes('Retry Failed (1)'));
      assert.ok(retryBtn1.classList.contains('btn--teal'));
      assert.equal(retryBtn1.classList.contains('btn--primary'), false);

      retryBtn1.click();
      await new Promise((r) => setTimeout(r, 30));
      assert.equal(retryCalls.length, 1);
      assert.equal(retryCalls[0].jobId, 701);
      assert.equal(retryCalls[0].body.include_cancelled, false);
      assert.equal(retryCalls[0].body.auto_start, true);
      assert.equal(ctx.store.getState().activeJob.status, 'running');
      assert.equal(ctx.store.getState().activeItems[0].status, 'completed');
      assert.equal(ctx.store.getState().activeItems[1].status, 'pending');
      assert.equal(ctx.store.getState().activeItems[1].error_message, '');
      assert.ok(doc.getElementById('wsStopBtn'));

      // 3. Stopped job with failed + cancelled items + destructive cleanup requires confirm before retryFailed
      ctx.store.setSettings({
        provider: 'Gemini',
        model: 'gemini-test-vision',
        output_dir: 'C:\\Out',
        move_processed_originals: true
      });
      ctx.store.setActiveJob(
        {
          id: 702,
          job_uid: 'uid-702',
          status: 'stopped',
          total_items: 3,
          completed_items: 1,
          failed_items: 1,
          cancelled_items: 1,
          output_dir: 'C:\\Out'
        },
        jobItemsById[702].map((it) => ({ ...it }))
      );
      const retryBtn2 = doc.getElementById('wsRetryFailedBtn');
      assert.ok(retryBtn2);
      assert.ok(retryBtn2.textContent.includes('Retry Failed (2)'));

      // Cancel destructive confirmation -> retryFailed must NOT fire
      retryBtn2.click();
      await new Promise((r) => setTimeout(r, 10));
      assert.equal(doc.getElementById('modalRoot').hidden, false);
      doc.getElementById('dialogCancelBtn').click();
      await new Promise((r) => setTimeout(r, 20));
      assert.equal(retryCalls.length, 1);

      // Confirm destructive retry -> retryFailed fires with include_cancelled: true
      doc.getElementById('wsRetryFailedBtn').click();
      await new Promise((r) => setTimeout(r, 10));
      doc.getElementById('dialogConfirmBtn').click();
      await new Promise((r) => setTimeout(r, 30));
      assert.equal(retryCalls.length, 2);
      assert.equal(retryCalls[1].jobId, 702);
      assert.equal(retryCalls[1].body.include_cancelled, true);
      assert.equal(retryCalls[1].body.settings_override.move_processed_originals, true);
      assert.equal(ctx.store.getState().activeItems[0].status, 'completed');
      assert.equal(ctx.store.getState().activeItems[1].status, 'pending');
      assert.equal(ctx.store.getState().activeItems[2].status, 'pending');
    } finally {
      unmount();
      ctx.autosave.dispose();
    }
  } finally {
    dom.cleanup();
  }
});

test('Sub-Phase 6.6: IPC path-open failures show warning toasts, CSV inputs/accordions expose a11y attributes, and modals trap & restore focus', async () => {
  const dom = installDomGlobals({
    rjMeta: {
      openPath: async () => false,
      showItemInFolder: async () => false
    }
  });

  try {
    const doc = dom.document;
    const jobItems = [
      {
        id: 801,
        job_id: 80,
        filename: 'mountain.jpg',
        source_path: 'C:\\In\\mountain.jpg',
        output_path: 'C:\\Out\\mountain.jpg',
        media_type: 'image',
        extension: '.jpg',
        status: 'completed',
        exif_status: 'exif_ok',
        title: 'Alpine Peak',
        description: 'Snowy ridge at dawn',
        keywords: ['mountain', 'dawn'],
        adobe_category_id: '10',
        shutterstock_category: 'Nature',
        platform_meta: {
          adobe_releases: '',
          shutterstock_editorial: 'no',
          shutterstock_mature: 'no',
          shutterstock_illustration: 'no',
          country_123rf: 'US',
          vecteezy_license: 'pro',
          depositphotos_nudity: 'no',
          depositphotos_editorial: 'no',
          miricanvas_tier: 'Premium',
          miricanvas_content_type: 'Photo'
        }
      }
    ];
    const ctx = createMockCtx(dom, {
      api: {
        async listJobs() {
          return {
            jobs: [
              {
                id: 80,
                job_uid: 'uid-80',
                status: 'completed',
                output_dir: 'C:\\Out',
                total_items: 1,
                completed_items: 1,
                failed_items: 0,
                skipped_items: 0,
                cancelled_items: 0
              }
            ]
          };
        },
        async listJobItems() {
          return { items: jobItems, total: 1 };
        },
        async getJobExports() {
          return { files: [] };
        },
        async exportJobCsvs() {
          return {
            ok: true,
            output_dir: 'C:\\Out\\output_csv',
            exported_files: { adobe_stock: 'C:\\Out\\output_csv\\adobe_stock_export.csv' },
            failed_platforms: []
          };
        }
      }
    });
    ctx.store.setSettings({
      output_dir: 'C:\\Out',
      csv_export_platforms: ['adobe_stock', 'shutterstock', '123rf', 'vecteezy', 'depositphotos', 'miricanvas']
    });
    ctx.store.patch({
      jobs: [{ id: 80, job_uid: 'uid-80', status: 'completed', output_dir: 'C:\\Out', total_items: 1, completed_items: 1 }]
    });

    // 1. Workspace: aria-expanded sync + openPath false toast + WorkspacePreviewModal focus trap/restore
    const unmountWs = mountWorkspacePage(doc.getElementById('appViewRoot'), ctx);
    try {
      const aiHeader = doc.querySelector('[data-toggle-section="ai"]');
      assert.equal(aiHeader.getAttribute('aria-expanded'), 'true');
      aiHeader.click();
      assert.equal(aiHeader.getAttribute('aria-expanded'), 'false');
      aiHeader.click();
      assert.equal(aiHeader.getAttribute('aria-expanded'), 'true');

      const wsOpenOutBtn = doc.getElementById('wsOpenOutputBtn');
      wsOpenOutBtn.click();
      await new Promise((r) => setTimeout(r, 15));
      assert.ok(doc.getElementById('toastContainer').textContent.includes('Unable to open output folder on disk'));

      // Focus trap + restore on openConfirmDialog
      wsOpenOutBtn.focus();
      const confirmHandle = openConfirmDialog({ title: 'Trap Check', message: 'Check focus cycle' });
      const confirmFirst = doc.getElementById('dialogCloseBtn');
      const confirmLast = doc.getElementById('dialogConfirmBtn');
      assert.equal(doc.activeElement, confirmFirst);
      confirmLast.focus();
      doc.dispatchEvent({ type: 'keydown', key: 'Tab', shiftKey: false, preventDefault: () => {} });
      assert.equal(doc.activeElement, confirmFirst);
      doc.dispatchEvent({ type: 'keydown', key: 'Tab', shiftKey: true, preventDefault: () => {} });
      assert.equal(doc.activeElement, confirmLast);
      confirmHandle.close();
      assert.equal(doc.activeElement, wsOpenOutBtn);

      // Focus trap + restore on Workspace Preview Modal
      ctx.store.setActiveJob(
        { id: 80, job_uid: 'uid-80', status: 'completed', output_dir: 'C:\\Out', total_items: 1, completed_items: 1 },
        jobItems
      );
      const row = doc.querySelector('#wsQueueHost .hud-queue-row');
      row.setAttribute('tabindex', '0');
      row.focus();
      row.dispatchEvent({ type: 'dblclick', bubbles: true });
      assert.equal(doc.getElementById('modalRoot').hidden, false);
      assert.equal(doc.activeElement, doc.getElementById('wsPreviewCloseBtn'));
      doc.getElementById('wsPreviewCloseBtn').click();
      assert.equal(doc.getElementById('modalRoot').hidden, true);
      assert.equal(doc.activeElement, row);
    } finally {
      unmountWs();
    }

    // 2. Results: CSV input aria-labels across platforms + openPath false toasts + ItemDetailModal IPC toasts & focus restore
    ctx.store.patchResults({ selectedJobId: 80, activeTab: 'csv' });
    const unmountRes = mountResultsPage(doc.getElementById('appViewRoot'), ctx);
    try {
      await new Promise((r) => setTimeout(r, 25));
      for (const plat of ['adobe_stock', 'shutterstock', '123rf', 'vecteezy', 'depositphotos', 'miricanvas']) {
        ctx.store.patchResults({ previewPlatform: plat });
        const inputs = doc.querySelectorAll('.csv-cell-input');
        assert.ok(inputs.length >= 2, `Expected inline CSV inputs for ${plat}`);
        for (const inp of inputs) {
          assert.ok(
            String(inp.getAttribute('aria-label') || '').includes('mountain.jpg'),
            `Expected aria-label naming filename on ${plat} input`
          );
        }
      }

      doc.getElementById('resOpenOutBtn').click();
      await new Promise((r) => setTimeout(r, 15));
      assert.ok(doc.getElementById('toastContainer').textContent.includes('Unable to open output folder on disk'));

      doc.getElementById('resExportCsvBtn').click();
      await new Promise((r) => setTimeout(r, 20));
      doc.getElementById('dialogOpenOutputBtn')?.click();
      await new Promise((r) => setTimeout(r, 15));
      assert.ok(doc.getElementById('toastContainer').textContent.includes('Unable to open export folder on disk'));

      const editTrigger = doc.querySelector('[data-csv-open-modal="801"]');
      editTrigger.focus();
      const modalHandle = openItemDetailModal({
        item: jobItems[0],
        settings: ctx.store.getState().settings,
        api: ctx.api,
        thumbnailLoader: ctx.thumbnailLoader
      });
      assert.equal(doc.getElementById('modalRoot').hidden, false);
      doc.getElementById('modalOpenFileBtn').click();
      doc.getElementById('modalRevealFileBtn').click();
      await new Promise((r) => setTimeout(r, 15));
      const toastText = doc.getElementById('toastContainer').textContent;
      assert.ok(toastText.includes('Unable to open file on disk'));
      assert.ok(toastText.includes('Unable to reveal file on disk'));
      await modalHandle.close();
      assert.equal(doc.getElementById('modalRoot').hidden, true);
      assert.equal(doc.activeElement, editTrigger);
    } finally {
      unmountRes();
      ctx.autosave.dispose();
    }
  } finally {
    dom.cleanup();
  }
});

test('Sub-Phase 6.7: Results truncation notice, destructive confirm Dont-show-again, and Settings Maintenance & Reset flows', async () => {
  const dom = installDomGlobals();
  const doc = dom.document;
  try {
    // 1. Results truncation notice displays when total > items.length and hides otherwise
    const resItems = [
      { id: 1, job_id: 90, filename: 'a.jpg', extension: '.jpg', media_type: 'image', status: 'completed', title: 'Alpha', keywords: ['sky'] },
      { id: 2, job_id: 90, filename: 'b.jpg', extension: '.jpg', media_type: 'image', status: 'completed', title: 'Beta', keywords: ['tree'] }
    ];
    let currentTotal = 5120;
    const resCtx = createMockCtx(dom, {
      api: {
        async listJobs() {
          return { jobs: [{ id: 90, job_uid: 'uid-90', status: 'completed', output_dir: 'C:\\Out', total_items: currentTotal, completed_items: currentTotal }] };
        },
        async listJobItems() {
          return { items: resItems, total: currentTotal };
        },
        async getJobExports() {
          return { files: [] };
        }
      }
    });
    resCtx.store.patch({ jobs: [{ id: 90, job_uid: 'uid-90', status: 'completed', output_dir: 'C:\\Out', total_items: currentTotal }] });
    resCtx.store.patchResults({ selectedJobId: 90, activeTab: 'gallery' });

    const unmountRes = mountResultsPage(doc.getElementById('appViewRoot'), resCtx);
    try {
      await new Promise((r) => setTimeout(r, 20));
      const notice = doc.getElementById('resTruncationNotice');
      assert.equal(notice.hidden, false);
      assert.ok(notice.textContent.includes('2') && notice.textContent.includes('5,120'));

      currentTotal = 2;
      resCtx.store.patchResults({ total: 2 });
      assert.equal(notice.hidden, true);
    } finally {
      unmountRes();
      resCtx.autosave.dispose();
    }

    // 2. Destructive confirm "Don't show this dialog again" checkbox & persistence
    const wsStartPayloads = [];
    const wsCtx = createMockCtx(dom, {
      api: {
        async inspectSources() {
          return {
            files: [{ path: 'C:\\In\\shot.jpg', filename: 'shot.jpg', extension: '.jpg', media_type: 'image', size_bytes: 1234 }],
            inventory: { total_files: 1 },
            errors: [],
            warnings: []
          };
        },
        async createJob(body) {
          wsStartPayloads.push(body);
          return {
            job: { id: 91, job_uid: 'uid-91', status: 'pending', output_dir: 'C:\\Out', total_items: 1 },
            items: [{ id: 911, job_id: 91, filename: 'shot.jpg', source_path: 'C:\\In\\shot.jpg', status: 'pending' }]
          };
        }
      }
    });
    wsCtx.store.setSettings({
      output_dir: 'C:\\Out',
      provider: 'Gemini',
      model: 'gemini-vision',
      api_keys_by_provider: { Gemini: ['AIzaTestKey1234567890'] },
      move_processed_originals: false,
      skip_move_originals_confirm: false
    });
    wsCtx.store.patchWorkspace({
      sourcePaths: ['C:\\In\\shot.jpg'],
      stagedFiles: [{ path: 'C:\\In\\shot.jpg', filename: 'shot.jpg', extension: '.jpg', media_type: 'image', size_bytes: 1234, status: 'ready' }]
    });

    const unmountWs = mountWorkspacePage(doc.getElementById('appViewRoot'), wsCtx);
    try {
      const moveSwitch = doc.getElementById('wsMoveOriginalsSwitch');
      const moveWarn = doc.getElementById('wsMoveOriginalsWarning');

      // Cancel with checkbox checked must NOT persist skip_move_originals_confirm or enable toggle
      moveSwitch.click();
      const cb1 = doc.getElementById('dialogDontShowAgainCheckbox');
      assert.ok(cb1);
      cb1.checked = true;
      doc.getElementById('dialogCancelBtn').click();
      await wsCtx.autosave.flush();
      assert.equal(wsCtx.store.getState().settings.skip_move_originals_confirm, false);
      assert.equal(wsCtx.store.getState().settings.move_processed_originals, false);

      // Confirm with checkbox checked persists skip_move_originals_confirm: true and keeps warning visible
      moveSwitch.click();
      doc.getElementById('dialogDontShowAgainCheckbox').checked = true;
      doc.getElementById('dialogConfirmBtn').click();
      await wsCtx.autosave.flush();
      assert.equal(wsCtx.store.getState().settings.move_processed_originals, true);
      assert.equal(wsCtx.store.getState().settings.skip_move_originals_confirm, true);
      assert.equal(moveWarn.hidden, false);

      // Subsequent Start skips popup completely while keeping move_processed_originals: true
      doc.getElementById('wsStartBtn').click();
      await new Promise((r) => setTimeout(r, 20));
      assert.equal(doc.getElementById('modalRoot').hidden, true);
      assert.equal(wsStartPayloads.length, 1);
      assert.equal(wsStartPayloads[0].settings_override.move_processed_originals, true);
    } finally {
      unmountWs();
      wsCtx.autosave.dispose();
    }

    // 3. Settings Maintenance & Reset card order, Reset Settings, and Factory Reset
    const storageMap = new Map([['rjam.ui.session.v1', '{"workspace":{"viewMode":"grid"}}']]);
    const mockStorage = {
      getItem: (k) => storageMap.get(k) ?? null,
      setItem: (k, v) => storageMap.set(k, String(v)),
      removeItem: (k) => storageMap.delete(k)
    };
    const storeWithStorage = new AppStore({ storage: mockStorage });
    storeWithStorage.setSettings({
      provider: 'OpenAI',
      vision_max_edge_px: 1536,
      skip_move_originals_confirm: true
    });
    storeWithStorage.patch({
      jobs: [{ id: 5, status: 'completed' }],
      activeJob: { id: 5, status: 'completed' }
    });

    let resetSettingsCalled = 0;
    let factoryResetCalled = 0;
    let thumbCacheCleared = 0;
    let saveCalls = 0;
    const setAutosave = new SettingsAutosave({
      api: {
        saveSettings: async () => {
          saveCalls += 1;
          return { settings: storeWithStorage.getState().settings };
        }
      },
      store: storeWithStorage,
      delayMs: 30
    });
    const setCtx = {
      store: storeWithStorage,
      autosave: setAutosave,
      thumbnailLoader: {
        clear() {
          thumbCacheCleared += 1;
        }
      },
      api: {
        async getDependencies() {
          return { exiftool: { installed: false }, ghostscript: { installed: false }, ffmpeg: { installed: false } };
        },
        async getDownloadStatus() {
          return { exiftool: { status: 'idle' }, ghostscript: { status: 'idle' }, ffmpeg: { status: 'idle' } };
        },
        async getProviders() {
          return { providers: [{ name: 'Gemini', has_saved_keys: false }] };
        },
        async resetSettings() {
          resetSettingsCalled += 1;
          return {
            status: 'ok',
            settings: { provider: 'Gemini', vision_max_edge_px: 1024, skip_move_originals_confirm: false }
          };
        },
        async factoryReset() {
          factoryResetCalled += 1;
          return {
            status: 'ok',
            settings: { provider: 'Gemini', vision_max_edge_px: 1024, skip_move_originals_confirm: false },
            dependencies: { exiftool: { installed: false }, ghostscript: { installed: false }, ffmpeg: { installed: false } },
            downloads: { exiftool: { status: 'idle' }, ghostscript: { status: 'idle' }, ffmpeg: { status: 'idle' } }
          };
        }
      }
    };

    const unmountSet = mountSettingsPage(doc.getElementById('appViewRoot'), setCtx);
    try {
      assert.ok(doc.body.textContent.includes('%LOCALAPPDATA%\\.rjautometadata\\tools\\'));
      const maintIds = doc
        .querySelectorAll('.rc-settings-section')[2]
        .querySelectorAll('.rc-settings-panel button')
        .map((b) => b.id);
      assert.deepEqual(maintIds, ['setOpenLogsBtn', 'setResetSettingsBtn', 'setFactoryResetBtn']);

      // Queue an autosave edit and immediately trigger Reset Settings -> cancels pending save
      void setAutosave.queuePatch({ vision_max_edge_px: 2048 });
      doc.getElementById('setResetSettingsBtn').click();
      assert.equal(doc.getElementById('modalRoot').hidden, false);
      doc.getElementById('dialogConfirmBtn').click();
      await new Promise((r) => setTimeout(r, 40));

      assert.equal(resetSettingsCalled, 1);
      assert.equal(saveCalls, 0);
      assert.equal(storageMap.has('rjam.ui.session.v1'), false);
      assert.equal(storeWithStorage.getState().settings.provider, 'Gemini');
      assert.equal(storeWithStorage.getState().settings.skip_move_originals_confirm, false);
      assert.equal(storeWithStorage.getState().jobs.length, 1);

      // Factory Reset clears jobs, activeJob, storage, thumbnail cache, and refreshes dependencies
      storageMap.set('rjam.ui.session.v1', '{"workspace":{"viewMode":"grid"}}');
      doc.getElementById('setFactoryResetBtn').click();
      assert.equal(doc.getElementById('modalRoot').hidden, false);
      doc.getElementById('dialogConfirmBtn').click();
      await new Promise((r) => setTimeout(r, 30));

      assert.equal(factoryResetCalled, 1);
      assert.equal(thumbCacheCleared, 1);
      assert.equal(storageMap.has('rjam.ui.session.v1'), false);
      assert.deepEqual(storeWithStorage.getState().jobs, []);
      assert.equal(storeWithStorage.getState().activeJob, null);
    } finally {
      unmountSet();
      setAutosave.dispose();
    }
  } finally {
    dom.cleanup();
  }
});

test('Sub-Phase 6.9 carryover: openConfirmDialog locks close/cancel controls during async submit and re-enables on error', async () => {
  const dom = installDomGlobals();
  try {
    const doc = dom.document;
    const modalRoot = doc.getElementById('modalRoot');

    // 1. Failing async onConfirm keeps dialog open, blocks close/Escape/backdrop mid-flight, and re-enables on rejection
    let rejectConfirm;
    let cancelCount = 0;
    const dlgReject = openConfirmDialog({
      title: 'Async Confirm Fail',
      message: 'Proceed?',
      dontShowAgainLabel: 'Do not ask again',
      onConfirm: () =>
        new Promise((_, reject) => {
          rejectConfirm = reject;
        }),
      onCancel: () => {
        cancelCount += 1;
      }
    });

    const confirmBtn = doc.getElementById('dialogConfirmBtn');
    const cancelBtn = doc.getElementById('dialogCancelBtn');
    const closeBtn = doc.getElementById('dialogCloseBtn');
    const dontShowCb = doc.getElementById('dialogDontShowAgainCheckbox');

    confirmBtn.click();
    assert.equal(confirmBtn.disabled, true);
    assert.equal(cancelBtn.disabled, true);
    assert.equal(closeBtn.disabled, true);
    assert.equal(dontShowCb.disabled, true);

    // Mid-flight cancel/close attempts must be ignored
    doc.dispatchEvent({ type: 'keydown', key: 'Escape' });
    modalRoot.dispatchEvent({ type: 'click', target: modalRoot });
    cancelBtn.click();
    closeBtn.click();
    dlgReject.close();
    assert.equal(modalRoot.hidden, false);
    assert.equal(cancelCount, 0);

    rejectConfirm(new Error('network fail'));
    await new Promise((r) => setTimeout(r, 15));

    assert.equal(modalRoot.hidden, false);
    assert.equal(confirmBtn.disabled, false);
    assert.equal(cancelBtn.disabled, false);
    assert.equal(closeBtn.disabled, false);
    assert.equal(dontShowCb.disabled, false);
    assert.equal(cancelCount, 0);

    // After rejection settles, user can cancel normally
    cancelBtn.click();
    assert.equal(modalRoot.hidden, true);
    assert.equal(cancelCount, 1);

    // 2. Resolving async onConfirm closes cleanly without firing onCancel
    let resolveConfirm;
    let resolvedCancelCount = 0;
    let receivedDontShow = null;
    openConfirmDialog({
      title: 'Async Confirm Success',
      message: 'Proceed?',
      dontShowAgainLabel: 'Skip next time',
      onConfirm: (dontShow) => {
        receivedDontShow = dontShow;
        return new Promise((resolve) => {
          resolveConfirm = resolve;
        });
      },
      onCancel: () => {
        resolvedCancelCount += 1;
      }
    });

    doc.getElementById('dialogDontShowAgainCheckbox').checked = true;
    doc.getElementById('dialogConfirmBtn').click();
    doc.dispatchEvent({ type: 'keydown', key: 'Escape' });
    assert.equal(modalRoot.hidden, false);
    assert.equal(resolvedCancelCount, 0);

    resolveConfirm();
    await new Promise((r) => setTimeout(r, 15));

    assert.equal(receivedDontShow, true);
    assert.equal(modalRoot.hidden, true);
    assert.equal(resolvedCancelCount, 0);
  } finally {
    dom.cleanup();
  }
});

test('Workspace consolidates multiple missing external tool warnings into one clean banner with hidden empty state', () => {
  const dom = installDomGlobals();
  try {
    const doc = dom.document;
    const ctx = createMockCtx(dom);
    const unmount = mountWorkspacePage(doc.getElementById('appViewRoot'), ctx);

    const host = doc.getElementById('wsPreflightBannerHost');
    assert.ok(host);
    assert.equal(host.hidden, true);

    ctx.store.patchWorkspace({
      inspection: {
        errors: [],
        warnings: [
          'ExifTool is not installed; install it in Settings -> External CLI Dependencies or disable embedding.',
          'Ghostscript is required to rasterize .eps/.ai vector files; download it in Settings -> External CLI Dependencies.',
          'FFmpeg is not installed for video frame extraction; download it in Settings -> External CLI Dependencies.',
          'Input and output directories are the same; copied outputs will use collision suffixes (1) to preserve originals.'
        ]
      }
    });

    assert.equal(host.hidden, false);
    const warnings = host.querySelectorAll('.banner--warning');
    assert.equal(warnings.length, 2);
    const toolsBtns = host.querySelectorAll('.ws-open-settings-tools');
    assert.equal(toolsBtns.length, 1);

    const toolTitle = warnings[0].querySelector('.ws-banner-title')?.textContent || '';
    const toolDesc = warnings[0].querySelector('.ws-banner-desc')?.textContent || '';
    assert.equal(toolTitle, 'Missing external tools: ExifTool, Ghostscript, FFmpeg');
    assert.equal(
      toolDesc,
      'Required for EXIF embedding, .eps/.ai vectors, and video frames. Install in Settings -> External CLI Dependencies.'
    );
    assert.ok(
      warnings[1].textContent.includes('Input and output directories are the same')
    );

    toolsBtns[0].click();
    assert.deepEqual(ctx.navCalls, ['settings']);

    ctx.store.patchWorkspace({ inspection: { errors: [], warnings: [] } });
    assert.equal(host.hidden, true);
    assert.equal(host.innerHTML, '');

    unmount();
    ctx.autosave.dispose();
  } finally {
    dom.cleanup();
  }
});

test('Sub-Phase 7.3: Workspace #wsApiKeysInput stays password-style editable while masked without bullet corruption or clipboard copy', async () => {
  const dom = installDomGlobals();
  try {
    const doc = dom.document;
    const ctx = createMockCtx(dom, {
      api: {
        async revealProviderKeys(provider) {
          if (provider === 'Aivene') {
            return {
              provider,
              api_keys: ['av-alpha-key-111111111111', 'av-bravo-key-222222222222'],
              count: 2
            };
          }
          return { provider, api_keys: [], count: 0 };
        }
      }
    });
    ctx.store.patch({
      providers: [
        { id: 'aivene', name: 'Aivene', base_url: 'https://api.aivene.com/v1', is_custom: false }
      ],
      settings: {
        ...ctx.store.getState().settings,
        provider: 'Aivene',
        api_keys_by_provider: {
          Aivene: ['av-a...1111', 'av-b...2222']
        },
        api_key_lengths_by_provider: {
          Aivene: [25, 25]
        }
      }
    });

    const unmount = mountWorkspacePage(doc.getElementById('appViewRoot'), ctx);
    const keysInput = doc.getElementById('wsApiKeysInput');
    await new Promise((r) => setTimeout(r, 25));

    // Hydrated with real keys while visually masked via -webkit-text-security: disc (not readOnly)
    assert.equal(keysInput.readOnly, false);
    assert.equal(keysInput.style.webkitTextSecurity, 'disc');
    assert.equal(keysInput.classList.contains('is-keys-masked'), true);
    assert.equal(keysInput.value, 'av-alpha-key-111111111111\nav-bravo-key-222222222222');

    // Clipboard copy/cut blocked while masked like standard <input type="password">
    let copyPrevented = false;
    keysInput.dispatchEvent({
      type: 'copy',
      bubbles: true,
      preventDefault() {
        copyPrevented = true;
      }
    });
    assert.equal(copyPrevented, true);

    // Backspace 1 char on line 1 while STILL masked edits the real key cleanly without bullets
    keysInput.value = 'av-alpha-key-11111111111\nav-bravo-key-222222222222';
    keysInput.dispatchEvent({ type: 'input', bubbles: true });
    await ctx.autosave.flush();
    assert.deepEqual(
      ctx.savedPatches[ctx.savedPatches.length - 1]?.api_keys_by_provider?.Aivene,
      ['av-alpha-key-11111111111', 'av-bravo-key-222222222222']
    );

    // Deleting line 1 while STILL masked preserves key 2 accurately (zero positional mis-deletion)
    keysInput.value = 'av-bravo-key-222222222222';
    keysInput.dispatchEvent({ type: 'input', bubbles: true });
    await ctx.autosave.flush();
    assert.deepEqual(
      ctx.savedPatches[ctx.savedPatches.length - 1]?.api_keys_by_provider?.Aivene,
      ['av-bravo-key-222222222222']
    );
    assert.equal(doc.getElementById('wsApiKeysLabel').textContent, 'API Keys (1)');

    // Pasting partial bullet fragment does not overwrite stored key
    const saveCountBeforeBadPaste = ctx.savedPatches.length;
    keysInput.value = '\u2022\u2022\u2022\u2022X';
    keysInput.dispatchEvent({ type: 'input', bubbles: true });
    await ctx.autosave.flush();
    assert.equal(ctx.savedPatches.length, saveCountBeforeBadPaste);

    // Eye toggle allows copying once revealed
    doc.getElementById('wsToggleKeysMaskBtn').click();
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(keysInput.style.webkitTextSecurity, 'none');
    let revealedCopyPrevented = false;
    keysInput.dispatchEvent({
      type: 'copy',
      bubbles: true,
      preventDefault() {
        revealedCopyPrevented = true;
      }
    });
    assert.equal(revealedCopyPrevented, false);

    unmount();
    ctx.autosave.dispose();
  } finally {
    dom.cleanup();
  }
});

test('Sub-Phase 7.5: Logs renders older job history cleanly even after 500+ newer live logs', async () => {
  const dom = installDomGlobals();
  try {
    const doc = dom.document;
    const ctx = createMockCtx(dom, {
      api: {
        getLogs: async ({ job_id }) => {
          if (Number(job_id) === 10) {
            return {
              logs: [
                { id: 1, db_job_id: 10, job_id: 'uid-10', level: 'INFO', timestamp: '2026-12-01T09:00:00Z', message: 'Legacy job 10 entry A' },
                { id: 2, db_job_id: 10, job_id: 'uid-10', level: 'SUCCESS', timestamp: '2026-12-01T09:00:05Z', message: 'Legacy job 10 entry B' }
              ],
              total: 2,
              source: 'sqlite'
            };
          }
          return { logs: [], total: 0, source: 'sqlite' };
        }
      }
    });
    const { store } = ctx;
    store.patch({
      jobs: [
        { id: 10, job_uid: 'uid-10', status: 'completed', output_dir: 'C:\\Out\\Older', total_items: 2, completed_items: 2 },
        { id: 20, job_uid: 'uid-20', status: 'running', output_dir: 'C:\\Out\\Newer', total_items: 200, completed_items: 150 }
      ]
    });
    for (let i = 1; i <= 510; i += 1) {
      store.applyWsEvent({
        type: 'log',
        db_job_id: 20,
        job_id: 'uid-20',
        level: 'INFO',
        timestamp: `2026-12-07T10:${String(Math.floor(i / 60)).padStart(2, '0')}:${String(i % 60).padStart(2, '0')}Z`,
        message: `Newer job line ${i}`
      });
    }
    assert.equal(store.getState().logs.length, 500);

    const unmount = mountLogsPage(doc.getElementById('appViewRoot'), ctx);
    await new Promise((r) => setTimeout(r, 25));

    // Switch Logs selector to older job #10
    doc.querySelector('#logsJobSelectHost [data-value="10"]').click();
    await new Promise((r) => setTimeout(r, 25));
    assert.equal(doc.querySelectorAll('.log-line').length, 2);
    assert.ok(doc.getElementById('logsViewport').textContent.includes('Legacy job 10 entry A'));
    assert.ok(doc.getElementById('logsViewport').textContent.includes('Legacy job 10 entry B'));

    // More live logs arriving for Job #20 must not evict Job #10's rendered logs
    for (let i = 511; i <= 525; i += 1) {
      store.applyWsEvent({
        type: 'log',
        db_job_id: 20,
        job_id: 'uid-20',
        level: 'INFO',
        timestamp: `2026-12-07T11:00:${String(i - 510).padStart(2, '0')}Z`,
        message: `Newer job line ${i}`
      });
    }
    assert.equal(doc.querySelectorAll('.log-line').length, 2);
    assert.ok(doc.getElementById('logsViewport').textContent.includes('Legacy job 10 entry B'));

    unmount();
    ctx.autosave.dispose();
  } finally {
    dom.cleanup();
  }
});

test('Sub-Phase 7.5: Single and Bulk Metadata Editor modals protect unsaved edits on autosave failure, close, and mode switch', async () => {
  const dom = installDomGlobals();
  try {
    const doc = dom.document;
    const modalRoot = doc.getElementById('modalRoot');

    // 1. Single Edit keeps modal open when flushAutosave rejects, then closes on Retry & Close or Discard & Close
    let shouldFailPatch = true;
    let patchAttempts = 0;
    const singleItem = {
      id: 7501,
      job_id: 75,
      filename: 'sunset.jpg',
      extension: '.jpg',
      output_path: 'C:\\Out\\sunset.jpg',
      media_type: 'image',
      status: 'completed',
      exif_status: 'exif_ok',
      title: 'Original Sunset',
      description: 'Original Description',
      keywords: ['sunset', 'sky'],
      adobe_category_id: '11',
      shutterstock_category: 'Nature',
      platform_meta: {}
    };
    const singleApi = {
      patchAsset: async (_id, body) => {
        patchAttempts += 1;
        if (shouldFailPatch) {
          throw new Error('Bridge offline');
        }
        return { ...singleItem, ...body };
      }
    };

    openItemDetailModal({ item: singleItem, settings: {}, api: singleApi });
    const singleTitle = doc.getElementById('modalTitleInput');
    singleTitle.value = 'Edited Sunset Title';
    singleTitle.dispatchEvent({ type: 'input', bubbles: true });

    // Close button, Escape, and backdrop click must all keep modal open while save fails
    doc.getElementById('modalCloseBtn').click();
    await new Promise((r) => setTimeout(r, 25));
    assert.equal(modalRoot.hidden, false);
    assert.equal(doc.getElementById('modalTitleInput').value, 'Edited Sunset Title');
    assert.equal(doc.getElementById('modalUnsavedGuardHost').hidden, false);
    assert.ok(patchAttempts >= 1);

    doc.dispatchEvent({ type: 'keydown', key: 'Escape', defaultPrevented: false });
    await new Promise((r) => setTimeout(r, 25));
    assert.equal(modalRoot.hidden, false);

    modalRoot.dispatchEvent({ type: 'click', target: modalRoot });
    await new Promise((r) => setTimeout(r, 25));
    assert.equal(modalRoot.hidden, false);

    // Retry & Close once bridge recovers saves cleanly and closes modal
    shouldFailPatch = false;
    doc.getElementById('modalRetrySaveCloseBtn').click();
    await new Promise((r) => setTimeout(r, 25));
    assert.equal(modalRoot.hidden, true);

    // Discard & Close escapes when bridge stays offline
    shouldFailPatch = true;
    openItemDetailModal({ item: singleItem, settings: {}, api: singleApi });
    const singleTitle2 = doc.getElementById('modalTitleInput');
    singleTitle2.value = 'Unsaved Offline Edit';
    singleTitle2.dispatchEvent({ type: 'input', bubbles: true });
    doc.getElementById('modalCloseBtn').click();
    await new Promise((r) => setTimeout(r, 25));
    assert.equal(modalRoot.hidden, false);
    doc.getElementById('modalDiscardCloseBtn').click();
    assert.equal(modalRoot.hidden, true);

    // 2. Bulk Edit prompts before closing on dirty Escape / backdrop / Close / Cancel, and guards Chips <-> Raw CSV switches
    const bulkItems = [
      { ...singleItem, id: 7511, filename: 'a.jpg', keywords: ['shared', 'only_a'] },
      { ...singleItem, id: 7512, filename: 'b.jpg', keywords: ['shared', 'only_b'] }
    ];
    let bulkPatches = 0;
    const bulkApi = {
      bulkPatchAssets: async () => {
        bulkPatches += 1;
        return { updated_count: 2, items: bulkItems };
      }
    };

    // Clean Bulk modal closes immediately without prompt
    openBulkItemDetailModal({ items: bulkItems, settings: {}, api: bulkApi });
    doc.dispatchEvent({ type: 'keydown', key: 'Escape', defaultPrevented: false });
    assert.equal(modalRoot.hidden, true);

    // Dirty Bulk modal guards Chips -> Raw CSV switch with unsaved chip edits
    openBulkItemDetailModal({ items: bulkItems, settings: {}, api: bulkApi });
    const bulkTitle = doc.getElementById('bulkModalTitleInput');
    bulkTitle.value = 'Updated Bulk Title';
    bulkTitle.dispatchEvent({ type: 'input', bubbles: true });

    const bulkChipIn = doc.getElementById('bulkModalKwChipInput');
    bulkChipIn.value = 'new_tag';
    bulkChipIn.dispatchEvent({ type: 'keydown', key: 'Enter', preventDefault() {} });

    // Attempt switch to Raw CSV -> stays on Chips and displays inline kw-switch prompt
    doc.querySelector('#bulkModalKwModeHost [data-value="raw"]').click();
    assert.equal(doc.getElementById('bulkModalKwChipsMode').hidden, false);
    assert.equal(doc.getElementById('bulkModalKwRawMode').hidden, true);
    assert.equal(doc.getElementById('bulkModalConfirmHost').hidden, false);
    assert.equal(doc.getElementById('bulkModalConfirmHost').getAttribute('data-confirm-kind'), 'kw-switch');

    // Keep Chips Edits dismisses prompt and keeps added chip intact
    doc.getElementById('bulkModalConfirmCancelBtn').click();
    assert.equal(doc.getElementById('bulkModalConfirmHost').hidden, true);
    assert.ok(doc.getElementById('bulkKwAllChips').textContent.includes('new_tag'));

    // Switching again and clicking Discard & Switch clears Chips edits, switches to Raw CSV, and preserves dirty Title
    doc.querySelector('#bulkModalKwModeHost [data-value="raw"]').click();
    doc.getElementById('bulkModalConfirmProceedBtn').click();
    assert.equal(doc.getElementById('bulkModalKwChipsMode').hidden, true);
    assert.equal(doc.getElementById('bulkModalKwRawMode').hidden, false);
    assert.equal(doc.getElementById('bulkModalTitleInput').value, 'Updated Bulk Title');

    // Dirty Raw CSV -> Chips switch also prompts and preserves edits on cancel
    const bulkRawIn = doc.getElementById('bulkModalKwRawInput');
    bulkRawIn.value = 'replacement_one, replacement_two';
    bulkRawIn.dispatchEvent({ type: 'input', bubbles: true });

    doc.querySelector('#bulkModalKwModeHost [data-value="chips"]').click();
    assert.equal(doc.getElementById('bulkModalKwRawMode').hidden, false);
    assert.equal(doc.getElementById('bulkModalConfirmHost').getAttribute('data-confirm-kind'), 'kw-switch');
    doc.getElementById('bulkModalConfirmCancelBtn').click();
    assert.equal(doc.getElementById('bulkModalKwRawInput').value, 'replacement_one, replacement_two');

    // Dirty close via Escape, backdrop click, Close button, and Cancel button all prompt without discarding
    doc.dispatchEvent({ type: 'keydown', key: 'Escape', defaultPrevented: false });
    assert.equal(modalRoot.hidden, false);
    assert.equal(doc.getElementById('bulkModalConfirmHost').getAttribute('data-confirm-kind'), 'close');
    // Second Escape dismisses inline confirm prompt safely rather than discarding edits
    doc.dispatchEvent({ type: 'keydown', key: 'Escape', defaultPrevented: false });
    assert.equal(modalRoot.hidden, false);
    assert.equal(doc.getElementById('bulkModalConfirmHost').hidden, true);

    modalRoot.dispatchEvent({ type: 'click', target: modalRoot });
    assert.equal(modalRoot.hidden, false);
    assert.equal(doc.getElementById('bulkModalConfirmHost').getAttribute('data-confirm-kind'), 'close');
    doc.getElementById('bulkModalConfirmCancelBtn').click();

    doc.getElementById('bulkModalCloseBtn').click();
    assert.equal(modalRoot.hidden, false);
    assert.equal(doc.getElementById('bulkModalConfirmHost').getAttribute('data-confirm-kind'), 'close');
    doc.getElementById('bulkModalConfirmCancelBtn').click();

    doc.getElementById('bulkModalCancelBtn').click();
    assert.equal(modalRoot.hidden, false);
    assert.equal(doc.getElementById('bulkModalConfirmHost').getAttribute('data-confirm-kind'), 'close');

    // Confirming Discard Changes closes Bulk modal without calling bulkPatchAssets
    doc.getElementById('bulkModalConfirmProceedBtn').click();
    assert.equal(modalRoot.hidden, true);
    assert.equal(bulkPatches, 0);
  } finally {
    dom.cleanup();
  }
});

test('Sub-Phase 8.4: Workspace distinguishes key_reset / decrypt failure vs safeStorage unavailable and locks Inspector while job active', async () => {
  const dom = installDomGlobals();
  const doc = dom.document;
  try {
    // 1. Locked API key state distinguishes safeStorage unavailable vs key_reset vs decrypt_failures
    const keyCtx = createMockCtx(dom, {
      api: {
        revealProviderKeys: async () => ({ provider: 'Gemini', api_keys: [], count: 0 })
      }
    });
    keyCtx.store.patch({
      safeStorageStatus: { available: false, key_reset: false, decrypt_failures: 0 }
    });
    keyCtx.store.setSettings({
      output_dir: 'C:\\Out',
      provider: 'Gemini',
      api_keys_by_provider: { Gemini: ['AIza...1111', 'AIza...2222'] }
    });

    const unmountKeys = mountWorkspacePage(doc.getElementById('appViewRoot'), keyCtx);
    try {
      await new Promise((r) => setTimeout(r, 25));
      const keysLabel = doc.getElementById('wsApiKeysLabel');
      const keysInput = doc.getElementById('wsApiKeysInput');
      assert.equal(keysLabel.textContent, 'API Keys (0 \u00b7 2 locked)');
      assert.ok(keysInput.placeholder.includes('safeStorage unavailable'));

      keyCtx.store.patch({
        safeStorageStatus: { available: true, key_reset: true, decrypt_failures: 1 }
      });
      assert.equal(keysLabel.textContent, 'API Keys (0 \u00b7 2 unreadable)');
      assert.ok(keysInput.placeholder.includes('encryption key rotated'));

      keyCtx.store.patch({
        safeStorageStatus: { available: true, key_reset: false, decrypt_failures: 2 }
      });
      assert.equal(keysLabel.textContent, 'API Keys (0 \u00b7 2 unreadable)');
      assert.ok(keysInput.placeholder.includes('could not be decrypted'));
    } finally {
      unmountKeys();
      keyCtx.autosave.dispose();
    }

    // 2. Active-job Inspector locking flushes autosave before Start and preserves !isCustom on unlock
    const eventOrder = [];
    const ctx = createMockCtx(dom, {
      api: {
        saveSettings: async (payload) => {
          eventOrder.push({ type: 'saveSettings', payload });
          return { settings: { ...ctx.store.getState().settings, ...payload } };
        },
        createJob: async (payload) => {
          eventOrder.push({ type: 'createJob', payload });
          return {
            job: {
              id: 840,
              job_uid: 'uid-840',
              status: 'running',
              total_items: 1,
              completed_items: 0,
              output_dir: payload.output_dir
            },
            items: [
              { id: 8401, job_id: 840, filename: 'shot.jpg', source_path: 'C:\\In\\shot.jpg', status: 'running' }
            ]
          };
        }
      }
    });
    ctx.store.setSettings({
      output_dir: 'C:\\Out',
      provider: 'Gemini',
      model: 'gemini-vision',
      priority: 'Balanced',
      api_keys_by_provider: { Gemini: ['AIzaValidKey840123456'] },
      models_by_provider: { Gemini: ['gemini-vision'] },
      selected_model_by_provider: { Gemini: 'gemini-vision' },
      move_processed_originals: false
    });
    ctx.store.patchWorkspace({
      sourcePaths: ['C:\\In\\shot.jpg'],
      stagedFiles: [
        { path: 'C:\\In\\shot.jpg', source_path: 'C:\\In\\shot.jpg', filename: 'shot.jpg', extension: '.jpg', media_type: 'image', status: 'ready' }
      ]
    });

    const unmount = mountWorkspacePage(doc.getElementById('appViewRoot'), ctx);
    try {
      await new Promise((r) => setTimeout(r, 20));
      assert.equal(doc.getElementById('wsCustomUrlInput').disabled, true, '!isCustomProvider disabled initially');
      assert.equal(doc.querySelector('#wsTitleMinStepper input').disabled, true, '!isCustomPriority disabled initially');

      // Queue pending autosave edit then click Start immediately
      const injectEl = doc.getElementById('wsInjectKwInput');
      injectEl.value = 'editorial tag';
      injectEl.dispatchEvent({ type: 'input', bubbles: true });

      doc.getElementById('wsStartBtn').click();
      await new Promise((r) => setTimeout(r, 35));

      const saveIdx = eventOrder.findIndex((e) => e.type === 'saveSettings');
      const createIdx = eventOrder.findIndex((e) => e.type === 'createJob');
      assert.ok(saveIdx >= 0 && createIdx > saveIdx, 'autosave flushes before createJob');

      // Inspector controls locked while job is running, except read-only Open Output
      assert.equal(doc.getElementById('wsOutputDirInput').disabled, true);
      assert.equal(doc.getElementById('wsBrowseOutputBtn').disabled, true);
      assert.equal(doc.getElementById('wsOpenOutputBtn').disabled, false);
      assert.equal(doc.querySelector('#wsProviderSelectHost .custom-select-trigger').disabled, true);
      assert.equal(doc.getElementById('wsCustomUrlInput').disabled, true);
      assert.equal(doc.getElementById('wsApiKeysInput').disabled, true);
      assert.equal(doc.getElementById('wsImportKeysBtn').disabled, true);
      assert.equal(doc.getElementById('wsClearKeysBtn').disabled, true);
      assert.equal(doc.getElementById('wsVerifyKeysBtn').disabled, true);
      assert.equal(doc.querySelector('#wsModelSelectHost .custom-select-trigger').disabled, true);
      assert.equal(doc.getElementById('wsModelFilterToggleBtn').disabled, true);
      assert.equal(doc.getElementById('wsFetchModelsBtn').disabled, true);
      assert.equal(doc.querySelector('#wsPrioritySegmented .segmented-option').disabled, true);
      assert.equal(doc.querySelector('#wsTitleMinStepper input').disabled, true);
      assert.equal(doc.querySelector('#wsKeywordCountStepper input').disabled, true);
      assert.equal(doc.getElementById('wsInjectKwInput').disabled, true);
      assert.equal(doc.getElementById('wsCustomInstrInput').disabled, true);
      assert.equal(doc.querySelector('#wsWorkersStepper input').disabled, true);
      assert.equal(doc.querySelector('#wsDelayStepper input').disabled, true);
      assert.equal(doc.getElementById('wsEmbeddingSwitch').disabled, true);
      assert.equal(doc.getElementById('wsEditorialLocationInput').disabled, true);
      assert.equal(doc.getElementById('wsEditorialDateInput').disabled, true);
      assert.equal(doc.getElementById('wsAutoExportSwitch').disabled, true);
      assert.equal(doc.querySelector('#wsQuickPlatformsHost [data-ws-platform]').disabled, true);

      // Job completion unlocks Inspector while preserving !isCustom disabled states
      ctx.store.setActiveJob(
        { id: 840, job_uid: 'uid-840', status: 'completed', total_items: 1, completed_items: 1, output_dir: 'C:\\Out' },
        [{ id: 8401, job_id: 840, filename: 'shot.jpg', source_path: 'C:\\In\\shot.jpg', status: 'completed' }]
      );
      assert.equal(doc.getElementById('wsOutputDirInput').disabled, false);
      assert.equal(doc.getElementById('wsBrowseOutputBtn').disabled, false);
      assert.equal(doc.querySelector('#wsProviderSelectHost .custom-select-trigger').disabled, false);
      assert.equal(doc.getElementById('wsApiKeysInput').disabled, false);
      assert.equal(doc.getElementById('wsInjectKwInput').disabled, false);
      assert.equal(doc.querySelector('#wsWorkersStepper input').disabled, false);
      assert.equal(doc.getElementById('wsEmbeddingSwitch').disabled, false);
      assert.equal(doc.querySelector('#wsQuickPlatformsHost [data-ws-platform]').disabled, false);
      assert.equal(doc.getElementById('wsCustomUrlInput').disabled, true, '!isCustomProvider stays disabled after unlock');
      assert.equal(doc.querySelector('#wsTitleMinStepper input').disabled, true, '!isCustomPriority stays disabled after unlock');
    } finally {
      unmount();
      ctx.autosave.dispose();
    }
  } finally {
    dom.cleanup();
  }
});

test('Sub-Phase 8.4: Settings locks Vision steppers, CLI downloads, and Reset buttons while job or download is active', async () => {
  const dom = installDomGlobals();
  const doc = dom.document;
  try {
    const ctx = createMockCtx(dom);
    ctx.store.patch({
      downloadStatus: {
        exiftool: { status: 'idle', progress: '0%', error: null },
        ghostscript: { status: 'idle', progress: '0%', error: null },
        ffmpeg: { status: 'idle', progress: '0%', error: null }
      },
      activeJob: { id: 91, job_uid: 'uid-91', status: 'pending', total_items: 1 }
    });

    const unmount = mountSettingsPage(doc.getElementById('appViewRoot'), ctx);
    try {
      assert.equal(doc.querySelector('#setMaxEdgeInput input').disabled, true);
      assert.equal(doc.querySelector('#setJpegQualityInput input').disabled, true);
      assert.equal(doc.querySelector('[data-download-tool="ghostscript"]').disabled, true);
      assert.equal(doc.getElementById('setResetSettingsBtn').disabled, true);
      assert.equal(doc.getElementById('setFactoryResetBtn').disabled, true);

      // Completing the active job unlocks Settings controls
      ctx.store.patch({
        activeJob: { id: 91, job_uid: 'uid-91', status: 'completed', total_items: 1 },
        jobs: [{ id: 91, job_uid: 'uid-91', status: 'completed', total_items: 1 }]
      });
      assert.equal(doc.querySelector('#setMaxEdgeInput input').disabled, false);
      assert.equal(doc.querySelector('#setJpegQualityInput input').disabled, false);
      assert.equal(doc.querySelector('[data-download-tool="ghostscript"]').disabled, false);
      assert.equal(doc.getElementById('setResetSettingsBtn').disabled, false);
      assert.equal(doc.getElementById('setFactoryResetBtn').disabled, false);

      // Active tool download locks Factory Reset while Reset Settings stays enabled
      ctx.store.patch({
        downloadStatus: {
          exiftool: { status: 'idle', progress: '0%', error: null },
          ghostscript: { status: 'downloading', progress: '55%', error: null },
          ffmpeg: { status: 'idle', progress: '0%', error: null }
        }
      });
      assert.equal(doc.getElementById('setFactoryResetBtn').disabled, true);
      assert.equal(doc.getElementById('setResetSettingsBtn').disabled, false);
    } finally {
      unmount();
      ctx.autosave.dispose();
    }
  } finally {
    dom.cleanup();
  }
});

test('Sub-Phase 8.4: Results isJobExecuting covers pending/queued and Single + Bulk modals lock/unlock reactively', async () => {
  const dom = installDomGlobals();
  const doc = dom.document;
  try {
    const items = [
      {
        id: 841,
        job_id: 84,
        filename: 'a.jpg',
        source_path: 'C:\\In\\a.jpg',
        output_path: 'C:\\Out\\a.jpg',
        media_type: 'image',
        status: 'completed',
        exif_status: 'exif_failed',
        title: 'Title A',
        description: 'Desc A',
        keywords: ['alpha', 'beta'],
        platform_meta: { shutterstock_editorial: 'no' }
      },
      {
        id: 842,
        job_id: 84,
        filename: 'b.jpg',
        source_path: 'C:\\In\\b.jpg',
        output_path: 'C:\\Out\\b.jpg',
        media_type: 'image',
        status: 'completed',
        exif_status: 'exif_ok',
        title: 'Title B',
        description: 'Desc B',
        keywords: ['alpha', 'gamma'],
        platform_meta: { shutterstock_editorial: 'no' }
      }
    ];
    const ctx = createMockCtx(dom, {
      api: {
        listJobs: async () => ({ jobs: ctx.store.getState().jobs }),
        listJobItems: async () => ({ items, total: items.length }),
        getJobExports: async () => ({ files: [] })
      }
    });
    const pendingJob = {
      id: 84,
      job_uid: 'uid-84',
      status: 'pending',
      total_items: 2,
      completed_items: 1,
      output_dir: 'C:\\Out'
    };
    ctx.store.patch({
      jobs: [pendingJob],
      activeJob: pendingJob
    });
    ctx.store.patchResults({
      selectedJobId: 84,
      activeTab: 'csv',
      csvPlatform: 'adobe_stock',
      items,
      total: items.length,
      checkedItemIds: [841, 842]
    });

    const unmount = mountResultsPage(doc.getElementById('appViewRoot'), ctx);
    try {
      await new Promise((r) => setTimeout(r, 25));

      // Pending job disables bulk delete and inline CSV edits
      assert.equal(doc.getElementById('resDeleteCheckedBtn').disabled, true);
      const csvInput = doc.querySelector('#resCsvTbody .csv-cell-input');
      assert.ok(csvInput);
      assert.equal(csvInput.disabled, true);

      // Single item modal opens locked on pending job, then unlocks live when job completes
      doc.querySelector('#resCsvTbody [data-csv-open-modal="841"]').click();
      assert.equal(doc.getElementById('modalRoot').hidden, false);
      assert.equal(doc.getElementById('modalJobLockedBanner').hidden, false);
      assert.equal(doc.getElementById('modalTitleInput').disabled, true);
      assert.equal(doc.getElementById('modalReEmbedBtn').disabled, true);

      const completedJob = { ...pendingJob, status: 'completed', completed_items: 2 };
      ctx.store.patch({ jobs: [completedJob], activeJob: completedJob });
      assert.equal(doc.getElementById('modalJobLockedBanner').hidden, true);
      assert.equal(doc.getElementById('modalTitleInput').disabled, false);
      assert.equal(doc.getElementById('modalSsEditorialLocationInput').disabled, true, 'editorial=no keeps dateline disabled');
      assert.equal(doc.getElementById('modalAutosavePill').hidden, true);
      assert.equal(doc.getElementById('modalReEmbedBtn').disabled, false, 'retryable exif_failed unlocks cleanly');

      doc.getElementById('modalCloseBtn').click();
      await new Promise((r) => setTimeout(r, 15));
      assert.equal(doc.getElementById('modalRoot').hidden, true);

      // Re-apply multi-check after mount loadJobData reset, then verify Bulk modal opens unlocked, locks live on queued, and unlocks on completed
      ctx.store.patchResults({ checkedItemIds: [841, 842] });
      assert.equal(doc.getElementById('resEditCheckedBtn').disabled, false);
      assert.equal(doc.getElementById('resDeleteCheckedBtn').disabled, false);
      doc.getElementById('resEditCheckedBtn').click();
      assert.equal(doc.getElementById('modalRoot').hidden, false);
      assert.equal(doc.getElementById('bulkModalJobLockedBanner').hidden, true);
      assert.equal(doc.getElementById('bulkModalTitleInput').disabled, false);
      assert.equal(doc.getElementById('bulkModalReEmbedBtn').disabled, false);

      const queuedJob = { ...pendingJob, status: 'queued', completed_items: 1 };
      ctx.store.patch({ jobs: [queuedJob], activeJob: queuedJob });
      assert.equal(doc.getElementById('resDeleteCheckedBtn').disabled, true);
      assert.equal(doc.getElementById('bulkModalJobLockedBanner').hidden, false);
      assert.equal(doc.getElementById('bulkModalTitleInput').disabled, true);
      assert.equal(doc.getElementById('bulkModalApplyBtn').disabled, true);
      assert.equal(doc.getElementById('bulkModalReEmbedBtn').disabled, true);

      ctx.store.patch({ jobs: [completedJob], activeJob: completedJob });
      assert.equal(doc.getElementById('resDeleteCheckedBtn').disabled, false);
      assert.equal(doc.getElementById('bulkModalJobLockedBanner').hidden, true);
      assert.equal(doc.getElementById('bulkModalTitleInput').disabled, false);
      assert.equal(doc.getElementById('bulkModalSsEditorialLocationInput').disabled, true);
      assert.equal(doc.getElementById('bulkModalReEmbedBtn').disabled, false);
    } finally {
      unmount();
      ctx.autosave.dispose();
    }
  } finally {
    dom.cleanup();
  }
});
