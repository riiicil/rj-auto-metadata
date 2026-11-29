import { renderIcon } from './icons.js';
import { CustomSelect } from './custom_select.js';
import { escapeHtml, formatByteSize, mountSegmentedControl } from './custom_controls.js';
import { showToast } from './toast.js';
import {
  ADOBE_CATEGORIES,
  SHUTTERSTOCK_IMAGE_CATEGORIES,
  SHUTTERSTOCK_VIDEO_CATEGORIES,
  countWords,
  normalizeStatusBadge,
  parseKeywordsText
} from '../services/validators.js';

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
  }
  return next;
}

/**
 * Open the Metadata Studio modal for editing a JobItem with keyword chips and optional EXIF re-embed.
 */
export function openItemDetailModal({
  item,
  settings = {},
  api,
  thumbnailLoader,
  jobLocked = false,
  onSaved
}) {
  const modalRoot = document.getElementById('modalRoot');
  if (!modalRoot || !item) {
    return null;
  }

  const cleanupFns = [];
  let closed = false;
  let saving = false;
  let kwMode = 'chips';
  let keywordsList = Array.isArray(item.keywords)
    ? addUniqueKeywords([], item.keywords)
    : parseKeywordsText(item.keywords_text || '');

  const isVideo = String(item.media_type || '').toLowerCase() === 'video';
  const ssCategories = isVideo ? SHUTTERSTOCK_VIDEO_CATEGORIES : SHUTTERSTOCK_IMAGE_CATEGORIES;
  const statusBadge = normalizeStatusBadge(item.status);
  const exifBadge = normalizeStatusBadge(item.exif_status || 'pending');
  const hasOutputFile = Boolean(item.output_path);
  const canEmbedExif = !jobLocked && hasOutputFile;

  const titleMinWords = Number(settings.title_min_words) || 6;
  const titleMaxChars = Number(settings.title_max_chars) || 180;
  const descMinWords = Number(settings.desc_min_words) || 6;
  const descMaxChars = Number(settings.desc_max_chars) || 180;

  const close = () => {
    if (closed) {
      return;
    }
    closed = true;
    document.removeEventListener('keydown', onKeyDown);
    cleanupFns.forEach((fn) => fn());
    modalRoot.innerHTML = '';
    modalRoot.hidden = true;
  };

  const onKeyDown = (evt) => {
    if (evt.key === 'Escape' && !saving) {
      close();
    }
  };

  modalRoot.innerHTML = `
    <div class="modal-dialog" role="dialog" aria-modal="true" aria-labelledby="modalItemTitle">
      <div class="modal-header">
        <div class="modal-title" id="modalItemTitle">Metadata Studio — ${escapeHtml(item.filename || 'Asset')}</div>
        <button type="button" class="btn--ghost btn--sm" id="modalCloseBtn" aria-label="Close modal">
          ${renderIcon('x')}
        </button>
      </div>

      <div class="modal-body">
        ${
          jobLocked
            ? `
          <div class="banner banner--warning" style="margin-bottom:12px;">
            ${renderIcon('alertTriangle')}
            <span>This job is currently running. Stop the job before saving edits or re-embedding EXIF.</span>
          </div>
        `
            : ''
        }
        ${
          item.error_message
            ? `
          <div class="banner banner--danger" style="margin-bottom:12px;">
            ${renderIcon('xCircle')}
            <span>${escapeHtml(item.error_message)}</span>
          </div>
        `
            : ''
        }

        <div class="item-modal-grid">
          <div style="display:flex;flex-direction:column;gap:10px;">
            <div class="item-preview-box" id="modalPreviewBox">
              ${getMediaPlaceholderIcon(item.media_type)}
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
                <span class="mono">${escapeHtml(item.extension || item.media_type || '-')}</span>
              </div>
              <div class="field-label">
                <span>Size</span>
                <span class="mono tabular-nums">${escapeHtml(formatByteSize(item.size_bytes))}</span>
              </div>
              <div style="display:flex;gap:6px;margin-top:4px;">
                <button type="button" class="btn btn--sm" id="modalOpenFileBtn" style="flex:1;" ${item.output_path || item.source_path ? '' : 'disabled'}>
                  ${renderIcon('externalLink')}<span>Open</span>
                </button>
                <button type="button" class="btn btn--sm" id="modalRevealFileBtn" style="flex:1;" ${item.output_path || item.source_path ? '' : 'disabled'}>
                  ${renderIcon('folderOpen')}<span>Reveal</span>
                </button>
              </div>
            </div>
            <div class="field-hint mono" style="word-break:break-all;">${escapeHtml(item.output_path || item.source_path || '')}</div>
          </div>

          <div style="display:flex;flex-direction:column;gap:12px;min-width:0;">
            <div class="field-group">
              <label class="field-label" for="modalTitleInput">
                <span>Title</span>
                <span class="mono tabular-nums" id="modalTitleCounter">0 words / 0 chars</span>
              </label>
              <input
                type="text"
                class="input-control"
                id="modalTitleInput"
                value="${escapeHtml(item.title || '')}"
                ${jobLocked ? 'disabled' : ''}
              />
            </div>

            <div class="field-group">
              <label class="field-label" for="modalDescInput">
                <span>Description</span>
                <span class="mono tabular-nums" id="modalDescCounter">0 words / 0 chars</span>
              </label>
              <textarea
                class="textarea-control"
                id="modalDescInput"
                rows="3"
                ${jobLocked ? 'disabled' : ''}
              >${escapeHtml(item.description || '')}</textarea>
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

            <div style="display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px;">
              <div class="field-group">
                <span class="field-label">Adobe Category</span>
                <div id="modalAdobeCatHost"></div>
              </div>
              <div class="field-group">
                <span class="field-label">Shutterstock Category</span>
                <div id="modalSsCatHost"></div>
              </div>
            </div>
          </div>
        </div>
      </div>

      <div class="modal-footer">
        <button type="button" class="btn" id="modalCancelBtn">Cancel</button>
        <button type="button" class="btn" id="modalSaveBtn" ${jobLocked ? 'disabled' : ''}>
          ${renderIcon('check')}<span>Save</span>
        </button>
        <button
          type="button"
          class="btn btn--primary"
          id="modalSaveEmbedBtn"
          ${canEmbedExif ? '' : 'disabled'}
          title="${canEmbedExif ? 'Save to SQLite and re-embed IPTC/XMP metadata into the output file' : !hasOutputFile ? 'Output file is not available for EXIF embedding' : 'Job must not be active'}"
        >
          ${renderIcon('sparkles')}<span>Save &amp; Re-embed EXIF</span>
        </button>
      </div>
    </div>
  `;

  modalRoot.hidden = false;
  document.addEventListener('keydown', onKeyDown);

  const previewBox = modalRoot.querySelector('#modalPreviewBox');
  if (previewBox && item.id && typeof thumbnailLoader?.loadAsset === 'function') {
    void thumbnailLoader.loadAsset(item.id, 560).then((url) => {
      if (!closed && url && previewBox.isConnected) {
        previewBox.innerHTML = `<img src="${url}" alt="${escapeHtml(item.filename || '')}" />`;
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

  function updateCounters() {
    const tVal = titleInput.value;
    const dVal = descInput.value;
    titleCounter.textContent = `${countWords(tVal)}/${titleMinWords}+ words · ${tVal.length}/${titleMaxChars} chars`;
    descCounter.textContent = `${countWords(dVal)}/${descMinWords}+ words · ${dVal.length}/${descMaxChars} chars`;
    kwCountBadge.textContent = String(keywordsList.length);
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

  function commitPendingChipInput() {
    if (!kwChipInput) {
      return;
    }
    const raw = kwChipInput.value;
    if (!raw || !raw.trim()) {
      kwChipInput.value = '';
      return;
    }
    const parsed = parseKeywordsText(raw);
    if (parsed.length > 0) {
      keywordsList = addUniqueKeywords(keywordsList, parsed);
    }
    kwChipInput.value = '';
    renderKeywordChips();
  }

  kwChipsWrap?.addEventListener('click', (evt) => {
    if (evt.target === kwChipsWrap && kwChipInput && !kwChipInput.disabled) {
      kwChipInput.focus();
    }
  });

  kwChipInput?.addEventListener('keydown', (evt) => {
    if (evt.key === 'Enter' || evt.key === ',') {
      evt.preventDefault();
      commitPendingChipInput();
    } else if (evt.key === 'Backspace' && !kwChipInput.value && keywordsList.length > 0) {
      evt.preventDefault();
      keywordsList = keywordsList.slice(0, -1);
      renderKeywordChips();
    }
  });

  kwChipInput?.addEventListener('input', () => {
    if (kwChipInput.value.includes(',')) {
      const parts = kwChipInput.value.split(',');
      const trailing = parts.pop() || '';
      const parsed = addUniqueKeywords([], parts);
      if (parsed.length > 0) {
        keywordsList = addUniqueKeywords(keywordsList, parsed);
      }
      kwChipInput.value = trailing.trimStart();
      renderKeywordChips();
    }
  });

  kwChipInput?.addEventListener('blur', () => {
    commitPendingChipInput();
  });

  kwRawInput?.addEventListener('input', () => {
    keywordsList = parseKeywordsText(kwRawInput.value);
    updateCounters();
  });

  const kwModeSeg = mountSegmentedControl(modalRoot.querySelector('#modalKwModeHost'), {
    id: 'modalKwModeSeg',
    items: [
      { value: 'chips', label: 'Chips' },
      { value: 'raw', label: 'Raw CSV' }
    ],
    value: kwMode,
    onChange: (nextMode) => {
      if (kwMode === 'chips') {
        commitPendingChipInput();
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
    }
  });
  cleanupFns.push(() => kwModeSeg.destroy());

  const adobeSelect = new CustomSelect(modalRoot.querySelector('#modalAdobeCatHost'), {
    id: 'modalAdobeCatSelect',
    items: [{ value: '', label: 'None' }, ...ADOBE_CATEGORIES],
    value: String(item.adobe_category_id || ''),
    placeholder: 'Select category',
    searchable: true,
    disabled: jobLocked
  });
  cleanupFns.push(() => adobeSelect.destroy());

  const ssSelect = new CustomSelect(modalRoot.querySelector('#modalSsCatHost'), {
    id: 'modalSsCatSelect',
    items: [{ value: '', label: 'None' }, ...ssCategories.map((c) => ({ value: c, label: c }))],
    value: String(item.shutterstock_category || ''),
    placeholder: 'Select category',
    searchable: true,
    disabled: jobLocked
  });
  cleanupFns.push(() => ssSelect.destroy());

  titleInput.addEventListener('input', updateCounters);
  descInput.addEventListener('input', updateCounters);
  renderKeywordChips();

  modalRoot.querySelector('#modalOpenFileBtn')?.addEventListener('click', () => {
    const targetPath = item.output_path || item.source_path;
    if (targetPath && window.rjMeta?.openPath) {
      void window.rjMeta.openPath(targetPath);
    }
  });

  modalRoot.querySelector('#modalRevealFileBtn')?.addEventListener('click', () => {
    const targetPath = item.output_path || item.source_path;
    if (targetPath && window.rjMeta?.showItemInFolder) {
      void window.rjMeta.showItemInFolder(targetPath);
    }
  });

  modalRoot.querySelector('#modalCloseBtn')?.addEventListener('click', () => {
    if (!saving) {
      close();
    }
  });
  modalRoot.querySelector('#modalCancelBtn')?.addEventListener('click', () => {
    if (!saving) {
      close();
    }
  });
  modalRoot.addEventListener('click', (evt) => {
    if (evt.target === modalRoot && !saving) {
      close();
    }
  });

  async function saveChanges(reEmbedExif) {
    if (saving || jobLocked) {
      return;
    }
    if (kwMode === 'chips') {
      commitPendingChipInput();
    } else {
      keywordsList = parseKeywordsText(kwRawInput.value);
    }

    const saveBtn = modalRoot.querySelector('#modalSaveBtn');
    const saveEmbedBtn = modalRoot.querySelector('#modalSaveEmbedBtn');
    saving = true;
    saveBtn.disabled = true;
    saveEmbedBtn.disabled = true;

    try {
      const updated = await api.patchAsset(item.id, {
        title: titleInput.value.trim(),
        description: descInput.value.trim(),
        keywords: keywordsList,
        adobe_category_id: adobeSelect.getValue(),
        shutterstock_category: ssSelect.getValue(),
        re_embed_exif: Boolean(reEmbedExif)
      });

      if (reEmbedExif) {
        const nextExif = String(updated?.exif_status || '').toLowerCase();
        if (nextExif === 'exif_ok') {
          showToast('Saved metadata and re-embedded EXIF tags', 'success');
        } else if (nextExif.startsWith('skipped')) {
          showToast(`Saved metadata (EXIF skipped: ${updated?.exif_status || 'unsupported'})`, 'info');
        } else {
          showToast(updated?.error_message || `Saved metadata (EXIF status: ${updated?.exif_status || 'failed'})`, 'warning');
        }
      } else {
        showToast('Asset metadata saved to SQLite', 'success');
      }

      if (typeof onSaved === 'function') {
        await onSaved(updated);
      }
      close();
    } catch (err) {
      showToast(err?.detail || err?.message || 'Failed to save metadata', 'error');
      saveBtn.disabled = false;
      saveEmbedBtn.disabled = !canEmbedExif;
    } finally {
      saving = false;
    }
  }

  modalRoot.querySelector('#modalSaveBtn')?.addEventListener('click', () => {
    void saveChanges(false);
  });
  modalRoot.querySelector('#modalSaveEmbedBtn')?.addEventListener('click', () => {
    void saveChanges(true);
  });

  return { close };
}
