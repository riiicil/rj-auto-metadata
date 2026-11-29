import { renderIcon } from './icons.js';
import { CustomSelect } from './custom_select.js';
import { escapeHtml, formatByteSize, mountSegmentedControl } from './custom_controls.js';
import { showToast } from './toast.js';
import {
  ADOBE_CATEGORIES,
  ISO_3166_COUNTRIES,
  MIRICANVAS_CONTENT_TYPES,
  MIRICANVAS_TIERS,
  SHUTTERSTOCK_IMAGE_CATEGORIES,
  SHUTTERSTOCK_VIDEO_CATEGORIES,
  VECTEEZY_LICENSES,
  normalizeStatusBadge,
  parseKeywordsText,
  resolveItemPlatformMeta
} from '../services/validators.js';

const YES_NO_OPTIONS = [
  { value: 'no', label: 'no' },
  { value: 'yes', label: 'yes' }
];

function getMediaPlaceholderIcon(mediaType) {
  if (mediaType === 'video') {
    return renderIcon('film');
  }
  if (mediaType === 'vector') {
    return renderIcon('fileCode');
  }
  return renderIcon('image');
}

function addUniqueKeywords(existing, additions) {
  const seen = new Set(existing.map((kw) => kw.toLowerCase()));
  const next = [...existing];
  let added = false;
  for (const raw of additions) {
    const trimmed = String(raw || '').trim();
    if (!trimmed) {
      continue;
    }
    const lower = trimmed.toLowerCase();
    if (seen.has(lower)) {
      continue;
    }
    seen.add(lower);
    next.push(trimmed);
    added = true;
  }
  return { list: next, added };
}

function isRetryableExifStatus(status) {
  const s = String(status || '').trim().toLowerCase();
  return s === 'exif_failed' || s === 'exif_timeout';
}

/**
 * Open the split two-pane Metadata Editor modal with debounced SQLite autosave,
 * 6-platform metadata controls, keyword chips, and dirty-gated optional EXIF re-embedding.
 */
