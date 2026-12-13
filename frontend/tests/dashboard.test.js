import assert from 'node:assert/strict';
import test from 'node:test';

import {
  approvalLabel,
  buildActivitySteps,
  computeQueueStats,
  computeSessionStats,
  computeSeverityMix,
  formatDuration,
  formatRelativeTime,
  normalizeSeverity,
  severityFromLabels,
} from '../src/lib/dashboard.js';

const NOW = Date.parse('2026-12-13T12:00:00Z');

function run(overrides = {}) {
  return {
    id: 'run-1',
    issueNumber: 41,
    issueTitle: 'Upload crashes',
    fallbackUsed: false,
    durationMs: 4200,
    startedAt: '2026-12-13T11:59:50.000Z',
    completedAt: '2026-12-13T11:59:54.200Z',
    result: {
      summary: 'Crash while uploading a large PDF.',
      severity: 'critical',
      labels: ['bug'],
      duplicate_candidates: [
        { number: 12, title: 'Large PDF crash', reason: 'Shared upload failure.' },
      ],
      reply_draft: 'We are investigating.',
    },
    approval: { status: 'pending', result: null, error: '', appliedAt: null },
    ...overrides,
  };
}

test('formats relative times and durations from real values', () => {
  assert.equal(formatRelativeTime('2026-12-13T11:30:00Z', NOW), '30m ago');
  assert.equal(formatRelativeTime('2026-12-13T11:00:00Z', NOW), '1h ago');
  assert.equal(formatRelativeTime('2026-12-10T12:00:00Z', NOW), '3d ago');
  assert.equal(formatRelativeTime('not-a-date', NOW), '—');
  assert.equal(formatDuration(4200), '4.2s');
  assert.equal(formatDuration(1200), '1.2s');
  assert.equal(formatDuration(64000), '1m 4s');
  assert.equal(formatDuration(null), '—');
});

test('computes honest queue statistics from fetched labels', () => {
  const stats = computeQueueStats([
    { labels: ['bug', 'critical'] },
    { labels: ['bug', 'ui'] },
    { labels: [] },
    { labels: ['Bug'] },
  ]);

  assert.equal(stats.total, 4);
  assert.equal(stats.labeled, 3);
  assert.equal(stats.unlabeled, 1);
  assert.equal(stats.uniqueLabels, 3);
  assert.equal(stats.labels[0].name, 'bug');
  assert.equal(stats.labels[0].count, 3);
});

test('normalizes only supported severities and reads explicit severity labels', () => {
  assert.equal(normalizeSeverity('HIGH'), 'high');
  assert.equal(normalizeSeverity('urgent'), null);
  assert.equal(severityFromLabels(['bug', 'severity: critical']), 'critical');
  assert.equal(severityFromLabels(['severity/high']), 'high');
  assert.equal(severityFromLabels(['needs-triage']), null);
});

test('computes severity mix and session analytics from completed runs', () => {
  const runs = [
    run(),
    run({
      id: 'run-2',
      fallbackUsed: true,
      result: { ...run().result, severity: 'medium', duplicate_candidates: [] },
      approval: { status: 'applied', result: { labels_applied: ['bug'] }, error: '', appliedAt: '2026-12-13T12:00:00Z' },
    }),
    run({
      id: 'run-3',
      result: { ...run().result, severity: 'unknown' },
      approval: { status: 'failed', result: null, error: 'GitHub failed', appliedAt: null },
    }),
  ];

  const mix = computeSeverityMix(runs);
  assert.equal(mix.total, 3);
  assert.equal(mix.critical, 1);
  assert.equal(mix.medium, 1);
  assert.equal(mix.unknown, 1);

  const stats = computeSessionStats(runs);
  assert.equal(stats.total, 3);
  assert.equal(stats.gemini, 2);
  assert.equal(stats.fallback, 1);
  assert.equal(stats.duplicateCandidates, 2);
  assert.equal(stats.pendingApprovals, 2);
  assert.equal(stats.applied, 1);
  assert.equal(stats.approvalFailed, 1);
  assert.equal(approvalLabel(runs[0]), 'Awaiting review');
  assert.equal(approvalLabel(runs[1]), 'Applied');
  assert.equal(approvalLabel(runs[2]), 'Write failed');
});

