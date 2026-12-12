export const DEFAULT_REQUEST_TIMEOUT_MS = 15_000;

export const ROUTE_TIMEOUTS_MS = Object.freeze({
  health: 3_000,
  folderScan: 30_000,
  createJob: 30_000,
  factoryReset: 30_000,
  providerRemote: 45_000,
  exportCsv: 60_000,
  reEmbedSingle: 60_000,
  reEmbedBulk: 120_000,
  thumbnail: 15_000
});

export function resolveRouteTimeoutMs(
  method,
  path,
  body = null,
  defaultTimeoutMs = DEFAULT_REQUEST_TIMEOUT_MS
) {
  const upperMethod = String(method || 'GET').toUpperCase();
  const cleanPath = String(path || '').split('?')[0];
  if (cleanPath === '/health') {
    return ROUTE_TIMEOUTS_MS.health;
  }
  if (cleanPath === '/api/folders/validate' || cleanPath === '/api/folders/inspect-sources') {
    return ROUTE_TIMEOUTS_MS.folderScan;
  }
  if (upperMethod === 'POST' && cleanPath === '/api/jobs') {
    return ROUTE_TIMEOUTS_MS.createJob;
  }
  if (upperMethod === 'POST' && cleanPath === '/api/system/factory-reset') {
    return ROUTE_TIMEOUTS_MS.factoryReset;
  }
  if (
    upperMethod === 'POST' &&
    (cleanPath === '/api/providers/models' || cleanPath === '/api/providers/verify-keys')
  ) {
    return ROUTE_TIMEOUTS_MS.providerRemote;
  }
  if (upperMethod === 'POST' && cleanPath.startsWith('/api/exports/')) {
    return ROUTE_TIMEOUTS_MS.exportCsv;
  }
  if (upperMethod === 'POST' && cleanPath === '/api/assets/bulk-reembed-exif') {
    return ROUTE_TIMEOUTS_MS.reEmbedBulk;
  }
  if (upperMethod === 'POST' && /^\/api\/assets\/[^/]+\/re-embed$/.test(cleanPath)) {
    return ROUTE_TIMEOUTS_MS.reEmbedSingle;
  }
  if (
    upperMethod === 'PATCH' &&
    (/^\/api\/assets\/[^/]+$/.test(cleanPath) || /^\/api\/jobs\/[^/]+\/items\/[^/]+$/.test(cleanPath)) &&
    body &&
    typeof body === 'object' &&
    body.re_embed_exif
  ) {
    return ROUTE_TIMEOUTS_MS.reEmbedSingle;
  }
  return defaultTimeoutMs;
}

export class BridgeApiError extends Error {
  constructor(message, { status = 0, code = '', detail = '', payload = null } = {}) {
    super(message || detail || 'Bridge request failed');
    this.name = 'BridgeApiError';
    this.status = status;
    this.code = code;
    this.detail = detail || message || '';
    this.payload = payload;
  }
}

function buildQuery(params = {}) {
  const usp = new URLSearchParams();
  for (const [key, val] of Object.entries(params)) {
    if (val === undefined || val === null || val === '') {
      continue;
    }
    usp.set(key, String(val));
  }
  const str = usp.toString();
  return str ? `?${str}` : '';
}

/**
 * HTTP client for the local FastAPI bridge enforcing per-launch X-Bridge-Token auth.
 */
export class ApiBridge {
  constructor(options = {}) {
    this._fetchImpl = options.fetchImpl || ((...args) => globalThis.fetch(...args));
    this._rjMetaProvider = options.rjMetaProvider || (() => globalThis.window?.rjMeta || null);
    this._tokenOverride = options.tokenOverride || null;
    this._defaultTimeoutMs =
      typeof options.defaultTimeoutMs === 'number' && options.defaultTimeoutMs >= 0
        ? options.defaultTimeoutMs
        : DEFAULT_REQUEST_TIMEOUT_MS;
    this._cachedTokenPromise = null;
    this._unreachableListeners = new Set();
  }

  onUnreachable(listener) {
    if (typeof listener !== 'function') {
      return () => {};
    }
    this._unreachableListeners.add(listener);
    return () => {
      this._unreachableListeners.delete(listener);
    };
  }

  _notifyUnreachable(details) {
    for (const listener of [...this._unreachableListeners]) {
      try {
        listener(details);
      } catch {
        // Keep listener isolation intact
      }
    }
  }

