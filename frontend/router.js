const ROUTE_TITLES = Object.freeze({
  workspace: 'Workspace',
  results: 'Results',
  logs: 'Logs',
  settings: 'Settings',
  about: 'About'
});

export function normalizeRoute(rawHash) {
  const cleaned = String(rawHash || '')
    .replace(/^#\/?/, '')
    .trim()
    .toLowerCase();
  if (!cleaned) {
    return 'workspace';
  }
  return ROUTE_TITLES[cleaned] ? cleaned : 'workspace';
}

export function routeToHash(routeName) {
  const normalized = normalizeRoute(routeName);
  return normalized === 'workspace' ? '#/' : `#/${normalized}`;
}

/**
 * Hash router managing active page lifecycle, autosave flush hooks, and sidebar state.
 */
export class AppRouter {
  constructor({ rootEl, routes, store, context, onBeforeNavigate = null }) {
    this.rootEl = rootEl;
    this.routes = routes;
    this.store = store;
    this.context = context;
    this.onBeforeNavigate = onBeforeNavigate;
    this._currentRoute = null;
    this._currentUnmount = null;

    this._onHashChange = () => {
      const next = normalizeRoute(globalThis.window?.location?.hash || '');
      this.navigate(next, { updateHash: false });
    };
  }

  start(defaultRoute = 'workspace') {
    globalThis.window?.addEventListener?.('hashchange', this._onHashChange);
    const initial = normalizeRoute(globalThis.window?.location?.hash || defaultRoute);
    this.navigate(initial, { updateHash: true });
  }

  stop() {
    globalThis.window?.removeEventListener?.('hashchange', this._onHashChange);
    if (typeof this._currentUnmount === 'function') {
      try {
        this._currentUnmount();
      } catch {
        // Ignore teardown errors on shutdown
      }
      this._currentUnmount = null;
    }
  }

  navigate(routeName, { updateHash = true } = {}) {
    const next = normalizeRoute(routeName);
    if (updateHash && globalThis.window?.location) {
      const targetHash = routeToHash(next);
      if (globalThis.window.location.hash !== targetHash) {
        globalThis.window.location.hash = targetHash;
      }
    }

    this._syncChrome(next);
    if (this._currentRoute === next) {
      return;
    }

    if (typeof this.onBeforeNavigate === 'function') {
      try {
        void this.onBeforeNavigate(this._currentRoute, next);
      } catch {
        // Keep navigation resilient if pre-hook throws
      }
    }

    if (typeof this._currentUnmount === 'function') {
      try {
        this._currentUnmount();
      } catch {
        // Ensure new page still mounts cleanly
      }
      this._currentUnmount = null;
    }

    this._currentRoute = next;
    this.store.patch({ route: next });

    const mountFn = this.routes[next];
    if (typeof mountFn === 'function' && this.rootEl) {
      this.rootEl.innerHTML = '';
      const cleanup = mountFn(this.rootEl, this.context);
      this._currentUnmount = typeof cleanup === 'function' ? cleanup : null;
    }
  }

  _syncChrome(routeName) {
    const breadcrumb = document.getElementById('routeBreadcrumb');
    if (breadcrumb) {
      breadcrumb.textContent = ROUTE_TITLES[routeName] || 'Workspace';
    }
    const navButtons = document.querySelectorAll('.nav-btn[data-route]');
    navButtons.forEach((btn) => {
      const isMatch = btn.dataset?.route === routeName;
      btn.classList.toggle('is-active', isMatch);
      btn.setAttribute('aria-current', isMatch ? 'page' : 'false');
    });
  }
}
