import test from 'node:test';
import assert from 'node:assert/strict';

import {
  ADOBE_CATEGORIES,
  EXPORT_PLATFORMS,
  PRIORITY_PRESETS,
  SHUTTERSTOCK_IMAGE_CATEGORIES,
  SHUTTERSTOCK_VIDEO_CATEGORIES,
  countWords,
  normalizeStatusBadge,
  parseApiKeysInput,
  parseKeywordsText,
  validateCustomBaseUrlClient,
  validateNumericBounds
} from '../../frontend/services/validators.js';
import { AppStore } from '../../frontend/state.js';
import { ApiBridge, BridgeApiError } from '../../frontend/services/api_bridge.js';
import { BridgeWsClient } from '../../frontend/services/ws_client.js';

test('validators lock exact microstock categories, presets, bounds, and URL rules', () => {
  assert.equal(ADOBE_CATEGORIES.length, 21);
  assert.equal(ADOBE_CATEGORIES[0].value, '1');
  assert.equal(ADOBE_CATEGORIES[20].value, '21');

  assert.equal(SHUTTERSTOCK_IMAGE_CATEGORIES.length, 26);
  assert.equal(SHUTTERSTOCK_VIDEO_CATEGORIES.length, 19);
  assert.ok(SHUTTERSTOCK_IMAGE_CATEGORIES.includes('Sports/Recreation'));
  assert.ok(SHUTTERSTOCK_VIDEO_CATEGORIES.includes('Sports/Recreation'));
  assert.ok(!SHUTTERSTOCK_VIDEO_CATEGORIES.includes('Abstract'));
  assert.ok(!SHUTTERSTOCK_VIDEO_CATEGORIES.includes('Vintage'));

  assert.equal(EXPORT_PLATFORMS.length, 6);
  assert.deepEqual(PRIORITY_PRESETS.Balanced, {
    title_min_words: 5,
    title_max_chars: 165,
    desc_min_words: 5,
    desc_max_chars: 165
  });

  assert.deepEqual(parseApiKeysInput('sk-1, sk-2\nsk-1\n  sk-3  '), ['sk-1', 'sk-2', 'sk-3']);
  assert.deepEqual(
    parseKeywordsText('minimalist desk, flatlay background, Minimalist Desk, coffee cup'),
    ['minimalist desk', 'flatlay background', 'coffee cup']
  );
  assert.equal(countWords('one two   three'), 3);

  assert.equal(validateCustomBaseUrlClient('ftp://bad.host/v1').valid, false);
  assert.equal(validateCustomBaseUrlClient('https://proxy.example.com/v1').valid, true);
  assert.equal(validateNumericBounds({ workers: 99, delay: -1 }).valid, false);
  assert.equal(validateNumericBounds({ workers: 4, delay: 10 }).valid, true);
  assert.equal(normalizeStatusBadge('completed').tone, 'green');
  assert.equal(normalizeStatusBadge('failed').tone, 'red');
});

test('AppStore applies WebSocket events, merges items, matches job_uid logs, and caps log ring at 500', () => {
  const store = new AppStore();

  store.applyWsEvent({ type: 'job_started', job_id: 7, job_uid: 'job-007', total_items: 2 });
  assert.equal(store.getState().activeJob.status, 'running');
  assert.equal(store.getState().activeJob.total_items, 2);

  store.applyWsEvent({
    type: 'item_update',
    job_id: 7,
    item_id: 101,
    filename: 'clip.mp4',
    media_type: 'video',
    status: 'completed',
    exif_status: 'written',
    title: 'Sunset skyline timelapse'
  });
  store.applyWsEvent({
    type: 'job_progress',
    job_id: 7,
    status: 'running',
    total_items: 2,
    completed_items: 1,
    failed_items: 0,
    skipped_items: 0,
    cancelled_items: 0
  });
  assert.equal(store.getState().activeItems.length, 1);
  assert.equal(store.getState().activeItems[0].title, 'Sunset skyline timelapse');

  // Matching log by job_uid while discarding another job_uid
  store.applyWsEvent({ type: 'log', job_id: 'job-007', level: 'info', message: 'Accepted clip' });
  store.applyWsEvent({ type: 'log', job_id: 'other-job', level: 'error', message: 'Ignored' });
  assert.equal(store.getState().logs.length, 1);
  assert.equal(store.getState().logs[0].message, 'Accepted clip');

  store.applyWsEvent({
    type: 'circuit_breaker',
    fatal: true,
    error_code: 'API_KEY_INVALID',
    reason: 'Unauthorized key',
    consecutive_failures: 1
  });
  assert.equal(store.getState().circuitBreaker.fatal, true);
  assert.equal(store.getState().circuitBreaker.error_code, 'API_KEY_INVALID');

  store.applyWsEvent({ type: 'job_finished', status: 'failed', error_message: 'Breaker halted' });
  assert.equal(store.getState().activeJob.status, 'failed');

  for (let i = 0; i < 520; i += 1) {
    store.appendLog({ job_id: 'job-007', level: 'INFO', timestamp: '', message: `line-${i}` });
  }
  assert.equal(store.getState().logs.length, 500);
  assert.equal(store.getState().logs[499].message, 'line-519');
});

