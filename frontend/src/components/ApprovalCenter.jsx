import { useEffect, useState } from 'react';
import {
  approvalLabel,
  formatDateTime,
  pluralize,
} from '../lib/dashboard';
import { parseLabelsInput } from '../lib/triageResult';
import {
  EmptyState,
  Icon,
  SeverityBadge,
  SourceBadge,
  StatusDot,
} from './ui';

function issueUrlFor(repo, number) {
  if (!repo || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)) return null;
  return `https://github.com/${repo}/issues/${number}`;
}

function ActionPreview({ labels, reply, status, result }) {
  const applied = status === 'applied';
  const applying = status === 'applying';
  const appliedLabels = Array.isArray(result?.labels_applied) ? result.labels_applied : labels;
  const commentPosted = Boolean(result?.comment_posted);
  const hasComment = Boolean(reply.trim());

  return (
    <div className="execution-preview">
      <div className="execution-preview__header">
        <span className="eyebrow">Proposed write</span>
        <span className="execution-preview__status">
          <Icon name="lock" size={12} />
          GitHub mutation
        </span>
      </div>
      <ul className="execution-actions">
        <li className={labels.length ? 'execution-action execution-action--active' : 'execution-action'}>
          <span className="execution-action__icon">
            <Icon name="tag" size={14} />
          </span>
          <div>
            <strong>
              {labels.length
                ? `Add ${pluralize(labels.length, 'label')}`
                : 'No labels selected'}
            </strong>
            <span>{labels.length ? applied ? appliedLabels.join(', ') : labels.join(', ') : 'No label mutation will run.'}</span>
          </div>
          <span className="execution-action__state">
            {applied ? <Icon name="check" size={14} /> : applying && labels.length ? '…' : labels.length ? 'ready' : '—'}
          </span>
        </li>
        <li className={hasComment ? 'execution-action execution-action--active' : 'execution-action'}>
          <span className="execution-action__icon">
            <Icon name="message" size={14} />
          </span>
          <div>
            <strong>{hasComment ? 'Post 1 comment' : 'No comment selected'}</strong>
            <span>
              {hasComment
                ? applied && commentPosted
                  ? 'Comment posted successfully.'
                  : `${reply.trim().length.toLocaleString()} characters from the edited draft.`
                : 'No comment will be posted.'}
            </span>
          </div>
          <span className="execution-action__state">
            {applied && commentPosted ? <Icon name="check" size={14} /> : applying && hasComment ? '…' : hasComment ? 'ready' : '—'}
          </span>
        </li>
      </ul>
      <p className="scope-note">
        Labels are added by the backend. Existing repository labels are not removed.
      </p>
    </div>
  );
}

