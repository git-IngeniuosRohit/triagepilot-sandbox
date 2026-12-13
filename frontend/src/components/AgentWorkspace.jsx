import { useEffect, useState } from 'react';
import {
  approvalLabel,
  formatClock,
  formatDuration,
  formatRelativeTime,
  PLANNED_EXECUTION_STEPS,
  pluralize,
} from '../lib/dashboard';
import { failureCategoryLabel, runProviderInfo } from '../lib/providers';
import { DEFAULT_AGENT_INSTRUCTION, parseLabelsInput } from '../lib/triageResult';
import ActivityTimeline from './ActivityTimeline';
import ProviderHealthPanel from './ProviderHealthPanel';
import {
  AgentOrb,
  EmptyState,
  Icon,
  SeverityBadge,
  SourceBadge,
  StatusDot,
} from './ui';

const PROMPT_PRESETS = [
  {
    id: 'default',
    label: 'Default prompt',
    text: DEFAULT_AGENT_INSTRUCTION,
  },
  {
    id: 'impact',
    label: 'Explain impact',
    text: 'Explain the likely user impact and what part of the product is affected.',
  },
  {
    id: 'duplicates',
    label: 'Check duplicates',
    text: 'Check the duplicate candidates carefully and explain the strongest match.',
  },
  {
    id: 'reply',
    label: 'Concise reply',
    text: 'Draft a concise, empathetic maintainer reply that asks for the missing details.',
  },
];

function issueUrlFor(repo, number) {
  if (!repo || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)) return null;
  return `https://github.com/${repo}/issues/${number}`;
}

function agentState(investigation, activeRun) {
  if (investigation.status === 'running') {
    return { orb: 'running', label: 'Investigating', tone: 'accent', running: true };
  }
  if (investigation.status === 'failed') {
    return { orb: 'failed', label: 'Failed', tone: 'danger', running: false };
  }
  if (investigation.status === 'completed' && activeRun) {
    return {
      orb: 'complete',
      label: activeRun.approval.status === 'applied' ? 'Applied' : 'Review ready',
      tone: activeRun.approval.status === 'applied' ? 'success' : 'warning',
      running: false,
    };
  }
  return { orb: 'idle', label: 'Ready', tone: 'success', running: false };
}

function fallbackDetail(result) {
  const primary = result.primary_failure?.category;
  const backup = result.backup_failure?.category;
  if (
    result.fallback_reason === 'gemini_all_providers_failed' ||
    (primary && backup)
  ) {
    return `Primary Gemini failed (${failureCategoryLabel(
      primary || 'unavailable',
    )}) and backup Gemini failed (${failureCategoryLabel(
      backup || 'unavailable',
    )}). The deterministic rule path produced this result; no AI-generated content was returned.`;
  }
  if (result.fallback_reason === 'gemini_not_configured') {
    return 'Gemini is not configured on the backend, so the rule-based triage path produced this result.';
  }
  if (result.fallback_reason === 'gemini_quota_exhausted') {
    return 'Primary Gemini quota or rate limit is exhausted and no independent backup completed the request. The rule-based path produced this result.';
  }
  if (result.fallback_reason === 'forced_for_testing') {
    return 'The debug fallback flag was enabled, so the rule-based triage path produced this result.';
  }
  return 'Gemini did not return a usable result, so the rule-based triage path produced this result. No AI-generated content was returned.';
}

function issueExcerpt(body, limit = 280) {
  const text = typeof body === 'string' ? body.trim() : '';
  if (!text) return '';
  return text.length > limit ? `${text.slice(0, limit).trimEnd()}…` : text;
}

function ElapsedTime({ startedAt }) {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [startedAt]);

  const parsed = Date.parse(startedAt);
  const elapsed = Number.isFinite(parsed) ? Math.max(0, now - parsed) : null;
  return <span className="live-clock">{formatDuration(elapsed)}</span>;
}

function planStepStatus(stepId, status, executionTrace) {
  if (status === 'running') {
    return stepId === 'retrieve_issue' ? 'in_progress' : 'pending';
  }
  if (status === 'completed' && Array.isArray(executionTrace) && executionTrace.length > 0) {
    const match = executionTrace.find((item) => item.step_id === stepId);
    if (match) {
      return match.status;
    }
    if (stepId === 'ai_backup') {
      return 'skipped';
    }
    return 'pending';
  }
  if (status === 'failed') {
    return stepId === 'retrieve_issue' ? 'failed' : 'pending';
  }
  return 'planned';
}

