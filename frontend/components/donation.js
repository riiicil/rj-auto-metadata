import { renderIcon } from './icons.js';
import { escapeHtml } from './custom_controls.js';

export const DONATION_URL = 'https://s.id/rjsupport';

export const DONATION_VARIANTS = Object.freeze([
  Object.freeze({ icon: 'coffee', label: 'Send a coffee' }),
  Object.freeze({ icon: 'coins', label: 'Donate a coin' }),
  Object.freeze({ icon: 'heart', label: 'Support dev' }),
  Object.freeze({ icon: 'pizza', label: 'Gift a pizza' }),
  Object.freeze({ icon: 'sparkles', label: 'Sponsor dev' })
]);

export function getDonationVariant(index = 0) {
  const len = DONATION_VARIANTS.length;
  const safeIdx = ((Number(index) || 0) % len + len) % len;
  return DONATION_VARIANTS[safeIdx];
}

export function renderDonationButtonInner(variant) {
  const v = variant || DONATION_VARIANTS[0];
  return `${renderIcon(v.icon)}<span class="donation-cta-label">${escapeHtml(v.label)}</span>`;
}

export function openDonationUrl() {
  const openExternal = globalThis.window?.rjMeta?.openExternal;
  if (typeof openExternal === 'function') {
    return openExternal(DONATION_URL);
  }
  return Promise.resolve(false);
}

/**
 * Attach donation click handling and rotate strictly across the 5 donation variants.
 */
export function mountRotatingDonationButton(btnEl, { intervalMs = 3500, startIndex = 0 } = {}) {
  if (!btnEl) {
    return () => {};
  }
  let currentIdx = Math.max(0, Number(startIndex) || 0) % DONATION_VARIANTS.length;
  let tickTimeout = null;

  const applyVariant = (animate) => {
    const variant = getDonationVariant(currentIdx);
    btnEl.dataset.donationVariant = String(currentIdx);
    btnEl.setAttribute('title', `${variant.label} (${DONATION_URL})`);
    btnEl.innerHTML = renderDonationButtonInner(variant);
    if (animate) {
      btnEl.classList.remove('is-ticking');
      void btnEl.offsetWidth;
      btnEl.classList.add('is-ticking');
      if (tickTimeout !== null) {
        clearTimeout(tickTimeout);
      }
      tickTimeout = setTimeout(() => {
        tickTimeout = null;
        btnEl.classList.remove('is-ticking');
      }, 220);
    }
  };

  const onClick = () => {
    void openDonationUrl();
  };

  applyVariant(false);
  btnEl.addEventListener('click', onClick);

  const timer =
    intervalMs > 0
      ? setInterval(() => {
          if (!btnEl.isConnected) {
            return;
          }
          currentIdx = (currentIdx + 1) % DONATION_VARIANTS.length;
          applyVariant(true);
        }, intervalMs)
      : null;

  return () => {
    if (timer !== null) {
      clearInterval(timer);
    }
    if (tickTimeout !== null) {
      clearTimeout(tickTimeout);
      tickTimeout = null;
    }
    btnEl.removeEventListener('click', onClick);
  };
}
