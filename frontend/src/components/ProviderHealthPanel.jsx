import {
  normalizeProviderHealth,
  providerStatusLabel,
  providerSummary,
  providerTone,
  runProviderInfo,
} from '../lib/providers';
import { Icon, StatusDot } from './ui';

function ProviderRow({ slot }) {
  const tone = providerTone(slot.status);
  return (
    <div className="provider-row" data-provider={slot.slot}>
      <span className="provider-row__mark">
        <StatusDot tone={tone} pulse={slot.status === 'active'} />
      </span>
      <div className="provider-row__body">
        <div className="provider-row__topline">
          <strong>{slot.label}</strong>
          <span className={`provider-status provider-status--${tone}`}>
            {providerStatusLabel(slot.status)}
          </span>
        </div>
        <p className="provider-row__model">
          {slot.configured ? slot.model || 'Model not reported' : 'No API key configured'}
          {slot.slot === 'backup' ? ' · independent project' : ''}
        </p>
        <p className="provider-row__message">{slot.message}</p>
      </div>
    </div>
  );
}

export default function ProviderHealthPanel({ health, run, compact = false }) {
  const gemini = normalizeProviderHealth(health);
  const summary = providerSummary(gemini);
  const lastRun = run ? runProviderInfo(run) : null;

  return (
    <section
      className={`surface rail-panel provider-panel ${
        compact ? 'provider-panel--compact' : ''
      }`}
      aria-labelledby="provider-health-title"
      data-testid="provider-health"
    >
      <div className="section-heading section-heading--compact">
        <div>
          <span className="eyebrow">AI routing</span>
          <h3 id="provider-health-title">Provider health</h3>
        </div>
        <span className={`provider-active provider-active--${summary.tone}`}>
          <StatusDot tone={summary.tone} pulse={summary.tone === 'accent'} />
          {summary.label}
        </span>
      </div>

      {gemini.notification ? (
        <div className={`provider-notice provider-notice--${gemini.notification.tone}`}>
          <Icon
            name={gemini.notification.tone === 'danger' ? 'alert' : 'shield'}
            size={15}
          />
          <div>
            <strong>{gemini.notification.title}</strong>
            <p>{gemini.notification.message}</p>
          </div>
        </div>
      ) : null}

      <div className="provider-list">
        <ProviderRow slot={gemini.primary} />
        <ProviderRow slot={gemini.backup} />
      </div>

      {lastRun ? (
        <div className={`provider-run provider-run--${lastRun.kind}`}>
          <span className="micro-label">This run</span>
          <strong>{lastRun.label}</strong>
          <span>{lastRun.model || (lastRun.kind === 'fallback' ? 'No AI content' : 'Model not reported')}</span>
        </div>
      ) : null}

      <p className="provider-policy">
        {gemini.quotaPolicy ||
          'Failover only uses a separately configured backup project. Quota resets are controlled by Google.'}
      </p>
    </section>
  );
}
