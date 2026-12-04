import { renderIcon } from './icons.js';
import { escapeHtml, formatByteSize } from './custom_controls.js';
import { captureModalTrigger, installModalFocusTrap } from './modal_focus.js';
import { normalizeStatusBadge } from '../services/validators.js';
import { CANONICAL_THUMB_SIZE } from '../services/thumbnail_loader.js';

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
 * Open the read-only Workspace file preview modal (double-click on queue item).
 */
export function openWorkspacePreviewModal({ item, thumbnailLoader = null, onShowInGallery } = {}) {
  const modalRoot = document.getElementById('modalRoot');
  if (!modalRoot || !item) {
    return null;
  }

  const triggerEl = captureModalTrigger(modalRoot);
  let closed = false;
  let onBackdropClick = null;
  let releaseFocusTrap = () => {};
  const close = () => {
    if (closed) {
      return;
    }
    closed = true;
    document.removeEventListener('keydown', onKeyDown);
    if (onBackdropClick) {
      modalRoot.removeEventListener('click', onBackdropClick);
    }
    modalRoot.innerHTML = '';
    modalRoot.hidden = true;
    releaseFocusTrap();
  };

  const onKeyDown = (evt) => {
    if (evt.key === 'Escape') {
      close();
    }
  };
  onBackdropClick = (evt) => {
    if (evt.target === modalRoot) {
      close();
    }
  };

  const statusText = String(item.status || 'ready').toLowerCase();
  const isCompleted = statusText === 'completed';
  const statusInfo = normalizeStatusBadge(statusText, item.pipeline_step);
  const exifInfo = normalizeStatusBadge(item.exif_status || 'pending');
  const displayPath = item.output_path || item.source_path || item.path || '';
  const sizeText = Number(item.size_bytes) > 0 ? formatByteSize(item.size_bytes) : '-';
  const rawName = String(item.filename || displayPath || '').trim();
  const extMatch = rawName.match(/(\.[^.\\/]+)$/);
  const mediaFormat = (item.extension || (extMatch ? extMatch[1] : '') || '-').toLowerCase();
  const mediaTypeText = String(item.media_type || '-').toLowerCase();

  modalRoot.innerHTML = `
    <div class="modal-dialog modal-dialog--preview" role="dialog" aria-modal="true" aria-labelledby="wsPreviewTitle">
      <div class="modal-header">
        <div class="modal-title" id="wsPreviewTitle">${escapeHtml(item.filename || 'File Preview')}</div>
        <button type="button" class="btn--ghost btn--sm" id="wsPreviewCloseBtn" aria-label="Close preview">
          ${renderIcon('x')}
        </button>
      </div>

      <div class="modal-body" style="display:flex;flex-direction:column;gap:12px;padding:14px 16px;">
        ${
          item.error_message
            ? `<div class="banner banner--danger">${renderIcon('xCircle')}<span>${escapeHtml(item.error_code ? `[${item.error_code}] ` : '')}${escapeHtml(item.error_message)}</span></div>`
            : ''
        }

        <div class="ws-preview-grid">
          <div class="item-preview-box" id="wsPreviewMediaBox">
            ${previewFallbackIcon(item.media_type)}
          </div>

          <div class="card" style="padding:11px 12px;display:flex;flex-direction:column;gap:7px;min-width:0;">
            <span class="eyebrow-label">ASSET DETAILS</span>
            <div class="field-label">
              <span>Asset Status</span>
              <span class="status-dot-badge status-dot-badge--${statusInfo.tone}">${escapeHtml(statusInfo.label)}</span>
            </div>
            <div class="field-label">
              <span>EXIF Status</span>
              <span class="status-dot-badge status-dot-badge--${exifInfo.tone}">${escapeHtml(exifInfo.label)}</span>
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
              <span class="mono tabular-nums">${escapeHtml(sizeText)}</span>
            </div>
            <div class="field-group" style="margin-top:3px;">
              <span class="field-label">File Path</span>
              <span class="mono field-hint" style="word-break:break-all;user-select:text;">${escapeHtml(displayPath || '-')}</span>
            </div>
          </div>
        </div>
      </div>

      <div class="modal-footer" style="padding:10px 16px;">
        <button
          type="button"
          class="btn btn--sm btn--teal"
          id="wsPreviewShowGalleryBtn"
          ${isCompleted ? '' : 'disabled'}
          title="${isCompleted ? 'Open this completed asset in Results Gallery' : 'Available once processing completes'}"
        >
          ${renderIcon('arrowUpRight')}<span>Show in Gallery</span>
        </button>
      </div>
    </div>
  `;

  modalRoot.hidden = false;
  releaseFocusTrap = installModalFocusTrap(modalRoot, { restoreFocusTo: triggerEl });
  document.addEventListener('keydown', onKeyDown);

  modalRoot.querySelector('#wsPreviewCloseBtn')?.addEventListener('click', close);
  modalRoot.addEventListener('click', onBackdropClick);

  modalRoot.querySelector('#wsPreviewShowGalleryBtn')?.addEventListener('click', () => {
    if (!isCompleted) {
      return;
    }
    const targetItem = item;
    close();
    onShowInGallery?.(targetItem);
  });

  const mediaBox = modalRoot.querySelector('#wsPreviewMediaBox');
  const loadThumb = async () => {
    if (!thumbnailLoader || !mediaBox) {
      return null;
    }
    if (item.id && item.job_id) {
      const assetUrl = await thumbnailLoader.loadAsset(item.id, CANONICAL_THUMB_SIZE);
      if (assetUrl) {
        return assetUrl;
      }
    }
    const srcPath = item.source_path || item.path || '';
    if (srcPath) {
      return thumbnailLoader.loadSource(srcPath, CANONICAL_THUMB_SIZE);
    }
    return null;
  };

  void loadThumb()
    .then((url) => {
      if (closed || !url || !mediaBox) {
        return;
      }
      mediaBox.innerHTML = `<img src="${escapeHtml(url)}" alt="${escapeHtml(item.filename || 'preview')}" />`;
    })
    .catch(() => {});

  return { close };
}
