import {
  approvalLabel,
  computeQueueStats,
  computeSessionStats,
  computeSeverityMix,
  formatRelativeTime,
  pluralize,
  SEVERITIES,
} from '../lib/dashboard';
import { normalizeProviderHealth, providerSummary } from '../lib/providers';
import { AgentOrb, EmptyState, Icon, SeverityBadge, SourceBadge, StatusDot } from './ui';

const SEVERITY_TONE = {
  critical: 'critical',
  high: 'high',
  medium: 'medium',
  low: 'low',
};

function heroState(investigation, activeRun) {
  if (investigation.status === 'running') {
    return {
      label: 'Investigating',
      tone: 'accent',
      running: true,
      orb: 'running',
    };
  }
  if (investigation.status === 'failed') {
    return { label: 'Request failed', tone: 'danger', running: false, orb: 'failed' };
  }
  if (investigation.status === 'completed' && activeRun) {
    if (activeRun.approval.status === 'applied') {
      return { label: 'Changes applied', tone: 'success', running: false, orb: 'complete' };
    }
    return { label: 'Review ready', tone: 'warning', running: false, orb: 'complete' };
  }
  return { label: 'Agent ready', tone: 'success', running: false, orb: 'idle' };
}

function heroCopy(selectedIssue, investigation, activeRun) {
  const number = selectedIssue ? `#${selectedIssue.number}` : null;

  if (investigation.status === 'running') {
    return {
      title: number ? `Investigating ${number}.` : 'Investigation in progress.',
      body: 'The triage request is in flight. Agent Activity reflects the real request state — no simulated progress.',
    };
  }

  if (investigation.status === 'failed') {
    return {
      title: 'The investigation did not complete.',
      body: investigation.error || 'The backend returned an error. Review the message and retry from the workspace.',
    };
  }

  if (investigation.status === 'completed' && activeRun) {
    if (activeRun.approval.status === 'applied') {
      return {
        title: `Changes applied to ${number}.`,
        body: 'The confirmed labels and reply were written to GitHub. The complete receipt remains available in Approval Center.',
      };
    }
    return {
      title: `Review ready for ${number}.`,
      body:
        activeRun.result.summary ||
        'The agent prepared a triage proposal for human review.',
    };
  }

  if (!selectedIssue) {
    return {
      title: 'Select an issue to begin.',
      body: 'Load the repository queue, choose an open issue, and dispatch the agent. Every GitHub write stays behind human approval.',
    };
  }

  return {
    title: `Ready to investigate ${number}.`,
    body: 'Send the live issue to Gemini, surface duplicate candidates, and prepare a maintainer-reviewed response. Nothing is written until you approve it.',
  };
}

