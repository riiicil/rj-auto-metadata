import { renderIcon } from './icons.js';
import { escapeHtml } from './custom_controls.js';

function normalizeItem(raw) {
  if (typeof raw === 'string') {
    return {
      value: raw,
      label: raw,
      meta: '',
      disabled: false,
      actionIcon: '',
      actionTitle: '',
      actionTone: '',
      actionDisabled: false,
      onAction: null
    };
  }
  return {
    value: String(raw?.value ?? ''),
    label: String(raw?.label ?? raw?.value ?? ''),
    meta: raw?.meta ? String(raw.meta) : '',
    disabled: Boolean(raw?.disabled),
    actionIcon: raw?.actionIcon ? String(raw.actionIcon) : '',
    actionTitle: raw?.actionTitle ? String(raw.actionTitle) : '',
    actionTone: raw?.actionTone ? String(raw.actionTone) : '',
    actionDisabled: Boolean(raw?.actionDisabled),
    onAction: typeof raw?.onAction === 'function' ? raw.onAction : null
  };
}

/**
 * Keyboard-accessible dark precision dropdown with optional live filtering.
 */
export class CustomSelect {
  static instances = new Set();

  static closeAll(exceptInstance = null) {
    for (const instance of [...CustomSelect.instances]) {
      if (instance !== exceptInstance && instance.isOpen) {
        instance.close();
      }
    }
  }

  constructor(container, options = {}) {
    if (!container) {
      throw new Error('CustomSelect requires a host container element');
    }
    this.container = container;
    this._doc = this.container.ownerDocument || document;
    this._win = this._doc?.defaultView || globalThis.window || null;
    this.items = (options.items || []).map(normalizeItem);
    this.value = options.value !== undefined ? String(options.value) : '';
    this.placeholder = options.placeholder || 'Select an option';
    this.searchPlaceholder = options.searchPlaceholder || 'Filter options...';
    this.emptyText = options.emptyText || 'No matching options';
    this.searchable = Boolean(options.searchable);
    this.disabled = Boolean(options.disabled);
    this.align = options.align || 'auto';
    this.ariaLabel = options.ariaLabel || this.placeholder;
    this.onChange = typeof options.onChange === 'function' ? options.onChange : null;
    this.actionIcon = options.actionIcon ? String(options.actionIcon) : '';
    this.actionTitle = options.actionTitle ? String(options.actionTitle) : '';
    this.actionTone = options.actionTone ? String(options.actionTone) : '';
    this.onAction = typeof options.onAction === 'function' ? options.onAction : null;
    this.overlay = Boolean(options.overlay);
    this.menuMinWidth = Number(options.menuMinWidth) || 0;

    this.isOpen = false;
    this.searchQuery = '';
    this.highlightIndex = -1;

    this._onDocClick = (evt) => {
      if (this.isOpen && !this.root.contains(evt.target)) {
        this.close();
      }
    };
    this._onWindowResize = () => {
      if (this.isOpen) {
        this._positionMenu();
      }
    };
    this._onDocScroll = (evt) => {
      if (!this.isOpen || !this.menuEl.classList.contains('is-viewport-overlay')) {
        return;
      }
      if (this.menuEl.contains(evt.target)) {
        return;
      }
      if (typeof this.triggerBtn.getBoundingClientRect === 'function') {
        const triggerRect = this.triggerBtn.getBoundingClientRect();
        const vh = Number(this._win?.innerHeight) || 800;
        if (triggerRect.bottom < 0 || triggerRect.top > vh) {
          this.close();
          return;
        }
      }
      this._positionMenu();
    };

    CustomSelect.instances.add(this);
    this._renderSkeleton();
    this._syncTrigger();
    this._renderOptions();
    this._doc.addEventListener('click', this._onDocClick);
    this._doc.addEventListener('scroll', this._onDocScroll, true);
    this._win?.addEventListener?.('resize', this._onWindowResize);
  }