  getBridgeUrl() {
    const rjMeta = this._rjMetaProvider();
    const url = rjMeta?.bridgeUrl || 'http://127.0.0.1:8765';
    return String(url).replace(/\/+$/, '');
  }

  async getBridgeToken() {
    if (this._tokenOverride) {
      return this._tokenOverride;
    }
    const rjMeta = this._rjMetaProvider();
    if (!rjMeta || typeof rjMeta.getBridgeToken !== 'function') {
      return '';
    }
    if (!this._cachedTokenPromise) {
      this._cachedTokenPromise = Promise.resolve(rjMeta.getBridgeToken()).catch((err) => {
        this._cachedTokenPromise = null;
        throw err;
      });
    }
    return this._cachedTokenPromise;
  }

  clearCachedToken() {
    this._cachedTokenPromise = null;
  }

  async request(
    method,
    path,
    { body, query, skipAuth = false, headers = {}, timeoutMs, suppressUnreachableEvent = false } = {}
  ) {
    const url = `${this.getBridgeUrl()}${path}${buildQuery(query)}`;
    const reqHeaders = { ...headers };
    if (!skipAuth) {
      const token = await this.getBridgeToken();
      if (token) {
        reqHeaders['X-Bridge-Token'] = token;
      }
    }

    const fetchOptions = {
      method,
      headers: reqHeaders
    };
    if (body !== undefined) {
      reqHeaders['Content-Type'] = reqHeaders['Content-Type'] || 'application/json';
      fetchOptions.body = typeof body === 'string' ? body : JSON.stringify(body);
    }

    let effectiveTimeoutMs;
    if (timeoutMs === 0 || timeoutMs === null) {
      effectiveTimeoutMs = 0;
    } else if (typeof timeoutMs === 'number' && Number.isFinite(timeoutMs) && timeoutMs > 0) {
      effectiveTimeoutMs = timeoutMs;
    } else {
      effectiveTimeoutMs = resolveRouteTimeoutMs(method, path, body, this._defaultTimeoutMs);
    }

    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    if (controller) {
      fetchOptions.signal = controller.signal;
    }

    let timeoutId = null;
    let timedOut = false;
    let timeoutPromise = null;
    if (effectiveTimeoutMs > 0) {
      let rejectTimeout;
      timeoutPromise = new Promise((_, reject) => {
        rejectTimeout = reject;
      });
      timeoutId = setTimeout(() => {
        timedOut = true;
        try {
          controller?.abort(new Error(`Request timed out after ${effectiveTimeoutMs}ms`));
        } catch {
          // Ignore abort errors
        }
        const err = new Error(`Request timed out after ${effectiveTimeoutMs}ms`);
        err.name = 'TimeoutError';
        rejectTimeout(err);
      }, effectiveTimeoutMs);
    }

    const runWithTimeout = async (promise) => {
      const wrapped = Promise.resolve(promise);
      wrapped.catch(() => {});
      return timeoutPromise ? await Promise.race([wrapped, timeoutPromise]) : await wrapped;
    };

    let response;
    let payload = null;
    try {
      try {
        response = await runWithTimeout(this._fetchImpl(url, fetchOptions));
      } catch (err) {
        if (timedOut || err?.name === 'TimeoutError' || err?.name === 'AbortError') {
          throw new BridgeApiError('Local backend request timed out', {
            status: 0,
            code: 'BRIDGE_TIMEOUT',
            detail:
              effectiveTimeoutMs > 0
                ? `Request timed out after ${effectiveTimeoutMs}ms`
                : 'Request timed out'
          });
        }
        const unreachableErr = new BridgeApiError(
          err?.message || 'Cannot reach local backend bridge',
          {
            status: 0,
            code: 'BRIDGE_UNREACHABLE',
            detail: err?.message || 'Network failure'
          }
        );
        if (!suppressUnreachableEvent) {
          this._notifyUnreachable({ method, path, error: unreachableErr });
        }
        throw unreachableErr;
      }

      const contentType = response.headers?.get?.('content-type') || '';
      if (contentType.includes('application/json')) {
        try {
          payload = await runWithTimeout(response.json());
        } catch (err) {
          if (timedOut || err?.name === 'TimeoutError' || err?.name === 'AbortError') {
            throw new BridgeApiError('Local backend request timed out', {
              status: 0,
              code: 'BRIDGE_TIMEOUT',
              detail:
                effectiveTimeoutMs > 0
                  ? `Request timed out after ${effectiveTimeoutMs}ms`
                  : 'Request timed out'
            });
          }
          payload = null;
        }
      } else if (typeof response.text === 'function') {
        try {
          const rawText = await runWithTimeout(response.text());
          payload = rawText ? { detail: rawText } : null;
        } catch (err) {
          if (timedOut || err?.name === 'TimeoutError' || err?.name === 'AbortError') {
            throw new BridgeApiError('Local backend request timed out', {
              status: 0,
              code: 'BRIDGE_TIMEOUT',
              detail:
                effectiveTimeoutMs > 0
                  ? `Request timed out after ${effectiveTimeoutMs}ms`
                  : 'Request timed out'
            });
          }
          payload = null;
        }
      }
    } finally {
      if (timeoutId !== null) {
        clearTimeout(timeoutId);
      }
    }

    if (!response.ok) {
      if (response.status === 401) {
        this.clearCachedToken();
      }
      const errorCode =
        response.headers?.get?.('X-Error-Code') ||
        response.headers?.get?.('x-error-code') ||
        payload?.code ||
        '';
      const detail =
        typeof payload?.detail === 'string'
          ? payload.detail
          : Array.isArray(payload?.detail)
            ? payload.detail.map((d) => `${(d.loc || []).join('.')}: ${d.msg}`).join('; ')
            : `HTTP ${response.status}`;
      throw new BridgeApiError(detail, {
        status: response.status,
        code: errorCode,
        detail,
        payload
      });
    }

    return payload;
  }

