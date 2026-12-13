import assert from 'node:assert/strict';
import path from 'node:path';
import test, { after } from 'node:test';
import { fileURLToPath } from 'node:url';

import { JSDOM } from 'jsdom';

const frontendRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
);

const dom = new JSDOM('<!doctype html><html><body></body></html>', {
  url: 'http://localhost/',
});

globalThis.window = dom.window;
globalThis.document = dom.window.document;
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
Object.defineProperty(globalThis, 'navigator', {
  value: dom.window.navigator,
  configurable: true,
});

const originalFetch = globalThis.fetch;

const { createServer } = await import('vite');
const vite = await createServer({
  root: frontendRoot,
  configFile: path.join(frontendRoot, 'vite.config.js'),
  appType: 'custom',
  logLevel: 'error',
  optimizeDeps: { noDiscovery: true, include: [] },
  server: { middlewareMode: true },
});

const { default: App } = await vite.ssrLoadModule('/src/App.jsx');
const { DEFAULT_AGENT_INSTRUCTION } = await vite.ssrLoadModule('/src/lib/triageResult.js');
const React = await import('react');
const { createRoot } = await import('react-dom/client');
const { act, createElement } = React;

const REPO = 'acme/triagepilot';

const LIVE_ISSUES = [
  {
    number: 2,
    title: 'App crashes when uploading a large PDF',
    body: 'The uploader exits unexpectedly for files over 40 MB.',
    html_url: `https://github.com/${REPO}/issues/2`,
    user: 'octocat',
    labels: ['bug', 'crash'],
    created_at: '2026-12-13T10:00:00Z',
  },
  {
    number: 7,
    title: 'Add a bulk archive action to the issue list',
    body: 'Archiving issues one at a time is slow.',
    html_url: `https://github.com/${REPO}/issues/7`,
    user: 'mona',
    labels: ['enhancement'],
    created_at: '2026-12-13T08:00:00Z',
  },
];

const TRIAGE_RESULT = {
  summary: 'Large PDF uploads exceed the worker memory limit and crash the renderer.',
  severity: 'high',
  labels: ['bug', 'crash', 'duplicate'],
  duplicate_candidates: [
    {
      number: 1,
      title: 'Renderer crashes on large PDF uploads',
      reason: 'Both reports describe an upload-triggered renderer crash.',
    },
  ],
  reply_draft:
    'Thanks for the report. This appears to be a duplicate of #1, so please follow updates there.',
  fallback_used: false,
  issue_number: 2,
};

let fetchCalls = [];

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function installFetch(handler) {
  fetchCalls = [];
  globalThis.fetch = async (url, options = {}) => {
    fetchCalls.push({ url, options });
    return handler(url, options);
  };
}

function liveRouter({
  triageResult = TRIAGE_RESULT,
  triageStatus = 200,
  triageError = null,
  approveStatus = 200,
  approveError = null,
} = {}) {
  return (url, options) => {
    if (url === '/api/health') {
      return jsonResponse({ status: 'ok', repo: REPO });
    }

    if (url === '/api/issues') {
      return jsonResponse({ repo: REPO, issues: LIVE_ISSUES });
    }

    if (url === '/api/triage') {
      if (triageError) {
        return jsonResponse({ detail: triageError }, triageStatus);
      }
      const body = JSON.parse(options.body);
      return jsonResponse({
        ...triageResult,
        issue_number: triageResult.issue_number ?? body.issue_number,
      });
    }

    if (url === '/api/approve') {
      if (approveError) {
        return jsonResponse({ detail: approveError }, approveStatus);
      }
      const body = JSON.parse(options.body);
      return jsonResponse({
        issue_number: body.issue_number,
        labels_applied: body.labels,
        comment_posted: Boolean(body.reply_draft.trim()),
        comment_url: `https://github.com/${REPO}/issues/${body.issue_number}#issuecomment-1`,
      });
    }

    throw new Error(`Unexpected fetch: ${url}`);
  };
}

function demoFallbackRouter({ triageResult } = {}) {
  const fallbackTriage = triageResult ?? {
    summary: 'Upload crash isolated to files above the worker limit.',
    severity: 'high',
    labels: ['bug', 'crash'],
    duplicate_candidates: [],
    reply_draft: '',
    fallback_used: true,
    issue_number: 1,
  };

  return (url, options) => {
    if (url === '/api/health') {
      return jsonResponse({ status: 'ok', repo: REPO });
    }
    if (url === '/api/issues') {
      return jsonResponse({ detail: 'GitHub API rate limit exceeded.' }, 429);
    }
    if (url === '/api/triage') {
      const body = JSON.parse(options.body);
      return jsonResponse({ ...fallbackTriage, issue_number: body.issue_number });
    }
    throw new Error(`Unexpected fetch: ${url}`);
  };
}