  _renderSkeleton() {
    this.container.innerHTML = '';
    this.root = document.createElement('div');
    this.root.className = 'custom-select';

    this.triggerBtn = document.createElement('button');
    this.triggerBtn.type = 'button';
    this.triggerBtn.className = 'custom-select-trigger';
    this.triggerBtn.setAttribute('aria-haspopup', 'listbox');
    this.triggerBtn.setAttribute('aria-expanded', 'false');
    this.triggerBtn.setAttribute('aria-label', this.ariaLabel);
    this.triggerBtn.disabled = this.disabled;

    this.valueSpan = document.createElement('span');
    this.valueSpan.className = 'custom-select-value';

    const chevronSpan = document.createElement('span');
    chevronSpan.innerHTML = renderIcon('chevronDown');

    this.triggerBtn.appendChild(this.valueSpan);
    this.triggerBtn.appendChild(chevronSpan);

    this.menuEl = document.createElement('div');
    this.menuEl.className = 'custom-select-menu';
    this.menuEl.hidden = true;

    if (this.searchable) {
      const searchWrap = document.createElement('div');
      searchWrap.className = 'custom-select-search';
      this.searchInput = document.createElement('input');
      this.searchInput.type = 'text';
      this.searchInput.placeholder = this.searchPlaceholder;
      this.searchInput.setAttribute('aria-label', 'Filter options');
      this.searchInput.addEventListener('input', () => {
        this.searchQuery = this.searchInput.value.trim().toLowerCase();
        this.highlightIndex = 0;
        this._renderOptions();
      });
      this.searchInput.addEventListener('keydown', (evt) => this._handleKeyDown(evt));
      searchWrap.appendChild(this.searchInput);
      this.menuEl.appendChild(searchWrap);
    } else {
      this.searchInput = null;
    }

    this.listEl = document.createElement('div');
    this.listEl.className = 'custom-select-list';
    this.listEl.setAttribute('role', 'listbox');
    this.menuEl.appendChild(this.listEl);

    this.triggerBtn.addEventListener('click', () => {
      if (this.disabled) {
        return;
      }
      if (this.isOpen) {
        this.close();
      } else {
        this.open();
      }
    });
    this.triggerBtn.addEventListener('keydown', (evt) => this._handleKeyDown(evt));

    this.root.appendChild(this.triggerBtn);
    this.root.appendChild(this.menuEl);
    this.container.appendChild(this.root);
  }

  _getFilteredItems() {
    if (!this.searchQuery) {
      return this.items;
    }
    return this.items.filter((item) => {
      const hay = `${item.label} ${item.value} ${item.meta}`.toLowerCase();
      return hay.includes(this.searchQuery);
    });
  }

  _syncTrigger() {
    const selected = this.items.find((item) => item.value === this.value);
    if (selected) {
      this.valueSpan.textContent = selected.label;
      this.valueSpan.classList.remove('is-placeholder');
    } else if (this.value) {
      this.valueSpan.textContent = this.value;
      this.valueSpan.classList.remove('is-placeholder');
    } else {
      this.valueSpan.textContent = this.placeholder;
      this.valueSpan.classList.add('is-placeholder');
    }
    this.triggerBtn.disabled = this.disabled;
  }

