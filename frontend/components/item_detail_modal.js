import { renderIcon } from './icons.js';
import { CustomSelect } from './custom_select.js';
import { escapeHtml, formatByteSize, mountSegmentedControl } from './custom_controls.js';
import { captureModalTrigger, installModalFocusTrap } from './modal_focus.js';
import { showToast } from './toast.js';
import { CANONICAL_THUMB_SIZE } from '../services/thumbnail_loader.js';
import {
  ADOBE_CATEGORIES,
  ISO_3166_COUNTRIES,
  MIRICANVAS_CONTENT_TYPES,
  MIRICANVAS_TIERS,
  SHUTTERSTOCK_IMAGE_CATEGORIES,
  SHUTTERSTOCK_VIDEO_CATEGORIES,
  VECTEEZY_LICENSES,
  isActiveJobStatus,
  normalizeStatusBadge,
  parseKeywordsText,
  resolveItemPlatformMeta
} from '../services/validators.js';

function resolveModalTargetJobLocked(state, targetJobId, fallbackLocked = false) {
  if (!state || typeof state !== 'object') {
    return Boolean(fallbackLocked);
  }
  const activeJob = state.activeJob;
  if (targetJobId === null || targetJobId === undefined) {
    return activeJob ? isActiveJobStatus(activeJob.status) : Boolean(fallbackLocked);
  }
  const numId = Number(targetJobId);
  if (activeJob && Number(activeJob.id) === numId) {
    return isActiveJobStatus(activeJob.status);
  }
  const matched = Array.isArray(state.jobs)
    ? state.jobs.find((j) => Number(j?.id) === numId)
    : null;
  if (matched) {
    return isActiveJobStatus(matched.status);
  }
  return Boolean(fallbackLocked);
}

const YES_NO_OPTIONS = [
  { value: 'no', label: 'no' },
  { value: 'yes', label: 'yes' }
];

const MIXED_SENTINEL = '__RJAM_MIXED__';
const CSV_ONLY_EXIF_EXTENSIONS = new Set([
  '.svg',
  '.gif',
  '.mkv',
  '.avi',
  '.mpg',
  '.mpeg',
  '.m2ts',
  '.asf',
  '.dv'
]);

function summarizeBulkText(values) {
  const normalized = values.map((v) => String(v ?? ''));
  if (normalized.length === 0) {
    return { mixed: false, value: '' };
  }
  const first = normalized[0];
  const allSame = normalized.every((val) => val === first);
  return { mixed: !allSame, value: allSame ? first : '' };
}

function buildBulkKeywordBuckets(items) {
  const total = items.length;
  const presence = new Map();
  for (const item of items) {
    const rawList = Array.isArray(item?.keywords)
      ? addUniqueKeywords([], item.keywords).list
      : parseKeywordsText(item?.keywords_text || '');
    const seenInItem = new Set();
    for (const kw of rawList) {
      const clean = String(kw || '').trim();
      if (!clean) {
        continue;
      }
      const lower = clean.toLowerCase();
      if (seenInItem.has(lower)) {
        continue;
      }
      seenInItem.add(lower);
      const prev = presence.get(lower);
      if (prev) {
        prev.count += 1;
      } else {
        presence.set(lower, { label: clean, lower, count: 1 });
      }
    }
  }
  const allKeywords = [];
  const someKeywords = [];
  for (const entry of presence.values()) {
    if (entry.count >= total) {
      allKeywords.push(entry.label);
    } else {
      someKeywords.push({ label: entry.label, lower: entry.lower, count: entry.count });
    }
  }
  return { presence, allKeywords, someKeywords };
}