async function flush() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

async function waitFor(check, message) {
  for (let attempt = 0; attempt < 80; attempt += 1) {
    if (check()) return;
    await flush();
  }
  assert.fail(message);
}

async function renderApp() {
  document.body.innerHTML = '';
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);

  await act(async () => {
    root.render(createElement(App));
  });

  return { container, root };
}

async function cleanup(root) {
  await act(async () => {
    root.unmount();
  });
  dom.window.localStorage?.clear();
  document.body.innerHTML = '';
}

async function clickNav(container, view) {
  const button = container.querySelector(`.nav-item[data-view="${view}"]`);
  assert.ok(button, `Expected navigation item "${view}"`);
  await act(async () => {
    button.click();
  });
}

async function openIssueAndRunTriage(container, issueNumber = 2) {
  await clickNav(container, 'queue');
  await waitFor(
    () => container.querySelector(`button[data-issue-number="${issueNumber}"]`),
    'Expected the live issue queue to render the requested issue',
  );

  await act(async () => {
    container.querySelector(`button[data-issue-number="${issueNumber}"]`).click();
  });
  await waitFor(
    () => container.querySelector('[data-action="run-triage"]'),
    'Expected the workspace to offer a triage action',
  );

  await act(async () => {
    container.querySelector('[data-action="run-triage"]').click();
  });
}

function setInputValue(window, element, value) {
  const prototype =
    element.tagName === 'TEXTAREA'
      ? window.HTMLTextAreaElement.prototype
      : window.HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(prototype, 'value').set;
  setter.call(element, value);
  element.dispatchEvent(new window.Event('input', { bubbles: true }));
}

test('loads the live queue, runs triage, and gates approval behind confirmation', async () => {
  installFetch(liveRouter());
  const { container, root } = await renderApp();

  try {
    await waitFor(
      () => container.textContent.includes(LIVE_ISSUES[0].title),
      'Expected the live issue feed to render on the overview',
    );

    await openIssueAndRunTriage(container, 2);
    await waitFor(
      () => container.querySelector('#triage-reply-draft'),
      'Expected the triage result to render',
    );

    const labelsInput = container.querySelector('#triage-labels');
    const replyInput = container.querySelector('#triage-reply-draft');
    assert.equal(labelsInput.value, 'bug, crash, duplicate');
    assert.equal(replyInput.value, TRIAGE_RESULT.reply_draft);

    const chips = [...container.querySelectorAll('.label-list .label-chip')].map(
      (chip) => chip.textContent,
    );
    assert.deepEqual(chips, ['bug', 'crash', 'duplicate']);

    const duplicateItems = [...container.querySelectorAll('.duplicate-item')];
    assert.equal(duplicateItems.length, 1, 'Expected the duplicate candidate to render');
    assert.ok(duplicateItems[0].textContent.includes('#1'));
    assert.ok(
      duplicateItems[0].textContent.includes(
        'Both reports describe an upload-triggered renderer crash.',
      ),
      'Expected the duplicate reason to remain visible',
    );

    const editedReply = 'Confirmed duplicate of #1. Closing this report as a duplicate.';
    const editedLabels = 'bug, crash, duplicate, verified';

    await act(async () => {
      setInputValue(dom.window, labelsInput, editedLabels);
      setInputValue(dom.window, replyInput, editedReply);
    });
    assert.equal(labelsInput.value, editedLabels);
    assert.equal(replyInput.value, editedReply);

    await act(async () => {
      container.querySelector('[data-action="review-approval"]').click();
    });
    await waitFor(
      () => container.querySelector('#approval-confirm'),
      'Expected the approval center to render the confirmation gate',
    );

    const confirmButton = container.querySelector('[data-action="confirm-apply"]');
    assert.ok(confirmButton, 'Expected a confirm and apply button');
    assert.equal(confirmButton.disabled, true, 'Approval must be gated by confirmation');
    assert.equal(
      fetchCalls.some((call) => call.url === '/api/approve'),
      false,
      'No GitHub write should occur before confirmation',
    );

    const approvalReply = container.querySelector('#approval-reply-draft');
    assert.equal(approvalReply.value, editedReply);
    assert.equal(
      container.querySelector('#approval-labels').value,
      editedLabels,
      'Edits must carry across the workspace and approval center',
    );

    await act(async () => {
      container.querySelector('#approval-confirm').click();
    });
    await waitFor(
      () => container.querySelector('[data-action="confirm-apply"]').disabled === false,
      'Expected confirmation to enable the apply button',
    );

    await act(async () => {
      container.querySelector('[data-action="confirm-apply"]').click();
    });
    await waitFor(
      () => container.textContent.includes('This proposal was applied to issue #2.'),
      'Expected the real approval response to render a receipt',
    );

    const approveCalls = fetchCalls.filter((call) => call.url === '/api/approve');
    assert.equal(approveCalls.length, 1, 'Expected exactly one approval request');
    assert.deepEqual(JSON.parse(approveCalls[0].options.body), {
      issue_number: 2,
      labels: ['bug', 'crash', 'duplicate', 'verified'],
      reply_draft: editedReply,
      confirmed: true,
    });

    assert.ok(
      container.querySelector('a[href*="#issuecomment-1"]'),
      'Expected the comment URL from the backend receipt',
    );

    await clickNav(container, 'history');
    await waitFor(
      () => container.textContent.includes('Completed triage runs'),
      'Expected run history to render',
    );
    assert.ok(container.textContent.includes('#2'), 'Expected the run in session history');
    assert.ok(
      container.querySelector('.history-row .approval-state--applied'),
      'Expected the applied state in history',
    );
  } finally {
    await cleanup(root);
  }
});

