/**
 * Authenticated LRU blob-URL cache for media thumbnails served by FastAPI.
 */
export class ThumbnailLoader {
  constructor({ api, maxEntries = 250 } = {}) {
    this._api = api;
    this._maxEntries = Math.max(20, Number(maxEntries) || 250);
    this._cache = new Map();
    this._inflight = new Map();
  }

  _touch(key, url) {
    if (this._cache.has(key)) {
      this._cache.delete(key);
    }
    this._cache.set(key, url);
    while (this._cache.size > this._maxEntries) {
      const oldestKey = this._cache.keys().next().value;
      const oldestUrl = this._cache.get(oldestKey);
      this._cache.delete(oldestKey);
      if (oldestUrl && typeof URL?.revokeObjectURL === 'function') {
        try {
          URL.revokeObjectURL(oldestUrl);
        } catch {
          // Ignore revoke failures in shims
        }
      }
    }
  }

  async _fetchAndCache(cacheKey, endpoint, query) {
    if (this._cache.has(cacheKey)) {
      const cachedUrl = this._cache.get(cacheKey);
      this._touch(cacheKey, cachedUrl);
      return cachedUrl;
    }
    if (this._inflight.has(cacheKey)) {
      return this._inflight.get(cacheKey);
    }

    const promise = (async () => {
      try {
        if (typeof this._api?.fetchThumbnailBlob !== 'function') {
          return null;
        }
        const blob = await this._api.fetchThumbnailBlob(endpoint, query);
        if (!blob || typeof URL?.createObjectURL !== 'function') {
          return null;
        }
        const objUrl = URL.createObjectURL(blob);
        this._touch(cacheKey, objUrl);
        return objUrl;
      } catch {
        return null;
      } finally {
        this._inflight.delete(cacheKey);
      }
    })();

    this._inflight.set(cacheKey, promise);
    return promise;
  }

  loadAsset(itemId, size = 320) {
    if (!itemId) {
      return Promise.resolve(null);
    }
    const key = `asset:${itemId}:${size}`;
    return this._fetchAndCache(key, `/api/assets/${encodeURIComponent(itemId)}/thumbnail`, { size });
  }

  loadSource(filePath, size = 320) {
    const clean = String(filePath || '').trim();
    if (!clean) {
      return Promise.resolve(null);
    }
    const key = `source:${clean}:${size}`;
    return this._fetchAndCache(key, '/api/folders/thumbnail', { path: clean, size });
  }

  clear() {
    for (const url of this._cache.values()) {
      if (url && typeof URL?.revokeObjectURL === 'function') {
        try {
          URL.revokeObjectURL(url);
        } catch {
          // Ignore
        }
      }
    }
    this._cache.clear();
    this._inflight.clear();
  }
}