function buildPlatformMetaSectionHtml({
  prefix = 'modal',
  adobeReleases = '',
  adobeReleasesMixed = false,
  ssEditorial = 'no',
  ssEditorialMixed = false,
  ssEditorialLocation = '',
  ssEditorialLocationMixed = false,
  ssEditorialDate = '',
  ssEditorialDateMixed = false,
  jobLocked = false
}) {
  const releasesPlaceholder = adobeReleasesMixed ? 'Multiple values' : 'Optional release name(s)...';
  const releasesMixedClass = adobeReleasesMixed ? ' is-mixed' : '';
  const ssDatelineDisabled = jobLocked || (!ssEditorialMixed && ssEditorial !== 'yes');
  const ssLocPlaceholder = ssEditorialLocationMixed ? 'Multiple values' : 'e.g. Jakarta, Indonesia';
  const ssLocMixedClass = ssEditorialLocationMixed ? ' is-mixed' : '';
  const ssDatePlaceholder = ssEditorialDateMixed ? 'Multiple values' : '';
  const ssDateMixedClass = ssEditorialDateMixed ? ' is-mixed' : '';
  return `
    <div class="platform-meta-section">
      <div class="platform-meta-triple">
        <div class="platform-meta-group">
          <span class="platform-meta-group-title">Adobe Stock</span>
          <div class="field-group">
            <span class="field-label">Category</span>
            <div id="${prefix}AdobeCatHost"></div>
          </div>
          <div class="field-group">
            <label class="field-label" for="${prefix}AdobeReleasesInput">Releases</label>
            <input
              type="text"
              class="input-control${releasesMixedClass}"
              id="${prefix}AdobeReleasesInput"
              placeholder="${escapeHtml(releasesPlaceholder)}"
              value="${escapeHtml(adobeReleases)}"
              ${jobLocked ? 'disabled' : ''}
            />
          </div>
        </div>

        <div class="platform-meta-group">
          <span class="platform-meta-group-title">Depositphotos</span>
          <div class="field-group">
            <span class="field-label">Nudity</span>
            <div id="${prefix}DpNudityHost"></div>
          </div>
          <div class="field-group">
            <span class="field-label">Editorial</span>
            <div id="${prefix}DpEditorialHost"></div>
          </div>
        </div>

        <div class="platform-meta-group">
          <span class="platform-meta-group-title">MiriCanvas</span>
          <div class="field-group">
            <span class="field-label">Tier</span>
            <div id="${prefix}MiriTierHost"></div>
          </div>
          <div class="field-group">
            <span class="field-label">Content Type</span>
            <div id="${prefix}MiriContentTypeHost"></div>
          </div>
        </div>
      </div>

      <div class="platform-meta-group">
        <span class="platform-meta-group-title">Shutterstock</span>
        <div class="platform-meta-three-col">
          <div class="field-group">
            <span class="field-label">Category</span>
            <div id="${prefix}SsCatHost"></div>
          </div>
          <div class="field-group">
            <span class="field-label">Mature content</span>
            <div id="${prefix}SsMatureHost"></div>
          </div>
          <div class="field-group">
            <span class="field-label">Illustration</span>
            <div id="${prefix}SsIllustrationHost"></div>
          </div>
        </div>
        <div class="platform-meta-three-col">
          <div class="field-group">
            <span class="field-label">Editorial</span>
            <div id="${prefix}SsEditorialHost"></div>
          </div>
          <div class="field-group">
            <label class="field-label" for="${prefix}SsEditorialLocationInput">City, State / Country</label>
            <input
              type="text"
              class="input-control${ssLocMixedClass}"
              id="${prefix}SsEditorialLocationInput"
              placeholder="${escapeHtml(ssLocPlaceholder)}"
              value="${escapeHtml(ssEditorialLocation)}"
              ${ssDatelineDisabled ? 'disabled' : ''}
            />
          </div>
          <div class="field-group">
            <label class="field-label" for="${prefix}SsEditorialDateInput">Editorial Date</label>
            <input
              type="date"
              class="input-control${ssDateMixedClass}"
              id="${prefix}SsEditorialDateInput"
              placeholder="${escapeHtml(ssDatePlaceholder)}"
              title="${escapeHtml(ssDatePlaceholder)}"
              value="${escapeHtml(ssEditorialDate)}"
              ${ssDatelineDisabled ? 'disabled' : ''}
            />
          </div>
        </div>
      </div>

      <div class="platform-meta-pair">
        <div class="platform-meta-group">
          <span class="platform-meta-group-title">123RF</span>
          <div class="field-group">
            <span class="field-label">Country</span>
            <div id="${prefix}Country123rfHost"></div>
          </div>
        </div>

        <div class="platform-meta-group">
          <span class="platform-meta-group-title">Vecteezy</span>
          <div class="field-group">
            <span class="field-label">License</span>
            <div id="${prefix}VecteezyLicenseHost"></div>
          </div>
        </div>
      </div>
    </div>
  `;
}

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
  store = null,
  jobId = null,
  onSaved,
  savedDisplayMs = 1800
}) {
  const modalRoot = document.getElementById('modalRoot');
  if (!modalRoot || !item) {
    return null;
  }

  const targetJobId = jobId ?? item?.job_id ?? null;
  let isLocked = store?.getState
    ? resolveModalTargetJobLocked(store.getState(), targetJobId, jobLocked)
    : Boolean(jobLocked);

  const triggerEl = captureModalTrigger(modalRoot);
  const cleanupFns = [];
  let currentItem = { ...item };
  let closed = false;
  let closing = false;
  let reEmbedding = false;
  let releaseFocusTrap = () => {};
  const dirtyFields = new Set();
  const dirtyPlatformMeta = new Set();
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
  const displayPath = currentItem.output_path || currentItem.source_path || currentItem.path || '';
  const rawName = String(currentItem.filename || displayPath || '').trim();
  const extMatch = rawName.match(/(\.[^.\\/]+)$/);
  const mediaFormat = (currentItem.extension || (extMatch ? extMatch[1] : '') || '-').toLowerCase();
  const mediaTypeText = String(currentItem.media_type || '-').toLowerCase();
  const fileSizeText = Number(currentItem.size_bytes) > 0 ? formatByteSize(currentItem.size_bytes) : '-';
  const hasOutputFile = Boolean(currentItem.output_path);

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
            <div class="card" style="padding:11px 12px;display:flex;flex-direction:column;gap:7px;min-width:0;">
              <span class="eyebrow-label">ASSET DETAILS</span>
              <div class="field-label">
                <span>Asset Status</span>
                <span class="status-dot-badge status-dot-badge--${statusBadge.tone}">${escapeHtml(statusBadge.label)}</span>
              </div>
              <div class="field-label">
                <span>EXIF Status</span>
                <span class="status-dot-badge status-dot-badge--${exifBadge.tone}" id="modalExifStatusBadge">${escapeHtml(exifBadge.label)}</span>
              </div>
              <div class="field-label">
                <span>Media Type</span>
                <span class="mono">${escapeHtml(mediaTypeText)}</span>
              </div>
              <div class="field-label">
                <span>Media Format</span>
                <span class="mono">${escapeHtml(mediaFormat)}</span>
              </div>
              <div class="field-label">
                <span>File Size</span>
                <span class="mono tabular-nums">${escapeHtml(fileSizeText)}</span>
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
            <div class="banner banner--warning" id="modalJobLockedBanner" ${isLocked ? '' : 'hidden'}>
              ${renderIcon('alertTriangle')}
              <span>This job is currently running. Stop the job before editing metadata or re-embedding EXIF.</span>
            </div>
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
                ${isLocked ? 'disabled' : ''}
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
                ${isLocked ? 'disabled' : ''}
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
                    ${isLocked ? 'disabled' : ''}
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
                  ${isLocked ? 'disabled' : ''}
                >${escapeHtml(keywordsList.join(', '))}</textarea>
                <div class="field-hint" style="margin-top:4px;">Comma-separated list; multi-word phrases are preserved intact.</div>
              </div>
            </div>

            ${buildPlatformMetaSectionHtml({
              prefix: 'modal',
              adobeReleases: platformMeta.adobe_releases,
              adobeReleasesMixed: false,
              ssEditorial: platformMeta.shutterstock_editorial,
              ssEditorialMixed: false,
              ssEditorialLocation: platformMeta.shutterstock_editorial_location,
              ssEditorialLocationMixed: false,
              ssEditorialDate: platformMeta.shutterstock_editorial_date,
              ssEditorialDateMixed: false,
              jobLocked: isLocked
            })}
          </div>
        </div>
      </div>

      <div id="modalUnsavedGuardHost" class="modal-inline-confirm modal-inline-confirm--danger" hidden></div>

      <div class="modal-footer" style="justify-content:space-between;">
        <span class="autosave-pill" id="modalAutosavePill" data-state="idle" ${isLocked ? '' : 'hidden'}>${isLocked ? 'Read-only' : ''}</span>
        <button
          type="button"
          class="btn btn--teal"
          id="modalReEmbedBtn"
          style="margin-left:auto;"
          disabled
        >
          ${renderIcon('sparkles')}<span>Re-embed EXIF (Optional)</span>
        </button>
      </div>
    </div>
  `;

  modalRoot.hidden = false;
  releaseFocusTrap = installModalFocusTrap(modalRoot, { restoreFocusTo: triggerEl });

  const previewBox = modalRoot.querySelector('#modalPreviewBox');
  if (previewBox && currentItem.id && typeof thumbnailLoader?.loadAsset === 'function') {
    void thumbnailLoader.loadAsset(currentItem.id, CANONICAL_THUMB_SIZE).then((url) => {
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
  const ssEditorialLocationInput = modalRoot.querySelector('#modalSsEditorialLocationInput');
  const ssEditorialDateInput = modalRoot.querySelector('#modalSsEditorialDateInput');
  const autosavePill = modalRoot.querySelector('#modalAutosavePill');
  const exifStatusBadgeEl = modalRoot.querySelector('#modalExifStatusBadge');
  const errorBannerHost = modalRoot.querySelector('#modalErrorBannerHost');
  const unsavedGuardHost = modalRoot.querySelector('#modalUnsavedGuardHost');
  const reEmbedBtn = modalRoot.querySelector('#modalReEmbedBtn');

  function hideUnsavedCloseGuard() {
    if (!unsavedGuardHost) {
      return;
    }
    unsavedGuardHost.hidden = true;
    unsavedGuardHost.innerHTML = '';
  }

  function showUnsavedCloseGuard() {
    if (!unsavedGuardHost || closed) {
      return;
    }
    unsavedGuardHost.hidden = false;
    unsavedGuardHost.innerHTML = `
      <div class="modal-inline-confirm-text">
        ${renderIcon('alertTriangle')}
        <span>Could not save your changes. Retry saving or discard edits to close.</span>
      </div>
      <div class="modal-inline-confirm-actions">
        <button type="button" class="btn btn--sm btn--teal" id="modalRetrySaveCloseBtn">Retry &amp; Close</button>
        <button type="button" class="btn btn--sm btn--danger" id="modalDiscardCloseBtn">Discard &amp; Close</button>
      </div>
    `;
    unsavedGuardHost.querySelector('#modalRetrySaveCloseBtn')?.addEventListener('click', () => {
      void requestClose();
    });
    unsavedGuardHost.querySelector('#modalDiscardCloseBtn')?.addEventListener('click', () => {
      finalizeClose();
    });
  }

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
    const enabled = !isLocked && hasOutputFile && !reEmbedding && (sessionModified || retryable);
    reEmbedBtn.disabled = !enabled;
    if (isLocked) {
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
    if (isLocked) {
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
        if (!closed && !dirty && !reEmbedding && !isLocked) {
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
    if (isLocked) {
      return currentItem;
    }
    if (kwMode === 'chips') {
      commitPendingChipInput(false);
    } else if (dirtyFields.has('keywords')) {
      keywordsList = parseKeywordsText(kwRawInput.value);
    }

    const fieldsToSend = new Set(dirtyFields);
    const metaKeysToSend = new Set(dirtyPlatformMeta);
    dirtyFields.clear();
    dirtyPlatformMeta.clear();
    dirty = false;

    if (!reEmbedExif && fieldsToSend.size === 0 && metaKeysToSend.size === 0) {
      return currentItem;
    }

    if (metaKeysToSend.has('adobe_releases') && adobeReleasesInput) {
      platformMeta.adobe_releases = adobeReleasesInput.value.trim();
    }
    if (metaKeysToSend.has('shutterstock_editorial_location') && ssEditorialLocationInput) {
      platformMeta.shutterstock_editorial_location = ssEditorialLocationInput.value.trim();
    }
    if (metaKeysToSend.has('shutterstock_editorial_date') && ssEditorialDateInput) {
      platformMeta.shutterstock_editorial_date = ssEditorialDateInput.value.trim();
    }
    setAutosavePillState('saving', reEmbedExif ? 'Embedding EXIF...' : 'Saving...');

    const payload = {
      re_embed_exif: Boolean(reEmbedExif)
    };
    if (fieldsToSend.has('title')) {
      payload.title = titleInput.value.trim();
    }
    if (fieldsToSend.has('description')) {
      payload.description = descInput.value.trim();
    }
    if (fieldsToSend.has('keywords')) {
      payload.keywords = [...keywordsList];
    }
    if (fieldsToSend.has('adobe_category_id')) {
      payload.adobe_category_id = adobeSelect.getValue();
    }
    if (fieldsToSend.has('shutterstock_category')) {
      payload.shutterstock_category = ssSelect.getValue();
    }
    if (metaKeysToSend.size > 0) {
      const metaPatch = {};
      for (const metaKey of metaKeysToSend) {
        metaPatch[metaKey] = platformMeta[metaKey];
      }
      payload.platform_meta = metaPatch;
    }

    let updated;
    try {
      updated = await api.patchAsset(currentItem.id, payload);
    } catch (err) {
      for (const fieldName of fieldsToSend) {
        dirtyFields.add(fieldName);
      }
      for (const metaKey of metaKeysToSend) {
        dirtyPlatformMeta.add(metaKey);
      }
      dirty = true;
      throw err;
    }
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
          hideUnsavedCloseGuard();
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

  function markFieldDirty(fieldName, immediate = false) {
    if (isLocked || closed) {
      return;
    }
    if (fieldName) {
      dirtyFields.add(fieldName);
    }
    scheduleAutosave(immediate);
  }

  function markPlatformMetaDirty(metaKey, immediate = false) {
    if (isLocked || closed) {
      return;
    }
    if (metaKey) {
      dirtyPlatformMeta.add(metaKey);
    }
    scheduleAutosave(immediate);
  }

  function scheduleAutosave(immediate = false) {
    if (isLocked || closed) {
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
      if (!isLocked) {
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
          markFieldDirty('keywords', false);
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
    if (added) {
      dirtyFields.add('keywords');
      if (triggerAutosave) {
        scheduleAutosave(false);
      }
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
      markFieldDirty('keywords', false);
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
        markFieldDirty('keywords', false);
      }
    }
  });

  kwChipInput?.addEventListener('blur', () => {
    commitPendingChipInput(true);
  });

  kwRawInput?.addEventListener('input', () => {
    keywordsList = parseKeywordsText(kwRawInput.value);
    updateCounters();
    markFieldDirty('keywords', false);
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
    disabled: isLocked,
    onChange: () => markFieldDirty('adobe_category_id', true)
  });
  cleanupFns.push(() => adobeSelect.destroy());

  const ssSelect = new CustomSelect(modalRoot.querySelector('#modalSsCatHost'), {
    id: 'modalSsCatSelect',
    items: [{ value: '', label: 'None' }, ...ssCategories.map((c) => ({ value: c, label: c }))],
    value: String(currentItem.shutterstock_category || ''),
    placeholder: 'Select category',
    searchable: true,
    disabled: isLocked,
    onChange: () => markFieldDirty('shutterstock_category', true)
  });
  cleanupFns.push(() => ssSelect.destroy());

  function syncSsEditorialInputs() {
    const isDisabled = isLocked || platformMeta.shutterstock_editorial !== 'yes';
    if (ssEditorialLocationInput) {
      ssEditorialLocationInput.disabled = isDisabled;
    }
    if (ssEditorialDateInput) {
      ssEditorialDateInput.disabled = isDisabled;
    }
  }

  const ssEditorialSelect = new CustomSelect(modalRoot.querySelector('#modalSsEditorialHost'), {
    id: 'modalSsEditorialSelect',
    items: YES_NO_OPTIONS,
    value: platformMeta.shutterstock_editorial,
    disabled: isLocked,
    onChange: (val) => {
      platformMeta.shutterstock_editorial = val || 'no';
      syncSsEditorialInputs();
      markPlatformMetaDirty('shutterstock_editorial', true);
    }
  });
  cleanupFns.push(() => ssEditorialSelect.destroy());

  const ssMatureSelect = new CustomSelect(modalRoot.querySelector('#modalSsMatureHost'), {
    id: 'modalSsMatureSelect',
    items: YES_NO_OPTIONS,
    value: platformMeta.shutterstock_mature,
    disabled: isLocked,
    onChange: (val) => {
      platformMeta.shutterstock_mature = val || 'no';
      markPlatformMetaDirty('shutterstock_mature', true);
    }
  });
  cleanupFns.push(() => ssMatureSelect.destroy());

  const ssIllustrationSelect = new CustomSelect(modalRoot.querySelector('#modalSsIllustrationHost'), {
    id: 'modalSsIllustrationSelect',
    items: YES_NO_OPTIONS,
    value: platformMeta.shutterstock_illustration,
    disabled: isLocked,
    onChange: (val) => {
      platformMeta.shutterstock_illustration = val || 'no';
      markPlatformMetaDirty('shutterstock_illustration', true);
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
    disabled: isLocked,
    onChange: (val) => {
      platformMeta.country_123rf = (val || 'ID').toUpperCase();
      markPlatformMetaDirty('country_123rf', true);
    }
  });
  cleanupFns.push(() => country123rfSelect.destroy());

  const vecteezyLicenseSelect = new CustomSelect(modalRoot.querySelector('#modalVecteezyLicenseHost'), {
    id: 'modalVecteezyLicenseSelect',
    items: VECTEEZY_LICENSES.map((val) => ({ value: val, label: val })),
    value: platformMeta.vecteezy_license,
    disabled: isLocked,
    onChange: (val) => {
      platformMeta.vecteezy_license = val || 'pro';
      markPlatformMetaDirty('vecteezy_license', true);
    }
  });
  cleanupFns.push(() => vecteezyLicenseSelect.destroy());

  const dpNuditySelect = new CustomSelect(modalRoot.querySelector('#modalDpNudityHost'), {
    id: 'modalDpNuditySelect',
    items: YES_NO_OPTIONS,
    value: platformMeta.depositphotos_nudity,
    disabled: isLocked,
    onChange: (val) => {
      platformMeta.depositphotos_nudity = val || 'no';
      markPlatformMetaDirty('depositphotos_nudity', true);
    }
  });
  cleanupFns.push(() => dpNuditySelect.destroy());

  const dpEditorialSelect = new CustomSelect(modalRoot.querySelector('#modalDpEditorialHost'), {
    id: 'modalDpEditorialSelect',
    items: YES_NO_OPTIONS,
    value: platformMeta.depositphotos_editorial,
    disabled: isLocked,
    onChange: (val) => {
      platformMeta.depositphotos_editorial = val || 'no';
      markPlatformMetaDirty('depositphotos_editorial', true);
    }
  });
  cleanupFns.push(() => dpEditorialSelect.destroy());

  const miriTierSelect = new CustomSelect(modalRoot.querySelector('#modalMiriTierHost'), {
    id: 'modalMiriTierSelect',
    items: MIRICANVAS_TIERS.map((val) => ({ value: val, label: val })),
    value: platformMeta.miricanvas_tier,
    disabled: isLocked,
    onChange: (val) => {
      platformMeta.miricanvas_tier = val || 'Premium';
      markPlatformMetaDirty('miricanvas_tier', true);
    }
  });
  cleanupFns.push(() => miriTierSelect.destroy());

  const miriContentTypeSelect = new CustomSelect(modalRoot.querySelector('#modalMiriContentTypeHost'), {
    id: 'modalMiriContentTypeSelect',
    items: MIRICANVAS_CONTENT_TYPES.map((val) => ({ value: val, label: val })),
    value: platformMeta.miricanvas_content_type,
    disabled: isLocked,
    onChange: (val) => {
      platformMeta.miricanvas_content_type = val || 'None';
      markPlatformMetaDirty('miricanvas_content_type', true);
    }
  });
  cleanupFns.push(() => miriContentTypeSelect.destroy());

  const modalSelects = [
    adobeSelect,
    ssSelect,
    ssEditorialSelect,
    ssMatureSelect,
    ssIllustrationSelect,
    country123rfSelect,
    vecteezyLicenseSelect,
    dpNuditySelect,
    dpEditorialSelect,
    miriTierSelect,
    miriContentTypeSelect
  ];

  function applyLockState(nextLocked) {
    const normalized = Boolean(nextLocked);
    if (normalized === isLocked || closed) {
      return;
    }
    isLocked = normalized;
    if (isLocked) {
      clearSaveTimer();
      CustomSelect.closeAll();
    }
    const lockBanner = modalRoot.querySelector('#modalJobLockedBanner');
    if (lockBanner) {
      lockBanner.hidden = !isLocked;
    }
    if (titleInput) {
      titleInput.disabled = isLocked;
    }
    if (descInput) {
      descInput.disabled = isLocked;
    }
    if (kwChipInput) {
      kwChipInput.disabled = isLocked;
    }
    if (kwRawInput) {
      kwRawInput.disabled = isLocked;
    }
    if (adobeReleasesInput) {
      adobeReleasesInput.disabled = isLocked;
    }
    for (const sel of modalSelects) {
      sel?.setDisabled?.(isLocked);
    }
    syncSsEditorialInputs();
    renderKeywordChips();
    syncReEmbedButtonState();
    if (isLocked) {
      setAutosavePillState('idle', 'Read-only');
    } else if (autosavePill?.textContent === 'Read-only') {
      setAutosavePillState('idle', '');
    }
  }

  if (typeof store?.subscribe === 'function') {
    const unsubLock = store.subscribe((nextState) => {
      if (closed) {
        return;
      }
      applyLockState(resolveModalTargetJobLocked(nextState, targetJobId, isLocked));
    });
    cleanupFns.push(unsubLock);
  }

  titleInput.addEventListener('input', () => {
    updateCounters();
    markFieldDirty('title', false);
  });
  descInput.addEventListener('input', () => {
    updateCounters();
    markFieldDirty('description', false);
  });
  adobeReleasesInput?.addEventListener('input', () => {
    platformMeta.adobe_releases = adobeReleasesInput.value.trim();
    markPlatformMetaDirty('adobe_releases', false);
  });
  ssEditorialLocationInput?.addEventListener('input', () => {
    platformMeta.shutterstock_editorial_location = ssEditorialLocationInput.value.trim();
    markPlatformMetaDirty('shutterstock_editorial_location', false);
  });
  ssEditorialDateInput?.addEventListener('input', () => {
    platformMeta.shutterstock_editorial_date = ssEditorialDateInput.value.trim();
    markPlatformMetaDirty('shutterstock_editorial_date', false);
  });
  ssEditorialDateInput?.addEventListener('change', () => {
    const nextVal = ssEditorialDateInput.value.trim();
    if (nextVal !== platformMeta.shutterstock_editorial_date) {
      platformMeta.shutterstock_editorial_date = nextVal;
      markPlatformMetaDirty('shutterstock_editorial_date', true);
    } else if (dirty) {
      scheduleAutosave(true);
    }
  });

  renderKeywordChips();

  modalRoot.querySelector('#modalOpenFileBtn')?.addEventListener('click', async () => {
    const targetPath = currentItem.output_path || currentItem.source_path;
    if (!targetPath || typeof window.rjMeta?.openPath !== 'function') {
      return;
    }
    try {
      const opened = await window.rjMeta.openPath(targetPath);
      if (opened === false) {
        showToast('Unable to open file on disk', 'warning');
      }
    } catch {
      showToast('Unable to open file on disk', 'warning');
    }
  });

  modalRoot.querySelector('#modalRevealFileBtn')?.addEventListener('click', async () => {
    const targetPath = currentItem.output_path || currentItem.source_path;
    if (!targetPath || typeof window.rjMeta?.showItemInFolder !== 'function') {
      return;
    }
    try {
      const revealed = await window.rjMeta.showItemInFolder(targetPath);
      if (revealed === false) {
        showToast('Unable to reveal file on disk', 'warning');
      }
    } catch {
      showToast('Unable to reveal file on disk', 'warning');
    }
  });

  function finalizeClose() {
    if (closed) {
      return;
    }
    closed = true;
    closing = false;
    clearSaveTimer();
    clearSavedHideTimer();
    document.removeEventListener('keydown', onKeyDown);
    modalRoot.removeEventListener('click', onBackdropClick);
    cleanupFns.forEach((fn) => fn());
    modalRoot.innerHTML = '';
    modalRoot.hidden = true;
    releaseFocusTrap();
  }

  async function requestClose(options = {}) {
    if (closed || closing || reEmbedding) {
      return;
    }
    if (options?.force) {
      finalizeClose();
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
      finalizeClose();
    } catch {
      closing = false;
      showUnsavedCloseGuard();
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
    if (reEmbedding || isLocked || closed) {
      return;
    }
    const retryable = isRetryableExifStatus(currentItem?.exif_status);
    if (!hasOutputFile || (!sessionModified && !retryable)) {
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
    close: (opts) => requestClose(opts),
    flush: () => flushAutosave({ reEmbedExif: false })
  };
}

/**
 * Open the single-column Multi-Select Bulk Metadata Editor modal across N selected assets.
 * Preserves untouched fields via pristine tracking, splits keywords into All vs Some groups,
 * and requires explicit Apply confirmation instead of debounced autosave.
 */
export function openBulkItemDetailModal({
  items = [],
  settings = {},
  api,
  thumbnailLoader,
  jobLocked = false,
  store = null,
  jobId = null,
  onSaved,
  onApplied,
  onReEmbedded
} = {}) {
  const selectedItems = (Array.isArray(items) ? items : []).filter((it) => it && it.id !== undefined);
  if (selectedItems.length === 0) {
    return null;
  }
  if (selectedItems.length === 1) {
    return openItemDetailModal({
      item: selectedItems[0],
      settings,
      api,
      thumbnailLoader,
      jobLocked,
      store,
      jobId,
      onSaved
    });
  }

  const modalRoot = document.getElementById('modalRoot');
  if (!modalRoot) {
    return null;
  }

  const targetJobId = jobId ?? selectedItems[0]?.job_id ?? null;
  let isLocked = store?.getState
    ? resolveModalTargetJobLocked(store.getState(), targetJobId, jobLocked)
    : Boolean(jobLocked);

  const triggerEl = captureModalTrigger(modalRoot);
  const cleanupFns = [];
  const itemIds = selectedItems.map((it) => it.id);
  const itemCount = selectedItems.length;
  let closed = false;
  let applying = false;
  let reEmbedding = false;
  let releaseFocusTrap = () => {};
  let kwMode = 'chips';
  let rawKeywordsDirty = false;
  const dirtyFields = new Set();

  const resolvedMetas = selectedItems.map((it) => resolveItemPlatformMeta(it, settings));
  const titleSummary = summarizeBulkText(selectedItems.map((it) => it.title || ''));
  const descSummary = summarizeBulkText(selectedItems.map((it) => it.description || ''));
  const adobeCatSummary = summarizeBulkText(selectedItems.map((it) => String(it.adobe_category_id || '')));
  const ssCatSummary = summarizeBulkText(selectedItems.map((it) => String(it.shutterstock_category || '')));
  const metaSummaries = {
    adobe_releases: summarizeBulkText(resolvedMetas.map((m) => m.adobe_releases)),
    shutterstock_editorial: summarizeBulkText(resolvedMetas.map((m) => m.shutterstock_editorial)),
    shutterstock_editorial_location: summarizeBulkText(
      resolvedMetas.map((m) => m.shutterstock_editorial_location)
    ),
    shutterstock_editorial_date: summarizeBulkText(resolvedMetas.map((m) => m.shutterstock_editorial_date)),
    shutterstock_mature: summarizeBulkText(resolvedMetas.map((m) => m.shutterstock_mature)),
    shutterstock_illustration: summarizeBulkText(resolvedMetas.map((m) => m.shutterstock_illustration)),
    country_123rf: summarizeBulkText(resolvedMetas.map((m) => m.country_123rf)),
    vecteezy_license: summarizeBulkText(resolvedMetas.map((m) => m.vecteezy_license)),
    depositphotos_nudity: summarizeBulkText(resolvedMetas.map((m) => m.depositphotos_nudity)),
    depositphotos_editorial: summarizeBulkText(resolvedMetas.map((m) => m.depositphotos_editorial)),
    miricanvas_tier: summarizeBulkText(resolvedMetas.map((m) => m.miricanvas_tier)),
    miricanvas_content_type: summarizeBulkText(resolvedMetas.map((m) => m.miricanvas_content_type))
  };

  const hasVideo = selectedItems.some((it) => String(it.media_type || '').toLowerCase() === 'video');
  const hasImageOrVector = selectedItems.some((it) => String(it.media_type || '').toLowerCase() !== 'video');
  const mergedSsCats =
    hasVideo && hasImageOrVector
      ? [...new Set([...SHUTTERSTOCK_IMAGE_CATEGORIES, ...SHUTTERSTOCK_VIDEO_CATEGORIES])]
      : hasVideo
        ? SHUTTERSTOCK_VIDEO_CATEGORIES
        : SHUTTERSTOCK_IMAGE_CATEGORIES;

  const hasAnyExifCandidate = selectedItems.some((it) => {
    const rawName = String(it.filename || it.output_path || it.source_path || '').trim();
    const extMatch = rawName.match(/(\.[^.\\/]+)$/);
    const ext = String(it.extension || (extMatch ? extMatch[1] : '')).toLowerCase();
    const isPngOk = ext !== '.png' || Boolean(settings?.embed_png_xmp);
    return Boolean(it.output_path) && !CSV_ONLY_EXIF_EXTENSIONS.has(ext) && isPngOk;
  });

  const { presence: initialKwPresence, allKeywords, someKeywords } = buildBulkKeywordBuckets(selectedItems);
  let allList = [...allKeywords];
  let someList = someKeywords.map((entry) => ({ ...entry }));
  const addedMap = new Map();
  const removedMap = new Map();
  const initialUniformRawKeywords = someKeywords.length === 0 ? allKeywords.join(', ') : '';

  const selectValues = {
    adobe_category_id: adobeCatSummary.value,
    shutterstock_category: ssCatSummary.value,
    shutterstock_editorial: metaSummaries.shutterstock_editorial.value,
    shutterstock_mature: metaSummaries.shutterstock_mature.value,
    shutterstock_illustration: metaSummaries.shutterstock_illustration.value,
    country_123rf: metaSummaries.country_123rf.value,
    vecteezy_license: metaSummaries.vecteezy_license.value,
    depositphotos_nudity: metaSummaries.depositphotos_nudity.value,
    depositphotos_editorial: metaSummaries.depositphotos_editorial.value,
    miricanvas_tier: metaSummaries.miricanvas_tier.value,
    miricanvas_content_type: metaSummaries.miricanvas_content_type.value
  };

  modalRoot.innerHTML = `
    <div class="modal-dialog modal-dialog--bulk" role="dialog" aria-modal="true" aria-labelledby="bulkModalTitle">
      <div class="modal-header">
        <div class="modal-title" id="bulkModalTitle">Metadata Editor — Multiple Items (${itemCount} selected)</div>
        <button type="button" class="btn--ghost btn--sm" id="bulkModalCloseBtn" aria-label="Close modal">
          ${renderIcon('x')}
        </button>
      </div>

      <div class="modal-body modal-body--split">
        <div class="bulk-modal-pane">
          <div class="banner banner--info" id="bulkModalInfoBanner">
            ${renderIcon('info')}
            <span>Changes made below will affect <strong>${itemCount} selected assets</strong>. Untouched fields stay unchanged per asset.</span>
          </div>
          <div class="banner banner--warning" id="bulkModalJobLockedBanner" ${isLocked ? '' : 'hidden'}>
            ${renderIcon('alertTriangle')}
            <span>This job is currently running. Stop the job before editing metadata or re-embedding EXIF.</span>
          </div>
          <div id="bulkModalExifBannerHost" hidden></div>

          <div class="field-group">
            <label class="field-label" for="bulkModalTitleInput">
              <span>Title</span>
              ${titleSummary.mixed ? '<span class="badge badge--neutral">Multiple values</span>' : ''}
            </label>
            <input
              type="text"
              class="input-control${titleSummary.mixed ? ' is-mixed' : ''}"
              id="bulkModalTitleInput"
              placeholder="${titleSummary.mixed ? 'Multiple values' : 'Enter title...'}"
              value="${escapeHtml(titleSummary.value)}"
              ${isLocked ? 'disabled' : ''}
            />
          </div>

          <div class="field-group">
            <label class="field-label" for="bulkModalDescInput">
              <span>Description</span>
              ${descSummary.mixed ? '<span class="badge badge--neutral">Multiple values</span>' : ''}
            </label>
            <textarea
              class="textarea-control${descSummary.mixed ? ' is-mixed' : ''}"
              id="bulkModalDescInput"
              rows="3"
              placeholder="${descSummary.mixed ? 'Multiple values' : 'Enter description...'}"
              ${isLocked ? 'disabled' : ''}
            >${escapeHtml(descSummary.value)}</textarea>
          </div>

          <div class="field-group">
            <div class="field-label">
              <span>Keywords</span>
              <div id="bulkModalKwModeHost" style="width:185px;"></div>
            </div>
            <div id="bulkModalKwChipsMode">
              <input
                type="text"
                class="input-control"
                id="bulkModalKwChipInput"
                placeholder="Add keyword to all ${itemCount} selected items..."
                ${isLocked ? 'disabled' : ''}
              />
              <div class="bulk-kw-groups">
                <div class="bulk-kw-group" id="bulkKwAllGroup">
                  <div class="bulk-kw-group-head">
                    <span>All selected items have</span>
                    <span class="badge badge--neutral tabular-nums" id="bulkKwAllCount">${allList.length}</span>
                  </div>
                  <div class="bulk-kw-chips-list" id="bulkKwAllChips"></div>
                </div>
                <div class="bulk-kw-group" id="bulkKwSomeGroup">
                  <div class="bulk-kw-group-head">
                    <span>Some selected items have</span>
                    <span class="badge badge--neutral tabular-nums" id="bulkKwSomeCount">${someList.length}</span>
                  </div>
                  <div class="bulk-kw-chips-list" id="bulkKwSomeChips"></div>
                </div>
              </div>
            </div>
            <div id="bulkModalKwRawMode" hidden>
              <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:6px;">
                <span class="badge badge--amber" id="bulkKwRawWarnBadge">Replace all keywords across ${itemCount} items</span>
                <span class="field-hint">Only applied if modified below</span>
              </div>
              <textarea
                class="textarea-control mono${someKeywords.length > 0 ? ' is-mixed' : ''}"
                id="bulkModalKwRawInput"
                rows="4"
                placeholder="Enter comma-separated keywords to replace existing keywords across all ${itemCount} items..."
                ${isLocked ? 'disabled' : ''}
              >${escapeHtml(initialUniformRawKeywords)}</textarea>
            </div>
          </div>

          ${buildPlatformMetaSectionHtml({
            prefix: 'bulkModal',
            adobeReleases: metaSummaries.adobe_releases.value,
            adobeReleasesMixed: metaSummaries.adobe_releases.mixed,
            ssEditorial: metaSummaries.shutterstock_editorial.value,
            ssEditorialMixed: metaSummaries.shutterstock_editorial.mixed,
            ssEditorialLocation: metaSummaries.shutterstock_editorial_location.value,
            ssEditorialLocationMixed: metaSummaries.shutterstock_editorial_location.mixed,
            ssEditorialDate: metaSummaries.shutterstock_editorial_date.value,
            ssEditorialDateMixed: metaSummaries.shutterstock_editorial_date.mixed,
            jobLocked: isLocked
          })}
        </div>
      </div>

      <div id="bulkModalConfirmHost" class="modal-inline-confirm" hidden></div>

      <div class="modal-footer" style="justify-content:flex-end;">
        <button
          type="button"
          class="btn"
          id="bulkModalReEmbedBtn"
          style="margin-right:auto;"
          ${isLocked || !hasAnyExifCandidate ? 'disabled' : ''}
        >
          ${renderIcon('sparkles')}<span>Re-embed EXIF (Optional)</span>
        </button>
        <button type="button" class="btn" id="bulkModalCancelBtn">Cancel</button>
        <button type="button" class="btn btn--teal" id="bulkModalApplyBtn" disabled>
          Apply to ${itemCount} Items
        </button>
      </div>
    </div>
  `;

  modalRoot.hidden = false;
  releaseFocusTrap = installModalFocusTrap(modalRoot, { restoreFocusTo: triggerEl });

  const titleInput = modalRoot.querySelector('#bulkModalTitleInput');
  const descInput = modalRoot.querySelector('#bulkModalDescInput');
  const adobeReleasesInput = modalRoot.querySelector('#bulkModalAdobeReleasesInput');
  const ssEditorialLocationInput = modalRoot.querySelector('#bulkModalSsEditorialLocationInput');
  const ssEditorialDateInput = modalRoot.querySelector('#bulkModalSsEditorialDateInput');
  const chipInput = modalRoot.querySelector('#bulkModalKwChipInput');
  const rawInput = modalRoot.querySelector('#bulkModalKwRawInput');
  const chipsModeEl = modalRoot.querySelector('#bulkModalKwChipsMode');
  const rawModeEl = modalRoot.querySelector('#bulkModalKwRawMode');
  const allChipsEl = modalRoot.querySelector('#bulkKwAllChips');
  const someChipsEl = modalRoot.querySelector('#bulkKwSomeChips');
  const allCountEl = modalRoot.querySelector('#bulkKwAllCount');
  const someCountEl = modalRoot.querySelector('#bulkKwSomeCount');
  const applyBtn = modalRoot.querySelector('#bulkModalApplyBtn');
  const cancelBtn = modalRoot.querySelector('#bulkModalCancelBtn');
  const reEmbedBtn = modalRoot.querySelector('#bulkModalReEmbedBtn');
  const exifBannerHost = modalRoot.querySelector('#bulkModalExifBannerHost');
  const confirmHost = modalRoot.querySelector('#bulkModalConfirmHost');
  let activeConfirmKind = '';

  function hideInlineConfirm() {
    activeConfirmKind = '';
    if (!confirmHost) {
      return;
    }
    confirmHost.hidden = true;
    confirmHost.classList.remove('modal-inline-confirm--danger');
    confirmHost.removeAttribute('data-confirm-kind');
    confirmHost.innerHTML = '';
  }

  function showInlineConfirm({
    kind = 'close',
    tone = 'warning',
    message = '',
    cancelLabel = 'Cancel',
    confirmLabel = 'Confirm',
    confirmVariant = 'warning',
    onCancel,
    onConfirm
  }) {
    if (!confirmHost || closed) {
      return;
    }
    activeConfirmKind = kind;
    confirmHost.hidden = false;
    confirmHost.classList.toggle('modal-inline-confirm--danger', tone === 'danger');
    confirmHost.setAttribute('data-confirm-kind', kind);
    const confirmCls = confirmVariant === 'danger' ? 'btn btn--sm btn--danger' : 'btn btn--sm btn--warning';
    confirmHost.innerHTML = `
      <div class="modal-inline-confirm-text">
        ${renderIcon('alertTriangle')}
        <span id="bulkModalConfirmMessage">${escapeHtml(message)}</span>
      </div>
      <div class="modal-inline-confirm-actions">
        <button type="button" class="btn btn--sm" id="bulkModalConfirmCancelBtn">${escapeHtml(cancelLabel)}</button>
        <button type="button" class="${confirmCls}" id="bulkModalConfirmProceedBtn">${escapeHtml(confirmLabel)}</button>
      </div>
    `;
    confirmHost.querySelector('#bulkModalConfirmCancelBtn')?.addEventListener('click', () => {
      hideInlineConfirm();
      onCancel?.();
    });
    confirmHost.querySelector('#bulkModalConfirmProceedBtn')?.addEventListener('click', () => {
      hideInlineConfirm();
      onConfirm?.();
    });
  }

  function buildDirtyBulkPatch() {
    const patch = {};
    if (dirtyFields.has('title')) {
      patch.title = titleInput?.value ?? '';
    }
    if (dirtyFields.has('description')) {
      patch.description = descInput?.value ?? '';
    }
    if (dirtyFields.has('adobe_category_id')) {
      patch.adobe_category_id = selectValues.adobe_category_id;
    }
    if (dirtyFields.has('shutterstock_category')) {
      patch.shutterstock_category = selectValues.shutterstock_category;
    }
    const platformMetaPatch = {};
    if (dirtyFields.has('adobe_releases')) {
      platformMetaPatch.adobe_releases = adobeReleasesInput?.value ?? '';
    }
    if (dirtyFields.has('shutterstock_editorial_location')) {
      platformMetaPatch.shutterstock_editorial_location = (ssEditorialLocationInput?.value ?? '').trim();
    }
    if (dirtyFields.has('shutterstock_editorial_date')) {
      platformMetaPatch.shutterstock_editorial_date = (ssEditorialDateInput?.value ?? '').trim();
    }
    for (const metaKey of [
      'shutterstock_editorial',
      'shutterstock_mature',
      'shutterstock_illustration',
      'country_123rf',
      'vecteezy_license',
      'depositphotos_nudity',
      'depositphotos_editorial',
      'miricanvas_tier',
      'miricanvas_content_type'
    ]) {
      if (dirtyFields.has(metaKey)) {
        platformMetaPatch[metaKey] = selectValues[metaKey];
      }
    }
    if (Object.keys(platformMetaPatch).length > 0) {
      patch.platform_meta = platformMetaPatch;
    }
    if (kwMode === 'raw') {
      if (rawKeywordsDirty) {
        patch.replace_keywords = parseKeywordsText(rawInput?.value || '');
      }
    } else {
      const removeList = Array.from(removedMap.values());
      const addList = Array.from(addedMap.values());
      if (removeList.length > 0) {
        patch.remove_keywords = removeList;
      }
      if (addList.length > 0) {
        patch.add_keywords = addList;
      }
    }
    return patch;
  }

  function hasDirtyChipsEdits() {
    return addedMap.size > 0 || removedMap.size > 0 || Boolean(chipInput?.value?.trim());
  }

  function hasDirtyRawEdits() {
    return Boolean(rawKeywordsDirty);
  }

  function hasPendingBulkEdits() {
    const patch = buildDirtyBulkPatch();
    return Object.keys(patch).length > 0 || hasDirtyChipsEdits() || hasDirtyRawEdits();
  }

  function syncFooterButtons() {
    const hasDirty = hasPendingBulkEdits();
    if (applyBtn) {
      applyBtn.disabled = isLocked || applying || reEmbedding || !hasDirty;
      applyBtn.textContent = applying ? 'Applying...' : `Apply to ${itemCount} Items`;
    }
    if (reEmbedBtn) {
      const reEmbedDisabled = isLocked || applying || reEmbedding || !hasAnyExifCandidate || hasDirty;
      reEmbedBtn.disabled = reEmbedDisabled;
      if (isLocked) {
        reEmbedBtn.title = 'Stop the active job before re-embedding EXIF';
      } else if (!hasAnyExifCandidate) {
        reEmbedBtn.title = 'No selected items support EXIF embedding';
      } else if (hasDirty) {
        reEmbedBtn.title = 'Apply pending changes first before re-embedding EXIF';
      } else {
        reEmbedBtn.removeAttribute('title');
      }
      reEmbedBtn.innerHTML = `${renderIcon('sparkles')}<span>${
        reEmbedding ? 'Re-embedding EXIF...' : 'Re-embed EXIF (Optional)'
      }</span>`;
    }
  }

  function promoteOrAddKeyword(rawValue) {
    const tokens = String(rawValue || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (tokens.length === 0) {
      return false;
    }
    let changed = false;
    for (const token of tokens) {
      const lower = token.toLowerCase();
      removedMap.delete(lower);
      const prevSomeIdx = someList.findIndex((entry) => entry.lower === lower);
      if (prevSomeIdx >= 0) {
        someList.splice(prevSomeIdx, 1);
      }
      if (!allList.some((existing) => existing.toLowerCase() === lower)) {
        allList.push(token);
      }
      addedMap.set(lower, token);
      changed = true;
    }
    return changed;
  }

  function removeBulkKeyword(label, bucket) {
    const lower = String(label || '').trim().toLowerCase();
    if (!lower) {
      return;
    }
    if (bucket === 'all') {
      allList = allList.filter((kw) => kw.toLowerCase() !== lower);
    } else {
      someList = someList.filter((entry) => entry.lower !== lower);
    }
    addedMap.delete(lower);
    if (initialKwPresence.has(lower)) {
      removedMap.set(lower, label);
    }
    renderBulkKeywordGroups();
    syncFooterButtons();
  }

  function renderBulkKeywordGroups() {
    if (allCountEl) {
      allCountEl.textContent = String(allList.length);
    }
    if (someCountEl) {
      someCountEl.textContent = String(someList.length);
    }
    if (allChipsEl) {
      if (allList.length === 0) {
        allChipsEl.innerHTML = '<span class="field-hint">None</span>';
      } else {
        allChipsEl.innerHTML = allList
          .map(
            (kw) => `
          <span class="kw-chip" data-bulk-kw-all="${escapeHtml(kw)}">
            <span>${escapeHtml(kw)}</span>
            ${
              isLocked
                ? ''
                : `<button type="button" class="kw-chip-remove" data-remove-all-kw="${escapeHtml(kw)}" aria-label="Remove ${escapeHtml(kw)} from all items">x</button>`
            }
          </span>
        `
          )
          .join('');
        allChipsEl.querySelectorAll('[data-remove-all-kw]').forEach((btn) => {
          btn.addEventListener('click', (evt) => {
            evt.stopPropagation();
            removeBulkKeyword(btn.dataset.removeAllKw || '', 'all');
          });
        });
      }
    }
    if (someChipsEl) {
      if (someList.length === 0) {
        someChipsEl.innerHTML = '<span class="field-hint">None</span>';
      } else {
        someChipsEl.innerHTML = someList
          .map(
            (entry) => `
          <span class="kw-chip kw-chip--partial" data-bulk-kw-some="${escapeHtml(entry.label)}">
            <span>${escapeHtml(entry.label)}</span>
            <span class="kw-chip-count tabular-nums">${entry.count}/${itemCount}</span>
            ${
              isLocked
                ? ''
                : `<button type="button" class="kw-chip-promote" data-promote-some-kw="${escapeHtml(entry.label)}" title="Apply to all ${itemCount} items" aria-label="Apply ${escapeHtml(entry.label)} to all items">+</button><button type="button" class="kw-chip-remove" data-remove-some-kw="${escapeHtml(entry.label)}" aria-label="Remove ${escapeHtml(entry.label)} from containing items">x</button>`
            }
          </span>
        `
          )
          .join('');
        someChipsEl.querySelectorAll('[data-promote-some-kw]').forEach((btn) => {
          btn.addEventListener('click', (evt) => {
            evt.stopPropagation();
            if (promoteOrAddKeyword(btn.dataset.promoteSomeKw || '')) {
              renderBulkKeywordGroups();
              syncFooterButtons();
            }
          });
        });
        someChipsEl.querySelectorAll('[data-remove-some-kw]').forEach((btn) => {
          btn.addEventListener('click', (evt) => {
            evt.stopPropagation();
            removeBulkKeyword(btn.dataset.removeSomeKw || '', 'some');
          });
        });
      }
    }
  }

  function flushPendingChipInput() {
    if (kwMode !== 'chips' || !chipInput) {
      return false;
    }
    const val = chipInput.value.trim();
    if (!val) {
      return false;
    }
    const added = promoteOrAddKeyword(val);
    chipInput.value = '';
    if (added) {
      renderBulkKeywordGroups();
    }
    syncFooterButtons();
    return added;
  }

  function applyKeywordMode(nextMode) {
    kwMode = nextMode === 'raw' ? 'raw' : 'chips';
    kwModeSeg.setValue(kwMode, true);
    if (chipsModeEl) {
      chipsModeEl.hidden = kwMode !== 'chips';
    }
    if (rawModeEl) {
      rawModeEl.hidden = kwMode !== 'raw';
    }
    syncFooterButtons();
  }

  function resetChipsEdits() {
    addedMap.clear();
    removedMap.clear();
    allList = [...allKeywords];
    someList = someKeywords.map((entry) => ({ ...entry }));
    if (chipInput) {
      chipInput.value = '';
    }
    renderBulkKeywordGroups();
  }

  function resetRawEdits() {
    rawKeywordsDirty = false;
    if (rawInput) {
      rawInput.value = initialUniformRawKeywords;
      rawInput.classList.toggle('is-mixed', someKeywords.length > 0);
    }
  }

  const kwModeSeg = mountSegmentedControl(modalRoot.querySelector('#bulkModalKwModeHost'), {
    items: [
      { value: 'chips', label: 'Chips' },
      { value: 'raw', label: 'Raw CSV' }
    ],
    value: 'chips',
    ariaLabel: 'Bulk keyword editor mode',
    onChange: (nextMode) => {
      const targetMode = nextMode === 'raw' ? 'raw' : 'chips';
      if (targetMode === kwMode) {
        return;
      }
      if (kwMode === 'chips' && targetMode === 'raw') {
        if (!hasDirtyChipsEdits()) {
          hideInlineConfirm();
          applyKeywordMode('raw');
          return;
        }
        kwModeSeg.setValue('chips', true);
        showInlineConfirm({
          kind: 'kw-switch',
          tone: 'warning',
          message: 'Switching to Raw CSV mode will discard your unsaved Chips keyword edits. Continue?',
          cancelLabel: 'Keep Chips Edits',
          confirmLabel: 'Discard & Switch',
          confirmVariant: 'warning',
          onConfirm: () => {
            resetChipsEdits();
            applyKeywordMode('raw');
          }
        });
        return;
      }
      if (kwMode === 'raw' && targetMode === 'chips') {
        if (!hasDirtyRawEdits()) {
          hideInlineConfirm();
          applyKeywordMode('chips');
          return;
        }
        kwModeSeg.setValue('raw', true);
        showInlineConfirm({
          kind: 'kw-switch',
          tone: 'warning',
          message: 'Switching to Chips mode will discard your unsaved Raw CSV keyword edits. Continue?',
          cancelLabel: 'Keep Raw CSV Edits',
          confirmLabel: 'Discard & Switch',
          confirmVariant: 'warning',
          onConfirm: () => {
            resetRawEdits();
            applyKeywordMode('chips');
          }
        });
      }
    }
  });
  cleanupFns.push(() => kwModeSeg.destroy());

  function syncBulkSsEditorialInputs() {
    const editorialExplicitNo =
      (!metaSummaries.shutterstock_editorial.mixed || dirtyFields.has('shutterstock_editorial')) &&
      selectValues.shutterstock_editorial === 'no';
    const isDisabled = isLocked || editorialExplicitNo;
    if (ssEditorialLocationInput) {
      ssEditorialLocationInput.disabled = isDisabled;
    }
    if (ssEditorialDateInput) {
      ssEditorialDateInput.disabled = isDisabled;
    }
  }

  const bulkSelects = [];
  function mountBulkPlatformSelect(hostSelector, fieldKey, baseOptions, summary, extra = {}) {
    const host = modalRoot.querySelector(hostSelector);
    if (!host) {
      return null;
    }
    const itemsList = summary.mixed
      ? [{ value: MIXED_SENTINEL, label: 'Multiple values', disabled: true }, ...baseOptions]
      : [...baseOptions];
    const sel = new CustomSelect(host, {
      items: itemsList,
      value: summary.mixed ? MIXED_SENTINEL : summary.value,
      placeholder: extra.placeholder || 'Select...',
      searchPlaceholder: extra.searchPlaceholder || 'Filter...',
      searchable: Boolean(extra.searchable),
      disabled: isLocked,
      overlay: Boolean(extra.overlay),
      onChange: (nextVal) => {
        if (nextVal === MIXED_SENTINEL) {
          return;
        }
        selectValues[fieldKey] = extra.uppercase
          ? String(nextVal || '').toUpperCase()
          : String(nextVal ?? '');
        dirtyFields.add(fieldKey);
        sel.root?.classList.remove('is-mixed');
        if (fieldKey === 'shutterstock_editorial') {
          syncBulkSsEditorialInputs();
        }
        syncFooterButtons();
      }
    });
    if (summary.mixed) {
      sel.root?.classList.add('is-mixed');
    }
    bulkSelects.push(sel);
    cleanupFns.push(() => sel.destroy());
    return sel;
  }

  mountBulkPlatformSelect(
    '#bulkModalAdobeCatHost',
    'adobe_category_id',
    [{ value: '', label: 'None' }, ...ADOBE_CATEGORIES],
    adobeCatSummary,
    { searchable: true, searchPlaceholder: 'Filter category...', placeholder: 'None' }
  );
  mountBulkPlatformSelect(
    '#bulkModalSsCatHost',
    'shutterstock_category',
    [{ value: '', label: 'None' }, ...mergedSsCats.map((c) => ({ value: c, label: c }))],
    ssCatSummary,
    { searchable: true, searchPlaceholder: 'Filter category...', placeholder: 'None' }
  );
  mountBulkPlatformSelect('#bulkModalSsEditorialHost', 'shutterstock_editorial', YES_NO_OPTIONS, metaSummaries.shutterstock_editorial);
  mountBulkPlatformSelect('#bulkModalSsMatureHost', 'shutterstock_mature', YES_NO_OPTIONS, metaSummaries.shutterstock_mature);
  mountBulkPlatformSelect('#bulkModalSsIllustrationHost', 'shutterstock_illustration', YES_NO_OPTIONS, metaSummaries.shutterstock_illustration);

  const curCountry = metaSummaries.country_123rf.value;
  const countryOptions =
    !metaSummaries.country_123rf.mixed && curCountry && !ISO_3166_COUNTRIES.some((c) => c.value === curCountry)
      ? [{ value: curCountry, label: curCountry }, ...ISO_3166_COUNTRIES]
      : ISO_3166_COUNTRIES;
  mountBulkPlatformSelect(
    '#bulkModalCountry123rfHost',
    'country_123rf',
    countryOptions,
    metaSummaries.country_123rf,
    { searchable: true, searchPlaceholder: 'Search country or code...', placeholder: 'ID', uppercase: true }
  );
  mountBulkPlatformSelect(
    '#bulkModalVecteezyLicenseHost',
    'vecteezy_license',
    VECTEEZY_LICENSES.map((v) => ({ value: v, label: v })),
    metaSummaries.vecteezy_license
  );
  mountBulkPlatformSelect('#bulkModalDpNudityHost', 'depositphotos_nudity', YES_NO_OPTIONS, metaSummaries.depositphotos_nudity);
  mountBulkPlatformSelect('#bulkModalDpEditorialHost', 'depositphotos_editorial', YES_NO_OPTIONS, metaSummaries.depositphotos_editorial);
  mountBulkPlatformSelect(
    '#bulkModalMiriTierHost',
    'miricanvas_tier',
    MIRICANVAS_TIERS.map((t) => ({ value: t, label: t })),
    metaSummaries.miricanvas_tier
  );
  mountBulkPlatformSelect(
    '#bulkModalMiriContentTypeHost',
    'miricanvas_content_type',
    MIRICANVAS_CONTENT_TYPES.map((ct) => ({ value: ct, label: ct })),
    metaSummaries.miricanvas_content_type
  );

  renderBulkKeywordGroups();
  syncFooterButtons();

  function applyBulkLockState(nextLocked) {
    const normalized = Boolean(nextLocked);
    if (normalized === isLocked || closed) {
      return;
    }
    isLocked = normalized;
    if (isLocked) {
      CustomSelect.closeAll();
    }
    const lockBanner = modalRoot.querySelector('#bulkModalJobLockedBanner');
    if (lockBanner) {
      lockBanner.hidden = !isLocked;
    }
    if (titleInput) {
      titleInput.disabled = isLocked;
    }
    if (descInput) {
      descInput.disabled = isLocked;
    }
    if (chipInput) {
      chipInput.disabled = isLocked;
    }
    if (rawInput) {
      rawInput.disabled = isLocked;
    }
    if (adobeReleasesInput) {
      adobeReleasesInput.disabled = isLocked;
    }
    for (const sel of bulkSelects) {
      sel?.setDisabled?.(isLocked);
    }
    syncBulkSsEditorialInputs();
    renderBulkKeywordGroups();
    syncFooterButtons();
  }

  if (typeof store?.subscribe === 'function') {
    const unsubLock = store.subscribe((nextState) => {
      if (closed) {
        return;
      }
      applyBulkLockState(resolveModalTargetJobLocked(nextState, targetJobId, isLocked));
    });
    cleanupFns.push(unsubLock);
  }

  titleInput?.addEventListener('input', () => {
    dirtyFields.add('title');
    titleInput.classList.remove('is-mixed');
    syncFooterButtons();
  });
  descInput?.addEventListener('input', () => {
    dirtyFields.add('description');
    descInput.classList.remove('is-mixed');
    syncFooterButtons();
  });
  adobeReleasesInput?.addEventListener('input', () => {
    dirtyFields.add('adobe_releases');
    adobeReleasesInput.classList.remove('is-mixed');
    syncFooterButtons();
  });
  ssEditorialLocationInput?.addEventListener('input', () => {
    dirtyFields.add('shutterstock_editorial_location');
    ssEditorialLocationInput.classList.remove('is-mixed');
    syncFooterButtons();
  });
  ssEditorialDateInput?.addEventListener('input', () => {
    dirtyFields.add('shutterstock_editorial_date');
    ssEditorialDateInput.classList.remove('is-mixed');
    syncFooterButtons();
  });
  ssEditorialDateInput?.addEventListener('change', () => {
    dirtyFields.add('shutterstock_editorial_date');
    ssEditorialDateInput.classList.remove('is-mixed');
    syncFooterButtons();
  });

  chipInput?.addEventListener('keydown', (evt) => {
    if (evt.key === 'Enter' || evt.key === ',') {
      evt.preventDefault();
      flushPendingChipInput();
    }
  });
  chipInput?.addEventListener('input', () => {
    if (chipInput.value.includes(',')) {
      flushPendingChipInput();
    } else {
      syncFooterButtons();
    }
  });

  rawInput?.addEventListener('input', () => {
    rawKeywordsDirty = true;
    rawInput.classList.remove('is-mixed');
    syncFooterButtons();
  });

  function finalizeClose() {
    if (closed) {
      return;
    }
    closed = true;
    activeConfirmKind = '';
    CustomSelect.closeAll();
    cleanupFns.forEach((fn) => fn());
    document.removeEventListener('keydown', onKeyDown);
    modalRoot.removeEventListener('click', onBackdropClick);
    modalRoot.innerHTML = '';
    modalRoot.hidden = true;
    releaseFocusTrap();
  }

  function requestClose(options = {}) {
    if (closed || applying || reEmbedding) {
      return;
    }
    if (options?.force || !hasPendingBulkEdits()) {
      finalizeClose();
      return;
    }
    showInlineConfirm({
      kind: 'close',
      tone: 'danger',
      message: `You have unsaved bulk changes for ${itemCount} selected items. Discard changes and close?`,
      cancelLabel: 'Keep Editing',
      confirmLabel: 'Discard Changes',
      confirmVariant: 'danger',
      onConfirm: () => {
        finalizeClose();
      }
    });
  }

  const onKeyDown = (evt) => {
    if (evt.key !== 'Escape' || evt.defaultPrevented || applying || reEmbedding) {
      return;
    }
    if ([...CustomSelect.instances].some((inst) => inst.isOpen)) {
      CustomSelect.closeAll();
      return;
    }
    if (activeConfirmKind) {
      hideInlineConfirm();
      return;
    }
    requestClose();
  };

  const onBackdropClick = (evt) => {
    if (evt.target === modalRoot && !applying && !reEmbedding) {
      requestClose();
    }
  };

  document.addEventListener('keydown', onKeyDown);
  modalRoot.addEventListener('click', onBackdropClick);
  modalRoot.querySelector('#bulkModalCloseBtn')?.addEventListener('click', () => {
    if (!applying && !reEmbedding) {
      requestClose();
    }
  });
  cancelBtn?.addEventListener('click', () => {
    if (!applying && !reEmbedding) {
      requestClose();
    }
  });

  applyBtn?.addEventListener('click', async () => {
    if (closed || applying || reEmbedding || isLocked) {
      return;
    }
    hideInlineConfirm();
    flushPendingChipInput();
    const patch = buildDirtyBulkPatch();
    if (Object.keys(patch).length === 0) {
      return;
    }
    applying = true;
    syncFooterButtons();
    try {
      const res = await api.bulkPatchAssets(itemIds, patch);
      const updatedItems = Array.isArray(res?.items) ? res.items : [];
      onApplied?.(updatedItems);
      onSaved?.(updatedItems);
      const count = res?.updated_count ?? itemCount;
      showToast(`Applied changes to ${count} selected item(s)`, 'success');
      applying = false;
      finalizeClose();
    } catch (err) {
      applying = false;
      showToast(err?.detail || err?.message || 'Failed to apply bulk metadata changes', 'error');
      syncFooterButtons();
    }
  });

  reEmbedBtn?.addEventListener('click', async () => {
    if (closed || applying || reEmbedding || isLocked || !hasAnyExifCandidate || hasPendingBulkEdits()) {
      return;
    }
    reEmbedding = true;
    syncFooterButtons();
    try {
      const res = await api.bulkReEmbedAssetsExif(itemIds);
      const embedded = Number(res?.embedded || 0);
      const skipped = Number(res?.skipped || 0);
      const failed = Number(res?.failed || 0);
      const updatedItems = Array.isArray(res?.items) ? res.items : [];
      onReEmbedded?.(updatedItems);
      if (exifBannerHost) {
        const tone = failed > 0 ? 'banner--warning' : 'banner--success';
        exifBannerHost.hidden = false;
        exifBannerHost.innerHTML = `
          <div class="banner ${tone}">
            ${renderIcon(failed > 0 ? 'alertTriangle' : 'check')}
            <span>Batch EXIF re-embed finished: <strong>${embedded}</strong> embedded, <strong>${skipped}</strong> skipped, <strong>${failed}</strong> failed.</span>
          </div>
        `;
      }
      showToast(
        `Batch EXIF complete: ${embedded} embedded, ${skipped} skipped, ${failed} failed`,
        failed > 0 ? 'warning' : 'success'
      );
    } catch (err) {
      showToast(err?.detail || err?.message || 'Batch EXIF re-embedding failed', 'error');
    } finally {
      reEmbedding = false;
      syncFooterButtons();
    }
  });

  return {
    close: (opts) => requestClose(opts),
    getDirtyPatch: () => buildDirtyBulkPatch()
  };
}
