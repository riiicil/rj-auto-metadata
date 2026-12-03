import { renderIcon } from './icons.js';
import { escapeHtml } from './custom_controls.js';
import {
  DONATION_URL,
  getDonationVariant,
  openDonationUrl,
  renderDonationButtonInner
} from './donation.js';
import { EXPORT_PLATFORMS } from '../services/validators.js';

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

let popupDonationSeq = 0;

function openDismissibleCompletionModal({
  title = '',
  iconName = 'checkCircle',
  iconTone = 'green',
  bodyHtml = '',
  primaryId = 'dialogPrimaryBtn',
  primaryIcon = 'arrowUpRight',
  primaryLabel = 'Open',
  onPrimary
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

  const variant = getDonationVariant(popupDonationSeq++);

  modalRoot.innerHTML = `
    <div class="modal-dialog modal-dialog--sm modal-dialog--completion" role="dialog" aria-modal="true" aria-labelledby="dialogModalTitle">
      <div class="modal-header">
        <div class="modal-title completion-modal-title">
          <span class="completion-modal-icon completion-modal-icon--${escapeHtml(iconTone)}">${renderIcon(iconName)}</span>
          <span id="dialogModalTitle">${escapeHtml(title)}</span>
        </div>
        <button type="button" class="btn--ghost btn--sm" id="dialogCloseBtn" aria-label="Close dialog">
          ${renderIcon('x')}
        </button>
      </div>
      <div class="modal-body" style="display:flex;flex-direction:column;gap:12px;">
        ${bodyHtml}
      </div>
      <div class="modal-footer completion-modal-footer">
        <button
          type="button"
          class="btn btn--donation"
          id="dialogDonationBtn"
          data-donation-url="${escapeHtml(DONATION_URL)}"
          title="${escapeHtml(`${variant.label} (${DONATION_URL})`)}"
        >
          ${renderDonationButtonInner(variant)}
        </button>
        <button type="button" class="btn btn--teal" id="${escapeHtml(primaryId)}">
          ${renderIcon(primaryIcon)}<span>${escapeHtml(primaryLabel)}</span>
        </button>
      </div>
    </div>
  `;

  modalRoot.hidden = false;
  document.addEventListener('keydown', onKeyDown);

  modalRoot.querySelector('#dialogCloseBtn')?.addEventListener('click', close);
  modalRoot.addEventListener('click', (evt) => {
    if (evt.target === modalRoot) {
      close();
    }
  });
  modalRoot.querySelector('#dialogDonationBtn')?.addEventListener('click', () => {
    void openDonationUrl();
  });
  modalRoot.querySelector(`#${primaryId}`)?.addEventListener('click', () => {
    close();
    if (typeof onPrimary === 'function') {
      void onPrimary();
    }
  });

  return { close };
}

/**
 * Compact Workspace Job Finished popup (dismissible via x / Esc / backdrop; 2 action buttons only).
 */
export function openJobFinishedModal({ job = {}, csvExport = null, onViewResults } = {}) {
  const status = String(job?.status || 'completed').toLowerCase();
  const isClean = status === 'completed';
  const isStopped = status === 'stopped' || status === 'cancelled';

  const heading = isClean
    ? 'Job Completed'
    : isStopped
      ? 'Job Stopped'
      : 'Job Finished with Errors';
  const iconName = isClean ? 'checkCircle' : isStopped ? 'info' : 'alertTriangle';
  const iconTone = isClean ? 'green' : isStopped ? 'amber' : 'red';

  const completed = Number(job?.completed_items ?? 0);
  const failed = Number(job?.failed_items ?? 0);
  const skipped = Number(job?.skipped_items ?? 0);
  const cancelled = Number(job?.cancelled_items ?? 0);
  const exportedCount =
    csvExport && csvExport.job_id === job?.id && csvExport.exported_files
      ? Object.keys(csvExport.exported_files).length
      : Number(csvExport?.exported_count ?? 0);

  const pills = [
    `<span class="completion-stat-pill completion-stat-pill--green"><strong>${completed}</strong> Completed</span>`,
    `<span class="completion-stat-pill ${failed > 0 ? 'completion-stat-pill--red' : ''}"><strong>${failed}</strong> Failed</span>`
  ];
  if (skipped > 0) {
    pills.push(`<span class="completion-stat-pill completion-stat-pill--amber"><strong>${skipped}</strong> Skipped</span>`);
  }
  if (cancelled > 0) {
    pills.push(`<span class="completion-stat-pill completion-stat-pill--amber"><strong>${cancelled}</strong> Cancelled</span>`);
  }
  if (exportedCount > 0) {
    pills.push(`<span class="completion-stat-pill completion-stat-pill--teal"><strong>${exportedCount}</strong> CSV${exportedCount === 1 ? '' : 's'} Exported</span>`);
  }

  const jobLabel = job?.id ? `Job #${job.id}` : 'Batch job';
  const subtitle = isClean
    ? `${jobLabel} finished processing cleanly and is ready to inspect in Results.`
    : isStopped
      ? `${jobLabel} was stopped before completing all items.`
      : `${jobLabel} finished with errors on one or more assets.`;

  const bodyHtml = `
    <p class="completion-modal-subtitle">${escapeHtml(subtitle)}</p>
    <div class="completion-stat-pills tabular-nums">${pills.join('')}</div>
  `;

  return openDismissibleCompletionModal({
    title: heading,
    iconName,
    iconTone,
    bodyHtml,
    primaryId: 'dialogViewResultsBtn',
    primaryIcon: 'results',
    primaryLabel: 'View in Results',
    onPrimary: onViewResults
  });
}

/**
 * Compact Results CSV Export Complete popup (dismissible via x / Esc / backdrop; 2 action buttons only).
 */
export function openExportCompleteModal({
  exportedPlatforms = [],
  exportedCount = 0,
  outputDir = '',
  failedPlatforms = [],
  onOpenOutputFolder
} = {}) {
  const platLabels = exportedPlatforms.map((platId) => {
    const match = EXPORT_PLATFORMS.find((p) => p.id === platId);
    return match ? match.label : platId;
  });
  const count = exportedCount || platLabels.length;

  const chipsHtml =
    platLabels.length > 0
      ? `<div class="completion-platform-chips">${platLabels
          .map((label) => `<span class="completion-platform-chip">${renderIcon('check')}<span>${escapeHtml(label)}</span></span>`)
          .join('')}</div>`
      : '';

  const folderHtml = outputDir
    ? `<div class="completion-folder-box"><span class="eyebrow-label">Output Folder</span><span class="mono completion-folder-path" title="${escapeHtml(outputDir)}">${escapeHtml(outputDir)}</span></div>`
    : '';

  const failedHtml =
    Array.isArray(failedPlatforms) && failedPlatforms.length > 0
      ? `<div class="banner banner--warning">${renderIcon('alertTriangle')}<span>Failed platforms: ${escapeHtml(failedPlatforms.join(', '))}</span></div>`
      : '';

  const bodyHtml = `
    <p class="completion-modal-subtitle">Exported ${count} platform CSV file${count === 1 ? '' : 's'} successfully.</p>
    ${chipsHtml}
    ${folderHtml}
    ${failedHtml}
  `;

  return openDismissibleCompletionModal({
    title: 'Export Complete',
    iconName: 'checkCircle',
    iconTone: 'green',
    bodyHtml,
    primaryId: 'dialogOpenOutputBtn',
    primaryIcon: 'folderOpen',
    primaryLabel: 'Open Output Folder',
    onPrimary: onOpenOutputFolder
  });
}
