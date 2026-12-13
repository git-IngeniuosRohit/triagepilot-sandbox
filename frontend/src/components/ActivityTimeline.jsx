import {
  buildActivitySteps,
  formatClock,
  formatDuration,
  PLANNED_EXECUTION_STEPS,
} from '../lib/dashboard';
import { Icon } from './ui';

export default function ActivityTimeline({ investigation, run, compact = false }) {
  const steps = buildActivitySteps(investigation, run);
  const toolTrace = Array.isArray(run?.result?.tool_trace) ? run.result.tool_trace : [];
  const executionTrace = Array.isArray(run?.result?.execution_trace)
    ? run.result.execution_trace
    : [];
  const duplicateSearch =
    run?.result?.duplicate_search && typeof run.result.duplicate_search === 'object'
      ? run.result.duplicate_search
      : null;
  const selfCheck =
    run?.result?.self_check && typeof run.result.self_check === 'object'
      ? run.result.self_check
      : null;

  if (!steps.length) {
    if (compact) {
      return (
        <div className="timeline-empty timeline-empty--compact">
          <span className="timeline-empty__glyph">
            <Icon name="activity" size={18} />
          </span>
          <p>No active request. Dispatch an investigation to see real agent stages.</p>
        </div>
      );
    }

    return (
      <div className="activity-planned-wrap" data-testid="activity-planned-steps">
        <div className="timeline-empty timeline-empty--compact">
          <span className="timeline-empty__glyph">
            <Icon name="activity" size={18} />
          </span>
          <p>
            No active request. Below is the 6-step execution plan; steps transition only when
            real backend operations complete.
          </p>
        </div>
        <ol className="activity-timeline">
          {PLANNED_EXECUTION_STEPS.map((step, index) => (
            <li key={step.stepId} className="activity-step activity-step--pending">
              <div className="activity-step__rail" aria-hidden="true">
                <span className="activity-step__dot" />
                {index < PLANNED_EXECUTION_STEPS.length - 1 ? (
                  <span className="activity-step__line" />
                ) : null}
              </div>
              <div className="activity-step__body">
                <div className="activity-step__heading">
                  <span className="activity-step__label">{step.title}</span>
                  <span className="activity-step__tool">{step.toolName}</span>
                </div>
                <p className="activity-step__detail">{step.purpose}</p>
              </div>
            </li>
          ))}
        </ol>
      </div>
    );
  }

  return (
    <div className="activity-timeline-wrap">
      {!compact && duplicateSearch && duplicateSearch.status !== 'completed' ? (
        <div
          className="callout callout--warning"
          role="status"
          data-testid="activity-duplicate-warning"
        >
          <Icon name="alert" size={16} />
          <div>
            <strong>
              {duplicateSearch.status === 'unavailable'
                ? 'Duplicate search unavailable.'
                : 'Duplicate search partially completed.'}
            </strong>{' '}
            <span>{duplicateSearch.message}</span>
          </div>
        </div>
      ) : null}

      <ol className={`activity-timeline ${compact ? 'activity-timeline--compact' : ''}`}>
        {steps.map((step, index) => {
          const isLast = index === steps.length - 1;
          return (
            <li key={step.key} className={`activity-step activity-step--${step.state}`}>
              <div className="activity-step__rail" aria-hidden="true">
                <span className="activity-step__dot">
                  {step.state === 'done' ? <Icon name="check" size={10} strokeWidth={2.6} /> : null}
                  {step.state === 'error' || step.state === 'warning' ? (
                    <Icon name="alert" size={10} strokeWidth={2.4} />
                  ) : null}
                </span>
                {!isLast ? <span className="activity-step__line" /> : null}
              </div>
              <div className="activity-step__body">
                <div className="activity-step__heading">
                  <span className="activity-step__label">{step.label}</span>
                  <div className="activity-step__timing">
                    {!compact && step.toolName ? (
                      <span className="activity-step__tool">{step.toolName}</span>
                    ) : null}
                    {!compact && typeof step.durationMs === 'number' ? (
                      <span className="activity-step__duration">
                        {formatDuration(step.durationMs)}
                      </span>
                    ) : null}
                    {step.at ? (
                      <time className="activity-step__time" dateTime={step.at}>
                        {formatClock(step.at)}
                      </time>
                    ) : step.state === 'active' ? (
                      <span className="activity-step__live">in flight</span>
                    ) : null}
                  </div>
                </div>
                {!compact && step.reason ? (
                  <p className="activity-step__reason">{step.reason}</p>
                ) : null}
                <p className="activity-step__detail">{step.detail}</p>
                {!compact && step.errorCategory ? (
                  <p className="activity-step__category">
                    Error category: <code>{step.errorCategory}</code>
                  </p>
                ) : null}
              </div>
            </li>
          );
        })}
      </ol>

      {!compact && executionTrace.length === 0 && toolTrace.length > 0 ? (
        <div className="tool-trace-panel" data-testid="tool-trace">
          <div className="tool-trace-panel__header">
            <span className="eyebrow">Executed backend tools</span>
            <span className="panel-count">{toolTrace.length} calls</span>
          </div>
          <ul className="tool-trace-list">
            {toolTrace.map((entry, idx) => (
              <li key={`${entry.tool}-${idx}`} className={`tool-trace-item tool-trace-item--${entry.status || 'ok'}`}>
                <div className="tool-trace-item__top">
                  <code>{entry.tool}</code>
                  <span className={`tool-trace-status tool-trace-status--${entry.status || 'ok'}`}>
                    {entry.status || 'ok'}
                  </span>
                </div>
                <p className="tool-trace-item__purpose">{entry.purpose}</p>
                {entry.detail ? <p className="tool-trace-item__detail">{entry.detail}</p> : null}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {!compact && executionTrace.length > 0 ? (
        <div className="tool-trace-panel" data-testid="tool-trace">
          <div className="tool-trace-panel__header">
            <span className="eyebrow">Execution trace</span>
            <span className="panel-count">{executionTrace.length} events</span>
          </div>
          <ul className="tool-trace-list">
            {executionTrace.map((event, idx) => (
              <li
                key={`${event.step_id || 'event'}-${idx}`}
                className={`tool-trace-item tool-trace-item--${
                  event.status === 'failed'
                    ? 'failed'
                    : event.status === 'partial'
                      ? 'degraded'
                      : 'ok'
                }`}
              >
                <div className="tool-trace-item__top">
                  <span>
                    <code>{event.step_id}</code> · <strong>{event.tool_name}</strong>
                  </span>
                  <span
                    className={`tool-trace-status tool-trace-status--${
                      event.status === 'failed'
                        ? 'failed'
                        : event.status === 'partial'
                          ? 'degraded'
                          : 'ok'
                    }`}
                  >
                    {event.status} · {formatDuration(event.duration_ms)}
                  </span>
                </div>
                <p className="tool-trace-item__purpose">{event.reason}</p>
                <p className="tool-trace-item__detail">{event.safe_result_summary}</p>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {!compact && selfCheck ? (
        <div className="self-check-summary" data-testid="activity-self-check">
          <div className="tool-trace-panel__header">
            <span className="eyebrow">Deterministic self-check</span>
            <span className={`tool-trace-status tool-trace-status--${selfCheck.passed ? 'ok' : 'degraded'}`}>
              {selfCheck.passed ? 'Clean' : 'Adjusted'}
            </span>
          </div>
          {Array.isArray(selfCheck.notes) && selfCheck.notes.length > 0 ? (
            <ul className="self-check-notes">
              {selfCheck.notes.map((note, idx) => (
                <li key={idx}>{note}</li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