test('reports triage failures and does not fabricate completed agent stages', async () => {
  installFetch(
    liveRouter({
      triageStatus: 502,
      triageError: 'Gemini upstream request timed out.',
    }),
  );
  const { container, root } = await renderApp();

  try {
    await waitFor(
      () => container.textContent.includes(LIVE_ISSUES[0].title),
      'Expected the live issue feed to render',
    );

    await openIssueAndRunTriage(container, 2);
    await waitFor(
      () => container.querySelector('.investigation-failed'),
      'Expected the failed request state to render',
    );

    assert.ok(
      container.textContent.includes('Gemini upstream request timed out.'),
      'Expected the real backend error to be displayed',
    );

    await clickNav(container, 'activity');
    await waitFor(
      () => container.querySelector('.activity-step--error'),
      'Expected an error stage in the activity timeline',
    );

    const activityText = container.textContent;
    assert.ok(activityText.includes('Request failed'));
    assert.equal(
      activityText.includes('Gemini response received'),
      false,
      'A failed request must not show a completed model stage',
    );
    assert.equal(
      activityText.includes('%'),
      false,
      'The UI must not invent progress percentages',
    );

    await clickNav(container, 'history');
    await waitFor(
      () => container.textContent.includes('No saved runs yet'),
      'Expected failed requests to stay out of completed history',
    );
  } finally {
    await cleanup(root);
  }
});

test('falls back to clearly labelled demo issues when the live feed fails', async () => {
  installFetch(demoFallbackRouter());
  const { container, root } = await renderApp();

  try {
    await waitFor(
      () => container.textContent.includes('Live issue feed unavailable.'),
      'Expected the overview to disclose the demo fallback',
    );

    await clickNav(container, 'queue');
    await waitFor(
      () => container.textContent.includes('Live GitHub issue fetch failed.'),
      'Expected the demo fallback notice in the queue',
    );

    assert.ok(
      container.textContent.includes('GitHub API rate limit exceeded.'),
      'Expected the real fetch error to be disclosed',
    );
    assert.equal(
      container.querySelectorAll('.issue-state--demo').length,
      3,
      'Expected three clearly labelled demo issues',
    );
    assert.ok(
      container.textContent.includes('closed issue counts are not exposed'),
      'The queue must not invent unavailable closed-issue statistics',
    );

    await act(async () => {
      container.querySelector('button[data-issue-number="1"]').click();
    });
    await waitFor(
      () => container.querySelector('[data-action="run-triage"]'),
      'Expected the demo issue to open in the workspace',
    );

    await act(async () => {
      container.querySelector('[data-action="run-triage"]').click();
    });
    await waitFor(
      () => container.querySelector('#triage-reply-draft'),
      'Expected the fallback triage result to render',
    );

    assert.ok(
      container.textContent.includes('Deterministic fallback active.'),
      'Expected the fallback source to be disclosed',
    );
    assert.ok(
      [...container.querySelectorAll('.source-badge')].some((badge) =>
        badge.textContent.includes('Rule fallback'),
      ),
      'Expected the result source badge to read Rule fallback',
    );

    const replyInput = container.querySelector('#triage-reply-draft');
    assert.equal(replyInput.value, '');
    assert.equal(replyInput.disabled, false, 'Fallback results remain editable');

    const triageCall = fetchCalls.find((call) => call.url === '/api/triage');
    assert.deepEqual(JSON.parse(triageCall.options.body), {
      issue_number: 1,
      instruction: DEFAULT_AGENT_INSTRUCTION,
    });
  } finally {
    await cleanup(root);
  }
});