  _renderOptions() {
    const filtered = this._getFilteredItems();
    this.listEl.innerHTML = '';

    if (filtered.length === 0) {
      const emptyEl = document.createElement('div');
      emptyEl.className = 'custom-select-empty';
      emptyEl.textContent = this.emptyText;
      this.listEl.appendChild(emptyEl);
      return;
    }

    filtered.forEach((item, index) => {
      const resolvedActionIcon = item.actionIcon || this.actionIcon;
      const resolvedOnAction = item.onAction || this.onAction;
      const hasAction = Boolean(resolvedActionIcon && resolvedOnAction);
      const optEl = document.createElement(hasAction ? 'div' : 'button');
      if (!hasAction) {
        optEl.type = 'button';
      } else {
        optEl.tabIndex = -1;
      }
      optEl.className = hasAction ? 'custom-select-option has-action' : 'custom-select-option';
      optEl.setAttribute('role', 'option');
      optEl.dataset.value = item.value;
      if (item.value === this.value) {
        optEl.classList.add('is-selected');
        optEl.setAttribute('aria-selected', 'true');
      } else {
        optEl.setAttribute('aria-selected', 'false');
      }
      if (index === this.highlightIndex) {
        optEl.classList.add('is-highlighted');
      }
      if (hasAction) {
        if (item.disabled) {
          optEl.classList.add('is-disabled');
          optEl.setAttribute('aria-disabled', 'true');
        }
      } else {
        optEl.disabled = item.disabled;
      }

      const metaHtml = item.meta
        ? `<span class="custom-select-option-meta">${escapeHtml(item.meta)}</span>`
        : '';

      if (hasAction) {
        const actionTitle = item.actionTitle || this.actionTitle || 'Action';
        const actionTone = item.actionTone || this.actionTone || '';
        const toneClass = actionTone ? `is-${escapeHtml(actionTone)}` : '';
        optEl.innerHTML = `
          <span class="custom-select-option-label">${escapeHtml(item.label)}</span>
          ${metaHtml}
          <button
            type="button"
            class="custom-select-option-action ${toneClass}"
            data-select-action="${escapeHtml(item.value)}"
            title="${escapeHtml(actionTitle)}"
            aria-label="${escapeHtml(actionTitle)}"
            ${item.actionDisabled ? 'disabled' : ''}
          >${renderIcon(resolvedActionIcon)}</button>
        `;
        const actionBtn = optEl.querySelector('.custom-select-option-action');
        actionBtn?.addEventListener('click', (evt) => {
          evt.stopPropagation();
          evt.preventDefault();
          if (item.actionDisabled) {
            return;
          }
          this.close();
          resolvedOnAction(item, evt);
        });
      } else {
        optEl.innerHTML = `<span>${escapeHtml(item.label)}</span>${metaHtml}`;
      }

      optEl.addEventListener('click', (evt) => {
        if (hasAction && evt.target?.closest?.('.custom-select-option-action')) {
          return;
        }
        evt.stopPropagation();
        if (!item.disabled) {
          this.selectItem(item);
        }
      });

      this.listEl.appendChild(optEl);
    });
  }

  _handleKeyDown(evt) {
    const filtered = this._getFilteredItems();
    if (evt.key === 'Escape') {
      if (this.isOpen) {
        evt.preventDefault();
        this.close();
        this.triggerBtn.focus?.();
      }
      return;
    }
    if (evt.key === 'ArrowDown') {
      evt.preventDefault();
      if (!this.isOpen) {
        this.open();
        return;
      }
      if (filtered.length > 0) {
        this.highlightIndex = (this.highlightIndex + 1) % filtered.length;
        this._renderOptions();
      }
      return;
    }
    if (evt.key === 'ArrowUp') {
      evt.preventDefault();
      if (!this.isOpen) {
        this.open();
        return;
      }
      if (filtered.length > 0) {
        this.highlightIndex = (this.highlightIndex - 1 + filtered.length) % filtered.length;
        this._renderOptions();
      }
      return;
    }
    if (evt.key === 'Enter' && this.isOpen && filtered.length > 0) {
      evt.preventDefault();
      const idx = this.highlightIndex >= 0 && this.highlightIndex < filtered.length
        ? this.highlightIndex
        : 0;
      const picked = filtered[idx];
      if (picked && !picked.disabled) {
        this.selectItem(picked);
      }
    }
  }

  _isViewportOverlay() {
    return Boolean(this.overlay || this.root.closest?.('.items-table-scroll, table'));
  }

