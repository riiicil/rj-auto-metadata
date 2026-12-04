function isElementVisible(el, stopAt) {
  let cur = el;
  while (cur && cur !== stopAt) {
    if (cur.hidden || cur.hasAttribute?.('hidden')) {
      return false;
    }
    if (
      typeof globalThis.getComputedStyle === 'function' &&
      typeof globalThis.Element === 'function' &&
      cur instanceof globalThis.Element
    ) {
      const style = globalThis.getComputedStyle(cur);
      if (style.display === 'none' || style.visibility === 'hidden') {
        return false;
      }
    }
    cur = cur.parentNode;
  }
  return true;
}

/**
 * Collect keyboard-focusable visible controls inside a modal root without relying on `:not(...)` selectors.
 */
export function getModalFocusableElements(modalRoot) {
  if (!modalRoot || typeof modalRoot.querySelectorAll !== 'function') {
    return [];
  }
  const candidates = modalRoot.querySelectorAll('button, input, textarea, select, a, [tabindex]');
  return Array.from(candidates).filter((el) => {
    if (!el || el.disabled || el.hasAttribute?.('disabled')) {
      return false;
    }
    const tag = String(el.tagName || '').toUpperCase();
    if (tag === 'INPUT' && String(el.getAttribute?.('type') || '').toLowerCase() === 'hidden') {
      return false;
    }
    if (tag === 'A' && !el.hasAttribute?.('href')) {
      return false;
    }
    const rawTabIndex = el.getAttribute?.('tabindex');
    if (rawTabIndex !== null && rawTabIndex !== undefined && rawTabIndex !== '') {
      const parsed = Number(rawTabIndex);
      if (!Number.isNaN(parsed) && parsed < 0) {
        return false;
      }
    }
    return isElementVisible(el, modalRoot);
  });
}

/**
 * Capture the currently focused trigger element outside `#modalRoot` prior to rendering a modal.
 */
export function captureModalTrigger(modalRoot) {
  if (typeof document === 'undefined') {
    return null;
  }
  const active = document.activeElement;
  if (!active || active === document.body) {
    return null;
  }
  if (modalRoot && typeof modalRoot.contains === 'function' && modalRoot.contains(active)) {
    return null;
  }
  return active;
}

/**
 * Focus the first modal control, trap Tab / Shift+Tab within `#modalRoot`, and return a restore callback.
 */
export function installModalFocusTrap(modalRoot, { restoreFocusTo = null } = {}) {
  if (!modalRoot || typeof document === 'undefined') {
    return () => {};
  }

  const focusables = getModalFocusableElements(modalRoot);
  if (focusables.length > 0) {
    focusables[0].focus?.();
  } else {
    const dialogEl = modalRoot.querySelector?.('.modal-dialog');
    if (dialogEl) {
      if (!dialogEl.hasAttribute?.('tabindex')) {
        dialogEl.setAttribute?.('tabindex', '-1');
      }
      dialogEl.focus?.();
    }
  }

  const onKeyDown = (evt) => {
    if (evt.key !== 'Tab' || evt.defaultPrevented || !modalRoot || modalRoot.hidden) {
      return;
    }
    const current = getModalFocusableElements(modalRoot);
    if (current.length === 0) {
      evt.preventDefault?.();
      modalRoot.querySelector?.('.modal-dialog')?.focus?.();
      return;
    }
    const first = current[0];
    const last = current[current.length - 1];
    const active = document.activeElement;
    const isInside = Boolean(active && modalRoot.contains?.(active) && current.includes(active));

    if (evt.shiftKey) {
      if (!isInside || active === first) {
        evt.preventDefault?.();
        last.focus?.();
      }
    } else if (!isInside || active === last) {
      evt.preventDefault?.();
      first.focus?.();
    }
  };

  document.addEventListener('keydown', onKeyDown);

  let released = false;
  return () => {
    if (released) {
      return;
    }
    released = true;
    document.removeEventListener('keydown', onKeyDown);
    if (
      restoreFocusTo &&
      typeof restoreFocusTo.focus === 'function' &&
      restoreFocusTo.isConnected &&
      !restoreFocusTo.disabled &&
      isElementVisible(restoreFocusTo, document.body || null)
    ) {
      restoreFocusTo.focus();
    }
  };
}