test('surfaces real approval failures and preserves the edited draft', async () => {
  installFetch(
    liveRouter({
      approveStatus: 403,
      approveError: 'GitHub token lacks issues:write permission.',
    }),
  );
  const { container, root } = await renderApp();

  try {
    await waitFor(
      () => container.textContent.includes(LIVE_ISSUES[0].title),
      'Expected the live issue feed to render',
    );

    await openIssueAndRunTriage(container, 2);
    await waitFor(
      () => container.querySelector('#triage-reply-draft'),
      'Expected triage to complete',
    );

    const editedReply = 'Please verify the worker limit before retrying the upload.';
    await act(async () => {
      setInputValue(dom.window, container.querySelector('#triage-reply-draft'), editedReply);
    });

    await act(async () => {
      container.querySelector('[data-action="review-approval"]').click();
    });
    await waitFor(
      () => container.querySelector('#approval-confirm'),
      'Expected the approval center to render',
    );

    await act(async () => {
      container.querySelector('#approval-confirm').click();
    });
    await waitFor(
      () => container.querySelector('[data-action="confirm-apply"]').disabled === false,
      'Expected confirmation to unlock the write',
    );

    await act(async () => {
      container.querySelector('[data-action="confirm-apply"]').click();
    });
    await waitFor(
      () => container.textContent.includes('GitHub write failed.'),
      'Expected the backend approval error to render',
    );

    assert.ok(
      container.textContent.includes('GitHub token lacks issues:write permission.'),
      'Expected the real GitHub failure message',
    );
    assert.equal(
      container.querySelector('#approval-reply-draft').value,
      editedReply,
      'The edited draft must remain available after a failed write',
    );

    await clickNav(container, 'history');
    await waitFor(
      () => container.textContent.includes('Write failed'),
      'Expected the failed write to be recorded honestly in history',
    );
  } finally {
    await cleanup(root);
  }
});

test('sends a plain-language instruction while preserving issue targeting', async () => {
  installFetch(liveRouter());
  const { container, root } = await renderApp();

  try {
    await waitFor(
      () => container.textContent.includes(LIVE_ISSUES[0].title),
      'Expected the live issue feed to render',
    );

    await clickNav(container, 'queue');
    await waitFor(
      () => container.querySelector('button[data-issue-number="2"]'),
      'Expected the queue to render issue #2',
    );
    await act(async () => {
      container.querySelector('button[data-issue-number="2"]').click();
    });

    await waitFor(
      () => container.querySelector('#agent-instruction'),
      'Expected the workspace to offer a plain-language instruction input',
    );

    const instruction =
      'Triage this upload crash and draft a concise reply for the reporter.';
    await act(async () => {
      setInputValue(dom.window, container.querySelector('#agent-instruction'), instruction);
    });
    assert.equal(container.querySelector('#agent-instruction').value, instruction);

    await act(async () => {
      container.querySelector('[data-action="run-triage"]').click();
    });
    await waitFor(
      () => container.querySelector('#triage-reply-draft'),
      'Expected the instructed triage request to complete',
    );

    const triageCalls = fetchCalls.filter((call) => call.url === '/api/triage');
    assert.equal(triageCalls.length, 1);
    assert.deepEqual(JSON.parse(triageCalls[0].options.body), {
      issue_number: 2,
      instruction,
    });
    assert.ok(
      container.querySelector('.workspace-issue .issue-number').textContent.includes('#2'),
      'The selected issue must remain the target',
    );
  } finally {
    await cleanup(root);
  }
});