  _resetOverlayStyles() {
    this.menuEl.classList.remove('is-viewport-overlay');
    this.root.classList.remove('is-viewport-overlay');
    this.menuEl.style.top = '';
    this.menuEl.style.bottom = '';
    this.menuEl.style.left = '';
    this.menuEl.style.right = '';
    this.menuEl.style.minWidth = '';
    this.menuEl.style.maxWidth = '';
  }

  _positionMenu() {
    this.menuEl.classList.remove('is-dropup', 'is-align-right');
    this.root.classList.remove('is-dropup', 'is-align-right');
    this._resetOverlayStyles();
    this.listEl.style.maxHeight = '';

    const isOverlay = this._isViewportOverlay();
    if (isOverlay) {
      this.menuEl.classList.add('is-viewport-overlay');
      this.root.classList.add('is-viewport-overlay');
    }

    if (typeof this.triggerBtn.getBoundingClientRect !== 'function') {
      if (this.align === 'right') {
        this.menuEl.classList.add('is-align-right');
        this.root.classList.add('is-align-right');
      }
      return;
    }

    const triggerRect = this.triggerBtn.getBoundingClientRect();
    const vw = Number(this._win?.innerWidth) || 1280;
    const vh = Number(this._win?.innerHeight) || 800;

    let boundTop = 0;
    let boundLeft = 0;
    let boundBottom = vh;
    let boundRight = vw;

    if (!isOverlay) {
      const boundContainer = this.root.closest?.('.modal-dialog, .modal-body');
      if (boundContainer && typeof boundContainer.getBoundingClientRect === 'function') {
        const containerRect = boundContainer.getBoundingClientRect();
        if (containerRect && containerRect.height > 0 && containerRect.width > 0) {
          boundTop = Math.max(boundTop, containerRect.top);
          boundLeft = Math.max(boundLeft, containerRect.left);
          boundBottom = Math.min(boundBottom, containerRect.bottom);
          boundRight = Math.min(boundRight, containerRect.right);
        }
      }
    } else {
      boundTop = 8;
      boundLeft = 8;
      boundBottom = Math.max(8, vh - 8);
      boundRight = Math.max(8, vw - 8);
    }

    const spaceBelow = Math.max(0, boundBottom - triggerRect.bottom - 8);
    const spaceAbove = Math.max(0, triggerRect.top - boundTop - 8);
    const menuRect =
      typeof this.menuEl.getBoundingClientRect === 'function'
        ? this.menuEl.getBoundingClientRect()
        : { height: 0, width: 0 };
    const estimatedHeight = Math.max(
      menuRect.height || 0,
      Math.min(
        270,
        (this.searchable ? 42 : 0) + Math.min(Math.max(this.items.length, 1), 7) * 32 + 12
      )
    );

    const shouldDropup = spaceBelow < Math.min(estimatedHeight, 220) && spaceAbove > spaceBelow;
    this.menuEl.classList.toggle('is-dropup', shouldDropup);
    this.root.classList.toggle('is-dropup', shouldDropup);

    const availableSpace = shouldDropup ? spaceAbove : spaceBelow;
    if (availableSpace > 0) {
      this.listEl.style.maxHeight = `${Math.max(
        100,
        Math.min(230, Math.floor(availableSpace - (this.searchable ? 44 : 10)))
      )}px`;
    }

    if (isOverlay && (triggerRect.width > 0 || triggerRect.height > 0)) {
      const measuredWidth = Math.min(menuRect.width || 0, 320);
      const desiredWidth = Math.min(
        Math.max(160, vw - 16),
        Math.max(triggerRect.width || 0, measuredWidth, this.menuMinWidth || 160)
      );
      const shouldAlignRight =
        this.align === 'right' ||
        (this.align !== 'left' &&
          triggerRect.left + desiredWidth > boundRight &&
          triggerRect.right - desiredWidth >= boundLeft);
      const rawLeft = shouldAlignRight ? triggerRect.right - desiredWidth : triggerRect.left;
      const clampedLeft = Math.max(8, Math.min(rawLeft, Math.max(8, vw - desiredWidth - 8)));

      this.menuEl.style.left = `${Math.round(clampedLeft)}px`;
      this.menuEl.style.right = 'auto';
      this.menuEl.style.minWidth = `${Math.round(desiredWidth)}px`;
      this.menuEl.style.maxWidth = `${Math.min(340, Math.max(180, vw - 16))}px`;

      if (shouldDropup) {
        this.menuEl.style.top = 'auto';
        this.menuEl.style.bottom = `${Math.round(Math.max(8, vh - triggerRect.top + 4))}px`;
      } else {
        this.menuEl.style.bottom = 'auto';
        this.menuEl.style.top = `${Math.round(Math.max(8, triggerRect.bottom + 4))}px`;
      }
      this.menuEl.classList.toggle('is-align-right', shouldAlignRight);
      this.root.classList.toggle('is-align-right', shouldAlignRight);
      return;
    }

    const menuWidth = Math.max(menuRect.width || 0, triggerRect.width || 0);
    const shouldAlignRight =
      this.align === 'right' ||
      (this.align !== 'left' &&
        triggerRect.left + menuWidth > boundRight - 8 &&
        triggerRect.right - menuWidth >= boundLeft + 8);
    this.menuEl.classList.toggle('is-align-right', shouldAlignRight);
    this.root.classList.toggle('is-align-right', shouldAlignRight);
  }

