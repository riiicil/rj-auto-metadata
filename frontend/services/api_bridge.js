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
    this._cachedTokenPromise = null;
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

  async request(method, path, { body, query, skipAuth = false, headers = {} } = {}) {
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

    let response;
    try {
      response = await this._fetchImpl(url, fetchOptions);
    } catch (err) {
      throw new BridgeApiError(err?.message || 'Cannot reach local backend bridge', {
        status: 0,
        code: 'BRIDGE_UNREACHABLE',
        detail: err?.message || 'Network failure'
      });
    }

    let payload = null;
    const contentType = response.headers?.get?.('content-type') || '';
    if (contentType.includes('application/json')) {
      try {
        payload = await response.json();
      } catch {
        payload = null;
      }
    } else if (typeof response.text === 'function') {
      const rawText = await response.text();
      payload = rawText ? { detail: rawText } : null;
    }

    if (!response.ok) {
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
    return this.request('GET', '/health', { skipAuth: true });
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

  async fetchThumbnailBlob(path, query = {}) {
    const url = `${this.getBridgeUrl()}${path}${buildQuery(query)}`;
    const reqHeaders = {};
    const token = await this.getBridgeToken();
    if (token) {
      reqHeaders['X-Bridge-Token'] = token;
    }
    const response = await this._fetchImpl(url, { method: 'GET', headers: reqHeaders });
    if (!response.ok || typeof response.blob !== 'function') {
      return null;
    }
    return response.blob();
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