const BACKUP_HEALTH = {
  status: 'ok',
  repo: REPO,
  gemini: {
    primary: {
      slot: 'primary',
      label: 'Primary Gemini',
      configured: true,
      status: 'quota_exhausted',
      model: 'gemini-3.8-flash',
      message: "Google reports the project's quota or rate limit is exhausted.",
      last_checked: '2026-12-13T12:00:00Z',
    },
    backup: {
      slot: 'backup',
      label: 'Backup Gemini',
      configured: true,
      status: 'active',
      model: 'gemini-3.9-flash',
      message: 'Backup Gemini processed the most recent request.',
      last_checked: '2026-12-13T12:00:05Z',
    },
    active: {
      provider: 'backup',
      label: 'Gemini Backup',
      model: 'gemini-3.9-flash',
    },
    notification: {
      id: 'backup-active-quota',
      tone: 'warning',
      title: 'Backup Gemini active',
      message: 'Primary Gemini quota exceeded. TriagePilot switched to the backup Gemini project.',
    },
    quota_policy: 'Google controls when project quota resets.',
    updated_at: '2026-12-13T12:00:05Z',
  },
};

function providerRouter({
  health = BACKUP_HEALTH,
  triageResult = {
    ...TRIAGE_RESULT,
    ai_source: 'backup',
    model: 'gemini-3.9-flash',
    primary_failure: { category: 'quota_exhausted', message: 'Primary quota exhausted.' },
  },
} = {}) {
  return (url, options) => {
    if (url === '/api/health') return jsonResponse(health);
    if (url === '/api/issues') return jsonResponse({ repo: REPO, issues: LIVE_ISSUES });
    if (url === '/api/triage') {
      const body = JSON.parse(options.body);
      return jsonResponse({
        ...triageResult,
        issue_number: triageResult.issue_number ?? body.issue_number,
      });
    }
    throw new Error(`Unexpected fetch: ${url}`);
  };
}

test('surfaces primary and backup provider health from /api/health', async () => {
  installFetch(providerRouter());
  const { container, root } = await renderApp();

  try {
    await waitFor(
      () => container.textContent.includes(LIVE_ISSUES[0].title),
      'Expected the live issue feed to render',
    );

    const topbarProvider = container.querySelector('[data-testid="topbar-provider"]');
    assert.ok(topbarProvider, 'Expected provider status in the top status bar');
    assert.match(topbarProvider.textContent, /Gemini Backup/);

    const overviewNotice = container.querySelector('[data-testid="overview-provider-notice"]');
    assert.ok(overviewNotice, 'Expected provider notification on overview');
    assert.match(overviewNotice.textContent, /Backup Gemini active/);

    await openIssueAndRunTriage(container, 2);
    await waitFor(
      () => container.querySelector('#triage-reply-draft'),
      'Expected the triage result to render',
    );

    const backupNotice = container.querySelector('[data-testid="backup-activation-notice"]');
    assert.ok(backupNotice, 'Expected inline backup activation notice in workspace');
    assert.match(backupNotice.textContent, /Backup Gemini active/);
    assert.match(backupNotice.textContent, /gemini-3.9-flash/);

    const panel = container.querySelector('[data-testid="provider-health"]');
    assert.ok(panel, 'Expected provider health in the workspace rail');
    assert.match(panel.textContent, /Primary Gemini/);
    assert.match(panel.textContent, /Quota exhausted/);
    assert.match(panel.textContent, /Backup Gemini/);
    assert.match(panel.textContent, /gemini-3.9-flash/);
    assert.match(panel.textContent, /Backup Gemini active/);

    const sourceBadge = container.querySelector('.source-badge--backup');
    assert.ok(sourceBadge, 'Expected an explicit Gemini Backup source badge');
    assert.match(sourceBadge.textContent, /Gemini Backup/);
    assert.match(panel.textContent, /This run/);
  } finally {
    await cleanup(root);
  }
});

