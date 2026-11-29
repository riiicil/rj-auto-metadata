import { renderIcon } from './icons.js';
import { escapeHtml } from './custom_controls.js';

/**
 * Open a generic Raycast-styled confirmation or warning dialog inside #modalRoot.
 */
export function openConfirmDialog({
  title = 'Confirm Action',
  message = '',
  detailsHtml = '',
  tone = 'warning',
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  confirmVariant = 'primary',
  hideCancel = false,
  onConfirm
} = {}) {
  const modalRoot = document.getElementById('modalRoot');
  if (!modalRoot) {
    return null;
  }

  let closed = false;
  const close = () => {
    if (closed) {
      return;
    }
    closed = true;
    document.removeEventListener('keydown', onKeyDown);
    modalRoot.innerHTML = '';
    modalRoot.hidden = true;
  };

  const onKeyDown = (evt) => {
    if (evt.key === 'Escape') {
      close();
    }
  };

  const iconName = tone === 'danger' ? 'xCircle' : tone === 'info' ? 'info' : 'alertTriangle';
  const confirmClass =
    confirmVariant === 'danger'
      ? 'btn btn--danger'
      : confirmVariant === 'warning'
        ? 'btn btn--warning'
        : 'btn btn--primary';

  modalRoot.innerHTML = `
    <div class="modal-dialog modal-dialog--sm" role="dialog" aria-modal="true" aria-labelledby="dialogModalTitle">
      <div class="modal-header">
        <div class="modal-title" id="dialogModalTitle">${escapeHtml(title)}</div>
        <button type="button" class="btn--ghost btn--sm" id="dialogCloseBtn" aria-label="Close dialog">
          ${renderIcon('x')}
        </button>
      </div>
      <div class="modal-body" style="display:flex;flex-direction:column;gap:12px;">
        <div class="banner banner--${escapeHtml(tone)}">
          ${renderIcon(iconName)}
          <span>${escapeHtml(message)}</span>
        </div>
        ${detailsHtml}
      </div>
      <div class="modal-footer">
        ${hideCancel ? '' : `<button type="button" class="btn" id="dialogCancelBtn">${escapeHtml(cancelLabel)}</button>`}
        <button type="button" class="${confirmClass}" id="dialogConfirmBtn">${escapeHtml(confirmLabel)}</button>
      </div>
    </div>
  `;

  modalRoot.hidden = false;
  document.addEventListener('keydown', onKeyDown);

  modalRoot.querySelector('#dialogCloseBtn')?.addEventListener('click', close);
  modalRoot.querySelector('#dialogCancelBtn')?.addEventListener('click', close);
  modalRoot.addEventListener('click', (evt) => {
    if (evt.target === modalRoot) {
      close();
    }
  });

  const confirmBtn = modalRoot.querySelector('#dialogConfirmBtn');
  confirmBtn?.addEventListener('click', async () => {
    if (typeof onConfirm !== 'function') {
      close();
      return;
    }
    confirmBtn.disabled = true;
    try {
      await onConfirm();
      close();
    } catch {
      confirmBtn.disabled = false;
    }
  });

  return { close };
}

/**
 * Open a warning modal explaining that target CSV files are locked by an external program.
 */
export function openCsvLockModal({ lockedFiles = [], message = '', onRetry } = {}) {
  const listHtml =
    Array.isArray(lockedFiles) && lockedFiles.length > 0
      ? `
        <div class="card" style="padding:10px;display:flex;flex-direction:column;gap:6px;">
          <span class="eyebrow-label">Locked CSV File(s)</span>
          ${lockedFiles
            .map(
              (entry) => `
              <div class="key-verify-row">
                <span class="mono" style="color:var(--text-primary);">${escapeHtml(entry.filename || entry.platform || 'export.csv')}</span>
                <span class="badge badge--amber">In Use</span>
              </div>
            `
            )
            .join('')}
        </div>
      `
      : '';

  return openConfirmDialog({
    title: 'CSV File Locked by Another Program',
    message:
      message ||
      'One or more target CSV files are currently open in Excel or another application. Close the external program and retry export.',
    detailsHtml: listHtml,
    tone: 'warning',
    confirmLabel: 'Retry Export',
    cancelLabel: 'Close',
    confirmVariant: 'primary',
    onConfirm: onRetry
  });
}
