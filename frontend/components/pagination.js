import { CustomSelect } from './custom_select.js';
import { renderIcon } from './icons.js';

export const DEFAULT_PAGE_SIZE = 50;
export const DEFAULT_PAGE_SIZE_OPTIONS = [25, 50, 100, 200];

/**
 * Slice an array deterministically for a 1-based page index and page size.
 * Clamps page bounds to `[1, totalPages]` so filter changes never land out of range.
 */
export function paginateItems(items, page = 1, pageSize = DEFAULT_PAGE_SIZE) {
  const list = Array.isArray(items) ? items : [];
  const rawSize = Number(pageSize);
  const safeSize = Number.isFinite(rawSize) && rawSize >= 1 ? Math.floor(rawSize) : DEFAULT_PAGE_SIZE;
  const totalItems = list.length;
  const totalPages = Math.max(1, Math.ceil(totalItems / safeSize));
  const rawPage = Number(page);
  const safePage = Number.isFinite(rawPage)
    ? Math.min(Math.max(1, Math.floor(rawPage)), totalPages)
    : 1;
  const startIndex = totalItems === 0 ? 0 : (safePage - 1) * safeSize;
  const endIndex = Math.min(startIndex + safeSize, totalItems);
  return {
    items: list.slice(startIndex, endIndex),
    page: safePage,
    pageSize: safeSize,
    totalItems,
    totalPages,
    startIndex,
    endIndex
  };
}

/**
 * Tear down any active CustomSelect listeners on a pagination host element.
 */
export function destroyPaginationBar(hostEl) {
  if (!hostEl) {
    return;
  }
  if (typeof hostEl._rjamPaginationCleanup === 'function') {
    hostEl._rjamPaginationCleanup();
    hostEl._rjamPaginationCleanup = null;
  }
}

/**
 * Render an RJ Auto Clipper-inspired docked pagination footer into `hostEl`.
 */
export function mountPaginationBar(
  hostEl,
  {
    page = 1,
    totalPages = 1,
    totalItems = 0,
    pageSize = DEFAULT_PAGE_SIZE,
    pageSizeOptions = DEFAULT_PAGE_SIZE_OPTIONS,
    onPageChange,
    onPageSizeChange
  } = {}
) {
  if (!hostEl) {
    return () => {};
  }
  destroyPaginationBar(hostEl);

  const count = Math.max(0, Number(totalItems) || 0);
  if (count === 0) {
    hostEl.hidden = true;
    hostEl.innerHTML = '';
    return () => {};
  }

  const safeSize = Math.max(1, Number(pageSize) || DEFAULT_PAGE_SIZE);
  const safeTotalPages = Math.max(1, Number(totalPages) || Math.ceil(count / safeSize) || 1);
  const safePage = Math.min(Math.max(1, Number(page) || 1), safeTotalPages);
  const startHuman = (safePage - 1) * safeSize + 1;
  const endHuman = Math.min(safePage * safeSize, count);

  hostEl.hidden = false;
  hostEl.innerHTML = `
    <div class="rc-ac-pagination" role="navigation" aria-label="Pagination">
      <div class="rc-ac-page-meta">
        <div class="rc-ac-page-size">
          <span class="rc-ac-page-size-label">Per page</span>
          <div class="rc-ac-page-size-select" data-role="page-size-host"></div>
        </div>
        <span class="rc-ac-page-indicator">Page <strong>${safePage}</strong> of ${safeTotalPages}</span>
        <div class="rc-ac-page-info">Showing <strong>${startHuman}-${endHuman}</strong> of <strong>${count}</strong></div>
      </div>
      <div class="rc-ac-page-controls">
        <button type="button" class="btn btn--xs rc-ac-page-btn" data-page-action="first" title="First page" aria-label="First page" ${safePage <= 1 ? 'disabled' : ''}>
          ${renderIcon('chevronsLeft')}
        </button>
        <button type="button" class="btn btn--xs rc-ac-page-btn" data-page-action="prev" title="Previous page" aria-label="Previous page" ${safePage <= 1 ? 'disabled' : ''}>
          ${renderIcon('chevronLeft')}
        </button>
        <button type="button" class="btn btn--xs rc-ac-page-btn" data-page-action="next" title="Next page" aria-label="Next page" ${safePage >= safeTotalPages ? 'disabled' : ''}>
          ${renderIcon('chevronRight')}
        </button>
        <button type="button" class="btn btn--xs rc-ac-page-btn" data-page-action="last" title="Last page" aria-label="Last page" ${safePage >= safeTotalPages ? 'disabled' : ''}>
          ${renderIcon('chevronsRight')}
        </button>
      </div>
    </div>
  `;

  const sizeHost = hostEl.querySelector('[data-role="page-size-host"]');
  const normalizedOptions = Array.from(
    new Set(
      (Array.isArray(pageSizeOptions) && pageSizeOptions.length > 0
        ? pageSizeOptions
        : DEFAULT_PAGE_SIZE_OPTIONS
      )
        .map((n) => Number(n))
        .filter((n) => Number.isFinite(n) && n > 0)
    )
  ).sort((a, b) => a - b);
  if (!normalizedOptions.includes(safeSize)) {
    normalizedOptions.push(safeSize);
    normalizedOptions.sort((a, b) => a - b);
  }

  let sizeSelect = null;
  if (sizeHost) {
    sizeSelect = new CustomSelect(sizeHost, {
      items: normalizedOptions.map((val) => ({ value: String(val), label: String(val) })),
      value: String(safeSize),
      searchable: false,
      dropup: true,
      align: 'left',
      placeholder: String(safeSize),
      onChange: (nextVal) => {
        const parsed = Number(nextVal);
        if (Number.isFinite(parsed) && parsed > 0) {
          onPageSizeChange?.(parsed);
        }
      }
    });
  }

  const handleBtnClick = (e) => {
    const btn = e.target.closest('[data-page-action]');
    if (!btn || btn.disabled) {
      return;
    }
    const action = btn.dataset.pageAction;
    let targetPage = safePage;
    if (action === 'first') targetPage = 1;
    else if (action === 'prev') targetPage = Math.max(1, safePage - 1);
    else if (action === 'next') targetPage = Math.min(safeTotalPages, safePage + 1);
    else if (action === 'last') targetPage = safeTotalPages;
    if (targetPage !== safePage) {
      onPageChange?.(targetPage);
    }
  };

  hostEl.addEventListener('click', handleBtnClick);

  const cleanup = () => {
    hostEl.removeEventListener('click', handleBtnClick);
    sizeSelect?.destroy?.();
  };
  hostEl._rjamPaginationCleanup = cleanup;
  return cleanup;
}
