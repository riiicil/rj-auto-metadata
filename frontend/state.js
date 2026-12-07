import { DEFAULT_SETTINGS, EXPORT_PLATFORMS } from './services/validators.js';

const MAX_LOG_ENTRIES = 500;
const MAX_CACHED_JOB_LOG_BUCKETS = 12;
export const UI_SESSION_STORAGE_KEY = 'rjam.ui.session.v1';

function normalizeLogTimestampText(rawTimestamp) {
  return String(rawTimestamp || '')
    .replace('T', ' ')
    .replace(/Z$/, '')
    .trim();
}

export function buildLogDedupKey(entry) {
  const dbId = entry?.db_job_id != null && entry.db_job_id !== '' ? String(entry.db_job_id) : '';
  const jobUid = String(entry?.job_id || '').trim();
  const level = String(entry?.level || 'INFO').trim().toUpperCase();
  const tsNorm = normalizeLogTimestampText(entry?.timestamp).slice(0, 23);
  const msg = String(entry?.message || '').trim();
  return `${dbId}|${jobUid}|${level}|${tsNorm}|${msg}`;
}

function resolveLogSortTimeMs(entry) {
  const createdRaw = String(entry?.created_at || '').trim();
  if (createdRaw) {
    const parsed = Date.parse(createdRaw);
    if (Number.isFinite(parsed)) {
      return parsed;
    }
  }
  const tsText = normalizeLogTimestampText(entry?.timestamp);
  if (tsText) {
    const isoAttempt = Date.parse(tsText.replace(' ', 'T'));
    if (Number.isFinite(isoAttempt)) {
      return isoAttempt;
    }
  }
  return 0;
}

const DEFAULT_OPEN_SECTIONS = Object.freeze({
  output: true,
  ai: true,
  prompt: false,
  pipeline: false,
  csv: false
});
export const VALID_RESULT_SORTS = new Set(['order', 'filename', 'title_len', 'kw_count', 'size']);
const VALID_EXPORT_PLATFORMS = new Set(EXPORT_PLATFORMS.map((p) => p.id));
const REPLAYABLE_WS_EVENT_TYPES = new Set([
  'job_stopping',
  'item_update',
  'job_progress',
  'circuit_breaker',
  'csv_export',
  'job_finished'
]);

function resolveDefaultStorage() {
  try {
    if (typeof globalThis !== 'undefined' && globalThis.localStorage) {
      return globalThis.localStorage;
    }
  } catch {
    // Ignore restricted storage contexts
  }
  return null;
}

function sanitizePositiveInt(raw, fallback = 50, max = 500) {
  const num = Number(raw);
  if (!Number.isFinite(num) || num <= 0) {
    return fallback;
  }
  return Math.min(Math.max(1, Math.round(num)), max);
}

function sanitizePositiveId(raw) {
  const num = Number(raw);
  return Number.isInteger(num) && num > 0 ? num : null;
}

