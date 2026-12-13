const LABEL_SEPARATOR = ',';

export const DEFAULT_AGENT_INSTRUCTION =
  'Investigate this GitHub issue. Summarize the problem, assess its severity and user impact, suggest appropriate labels, check for potential duplicates, and draft a helpful maintainer response. Explain the evidence behind your recommendations.';

export function normalizeLabels(labels) {
  if (!Array.isArray(labels)) {
    return [];
  }

  const seen = new Set();
  const normalized = [];

  for (const label of labels) {
    if (typeof label !== 'string') {
      continue;
    }

    const trimmed = label.trim();
    if (!trimmed) {
      continue;
    }

    const key = trimmed.toLowerCase();
    if (seen.has(key)) {
      continue;
    }

    seen.add(key);
    normalized.push(trimmed);
  }

  return normalized;
}

export function parseLabelsInput(value) {
  if (typeof value !== 'string') {
    return [];
  }

  return normalizeLabels(value.split(LABEL_SEPARATOR));
}

function responseLabels(response) {
  if (Array.isArray(response.labels)) {
    return response.labels;
  }

  // Defensive fallback for an API variant that serialises labels as a
  // comma-separated string. The /api/triage contract uses an array.
  if (typeof response.labels === 'string') {
    return response.labels.split(LABEL_SEPARATOR);
  }

  return [];
}

function responseReplyDraft(response) {
  if (typeof response.reply_draft === 'string') {
    return response.reply_draft;
  }

  // Some API/proxy layers camelCase response keys. The backend contract is
  // snake_case, but accepting the alias keeps the controlled textarea from
  // silently falling back to an empty value if that ever changes.
  if (typeof response.replyDraft === 'string') {
    return response.replyDraft;
  }

  return '';
}

function responseIssueNumber(response, fallbackIssueNumber) {
  const value = response.issue_number;
  const parsed = typeof value === 'string' ? Number(value) : value;

  if (Number.isInteger(parsed) && parsed > 0) {
    return parsed;
  }

  return fallbackIssueNumber;
}

/**
 * Turn an /api/triage response into the run object owned by App.
 * Labels and the reply draft live on this object so the visible fields are
 * always populated from the API payload rather than separate, unsynced state.
 */
export function normalizeTriageResponse(data, fallbackIssueNumber) {
  const response = data && typeof data === 'object' ? data : {};
  const labels = normalizeLabels(responseLabels(response));

  return {
    ...response,
    issue_number: responseIssueNumber(response, fallbackIssueNumber),
    labels,
    labelsText: labels.join(', '),
    reply_draft: responseReplyDraft(response),
    duplicate_search:
      response.duplicate_search && typeof response.duplicate_search === 'object'
        ? response.duplicate_search
        : null,
    execution_trace: Array.isArray(response.execution_trace)
      ? response.execution_trace
      : [],
  };
}

/**
 * Build the /api/approve payload from the currently edited result. Labels are
 * parsed from the visible labels field so approval submits exactly what the
 * user sees, including any comma-separated edits.
 */
export function buildApprovalPayload(result, fallbackIssueNumber) {
  const current = result && typeof result === 'object' ? result : {};
  const labels =
    typeof current.labelsText === 'string'
      ? parseLabelsInput(current.labelsText)
      : normalizeLabels(current.labels);

  return {
    issue_number: responseIssueNumber(current, fallbackIssueNumber),
    labels,
    reply_draft: responseReplyDraft(current),
    confirmed: true,
  };
}
