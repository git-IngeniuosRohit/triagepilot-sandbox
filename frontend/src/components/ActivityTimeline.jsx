import { buildActivitySteps, formatClock } from '../lib/dashboard';
import { Icon } from './ui';

export default function ActivityTimeline({ investigation, run, compact = false }) {
  const steps = buildActivitySteps(investigation, run);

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
  );
}
