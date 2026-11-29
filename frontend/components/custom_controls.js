import { renderIcon } from './icons.js';

/**
 * Escape HTML special characters for safe template interpolation.
 */
export function escapeHtml(raw) {
  return String(raw ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

/**
 * Format byte sizes concisely for UI metadata chips.
 */
export function formatByteSize(bytes) {
  const num = Number(bytes);
  if (!Number.isFinite(num) || num <= 0) {
    return '0 B';
  }
  const units = ['B', 'KB', 'MB', 'GB'];
  let idx = 0;
  let value = num;
  while (value >= 1024 && idx < units.length - 1) {
    value /= 1024;
    idx += 1;
  }
  return idx === 0 ? `${Math.round(value)} B` : `${value.toFixed(1)} ${units[idx]}`;
}

/**
 * Mount a toggle switch component cleanly inside a container element.
 */
export function mountSwitch(container, options = {}) {
  const row = document.createElement('div');
  row.className = 'switch-row';

  const textWrap = document.createElement('div');
  textWrap.className = 'switch-text';

  const labelEl = document.createElement('span');
  labelEl.className = 'switch-label';
  labelEl.textContent = options.label || '';
  textWrap.appendChild(labelEl);

  if (options.description) {
    const descEl = document.createElement('span');
    descEl.className = 'switch-desc';
    descEl.textContent = options.description;
    textWrap.appendChild(descEl);
  }

  let checked = Boolean(options.checked);
  let disabled = Boolean(options.disabled);

  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'switch-btn';
  if (options.id) {
    btn.id = options.id;
  }
  btn.setAttribute('role', 'switch');
  btn.setAttribute('aria-label', options.label || 'Toggle');

  const thumb = document.createElement('span');
  thumb.className = 'switch-thumb';
  btn.appendChild(thumb);

  const sync = () => {
    btn.classList.toggle('is-checked', checked);
    btn.setAttribute('aria-checked', checked ? 'true' : 'false');
    btn.disabled = disabled;
  };
  sync();

  btn.addEventListener('click', () => {
    if (disabled) {
      return;
    }
    checked = !checked;
    sync();
    options.onChange?.(checked);
  });

  row.appendChild(textWrap);
  row.appendChild(btn);
  container.appendChild(row);

  return {
    el: row,
    getChecked: () => checked,
    setChecked: (next, silent = true) => {
      checked = Boolean(next);
      sync();
      if (!silent) {
        options.onChange?.(checked);
      }
    },
    setDisabled: (flag) => {
      disabled = Boolean(flag);
      sync();
    },
    destroy: () => row.remove()
  };
}

/**
 * Mount a segmented button selector for compact mutually exclusive modes.
 */
export function mountSegmentedControl(container, options = {}) {
  const wrap = document.createElement('div');
  wrap.className = 'segmented-control';
  if (options.id) {
    wrap.id = options.id;
  }
  wrap.setAttribute('role', 'radiogroup');

  let value = String(options.value ?? '');
  let disabled = Boolean(options.disabled);
  const items = (options.items || []).map((item) =>
    typeof item === 'string' ? { value: item, label: item } : item
  );

  const buttons = [];

  const sync = () => {
    buttons.forEach(({ item, btn }) => {
      const active = item.value === value;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-checked', active ? 'true' : 'false');
      btn.disabled = disabled || Boolean(item.disabled);
    });
  };

  items.forEach((item) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'segmented-option';
    btn.setAttribute('role', 'radio');
    btn.dataset.value = item.value;
    btn.textContent = item.label;
    btn.addEventListener('click', () => {
      if (disabled || item.disabled || value === item.value) {
        return;
      }
      value = item.value;
      sync();
      options.onChange?.(value, item);
    });
    buttons.push({ item, btn });
    wrap.appendChild(btn);
  });

  sync();
  container.appendChild(wrap);

  return {
    el: wrap,
    getValue: () => value,
    setValue: (next, silent = true) => {
      value = String(next ?? '');
      sync();
      if (!silent) {
        const picked = items.find((item) => item.value === value) || null;
        options.onChange?.(value, picked);
      }
    },
    setDisabled: (flag) => {
      disabled = Boolean(flag);
      sync();
    },
    destroy: () => wrap.remove()
  };
}

/**
 * Mount a clamped numeric stepper control with decrement/increment buttons.
 */
export function mountStepper(container, options = {}) {
  const min = Number.isFinite(Number(options.min)) ? Number(options.min) : 0;
  const max = Number.isFinite(Number(options.max)) ? Number(options.max) : 9999;
  const step = Number.isFinite(Number(options.step)) && Number(options.step) > 0
    ? Number(options.step)
    : 1;
  let value = clampValue(Number(options.value ?? min), min, max);
  let disabled = Boolean(options.disabled);

  const wrap = document.createElement('div');
  wrap.className = 'stepper';
  if (options.id) {
    wrap.id = options.id;
  }

  const decBtn = document.createElement('button');
  decBtn.type = 'button';
  decBtn.className = 'stepper-btn';
  decBtn.setAttribute('aria-label', `Decrease ${options.label || 'value'}`);
  decBtn.innerHTML = renderIcon('minus');

  const input = document.createElement('input');
  input.type = 'text';
  input.className = 'stepper-input';
  input.setAttribute('inputmode', 'numeric');
  if (options.label) {
    input.setAttribute('aria-label', options.label);
  }

  const incBtn = document.createElement('button');
  incBtn.type = 'button';
  incBtn.className = 'stepper-btn';
  incBtn.setAttribute('aria-label', `Increase ${options.label || 'value'}`);
  incBtn.innerHTML = renderIcon('plus');

  const sync = () => {
    input.value = String(value);
    input.disabled = disabled;
    wrap.classList.toggle('is-disabled', disabled);
    decBtn.disabled = disabled || value <= min;
    incBtn.disabled = disabled || value >= max;
  };

  const commit = (next, emit = true) => {
    const clamped = clampValue(next, min, max);
    const changed = clamped !== value;
    value = clamped;
    sync();
    if (emit && changed) {
      options.onChange?.(value);
    }
  };

  decBtn.addEventListener('click', () => commit(value - step, true));
  incBtn.addEventListener('click', () => commit(value + step, true));
  input.addEventListener('change', () => {
    const parsed = Number.parseInt(input.value, 10);
    commit(Number.isFinite(parsed) ? parsed : value, true);
  });

  wrap.appendChild(decBtn);
  wrap.appendChild(input);
  wrap.appendChild(incBtn);

  if (options.unit) {
    const unitEl = document.createElement('span');
    unitEl.className = 'stepper-unit';
    unitEl.textContent = options.unit;
    wrap.appendChild(unitEl);
  }

  sync();
  container.appendChild(wrap);

  return {
    el: wrap,
    getValue: () => value,
    setValue: (next, silent = true) => {
      const parsed = Number.parseInt(String(next), 10);
      value = clampValue(Number.isFinite(parsed) ? parsed : min, min, max);
      sync();
      if (!silent) {
        options.onChange?.(value);
      }
    },
    setDisabled: (flag) => {
      disabled = Boolean(flag);
      sync();
    },
    destroy: () => wrap.remove()
  };
}

function clampValue(num, min, max) {
  if (!Number.isFinite(num)) {
    return min;
  }
  return Math.min(max, Math.max(min, Math.trunc(num)));
}
