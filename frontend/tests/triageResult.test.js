import assert from 'node:assert/strict';
import test from 'node:test';

import {
  buildApprovalPayload,
  normalizeLabels,
  normalizeTriageResponse,
  parseLabelsInput,
} from '../src/lib/triageResult.js';

// These fixtures follow the /api/triage contract. They exercise different
// label/reply values so the UI mapping is verified for every sample issue.
const sampleResponses = [
  {
    issueNumber: 1,
    data: {
      summary: 'Uploading a large PDF crashes the application.',
      severity: 'high',
      labels: ['bug', 'crash'],
      duplicate_candidates: [],
      reply_draft: 'Thanks for the report. We are investigating the crash.',
      fallback_used: false,
      issue_number: 1,
    },
  },
  {
    issueNumber: 2,
    data: {
      summary: 'Application crashes when uploading or processing a large PDF file.',
      severity: 'high',
      labels: ['bug', 'crash', 'duplicate'],
      duplicate_candidates: [
        {
          number: 1,
          title: 'App crashes when user uploads a large PDF',
          reason:
            'Both reports describe an application crash occurring during the upload or processing of large PDF files.',
        },
      ],
      reply_draft:
        'Thanks for opening this issue. This appears to be a duplicate of #1. Please follow updates and continue the discussion on that thread.',
      fallback_used: false,
      issue_number: 2,
    },
  },
  {
    issueNumber: 3,
    data: {
      summary: 'Dark mode text is unreadable on the settings page.',
      severity: 'medium',
      labels: ['bug', 'ui'],
      duplicate_candidates: [],
      reply_draft: 'Thanks for reporting this. We will fix the contrast in dark mode.',
      fallback_used: false,
      issue_number: 3,
    },
  },
];

for (const { issueNumber, data } of sampleResponses) {
  test(`maps labels and reply draft for Sample #${issueNumber}`, () => {
    const result = normalizeTriageResponse(data, issueNumber);

    assert.equal(result.issue_number, issueNumber);
    assert.deepEqual(result.labels, data.labels);
    assert.equal(result.labelsText, data.labels.join(', '));
    assert.equal(result.reply_draft, data.reply_draft);
  });
}

test('uses the selected issue number when the API omits one', () => {
  const result = normalizeTriageResponse(
    {
      labels: ['bug'],
      reply_draft: 'A draft',
      fallback_used: false,
    },
    7,
  );

  assert.equal(result.issue_number, 7);
});

test('prefers the API issue number when it is valid', () => {
  const result = normalizeTriageResponse(
    {
      labels: ['bug'],
      reply_draft: 'A draft',
      fallback_used: false,
      issue_number: 12,
    },
    3,
  );

  assert.equal(result.issue_number, 12);
});

test('normalizes, trims, and deduplicates labels', () => {
  assert.deepEqual(
    normalizeLabels([' bug ', 'crash', 'Bug', '', null, 'duplicate']),
    ['bug', 'crash', 'duplicate'],
  );
  assert.deepEqual(normalizeLabels('bug'), []);
});

test('parses labels edited in the comma-separated field', () => {
  assert.deepEqual(
    parseLabelsInput(' bug, crash, duplicate, '),
    ['bug', 'crash', 'duplicate'],
  );
  assert.deepEqual(parseLabelsInput(''), []);
});

test('leaves a missing reply draft as an empty editable value', () => {
  const result = normalizeTriageResponse({ labels: [] }, 4);

  assert.equal(result.reply_draft, '');
  assert.equal(result.labelsText, '');
});

test('accepts camelCase reply drafts without dropping the textarea value', () => {
  const result = normalizeTriageResponse(
    {
      labels: ['bug'],
      replyDraft: 'Camel-cased draft',
      fallback_used: false,
      issue_number: 5,
    },
    5,
  );

  assert.equal(result.reply_draft, 'Camel-cased draft');
});

test('accepts a comma-separated labels string without merging labels', () => {
  const result = normalizeTriageResponse(
    {
      labels: 'bug, crash, duplicate',
      reply_draft: 'A draft',
      fallback_used: false,
      issue_number: 2,
    },
    2,
  );

  assert.deepEqual(result.labels, ['bug', 'crash', 'duplicate']);
  assert.equal(result.labelsText, 'bug, crash, duplicate');
});

test('builds the approval payload from the edited labels and reply draft', () => {
  const result = normalizeTriageResponse(
    {
      labels: ['bug', 'crash', 'duplicate'],
      reply_draft: 'Original draft',
      fallback_used: false,
      issue_number: 2,
    },
    2,
  );

  const edited = {
    ...result,
    labelsText: 'bug, crash, duplicate, verified',
    labels: parseLabelsInput('bug, crash, duplicate, verified'),
    reply_draft: 'Edited draft',
  };

  assert.deepEqual(buildApprovalPayload(edited, 1), {
    issue_number: 2,
    labels: ['bug', 'crash', 'duplicate', 'verified'],
    reply_draft: 'Edited draft',
    confirmed: true,
  });
});
