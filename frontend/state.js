import { DEFAULT_SETTINGS, EXPORT_PLATFORMS } from './services/validators.js';

const MAX_LOG_ENTRIES = 500;

function createInitialState() {
  return {
    route: 'workspace',
    appVersion: '4.0.0',
    platform: 'win32',
    bridgeStatus: 'connecting',
    bridgeMessage: 'Connecting to backend bridge',
    wsStatus: 'disconnected',
    settings: { ...DEFAULT_SETTINGS },
    providers: [],
    dependencies: {},
    downloadStatus: {},
    folderValidation: null,
    jobs: [],
    activeJob: null,
    activeItems: [],
    logs: [],
    circuitBreaker: null,
    lastCsvExport: null,
    results: {
      selectedJobId: null,
      items: [],
      total: 0,
      filters: { search: '', status: '', media_type: '' },
      exports: [],
      selectedPlatforms: EXPORT_PLATFORMS.map((p) => p.id)
    }
  };
}

/**
 * Lightweight reactive application store coordinating UI pages and live bridge events.
 */
export class AppStore {
  constructor() {
    this._state = createInitialState();
    this._listeners = new Set();
  }

  getState() {
    return this._state;
  }

  subscribe(listener) {
    if (typeof listener !== 'function') {
      return () => {};
    }
    this._listeners.add(listener);
    return () => {
      this._listeners.delete(listener);
    };
  }

  _notify() {
    for (const listener of this._listeners) {
      try {
        listener(this._state);
      } catch {
        // Keep store subscribers isolated
      }
    }
  }

  patch(partial) {
    this._state = { ...this._state, ...partial };
    this._notify();
  }

  patchResults(partial) {
    this._state = {
      ...this._state,
      results: { ...this._state.results, ...partial }
    };
    this._notify();
  }

  setSettings(nextSettings) {
    this._state = {
      ...this._state,
      settings: { ...DEFAULT_SETTINGS, ...(nextSettings || {}) }
    };
    this._notify();
  }

  setActiveJob(job, items = null) {
    const next = { ...this._state, activeJob: job || null };
    if (Array.isArray(items)) {
      next.activeItems = items;
    }
    this._state = next;
    this._notify();
  }

  clearLogs() {
    this._state = { ...this._state, logs: [] };
    this._notify();
  }

  appendLog(entry) {
    const logs = [...this._state.logs, entry];
    const trimmed = logs.length > MAX_LOG_ENTRIES ? logs.slice(logs.length - MAX_LOG_ENTRIES) : logs;
    this._state = { ...this._state, logs: trimmed };
    this._notify();
  }

