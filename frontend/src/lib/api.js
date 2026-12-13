export class ApiError extends Error {
  constructor(message, status, payload) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.payload = payload;
  }
}

function detailMessage(payload, fallback) {
  if (typeof payload === 'string') {
    const trimmed = payload.trim();
    if (!trimmed || /^<(?:!doctype|html)\b/i.test(trimmed)) {
      return fallback;
    }
    return trimmed.slice(0, 300);
  }

  if (payload && typeof payload.detail === 'string' && payload.detail.trim()) {
    return payload.detail.trim();
  }

  if (payload && Array.isArray(payload.detail)) {
    const details = payload.detail
      .map((item) => {
        if (typeof item === 'string') return item;
        if (item && typeof item.msg === 'string') return item.msg;
        return '';
      })
      .filter(Boolean);
    if (details.length) {
      return details.join('; ');
    }
  }

  return fallback;
}

export const WARMUP_THRESHOLD_MS = 4000;

export async function fetchJson(url, options = {}) {
  const { onSlow, slowMs = WARMUP_THRESHOLD_MS, ...fetchOptions } = options;
  let slowTimer = null;
  if (typeof onSlow === 'function' && slowMs > 0) {
    slowTimer = setTimeout(() => {
      try {
        onSlow();
      } catch {
        // Ignore slow-notification callback failures.
      }
    }, slowMs);
  }

  let response;
  try {
    response = await fetch(url, fetchOptions);
  } catch (error) {
    if (error && error.name === 'AbortError') {
      throw error;
    }
    throw new ApiError('Unable to reach the TriagePilot backend.', 0, null);
  } finally {
    if (slowTimer !== null) {
      clearTimeout(slowTimer);
    }
  }

  const raw = await response.text();
  let payload = null;
  if (raw) {
    try {
      payload = JSON.parse(raw);
    } catch {
      payload = raw;
    }
  }

  if (!response.ok) {
    throw new ApiError(
      detailMessage(payload, `Request failed with HTTP ${response.status}.`),
      response.status,
      payload,
    );
  }

  return payload;
}

export function apiErrorMessage(error) {
  if (error instanceof ApiError) {
    return error.message;
  }
  if (error instanceof Error && error.message) {
    return error.message;
  }
  return 'An unexpected error occurred.';
}

export const DEFAULT_PRODUCTION_API_BASE_URL =
  'https://triagepilot-api-tkld.onrender.com';

export function resolveApiUrl(path, { env = import.meta.env } = {}) {
  const configured =
    typeof env?.VITE_API_BASE_URL === 'string'
      ? env.VITE_API_BASE_URL.trim()
      : '';
  if (configured) {
    return `${configured.replace(/\/+$/, '')}${path}`;
  }
  if (env?.PROD) {
    return `${DEFAULT_PRODUCTION_API_BASE_URL}${path}`;
  }
  return path;
}

export function getHealth(signal, options = {}) {
  return fetchJson(resolveApiUrl('/api/health'), { signal, ...options });
}

export function getIssues(signal, options = {}) {
  return fetchJson(resolveApiUrl('/api/issues'), { signal, ...options });
}

export function requestTriage(issueNumber, instruction = '', signal) {
  const body = { issue_number: issueNumber };
  const trimmedInstruction =
    typeof instruction === 'string' ? instruction.trim().slice(0, 2000) : '';
  if (trimmedInstruction) {
    body.instruction = trimmedInstruction;
  }

  return fetchJson(resolveApiUrl('/api/triage'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal,
  });
}

export function submitApproval(payload, signal) {
  return fetchJson(resolveApiUrl('/api/approve'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal,
  });
}