function planStatusLabel(stepStatus) {
  if (stepStatus === 'completed') return 'Completed';
  if (stepStatus === 'failed') return 'Failed';
  if (stepStatus === 'partial') return 'Partial';
  if (stepStatus === 'in_progress') return 'In flight';
  if (stepStatus === 'pending') return 'Pending';
  if (stepStatus === 'skipped') return 'Not needed';
  return 'Planned';
}

function StagePlanGrid({ status, executionTrace }) {
  return (
    <div className="stage-plan" data-testid="stage-execution-plan">
      <div className="stage-plan__header">
        <span className="eyebrow">
          {status === 'running' ? 'Execution plan (request in flight)' : '6-step execution plan'}
        </span>
        <span className="execution-plan__tag">
          {status === 'running' ? 'Awaiting backend' : 'Planned steps'}
        </span>
      </div>
      <ol className="stage-plan__grid">
        {PLANNED_EXECUTION_STEPS.map((step) => {
          const stepStatus = planStepStatus(step.stepId, status, executionTrace);
          return (
            <li
              key={step.stepId}
              className={`stage-plan__card stage-plan__card--${stepStatus}`}
            >
              <div className="stage-plan__card-top">
                <strong>{step.title}</strong>
                <span className={`stage-plan__pill stage-plan__pill--${stepStatus}`}>
                  {planStatusLabel(stepStatus)}
                </span>
              </div>
              <span className="stage-plan__tool">Tool: {step.toolName}</span>
              <p className="stage-plan__purpose">{step.purpose}</p>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

function WorkspaceIdle({ issue }) {
  return (
    <div className="investigation-idle">
      <AgentOrb state="idle" size="lg" />
      <span className="eyebrow">Agent standing by</span>
      <h3>Mission ready for issue #{issue.number}.</h3>
      <p>
        Review or customize the default natural-language instruction in the command panel,
        inspect the 6-step plan below, and dispatch a read-only investigation.
      </p>
      <StagePlanGrid status="idle" executionTrace={null} />
      <p className="scope-note">
        No GitHub write occurs during investigation. Nothing is posted until you confirm
        the exact payload in Approval Center.
      </p>
    </div>
  );
}

function WorkspaceRunning({ issue, startedAt }) {
  return (
    <div className="investigation-running" role="status" aria-live="polite">
      <AgentOrb state="running" size="lg" />
      <span className="eyebrow">Investigation in progress</span>
      <h3>Analyzing issue #{issue.number}</h3>
      <p>
        The request is in flight. TriagePilot executes the planned steps on the backend and
        records actual timestamps and durations once the response arrives.
      </p>
      <div className="request-chip">
        <Icon name="terminal" size={14} />
        <code>POST /api/triage</code>
        <span>issue_number: {issue.number}</span>
      </div>
      <div className="live-request">
        <span className="live-request__pulse" aria-hidden="true" />
        <span>Awaiting backend response</span>
        <ElapsedTime startedAt={startedAt} />
      </div>
      <div className="indeterminate" aria-hidden="true">
        <span />
      </div>
      <StagePlanGrid status="running" executionTrace={null} />
      <p className="scope-note">
        Only real request events are shown. Internal steps remain pending until the backend
        returns its execution trace.
      </p>
    </div>
  );
}

function WorkspaceFailed({ error, issue, onRunTriage, onNavigate, disabled }) {
  return (
    <div className="investigation-failed" role="alert" data-testid="workspace-failed">
      <AgentOrb state="failed" size="lg" />
      <span className="eyebrow">Request failed</span>
      <h3>The investigation could not complete.</h3>
      <div className="callout callout--danger">
        <Icon name="alert" size={17} />
        <div>
          <strong>Backend response</strong>
          <p>{error || 'The triage request failed without an error message.'}</p>
        </div>
      </div>
      <div className="investigation-idle__actions">
        <button
          type="button"
          className="button button--primary"
          onClick={onRunTriage}
          disabled={disabled}
          data-action="retry-triage"
        >
          <Icon name="refresh" size={16} />
          Retry issue #{issue.number}
        </button>
        <button
          type="button"
          className="button button--secondary"
          onClick={() => onNavigate('queue')}
          data-action="clear-failed-issue"
        >
          Browse issue queue
        </button>
      </div>
    </div>
  );
}

function EvidencePanel({ run }) {
  const result = run.result || {};
  const provider = runProviderInfo(run);
  const labels = parseLabelsInput(run.draft.labelsText);
  const duplicates = Array.isArray(result.duplicate_candidates)
    ? result.duplicate_candidates
    : [];

  return (
    <details className="evidence-details">
      <summary>
        <Icon name="search" size={14} />
        Inspect returned evidence
        <Icon name="chevron-right" size={13} className="evidence-details__chevron" />
      </summary>
      <dl className="evidence-grid">
        <div>
          <dt>AI source</dt>
          <dd>{provider.label}</dd>
        </div>
        <div>
          <dt>Executed model</dt>
          <dd><code>{provider.model || 'Not reported'}</code></dd>
        </div>
        <div>
          <dt>Operator instruction</dt>
          <dd>{run.instruction || 'None provided for this run.'}</dd>
        </div>
        <div>
          <dt>Severity returned</dt>
          <dd>{result.severity || 'Unclassified'}</dd>
        </div>
        <div>
          <dt>Labels returned</dt>
          <dd>{labels.length ? labels.join(', ') : 'None'}</dd>
        </div>
        {Array.isArray(result.already_applied_labels) && result.already_applied_labels.length > 0 ? (
          <div>
            <dt>Already on issue</dt>
            <dd>Filtered {result.already_applied_labels.join(', ')} to avoid redundant writes</dd>
          </div>
        ) : null}
        {result.self_check?.notes?.length ? (
          <div>
            <dt>Self-check</dt>
            <dd>{result.self_check.notes.join(' ')}</dd>
          </div>
        ) : null}
        <div>
          <dt>Duplicate signals</dt>
          <dd>
            {duplicates.length
              ? duplicates
                  .map((item) => `#${item.number}: ${item.reason || 'No reason returned'}`)
                  .join(' · ')
              : 'No duplicate candidates returned'}
          </dd>
        </div>
        {result.duplicate_search ? (
          <div>
            <dt>Duplicate search</dt>
            <dd>
              {result.duplicate_search.status} — {result.duplicate_search.message}
            </dd>
          </div>
        ) : null}
        {Array.isArray(result.execution_trace) && result.execution_trace.length > 0 ? (
          <div>
            <dt>Execution events</dt>
            <dd>{result.execution_trace.length} recorded backend events</dd>
          </div>
        ) : null}
        {result.primary_failure ? (
          <div>
            <dt>Primary failure</dt>
            <dd>
              {failureCategoryLabel(result.primary_failure.category)}
              {result.primary_failure.message ? ` — ${result.primary_failure.message}` : ''}
            </dd>
          </div>
        ) : null}
        {result.backup_failure ? (
          <div>
            <dt>Backup failure</dt>
            <dd>
              {failureCategoryLabel(result.backup_failure.category)}
              {result.backup_failure.message ? ` — ${result.backup_failure.message}` : ''}
            </dd>
          </div>
        ) : null}
      </dl>
    </details>
  );
}

function WorkspaceResult({ run, issue, repo, onUpdateDraft, onNavigate, onRunTriage, running, onInspect }) {
  const result = run.result || {};
  const duplicates = Array.isArray(result.duplicate_candidates)
    ? result.duplicate_candidates
    : [];
  const duplicateSearch =
    result.duplicate_search && typeof result.duplicate_search === 'object'
      ? result.duplicate_search
      : null;
  const duplicateUnavailable = duplicateSearch?.status === 'unavailable';
  const duplicatePartial = duplicateSearch?.status === 'partial';
  const labels = parseLabelsInput(run.draft.labelsText);
  const isApplying = run.approval.status === 'applying';
  const isApplied = run.approval.status === 'applied';
  const editingDisabled = isApplying || isApplied;
  const provider = runProviderInfo(run);

  return (
    <div className="investigation-result">
      <div className="result-heading">
        <div className="result-heading__lead">
          <AgentOrb state="complete" size="sm" />
          <div>
            <span className="eyebrow">Investigation complete</span>
            <h3>{issue.title}</h3>
          </div>
        </div>
        <div className="result-heading__badges">
          <SourceBadge
            fallbackUsed={run.fallbackUsed}
            source={result.ai_source}
            model={result.model}
          />
          <span className={`approval-state approval-state--${run.approval.status}`}>
            {approvalLabel(run)}
          </span>
        </div>
      </div>

      {run.fallbackUsed ? (
        <div className="alert-box warning">
          <span className="icon">
            <Icon name="alert" size={16} />
          </span>
          <div>
            <strong>Deterministic fallback active.</strong> {fallbackDetail(result)}
          </div>
        </div>
      ) : result.ai_source === 'backup' ? (
        <div className="callout callout--warning" role="status" data-testid="backup-activation-notice">
          <Icon name="shield" size={17} />
          <div>
            <strong>Backup Gemini active.</strong>{' '}
            <span>
              Primary Gemini failed (
              {failureCategoryLabel(result.primary_failure?.category || 'unavailable')}); this
              structured result was generated by Backup Gemini
              {provider.model ? ` (${provider.model})` : ''}.
            </span>
          </div>
        </div>
      ) : null}

      <div className="result-vitals">
        <div className="result-vital">
          <span className="micro-label">Severity</span>
          <SeverityBadge severity={result.severity} />
        </div>
        <div className="result-vital">
          <span className="micro-label">AI source</span>
          <strong>{provider.label}</strong>
          <span className="result-vital__sub">{provider.model || 'No model reported'}</span>
        </div>
        <div className="result-vital">
          <span className="micro-label">Duplicate candidates</span>
          <strong>{duplicateUnavailable ? 'Unavailable' : duplicates.length}</strong>
          <span className="result-vital__sub">
            {duplicateUnavailable ? 'GitHub search failed' : 'Advisory only'}
          </span>
        </div>
        <div className="result-vital">
          <span className="micro-label">Completed</span>
          <strong>{formatDuration(run.durationMs)}</strong>
          <span className="result-vital__sub">{formatClock(run.completedAt)}</span>
        </div>
      </div>

      {isApplied ? (
        <div className="callout callout--success">
          <Icon name="check" size={17} />
          <div>
            <strong>Applied to GitHub.</strong>
            <span>
              {' '}
              The approved labels and reply were written
              {run.approval.result?.comment_url ? (
                <>
                  {' '}
                  ·{' '}
                  <a href={run.approval.result.comment_url} target="_blank" rel="noreferrer">
                    View posted comment
                  </a>
                </>
              ) : null}
              .
            </span>
          </div>
        </div>
      ) : null}

      <div className="result-cards">
        <section
          className="result-section surface result-card result-card--findings"
          aria-labelledby="workspace-summary-title"
        >
          <div className="result-section__heading">
            <span className="eyebrow">Agent findings</span>
            <h4 id="workspace-summary-title">Summary</h4>
          </div>
          <p className="agent-summary">{result.summary || 'No summary was returned.'}</p>
          <EvidencePanel run={run} />
        </section>

        <section
          className="result-section surface result-card result-card--labels"
          aria-labelledby="workspace-labels-title"
        >
          <div className="result-section__heading result-section__heading--row">
            <div>
              <span className="eyebrow">Proposed metadata</span>
              <h4 id="workspace-labels-title">Labels</h4>
            </div>
            <span className="panel-count">{pluralize(labels.length, 'label')}</span>
          </div>
          {labels.length ? (
            <ul className="label-list" aria-label="Suggested labels">
              {labels.map((label) => (
                <li className="label-chip" key={label}>
                  {label}
                </li>
              ))}
            </ul>
          ) : (
            <span className="muted-label">No labels selected</span>
          )}
          <label className="field-label" htmlFor="triage-labels">
            Edit labels
            <span>Comma separated. Applied as additions; existing labels are not removed.</span>
          </label>
          <input
            id="triage-labels"
            type="text"
            className="text-input"
            value={run.draft.labelsText}
            onChange={(event) => onUpdateDraft(run.id, { labelsText: event.target.value })}
            placeholder="bug, enhancement, needs-triage"
            disabled={editingDisabled}
          />
        </section>

        <section
          className="result-section surface result-card result-card--duplicates"
          aria-labelledby="workspace-duplicates-title"
        >
          <div className="result-section__heading result-section__heading--row">
            <div>
              <span className="eyebrow">Related reports</span>
              <h4 id="workspace-duplicates-title">Duplicate candidates</h4>
            </div>
            <span className="panel-count">
              {duplicateUnavailable ? 'unavailable' : `${duplicates.length} flagged`}
            </span>
          </div>

          {duplicateUnavailable ? (
            <div className="callout callout--warning" role="status" data-testid="duplicate-search-unavailable">
              <Icon name="alert" size={16} />
              <div>
                <strong>Duplicate search unavailable.</strong>{' '}
                <span>
                  {duplicateSearch.message ||
                    'Duplicate checking could not be completed because GitHub was unavailable.'}
                </span>
              </div>
            </div>
          ) : (
            <>
              {duplicatePartial ? (
                <div className="callout callout--warning" role="status" data-testid="duplicate-search-partial">
                  <Icon name="alert" size={16} />
                  <div>
                    <strong>Duplicate search partial.</strong>{' '}
                    <span>{duplicateSearch.message}</span>
                  </div>
                </div>
              ) : null}
              {duplicates.length === 0 ? (
                <p className="empty-copy">No duplicate candidates were returned for this issue.</p>
              ) : (
                <ul className="duplicate-list">
                  {duplicates.map((duplicate) => {
                    const url = issueUrlFor(repo, duplicate.number);
                    return (
                      <li key={`${duplicate.number}-${duplicate.title}`} className="duplicate-item">
                        <div className="duplicate-item__topline">
                          <span className="issue-number">#{duplicate.number}</span>
                          <strong>{duplicate.title}</strong>
                          {url ? (
                            <a
                              href={url}
                              target="_blank"
                              rel="noreferrer"
                              className="icon-button icon-button--tiny"
                              aria-label={`Open duplicate candidate #${duplicate.number} on GitHub`}
                            >
                              <Icon name="external" size={14} />
                            </a>
                          ) : null}
                        </div>
                        <p className="duplicate-reason">
                          <span>Why flagged</span>
                          {duplicate.reason}
                        </p>
                      </li>
                    );
                  })}
                </ul>
              )}
              {duplicates.length > 0 ? (
                <p className="warning-note">
                  Duplicate candidates are advisory and are not automatically marked or closed.
                </p>
              ) : null}
            </>
          )}
        </section>

        <section
          className="result-section surface result-card result-card--reply"
          aria-labelledby="workspace-reply-title"
        >
          <div className="result-section__heading">
            <span className="eyebrow">Maintainer response</span>
            <h4 id="workspace-reply-title">Reply draft</h4>
          </div>
          <textarea
            id="triage-reply-draft"
            name="reply_draft"
            className="text-area"
            rows={6}
            value={run.draft.replyDraft}
            onChange={(event) => onUpdateDraft(run.id, { replyDraft: event.target.value })}
            placeholder="Write the reply that should be posted to this issue…"
            disabled={editingDisabled}
          />
          <p className="scope-note">
            This text is editable here and in Approval Center. Nothing is posted until you
            confirm the exact payload.
          </p>
        </section>
      </div>

      <div className="result-actions">
        {isApplied ? (
          <button type="button" className="button button--secondary" onClick={() => onNavigate('history')}>
            <Icon name="history" size={16} />
            View session history
          </button>
        ) : (
          <button
            type="button"
            className="button button--primary"
            onClick={() => onNavigate('approval')}
            disabled={isApplying}
            data-action="review-approval"
          >
            <Icon name="shield" size={16} />
            Review in Approval Center
            <Icon name="arrow-right" size={15} />
          </button>
        )}
        <button type="button" className="button button--secondary" onClick={onInspect}>
          <Icon name="search" size={15} />
          Inspect issue
        </button>
        <button
          type="button"
          className="button button--ghost"
          onClick={onRunTriage}
          disabled={running || isApplying}
        >
          <Icon name="refresh" size={15} />
          Re-run triage
        </button>
      </div>
    </div>
  );
}

function ExecutionPlan({ issue, instruction, preferences, status, executionTrace }) {
  const trimmed = typeof instruction === 'string' ? instruction.trim() : '';
  const tone = preferences?.replyTone && preferences.replyTone !== 'balanced'
    ? preferences.replyTone
    : null;
  const suffix = preferences?.instructionSuffix?.trim() || '';

  return (
    <div className="execution-plan" data-testid="execution-plan">
      <div className="execution-plan__header">
        <span className="eyebrow">Execution plan</span>
        <span className="execution-plan__tag">6 real steps</span>
      </div>
      <ol className="execution-plan__list">
        {PLANNED_EXECUTION_STEPS.map((step) => {
          const stepStatus = planStepStatus(step.stepId, status, executionTrace);
          let detail = step.purpose;
          if (step.stepId === 'retrieve_issue') {
            detail = `Retrieve issue #${issue.number} title, body, labels, and metadata.`;
          } else if (step.stepId === 'ai_primary' && trimmed) {
            detail = `Apply request: "${trimmed.slice(0, 88)}${trimmed.length > 88 ? '…' : ''}"${
              tone ? ` (Tone: ${tone})` : ''
            }${suffix ? ` + saved guidance` : ''}`;
          }
          return (
            <li key={step.stepId}>
              <div className="execution-plan__row">
                <strong>{step.title}</strong>
                <span className={`stage-plan__pill stage-plan__pill--${stepStatus}`}>
                  {planStatusLabel(stepStatus)}
                </span>
              </div>
              <span className="execution-plan__tool">Tool: {step.toolName}</span>
              <span>{detail}</span>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

function IssueBrief({
  issue,
  repo,
  instruction,
  preferences,
  status,
  executionTrace,
  onUpdatePreferences,
  onInstructionChange,
  onRunTriage,
  onInspect,
  running,
  briefCollapsed,
  onToggleBrief,
}) {
  const githubIssueUrl = issueUrlFor(repo, issue.number);
  const excerpt = issueExcerpt(issue.body);

  return (
    <aside className="workspace-brief workspace-issue" aria-label="Selected issue and instruction">
      <section className="surface brief-panel" data-collapsed={briefCollapsed ? 'true' : 'false'}>
        <div className="brief-panel__topline">
          <div className="brief-panel__identity">
            <span className="issue-number">#{issue.number}</span>
            <span className={`issue-state ${issue.isDemo ? 'issue-state--demo' : ''}`}>
              <StatusDot tone={issue.isDemo ? 'warning' : 'success'} />
              {issue.isDemo ? 'Demo' : issue.manual ? 'Custom' : 'Open'}
            </span>
          </div>
          <div className="brief-panel__controls">
            <button
              type="button"
              className="icon-button icon-button--tiny"
              onClick={onInspect}
              aria-label={`Inspect issue #${issue.number}`}
              data-action="inspect-issue-icon"
            >
              <Icon name="search" size={14} />
            </button>
            <button
              type="button"
              className="mobile-collapse-toggle"
              onClick={onToggleBrief}
              aria-expanded={!briefCollapsed}
            >
              {briefCollapsed ? 'Show brief' : 'Hide brief'}
              <Icon name="chevron-right" size={13} className="mobile-collapse-toggle__chevron" />
            </button>
          </div>
        </div>
        <h2>{issue.title}</h2>
        <div className="brief-panel__collapsible">
          <div className="workspace-issue__meta">
            {issue.user ? (
              <span>
                <Icon name="user" size={13} />
                {issue.user}
              </span>
            ) : null}
            {issue.created_at ? (
              <span>
                <Icon name="clock" size={13} />
                Opened {formatRelativeTime(issue.created_at)}
              </span>
            ) : null}
            {issue.labels?.length ? (
              <span>
                <Icon name="tag" size={13} />
                {pluralize(issue.labels.length, 'label')}
              </span>
            ) : (
              <span className="muted-label">No repository labels</span>
            )}
          </div>
          {issue.labels?.length ? (
            <ul className="brief-panel__labels" aria-label="Repository labels">
              {issue.labels.map((label) => (
                <li className="mini-tag" key={label}>
                  {label}
                </li>
              ))}
            </ul>
          ) : null}
          <p className="brief-panel__excerpt">
            {excerpt || 'No issue body was provided. Investigate with the title and labels.'}
          </p>
          <div className="brief-panel__footer">
            <button type="button" className="text-link" onClick={onInspect} data-action="inspect-issue">
              <Icon name="search" size={14} />
              Issue details
            </button>
            {githubIssueUrl ? (
              <a href={githubIssueUrl} target="_blank" rel="noreferrer" className="text-link">
                GitHub
                <Icon name="external" size={13} />
              </a>
            ) : null}
          </div>
        </div>
      </section>

      <section className="surface command-panel" aria-labelledby="command-panel-title">
        <div className="command-panel__heading">
          <span className="eyebrow">Task instruction</span>
          <h3 id="command-panel-title">Direct the investigation</h3>
          <p>
            Plain-language guidance is sent to Gemini with issue #{issue.number}. The
            selected issue remains the target.
          </p>
        </div>
        <label className="field-label" htmlFor="agent-instruction">
          What should the agent focus on?
          <span>Editable default natural-language request (max 2,000 chars); issue #{issue.number} stays the target.</span>
        </label>
        <textarea
          id="agent-instruction"
          className="text-area command-panel__input"
          rows={4}
          maxLength={2000}
          value={instruction}
          onChange={(event) => onInstructionChange(event.target.value)}
          placeholder={DEFAULT_AGENT_INSTRUCTION}
          disabled={running}
        />
        <div className="prompt-chips" aria-label="Instruction presets">
          {PROMPT_PRESETS.map((preset) => (
            <button
              key={preset.id}
              type="button"
              className="prompt-chip"
              onClick={() => onInstructionChange(preset.text)}
              disabled={running}
            >
              {preset.label}
            </button>
          ))}
        </div>
        {typeof onUpdatePreferences === 'function' ? (
          <div className="command-prefs">
            <label className="field-label" htmlFor="reply-tone-pref">
              Saved reply tone
              <span>Saved in browser storage across reloads.</span>
            </label>
            <select
              id="reply-tone-pref"
              className="text-input command-prefs__select"
              value={preferences?.replyTone || 'balanced'}
              onChange={(event) => onUpdatePreferences({ replyTone: event.target.value })}
              disabled={running}
            >
              <option value="balanced">Balanced (default)</option>
              <option value="concise">Concise</option>
              <option value="empathetic">Empathetic</option>
              <option value="technical">Technical</option>
            </select>
          </div>
        ) : null}
        <ExecutionPlan
          issue={issue}
          instruction={instruction}
          preferences={preferences}
          status={status}
          executionTrace={executionTrace}
        />
        <button
          type="button"
          className="button button--primary button--lg button--full command-panel__run"
          onClick={onRunTriage}
          disabled={running}
          data-action="run-triage"
        >
          <Icon name="sparkles" size={17} />
          {running ? 'Investigation in flight…' : `Investigate issue #${issue.number}`}
        </button>
        <p className="command-panel__note">
          <Icon name="shield" size={13} />
          Read-only investigation. GitHub writes require explicit confirmation.
        </p>
      </section>
    </aside>
  );
}

function IssueDrawer({ issue, repo, open, onClose }) {
  useEffect(() => {
    if (!open) return undefined;
    function handleKeyDown(event) {
      if (event.key === 'Escape') onClose();
    }
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [open, onClose]);

  if (!open || !issue) return null;
  const githubIssueUrl = issueUrlFor(repo, issue.number);
  const body = typeof issue.body === 'string' ? issue.body.trim() : '';

  return (
    <div className="issue-drawer-shell" data-testid="issue-drawer">
      <button
        type="button"
        className="issue-drawer__backdrop"
        aria-label="Close issue details"
        onClick={onClose}
      />
      <aside
        className="issue-drawer"
        role="dialog"
        aria-modal="true"
        aria-labelledby="issue-drawer-title"
      >
        <div className="issue-drawer__header">
          <div>
            <span className="eyebrow">Issue details</span>
            <h2 id="issue-drawer-title">
              <span className="issue-number">#{issue.number}</span> {issue.title}
            </h2>
          </div>
          <button
            type="button"
            className="icon-button"
            onClick={onClose}
            aria-label="Close issue details"
          >
            <Icon name="x" size={18} />
          </button>
        </div>
        <div className="issue-drawer__meta">
          {issue.user ? <span>{issue.user}</span> : null}
          {issue.created_at ? <span>Opened {formatRelativeTime(issue.created_at)}</span> : null}
          <span>{issue.isDemo ? 'Demo issue' : issue.manual ? 'Custom issue number' : 'Live GitHub issue'}</span>
        </div>
        {issue.labels?.length ? (
          <ul className="label-list issue-drawer__labels" aria-label="Issue labels">
            {issue.labels.map((label) => (
              <li className="label-chip" key={label}>
                {label}
              </li>
            ))}
          </ul>
        ) : null}
        <div className="issue-drawer__body">
          {body ? <p>{body}</p> : <p className="muted-label">No issue body was returned.</p>}
        </div>
        {githubIssueUrl ? (
          <a className="button button--secondary" href={githubIssueUrl} target="_blank" rel="noreferrer">
            <Icon name="github" size={16} />
            Open on GitHub
            <Icon name="external" size={13} />
          </a>
        ) : (
          <p className="scope-note">No public GitHub URL is available for this issue.</p>
        )}
      </aside>
    </div>
  );
}

export default function AgentWorkspace({
  selectedIssue,
  investigation,
  activeRun,
  repo,
  providerHealth,
  preferences,
  onUpdatePreferences,
  running,
  onRunTriage,
  onUpdateDraft,
  onNavigate,
}) {
  const [instruction, setInstruction] = useState(DEFAULT_AGENT_INSTRUCTION);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [briefCollapsed, setBriefCollapsed] = useState(false);
  const [railCollapsed, setRailCollapsed] = useState(false);
  const state = agentState(investigation, activeRun);

  useEffect(() => {
    setInstruction(DEFAULT_AGENT_INSTRUCTION);
    setDrawerOpen(false);
  }, [selectedIssue?.number]);

  if (!selectedIssue) {
    return (
      <div className="workspace-view">
        <section className="surface workspace-empty">
          <EmptyState
            icon="queue"
            title="No issue selected"
            description="Choose an open issue from the repository queue to open the investigation console."
            action={
              <button type="button" className="button button--primary" onClick={() => onNavigate('queue')}>
                Browse issue queue
                <Icon name="arrow-right" size={15} />
              </button>
            }
          />
        </section>
      </div>
    );
  }

  const showResult = investigation.status === 'completed' && activeRun;
  const status = investigation.status;

  return (
    <div className="workspace-view workspace-view--command">
      <div className="workspace-layout">
        <IssueBrief
          issue={selectedIssue}
          repo={repo}
          instruction={instruction}
          preferences={preferences}
          status={status}
          executionTrace={showResult ? activeRun.result?.execution_trace : null}
          onUpdatePreferences={onUpdatePreferences}
          onInstructionChange={setInstruction}
          onRunTriage={() => onRunTriage(instruction)}
          onInspect={() => setDrawerOpen(true)}
          running={running}
          briefCollapsed={briefCollapsed}
          onToggleBrief={() => setBriefCollapsed((value) => !value)}
        />

        <section
          className={`surface investigation-stage investigation-stage--${status}`}
          aria-labelledby="investigation-stage-title"
        >
          <div className="stage-header">
            <div>
              <span className="eyebrow">Mission execution</span>
              <h2 id="investigation-stage-title">Investigation console</h2>
            </div>
            <div className="stage-header__status">
              <span className={`agent-state agent-state--${state.tone}`}>
                <StatusDot tone={state.tone} pulse={state.running} />
                {state.label}
              </span>
              <span className={`request-state request-state--${status}`}>{status}</span>
            </div>
          </div>

          {status === 'running' ? (
            <WorkspaceRunning issue={selectedIssue} startedAt={investigation.startedAt} />
          ) : status === 'failed' ? (
            <WorkspaceFailed
              error={investigation.error}
              issue={selectedIssue}
              onRunTriage={() => onRunTriage(instruction)}
              onNavigate={onNavigate}
              disabled={running}
            />
          ) : showResult ? (
            <WorkspaceResult
              run={activeRun}
              issue={selectedIssue}
              repo={repo}
              onUpdateDraft={onUpdateDraft}
              onNavigate={onNavigate}
              onRunTriage={() => onRunTriage(instruction)}
              running={running}
              onInspect={() => setDrawerOpen(true)}
            />
          ) : (
            <WorkspaceIdle issue={selectedIssue} />
          )}
        </section>

        <aside
          className="workspace-rail"
          aria-label="Live agent telemetry"
          data-collapsed={railCollapsed ? 'true' : 'false'}
        >
          <div className="workspace-rail__mobile-bar">
            <span className="eyebrow">Telemetry &amp; routing</span>
            <button
              type="button"
              className="mobile-collapse-toggle"
              onClick={() => setRailCollapsed((value) => !value)}
              aria-expanded={!railCollapsed}
            >
              {railCollapsed ? 'Expand rail' : 'Collapse rail'}
              <Icon name="chevron-right" size={13} className="mobile-collapse-toggle__chevron" />
            </button>
          </div>
          <div className="workspace-rail__content">
            <section className="surface rail-panel">
              <div className="section-heading section-heading--compact">
                <div>
                  <span className="eyebrow">Request telemetry</span>
                  <h3>Agent activity</h3>
                </div>
                <span className={`request-state request-state--${status}`}>{status}</span>
              </div>
              <ActivityTimeline investigation={investigation} run={activeRun} compact />
              <button type="button" className="text-link rail-link" onClick={() => onNavigate('activity')}>
                Open activity view
                <Icon name="arrow-right" size={14} />
              </button>
            </section>

            <ProviderHealthPanel health={providerHealth} run={showResult ? activeRun : null} />

            <section className="surface rail-panel rail-gate">
              <div className="rail-gate__icon">
                <Icon name="shield" size={20} />
              </div>
              <div>
                <span className="eyebrow">Approval gate</span>
                <h3>
                  {activeRun
                    ? activeRun.approval.status === 'applied'
                      ? 'Changes applied'
                      : 'Human confirmation required'
                    : 'Writes stay locked'}
                </h3>
                <p>
                  {activeRun
                    ? activeRun.approval.status === 'applied'
                      ? 'This run has been written to GitHub. The receipt is available in history.'
                      : 'Review the exact labels and reply before TriagePilot posts anything.'
                    : 'Triage is read-only until a proposal is generated and explicitly approved.'}
                </p>
              </div>
              {activeRun && activeRun.approval.status !== 'applied' ? (
                <button
                  type="button"
                  className="button button--secondary button--sm button--full"
                  onClick={() => onNavigate('approval')}
                >
                  Open Approval Center
                  <Icon name="arrow-right" size={14} />
                </button>
              ) : null}
              {activeRun?.approval.status === 'applied' ? (
                <span className="approval-state approval-state--applied">
                  <Icon name="check" size={13} />
                  Applied
                </span>
              ) : null}
            </section>
          </div>
        </aside>
      </div>

      <IssueDrawer
        issue={selectedIssue}
        repo={repo}
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
      />
    </div>
  );
}
