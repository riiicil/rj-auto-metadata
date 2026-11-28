import { renderIcon } from './icons.js';
import { CustomSelect } from './custom_select.js';
import { escapeHtml } from './custom_controls.js';
import { showToast } from './toast.js';
import {
  ADOBE_CATEGORIES,
  SHUTTERSTOCK_IMAGE_CATEGORIES,
  SHUTTERSTOCK_VIDEO_CATEGORIES,
  countWords,
  normalizeStatusBadge,
  parseKeywordsText
} from '../services/validators.js';

function previewFallbackIcon(mediaType) {
  if (mediaType === 'video') {
    return renderIcon('film');
  }
  if (mediaType === 'vector') {
    return renderIcon('fileCode');
  }
  return renderIcon('image');
}

/**
 * Open the shared metadata inspection and editing modal for a single job item.
 */
export function openItemDetailModal({ item, jobLocked = false, onSave }) {
  const modalRoot = document.getElementById('modalRoot');
  if (!modalRoot || !item) {
    return null;
  }

  let adobeSelect = null;
  let shutterSelect = null;
  let closed = false;

  const isVideo = String(item.media_type || '').toLowerCase() === 'video';
  const shutterOptions = (isVideo ? SHUTTERSTOCK_VIDEO_CATEGORIES : SHUTTERSTOCK_IMAGE_CATEGORIES).map(
    (name) => ({ value: name, label: name })
  );
  const statusInfo = normalizeStatusBadge(item.status);
  const previewPath = item.output_path || item.source_path || '';

  const close = () => {
    if (closed) {
      return;
    }
    closed = true;
    document.removeEventListener('keydown', onKeyDown);
    adobeSelect?.destroy();
    shutterSelect?.destroy();
    modalRoot.innerHTML = '';
    modalRoot.hidden = true;
  };

  const onKeyDown = (evt) => {
    if (evt.key === 'Escape') {
      close();
    }
  };

  modalRoot.innerHTML = `
    <div class="modal-dialog" role="dialog" aria-modal="true" aria-labelledby="itemModalTitle">
      <div class="modal-header">
        <div class="modal-title" id="itemModalTitle">${escapeHtml(item.filename || 'Asset Metadata')}</div>
        <div style="display:flex;align-items:center;gap:8px;">
          <span class="badge badge--${statusInfo.tone}">${escapeHtml(statusInfo.label)}</span>
          <button type="button" class="btn--ghost btn--sm" id="itemModalCloseBtn" aria-label="Close modal">
            ${renderIcon('x')}
          </button>
        </div>
      </div>

      <div class="modal-body">
        ${
          jobLocked
            ? `<div class="banner banner--warning" style="margin-bottom:12px;">${renderIcon('alertTriangle')}<span>Editing is locked while the parent job is running or stopping.</span></div>`
            : ''
        }
        ${
          item.error_message
            ? `<div class="banner banner--danger" style="margin-bottom:12px;">${renderIcon('xCircle')}<span>${escapeHtml(item.error_code ? `[${item.error_code}] ` : '')}${escapeHtml(item.error_message)}</span></div>`
            : ''
        }

        <div class="item-modal-grid">
          <div style="display:flex;flex-direction:column;gap:10px;">
            <div class="item-preview-box" id="itemModalPreviewBox">
              ${previewFallbackIcon(item.media_type)}
            </div>
            <div class="card" style="padding:10px;display:flex;flex-direction:column;gap:6px;">
              <div class="field-label"><span>Media Type</span><span class="mono">${escapeHtml(item.media_type || '-')}</span></div>
              <div class="field-label"><span>EXIF Status</span><span class="mono">${escapeHtml(item.exif_status || '-')}</span></div>
              <div class="field-label"><span>Retries</span><span class="mono">${escapeHtml(String(item.retry_count ?? 0))}</span></div>
              ${
                previewPath
                  ? `<button type="button" class="btn btn--sm" id="itemModalRevealBtn">${renderIcon('folderOpen')}<span>Reveal File</span></button>`
                  : ''
              }
            </div>
          </div>

          <div style="display:flex;flex-direction:column;gap:12px;">
            <div class="field-group">
              <div class="field-label">
                <label for="itemModalTitleInput">Title</label>
                <span class="mono" id="itemModalTitleStats"></span>
              </div>
              <input
                type="text"
                class="input-control"
                id="itemModalTitleInput"
                value="${escapeHtml(item.title || '')}"
                ${jobLocked ? 'disabled' : ''}
              />
            </div>

            <div class="field-group">
              <div class="field-label">
                <label for="itemModalDescInput">Description</label>
                <span class="mono" id="itemModalDescStats"></span>
              </div>
              <textarea
                class="textarea-control"
                id="itemModalDescInput"
                rows="3"
                ${jobLocked ? 'disabled' : ''}
              >${escapeHtml(item.description || '')}</textarea>
            </div>

            <div class="field-group">
              <div class="field-label">
                <label for="itemModalKeywordsInput">Keywords (comma-separated)</label>
                <span class="mono" id="itemModalKeywordsStats"></span>
              </div>
              <textarea
                class="textarea-control"
                id="itemModalKeywordsInput"
                rows="3"
                ${jobLocked ? 'disabled' : ''}
              >${escapeHtml(Array.isArray(item.keywords) ? item.keywords.join(', ') : '')}</textarea>
            </div>

            <div class="settings-two-col">
              <div class="field-group">
                <div class="field-label"><span>Adobe Stock Category</span></div>
                <div id="itemModalAdobeHost"></div>
              </div>
              <div class="field-group">
                <div class="field-label"><span>Shutterstock Category</span></div>
                <div id="itemModalShutterHost"></div>
              </div>
            </div>
          </div>
        </div>
      </div>

      <div class="modal-footer">
        <button type="button" class="btn" id="itemModalCancelBtn">Close</button>
        <button type="button" class="btn btn--primary" id="itemModalSaveBtn" ${jobLocked ? 'disabled' : ''}>
          ${renderIcon('check')}<span>Save Changes</span>
        </button>
      </div>
    </div>
  `;

  modalRoot.hidden = false;
  document.addEventListener('keydown', onKeyDown);

  const titleInput = modalRoot.querySelector('#itemModalTitleInput');
  const descInput = modalRoot.querySelector('#itemModalDescInput');
  const keywordsInput = modalRoot.querySelector('#itemModalKeywordsInput');
  const titleStats = modalRoot.querySelector('#itemModalTitleStats');
  const descStats = modalRoot.querySelector('#itemModalDescStats');
  const kwStats = modalRoot.querySelector('#itemModalKeywordsStats');
  const saveBtn = modalRoot.querySelector('#itemModalSaveBtn');

  const updateCounters = () => {
    const t = titleInput?.value || '';
    const d = descInput?.value || '';
    const kw = parseKeywordsText(keywordsInput?.value || '');
    if (titleStats) {
      titleStats.textContent = `${countWords(t)}w / ${t.length}c`;
    }
    if (descStats) {
      descStats.textContent = `${countWords(d)}w / ${d.length}c`;
    }
    if (kwStats) {
      kwStats.textContent = `${kw.length} keywords`;
    }
  };

  updateCounters();
  titleInput?.addEventListener('input', updateCounters);
  descInput?.addEventListener('input', updateCounters);
  keywordsInput?.addEventListener('input', updateCounters);

  adobeSelect = new CustomSelect(modalRoot.querySelector('#itemModalAdobeHost'), {
    items: [{ value: '', label: 'None' }, ...ADOBE_CATEGORIES],
    value: String(item.adobe_category_id || ''),
    placeholder: 'Select Adobe Stock category',
    disabled: jobLocked
  });

  shutterSelect = new CustomSelect(modalRoot.querySelector('#itemModalShutterHost'), {
    items: [{ value: '', label: 'None' }, ...shutterOptions],
    value: String(item.shutterstock_category || ''),
    placeholder: 'Select Shutterstock category',
    searchable: true,
    disabled: jobLocked
  });

  modalRoot.querySelector('#itemModalCloseBtn')?.addEventListener('click', close);
  modalRoot.querySelector('#itemModalCancelBtn')?.addEventListener('click', close);
  modalRoot.addEventListener('click', (evt) => {
    if (evt.target === modalRoot) {
      close();
    }
  });

  modalRoot.querySelector('#itemModalRevealBtn')?.addEventListener('click', () => {
    if (previewPath && globalThis.window?.rjMeta?.showItemInFolder) {
      void globalThis.window.rjMeta.showItemInFolder(previewPath);
    }
  });

  if (previewPath && globalThis.window?.rjMeta?.readImageDataUrl) {
    void globalThis.window.rjMeta
      .readImageDataUrl(previewPath)
      .then((dataUrl) => {
        if (closed || !dataUrl) {
          return;
        }
        const box = modalRoot.querySelector('#itemModalPreviewBox');
        if (box) {
          box.innerHTML = `<img src="${escapeHtml(dataUrl)}" alt="${escapeHtml(item.filename || 'preview')}" />`;
        }
      })
      .catch(() => {});
  }

  saveBtn?.addEventListener('click', async () => {
    if (jobLocked || typeof onSave !== 'function') {
      return;
    }
    saveBtn.disabled = true;
    try {
      const payload = {
        title: titleInput?.value?.trim() || '',
        description: descInput?.value?.trim() || '',
        keywords: parseKeywordsText(keywordsInput?.value || ''),
        adobe_category_id: adobeSelect.getValue(),
        shutterstock_category: shutterSelect.getValue()
      };
      await onSave(item.id, payload);
      showToast(`Saved metadata for ${item.filename}`, 'success');
      close();
    } catch (err) {
      showToast(err?.detail || err?.message || 'Failed to save item metadata', 'error');
      saveBtn.disabled = false;
    }
  });

  return { close };
}
