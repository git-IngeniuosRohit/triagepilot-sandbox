export class ApiError extends Error {
  constructor(message, status, payload) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.payload = payload;
  }
}

function detailMessage(payload, fallback) {
  if (typeof payload === 'string' && payload.trim()) {
    return payload.trim();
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

export async function fetchJson(url, options = {}) {
  let response;
  try {
    response = await fetch(url, options);
  } catch (error) {
    if (error && error.name === 'AbortError') {
      throw error;
    }
    throw new ApiError('Unable to reach the TriagePilot backend.', 0, null);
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

export function getHealth(signal) {
  return fetchJson('/api/health', { signal });
}

export function getIssues(signal) {
  return fetchJson('/api/issues', { signal });
}

export function requestTriage(issueNumber, instruction = '', signal) {
  const body = { issue_number: issueNumber };
  const trimmedInstruction =
    typeof instruction === 'string' ? instruction.trim().slice(0, 2000) : '';
  if (trimmedInstruction) {
    body.instruction = trimmedInstruction;
  }

  return fetchJson('/api/triage', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal,
  });
}

export function submitApproval(payload, signal) {
  return fetchJson('/api/approve', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal,
  });
}
