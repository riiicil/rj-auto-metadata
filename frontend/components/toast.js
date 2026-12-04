import { renderIcon } from './icons.js';
import { escapeHtml } from './custom_controls.js';

const MAX_TOASTS = 4;

function iconForType(type) {
  if (type === 'success') {
    return renderIcon('checkCircle');
  }
  if (type === 'error') {
    return renderIcon('xCircle');
  }
  if (type === 'warning') {
    return renderIcon('alertTriangle');
  }
  return renderIcon('info');
}

/**
 * Display a non-blocking toast message inside #toastContainer.
 */
export function showToast(messageOrOptions, type = 'info', durationMs = 4200) {
  const opts =
    typeof messageOrOptions === 'string'
      ? { message: messageOrOptions, type, durationMs }
      : { type: 'info', durationMs: 4200, ...messageOrOptions };

  const container = document.getElementById('toastContainer');
  if (!container) {
    return null;
  }

  while (container.children.length >= MAX_TOASTS) {
    container.firstElementChild?.remove();
  }

  const toastEl = document.createElement('div');
  const tone = ['success', 'error', 'warning', 'info'].includes(opts.type)
    ? opts.type
    : 'info';
  toastEl.className = `toast toast--${tone}`;
  toastEl.setAttribute('role', 'status');

  const titleHtml = opts.title
    ? `<div class="toast-title">${escapeHtml(opts.title)}</div>`
    : '';
  toastEl.innerHTML = `
    <span class="toast-icon">${iconForType(tone)}</span>
    <div class="toast-content">
      ${titleHtml}
      <div class="toast-message">${escapeHtml(opts.message || '')}</div>
    </div>
    <button type="button" class="btn--ghost toast-close" aria-label="Dismiss notification">
      ${renderIcon('x')}
    </button>
  `;

  let timerId = null;
  const dismiss = () => {
    if (timerId !== null) {
      clearTimeout(timerId);
      timerId = null;
    }
    toastEl.remove();
  };

  toastEl.querySelector('button')?.addEventListener('click', dismiss);
  container.appendChild(toastEl);

  const timeout = Number(opts.durationMs);
  if (Number.isFinite(timeout) && timeout > 0) {
    timerId = setTimeout(dismiss, timeout);
  }

  return { dismiss, el: toastEl };
}
