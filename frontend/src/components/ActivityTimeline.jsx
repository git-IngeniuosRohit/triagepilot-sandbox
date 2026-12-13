import { buildActivitySteps, formatClock } from '../lib/dashboard';
import { Icon } from './ui';

export default function ActivityTimeline({ investigation, run, compact = false }) {
  const steps = buildActivitySteps(investigation, run);
  const toolTrace = Array.isArray(run?.result?.tool_trace) ? run.result.tool_trace : [];
  const selfCheck = run?.result?.self_check && typeof run.result.self_check === 'object'
    ? run.result.self_check
    : null;

  if (!steps.length) {
    return (
      <div className={`timeline-empty ${compact ? 'timeline-empty--compact' : ''}`}>
        <span className="timeline-empty__glyph">
          <Icon name="activity" size={18} />
        </span>
        <p>No active request. Dispatch an investigation to see real agent stages.</p>
      </div>
    );
  }

  return (
    <div className="activity-timeline-wrap">
      <ol className={`activity-timeline ${compact ? 'activity-timeline--compact' : ''}`}>
        {steps.map((step, index) => {
          const isLast = index === steps.length - 1;
          return (
            <li key={step.key} className={`activity-step activity-step--${step.state}`}>
              <div className="activity-step__rail" aria-hidden="true">
                <span className="activity-step__dot">
                  {step.state === 'done' ? <Icon name="check" size={10} strokeWidth={2.6} /> : null}
                  {step.state === 'error' ? <Icon name="alert" size={10} strokeWidth={2.4} /> : null}
                </span>
                {!isLast ? <span className="activity-step__line" /> : null}
              </div>
              <div className="activity-step__body">
                <div className="activity-step__heading">
                  <span className="activity-step__label">{step.label}</span>
                  {step.at ? (
                    <time className="activity-step__time" dateTime={step.at}>
                      {formatClock(step.at)}
                    </time>
                  ) : step.state === 'active' ? (
                    <span className="activity-step__live">in flight</span>
                  ) : null}
                </div>
                <p className="activity-step__detail">{step.detail}</p>
              </div>
            </li>
          );
        })}
      </ol>

      {!compact && toolTrace.length > 0 ? (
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