test('ApiBridge attaches cached X-Bridge-Token, skips auth on /health, and parses X-Error-Code', async () => {
  const calls = [];
  let tokenFetchCount = 0;
  const mockFetch = async (url, opts) => {
    calls.push({ url, opts });
    if (url.endsWith('/health')) {
      return {
        ok: true,
        status: 200,
        headers: new Map([['content-type', 'application/json']]),
        json: async () => ({ status: 'ok' })
      };
    }
    if (url.includes('/api/providers/models')) {
      return {
        ok: false,
        status: 400,
        headers: new Map([
          ['content-type', 'application/json'],
          ['X-Error-Code', 'SSRF_BLOCKED']
        ]),
        json: async () => ({ detail: 'Blocked loopback host' })
      };
    }
    return {
      ok: true,
      status: 200,
      headers: new Map([['content-type', 'application/json']]),
      json: async () => ({ settings: { provider: 'Custom' } })
    };
  };

  const bridge = new ApiBridge({
    fetchImpl: mockFetch,
    rjMetaProvider: () => ({
      bridgeUrl: 'http://127.0.0.1:8799',
      getBridgeToken: async () => {
        tokenFetchCount += 1;
        return 'secret-token-xyz';
      }
    })
  });

  const health = await bridge.health();
  assert.equal(health.status, 'ok');
  assert.equal(calls[0].opts.headers['X-Bridge-Token'], undefined);

  await bridge.getSettings();
  await bridge.getSettings();
  assert.equal(tokenFetchCount, 1);
  assert.equal(calls[1].opts.headers['X-Bridge-Token'], 'secret-token-xyz');

  await assert.rejects(
    () => bridge.fetchProviderModels({ provider: 'Custom' }),
    (err) => err instanceof BridgeApiError && err.status === 400 && err.code === 'SSRF_BLOCKED'
  );

  const wsUrl = await bridge.buildWsUrl(42);
  assert.equal(wsUrl, 'ws://127.0.0.1:8799/ws/jobs/42?token=secret-token-xyz');
});

test('BridgeWsClient dispatches typed messages, ignores pong, reconnects, and closes cleanly', async () => {
  const sockets = [];
  class FakeSocket {
    constructor(url) {
      this.url = url;
      this.readyState = 0;
      this.sent = [];
      sockets.push(this);
    }
    send(data) {
      this.sent.push(data);
    }
    close() {
      this.readyState = 3;
    }
  }

  const client = new BridgeWsClient({
    urlBuilder: async () => 'ws://127.0.0.1:8765/ws/jobs?token=abc',
    WebSocketImpl: (url) => new FakeSocket(url),
    baseDelayMs: 25,
    maxDelayMs: 50,
    pingIntervalMs: 20
  });

  const statuses = [];
  const updates = [];
  client.on('status', (s) => statuses.push(s));
  client.on('item_update', (m) => updates.push(m));

  await client.connect();
  assert.equal(sockets.length, 1);
  sockets[0].readyState = 1;
  sockets[0].onopen();
  assert.equal(client.getStatus(), 'connected');

  sockets[0].onmessage({ data: JSON.stringify({ type: 'pong' }) });
  sockets[0].onmessage({ data: JSON.stringify({ type: 'item_update', item_id: 9 }) });
  assert.equal(updates.length, 1);
  assert.equal(updates[0].item_id, 9);

  await new Promise((r) => setTimeout(r, 35));
  assert.ok(sockets[0].sent.includes('ping'));

  // Simulate unexpected socket drop triggers reconnect
  sockets[0].readyState = 3;
  sockets[0].onclose();
  await new Promise((r) => setTimeout(r, 50));
  assert.ok(sockets.length >= 2);
  assert.ok(statuses.includes('reconnecting'));

  client.disconnect();
  assert.equal(client.getStatus(), 'disconnected');
});