  open() {
    if (this.disabled) {
      return;
    }
    CustomSelect.closeAll(this);
    this.isOpen = true;
    this.root.classList.add('is-open');
    this.menuEl.hidden = false;
    this.triggerBtn.setAttribute('aria-expanded', 'true');
    this.searchQuery = '';
    if (this.searchInput) {
      this.searchInput.value = '';
    }
    const selectedIdx = this._getFilteredItems().findIndex((item) => item.value === this.value);
    this.highlightIndex = selectedIdx >= 0 ? selectedIdx : 0;
    this._renderOptions();
    this._positionMenu();
    if (this.searchInput) {
      this.searchInput.focus?.();
    }
  }

  close() {
    this.isOpen = false;
    this.root.classList.remove('is-open', 'is-dropup', 'is-align-right');
    this.menuEl.classList.remove('is-dropup', 'is-align-right');
    this._resetOverlayStyles();
    this.menuEl.hidden = true;
    this.listEl.style.maxHeight = '';
    this.triggerBtn.setAttribute('aria-expanded', 'false');
  }

  selectItem(item) {
    this.value = item.value;
    this._syncTrigger();
    this.close();
    if (this.onChange) {
      this.onChange(this.value, item);
    }
  }

  setItems(items, preserveValue = true) {
    this.items = (items || []).map(normalizeItem);
    if (!preserveValue && !this.items.some((item) => item.value === this.value)) {
      this.value = '';
    }
    this._syncTrigger();
    this._renderOptions();
  }

  setValue(nextValue, silent = true) {
    this.value = nextValue !== undefined && nextValue !== null ? String(nextValue) : '';
    this._syncTrigger();
    this._renderOptions();
    if (!silent && this.onChange) {
      const item = this.items.find((entry) => entry.value === this.value) || null;
      this.onChange(this.value, item);
    }
  }

  getValue() {
    return this.value;
  }

  setDisabled(flag) {
    this.disabled = Boolean(flag);
    this.triggerBtn.disabled = this.disabled;
    if (this.disabled && this.isOpen) {
      this.close();
    }
  }

  destroy() {
    if (this.isOpen) {
      this.close();
    }
    this._doc?.removeEventListener('click', this._onDocClick);
    this._doc?.removeEventListener('scroll', this._onDocScroll, true);
    this._win?.removeEventListener?.('resize', this._onWindowResize);
    CustomSelect.instances.delete(this);
  }
}

export function mountCustomSelect(container, options = {}) {
  return new CustomSelect(container, options);
}