test('shows an honest rule-fallback warning when both AI providers fail', async () => {
  installFetch(
    providerRouter({
      health: {
        status: 'ok',
        repo: REPO,
        gemini: {
          ...BACKUP_HEALTH.gemini,
          active: { provider: 'none', label: 'Not run yet', model: null },
          notification: null,
        },
      },
      triageResult: {
        ...TRIAGE_RESULT,
        fallback_used: true,
        ai_source: 'fallback',
        provider_label: 'Deterministic fallback',
        model: null,
        fallback_reason: 'gemini_all_providers_failed',
        primary_failure: {
          category: 'quota_exhausted',
          message: 'Primary quota exhausted.',
        },
        backup_failure: {
          category: 'unavailable',
          message: 'Backup project unavailable.',
        },
      },
    }),
  );
  const { container, root } = await renderApp();

  try {
    await waitFor(
      () => container.textContent.includes(LIVE_ISSUES[0].title),
      'Expected the live issue feed to render',
    );
    await openIssueAndRunTriage(container, 2);
    await waitFor(
      () => container.querySelector('.alert-box.warning'),
      'Expected the deterministic fallback warning',
    );

    const warning = container.querySelector('.alert-box.warning').textContent;
    assert.match(warning, /Primary Gemini failed/);
    assert.match(warning, /backup Gemini failed/);
    assert.match(warning, /no AI-generated content/i);
    assert.equal(
      container.querySelector('.source-badge--fallback')?.textContent.includes('Rule fallback'),
      true,
    );

    const panel = container.querySelector('[data-testid="provider-health"]');
    assert.match(panel.textContent, /AI providers unavailable/);
    assert.match(panel.textContent, /Quota exhausted/);
    assert.match(panel.textContent, /Unavailable/);
    assert.match(
      container.querySelector('[data-testid="topbar-provider"]').textContent,
      /Fallback mode/,
    );
    assert.equal(
      fetchCalls.some((call) => call.url === '/api/approve'),
      false,
      'A fallback result must never trigger a GitHub write',
    );
  } finally {
    await cleanup(root);
  }
});

test('opens and closes the issue details drawer without leaving the workspace', async () => {
  installFetch(liveRouter());
  const { container, root } = await renderApp();

  try {
    await waitFor(
      () => container.textContent.includes(LIVE_ISSUES[0].title),
      'Expected the live issue feed to render',
    );
    await clickNav(container, 'queue');
    await waitFor(
      () => container.querySelector('button[data-issue-number="2"]'),
      'Expected issue #2 in the queue',
    );
    await act(async () => {
      container.querySelector('button[data-issue-number="2"]').click();
    });
    await waitFor(
      () => container.querySelector('[data-action="inspect-issue"]'),
      'Expected an inspect action for issue details',
    );

    await act(async () => {
      container.querySelector('[data-action="inspect-issue"]').click();
    });
    await waitFor(
      () => container.querySelector('[data-testid="issue-drawer"]'),
      'Expected the issue details drawer to open',
    );
    assert.match(
      container.querySelector('[data-testid="issue-drawer"]').textContent,
      /The uploader exits unexpectedly for files over 40 MB\./,
    );

    await act(async () => {
      dom.window.document.dispatchEvent(
        new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
      );
    });
    await waitFor(
      () => !container.querySelector('[data-testid="issue-drawer"]'),
      'Expected Escape to close the issue drawer',
    );
  } finally {
    await cleanup(root);
  }
});

test('persists run history and reply-tone preferences in localStorage and clears history cleanly', async () => {
  installFetch(liveRouter());
  const firstRender = await renderApp();

  try {
    await waitFor(
      () => firstRender.container.textContent.includes(LIVE_ISSUES[0].title),
      'Expected live issues on first render',
    );
    await clickNav(firstRender.container, 'queue');
    await waitFor(
      () => firstRender.container.querySelector('button[data-issue-number="2"]'),
      'Expected issue #2 in queue',
    );
    await act(async () => {
      firstRender.container.querySelector('button[data-issue-number="2"]').click();
    });
    await waitFor(
      () => firstRender.container.querySelector('#reply-tone-pref'),
      'Expected reply tone preference selector and execution plan',
    );

    const plan = firstRender.container.querySelector('[data-testid="execution-plan"]');
    assert.ok(plan, 'Expected pre-dispatch execution plan');
    assert.match(plan.textContent, /STEP 1 — Retrieve GitHub issue/);
    assert.match(plan.textContent, /STEP 5 — Validate the result/);

    await act(async () => {
      const select = firstRender.container.querySelector('#reply-tone-pref');
      select.value = 'concise';
      select.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
    });
    await act(async () => {
      firstRender.container.querySelector('[data-action="run-triage"]').click();
    });
    await waitFor(
      () => firstRender.container.querySelector('#triage-reply-draft'),
      'Expected triage completion',
    );
  } finally {
    await act(async () => {
      firstRender.root.unmount();
    });
    document.body.innerHTML = '';
  }

  // Re-mount without clearing localStorage to verify persistence across reloads.
  installFetch(liveRouter());
  const secondRender = await renderApp();
  try {
    await waitFor(
      () => secondRender.container.textContent.includes(LIVE_ISSUES[0].title),
      'Expected live issues on reload',
    );
    await clickNav(secondRender.container, 'history');
    await waitFor(
      () => secondRender.container.querySelector('.history-row'),
      'Expected persisted run from localStorage to render in Run History',
    );
    assert.ok(secondRender.container.textContent.includes('#2'));

    await act(async () => {
      secondRender.container.querySelector('[data-action="clear-history"]').click();
    });
    await waitFor(
      () => secondRender.container.textContent.includes('No saved runs yet'),
      'Expected Clear history to remove saved runs',
    );
    assert.equal(dom.window.localStorage.getItem('triagepilot.v1.runs'), null);
    assert.match(
      dom.window.localStorage.getItem('triagepilot.v1.preferences') || '',
      /concise/,
    );
  } finally {
    await cleanup(secondRender.root);
  }
});

