import { useMemo, useState } from 'react';
import { computeQueueStats, formatRelativeTime, pluralize } from '../lib/dashboard';
import { EmptyState, Icon, StatusDot } from './ui';

function matchesSearch(issue, query) {
  if (!query) return true;
  const haystack = [
    issue.number,
    issue.title,
    issue.user,
    ...(Array.isArray(issue.labels) ? issue.labels : []),
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
  return haystack.includes(query);
}

export default function IssueQueue({
  issues,
  queue,
  selectedIssueNumber,
  investigationRunning,
  warmingUp = false,
  onSelectIssue,
  onInvestigateManual,
  onRefresh,
  refreshing,
}) {
  const [search, setSearch] = useState('');
  const [labelFilter, setLabelFilter] = useState('all');
  const [manualIssue, setManualIssue] = useState('');
  const [manualError, setManualError] = useState('');

  const stats = useMemo(() => computeQueueStats(issues), [issues]);
  const labelFilters = useMemo(() => stats.labels.slice(0, 12), [stats.labels]);
  const normalizedSearch = search.trim().toLowerCase();

  const filteredIssues = useMemo(() => {
    return issues.filter((issue) => {
      if (!matchesSearch(issue, normalizedSearch)) return false;
      const labels = Array.isArray(issue.labels) ? issue.labels.map((label) => label.toLowerCase()) : [];
      if (labelFilter === 'unlabeled') return labels.length === 0;
      if (labelFilter !== 'all') return labels.includes(labelFilter.toLowerCase());
      return true;
    });
  }, [issues, normalizedSearch, labelFilter]);

  const filtersActive = normalizedSearch || labelFilter !== 'all';
  const isDemo = queue.status === 'demo';
  const isLoading = queue.status === 'loading';

  function handleManualSubmit(event) {
    event.preventDefault();
    const number = Number(manualIssue);
    if (!Number.isInteger(number) || number <= 0) {
      setManualError('Enter a positive issue number.');
      return;
    }
    setManualError('');
    setManualIssue('');
    onInvestigateManual(number);
  }

  function clearFilters() {
    setSearch('');
    setLabelFilter('all');
  }

  return (
    <div className="queue-view">
      <div className="view-intro">
        <div>
          <span className="eyebrow">Repository feed</span>
          <h2>Open issues, ready for investigation.</h2>
          <p>
            Fetched from <code>/api/issues</code>. The current contract returns open issues only;
            closed issue counts are not exposed by the backend.
          </p>
        </div>
        <div className="view-intro__meta">
          <span className="scope-pill">
            <StatusDot tone={isDemo ? 'warning' : 'success'} />
            {isLoading ? 'Syncing' : isDemo ? 'Demo fallback' : 'Live open queue'}
          </span>
          <span className="scope-note">
            {isLoading ? 'Fetching issues…' : pluralize(stats.total, 'issue')} loaded
          </span>
        </div>
      </div>

      {warmingUp ? (
        <div className="inline-alert inline-alert--note" role="status" data-testid="backend-warmup-notice">
          <Icon name="clock" size={17} />
          <div>
            <strong>Backend is waking up on Render...</strong>
            <span> Waiting for the initial `/api/issues` response.</span>
          </div>
          <button type="button" className="button button--secondary button--sm" onClick={onRefresh}>
            <Icon name="refresh" size={14} />
            Retry
          </button>
        </div>
      ) : null}

      {isDemo ? (
        <div className="inline-alert inline-alert--warning" role="status">
          <Icon name="alert" size={17} />
          <div>
            <strong>Live GitHub issue fetch failed.</strong>
            <span>
              {' '}
              TriagePilot is showing labelled demo issues so the workflow remains explorable.
              {queue.error ? ` ${queue.error}` : ''}
            </span>
          </div>
          <button type="button" className="button button--secondary button--sm" onClick={onRefresh} disabled={refreshing}>
            <Icon name="refresh" size={14} />
            Retry live fetch
          </button>
        </div>
      ) : null}

      {queue.status === 'error' ? (
        <div className="inline-alert inline-alert--error" role="status">
          <Icon name="alert" size={17} />
          <div>
            <strong>Issue feed unavailable.</strong>
            <span> {queue.error || 'The repository could not be loaded.'}</span>
          </div>
          <button type="button" className="button button--secondary button--sm" onClick={onRefresh} disabled={refreshing}>
            <Icon name="refresh" size={14} />
            Retry
          </button>
        </div>
      ) : queue.syncError ? (
        <div className="inline-alert inline-alert--warning" role="status">
          <Icon name="alert" size={17} />
          <div>
            <strong>Queue refresh failed.</strong>
            <span> Showing the last successfully loaded issues. {queue.syncError}</span>
          </div>
          <button type="button" className="button button--secondary button--sm" onClick={onRefresh} disabled={refreshing}>
            <Icon name="refresh" size={14} />
            Retry
          </button>
        </div>
      ) : null}

      <section className="surface queue-surface" aria-label="Issue queue">
        <div className="queue-toolbar">
          <label className="search-field">
            <Icon name="search" size={17} />
            <span className="sr-only">Search issues</span>
            <input
              type="search"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Search number, title, author, or label"
            />
            {search ? (
              <button
                type="button"
                className="icon-button icon-button--tiny"
                onClick={() => setSearch('')}
                aria-label="Clear search"
              >
                <Icon name="x" size={14} />
              </button>
            ) : null}
          </label>

          <form className="manual-issue" onSubmit={handleManualSubmit} noValidate>
            <label className="manual-issue__label" htmlFor="manual-issue-number">
              Investigate #
            </label>
            <input
              id="manual-issue-number"
              type="number"
              min="1"
              step="1"
              inputMode="numeric"
              value={manualIssue}
              onChange={(event) => {
                setManualIssue(event.target.value);
                if (manualError) setManualError('');
              }}
              placeholder="42"
              aria-describedby={manualError ? 'manual-issue-error' : undefined}
              aria-invalid={Boolean(manualError)}
            />
            <button type="submit" className="button button--secondary button--sm" disabled={investigationRunning}>
              Open
            </button>
          </form>
        </div>
        {manualError ? (
          <p className="field-error" id="manual-issue-error" role="alert">
            {manualError}
          </p>
        ) : null}

        <div className="queue-filters">
          <button
            type="button"
            className={`filter-chip ${labelFilter === 'all' ? 'filter-chip--active' : ''}`}
            onClick={() => setLabelFilter('all')}
          >
            All
            <span>{stats.total}</span>
          </button>
          {stats.unlabeled > 0 ? (
            <button
              type="button"
              className={`filter-chip ${labelFilter === 'unlabeled' ? 'filter-chip--active' : ''}`}
              onClick={() => setLabelFilter('unlabeled')}
            >
              Unlabeled
              <span>{stats.unlabeled}</span>
            </button>
          ) : null}
          {labelFilters.map((label) => (
            <button
              type="button"
              key={label.name}
              className={`filter-chip ${
                labelFilter.toLowerCase() === label.name.toLowerCase() ? 'filter-chip--active' : ''
              }`}
              onClick={() => setLabelFilter(label.name)}
            >
              {label.name}
              <span>{label.count}</span>
            </button>
          ))}
          {filtersActive ? (
            <button type="button" className="filter-chip filter-chip--clear" onClick={clearFilters}>
              <Icon name="x" size={12} />
              Clear
            </button>
          ) : null}
        </div>

        <div className="queue-results-heading">
          <span className="micro-label">
            {isLoading
              ? 'Loading issues'
              : `${filteredIssues.length} of ${stats.total} issue${stats.total === 1 ? '' : 's'}`}
          </span>
          <span className="scope-note">Open state · latest page from GitHub</span>
        </div>

        {isLoading ? (
          <div className="queue-list" aria-label="Loading issues">
            {[0, 1, 2, 3, 4, 5].map((row) => (
              <div className="queue-item queue-item--skeleton" key={row}>
                <div className="queue-item__main">
                  <span className="skeleton skeleton--line skeleton--issue-title" />
                  <span className="skeleton skeleton--line skeleton--issue-meta" />
                </div>
              </div>
            ))}
          </div>
        ) : filteredIssues.length === 0 ? (
          <EmptyState
            icon="search"
            title={stats.total === 0 ? 'No open issues returned' : 'No issues match these filters'}
            description={
              stats.total === 0
                ? 'The repository feed is empty or the configured repository has no open issues.'
                : 'Try a different search term or clear the active label filter.'
            }
            action={
              stats.total === 0 ? (
                <button type="button" className="button button--secondary button--sm" onClick={onRefresh} disabled={refreshing}>
                  <Icon name="refresh" size={14} />
                  Refresh feed
                </button>
              ) : (
                <button type="button" className="button button--secondary button--sm" onClick={clearFilters}>
                  Clear filters
                </button>
              )
            }
          />
        ) : (
          <ul className="queue-list">
            {filteredIssues.map((issue) => {
              const selected = issue.number === selectedIssueNumber;
              return (
                <li className={`queue-item ${selected ? 'queue-item--selected' : ''}`} key={issue.number}>
                  <button
                    type="button"
                    className="queue-item__main"
                    onClick={() => onSelectIssue(issue)}
                    disabled={investigationRunning}
                    title={investigationRunning ? 'Wait for the active investigation to finish' : `Investigate issue #${issue.number}`}
                    data-issue-number={issue.number}
                  >
                    <span className="queue-item__row">
                      <span className="issue-number">#{issue.number}</span>
                      <span className={`issue-state ${issue.isDemo ? 'issue-state--demo' : ''}`}>
                        <StatusDot tone={issue.isDemo ? 'warning' : 'success'} />
                        {issue.isDemo ? 'Demo' : 'Open'}
                      </span>
                      <span className="queue-item__title">{issue.title}</span>
                    </span>
                    <span className="queue-item__meta">
                      <span>
                        <Icon name="user" size={13} />
                        {issue.user || 'unknown'}
                      </span>
                      {issue.created_at ? (
                        <span>
                          <Icon name="clock" size={13} />
                          {formatRelativeTime(issue.created_at)}
                        </span>
                      ) : (
                        <span className="muted-label">Sample metadata</span>
                      )}
                      {issue.labels?.length ? (
                        <span className="queue-item__labels">
                          {issue.labels.slice(0, 4).map((label) => (
                            <span key={label} className="mini-tag">
                              {label}
                            </span>
                          ))}
                          {issue.labels.length > 4 ? (
                            <span className="mini-tag mini-tag--muted">+{issue.labels.length - 4}</span>
                          ) : null}
                        </span>
                      ) : (
                        <span className="muted-label">Unlabeled</span>
                      )}
                    </span>
                  </button>

                  <span className="queue-item__tail">
                    {selected ? <span className="selected-marker">Selected</span> : null}
                    {issue.html_url ? (
                      <a
                        className="icon-button icon-button--tiny"
                        href={issue.html_url}
                        target="_blank"
                        rel="noreferrer"
                        aria-label={`Open issue #${issue.number} on GitHub`}
                        title="Open on GitHub"
                      >
                        <Icon name="external" size={15} />
                      </a>
                    ) : null}
                    <span className="queue-item__enter" aria-hidden="true">
                      <Icon name="chevron-right" size={16} />
                    </span>
                  </span>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}
