import {
  approvalLabel,
  formatClock,
  formatDuration,
  pluralize,
} from '../lib/dashboard';
import ActivityTimeline from './ActivityTimeline';
import ProviderHealthPanel from './ProviderHealthPanel';
import { providerSummary } from '../lib/providers';
import { EmptyState, Icon, SeverityBadge, SourceBadge, StatusDot } from './ui';

const REQUEST_LABELS = {
  idle: 'Idle',
  running: 'Running',
  completed: 'Completed',
  failed: 'Failed',
};

function RuntimeRow({ label, value, tone = 'neutral', detail }) {
  return (
    <div className="runtime-row">
      <StatusDot tone={tone} />
      <div>
        <span>{label}</span>
        <strong>{value}</strong>
      </div>
      {detail ? <span className="runtime-row__detail">{detail}</span> : null}
    </div>
  );
}

export default function ActivityView({
  investigation,
  activeRun,
  selectedIssue,
  runs,
  health,
  queue,
  providerHealth,
  onNavigate,
  onOpenRun,
}) {
  const status = investigation.status || 'idle';
  const stepsExist = ['running', 'completed', 'failed'].includes(status);
  const provider = providerSummary(providerHealth);

  return (
    <div className="activity-view">
      <div className="view-intro">
        <div>
          <span className="eyebrow">Telemetry</span>
          <h2>Every visible stage is backed by a real request.</h2>
          <p>
            TriagePilot reports the current API state instead of simulating a pipeline.
            No fake percentages, no imaginary agent actions.
          </p>
        </div>
        <span className={`request-state request-state--${status}`}>
          <StatusDot tone={status === 'running' ? 'accent' : status === 'failed' ? 'danger' : status === 'completed' ? 'success' : 'neutral'} pulse={status === 'running'} />
          {REQUEST_LABELS[status] || status}
        </span>
      </div>

      <div className="activity-layout">
        <section className="surface activity-main" aria-labelledby="current-request-title">
          <div className="section-heading">
            <div>
              <span className="eyebrow">Current request</span>
              <h3 id="current-request-title">
                {selectedIssue ? `Issue #${selectedIssue.number}` : 'No issue selected'}
              </h3>
            </div>
            {activeRun ? (
              <div className="activity-main__badges">
                <SeverityBadge severity={activeRun.result.severity} size="compact" />
                <SourceBadge
                  fallbackUsed={activeRun.fallbackUsed}
                  source={activeRun.result?.ai_source}
                  model={activeRun.result?.model}
                  compact
                />
              </div>
            ) : null}
          </div>

          {stepsExist ? (
            <div className="activity-request">
              <div className="activity-request__meta">
                <span className="request-endpoint">
                  <Icon name="terminal" size={14} />
                  <code>POST /api/triage</code>
                </span>
                {investigation.startedAt ? (
                  <span className="scope-note">Started {formatClock(investigation.startedAt)}</span>
                ) : null}
                {activeRun ? (
                  <span className="scope-note">
                    Completed in {formatDuration(activeRun.durationMs)} ·{' '}
                    {activeRun.result?.duplicate_search?.status === 'unavailable'
                      ? 'duplicate check unavailable'
                      : pluralize(activeRun.result.duplicate_candidates.length, 'duplicate')}
                  </span>
                ) : null}
              </div>
              <ActivityTimeline investigation={investigation} run={activeRun} />
              {activeRun ? (
                <div className="activity-request__footer">
                  <span>
                    Proposal status:{' '}
                    <strong>{approvalLabel(activeRun)}</strong>
                  </span>
                  <button
                    type="button"
                    className="text-link"
                    onClick={() =>
                      onNavigate(activeRun.approval.status === 'applied' ? 'workspace' : 'approval')
                    }
                  >
                    {activeRun.approval.status === 'applied' ? 'Open run' : 'Review proposal'}
                    <Icon name="arrow-right" size={14} />
                  </button>
                </div>
              ) : null}
            </div>
          ) : (
            <div className="activity-request">
              <ActivityTimeline investigation={investigation} run={activeRun} />
              <div className="activity-request__footer">
                <span>No investigation is currently active for this issue.</span>
                <button
                  type="button"
                  className="button button--primary button--sm"
                  onClick={() => onNavigate('workspace')}
                >
                  <Icon name="sparkles" size={14} />
                  Open Agent Workspace
                </button>
              </div>
            </div>
          )}
        </section>

        <aside className="activity-rail" aria-label="Runtime signals">
          <section className="surface rail-panel">
            <div className="section-heading section-heading--compact">
              <div>
                <span className="eyebrow">Runtime</span>
                <h3>Signals</h3>
              </div>
            </div>
            <div className="runtime-list">
              <RuntimeRow
                label="Control plane"
                value={health.status === 'online' ? 'Online' : health.status === 'loading' ? 'Checking' : 'Offline'}
                tone={health.status === 'online' ? 'success' : health.status === 'loading' ? 'neutral' : 'danger'}
                detail={health.status === 'offline' ? 'health' : '/api/health'}
              />
              <RuntimeRow
                label="Repository feed"
                value={queue.status === 'ready' ? 'Live' : queue.status === 'loading' ? 'Syncing' : queue.status === 'demo' ? 'Demo fallback' : 'Unavailable'}
                tone={queue.status === 'ready' ? 'success' : queue.status === 'loading' ? 'neutral' : 'warning'}
                detail="/api/issues"
              />
              <RuntimeRow
                label="Triage engine"
                value={provider.label}
                tone={provider.tone}
                detail={provider.detail}
              />
              <RuntimeRow
                label="Approval gate"
                value="Required"
                tone="success"
                detail="/api/approve"
              />
              <RuntimeRow
                label="Session runs"
                value={String(runs.length)}
                tone="neutral"
                detail="in memory"
              />
            </div>
            {health.status === 'offline' && health.error ? (
              <p className="runtime-error">{health.error}</p>
            ) : null}
          </section>

          <ProviderHealthPanel health={providerHealth} run={activeRun} />

          <section className="surface rail-panel rail-note">
            <span className="rail-note__icon">
              <Icon name="terminal" size={18} />
            </span>
            <h3>No simulated progress</h3>
            <p>
              Stages appear after the corresponding API request resolves. The UI does not invent
              GitHub retrieval, model execution, or approval events.
            </p>
          </section>
        </aside>
      </div>

      <section className="surface session-log" aria-labelledby="session-log-title">
        <div className="section-heading">
          <div>
            <span className="eyebrow">Session memory</span>
            <h3 id="session-log-title">Investigation log</h3>
          </div>
          {runs.length ? <span className="scope-note">Newest first · clears on refresh</span> : null}
        </div>

        {runs.length === 0 ? (
          <EmptyState
            icon="history"
            title="No completed requests this session"
            description="Completed triage runs appear here with their actual source, duplicate signals, and approval state."
          />
        ) : (
          <ul className="session-log__list">
            {runs.map((run) => (
              <li key={run.id}>
                <button type="button" className="session-log__item" onClick={() => onOpenRun(run, 'activity')}>
                  <span className="session-log__time">{formatClock(run.completedAt)}</span>
                  <span className="session-log__main">
                    <span className="session-log__topline">
                      <span className="issue-number">#{run.issueNumber}</span>
                      <strong>{run.issueTitle}</strong>
                    </span>
                    <span className="session-log__meta">
                      <SeverityBadge severity={run.result.severity} size="compact" />
                      <SourceBadge
                        fallbackUsed={run.fallbackUsed}
                        source={run.result?.ai_source}
                        model={run.result?.model}
                        compact
                      />
                      <span>{pluralize(run.result.duplicate_candidates.length, 'duplicate')}</span>
                      <span>{formatDuration(run.durationMs)}</span>
                    </span>
                  </span>
                  <span className={`approval-state approval-state--${run.approval.status}`}>
                    {approvalLabel(run)}
                  </span>
                  <Icon name="chevron-right" size={16} />
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