test('renders backend tool_trace and self_check verification in Activity and Approval Center', async () => {
  installFetch(
    liveRouter({
      triageResult: {
        ...TRIAGE_RESULT,
        labels: ['duplicate'],
        already_applied_labels: ['bug', 'crash'],
        self_check: {
          passed: false,
          removed_existing_labels: ['bug', 'crash'],
          removed_self_duplicate: true,
          new_repo_labels: [],
          notes: ['Filtered 2 label(s) already on issue #2: bug, crash.'],
        },
        tool_trace: [
          {
            tool: 'github.get_issue',
            purpose: 'Fetch target issue',
            status: 'ok',
            detail: 'Issue #2 retrieved.',
          },
          {
            tool: 'triage.self_check',
            purpose: 'Verify net-new labels',
            status: 'ok',
            detail: 'Filtered bug, crash.',
          },
        ],
      },
    }),
  );
  const { container, root } = await renderApp();

  try {
    await waitFor(
      () => container.textContent.includes(LIVE_ISSUES[0].title),
      'Expected live issues',
    );
    await openIssueAndRunTriage(container, 2);
    await waitFor(
      () => container.querySelector('#triage-reply-draft'),
      'Expected triage completion',
    );

    await clickNav(container, 'activity');
    await waitFor(
      () => container.querySelector('[data-testid="tool-trace"]'),
      'Expected real tool_trace in Agent Activity',
    );
    assert.match(
      container.querySelector('[data-testid="tool-trace"]').textContent,
      /github\.get_issue/,
    );
    assert.match(
      container.querySelector('[data-testid="activity-self-check"]').textContent,
      /Filtered 2 label\(s\) already on issue #2/,
    );

    await clickNav(container, 'approval');
    await waitFor(
      () => container.querySelector('[data-testid="approval-self-check"]'),
      'Expected self-check verification card in Approval Center',
    );
    assert.match(
      container.querySelector('[data-testid="approval-self-check"]').textContent,
      /Filtered already-applied label\(s\): bug, crash/,
    );
  } finally {
    await cleanup(root);
  }
});

test('shows actionable error and queue recovery for invalid issue lookup (#999)', async () => {
  installFetch(
    liveRouter({
      triageStatus: 404,
      triageError: 'GitHub API error: Not Found',
    }),
  );
  const { container, root } = await renderApp();

  try {
    await waitFor(
      () => container.textContent.includes(LIVE_ISSUES[0].title),
      'Expected live issues',
    );
    await clickNav(container, 'queue');
    await waitFor(
      () => container.querySelector('#manual-issue-number'),
      'Expected manual issue input',
    );
    await act(async () => {
      setInputValue(dom.window, container.querySelector('#manual-issue-number'), '999');
    });
    await act(async () => {
      container.querySelector('.manual-issue button[type="submit"]').click();
    });
    await waitFor(
      () => container.querySelector('[data-action="run-triage"]'),
      'Expected manual issue #999 to open in workspace',
    );
    await act(async () => {
      container.querySelector('[data-action="run-triage"]').click();
    });
    await waitFor(
      () => container.querySelector('[data-testid="workspace-failed"]'),
      'Expected actionable failure banner for #999',
    );
    assert.match(
      container.querySelector('[data-testid="workspace-failed"]').textContent,
      /GitHub API error: Not Found/,
    );
    assert.ok(container.querySelector('[data-action="retry-triage"]'));
    assert.ok(container.querySelector('[data-action="clear-failed-issue"]'));
  } finally {
    await cleanup(root);
  }
});