export function openItemDetailModal({
  item,
  settings = {},
  api,
  thumbnailLoader,
  jobLocked = false,
  onSaved,
  savedDisplayMs = 1800
}) {
  const modalRoot = document.getElementById('modalRoot');
  if (!modalRoot || !item) {
    return null;
  }

  const cleanupFns = [];
  let currentItem = { ...item };
  let closed = false;
  let closing = false;
  let reEmbedding = false;
  let dirty = false;
  let sessionModified = false;
  let saveTimer = null;
  let savedHideTimer = null;
  let inflightSave = null;
  let kwMode = 'chips';

  const initialKeywords = Array.isArray(currentItem.keywords)
    ? addUniqueKeywords([], currentItem.keywords).list
    : parseKeywordsText(currentItem.keywords_text || '');
  let keywordsList = [...initialKeywords];

  const platformMeta = resolveItemPlatformMeta(currentItem, settings);
  const isVideo = String(currentItem.media_type || '').toLowerCase() === 'video';
  const ssCategories = isVideo ? SHUTTERSTOCK_VIDEO_CATEGORIES : SHUTTERSTOCK_IMAGE_CATEGORIES;
  const statusBadge = normalizeStatusBadge(currentItem.status);
  const exifBadge = normalizeStatusBadge(currentItem.exif_status || 'pending');
  const hasOutputFile = Boolean(currentItem.output_path);
  const canEmbedExif = !jobLocked && hasOutputFile;

  const titleMaxChars = Number(settings.title_max_chars) || 180;
  const descMaxChars = Number(settings.desc_max_chars) || 180;

  const countryItems = ISO_3166_COUNTRIES.some((c) => c.value === platformMeta.country_123rf)
    ? [...ISO_3166_COUNTRIES]
    : [{ value: platformMeta.country_123rf, label: platformMeta.country_123rf }, ...ISO_3166_COUNTRIES];

  modalRoot.innerHTML = `
    <div class="modal-dialog modal-dialog--studio" role="dialog" aria-modal="true" aria-labelledby="modalItemTitle">
      <div class="modal-header">
        <div class="modal-title" id="modalItemTitle">Metadata Editor — ${escapeHtml(currentItem.filename || 'Asset')}</div>
        <button type="button" class="btn--ghost btn--sm" id="modalCloseBtn" aria-label="Close modal">
          ${renderIcon('x')}
        </button>
      </div>

      <div class="modal-body modal-body--split">
        <div class="item-modal-grid--split">
          <div class="item-modal-preview-pane">
            <div class="item-preview-box" id="modalPreviewBox">
              ${getMediaPlaceholderIcon(currentItem.media_type)}
            </div>
            <div class="card" style="padding:10px;display:flex;flex-direction:column;gap:6px;">
              <div class="field-label">
                <span>Asset Status</span>
                <span class="status-dot-badge status-dot-badge--${statusBadge.tone}">${escapeHtml(statusBadge.label)}</span>
              </div>
              <div class="field-label">
                <span>EXIF Status</span>
                <span class="status-dot-badge status-dot-badge--${exifBadge.tone}" id="modalExifStatusBadge">${escapeHtml(exifBadge.label)}</span>
              </div>
              <div class="field-label">
                <span>Media</span>
                <span class="mono">${escapeHtml(currentItem.extension || currentItem.media_type || '-')}</span>
              </div>
              <div class="field-label">
                <span>Size</span>
                <span class="mono tabular-nums">${escapeHtml(formatByteSize(currentItem.size_bytes))}</span>
              </div>
              <div style="display:flex;gap:6px;margin-top:4px;">
                <button type="button" class="btn btn--sm" id="modalOpenFileBtn" style="flex:1;" ${currentItem.output_path || currentItem.source_path ? '' : 'disabled'}>
                  ${renderIcon('externalLink')}<span>Open</span>
                </button>
                <button type="button" class="btn btn--sm" id="modalRevealFileBtn" style="flex:1;" ${currentItem.output_path || currentItem.source_path ? '' : 'disabled'}>
                  ${renderIcon('folderOpen')}<span>Reveal</span>
                </button>
              </div>
            </div>
          </div>

          <div class="item-modal-editor-pane">
            ${
              jobLocked
                ? `
              <div class="banner banner--warning">
                ${renderIcon('alertTriangle')}
                <span>This job is currently running. Stop the job before editing metadata or re-embedding EXIF.</span>
              </div>
            `
                : ''
            }
            <div id="modalErrorBannerHost" ${currentItem.error_message ? '' : 'hidden'}></div>

            <div class="field-group">
              <label class="field-label" for="modalTitleInput">
                <span>Title</span>
                <span class="mono tabular-nums" id="modalTitleCounter">0/${titleMaxChars} chars</span>
              </label>
              <input
                type="text"
                class="input-control"
                id="modalTitleInput"
                value="${escapeHtml(currentItem.title || '')}"
                ${jobLocked ? 'disabled' : ''}
              />
            </div>

            <div class="field-group">
              <label class="field-label" for="modalDescInput">
                <span>Description</span>
                <span class="mono tabular-nums" id="modalDescCounter">0/${descMaxChars} chars</span>
              </label>
              <textarea
                class="textarea-control"
                id="modalDescInput"
                rows="3"
                ${jobLocked ? 'disabled' : ''}
              >${escapeHtml(currentItem.description || '')}</textarea>
            </div>

            <div class="field-group">
              <div class="field-label">
                <span>Keywords <span class="badge badge--neutral tabular-nums" id="modalKwCountBadge">${keywordsList.length}</span></span>
                <div id="modalKwModeHost" style="width:140px;"></div>
              </div>
              <div id="modalKwChipsMode">
                <div class="kw-chips-wrap" id="modalKwChipsWrap">
                  <input
                    type="text"
                    class="kw-chip-input"
                    id="modalKwChipInput"
                    placeholder="Type keyword and press Enter or comma..."
                    ${jobLocked ? 'disabled' : ''}
                  />
                </div>
                <div class="field-hint" style="margin-top:4px;">Press Enter or comma to add chips, Backspace on empty input to remove last.</div>
              </div>
              <div id="modalKwRawMode" hidden>
                <textarea
                  class="textarea-control mono"
                  id="modalKwRawInput"
                  rows="4"
                  placeholder="keyword 1, keyword 2, ..."
                  ${jobLocked ? 'disabled' : ''}
                >${escapeHtml(keywordsList.join(', '))}</textarea>
                <div class="field-hint" style="margin-top:4px;">Comma-separated list; multi-word phrases are preserved intact.</div>
              </div>
            </div>

            <div class="platform-meta-section">
              <div class="platform-meta-group">
                <span class="platform-meta-group-title">Adobe Stock</span>
                <div class="settings-two-col">
                  <div class="field-group">
                    <span class="field-label">Category</span>
                    <div id="modalAdobeCatHost"></div>
                  </div>
                  <div class="field-group">
                    <label class="field-label" for="modalAdobeReleasesInput">Releases</label>
                    <input
                      type="text"
                      class="input-control"
                      id="modalAdobeReleasesInput"
                      placeholder="Optional release name(s)..."
                      value="${escapeHtml(platformMeta.adobe_releases)}"
                      ${jobLocked ? 'disabled' : ''}
                    />
                  </div>
                </div>
              </div>

              <div class="platform-meta-group">
                <span class="platform-meta-group-title">Shutterstock</span>
                <div class="field-group">
                  <span class="field-label">Category</span>
                  <div id="modalSsCatHost"></div>
                </div>
                <div class="platform-meta-three-col">
                  <div class="field-group">
                    <span class="field-label">Editorial</span>
                    <div id="modalSsEditorialHost"></div>
                  </div>
                  <div class="field-group">
                    <span class="field-label">Mature content</span>
                    <div id="modalSsMatureHost"></div>
                  </div>
                  <div class="field-group">
                    <span class="field-label">Illustration</span>
                    <div id="modalSsIllustrationHost"></div>
                  </div>
                </div>
              </div>

              <div class="platform-meta-pair">
                <div class="platform-meta-group">
                  <span class="platform-meta-group-title">123RF</span>
                  <div class="field-group">
                    <span class="field-label">Country</span>
                    <div id="modalCountry123rfHost"></div>
                  </div>
                </div>

                <div class="platform-meta-group">
                  <span class="platform-meta-group-title">Vecteezy</span>
                  <div class="field-group">
                    <span class="field-label">License</span>
                    <div id="modalVecteezyLicenseHost"></div>
                  </div>
                </div>
              </div>

              <div class="platform-meta-pair">
                <div class="platform-meta-group">
                  <span class="platform-meta-group-title">Depositphotos</span>
                  <div class="settings-two-col">
                    <div class="field-group">
                      <span class="field-label">Nudity</span>
                      <div id="modalDpNudityHost"></div>
                    </div>
                    <div class="field-group">
                      <span class="field-label">Editorial</span>
                      <div id="modalDpEditorialHost"></div>
                    </div>
                  </div>
                </div>

                <div class="platform-meta-group">
                  <span class="platform-meta-group-title">MiriCanvas</span>
                  <div class="settings-two-col">
                    <div class="field-group">
                      <span class="field-label">Tier</span>
                      <div id="modalMiriTierHost"></div>
                    </div>
                    <div class="field-group">
                      <span class="field-label">Content Type</span>
                      <div id="modalMiriContentTypeHost"></div>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>

      <div class="modal-footer" style="justify-content:space-between;">
        <span class="autosave-pill" id="modalAutosavePill" data-state="idle" ${jobLocked ? '' : 'hidden'}>${jobLocked ? 'Read-only' : ''}</span>
        <button
          type="button"
          class="btn btn--teal"
          id="modalReEmbedBtn"
          disabled
        >
          ${renderIcon('sparkles')}<span>Re-embed EXIF (Optional)</span>
        </button>
      </div>
    </div>
  `;

  modalRoot.hidden = false;

  const previewBox = modalRoot.querySelector('#modalPreviewBox');
  if (previewBox && currentItem.id && typeof thumbnailLoader?.loadAsset === 'function') {
    void thumbnailLoader.loadAsset(currentItem.id, 560).then((url) => {
      if (!closed && url && previewBox.isConnected) {
        previewBox.innerHTML = `<img src="${url}" alt="${escapeHtml(currentItem.filename || '')}" />`;
      }
    });
  }

  const titleInput = modalRoot.querySelector('#modalTitleInput');
  const descInput = modalRoot.querySelector('#modalDescInput');
  const titleCounter = modalRoot.querySelector('#modalTitleCounter');
  const descCounter = modalRoot.querySelector('#modalDescCounter');
  const kwCountBadge = modalRoot.querySelector('#modalKwCountBadge');
  const kwChipsMode = modalRoot.querySelector('#modalKwChipsMode');
  const kwRawMode = modalRoot.querySelector('#modalKwRawMode');
  const kwChipsWrap = modalRoot.querySelector('#modalKwChipsWrap');
  const kwChipInput = modalRoot.querySelector('#modalKwChipInput');
  const kwRawInput = modalRoot.querySelector('#modalKwRawInput');
  const adobeReleasesInput = modalRoot.querySelector('#modalAdobeReleasesInput');
  const autosavePill = modalRoot.querySelector('#modalAutosavePill');
  const exifStatusBadgeEl = modalRoot.querySelector('#modalExifStatusBadge');
  const errorBannerHost = modalRoot.querySelector('#modalErrorBannerHost');
  const reEmbedBtn = modalRoot.querySelector('#modalReEmbedBtn');

  function clearSavedHideTimer() {
    if (savedHideTimer !== null) {
      clearTimeout(savedHideTimer);
      savedHideTimer = null;
    }
  }

  function syncErrorBanner() {
    if (!errorBannerHost || closed) {
      return;
    }
    const msg = String(currentItem?.error_message || '').trim();
    if (!msg) {
      errorBannerHost.innerHTML = '';
      errorBannerHost.hidden = true;
      return;
    }
    errorBannerHost.hidden = false;
    errorBannerHost.innerHTML = `
      <div class="banner banner--danger">
        ${renderIcon('xCircle')}
        <span>${escapeHtml(msg)}</span>
      </div>
    `;
  }

  function syncReEmbedButtonState() {
    if (!reEmbedBtn || closed) {
      return;
    }
    const retryable = isRetryableExifStatus(currentItem?.exif_status);
    const enabled = canEmbedExif && !reEmbedding && (sessionModified || retryable);
    reEmbedBtn.disabled = !enabled;
    if (jobLocked) {
      reEmbedBtn.title = 'Job must not be active';
    } else if (!hasOutputFile) {
      reEmbedBtn.title = 'Output file is not available for EXIF embedding';
    } else if (reEmbedding) {
      reEmbedBtn.title = 'Embedding EXIF metadata...';
    } else if (!sessionModified && !retryable) {
      reEmbedBtn.title = 'Edit metadata to enable optional EXIF re-embedding';
    } else if (retryable) {
      reEmbedBtn.title = 'Retry EXIF embedding for this asset';
    } else {
      reEmbedBtn.title = 'Re-embed persisted IPTC/XMP metadata into the output file on disk';
    }
  }

  function setAutosavePillState(stateName, label) {
    if (!autosavePill || closed) {
      return;
    }
    clearSavedHideTimer();
    autosavePill.dataset.state = stateName;
    autosavePill.textContent = label;
    if (jobLocked) {
      autosavePill.hidden = false;
      return;
    }
    if (stateName === 'idle') {
      autosavePill.hidden = true;
      return;
    }
    autosavePill.hidden = false;
    if (stateName === 'saved' && savedDisplayMs > 0) {
      savedHideTimer = setTimeout(() => {
        savedHideTimer = null;
        if (!closed && !dirty && !reEmbedding && !jobLocked) {
          setAutosavePillState('idle', '');
        }
      }, savedDisplayMs);
    }
  }

  syncErrorBanner();
  syncReEmbedButtonState();

  function updateCounters() {
    const tVal = titleInput.value;
    const dVal = descInput.value;
    titleCounter.textContent = `${tVal.length}/${titleMaxChars} chars`;
    descCounter.textContent = `${dVal.length}/${descMaxChars} chars`;
    kwCountBadge.textContent = String(keywordsList.length);
  }

  function syncKeywordsFromActiveMode() {
    if (kwMode === 'chips') {
      return commitPendingChipInput(false);
    }
    keywordsList = parseKeywordsText(kwRawInput.value);
    updateCounters();
    return false;
  }

  function clearSaveTimer() {
    if (saveTimer !== null) {
      clearTimeout(saveTimer);
      saveTimer = null;
    }
  }

  async function runPatchRequest(reEmbedExif) {
    if (jobLocked) {
      return currentItem;
    }
    if (kwMode === 'chips') {
      commitPendingChipInput(false);
    } else {
      keywordsList = parseKeywordsText(kwRawInput.value);
    }

    platformMeta.adobe_releases = adobeReleasesInput ? adobeReleasesInput.value.trim() : platformMeta.adobe_releases;
    dirty = false;
    setAutosavePillState('saving', reEmbedExif ? 'Embedding EXIF...' : 'Saving...');

    const payload = {
      title: titleInput.value.trim(),
      description: descInput.value.trim(),
      keywords: [...keywordsList],
      adobe_category_id: adobeSelect.getValue(),
      shutterstock_category: ssSelect.getValue(),
      platform_meta: { ...platformMeta },
      re_embed_exif: Boolean(reEmbedExif)
    };

    const updated = await api.patchAsset(currentItem.id, payload);
    if (updated && typeof updated === 'object') {
      currentItem = { ...currentItem, ...updated };
    }
    if (reEmbedExif && !isRetryableExifStatus(currentItem.exif_status)) {
      sessionModified = false;
    }
    if (exifStatusBadgeEl && currentItem.exif_status) {
      const nextExifBadge = normalizeStatusBadge(currentItem.exif_status);
      exifStatusBadgeEl.className = `status-dot-badge status-dot-badge--${nextExifBadge.tone}`;
      exifStatusBadgeEl.textContent = nextExifBadge.label;
    }
    syncErrorBanner();
    syncReEmbedButtonState();
    if (typeof onSaved === 'function') {
      await onSaved(currentItem);
    }
    return currentItem;
  }

  async function flushAutosave({ reEmbedExif = false } = {}) {
    clearSaveTimer();
    if (inflightSave) {
      try {
        await inflightSave;
      } catch {
        // Handled below or by caller
      }
    }
    if (jobLocked || (!dirty && !reEmbedExif)) {
      if (!dirty && !jobLocked && autosavePill?.dataset?.state === 'saving') {
        setAutosavePillState('saved', 'Saved');
      }
      return currentItem;
    }

    let result = currentItem;
    let firstPass = Boolean(reEmbedExif);
    while ((dirty || firstPass) && !jobLocked) {
      const doEmbed = firstPass;
      firstPass = false;
      const runPromise = runPatchRequest(doEmbed);
      inflightSave = runPromise;
      try {
        result = await runPromise;
        if (!dirty) {
          setAutosavePillState('saved', 'Saved');
        }
      } catch (err) {
        setAutosavePillState('error', 'Save Error');
        showToast(err?.detail || err?.message || 'Failed to save metadata', 'error');
        throw err;
      } finally {
        if (inflightSave === runPromise) {
          inflightSave = null;
        }
      }
    }
    return result;
  }

  function scheduleAutosave(immediate = false) {
    if (jobLocked || closed) {
      return;
    }
    dirty = true;
    sessionModified = true;
    syncReEmbedButtonState();
    setAutosavePillState('saving', 'Saving...');
    clearSaveTimer();
    if (immediate) {
      void flushAutosave().catch(() => {});
      return;
    }
    saveTimer = setTimeout(() => {
      saveTimer = null;
      void flushAutosave().catch(() => {});
    }, 300);
  }

  function renderKeywordChips() {
    if (!kwChipsWrap || !kwChipInput) {
      return;
    }
    kwChipsWrap.querySelectorAll('.kw-chip').forEach((el) => el.remove());
    for (let idx = 0; idx < keywordsList.length; idx += 1) {
      const kw = keywordsList[idx];
      const chip = document.createElement('span');
      chip.className = 'kw-chip';
      chip.innerHTML = `<span>${escapeHtml(kw)}</span>`;
      if (!jobLocked) {
        const removeBtn = document.createElement('button');
        removeBtn.type = 'button';
        removeBtn.className = 'kw-chip-remove';
        removeBtn.setAttribute('aria-label', `Remove ${kw}`);
        removeBtn.innerHTML = renderIcon('x');
        removeBtn.addEventListener('click', () => {
          keywordsList = keywordsList.filter((_, i) => i !== idx);
          kwRawInput.value = keywordsList.join(', ');
          renderKeywordChips();
          updateCounters();
          scheduleAutosave(false);
        });
        chip.appendChild(removeBtn);
      }
      kwChipsWrap.insertBefore(chip, kwChipInput);
    }
    if (document.activeElement !== kwRawInput) {
      kwRawInput.value = keywordsList.join(', ');
    }
    updateCounters();
  }

  function commitPendingChipInput(triggerAutosave = false) {
    if (!kwChipInput) {
      return false;
    }
    const raw = kwChipInput.value;
    if (!raw || !raw.trim()) {
      kwChipInput.value = '';
      return false;
    }
    const parsed = parseKeywordsText(raw);
    let added = false;
    if (parsed.length > 0) {
      const res = addUniqueKeywords(keywordsList, parsed);
      keywordsList = res.list;
      added = res.added;
    }
    kwChipInput.value = '';
    renderKeywordChips();
    if (added && triggerAutosave) {
      scheduleAutosave(false);
    }
    return added;
  }

  kwChipsWrap?.addEventListener('click', (evt) => {
    if (evt.target === kwChipsWrap && kwChipInput && !kwChipInput.disabled) {
      kwChipInput.focus();
    }
  });

  kwChipInput?.addEventListener('keydown', (evt) => {
    if (evt.key === 'Enter' || evt.key === ',') {
      evt.preventDefault();
      commitPendingChipInput(true);
    } else if (evt.key === 'Backspace' && !kwChipInput.value && keywordsList.length > 0) {
      evt.preventDefault();
      keywordsList = keywordsList.slice(0, -1);
      renderKeywordChips();
      scheduleAutosave(false);
    }
  });

  kwChipInput?.addEventListener('input', () => {
    if (kwChipInput.value.includes(',')) {
      const parts = kwChipInput.value.split(',');
      const trailing = parts.pop() || '';
      const res = addUniqueKeywords(keywordsList, parts);
      keywordsList = res.list;
      kwChipInput.value = trailing.trimStart();
      renderKeywordChips();
      if (res.added) {
        scheduleAutosave(false);
      }
    }
  });

  kwChipInput?.addEventListener('blur', () => {
    commitPendingChipInput(true);
  });

  kwRawInput?.addEventListener('input', () => {
    keywordsList = parseKeywordsText(kwRawInput.value);
    updateCounters();
    scheduleAutosave(false);
  });

  const kwModeSeg = mountSegmentedControl(modalRoot.querySelector('#modalKwModeHost'), {
    id: 'modalKwModeSeg',
    items: [
      { value: 'chips', label: 'Chips' },
      { value: 'raw', label: 'Raw CSV' }
    ],
    value: kwMode,
    onChange: (nextMode) => {
      let pendingAdded = false;
      if (kwMode === 'chips') {
        pendingAdded = commitPendingChipInput(false);
      } else {
        keywordsList = parseKeywordsText(kwRawInput.value);
      }
      kwMode = nextMode;
      if (kwMode === 'chips') {
        kwChipsMode.hidden = false;
        kwRawMode.hidden = true;
        renderKeywordChips();
      } else {
        kwChipsMode.hidden = true;
        kwRawMode.hidden = false;
        kwRawInput.value = keywordsList.join(', ');
        updateCounters();
      }
      if (pendingAdded) {
        scheduleAutosave(false);
      }
    }
  });
  cleanupFns.push(() => kwModeSeg.destroy());

  const adobeSelect = new CustomSelect(modalRoot.querySelector('#modalAdobeCatHost'), {
    id: 'modalAdobeCatSelect',
    items: [{ value: '', label: 'None' }, ...ADOBE_CATEGORIES],
    value: String(currentItem.adobe_category_id || ''),
    placeholder: 'Select category',
    searchable: true,
    disabled: jobLocked,
    onChange: () => scheduleAutosave(true)
  });
  cleanupFns.push(() => adobeSelect.destroy());

  const ssSelect = new CustomSelect(modalRoot.querySelector('#modalSsCatHost'), {
    id: 'modalSsCatSelect',
    items: [{ value: '', label: 'None' }, ...ssCategories.map((c) => ({ value: c, label: c }))],
    value: String(currentItem.shutterstock_category || ''),
    placeholder: 'Select category',
    searchable: true,
    disabled: jobLocked,
    onChange: () => scheduleAutosave(true)
  });
  cleanupFns.push(() => ssSelect.destroy());

  const ssEditorialSelect = new CustomSelect(modalRoot.querySelector('#modalSsEditorialHost'), {
    id: 'modalSsEditorialSelect',
    items: YES_NO_OPTIONS,
    value: platformMeta.shutterstock_editorial,
    disabled: jobLocked,
    onChange: (val) => {
      platformMeta.shutterstock_editorial = val || 'no';
      scheduleAutosave(true);
    }
  });
  cleanupFns.push(() => ssEditorialSelect.destroy());

  const ssMatureSelect = new CustomSelect(modalRoot.querySelector('#modalSsMatureHost'), {
    id: 'modalSsMatureSelect',
    items: YES_NO_OPTIONS,
    value: platformMeta.shutterstock_mature,
    disabled: jobLocked,
    onChange: (val) => {
      platformMeta.shutterstock_mature = val || 'no';
      scheduleAutosave(true);
    }
  });
  cleanupFns.push(() => ssMatureSelect.destroy());

  const ssIllustrationSelect = new CustomSelect(modalRoot.querySelector('#modalSsIllustrationHost'), {
    id: 'modalSsIllustrationSelect',
    items: YES_NO_OPTIONS,
    value: platformMeta.shutterstock_illustration,
    disabled: jobLocked,
    onChange: (val) => {
      platformMeta.shutterstock_illustration = val || 'no';
      scheduleAutosave(true);
    }
  });
  cleanupFns.push(() => ssIllustrationSelect.destroy());

  const country123rfSelect = new CustomSelect(modalRoot.querySelector('#modalCountry123rfHost'), {
    id: 'modalCountry123rfSelect',
    items: countryItems,
    value: platformMeta.country_123rf,
    placeholder: 'Select country',
    searchPlaceholder: 'Search country or code...',
    searchable: true,
    disabled: jobLocked,
    onChange: (val) => {
      platformMeta.country_123rf = (val || 'ID').toUpperCase();
      scheduleAutosave(true);
    }
  });
  cleanupFns.push(() => country123rfSelect.destroy());

  const vecteezyLicenseSelect = new CustomSelect(modalRoot.querySelector('#modalVecteezyLicenseHost'), {
    id: 'modalVecteezyLicenseSelect',
    items: VECTEEZY_LICENSES.map((val) => ({ value: val, label: val })),
    value: platformMeta.vecteezy_license,
    disabled: jobLocked,
    onChange: (val) => {
      platformMeta.vecteezy_license = val || 'pro';
      scheduleAutosave(true);
    }
  });
  cleanupFns.push(() => vecteezyLicenseSelect.destroy());

  const dpNuditySelect = new CustomSelect(modalRoot.querySelector('#modalDpNudityHost'), {
    id: 'modalDpNuditySelect',
    items: YES_NO_OPTIONS,
    value: platformMeta.depositphotos_nudity,
    disabled: jobLocked,
    onChange: (val) => {
      platformMeta.depositphotos_nudity = val || 'no';
      scheduleAutosave(true);
    }
  });
  cleanupFns.push(() => dpNuditySelect.destroy());

  const dpEditorialSelect = new CustomSelect(modalRoot.querySelector('#modalDpEditorialHost'), {
    id: 'modalDpEditorialSelect',
    items: YES_NO_OPTIONS,
    value: platformMeta.depositphotos_editorial,
    disabled: jobLocked,
    onChange: (val) => {
      platformMeta.depositphotos_editorial = val || 'no';
      scheduleAutosave(true);
    }
  });
  cleanupFns.push(() => dpEditorialSelect.destroy());

  const miriTierSelect = new CustomSelect(modalRoot.querySelector('#modalMiriTierHost'), {
    id: 'modalMiriTierSelect',
    items: MIRICANVAS_TIERS.map((val) => ({ value: val, label: val })),
    value: platformMeta.miricanvas_tier,
    disabled: jobLocked,
    onChange: (val) => {
      platformMeta.miricanvas_tier = val || 'Premium';
      scheduleAutosave(true);
    }
  });
  cleanupFns.push(() => miriTierSelect.destroy());

  const miriContentTypeSelect = new CustomSelect(modalRoot.querySelector('#modalMiriContentTypeHost'), {
    id: 'modalMiriContentTypeSelect',
    items: MIRICANVAS_CONTENT_TYPES.map((val) => ({ value: val, label: val })),
    value: platformMeta.miricanvas_content_type,
    disabled: jobLocked,
    onChange: (val) => {
      platformMeta.miricanvas_content_type = val || 'None';
      scheduleAutosave(true);
    }
  });
  cleanupFns.push(() => miriContentTypeSelect.destroy());

  titleInput.addEventListener('input', () => {
    updateCounters();
    scheduleAutosave(false);
  });
  descInput.addEventListener('input', () => {
    updateCounters();
    scheduleAutosave(false);
  });
  adobeReleasesInput?.addEventListener('input', () => {
    platformMeta.adobe_releases = adobeReleasesInput.value.trim();
    scheduleAutosave(false);
  });

  renderKeywordChips();

  modalRoot.querySelector('#modalOpenFileBtn')?.addEventListener('click', () => {
    const targetPath = currentItem.output_path || currentItem.source_path;
    if (targetPath && window.rjMeta?.openPath) {
      void window.rjMeta.openPath(targetPath);
    }
  });

  modalRoot.querySelector('#modalRevealFileBtn')?.addEventListener('click', () => {
    const targetPath = currentItem.output_path || currentItem.source_path;
    if (targetPath && window.rjMeta?.showItemInFolder) {
      void window.rjMeta.showItemInFolder(targetPath);
    }
  });

  function finalizeClose() {
    if (closed) {
      return;
    }
    closed = true;
    clearSaveTimer();
    clearSavedHideTimer();
    document.removeEventListener('keydown', onKeyDown);
    modalRoot.removeEventListener('click', onBackdropClick);
    cleanupFns.forEach((fn) => fn());
    modalRoot.innerHTML = '';
    modalRoot.hidden = true;
  }

  async function requestClose() {
    if (closed || closing || reEmbedding) {
      return;
    }
    closing = true;
    CustomSelect.closeAll();
    const pendingAdded = syncKeywordsFromActiveMode();
    if (pendingAdded) {
      dirty = true;
      sessionModified = true;
      syncReEmbedButtonState();
    }
    try {
      await flushAutosave({ reEmbedExif: false });
    } catch {
      // Error surfaced via toast & pill; still release modal cleanly
    } finally {
      finalizeClose();
    }
  }

  const onKeyDown = (evt) => {
    if (evt.key !== 'Escape') {
      return;
    }
    if (evt.defaultPrevented) {
      return;
    }
    const hasOpenSelect = [...CustomSelect.instances].some((inst) => inst.isOpen);
    if (hasOpenSelect) {
      CustomSelect.closeAll();
      return;
    }
    void requestClose();
  };

  const onBackdropClick = (evt) => {
    if (evt.target === modalRoot) {
      void requestClose();
    }
  };

  document.addEventListener('keydown', onKeyDown);
  modalRoot.addEventListener('click', onBackdropClick);
  modalRoot.querySelector('#modalCloseBtn')?.addEventListener('click', () => {
    void requestClose();
  });

  reEmbedBtn?.addEventListener('click', async () => {
    if (reEmbedding || jobLocked || closed) {
      return;
    }
    const retryable = isRetryableExifStatus(currentItem?.exif_status);
    if (!canEmbedExif || (!sessionModified && !retryable)) {
      return;
    }
    const pendingAdded = syncKeywordsFromActiveMode();
    if (pendingAdded) {
      dirty = true;
      sessionModified = true;
    }
    reEmbedding = true;
    syncReEmbedButtonState();
    try {
      const updated = await flushAutosave({ reEmbedExif: true });
      const nextExif = String(updated?.exif_status || '').toLowerCase();
      if (nextExif === 'exif_ok') {
        showToast('Metadata saved and EXIF tags re-embedded', 'success');
      } else if (nextExif.startsWith('skipped')) {
        showToast(`Metadata saved (EXIF skipped: ${updated?.exif_status || 'unsupported'})`, 'info');
      } else {
        showToast(updated?.error_message || `Metadata saved (EXIF status: ${updated?.exif_status || 'failed'})`, 'warning');
      }
    } catch {
      // Error surfaced via flushAutosave
    } finally {
      reEmbedding = false;
      syncReEmbedButtonState();
    }
  });

  return {
    close: () => requestClose(),
    flush: () => flushAutosave({ reEmbedExif: false })
  };
}