function ConfirmationArea({ run, labels, reply, onApprove }) {
  const [confirmed, setConfirmed] = useState(false);
  const status = run.approval.status;
  const applying = status === 'applying';
  const applied = status === 'applied';
  const hasActions = labels.length > 0 || reply.trim().length > 0;

  useEffect(() => {
    setConfirmed(false);
  }, [run.id, run.draft.labelsText, run.draft.replyDraft, status]);

  if (applied) {
    const result = run.approval.result || {};
    const appliedLabels = Array.isArray(result.labels_applied) ? result.labels_applied : [];
    return (
      <div className="banner success approval-receipt" role="status">
        <span className="approval-receipt__icon">
          <Icon name="check" size={20} />
        </span>
        <div>
          <strong>Changes applied to GitHub.</strong>
          <p>
            Issue #{run.issueNumber}
            {appliedLabels.length ? ` · ${pluralize(appliedLabels.length, 'label')} applied` : ''}
            {result.comment_posted ? ' · comment posted' : ' · no comment posted'}
          </p>
          {appliedLabels.length ? (
            <div className="label-list label-list--receipt">
              {appliedLabels.map((label) => (
                <span className="label-chip" key={label}>
                  {label}
                </span>
              ))}
            </div>
          ) : null}
          <div className="approval-receipt__meta">
            <span>Applied {formatDateTime(run.approval.appliedAt)}</span>
            {result.comment_url ? (
              <a href={result.comment_url} target="_blank" rel="noreferrer" className="text-link">
                View comment on GitHub
                <Icon name="external" size={13} />
              </a>
            ) : null}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className={`confirmation-area ${status === 'failed' ? 'confirmation-area--failed' : ''}`}>
      {status === 'failed' && run.approval.error ? (
        <div className="callout callout--danger" role="alert">
          <Icon name="alert" size={17} />
          <div>
            <strong>GitHub write failed.</strong>
            <p>{run.approval.error}</p>
            <p className="scope-note">
              The request may have partially succeeded before the error. Verify the issue on
              GitHub before retrying.
            </p>
          </div>
        </div>
      ) : null}

      <label className={`confirm-check ${!hasActions ? 'confirm-check--disabled' : ''}`}>
        <input
          type="checkbox"
          id="approval-confirm"
          checked={confirmed}
          onChange={(event) => setConfirmed(event.target.checked)}
          disabled={applying || !hasActions}
        />
        <span className="confirm-check__box" aria-hidden="true">
          <Icon name="check" size={12} strokeWidth={2.6} />
        </span>
        <span>
          I confirm these exact labels and reply should be written to GitHub issue #
          {run.issueNumber}.
        </span>
      </label>

      <button
        type="button"
        className="button button--primary button--full"
        onClick={onApprove}
        disabled={!confirmed || !hasActions || applying}
        data-action="confirm-apply"
      >
        {applying ? (
          <>
            <span className="button-spinner" aria-hidden="true" />
            Applying to GitHub…
          </>
        ) : (
          <>
            <Icon name="shield" size={16} />
            Confirm &amp; apply to GitHub
          </>
        )}
      </button>
      {!hasActions ? (
        <p className="scope-note scope-note--center">
          Select at least one label or a reply draft to enable approval.
        </p>
      ) : (
        <p className="scope-note scope-note--center">
          This action calls <code>/api/approve</code> once. Nothing is sent before you confirm.
        </p>
      )}
    </div>
  );
}

function AppliedProposal({ run, repo, onNavigate }) {
  const result = run.approval.result || {};
  const appliedLabels = Array.isArray(result.labels_applied) ? result.labels_applied : [];
  const issueUrl = issueUrlFor(repo, run.issueNumber);

  return (
    <div className="proposal-applied">
      <span className="proposal-applied__icon">
        <Icon name="shield" size={26} />
      </span>
      <span className="eyebrow">Receipt</span>
      <h3>This proposal was applied to issue #{run.issueNumber}.</h3>
      <p>{run.result.summary}</p>
      <dl className="receipt-list">
        <div>
          <dt>Labels applied</dt>
          <dd>{appliedLabels.length ? appliedLabels.join(', ') : 'None'}</dd>
        </div>
        <div>
          <dt>Comment</dt>
          <dd>
            {result.comment_posted ? (
              result.comment_url ? (
                <a href={result.comment_url} target="_blank" rel="noreferrer" className="text-link">
                  Posted · view on GitHub
                  <Icon name="external" size={13} />
                </a>
              ) : (
                'Posted'
              )
            ) : (
              'Not posted'
            )}
          </dd>
        </div>
        <div>
          <dt>Applied at</dt>
          <dd>{formatDateTime(run.approval.appliedAt)}</dd>
        </div>
      </dl>
      <div className="result-actions">
        {issueUrl ? (
          <a className="button button--secondary" href={issueUrl} target="_blank" rel="noreferrer">
            <Icon name="github" size={16} />
            Open issue on GitHub
            <Icon name="external" size={13} />
          </a>
        ) : null}
        <button type="button" className="button button--ghost" onClick={() => onNavigate('history')}>
          <Icon name="history" size={15} />
          Session history
        </button>
      </div>
    </div>
  );
}

export default function ApprovalCenter({
  runs,
  selectedRun,
  repo,
  onSelectRun,
  onEditDraft,
  onApprove,
  onNavigate,
}) {
  const hasRuns = runs.length > 0;
  const pendingRuns = runs.filter((run) => run.approval.status !== 'applied');
  const labels = selectedRun ? parseLabelsInput(selectedRun.draft.labelsText) : [];
  const reply = selectedRun ? selectedRun.draft.replyDraft : '';
  const editingDisabled = selectedRun
    ? ['applying', 'applied'].includes(selectedRun.approval.status)
    : true;

  return (
    <div className="approval-view">
      <div className="view-intro">
        <div>
          <span className="eyebrow">Human-in-the-loop</span>
          <h2>Review the write before it happens.</h2>
          <p>
            TriagePilot never posts or labels automatically. Confirm the exact payload and
            TriagePilot will report GitHub&apos;s real response.
          </p>
        </div>
        <span className="scope-pill">
          <StatusDot tone={pendingRuns.length ? 'warning' : 'success'} />
          {pendingRuns.length
            ? `${pluralize(pendingRuns.length, 'proposal')} awaiting review`
            : 'No pending writes'}
        </span>
      </div>

      {!hasRuns ? (
        <section className="surface workspace-empty">
          <EmptyState
            icon="shield"
            title="No triage proposal yet"
            description="Run an investigation in the Agent Workspace. Its suggested labels and reply will appear here for explicit approval."
            action={
              <button type="button" className="button button--primary" onClick={() => onNavigate('workspace')}>
                <Icon name="sparkles" size={16} />
                Open Agent Workspace
              </button>
            }
          />
        </section>
      ) : !selectedRun ? (
        <section className="surface workspace-empty">
          <EmptyState
            icon="check"
            title="Nothing waiting for approval"
            description="All session proposals have been applied. You can reopen a receipt from run history."
            action={
              <button type="button" className="button button--secondary" onClick={() => onNavigate('history')}>
                Open run history
              </button>
            }
          />
        </section>
      ) : (
        <div className="approval-layout">
          <section className="surface approval-editor" aria-labelledby="proposal-title">
            <div className="approval-editor__header">
              <div>
                <div className="proposal-context">
                  <span className="issue-number">#{selectedRun.issueNumber}</span>
                  <span className={`issue-state ${selectedRun.issueDemo ? 'issue-state--demo' : ''}`}>
                    <StatusDot tone={selectedRun.issueDemo ? 'warning' : 'success'} />
                    {selectedRun.issueDemo ? 'Demo' : 'Open'}
                  </span>
                  <SeverityBadge severity={selectedRun.result.severity} size="compact" />
                  <SourceBadge
                    fallbackUsed={selectedRun.fallbackUsed}
                    source={selectedRun.result?.ai_source}
                    model={selectedRun.result?.model}
                    compact
                  />
                </div>
                <h2 id="proposal-title">{selectedRun.issueTitle}</h2>
              </div>
              <span className={`approval-state approval-state--${selectedRun.approval.status}`}>
                {approvalLabel(selectedRun)}
              </span>
            </div>

            {selectedRun.approval.status === 'applied' ? (
              <AppliedProposal run={selectedRun} repo={repo} onNavigate={onNavigate} />
            ) : (
              <>
                <div className="proposal-summary">
                  <span className="eyebrow">Agent rationale</span>
                  <p>{selectedRun.result.summary}</p>
                  <div className="proposal-summary__meta">
                    <span>{pluralize(selectedRun.result.duplicate_candidates.length, 'duplicate')} surfaced</span>
                    <span>·</span>
                    <span>Proposal generated from issue #{selectedRun.issueNumber}</span>
                  </div>
                </div>

                {selectedRun.issueDemo ? (
                  <div className="inline-alert inline-alert--warning" role="status">
                    <Icon name="alert" size={16} />
                    <div>
                      <strong>This run began from the demo fallback queue.</strong>
                      <span>
                        {' '}
                        The triage and approval calls are still real. Confirming may write to
                        live GitHub issue #{selectedRun.issueNumber} if it exists in the configured
                        repository.
                      </span>
                    </div>
                  </div>
                ) : null}

                {selectedRun.result.duplicate_search?.status === 'unavailable' ? (
                  <div className="inline-alert inline-alert--warning">
                    <Icon name="alert" size={16} />
                    <div>
                      <strong>Duplicate search unavailable.</strong>
                      <span>
                        {' '}
                        {selectedRun.result.duplicate_search.message ||
                          'Duplicate checking could not be completed because GitHub was unavailable.'}
                      </span>
                    </div>
                  </div>
                ) : selectedRun.result.duplicate_candidates.length ? (
                  <div className="inline-alert inline-alert--note">
                    <Icon name="alert" size={16} />
                    <div>
                      <strong>Duplicate candidates need human judgment.</strong>
                      <span> They are not automatically marked or closed. Inspect them in the workspace.</span>
                    </div>
                    <button type="button" className="text-link" onClick={() => onNavigate('workspace')}>
                      Inspect
                    </button>
                  </div>
                ) : null}

                {selectedRun.result.self_check ||
                (Array.isArray(selectedRun.result.already_applied_labels) &&
                  selectedRun.result.already_applied_labels.length > 0) ? (
                  <div
                    className="inline-alert inline-alert--note"
                    data-testid="approval-self-check"
                  >
                    <Icon name="shield" size={16} />
                    <div>
                      <strong>Self-check verification.</strong>{' '}
                      <span>
                        {(selectedRun.result.self_check?.removed_existing_labels?.length ||
                          selectedRun.result.already_applied_labels?.length) > 0
                          ? `Filtered already-applied label(s): ${(
                              selectedRun.result.self_check?.removed_existing_labels ||
                              selectedRun.result.already_applied_labels
                            ).join(', ')}. Only net-new labels are queued below.`
                          : selectedRun.result.self_check?.notes?.[0] ||
                            'Proposed labels and duplicate candidates passed deterministic verification.'}
                        {selectedRun.result.self_check?.new_repo_labels?.length
                          ? ` New repository label(s) to create on apply: ${selectedRun.result.self_check.new_repo_labels.join(', ')}.`
                          : ''}
                      </span>
                    </div>
                  </div>
                ) : null}

                <div className="proposal-fields">
                  <section className="result-section" aria-labelledby="approval-labels-title">
                    <div className="result-section__heading">
                      <span className="eyebrow">Write payload · labels</span>
                      <h3 id="approval-labels-title">Labels to add</h3>
                    </div>
                    {labels.length ? (
                      <ul className="label-list" aria-label="Labels to apply">
                        {labels.map((label) => (
                          <li className="label-chip" key={label}>
                            {label}
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <span className="muted-label">No labels selected</span>
                    )}
                    <label className="field-label" htmlFor="approval-labels">
                      Edit final labels
                      <span>Comma separated. This exact list is sent to GitHub.</span>
                    </label>
                    <input
                      id="approval-labels"
                      type="text"
                      className="text-input"
                      value={selectedRun.draft.labelsText}
                      onChange={(event) =>
                        onEditDraft(selectedRun.id, { labelsText: event.target.value })
                      }
                      placeholder="bug, enhancement, needs-triage"
                      disabled={editingDisabled}
                    />
                  </section>

                  <section className="result-section" aria-labelledby="approval-reply-title">
                    <div className="result-section__heading">
                      <span className="eyebrow">Write payload · comment</span>
                      <h3 id="approval-reply-title">Reply to post</h3>
                    </div>
                    <textarea
                      id="approval-reply-draft"
                      className="text-area"
                      rows={7}
                      value={selectedRun.draft.replyDraft}
                      onChange={(event) =>
                        onEditDraft(selectedRun.id, { replyDraft: event.target.value })
                      }
                      placeholder="Leave empty to post no comment."
                      disabled={editingDisabled}
                    />
                  </section>
                </div>

                <ConfirmationArea
                  key={selectedRun.id}
                  run={selectedRun}
                  labels={labels}
                  reply={reply}
                  onApprove={() => onApprove(selectedRun.id)}
                />
              </>
            )}
          </section>

          <aside className="approval-sidebar" aria-label="Execution preview and review queue">
            <section className="surface execution-panel">
              <ActionPreview
                labels={labels}
                reply={reply}
                status={selectedRun.approval.status}
                result={selectedRun.approval.result}
              />
              <button
                type="button"
                className="text-link rail-link"
                onClick={() => onNavigate('workspace')}
              >
                Inspect agent evidence
                <Icon name="arrow-right" size={14} />
              </button>
            </section>

            <section className="surface review-queue" aria-labelledby="review-queue-title">
              <div className="section-heading section-heading--compact">
                <div>
                  <span className="eyebrow">Session</span>
                  <h3 id="review-queue-title">Proposal queue</h3>
                </div>
                <span className="panel-count">{runs.length}</span>
              </div>
              <ul className="proposal-queue">
                {runs.map((run) => (
                  <li key={run.id}>
                    <button
                      type="button"
                      className={`proposal-queue__item ${
                        run.id === selectedRun.id ? 'proposal-queue__item--active' : ''
                      }`}
                      onClick={() => onSelectRun(run)}
                      aria-current={run.id === selectedRun.id ? 'true' : undefined}
                    >
                      <span className="proposal-queue__main">
                        <span className="proposal-queue__topline">
                          <span className="issue-number">#{run.issueNumber}</span>
                          <span className="proposal-queue__title">{run.issueTitle}</span>
                        </span>
                        <span className="proposal-queue__meta">
                          <SeverityBadge severity={run.result.severity} size="compact" />
                          <span>{approvalLabel(run)}</span>
                        </span>
                      </span>
                      <Icon name="chevron-right" size={15} />
                    </button>
                  </li>
                ))}
              </ul>
            </section>

            <section className="surface rail-panel rail-note">
              <span className="rail-note__icon">
                <Icon name="shield" size={18} />
              </span>
              <h3>Approval is enforced</h3>
              <p>
                The backend rejects any approval payload without an explicit confirmation flag.
                TriagePilot only sets it after the checkbox above is confirmed.
              </p>
            </section>
          </aside>
        </div>
      )}
    </div>
  );
}