  health() {
    return this.request('GET', '/health', {
      skipAuth: true,
      suppressUnreachableEvent: true
    });
  }

  getDependencies() {
    return this.request('GET', '/api/system/dependencies');
  }

  getSecurityStatus() {
    return this.request('GET', '/api/system/security-status');
  }

  getDownloadStatus() {
    return this.request('GET', '/api/system/downloads/status');
  }

  downloadTool(tool, force = false) {
    return this.request('POST', `/api/system/tools/${encodeURIComponent(tool)}/download`, {
      query: { force: force ? 'true' : 'false' }
    });
  }

  openLogsFolder() {
    return this.request('POST', '/api/system/open-logs');
  }

  factoryReset() {
    return this.request('POST', '/api/system/factory-reset');
  }

  getLogs(params = {}) {
    return this.request('GET', '/api/logs', { query: params });
  }

  getJobLogs(jobId, params = {}) {
    return this.request('GET', `/api/jobs/${encodeURIComponent(jobId)}/logs`, { query: params });
  }

  getSettings() {
    return this.request('GET', '/api/settings');
  }

  saveSettings(settings) {
    return this.request('PUT', '/api/settings', { body: settings });
  }

  resetSettings() {
    return this.request('POST', '/api/settings/reset');
  }

  revealProviderKeys(provider) {
    return this.request('POST', '/api/settings/reveal-keys', {
      body: { provider }
    });
  }

  getProviders() {
    return this.request('GET', '/api/providers');
  }

  fetchProviderModels(body) {
    return this.request('POST', '/api/providers/models', { body });
  }

  verifyProviderKeys(body) {
    return this.request('POST', '/api/providers/verify-keys', { body });
  }

  validateFolders(body) {
    return this.request('POST', '/api/folders/validate', { body });
  }

  inspectSources(body) {
    return this.request('POST', '/api/folders/inspect-sources', { body });
  }

  createJob(body) {
    return this.request('POST', '/api/jobs', { body });
  }

  listJobs(params = {}) {
    return this.request('GET', '/api/jobs', { query: params });
  }

  getJob(jobId) {
    return this.request('GET', `/api/jobs/${encodeURIComponent(jobId)}`);
  }

  listJobItems(jobId, params = {}) {
    return this.request('GET', `/api/jobs/${encodeURIComponent(jobId)}/items`, { query: params });
  }

  patchJobItem(jobId, itemId, body) {
    return this.request(
      'PATCH',
      `/api/jobs/${encodeURIComponent(jobId)}/items/${encodeURIComponent(itemId)}`,
      { body }
    );
  }

  stopJob(jobId, mode = 'graceful') {
    return this.request('POST', `/api/jobs/${encodeURIComponent(jobId)}/stop`, {
      body: { mode }
    });
  }

  retryFailed(jobId, body = {}) {
    return this.request('POST', `/api/jobs/${encodeURIComponent(jobId)}/retry-failed`, { body });
  }

  deleteJob(jobId) {
    return this.request('DELETE', `/api/jobs/${encodeURIComponent(jobId)}`);
  }

  listAssets(params = {}) {
    return this.request('GET', '/api/assets', { query: params });
  }