export default function Overview({
  selectedIssue,
  investigation,
  activeRun,
  runs,
  issues,
  queue,
  providerHealth,
  loading,
  warmingUp = false,
  refreshing,
  onRunTriage,
  onOpenIssue,
  onOpenRun,
  onNavigate,
  onRefresh,
}) {
  const queueStats = computeQueueStats(issues);
  const sessionStats = computeSessionStats(runs);
  const severityMix = computeSeverityMix(runs);
  const state = heroState(investigation, activeRun);
  const copy = heroCopy(selectedIssue, investigation, activeRun);
  const gemini = normalizeProviderHealth(providerHealth);
  const provider = providerSummary(gemini);
  const activeModel =
    gemini.active.model || gemini.primary.model || gemini.backup.model || null;
  const isRunning = investigation.status === 'running';
  const canOpenProposal = Boolean(activeRun && activeRun.approval.status !== 'applied');

  const severityTotal = SEVERITIES.reduce((sum, key) => sum + severityMix[key], 0);

  return (
    <div className="overview-view">
      {warmingUp ? (
        <div
          className="inline-alert inline-alert--note"
          role="status"
          data-testid="backend-warmup-notice"
        >
          <Icon name="clock" size={16} />
          <div>
            <strong>Backend is waking up on Render...</strong>{' '}
            <span>
              Cold starts on the free tier can take several seconds before `/api/health` and
              `/api/issues` respond.
            </span>
          </div>
          <button
            type="button"
            className="button button--secondary button--sm"
            onClick={onRefresh}
            data-action="warmup-retry"
          >
            <Icon name="refresh" size={14} />
            Retry
          </button>
        </div>
      ) : null}
      {gemini.notification ? (
        <div
          className={`inline-alert ${
            gemini.notification.tone === 'danger'
              ? 'inline-alert--error'
              : 'inline-alert--warning'
          }`}
          role="status"
          data-testid="overview-provider-notice"
        >
          <Icon name={gemini.notification.tone === 'danger' ? 'alert' : 'shield'} size={16} />
          <div>
            <strong>{gemini.notification.title}.</strong>{' '}
            <span>{gemini.notification.message}</span>
          </div>
          <button
            type="button"
            className="text-link"
            onClick={() => onNavigate('workspace')}
          >
            Inspect routing
            <Icon name="arrow-right" size={14} />
          </button>
        </div>
      ) : null}
      <section className={`agent-hero agent-hero--${state.orb}`} aria-labelledby="agent-hero-title">
        <div className="agent-hero__grid" aria-hidden="true" />
        <div className="agent-hero__content">
          <div className="agent-hero__status">
            <span className="eyebrow">Agent station</span>
            <span className={`hero-state hero-state--${state.tone}`}>
              <StatusDot tone={state.tone} pulse={state.running} />
              {state.label}
            </span>
          </div>

          <h2 id="agent-hero-title">{copy.title}</h2>
          <p className={`agent-hero__lede ${investigation.status === 'failed' ? 'agent-hero__lede--error' : ''}`}>
            {copy.body}
          </p>

          {selectedIssue ? (
            <div className="hero-issue">
              <span className="hero-issue__number">#{selectedIssue.number}</span>
              <span className="hero-issue__state">
                <StatusDot tone="success" />
                {selectedIssue.isDemo ? 'Demo' : selectedIssue.manual ? 'Custom' : 'Open'}
              </span>
              <span className="hero-issue__title">{selectedIssue.title}</span>
            </div>
          ) : (
            <div className="hero-issue hero-issue--empty">
              <span className="hero-issue__number">—</span>
              <span className="hero-issue__title">No issue selected</span>
            </div>
          )}

          {selectedIssue && selectedIssue.labels?.length ? (
            <div className="hero-issue__labels" aria-label="Selected issue labels">
              {selectedIssue.labels.slice(0, 4).map((label) => (
                <span key={label} className="mini-tag">
                  {label}
                </span>
              ))}
              {selectedIssue.labels.length > 4 ? (
                <span className="mini-tag mini-tag--muted">+{selectedIssue.labels.length - 4}</span>
              ) : null}
            </div>
          ) : null}

          <div className="agent-hero__actions">
            {investigation.status === 'completed' && activeRun ? (
              <>
                <button
                  type="button"
                  className="button button--primary"
                  onClick={() => onNavigate(canOpenProposal ? 'approval' : 'workspace')}
                  data-action="hero-review"
                >
                  <Icon name={canOpenProposal ? 'shield' : 'check'} size={16} />
                  {canOpenProposal ? 'Review proposal' : 'Open applied run'}
                  <Icon name="arrow-right" size={15} />
                </button>
                <button
                  type="button"
                  className="button button--secondary"
                  onClick={() => onNavigate('workspace')}
                >
                  Open workspace
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  className="button button--primary"
                  onClick={onRunTriage}
                  disabled={!selectedIssue || isRunning || loading}
                  data-action="hero-run"
                >
                  {isRunning ? (
                    <>
                      <span className="button-spinner" aria-hidden="true" />
                      Investigating…
                    </>
                  ) : (
                    <>
                      <Icon name="sparkles" size={16} />
                      {investigation.status === 'failed' ? 'Retry AI triage' : 'Run AI Triage'}
                    </>
                  )}
                </button>
                <button
                  type="button"
                  className="button button--secondary"
                  onClick={() => onNavigate('workspace')}
                  disabled={!selectedIssue}
                >
                  Open workspace
                </button>
              </>
            )}
            {!selectedIssue ? (
              <button
                type="button"
                className="button button--ghost"
                onClick={() => onNavigate('queue')}
              >
                Browse queue
              </button>
            ) : null}
          </div>
        </div>

        <div className="agent-hero__visual">
          <div className="hero-orbit-labels" aria-hidden="true">
            <span>INPUT · GITHUB</span>
            <span>
              {activeModel
                ? `MODEL · ${activeModel.toUpperCase()}`
                : `AI · ${provider.label.toUpperCase()}`}
            </span>
            <span>GATE · HUMAN</span>
          </div>
          <AgentOrb state={state.orb} size="hero" />
          <div className="hero-orb-caption">
            <span className="hero-orb-caption__label">{provider.label}</span>
            <span className="hero-orb-caption__meta">{provider.detail}</span>
          </div>
        </div>
      </section>

      <section className="metric-rail" aria-label="Repository and session metrics">
        <div className="metric">
          <span className="metric__label">Open queue</span>
          <span className="metric__value">
            {queue.status === 'loading' ? <span className="skeleton skeleton--number" /> : queueStats.total}
          </span>
          <span className="metric__detail">
            {queue.status === 'loading'
              ? 'Loading issue feed'
              : queue.status === 'demo'
                ? 'Demo fallback · live feed unavailable'
                : 'Latest open issues · closed not exposed'}
          </span>
        </div>
        <div className="metric">
          <span className="metric__label">Session runs</span>
          <span className="metric__value">{sessionStats.total}</span>
          <span className="metric__detail">
            {sessionStats.gemini} Gemini · {sessionStats.fallback} fallback
          </span>
        </div>
        <div className="metric">
          <span className="metric__label">Awaiting approval</span>
          <span className="metric__value">{sessionStats.pendingApprovals}</span>
          <span className="metric__detail">
            {sessionStats.pendingApprovals === 0
              ? 'No GitHub writes queued'
              : 'Human confirmation required'}
          </span>
        </div>
        <div className="metric">
          <span className="metric__label">Duplicate signals</span>
          <span className="metric__value">{sessionStats.duplicateCandidates}</span>
          <span className="metric__detail">Candidates surfaced this session</span>
        </div>
      </section>

      <div className="overview-columns">
        <section className="surface queue-preview" aria-labelledby="queue-preview-title">
          <div className="section-heading">
            <div>
              <span className="eyebrow">Repository</span>
              <h3 id="queue-preview-title">Incoming queue</h3>
            </div>
            <button type="button" className="text-link" onClick={() => onNavigate('queue')}>
              View all
              <Icon name="arrow-right" size={14} />
            </button>
          </div>

          {queue.status === 'error' || queue.status === 'demo' ? (
            <div className="inline-alert inline-alert--warning">
              <Icon name="alert" size={16} />
              <div>
                <strong>Live issue feed unavailable.</strong>
                <span> Showing clearly-labelled demo issues as a graceful fallback.</span>
              </div>
              <button type="button" className="text-link" onClick={onRefresh} disabled={refreshing}>
                Retry
              </button>
            </div>
          ) : queue.syncError ? (
            <div className="inline-alert inline-alert--warning">
              <Icon name="alert" size={16} />
              <div>
                <strong>Issue feed refresh failed.</strong>
                <span> Showing the last successfully loaded queue. {queue.syncError}</span>
              </div>
              <button type="button" className="text-link" onClick={onRefresh} disabled={refreshing}>
                Retry
              </button>
            </div>
          ) : null}

          {queue.status === 'loading' ? (
            <div className="queue-preview__list" aria-label="Loading issue queue">
              {[0, 1, 2, 3].map((row) => (
                <div className="issue-row issue-row--skeleton" key={row}>
                  <span className="skeleton skeleton--line skeleton--issue-title" />
                  <span className="skeleton skeleton--line skeleton--issue-meta" />
                </div>
              ))}
            </div>
          ) : issues.length === 0 ? (
            <EmptyState
              icon="queue"
              title="The queue is clear"
              description="No open issues were returned by the configured repository."
              action={
                <button type="button" className="button button--secondary button--sm" onClick={onRefresh}>
                  <Icon name="refresh" size={14} />
                  Refresh queue
                </button>
              }
            />
          ) : (
            <div className="queue-preview__list">
              {issues.slice(0, 5).map((issue) => (
                <button
                  type="button"
                  key={issue.number}
                  className="issue-row issue-row--button"
                  onClick={() => onOpenIssue(issue)}
                  disabled={isRunning}
                  data-issue-number={issue.number}
                >
                  <span className="issue-row__main">
                    <span className="issue-row__topline">
                      <span className="issue-number">#{issue.number}</span>
                      <span className={`issue-state ${issue.isDemo ? 'issue-state--demo' : ''}`}>
                        <StatusDot tone={issue.isDemo ? 'warning' : 'success'} />
                        {issue.isDemo ? 'Demo' : 'Open'}
                      </span>
                      <span className="issue-row__title">{issue.title}</span>
                    </span>
                    <span className="issue-row__meta">
                      <span>
                        <Icon name="user" size={13} />
                        {issue.user || 'unknown'}
                      </span>
                      {issue.created_at ? (
                        <span>
                          <Icon name="clock" size={13} />
                          {formatRelativeTime(issue.created_at)}
                        </span>
                      ) : null}
                      {issue.labels?.length ? (
                        <span className="issue-row__labels">
                          {issue.labels.slice(0, 3).map((label) => (
                            <span key={label} className="mini-tag">
                              {label}
                            </span>
                          ))}
                          {issue.labels.length > 3 ? (
                            <span className="mini-tag mini-tag--muted">+{issue.labels.length - 3}</span>
                          ) : null}
                        </span>
                      ) : (
                        <span className="muted-label">Unlabeled</span>
                      )}
                    </span>
                  </span>
                  <span className="issue-row__action">
                    Investigate
                    <Icon name="chevron-right" size={15} />
                  </span>
                </button>
              ))}
            </div>
          )}

          {queueStats.labels.length ? (
            <div className="queue-preview__footer">
              <span className="micro-label">Top labels</span>
              <div className="label-cloud">
                {queueStats.labels.slice(0, 5).map((label) => (
                  <span key={label.name} className="mini-tag mini-tag--count">
                    {label.name}
                    <span>{label.count}</span>
                  </span>
                ))}
              </div>
              <span className="scope-note">
                {queueStats.unlabeled
                  ? `${queueStats.unlabeled} unlabeled`
                  : 'All fetched issues labeled'}
              </span>
            </div>
          ) : null}
        </section>

        <div className="overview-stack">
          <section className="surface severity-panel" aria-labelledby="severity-mix-title">
            <div className="section-heading section-heading--compact">
              <div>
                <span className="eyebrow">Session analytics</span>
                <h3 id="severity-mix-title">Severity mix</h3>
              </div>
              <span className="panel-count">{severityMix.total} triaged</span>
            </div>

            {severityMix.total === 0 ? (
              <EmptyState
                icon="activity"
                title="No severity data yet"
                description="Run triage to build a distribution from real completed results."
                action={
                  <button
                    type="button"
                    className="button button--secondary button--sm"
                    onClick={() => onNavigate('workspace')}
                  >
                    Open workspace
                  </button>
                }
              />
            ) : (
              <div className="severity-bars">
                {SEVERITIES.map((severity) => {
                  const count = severityMix[severity];
                  const width = severityTotal ? (count / severityTotal) * 100 : 0;
                  return (
                    <div className="severity-bar" key={severity}>
                      <div className="severity-bar__heading">
                        <SeverityBadge severity={severity} size="compact" />
                        <span>{count}</span>
                      </div>
                      <span className="severity-bar__track">
                        <span
                          className={`severity-bar__fill severity-bar__fill--${SEVERITY_TONE[severity]}`}
                          style={{ width: `${width}%` }}
                        />
                      </span>
                    </div>
                  );
                })}
                {severityMix.unknown > 0 ? (
                  <p className="scope-note">{severityMix.unknown} result(s) without a recognized severity.</p>
                ) : null}
              </div>
            )}
          </section>

          <section className="surface recent-panel" aria-labelledby="recent-runs-title">
            <div className="section-heading section-heading--compact">
              <div>
                <span className="eyebrow">Session memory</span>
                <h3 id="recent-runs-title">Recent investigations</h3>
              </div>
              {runs.length ? (
                <button type="button" className="text-link" onClick={() => onNavigate('history')}>
                  History
                  <Icon name="arrow-right" size={14} />
                </button>
              ) : null}
            </div>

            {runs.length === 0 ? (
              <EmptyState
                icon="sparkles"
                title="No saved runs yet"
                description="Completed triage runs are saved in browser storage across reloads."
                action={
                  <button
                    type="button"
                    className="button button--primary button--sm"
                    onClick={onRunTriage}
                    disabled={!selectedIssue || isRunning}
                  >
                    <Icon name="sparkles" size={14} />
                    Run triage
                  </button>
                }
              />
            ) : (
              <ul className="recent-runs">
                {runs.slice(0, 4).map((run) => (
                  <li key={run.id}>
                    <button type="button" className="recent-run" onClick={() => onOpenRun(run)}>
                      <span className="recent-run__main">
                        <span className="recent-run__top">
                          <SeverityBadge severity={run.result.severity} size="compact" />
                          <span className="recent-run__issue">#{run.issueNumber}</span>
                          <span className="recent-run__title">{run.issueTitle}</span>
                        </span>
                        <span className="recent-run__meta">
                          <SourceBadge
                            fallbackUsed={run.fallbackUsed}
                            source={run.result?.ai_source}
                            model={run.result?.model}
                            compact
                          />
                          <span>{pluralize(run.result.duplicate_candidates.length, 'duplicate')}</span>
                          <span>{formatRelativeTime(run.completedAt)}</span>
                        </span>
                      </span>
                      <span className={`approval-state approval-state--${run.approval.status}`}>
                        {approvalLabel(run)}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