function readPersistedSession(storage, storageKey = UI_SESSION_STORAGE_KEY) {
  if (!storage || typeof storage.getItem !== 'function') {
    return null;
  }
  try {
    const raw = storage.getItem(storageKey);
    if (!raw) {
      return null;
    }
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

function createInitialState(persisted = null) {
  const rawWs = persisted?.workspace && typeof persisted.workspace === 'object' ? persisted.workspace : {};
  const rawRes = persisted?.results && typeof persisted.results === 'object' ? persisted.results : {};
  const openSecRaw = rawWs.openSections && typeof rawWs.openSections === 'object' ? rawWs.openSections : {};

  return {
    route: 'workspace',
    appVersion: '',
    platform: 'win32',
    bridgeStatus: 'connecting',
    bridgeMessage: 'Connecting to backend bridge',
    safeStorageStatus: null,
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
    logsByJobId: {},
    circuitBreaker: null,
    lastCsvExport: null,
    lastJobFinished: null,
    workspace: {
      sourcePaths: Array.isArray(rawWs.sourcePaths)
        ? rawWs.sourcePaths.map((p) => String(p || '').trim()).filter(Boolean)
        : [],
      lastDisplayedJobId: sanitizePositiveId(rawWs.lastDisplayedJobId),
      stagedFiles: [],
      inspection: null,
      viewMode: rawWs.viewMode === 'grid' ? 'grid' : 'list',
      search: '',
      page: 1,
      pageSize: sanitizePositiveInt(rawWs.pageSize, 50),
      recursive: false,
      selectedIds: [],
      checkedIds: [],
      openSections: {
        output: typeof openSecRaw.output === 'boolean' ? openSecRaw.output : DEFAULT_OPEN_SECTIONS.output,
        ai: typeof openSecRaw.ai === 'boolean' ? openSecRaw.ai : DEFAULT_OPEN_SECTIONS.ai,
        prompt: typeof openSecRaw.prompt === 'boolean' ? openSecRaw.prompt : DEFAULT_OPEN_SECTIONS.prompt,
        pipeline: typeof openSecRaw.pipeline === 'boolean' ? openSecRaw.pipeline : DEFAULT_OPEN_SECTIONS.pipeline,
        csv: typeof openSecRaw.csv === 'boolean' ? openSecRaw.csv : DEFAULT_OPEN_SECTIONS.csv
      }
    },
    results: {
      selectedJobId: null,
      activeTab: rawRes.activeTab === 'csv' ? 'csv' : 'gallery',
      viewMode: rawRes.viewMode === 'list' ? 'list' : 'grid',
      sortBy: VALID_RESULT_SORTS.has(rawRes.sortBy) ? rawRes.sortBy : 'order',
      sortDir: rawRes.sortDir === 'desc' ? 'desc' : 'asc',
      page: 1,
      pageSize: sanitizePositiveInt(rawRes.pageSize, 50),
      items: [],
      total: 0,
      filters: { search: '', status: '', media_type: '' },
      exports: [],
      selectedPlatforms: EXPORT_PLATFORMS.map((p) => p.id),
      csvPlatform: VALID_EXPORT_PLATFORMS.has(rawRes.csvPlatform) ? rawRes.csvPlatform : 'adobe_stock',
      selectedItemIds: [],
      checkedItemIds: [],
      focusItemId: null
    },
    logsUi: {
      jobId: null,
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
  constructor(options = {}) {
    this._storage = Object.prototype.hasOwnProperty.call(options, 'storage')
      ? options.storage
      : resolveDefaultStorage();
    this._storageKey = options.storageKey || UI_SESSION_STORAGE_KEY;
    this._state = createInitialState(readPersistedSession(this._storage, this._storageKey));
    this._listeners = new Set();
    this._seenFinishedPopupKeys = new Set();
  }

  hasSeenFinishedPopup(key) {
    return Boolean(key) && this._seenFinishedPopupKeys.has(String(key));
  }

  markFinishedPopupSeen(key) {
    if (key) {
      this._seenFinishedPopupKeys.add(String(key));
    }
  }

  _persistSession() {
    if (!this._storage || typeof this._storage.setItem !== 'function') {
      return;
    }
    try {
      const ws = this._state.workspace || {};
      const res = this._state.results || {};
      const payload = {
        version: 1,
        workspace: {
          openSections: { ...(ws.openSections || DEFAULT_OPEN_SECTIONS) },
          viewMode: ws.viewMode === 'grid' ? 'grid' : 'list',
          pageSize: sanitizePositiveInt(ws.pageSize, 50),
          sourcePaths: Array.isArray(ws.sourcePaths) ? [...ws.sourcePaths] : [],
          lastDisplayedJobId: sanitizePositiveId(ws.lastDisplayedJobId)
        },
        results: {
          viewMode: res.viewMode === 'list' ? 'list' : 'grid',
          pageSize: sanitizePositiveInt(res.pageSize, 50),
          sortBy: VALID_RESULT_SORTS.has(res.sortBy) ? res.sortBy : 'order',
          sortDir: res.sortDir === 'desc' ? 'desc' : 'asc',
          activeTab: res.activeTab === 'csv' ? 'csv' : 'gallery',
          csvPlatform: VALID_EXPORT_PLATFORMS.has(res.csvPlatform) ? res.csvPlatform : 'adobe_stock'
        }
      };
      this._storage.setItem(this._storageKey, JSON.stringify(payload));
    } catch {
      // Ignore storage quota or serialization errors
    }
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
    if (
      partial &&
      (Object.prototype.hasOwnProperty.call(partial, 'workspace') ||
        Object.prototype.hasOwnProperty.call(partial, 'results') ||
        Object.prototype.hasOwnProperty.call(partial, 'activeJob'))
    ) {
      if (Object.prototype.hasOwnProperty.call(partial, 'activeJob') && !partial.workspace) {
        const jobId = sanitizePositiveId(partial.activeJob?.id);
        if (jobId !== null) {
          this._state = {
            ...this._state,
            workspace: { ...this._state.workspace, lastDisplayedJobId: jobId }
          };
        }
      }
      this._persistSession();
    }
    this._notify();
  }

  patchWorkspace(partial) {
    this._state = {
      ...this._state,
      workspace: { ...this._state.workspace, ...partial }
    };
    this._persistSession();
    this._notify();
  }

  patchResults(partial) {
    const nextResults = { ...this._state.results, ...partial };
    if (partial && Object.prototype.hasOwnProperty.call(partial, 'sortBy')) {
      nextResults.sortBy = VALID_RESULT_SORTS.has(partial.sortBy) ? partial.sortBy : 'order';
    }
    let nextLogsUi = this._state.logsUi;
    if (partial && Object.prototype.hasOwnProperty.call(partial, 'selectedJobId')) {
      const syncedId = sanitizePositiveId(partial.selectedJobId);
      nextResults.selectedJobId = syncedId;
      nextLogsUi = { ...nextLogsUi, jobId: syncedId };
    }
    this._state = {
      ...this._state,
      results: nextResults,
      logsUi: nextLogsUi
    };
    this._persistSession();
    this._notify();
  }

  patchLogsUi(partial) {
    const nextLogsUi = { ...this._state.logsUi, ...partial };
    let nextResults = this._state.results;
    let shouldPersist = false;
    if (partial && Object.prototype.hasOwnProperty.call(partial, 'jobId')) {
      const syncedId = sanitizePositiveId(partial.jobId);
      nextLogsUi.jobId = syncedId;
      if (nextResults.selectedJobId !== syncedId) {
        nextResults = { ...nextResults, selectedJobId: syncedId };
        shouldPersist = true;
      }
    }
    this._state = {
      ...this._state,
      logsUi: nextLogsUi,
      results: nextResults
    };
    if (shouldPersist) {
      this._persistSession();
    }
    this._notify();
  }

  removeJobLogs(jobId, jobUid = '') {
    const targetId = sanitizePositiveId(jobId);
    const targetUid = String(jobUid || '').trim();
    if (targetId === null && !targetUid) {
      return;
    }
    const matchesTarget = (entry) => {
      if (targetId !== null && entry?.db_job_id != null && Number(entry.db_job_id) === targetId) {
        return true;
      }
      if (targetUid && String(entry?.job_id || '').trim() === targetUid) {
        return true;
      }
      return false;
    };

    const currentLogs = this._state.logs || [];
    const filtered = currentLogs.filter((entry) => !matchesTarget(entry));
    let changed = filtered.length !== currentLogs.length;

    const currentBuckets = this._state.logsByJobId || {};
    let nextBuckets = currentBuckets;
    const targetKey = targetId !== null ? String(targetId) : '';
    if (targetKey && Object.prototype.hasOwnProperty.call(currentBuckets, targetKey)) {
      nextBuckets = { ...currentBuckets };
      delete nextBuckets[targetKey];
      changed = true;
    }
    if (targetUid) {
      for (const [bucketKey, bucketEntries] of Object.entries(nextBuckets)) {
        const list = Array.isArray(bucketEntries) ? bucketEntries : [];
        const kept = list.filter((entry) => !matchesTarget(entry));
        if (kept.length !== list.length) {
          if (nextBuckets === currentBuckets) {
            nextBuckets = { ...currentBuckets };
          }
          if (kept.length === 0) {
            delete nextBuckets[bucketKey];
          } else {
            nextBuckets[bucketKey] = kept;
          }
          changed = true;
        }
      }
    }

    if (changed) {
      this._state = { ...this._state, logs: filtered, logsByJobId: nextBuckets };
      this._notify();
    }
  }

  setSettings(nextSettings) {
    const merged = { ...DEFAULT_SETTINGS, ...(nextSettings || {}) };
    const nextResults = Array.isArray(merged.csv_export_platforms)
      ? { ...this._state.results, selectedPlatforms: [...merged.csv_export_platforms] }
      : this._state.results;
    let nextSafeStorage = this._state.safeStorageStatus;
    if (merged.safe_storage_status && typeof merged.safe_storage_status === 'object') {
      const prev = this._state.safeStorageStatus;
      const incoming = merged.safe_storage_status;
      nextSafeStorage = {
        available:
          typeof incoming.available === 'boolean'
            ? incoming.available
            : typeof prev?.available === 'boolean'
              ? prev.available
              : true,
        key_reset: Boolean(prev?.key_reset || incoming.key_reset),
        decrypt_failures: Number(incoming.decrypt_failures ?? prev?.decrypt_failures ?? 0),
        plaintext_fallback_allowed: Boolean(
          incoming.plaintext_fallback_allowed ?? prev?.plaintext_fallback_allowed
        ),
        reason: String(incoming.reason || prev?.reason || '')
      };
    }
    this._state = {
      ...this._state,
      settings: merged,
      results: nextResults,
      safeStorageStatus: nextSafeStorage
    };
    this._notify();
  }

  setActiveJob(job, items = null) {
    const jobId = sanitizePositiveId(job?.id);
    const next = {
      ...this._state,
      activeJob: job || null,
      workspace: {
        ...this._state.workspace,
        lastDisplayedJobId: jobId
      }
    };
    if (Array.isArray(items)) {
      next.activeItems = items;
    }
    this._state = next;
    this._persistSession();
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
        lastDisplayedJobId: null,
        sourcePaths: [],
        stagedFiles: [],
        inspection: null,
        page: 1,
        selectedIds: [],
        checkedIds: []
      }
    };
    this._persistSession();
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
        lastDisplayedJobId: null,
        sourcePaths: restoredSources,
        stagedFiles: restoredFiles,
        page: 1,
        selectedIds: [],
        checkedIds: []
      }
    };
    this._persistSession();
    this._notify();
  }

  clearLogs(jobId = null) {
    const targetId = sanitizePositiveId(jobId);
    if (targetId !== null) {
      this.removeJobLogs(targetId);
      return;
    }
    this._state = { ...this._state, logs: [], logsByJobId: {} };
    this._notify();
  }

  resetUiPreferences() {
    if (this._storage && typeof this._storage.removeItem === 'function') {
      try {
        this._storage.removeItem(this._storageKey);
      } catch {
        // Ignore storage removal errors
      }
    }
    const defaults = createInitialState(null);
    this._state = {
      ...this._state,
      workspace: {
        ...this._state.workspace,
        openSections: { ...defaults.workspace.openSections },
        viewMode: defaults.workspace.viewMode,
        pageSize: defaults.workspace.pageSize,
        page: 1,
        search: '',
        recursive: false
      },
      results: {
        ...this._state.results,
        activeTab: defaults.results.activeTab,
        viewMode: defaults.results.viewMode,
        sortBy: defaults.results.sortBy,
        sortDir: defaults.results.sortDir,
        page: 1,
        pageSize: defaults.results.pageSize,
        csvPlatform: defaults.results.csvPlatform,
        selectedPlatforms: [...defaults.results.selectedPlatforms],
        filters: { ...defaults.results.filters }
      }
    };
    this._notify();
  }

  resetAllState(nextSettings = DEFAULT_SETTINGS) {
    if (this._storage && typeof this._storage.removeItem === 'function') {
      try {
        this._storage.removeItem(this._storageKey);
      } catch {
        // Ignore storage removal errors
      }
    }
    this._seenFinishedPopupKeys.clear();
    const fresh = createInitialState(null);
    const mergedSettings = { ...DEFAULT_SETTINGS, ...(nextSettings || {}) };
    this._state = {
      ...fresh,
      route: this._state.route,
      appVersion: this._state.appVersion,
      platform: this._state.platform,
      bridgeStatus: this._state.bridgeStatus,
      bridgeMessage: this._state.bridgeMessage,
      safeStorageStatus: this._state.safeStorageStatus,
      wsStatus: this._state.wsStatus,
      dependencies: { ...(this._state.dependencies || {}) },
      downloadStatus: { ...(this._state.downloadStatus || {}) },
      providers: Array.isArray(this._state.providers) ? [...this._state.providers] : [],
      settings: mergedSettings,
      results: {
        ...fresh.results,
        selectedPlatforms: Array.isArray(mergedSettings.csv_export_platforms)
          ? [...mergedSettings.csv_export_platforms]
          : fresh.results.selectedPlatforms
      }
    };
    this._notify();
  }

  _normalizeLogEntry(entry) {
    return {
      ...(entry || {}),
      id: entry?.id ?? null,
      job_id: entry?.job_id || '',
      db_job_id: entry?.db_job_id ?? null,
      level: String(entry?.level || 'INFO').toUpperCase(),
      timestamp: entry?.timestamp || '',
      created_at: entry?.created_at || null,
      message: entry?.message || ''
    };
  }

  _mergeLogLists(existingList, incomingList) {
    const merged = [];
    const indexByRowId = new Map();
    const indexByContent = new Map();

    const upsert = (raw) => {
      if (!raw || typeof raw !== 'object') {
        return;
      }
      const item = this._normalizeLogEntry(raw);
      const rowIdKey = item.id != null ? `id:${item.id}` : '';
      const contentKey = buildLogDedupKey(item);

      if (rowIdKey && indexByRowId.has(rowIdKey)) {
        const idx = indexByRowId.get(rowIdKey);
        merged[idx] = { ...merged[idx], ...item };
        indexByContent.set(contentKey, idx);
        return;
      }
      if (indexByContent.has(contentKey)) {
        const idx = indexByContent.get(contentKey);
        const prev = merged[idx];
        const nextItem = item.id != null ? { ...prev, ...item } : { ...item, ...prev };
        merged[idx] = nextItem;
        if (nextItem.id != null) {
          indexByRowId.set(`id:${nextItem.id}`, idx);
        }
        return;
      }

      const idx = merged.length;
      merged.push(item);
      if (rowIdKey) {
        indexByRowId.set(rowIdKey, idx);
      }
      indexByContent.set(contentKey, idx);
    };

    for (const item of existingList || []) {
      upsert(item);
    }
    for (const item of incomingList || []) {
      upsert(item);
    }

    const decorated = merged.map((item, idx) => ({
      item,
      idx,
      timeMs: resolveLogSortTimeMs(item)
    }));
    decorated.sort((a, b) => {
      if (a.timeMs !== b.timeMs) {
        return a.timeMs - b.timeMs;
      }
      const aId = a.item.id ?? Number.MAX_SAFE_INTEGER;
      const bId = b.item.id ?? Number.MAX_SAFE_INTEGER;
      if (aId !== bId) {
        return aId - bId;
      }
      return a.idx - b.idx;
    });

    const sorted = decorated.map((d) => d.item);
    return sorted.length > MAX_LOG_ENTRIES
      ? sorted.slice(sorted.length - MAX_LOG_ENTRIES)
      : sorted;
  }

  mergeLogs(entries = []) {
    if (!Array.isArray(entries) || entries.length === 0) {
      return;
    }
    const nextLogs = this._mergeLogLists(this._state.logs, entries);
    this._state = { ...this._state, logs: nextLogs };
    this._notify();
  }

  setJobLogs(jobId, entries = []) {
    const targetId = sanitizePositiveId(jobId);
    if (targetId === null || !Array.isArray(entries)) {
      return;
    }
    const key = String(targetId);
    const normalized = this._mergeLogLists([], entries);
    const nextBuckets = { ...(this._state.logsByJobId || {}) };
    delete nextBuckets[key];
    nextBuckets[key] = normalized;
    const keys = Object.keys(nextBuckets);
    while (keys.length > MAX_CACHED_JOB_LOG_BUCKETS) {
      const oldestKey = keys.shift();
      if (oldestKey && oldestKey !== key) {
        delete nextBuckets[oldestKey];
      }
    }
    this._state = { ...this._state, logsByJobId: nextBuckets };
    this._notify();
  }

  getJobLogs(jobId, jobUid = '') {
    const targetId = sanitizePositiveId(jobId);
    if (targetId === null) {
      return [];
    }
    const targetStr = String(targetId);
    const targetUid = String(jobUid || '').trim();
    const hydrated = Array.isArray(this._state.logsByJobId?.[targetStr])
      ? this._state.logsByJobId[targetStr]
      : [];
    const liveMatching = (this._state.logs || []).filter((entry) => {
      const entryDbId = entry?.db_job_id != null ? String(entry.db_job_id) : '';
      const entryUid = String(entry?.job_id || '').trim();
      const matchesDb = entryDbId !== '' && entryDbId === targetStr;
      const matchesUid = targetUid !== '' && entryUid === targetUid;
      return matchesDb || matchesUid;
    });
    if (hydrated.length === 0 && liveMatching.length === 0) {
      return [];
    }
    if (liveMatching.length === 0) {
      return hydrated;
    }
    return this._mergeLogLists(hydrated, liveMatching);
  }

  appendLog(entry) {
    const normalized = this._normalizeLogEntry(entry);
    const key = buildLogDedupKey(normalized);
    const duplicate = (this._state.logs || []).some(
      (existing) =>
        (normalized.id != null && existing?.id != null && Number(existing.id) === Number(normalized.id)) ||
        buildLogDedupKey(existing) === key
    );
    if (duplicate) {
      return;
    }
    const logs = [...this._state.logs, normalized];
    const trimmed = logs.length > MAX_LOG_ENTRIES ? logs.slice(logs.length - MAX_LOG_ENTRIES) : logs;
    this._state = { ...this._state, logs: trimmed };
    this._notify();
  }

  applyWsEvent(evt, options = {}) {
    if (!evt || typeof evt !== 'object') {
      return;
    }
    const replayingConnected = Boolean(options?.replayingConnected);
    const type = evt.type;
    if (type === 'connected') {
      if (Array.isArray(evt.recent_events)) {
        const recentLogs = evt.recent_events
          .filter((item) => item?.type === 'log')
          .map((item) => ({
            id: item.id ?? null,
            job_id: item.job_id || '',
            db_job_id: item.db_job_id ?? null,
            level: String(item.level || 'INFO').toUpperCase(),
            timestamp: item.timestamp || '',
            created_at: item.created_at || null,
            message: item.message || ''
          }));
        if (recentLogs.length > 0) {
          this.mergeLogs(recentLogs);
        }

        const replayEvents = evt.recent_events.filter(
          (item) => item && REPLAYABLE_WS_EVENT_TYPES.has(item.type)
        );
        for (const replayEvt of replayEvents) {
          const active = this._state.activeJob;
          const selectedResultsJobId = this._state.results?.selectedJobId ?? null;
          const matchesActive = Boolean(
            active &&
              ((replayEvt.job_id !== undefined &&
                replayEvt.job_id !== null &&
                Number(replayEvt.job_id) === Number(active.id)) ||
                (replayEvt.job_uid && active.job_uid && replayEvt.job_uid === active.job_uid))
          );
          const matchesSelectedResults = Boolean(
            selectedResultsJobId !== null &&
              (replayEvt.type === 'item_update' ||
                replayEvt.type === 'csv_export' ||
                replayEvt.type === 'job_finished') &&
              replayEvt.job_id !== undefined &&
              replayEvt.job_id !== null &&
              Number(replayEvt.job_id) === Number(selectedResultsJobId)
          );
          if (matchesActive || matchesSelectedResults) {
            this.applyWsEvent(replayEvt, {
              replayingConnected: true,
              allowResultsOnlyReplay: !matchesActive && matchesSelectedResults
            });
          }
        }
      }
      return;
    }

    if (type === 'log') {
      this.appendLog({
        job_id: evt.job_id || '',
        db_job_id: evt.db_job_id ?? null,
        level: String(evt.level || 'INFO').toUpperCase(),
        timestamp: evt.timestamp || '',
        message: evt.message || ''
      });
      return;
    }

    if (type === 'job_started') {
      const resolvedId = evt.job_id ?? this._state.activeJob?.id;
      const nextJob = {
        ...(this._state.activeJob || {}),
        id: resolvedId,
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
        lastJobFinished: null,
        workspace: {
          ...this._state.workspace,
          lastDisplayedJobId: sanitizePositiveId(resolvedId) ?? this._state.workspace?.lastDisplayedJobId ?? null
        }
      };
      this._persistSession();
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
      const matchesActive = replayingConnected
        ? Boolean(
            active &&
              ((evt.job_id !== undefined &&
                evt.job_id !== null &&
                Number(evt.job_id) === Number(active.id)) ||
                (evt.job_uid && active.job_uid && evt.job_uid === active.job_uid))
          )
        : !active ||
          evt.job_id === undefined ||
          evt.job_id === active.id ||
          evt.job_uid === active.job_uid;

      const hasItemId = evt.item_id !== undefined && evt.item_id !== null && evt.item_id !== '';
      let nextActiveItems = this._state.activeItems;
      if (matchesActive) {
        const items = [...this._state.activeItems];
        const idx = items.findIndex((entry) =>
          hasItemId
            ? entry.id === evt.item_id
            : Boolean(evt.filename && entry.filename === evt.filename)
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
          error_code: Object.prototype.hasOwnProperty.call(evt, 'error_code')
            ? (evt.error_code ?? '')
            : (existing.error_code ?? ''),
          error_message: Object.prototype.hasOwnProperty.call(evt, 'error_message')
            ? (evt.error_message ?? '')
            : (existing.error_message ?? ''),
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
          if (!hasItemId || entry.id !== evt.item_id) {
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
            error_code: Object.prototype.hasOwnProperty.call(evt, 'error_code')
              ? (evt.error_code ?? '')
              : (entry.error_code ?? ''),
            error_message: Object.prototype.hasOwnProperty.call(evt, 'error_message')
              ? (evt.error_message ?? '')
              : (entry.error_message ?? '')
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
          http_status: evt.http_status ?? null,
          reason: evt.reason || 'Circuit breaker triggered',
          consecutive_failures: evt.consecutive_failures ?? 0
        }
      };
      this._notify();
      return;
    }

    if (type === 'csv_export') {
      if (options?.allowResultsOnlyReplay) {
        return;
      }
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
        ...(options?.allowResultsOnlyReplay
          ? {}
          : {
              lastJobFinished: {
                job_id: finishedJobId,
                status: evt.status ?? nextActive?.status ?? '',
                timestamp: evt.timestamp || '',
                finished_at: evt.finished_at || evt.timestamp || '',
                total_items: evt.total_items ?? nextActive?.total_items ?? 0,
                completed_items: evt.completed_items ?? nextActive?.completed_items ?? 0,
                failed_items: evt.failed_items ?? nextActive?.failed_items ?? 0,
                skipped_items: evt.skipped_items ?? nextActive?.skipped_items ?? 0,
                cancelled_items: evt.cancelled_items ?? nextActive?.cancelled_items ?? 0
              }
            })
      };
      this._notify();
    }
  }
}

export const appStore = new AppStore();
