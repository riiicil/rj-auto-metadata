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
    autosaveStatus: 'idle',
    autosaveError: '',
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
    lastJobFinished: null,
    workspace: {
      sourcePaths: [],
      stagedFiles: [],
      inspection: null,
      viewMode: 'list',
      search: '',
      recursive: false,
      selectedIds: [],
      checkedIds: [],
      openSections: {
        output: true,
        ai: true,
        prompt: false,
        pipeline: false,
        csv: false
      }
    },
    results: {
      selectedJobId: null,
      activeTab: 'gallery',
      viewMode: 'grid',
      sortBy: 'order',
      sortDir: 'asc',
      items: [],
      total: 0,
      filters: { search: '', status: '', media_type: '' },
      exports: [],
      selectedPlatforms: EXPORT_PLATFORMS.map((p) => p.id),
      csvPlatform: 'adobe_stock',
      selectedItemIds: [],
      checkedItemIds: [],
      focusItemId: null
    },
    logsUi: {
      level: 'ALL',
      search: '',
      autoScroll: true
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

  patchWorkspace(partial) {
    this._state = {
      ...this._state,
      workspace: { ...this._state.workspace, ...partial }
    };
    this._notify();
  }

  patchResults(partial) {
    this._state = {
      ...this._state,
      results: { ...this._state.results, ...partial }
    };
    this._notify();
  }

  patchLogsUi(partial) {
    this._state = {
      ...this._state,
      logsUi: { ...this._state.logsUi, ...partial }
    };
    this._notify();
  }

  setSettings(nextSettings) {
    const merged = { ...DEFAULT_SETTINGS, ...(nextSettings || {}) };
    const nextResults = Array.isArray(merged.csv_export_platforms)
      ? { ...this._state.results, selectedPlatforms: [...merged.csv_export_platforms] }
      : this._state.results;
    this._state = {
      ...this._state,
      settings: merged,
      results: nextResults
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

  clearWorkspaceQueue() {
    this._state = {
      ...this._state,
      activeJob: null,
      activeItems: [],
      circuitBreaker: null,
      lastCsvExport: null,
      lastJobFinished: null,
      workspace: {
        ...this._state.workspace,
        sourcePaths: [],
        stagedFiles: [],
        inspection: null,
        selectedIds: [],
        checkedIds: []
      }
    };
    this._notify();
  }

  resetWorkspaceQueueToReady() {
    const activeItems = this._state.activeItems || [];
    const currentStaged = this._state.workspace?.stagedFiles || [];
    const restoredFiles =
      activeItems.length > 0
        ? activeItems.map((it) => ({
            path: it.source_path || it.path || '',
            filename: it.filename || '',
            extension: it.extension || '',
            media_type: it.media_type || 'image',
            size_bytes: it.size_bytes || 0,
            status: 'ready'
          }))
        : currentStaged.map((it) => ({ ...it, status: 'ready' }));
    const restoredSources =
      this._state.activeJob?.source_paths?.length > 0
        ? [...this._state.activeJob.source_paths]
        : this._state.workspace?.sourcePaths?.length > 0
          ? [...this._state.workspace.sourcePaths]
          : restoredFiles.map((f) => f.path).filter(Boolean);

    this._state = {
      ...this._state,
      activeJob: null,
      activeItems: [],
      circuitBreaker: null,
      lastCsvExport: null,
      lastJobFinished: null,
      workspace: {
        ...this._state.workspace,
        sourcePaths: restoredSources,
        stagedFiles: restoredFiles,
        selectedIds: [],
        checkedIds: []
      }
    };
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
        lastCsvExport: null,
        lastJobFinished: null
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
      const matchesActive =
        !active ||
        evt.job_id === undefined ||
        evt.job_id === active.id ||
        evt.job_uid === active.job_uid;

      let nextActiveItems = this._state.activeItems;
      if (matchesActive) {
        const items = [...this._state.activeItems];
        const idx = items.findIndex(
          (entry) =>
            (evt.item_id !== undefined && entry.id === evt.item_id) ||
            (evt.filename && entry.filename === evt.filename)
        );
        const existing = idx >= 0 ? items[idx] : {};
        const nextStatus = evt.status ?? existing.status ?? 'pending';
        const nextPipelineStep =
          nextStatus !== 'running'
            ? null
            : Object.prototype.hasOwnProperty.call(evt, 'pipeline_step')
              ? (evt.pipeline_step ?? null)
              : (existing.pipeline_step ?? null);
        const nextPlatformMeta =
          evt.platform_meta && typeof evt.platform_meta === 'object'
            ? { ...(existing.platform_meta || {}), ...evt.platform_meta }
            : (existing.platform_meta || {});
        const updatedFields = {
          ...existing,
          id: evt.item_id ?? existing.id,
          job_id: evt.job_id ?? existing.job_id,
          filename: evt.filename ?? existing.filename,
          output_path: evt.output_path ?? existing.output_path ?? '',
          media_type: evt.media_type ?? existing.media_type ?? 'image',
          status: nextStatus,
          pipeline_step: nextPipelineStep,
          exif_status: evt.exif_status ?? existing.exif_status ?? 'pending',
          size_bytes: evt.size_bytes ?? existing.size_bytes ?? 0,
          retry_count: evt.retry_count ?? existing.retry_count ?? 0,
          error_code: evt.error_code ?? existing.error_code ?? '',
          error_message: evt.error_message ?? existing.error_message ?? '',
          title: evt.title ?? existing.title ?? '',
          description: evt.description ?? existing.description ?? '',
          keywords: Array.isArray(evt.keywords) ? evt.keywords : existing.keywords || [],
          adobe_category_id: evt.adobe_category_id ?? existing.adobe_category_id ?? '',
          shutterstock_category: evt.shutterstock_category ?? existing.shutterstock_category ?? '',
          platform_meta: nextPlatformMeta
        };
        if (idx >= 0) {
          items[idx] = updatedFields;
        } else {
          items.push(updatedFields);
        }
        nextActiveItems = items;
      }

      let nextResults = this._state.results;
      if (
        nextResults.selectedJobId &&
        evt.job_id === nextResults.selectedJobId &&
        Array.isArray(nextResults.items)
      ) {
        const updatedResultsItems = nextResults.items.map((entry) => {
          if (entry.id !== evt.item_id) {
            return entry;
          }
          const nextStatus = evt.status ?? entry.status;
          const nextPipelineStep =
            nextStatus !== 'running'
              ? null
              : Object.prototype.hasOwnProperty.call(evt, 'pipeline_step')
                ? (evt.pipeline_step ?? null)
                : (entry.pipeline_step ?? null);
          const nextPlatformMeta =
            evt.platform_meta && typeof evt.platform_meta === 'object'
              ? { ...(entry.platform_meta || {}), ...evt.platform_meta }
              : (entry.platform_meta || {});
          return {
            ...entry,
            status: nextStatus,
            pipeline_step: nextPipelineStep,
            exif_status: evt.exif_status ?? entry.exif_status,
            size_bytes: evt.size_bytes ?? entry.size_bytes ?? 0,
            title: evt.title ?? entry.title,
            description: evt.description ?? entry.description,
            keywords: Array.isArray(evt.keywords) ? evt.keywords : entry.keywords,
            adobe_category_id: evt.adobe_category_id ?? entry.adobe_category_id,
            shutterstock_category: evt.shutterstock_category ?? entry.shutterstock_category,
            platform_meta: nextPlatformMeta,
            error_code: evt.error_code ?? entry.error_code,
            error_message: evt.error_message ?? entry.error_message
          };
        });
        nextResults = { ...nextResults, items: updatedResultsItems };
      }

      this._state = {
        ...this._state,
        activeItems: nextActiveItems,
        results: nextResults
      };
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
      this._state = { ...this._state, lastCsvExport: { ...evt } };
      this._notify();
      return;
    }

    if (type === 'job_finished') {
      const finishedJobId = evt.job_id ?? this._state.activeJob?.id ?? null;
      const nextActive =
        this._state.activeJob && (finishedJobId === null || this._state.activeJob.id === finishedJobId)
          ? {
              ...this._state.activeJob,
              status: evt.status ?? this._state.activeJob.status,
              error_message: evt.error_message ?? this._state.activeJob.error_message ?? '',
              completed_items: evt.completed_items ?? this._state.activeJob.completed_items,
              failed_items: evt.failed_items ?? this._state.activeJob.failed_items,
              skipped_items: evt.skipped_items ?? this._state.activeJob.skipped_items,
              cancelled_items: evt.cancelled_items ?? this._state.activeJob.cancelled_items
            }
          : this._state.activeJob;
      const nextJobs = this._state.jobs.map((job) => {
        if (finishedJobId === null || job.id !== finishedJobId) {
          return job;
        }
        return {
          ...job,
          status: evt.status ?? job.status,
          error_message: evt.error_message ?? job.error_message ?? '',
          completed_items: evt.completed_items ?? job.completed_items,
          failed_items: evt.failed_items ?? job.failed_items,
          skipped_items: evt.skipped_items ?? job.skipped_items,
          cancelled_items: evt.cancelled_items ?? job.cancelled_items
        };
      });
      this._state = {
        ...this._state,
        activeJob: nextActive,
        jobs: nextJobs,
        lastJobFinished: {
          job_id: finishedJobId,
          status: evt.status ?? nextActive?.status ?? '',
          timestamp: evt.timestamp || ''
        }
      };
      this._notify();
    }
  }
}

export const appStore = new AppStore();