test('shows 6-step planned execution before start, stays honest while running, and renders execution_trace + unavailable duplicate search', async () => {
  let resolveTriage;
  const deferredTriage = new Promise((resolve) => {
    resolveTriage = resolve;
  });

  installFetch((url) => {
    if (url === '/api/health') return jsonResponse({ status: 'ok', repo: REPO });
    if (url === '/api/issues') return jsonResponse({ repo: REPO, issues: LIVE_ISSUES });
    if (url === '/api/triage') return deferredTriage;
    throw new Error(`Unexpected fetch: ${url}`);
  });

  const { container, root } = await renderApp();

  try {
    await waitFor(
      () => container.textContent.includes(LIVE_ISSUES[0].title),
      'Expected live issues',
    );
    await clickNav(container, 'queue');
    await waitFor(
      () => container.querySelector('button[data-issue-number="2"]'),
      'Expected issue #2 in queue',
    );
    await act(async () => {
      container.querySelector('button[data-issue-number="2"]').click();
    });
    await waitFor(
      () => container.querySelector('[data-testid="stage-execution-plan"]'),
      'Expected 6-step planned execution board before starting',
    );

    const idleStagePlan = container.querySelector('[data-testid="stage-execution-plan"]');
    assert.equal(
      idleStagePlan.querySelectorAll('.stage-plan__card').length,
      6,
      'Expected all 6 planned steps before dispatch',
    );
    assert.equal(
      idleStagePlan.querySelectorAll('.stage-plan__pill--completed').length,
      0,
      'No planned step may appear completed before execution starts',
    );
    assert.equal(
      container.querySelector('#agent-instruction').value,
      DEFAULT_AGENT_INSTRUCTION,
      'Expected editable default natural-language instruction',
    );

    await act(async () => {
      container.querySelector('[data-action="run-triage"]').click();
    });
    await waitFor(
      () => container.querySelector('.investigation-running'),
      'Expected running state while triage is in flight',
    );
    const runningPlan = container.querySelector('.investigation-running [data-testid="stage-execution-plan"]');
    assert.ok(runningPlan, 'Expected execution plan visible while running');
    assert.equal(
      runningPlan.querySelectorAll('.stage-plan__pill--completed').length,
      0,
      'Must not fabricate completed internal steps while request is in flight',
    );

    resolveTriage(
      jsonResponse({
        ...TRIAGE_RESULT,
        duplicate_candidates: [],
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
            completed_at: '2026-12-13T12:00:00.150Z',
            duration_ms: 150,
            safe_result_summary: 'Retrieved issue #2.',
            safe_error_category: null,
          },
          {
            step_id: 'retrieve_related_issues',
            tool_name: 'GitHub REST API',
            action: 'Retrieve related issues for duplicate search',
            reason: 'Collect nearby issues.',
            status: 'failed',
            started_at: '2026-12-13T12:00:00.150Z',
            completed_at: '2026-12-13T12:00:00.400Z',
            duration_ms: 250,
            safe_result_summary:
              'Duplicate checking could not be completed because GitHub was unavailable.',
            safe_error_category: 'github_unavailable',
          },
          {
            step_id: 'ai_primary',
            tool_name: 'Gemini Interactions API',
            action: 'Run AI investigation on primary Gemini provider',
            reason: 'Summarize and triage.',
            status: 'completed',
            started_at: '2026-12-13T12:00:00.400Z',
            completed_at: '2026-12-13T12:00:02.400Z',
            duration_ms: 2000,
            safe_result_summary: 'Primary Gemini returned structured triage.',
            safe_error_category: null,
          },
        ],
      }),
    );

    await waitFor(
      () => container.querySelector('[data-testid="duplicate-search-unavailable"]'),
      'Expected unavailable duplicate search banner in Agent Workspace',
    );
    assert.match(
      container.querySelector('[data-testid="duplicate-search-unavailable"]').textContent,
      /Duplicate checking could not be completed because GitHub was unavailable\./,
    );
    assert.equal(
      container.textContent.includes('No duplicate candidates were returned for this issue.'),
      false,
      'Failed duplicate search must not look like zero matches',
    );

    await clickNav(container, 'activity');
    await waitFor(
      () => container.querySelector('[data-testid="tool-trace"]'),
      'Expected real execution_trace in Agent Activity',
    );
    const traceText = container.querySelector('[data-testid="tool-trace"]').textContent;
    assert.match(traceText, /GitHub REST API/);
    assert.match(traceText, /Gemini Interactions API/);
    assert.match(traceText, /2\.0s/);
    assert.ok(container.querySelector('[data-testid="activity-duplicate-warning"]'));
  } finally {
    await cleanup(root);
  }
});

after(async () => {
  globalThis.fetch = originalFetch;
  await vite.close();
  dom.window.close();
});