test('activity timeline is idle without a request and truthful while running', () => {
  assert.deepEqual(
    buildActivitySteps({ status: 'idle' }, null),
    [],
  );

  const running = buildActivitySteps(
    {
      status: 'running',
      issueNumber: 41,
      startedAt: '2026-12-13T12:00:00Z',
      error: '',
    },
    null,
  );
  assert.equal(running.length, 3);
  assert.equal(running[0].label, 'Triage request dispatched');
  assert.equal(running[1].state, 'active');
  assert.equal(running[2].state, 'pending');
  assert.ok(!running.some((step) => /%/.test(step.detail)));
});

test('completed timeline reports only the source and candidate count received', () => {
  const geminiSteps = buildActivitySteps(
    { status: 'completed', issueNumber: 41, startedAt: '2026-12-13T11:59:50Z', error: '' },
    run(),
  );

  assert.deepEqual(
    geminiSteps.map((step) => step.label),
    [
      'GitHub issue retrieved',
      'Gemini response received',
      '1 duplicate candidate returned',
      'Review ready',
    ],
  );

  const fallbackSteps = buildActivitySteps(
    { status: 'completed', issueNumber: 41, startedAt: '2026-12-13T11:59:50Z', error: '' },
    run({
      fallbackUsed: true,
      result: { ...run().result, duplicate_candidates: [] },
      approval: { status: 'applied', result: {}, error: '', appliedAt: '2026-12-13T12:01:00Z' },
    }),
  );

  assert.equal(fallbackSteps[1].label, 'Deterministic fallback generated');
  assert.equal(fallbackSteps[2].label, 'No duplicate candidates returned');
  assert.equal(fallbackSteps[4].label, 'Applied to GitHub');
});

test('failed timeline uses the real error instead of fabricated stages', () => {
  const steps = buildActivitySteps(
    {
      status: 'failed',
      issueNumber: 41,
      startedAt: '2026-12-13T12:00:00Z',
      completedAt: '2026-12-13T12:00:02Z',
      error: 'GitHub API error: 403 rate limit exceeded',
    },
    null,
  );

  assert.equal(steps.length, 2);
  assert.equal(steps[0].state, 'done');
  assert.equal(steps[1].state, 'error');
  assert.match(steps[1].detail, /rate limit/);
  assert.ok(!steps.some((step) => step.label === 'Gemini response received'));
});

test('activity timeline maps real execution_trace events and unavailable duplicate search honestly', () => {
  const traced = buildActivitySteps(
    { status: 'completed', issueNumber: 2, startedAt: '2026-12-13T12:00:00Z', error: '' },
    run({
      result: {
        ...run().result,
        duplicate_search: {
          status: 'unavailable',
          message: 'Duplicate checking could not be completed because GitHub was unavailable.',
          candidates_checked: 0,
        },
        execution_trace: [
          {
            step_id: 'retrieve_issue',
            tool_name: 'GitHub REST API',
            action: 'Retrieve GitHub issue #2',
            reason: 'Retrieve authoritative metadata.',
            status: 'completed',
            started_at: '2026-12-13T12:00:00Z',
            completed_at: '2026-12-13T12:00:00.120Z',
            duration_ms: 120,
            safe_result_summary: 'Retrieved issue #2.',
            safe_error_category: null,
          },
          {
            step_id: 'retrieve_related_issues',
            tool_name: 'GitHub REST API',
            action: 'Retrieve related issues for duplicate search',
            reason: 'Collect nearby issues.',
            status: 'failed',
            started_at: '2026-12-13T12:00:00.120Z',
            completed_at: '2026-12-13T12:00:00.320Z',
            duration_ms: 200,
            safe_result_summary:
              'Duplicate checking could not be completed because GitHub was unavailable.',
            safe_error_category: 'github_unavailable',
          },
        ],
      },
    }),
  );

  assert.equal(traced.length, 2);
  assert.equal(traced[0].toolName, 'GitHub REST API');
  assert.equal(traced[0].durationMs, 120);
  assert.equal(traced[0].state, 'done');
  assert.equal(traced[1].state, 'error');
  assert.equal(traced[1].errorCategory, 'github_unavailable');
  assert.match(traced[1].detail, /Duplicate checking could not be completed/);

  const legacyUnavailable = buildActivitySteps(
    { status: 'completed', issueNumber: 2, startedAt: '2026-12-13T12:00:00Z', error: '' },
    run({
      result: {
        ...run().result,
        duplicate_candidates: [],
        duplicate_search: {
          status: 'unavailable',
          message: 'Duplicate checking could not be completed because GitHub was unavailable.',
          candidates_checked: 0,
        },
      },
    }),
  );
  assert.equal(legacyUnavailable[2].label, 'Duplicate search unavailable');
  assert.equal(legacyUnavailable[2].state, 'error');
});
