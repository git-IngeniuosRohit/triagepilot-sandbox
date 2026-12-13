import { normalizeLabels } from './triageResult.js';
import { failureCategoryLabel } from './providers.js';

export const SEVERITIES = ['critical', 'high', 'medium', 'low'];

const SEVERITY_LABELS = new Set([
  'critical',
  'high',
  'medium',
  'low',
  'severity: critical',
  'severity: high',
  'severity: medium',
  'severity: low',
  'severity/critical',
  'severity/high',
  'severity/medium',
  'severity/low',
]);

export function normalizeSeverity(value) {
  if (typeof value !== 'string') return null;
  const severity = value.trim().toLowerCase();
  return SEVERITIES.includes(severity) ? severity : null;
}

export function severityFromLabels(labels) {
  for (const label of normalizeLabels(labels)) {
    const normalized = label.toLowerCase();
    if (SEVERITY_LABELS.has(normalized)) {
      return normalizeSeverity(normalized.split(/[\s:/]+/).pop());
    }
  }
  return null;
}

export function formatRelativeTime(value, now = Date.now()) {
  const time = typeof value === 'number' ? value : Date.parse(value);
  if (!Number.isFinite(time)) return '—';

  const diff = Math.max(0, now - time);
  const seconds = Math.floor(diff / 1000);
  if (seconds < 45) return 'just now';
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d ago`;

  return new Date(time).toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
  });
}

export function formatClock(value) {
  const time = typeof value === 'number' ? value : Date.parse(value);
  if (!Number.isFinite(time)) return '—';
  return new Date(time).toLocaleTimeString(undefined, {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

export function formatDateTime(value) {
  const time = typeof value === 'number' ? value : Date.parse(value);
  if (!Number.isFinite(time)) return '—';
  return new Date(time).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function formatDuration(durationMs) {
  if (!Number.isFinite(durationMs) || durationMs < 0) return '—';
  if (durationMs < 1000) return `${Math.max(1, Math.round(durationMs))}ms`;
  if (durationMs < 60000) {
    return `${(durationMs / 1000).toFixed(durationMs < 10000 ? 1 : 0)}s`;
  }
  const minutes = Math.floor(durationMs / 60000);
  const seconds = Math.round((durationMs % 60000) / 1000);
  return `${minutes}m ${seconds}s`;
}

export function computeQueueStats(issues) {
  const safeIssues = Array.isArray(issues) ? issues : [];
  const labelCounts = new Map();
  let labeled = 0;

  for (const issue of safeIssues) {
    const labels = normalizeLabels(issue && issue.labels);
    if (labels.length) labeled += 1;
    for (const label of labels) {
      const key = label.toLowerCase();
      const current = labelCounts.get(key);
      if (current) {
        current.count += 1;
      } else {
        labelCounts.set(key, { name: label, count: 1 });
      }
    }
  }

  const labels = [...labelCounts.values()].sort(
    (a, b) => b.count - a.count || a.name.localeCompare(b.name),
  );

  return {
    total: safeIssues.length,
    labeled,
    unlabeled: safeIssues.length - labeled,
    uniqueLabels: labels.length,
    labels,
  };
}

export function computeSeverityMix(runs) {
  const mix = {
    critical: 0,
    high: 0,
    medium: 0,
    low: 0,
    unknown: 0,
    total: 0,
  };

  for (const run of Array.isArray(runs) ? runs : []) {
    const severity = normalizeSeverity(run && run.result && run.result.severity);
    mix.total += 1;
    if (severity) {
      mix[severity] += 1;
    } else {
      mix.unknown += 1;
    }
  }

  return mix;
}

export function isApprovalPending(run) {
  return Boolean(
    run &&
      run.approval &&
      (run.approval.status === 'pending' || run.approval.status === 'failed'),
  );
}

export function computeSessionStats(runs) {
  const safeRuns = Array.isArray(runs) ? runs : [];
  const stats = {
    total: safeRuns.length,
    gemini: 0,
    fallback: 0,
    duplicateCandidates: 0,
    pendingApprovals: 0,
    applied: 0,
    approvalFailed: 0,
  };

  for (const run of safeRuns) {
    if (run.fallbackUsed) {
      stats.fallback += 1;
    } else {
      stats.gemini += 1;
    }
    stats.duplicateCandidates += Array.isArray(run.result?.duplicate_candidates)
      ? run.result.duplicate_candidates.length
      : 0;

    const approvalStatus = run.approval?.status;
    if (approvalStatus === 'applied') {
      stats.applied += 1;
    } else if (approvalStatus === 'failed') {
      stats.pendingApprovals += 1;
      stats.approvalFailed += 1;
    } else if (approvalStatus === 'pending' || approvalStatus === 'applying') {
      stats.pendingApprovals += 1;
    }
  }

  return stats;
}

export function approvalLabel(run) {
  const status = run && run.approval ? run.approval.status : 'pending';
  if (status === 'applied') return 'Applied';
  if (status === 'failed') return 'Write failed';
  if (status === 'applying') return 'Applying';
  return 'Awaiting review';
}

export function buildActivitySteps(investigation, run) {
  const status = investigation && investigation.status;
  const issueNumber = investigation && investigation.issueNumber;

  if (status === 'idle' || !status) {
    return [];
  }

  if (status === 'running') {
    return [
      {
        key: 'dispatch',
        label: 'Triage request dispatched',
        detail: `POST /api/triage for issue #${issueNumber}.`,
        state: 'done',
        at: investigation.startedAt,
      },
      {
        key: 'awaiting',
        label: 'Awaiting agent response',
        detail: 'The backend is retrieving the issue and running triage.',
        state: 'active',
        at: null,
      },
      {
        key: 'review',
        label: 'Review ready',
        detail: 'A proposal will appear when the request completes.',
        state: 'pending',
        at: null,
      },
    ];
  }

  if (status === 'failed') {
    return [
      {
        key: 'dispatch',
        label: 'Triage request dispatched',
        detail: `POST /api/triage for issue #${issueNumber}.`,
        state: 'done',
        at: investigation.startedAt,
      },
      {
        key: 'failed',
        label: 'Request failed',
        detail: investigation.error || 'The triage request did not complete.',
        state: 'error',
        at: investigation.completedAt,
      },
    ];
  }

  if (status === 'completed' && run) {
    const duplicateCount = Array.isArray(run.result?.duplicate_candidates)
      ? run.result.duplicate_candidates.length
      : 0;
    const result = run.result || {};
    const aiSource = result.ai_source;
    const model = typeof result.model === 'string' ? result.model : '';
    const primaryFailure = result.primary_failure;
    const backupFailure = result.backup_failure;

    const steps = [
      {
        key: 'issue',
        label: 'GitHub issue retrieved',
        detail: `Issue #${run.issueNumber} fetched from the configured repository.`,
        state: 'done',
        at: run.completedAt,
      },
    ];

    if (aiSource === 'backup' && primaryFailure) {
      steps.push({
        key: 'primary-failure',
        label: 'Primary Gemini failed',
        detail: `Primary provider reported ${failureCategoryLabel(
          primaryFailure.category,
        )}; the independent backup project was tried once.`,
        state: 'error',
        at: run.completedAt,
      });
    }

    steps.push({
      key: 'source',
      label: run.fallbackUsed
        ? 'Deterministic fallback generated'
        : aiSource === 'backup'
          ? 'Gemini Backup response received'
          : aiSource === 'primary'
            ? 'Gemini Primary response received'
            : 'Gemini response received',
      detail: run.fallbackUsed
        ? backupFailure
          ? `Primary Gemini failed (${failureCategoryLabel(
              primaryFailure?.category || 'unavailable',
            )}) and backup Gemini failed (${failureCategoryLabel(
              backupFailure.category,
            )}); the deterministic rule path produced this result. No AI content was returned.`
          : primaryFailure
            ? `Primary Gemini failed (${failureCategoryLabel(
                primaryFailure.category,
              )}) and no independent backup completed the request; the deterministic rule path produced this result. No AI content was returned.`
            : 'Gemini did not return a usable result; the deterministic rule path produced this result. No AI content was returned.'
        : `Structured triage was returned by ${
            aiSource === 'backup'
              ? 'Gemini Backup'
              : aiSource === 'primary'
                ? 'Gemini Primary'
                : 'Gemini'
          }${model ? ` (${model})` : ''}.`,
      state: 'done',
      at: run.completedAt,
    });

    steps.push({
      key: 'duplicates',
      label:
        duplicateCount === 0
          ? 'No duplicate candidates returned'
          : `${duplicateCount} duplicate candidate${duplicateCount === 1 ? '' : 's'} returned`,
      detail:
        duplicateCount === 0
          ? 'No similar issues were surfaced for review.'
          : 'Candidates are advisory and are not automatically marked.',
      state: 'done',
      at: run.completedAt,
    });

    steps.push({
      key: 'review',
      label: 'Review ready',
      detail: `Proposal prepared in ${formatDuration(run.durationMs)}.`,
      state: 'done',
      at: run.completedAt,
    });

    if (run.approval?.status === 'applied') {
      steps.push({
        key: 'applied',
        label: 'Applied to GitHub',
        detail: 'The confirmed labels and reply were written by the backend.',
        state: 'done',
        at: run.approval.appliedAt,
      });
    } else if (run.approval?.status === 'applying') {
      steps.push({
        key: 'applying',
        label: 'Applying approved changes',
        detail: 'The confirmed payload is being written to GitHub.',
        state: 'active',
        at: null,
      });
    } else if (run.approval?.status === 'failed') {
      steps.push({
        key: 'approval-failed',
        label: 'GitHub write failed',
        detail: run.approval.error || 'GitHub did not accept the change.',
        state: 'error',
        at: null,
      });
    }

    return steps;
  }

  return [];
}

export function pluralize(count, singular, plural = `${singular}s`) {
  return `${count} ${count === 1 ? singular : plural}`;
}
