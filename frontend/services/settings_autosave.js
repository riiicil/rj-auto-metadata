import { showToast } from '../components/toast.js';

/**
 * Debounced settings persistence coordinator that flushes automatically on route changes.
 */
export class SettingsAutosave {
  constructor({ api, store, delayMs = 500 } = {}) {
    this._api = api;
    this._store = store;
    this._delayMs = Math.max(50, Number(delayMs) || 500);
    this._pendingPatch = {};
    this._timer = null;
    this._inFlight = null;
    this._needsProviderRefresh = false;
    this._waiters = [];
  }

  hasPending() {
    return Object.keys(this._pendingPatch).length > 0 || this._timer !== null;
  }

  queuePatch(partial, { immediate = false, refreshProviders = false } = {}) {
    if (!partial || typeof partial !== 'object') {
      return Promise.resolve(null);
    }

    this._pendingPatch = { ...this._pendingPatch, ...partial };
    if (refreshProviders) {
      this._needsProviderRefresh = true;
    }

    const currentSettings = this._store.getState().settings || {};
    this._store.patch({
      settings: { ...currentSettings, ...partial },
      autosaveStatus: 'saving',
      autosaveError: ''
    });

    if (this._timer !== null) {
      clearTimeout(this._timer);
      this._timer = null;
    }

    if (immediate) {
      return this.flush();
    }

    return new Promise((resolve) => {
      this._waiters.push(resolve);
      this._timer = setTimeout(() => {
        this._timer = null;
        void this.flush();
      }, this._delayMs);
    });
  }

  _resolveWaiters(result) {
    const callbacks = this._waiters;
    this._waiters = [];
    for (const resolve of callbacks) {
      try {
        resolve(result);
      } catch {
        // Ignore
      }
    }
  }

  async flush() {
    if (this._timer !== null) {
      clearTimeout(this._timer);
      this._timer = null;
    }

    if (this._inFlight) {
      await this._inFlight;
    }

    if (Object.keys(this._pendingPatch).length === 0) {
      this._resolveWaiters(null);
      return null;
    }

    const payload = { ...this._pendingPatch };
    const shouldRefreshProviders = this._needsProviderRefresh;
    this._pendingPatch = {};
    this._needsProviderRefresh = false;

    const run = (async () => {
      let result = null;
      try {
        this._store.patch({ autosaveStatus: 'saving', autosaveError: '' });
        const res = await this._api.saveSettings(payload);
        result = res;
        if (res?.settings) {
          this._store.setSettings(res.settings);
        }
        if (shouldRefreshProviders && typeof this._api.getProviders === 'function') {
          const provRes = await this._api.getProviders().catch(() => null);
          if (provRes?.providers) {
            this._store.patch({ providers: provRes.providers });
          }
        }
        this._store.patch({ autosaveStatus: 'saved', autosaveError: '' });
        this._resolveWaiters(res);
        return res;
      } catch (err) {
        const msg = err?.detail || err?.message || 'Failed to save settings';
        this._store.patch({ autosaveStatus: 'error', autosaveError: msg });
        showToast(msg, 'error');
        this._resolveWaiters(result);
        return null;
      } finally {
        this._inFlight = null;
        if (Object.keys(this._pendingPatch).length > 0 && this._timer === null) {
          void this.flush();
        }
      }
    })();

    this._inFlight = run;
    return run;
  }

  dispose() {
    if (this._timer !== null) {
      clearTimeout(this._timer);
      this._timer = null;
    }
    this._pendingPatch = {};
    this._resolveWaiters(null);
  }
}