  applyWsEvent(evt) {
    if (!evt || typeof evt !== 'object') {
      return;
    }
    const type = evt.type;
    if (type === 'connected') {
      if (Array.isArray(evt.recent_events) && this._state.logs.length === 0) {
        const recentLogs = evt.recent_events
          .filter((item) => item?.type === 'log')
          .map((item) => ({
            job_id: item.job_id || '',
            level: String(item.level || 'INFO').toUpperCase(),
            timestamp: item.timestamp || '',
            message: item.message || ''
          }));
        if (recentLogs.length > 0) {
          this._state = {
            ...this._state,
            logs: recentLogs.slice(-MAX_LOG_ENTRIES)
          };
          this._notify();
        }
      }
      return;
    }

    if (type === 'log') {
      const active = this._state.activeJob;
      const matchesActive =
        !active ||
        evt.job_id === active.id ||
        evt.job_id === active.job_uid ||
        evt.job_uid === active.job_uid ||
        !evt.job_id;
      if (!matchesActive) {
        return;
      }
      this.appendLog({
        job_id: evt.job_id || '',
        level: String(evt.level || 'INFO').toUpperCase(),
        timestamp: evt.timestamp || '',
        message: evt.message || ''
      });
      return;
    }

    if (type === 'job_started') {
      const nextJob = {
        ...(this._state.activeJob || {}),
        id: evt.job_id ?? this._state.activeJob?.id,
        job_uid: evt.job_uid ?? this._state.activeJob?.job_uid,
        status: 'running',
        total_items: evt.total_items ?? this._state.activeJob?.total_items ?? 0,
        error_message: ''
      };
      this._state = {
        ...this._state,
        activeJob: nextJob,
        circuitBreaker: null,
        lastCsvExport: null
      };
      this._notify();
      return;
    }

    if (type === 'job_stopping') {
      if (this._state.activeJob && (evt.job_id === undefined || evt.job_id === this._state.activeJob.id)) {
        this._state = {
          ...this._state,
          activeJob: { ...this._state.activeJob, status: 'stopping' }
        };
        this._notify();
      }
      return;
    }

    if (type === 'item_update') {
      const active = this._state.activeJob;
      if (active && evt.job_id !== undefined && evt.job_id !== active.id && evt.job_uid !== active.job_uid) {
        return;
      }
      const items = [...this._state.activeItems];
      const idx = items.findIndex(
        (entry) =>
          (evt.item_id !== undefined && entry.id === evt.item_id) ||
          (evt.filename && entry.filename === evt.filename)
      );
      const updatedFields = {
        ...(idx >= 0 ? items[idx] : {}),
        id: evt.item_id ?? items[idx]?.id,
        job_id: evt.job_id ?? items[idx]?.job_id,
        filename: evt.filename ?? items[idx]?.filename,
        output_path: evt.output_path ?? items[idx]?.output_path ?? '',
        media_type: evt.media_type ?? items[idx]?.media_type ?? 'image',
        status: evt.status ?? items[idx]?.status ?? 'queued',
        exif_status: evt.exif_status ?? items[idx]?.exif_status ?? 'pending',
        retry_count: evt.retry_count ?? items[idx]?.retry_count ?? 0,
        error_code: evt.error_code ?? items[idx]?.error_code ?? '',
        error_message: evt.error_message ?? items[idx]?.error_message ?? '',
        title: evt.title ?? items[idx]?.title ?? '',
        adobe_category_id: evt.adobe_category_id ?? items[idx]?.adobe_category_id ?? '',
        shutterstock_category: evt.shutterstock_category ?? items[idx]?.shutterstock_category ?? ''
      };
      if (idx >= 0) {
        items[idx] = updatedFields;
      } else {
        items.push(updatedFields);
      }
      this._state = { ...this._state, activeItems: items };
      this._notify();
      return;
    }

    if (type === 'job_progress') {
      if (!this._state.activeJob || (evt.job_id !== undefined && evt.job_id !== this._state.activeJob.id)) {
        return;
      }
      this._state = {
        ...this._state,
        activeJob: {
          ...this._state.activeJob,
          status: evt.status ?? this._state.activeJob.status,
          total_items: evt.total_items ?? this._state.activeJob.total_items,
          completed_items: evt.completed_items ?? this._state.activeJob.completed_items,
          failed_items: evt.failed_items ?? this._state.activeJob.failed_items,
          skipped_items: evt.skipped_items ?? this._state.activeJob.skipped_items,
          cancelled_items: evt.cancelled_items ?? this._state.activeJob.cancelled_items
        }
      };
      this._notify();
      return;
    }

    if (type === 'circuit_breaker') {
      this._state = {
        ...this._state,
        circuitBreaker: {
          fatal: Boolean(evt.fatal),
          error_code: evt.error_code || '',
          reason: evt.reason || 'Circuit breaker triggered',
          consecutive_failures: evt.consecutive_failures ?? 0
        }
      };
      this._notify();
      return;
    }

    if (type === 'csv_export') {
      this._state = { ...this._state, lastCsvExport: evt };
      this._notify();
      return;
    }

    if (type === 'job_finished') {
      const nextActive = this._state.activeJob
        ? {
            ...this._state.activeJob,
            status: evt.status ?? this._state.activeJob.status,
            error_message: evt.error_message ?? this._state.activeJob.error_message ?? '',
            completed_items: evt.completed_items ?? this._state.activeJob.completed_items,
            failed_items: evt.failed_items ?? this._state.activeJob.failed_items,
            skipped_items: evt.skipped_items ?? this._state.activeJob.skipped_items,
            cancelled_items: evt.cancelled_items ?? this._state.activeJob.cancelled_items
          }
        : null;
      const nextJobs = this._state.jobs.map((job) =>
        nextActive && job.id === nextActive.id ? { ...job, ...nextActive } : job
      );
      this._state = {
        ...this._state,
        activeJob: nextActive,
        jobs: nextJobs
      };
      this._notify();
    }
  }
}

export const appStore = new AppStore();
