import { useMemo, useState } from 'react';
import {
  approvalLabel,
  computeSessionStats,
  formatDateTime,
  formatDuration,
  pluralize,
} from '../lib/dashboard';
import { EmptyState, Icon, SeverityBadge, SourceBadge, StatusDot } from './ui';

const FILTERS = [
  { id: 'all', label: 'All runs' },
  { id: 'pending', label: 'Awaiting review' },
  { id: 'applied', label: 'Applied' },
  { id: 'fallback', label: 'Fallbacks' },
];

function matchesFilter(run, filter) {
  if (filter === 'pending') return run.approval.status !== 'applied';
  if (filter === 'applied') return run.approval.status === 'applied';
  if (filter === 'fallback') return run.fallbackUsed;
  return true;
}

export default function RunHistory({
  runs,
  onOpenRun,
  onNavigate,
  onRunTriage,
  onClearHistory,
  canRun,
}) {
  const [filter, setFilter] = useState('all');
  const stats = useMemo(() => computeSessionStats(runs), [runs]);
  const filteredRuns = useMemo(
    () => runs.filter((run) => matchesFilter(run, filter)),
    [runs, filter],
  );

  return (
    <div className="history-view">
      <div className="view-intro">
        <div>
          <span className="eyebrow">Session analytics</span>
          <h2>Every completed run, computed from real results.</h2>
          <p>
            Completed runs are persisted in browser local storage across reloads and can be
            cleared at any time.
          </p>
        </div>
        <span className="scope-pill scope-pill--session">
          <Icon name="clock" size={14} />
          Saved in browser storage
        </span>
      </div>

      <section className="metric-rail" aria-label="Session run analytics">
        <div className="metric">
          <span className="metric__label">Completed runs</span>
          <span className="metric__value">{stats.total}</span>
          <span className="metric__detail">Triaged this session</span>
        </div>
        <div className="metric">
          <span className="metric__label">Gemini results</span>
          <span className="metric__value">{stats.gemini}</span>
          <span className="metric__detail">{stats.fallback} deterministic fallback</span>
        </div>
        <div className="metric">
          <span className="metric__label">Applied to GitHub</span>
          <span className="metric__value">{stats.applied}</span>
          <span className="metric__detail">
            {stats.pendingApprovals === 0 ? 'No writes pending' : `${stats.pendingApprovals} awaiting review`}
          </span>
        </div>
        <div className="metric">
          <span className="metric__label">Duplicate candidates</span>
          <span className="metric__value">{stats.duplicateCandidates}</span>
          <span className="metric__detail">Advisory signals surfaced</span>
        </div>
      </section>

      <section className="surface history-surface" aria-labelledby="history-title">
        <div className="history-toolbar">
          <div>
            <span className="eyebrow">Run ledger</span>
            <h3 id="history-title">Completed triage runs</h3>
          </div>
          <div className="filter-row" role="group" aria-label="Filter run history">
            {FILTERS.map((item) => (
              <button
                type="button"
                key={item.id}
                className={`filter-chip ${filter === item.id ? 'filter-chip--active' : ''}`}
                onClick={() => setFilter(item.id)}
              >
                {item.label}
                <span>
                  {item.id === 'all'
                    ? runs.length
                    : runs.filter((run) => matchesFilter(run, item.id)).length}
                </span>
              </button>
            ))}
            {runs.length > 0 && typeof onClearHistory === 'function' ? (
              <button
                type="button"
                className="filter-chip filter-chip--clear"
                onClick={onClearHistory}
                data-action="clear-history"
              >
                <Icon name="x" size={12} />
                Clear history
              </button>
            ) : null}
          </div>
        </div>

        {runs.length === 0 ? (
          <EmptyState
            icon="history"
            title="No saved runs yet"
            description="Run an AI triage investigation to populate history. Completed results are saved in your browser's local storage."
            action={
              <button
                type="button"
                className="button button--primary button--sm"
                onClick={onRunTriage}
                disabled={!canRun}
                title={!canRun ? 'Select an issue in the queue first' : undefined}
              >
                <Icon name="sparkles" size={14} />
                {canRun ? 'Run triage on selected issue' : 'Select an issue first'}
              </button>
            }
          />
        ) : filteredRuns.length === 0 ? (
          <EmptyState
            icon="search"
            title="No runs match this filter"
            description="Switch back to all runs to see the full session."
            action={
              <button type="button" className="button button--secondary button--sm" onClick={() => setFilter('all')}>
                Show all runs
              </button>
            }
          />
        ) : (
          <div className="history-table">
            <div className="history-table__head" aria-hidden="true">
              <span>Issue</span>
              <span>Severity</span>
              <span>Source</span>
              <span>Duplicates</span>
              <span>Approval</span>
              <span>Duration</span>
              <span>Completed</span>
              <span />
            </div>
            <ul className="history-list">
              {filteredRuns.map((run) => (
                <li className="history-row" key={run.id}>
                  <div className="history-row__issue">
                    <span className="issue-number">#{run.issueNumber}</span>
                    <div>
                      <strong>{run.issueTitle}</strong>
                      <span className="history-row__mobile-meta">
                        {formatDateTime(run.completedAt)} · {formatDuration(run.durationMs)}
                      </span>
                    </div>
                  </div>
                  <div className="history-row__cell">
                    <SeverityBadge severity={run.result.severity} size="compact" />
                  </div>
                  <div className="history-row__cell">
                    <SourceBadge
                      fallbackUsed={run.fallbackUsed}
                      source={run.result?.ai_source}
                      model={run.result?.model}
                      compact
                    />
                  </div>
                  <div className="history-row__cell history-row__numeric">
                    {run.result.duplicate_candidates.length}
                  </div>
                  <div className="history-row__cell">
                    <span className={`approval-state approval-state--${run.approval.status}`}>
                      <StatusDot
                        tone={
                          run.approval.status === 'applied'
                            ? 'success'
                            : run.approval.status === 'failed'
                              ? 'danger'
                              : 'warning'
                        }
                      />
                      {approvalLabel(run)}
                    </span>
                  </div>
                  <div className="history-row__cell history-row__muted">
                    {formatDuration(run.durationMs)}
                  </div>
                  <div className="history-row__cell history-row__muted">
                    {formatDateTime(run.completedAt)}
                  </div>
                  <div className="history-row__actions">
                    <button
                      type="button"
                      className="button button--ghost button--xs"
                      onClick={() => onOpenRun(run, 'workspace')}
                    >
                      Open
                    </button>
                    {run.approval.status !== 'applied' ? (
                      <button
                        type="button"
                        className="button button--secondary button--xs"
                        onClick={() => onOpenRun(run, 'approval')}
                      >
                        Review
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="button button--ghost button--xs"
                        onClick={() => onOpenRun(run, 'approval')}
                      >
                        Receipt
                      </button>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          </div>
        )}

        {runs.length > 0 ? (
          <div className="history-footer">
            <span>
              {pluralize(filteredRuns.length, 'run')} shown · {stats.gemini} Gemini ·{' '}
              {stats.fallback} fallback · {stats.approvalFailed} write failure
              {stats.approvalFailed === 1 ? '' : 's'}
            </span>
            <button type="button" className="text-link" onClick={() => onNavigate('activity')}>
              Open telemetry
              <Icon name="arrow-right" size={14} />
            </button>
          </div>
        ) : null}
      </section>
    </div>
  );
}
