import assert from 'node:assert/strict';
import test from 'node:test';

import {
  DEFAULT_PRODUCTION_API_BASE_URL,
  fetchJson,
  resolveApiUrl,
} from '../src/lib/api.js';

test('resolveApiUrl uses relative /api routes in local development and tests', () => {
  assert.equal(resolveApiUrl('/api/health', { env: { PROD: false } }), '/api/health');
  assert.equal(resolveApiUrl('/api/triage', { env: undefined }), '/api/triage');
});

test('resolveApiUrl uses Render production backend directly when built for production', () => {
  assert.equal(
    resolveApiUrl('/api/health', { env: { PROD: true } }),
    `${DEFAULT_PRODUCTION_API_BASE_URL}/api/health`,
  );
  assert.equal(
    resolveApiUrl('/api/triage', { env: { PROD: true } }),
    `${DEFAULT_PRODUCTION_API_BASE_URL}/api/triage`,
  );
});

test('resolveApiUrl honors explicit VITE_API_BASE_URL without trailing slash duplicates', () => {
  assert.equal(
    resolveApiUrl('/api/issues', {
      env: { PROD: true, VITE_API_BASE_URL: 'https://custom-api.example.com///' },
    }),
    'https://custom-api.example.com/api/issues',
  );
});

test('fetchJson suppresses raw HTML gateway error bodies into a clean status message', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () =>
    new Response('<!DOCTYPE html><html><body>502 Bad Gateway</body></html>', {
      status: 502,
      headers: { 'Content-Type': 'text/html' },
    });

  try {
    await assert.rejects(
      () => fetchJson('https://triagepilot-api-tkld.onrender.com/api/triage'),
      (error) => {
        assert.equal(error.status, 502);
        assert.equal(error.message, 'Request failed with HTTP 502.');
        assert.equal(error.message.includes('<!DOCTYPE html>'), false);
        return true;
      },
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});