  getAsset(itemId) {
    return this.request('GET', `/api/assets/${encodeURIComponent(itemId)}`);
  }

  deleteAsset(itemId) {
    return this.request('DELETE', `/api/assets/${encodeURIComponent(itemId)}`);
  }

  bulkDeleteAssets(itemIds) {
    return this.request('POST', '/api/assets/bulk-delete', {
      body: { item_ids: Array.isArray(itemIds) ? itemIds : [] }
    });
  }

  patchAsset(itemId, body) {
    return this.request('PATCH', `/api/assets/${encodeURIComponent(itemId)}`, { body });
  }

  bulkPatchAssets(itemIds, patch) {
    return this.request('POST', '/api/assets/bulk-patch', {
      body: {
        item_ids: Array.isArray(itemIds) ? itemIds : [],
        patch: patch || {}
      }
    });
  }

  reEmbedAssetExif(itemId) {
    return this.request('POST', `/api/assets/${encodeURIComponent(itemId)}/re-embed`);
  }

  bulkReEmbedAssetsExif(itemIds) {
    return this.request('POST', '/api/assets/bulk-reembed-exif', {
      body: { item_ids: Array.isArray(itemIds) ? itemIds : [] }
    });
  }

  async fetchThumbnailBlob(path, query = {}, { timeoutMs } = {}) {
    const url = `${this.getBridgeUrl()}${path}${buildQuery(query)}`;
    const reqHeaders = {};
    const token = await this.getBridgeToken();
    if (token) {
      reqHeaders['X-Bridge-Token'] = token;
    }

    let effectiveTimeoutMs;
    if (timeoutMs === 0 || timeoutMs === null) {
      effectiveTimeoutMs = 0;
    } else if (typeof timeoutMs === 'number' && Number.isFinite(timeoutMs) && timeoutMs > 0) {
      effectiveTimeoutMs = timeoutMs;
    } else {
      effectiveTimeoutMs = ROUTE_TIMEOUTS_MS.thumbnail;
    }

    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    const fetchOptions = {
      method: 'GET',
      headers: reqHeaders,
      ...(controller ? { signal: controller.signal } : {})
    };

    let timeoutId = null;
    let timeoutPromise = null;
    if (effectiveTimeoutMs > 0) {
      let rejectTimeout;
      timeoutPromise = new Promise((_, reject) => {
        rejectTimeout = reject;
      });
      timeoutId = setTimeout(() => {
        try {
          controller?.abort(new Error(`Thumbnail request timed out after ${effectiveTimeoutMs}ms`));
        } catch {
          // Ignore abort errors
        }
        const err = new Error(`Thumbnail request timed out after ${effectiveTimeoutMs}ms`);
        err.name = 'TimeoutError';
        rejectTimeout(err);
      }, effectiveTimeoutMs);
    }

    const runWithTimeout = async (promise) => {
      const wrapped = Promise.resolve(promise);
      wrapped.catch(() => {});
      return timeoutPromise ? await Promise.race([wrapped, timeoutPromise]) : await wrapped;
    };

    try {
      const response = await runWithTimeout(this._fetchImpl(url, fetchOptions));
      if (response.status === 401) {
        this.clearCachedToken();
      }
      if (!response.ok || typeof response.blob !== 'function') {
        return null;
      }
      return await runWithTimeout(response.blob());
    } catch {
      return null;
    } finally {
      if (timeoutId !== null) {
        clearTimeout(timeoutId);
      }
    }
  }

  getExportPlatforms() {
    return this.request('GET', '/api/exports/platforms');
  }

  getJobExports(jobId, outputDir = '') {
    return this.request('GET', `/api/exports/${encodeURIComponent(jobId)}`, {
      query: outputDir ? { output_dir: outputDir } : {}
    });
  }

  exportJobCsvs(jobId, body = {}) {
    return this.request('POST', `/api/exports/${encodeURIComponent(jobId)}`, { body });
  }

  async buildWsUrl(jobId = null) {
    const httpBase = this.getBridgeUrl();
    const wsBase = httpBase.replace(/^http:/i, 'ws:').replace(/^https:/i, 'wss:');
    const token = await this.getBridgeToken();
    const path = jobId !== null && jobId !== undefined ? `/ws/jobs/${encodeURIComponent(jobId)}` : '/ws/jobs';
    const qp = token ? `?token=${encodeURIComponent(token)}` : '';
    return `${wsBase}${path}${qp}`;
  }
}

export const apiBridge = new ApiBridge();
