/**
 * Auto-reconnecting WebSocket client with exponential backoff and heartbeat pings.
 */
export class BridgeWsClient {
  constructor(options = {}) {
    this._urlBuilder = options.urlBuilder;
    this._WebSocketImpl = options.WebSocketImpl || ((url) => new globalThis.WebSocket(url));
    this._baseDelayMs = options.baseDelayMs || 800;
    this._maxDelayMs = options.maxDelayMs || 10000;
    this._pingIntervalMs = options.pingIntervalMs || 15000;

    this._ws = null;
    this._shouldReconnect = false;
    this._attempt = 0;
    this._reconnectTimer = null;
    this._pingTimer = null;
    this._status = 'disconnected';
    this._listeners = new Map();
  }

  getStatus() {
    return this._status;
  }

  on(eventType, handler) {
    if (typeof handler !== 'function') {
      return () => {};
    }
    if (!this._listeners.has(eventType)) {
      this._listeners.set(eventType, new Set());
    }
    const set = this._listeners.get(eventType);
    set.add(handler);
    return () => {
      set.delete(handler);
    };
  }

  _emit(eventType, payload) {
    const set = this._listeners.get(eventType);
    if (!set) {
      return;
    }
    for (const handler of set) {
      try {
        handler(payload);
      } catch {
        // Keep subscriber isolation intact
      }
    }
  }

  _setStatus(next) {
    if (this._status === next) {
      return;
    }
    this._status = next;
    this._emit('status', next);
  }

  async connect(jobId = null) {
    this._shouldReconnect = true;
    this._clearReconnectTimer();
    this._stopPing();

    if (this._ws && (this._ws.readyState === 0 || this._ws.readyState === 1)) {
      return;
    }

    this._setStatus(this._attempt > 0 ? 'reconnecting' : 'connecting');

    let wsUrl;
    try {
      wsUrl = await this._urlBuilder(jobId);
    } catch {
      this._scheduleReconnect(jobId);
      return;
    }

    let socket;
    try {
      socket = this._WebSocketImpl(wsUrl);
    } catch {
      this._scheduleReconnect(jobId);
      return;
    }

    this._ws = socket;

    socket.onopen = () => {
      this._attempt = 0;
      this._setStatus('connected');
      this._startPing();
    };

    socket.onmessage = (evt) => {
      if (!evt?.data) {
        return;
      }
      let parsed;
      try {
        parsed = JSON.parse(evt.data);
      } catch {
        return;
      }
      if (parsed?.type === 'pong') {
        return;
      }
      this._emit('message', parsed);
      if (parsed?.type) {
        this._emit(parsed.type, parsed);
      }
    };

    socket.onerror = () => {
      this._emit('error', { status: this._status });
    };

    socket.onclose = () => {
      this._ws = null;
      this._stopPing();
      if (this._shouldReconnect) {
        this._scheduleReconnect(jobId);
      } else {
        this._setStatus('disconnected');
      }
    };
  }

  disconnect() {
    this._shouldReconnect = false;
    this._attempt = 0;
    this._clearReconnectTimer();
    this._stopPing();
    if (this._ws) {
      try {
        this._ws.onclose = null;
        this._ws.close();
      } catch {
        // Ignore close races during shutdown
      }
      this._ws = null;
    }
    this._setStatus('disconnected');
  }

  _startPing() {
    this._stopPing();
    if (this._pingIntervalMs <= 0) {
      return;
    }
    this._pingTimer = setInterval(() => {
      if (this._ws && this._ws.readyState === 1) {
        try {
          this._ws.send('ping');
        } catch {
          // Wait for close/reconnect
        }
      }
    }, this._pingIntervalMs);
  }

  _stopPing() {
    if (this._pingTimer !== null) {
      clearInterval(this._pingTimer);
      this._pingTimer = null;
    }
  }

  _clearReconnectTimer() {
    if (this._reconnectTimer !== null) {
      clearTimeout(this._reconnectTimer);
      this._reconnectTimer = null;
    }
  }

  _scheduleReconnect(jobId) {
    if (!this._shouldReconnect) {
      this._setStatus('disconnected');
      return;
    }
    this._clearReconnectTimer();
    const exp = Math.min(this._maxDelayMs, this._baseDelayMs * Math.pow(2, this._attempt));
    this._attempt += 1;
    this._setStatus('reconnecting');
    this._reconnectTimer = setTimeout(() => {
      this._reconnectTimer = null;
      if (this._shouldReconnect) {
        void this.connect(jobId);
      }
    }, exp);
  }
}
