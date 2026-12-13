export function Icon({ name, size = 18, className = '', strokeWidth = 1.8 }) {
  const common = {
    width: size,
    height: size,
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth,
    strokeLinecap: 'round',
    strokeLinejoin: 'round',
    className: `icon ${className}`.trim(),
    'aria-hidden': 'true',
    focusable: 'false',
  };

  switch (name) {
    case 'overview':
      return (
        <svg {...common}>
          <rect x="3.5" y="3.5" width="6.5" height="6.5" rx="1.5" />
          <rect x="14" y="3.5" width="6.5" height="6.5" rx="1.5" />
          <rect x="3.5" y="14" width="6.5" height="6.5" rx="1.5" />
          <rect x="14" y="14" width="6.5" height="6.5" rx="1.5" />
        </svg>
      );
    case 'queue':
      return (
        <svg {...common}>
          <path d="M4 6.5h16M4 12h16M4 17.5h10" />
          <circle cx="18.5" cy="17.5" r="1.7" fill="currentColor" stroke="none" />
        </svg>
      );
    case 'sparkles':
      return (
        <svg {...common}>
          <path d="M12 3.5l1.45 4.2L17.5 9.2l-4.05 1.5L12 15l-1.45-4.3L6.5 9.2l4.05-1.5L12 3.5Z" />
          <path d="M18.2 14.2l.65 1.9 1.85.7-1.85.7-.65 1.9-.65-1.9-1.85-.7 1.85-.7.65-1.9Z" />
          <path d="M5.2 14.7l.45 1.35 1.35.5-1.35.5-.45 1.35-.45-1.35-1.35-.5 1.35-.5.45-1.35Z" />
        </svg>
      );
    case 'activity':
      return (
        <svg {...common}>
          <path d="M3.5 12h4l2-5.5 4 11 2.2-5.5h4.8" />
        </svg>
      );
    case 'shield':
      return (
        <svg {...common}>
          <path d="M12 3.5l7 2.6v5.25c0 4.18-2.9 7.42-7 8.65-4.1-1.23-7-4.47-7-8.65V6.1l7-2.6Z" />
          <path d="M8.8 11.9l2.1 2.1 4.4-4.4" />
        </svg>
      );
    case 'history':
      return (
        <svg {...common}>
          <path d="M4.2 9.2A8.2 8.2 0 1 1 4 14" />
          <path d="M4.2 4.5v4.7h4.7" />
          <path d="M12 7.8v4.6l3.1 1.8" />
        </svg>
      );
    case 'refresh':
      return (
        <svg {...common}>
          <path d="M20 5.5v5h-5" />
          <path d="M19.1 10.5a7.5 7.5 0 1 0 .31 4.2" />
        </svg>
      );
    case 'search':
      return (
        <svg {...common}>
          <circle cx="10.8" cy="10.8" r="6.3" />
          <path d="M15.4 15.4L20.5 20.5" />
        </svg>
      );
    case 'arrow-right':
      return (
        <svg {...common}>
          <path d="M4.5 12h15" />
          <path d="M14 6.5l5.5 5.5-5.5 5.5" />
        </svg>
      );
    case 'arrow-up-right':
      return (
        <svg {...common}>
          <path d="M7 17L17 7" />
          <path d="M8 7h9v9" />
        </svg>
      );
    case 'chevron-right':
      return (
        <svg {...common}>
          <path d="M9 5.5l6.5 6.5L9 18.5" />
        </svg>
      );
    case 'check':
      return (
        <svg {...common}>
          <path d="M4.5 12.5l4.6 4.6L19.5 6.8" />
        </svg>
      );
    case 'alert':
      return (
        <svg {...common}>
          <path d="M12 3.8l8.5 15.2h-17L12 3.8Z" />
          <path d="M12 9v4.3" />
          <circle cx="12" cy="16.6" r=".8" fill="currentColor" stroke="none" />
        </svg>
      );
    case 'x':
      return (
        <svg {...common}>
          <path d="M6 6l12 12M18 6L6 18" />
        </svg>
      );
    case 'external':
      return (
        <svg {...common}>
          <path d="M13 5h6v6" />
          <path d="M19 5l-8 8" />
          <path d="M18 13.5V19a1 1 0 0 1-1 1H5.5a1 1 0 0 1-1-1V7.5a1 1 0 0 1 1-1H11" />
        </svg>
      );
    case 'user':
      return (
        <svg {...common}>
          <circle cx="12" cy="8.1" r="3.4" />
          <path d="M5.2 20c.7-3.5 3.4-5.3 6.8-5.3s6.1 1.8 6.8 5.3" />
        </svg>
      );
    case 'branch':
      return (
        <svg {...common}>
          <circle cx="6.5" cy="5.5" r="2" />
          <circle cx="6.5" cy="18.5" r="2" />
          <circle cx="17.5" cy="8" r="2" />
          <path d="M6.5 7.5v9" />
          <path d="M8.5 5.8h4.2a2.8 2.8 0 0 1 2.8 2.8v.7" />
          <path d="M17.5 10v2.4a3 3 0 0 1-3 3h-6" />
        </svg>
      );
    case 'tag':
      return (
        <svg {...common}>
          <path d="M4 5.5v5.2c0 .53.21 1.04.59 1.41l7.3 7.3a2 2 0 0 0 2.82 0l4.8-4.8a2 2 0 0 0 0-2.82l-7.3-7.3A2 2 0 0 0 10.8 4H5.5A1.5 1.5 0 0 0 4 5.5Z" />
          <circle cx="8.2" cy="8.2" r="1.1" fill="currentColor" stroke="none" />
        </svg>
      );
    case 'clock':
      return (
        <svg {...common}>
          <circle cx="12" cy="12" r="8.4" />
          <path d="M12 7.6v4.6l3.2 1.8" />
        </svg>
      );
    case 'bolt':
      return (
        <svg {...common}>
          <path d="M13.2 2.8L4.8 13.4h5.6L10.8 21.2l8.4-10.6h-5.6l-.4-7.8Z" />
        </svg>
      );
    case 'menu':
      return (
        <svg {...common}>
          <path d="M4 7h16M4 12h16M4 17h16" />
        </svg>
      );
    case 'terminal':
      return (
        <svg {...common}>
          <rect x="3.2" y="4.2" width="17.6" height="15.6" rx="2.2" />
          <path d="M7.2 9.2l2.8 2.8-2.8 2.8" />
          <path d="M12.5 15h4.2" />
        </svg>
      );
    case 'message':
      return (
        <svg {...common}>
          <path d="M20 11.2c0 4-3.58 7.2-8 7.2a9 9 0 0 1-2.7-.4L5.1 19.8l1-3.2A6.9 6.9 0 0 1 4 11.2C4 7.2 7.58 4 12 4s8 3.2 8 7.2Z" />
          <path d="M8.3 11.2h.01M12 11.2h.01M15.7 11.2h.01" strokeWidth="2.4" />
        </svg>
      );
    case 'lock':
      return (
        <svg {...common}>
          <rect x="5.2" y="10.3" width="13.6" height="9.7" rx="2" />
          <path d="M8.2 10.3V7.8a3.8 3.8 0 0 1 7.6 0v2.5" />
          <circle cx="12" cy="15" r="1" fill="currentColor" stroke="none" />
        </svg>
      );
    case 'bot':
      return (
        <svg {...common}>
          <rect x="4.2" y="7.4" width="15.6" height="11.4" rx="3" />
          <path d="M12 4v3.4M9.5 18.8v1.4M14.5 18.8v1.4" />
          <circle cx="9" cy="12.6" r="1" fill="currentColor" stroke="none" />
          <circle cx="15" cy="12.6" r="1" fill="currentColor" stroke="none" />
          <path d="M9.4 15.5c1.5 1 3.7 1 5.2 0" />
        </svg>
      );
    case 'filter':
      return (
        <svg {...common}>
          <path d="M3.5 5h17l-6.6 7.8v5.5L10 21v-8.2L3.5 5Z" />
        </svg>
      );
    case 'github':
      return (
        <svg
          width={size}
          height={size}
          viewBox="0 0 24 24"
          fill="currentColor"
          className={`icon ${className}`.trim()}
          aria-hidden="true"
          focusable="false"
        >
          <path d="M12 .7C5.7.7.6 5.8.6 12.1c0 5 3.3 9.3 7.8 10.8.6.1.8-.2.8-.5v-2c-3.2.7-3.9-1.4-3.9-1.4-.5-1.3-1.3-1.7-1.3-1.7-1-.7.1-.7.1-.7 1.1.1 1.7 1.2 1.7 1.2 1 1.8 2.7 1.3 3.4 1 .1-.7.4-1.3.7-1.6-2.6-.3-5.3-1.3-5.3-5.7 0-1.3.5-2.3 1.2-3.1-.1-.3-.5-1.5.1-3 0 0 1-.3 3.2 1.2a11 11 0 0 1 5.8 0c2.2-1.5 3.2-1.2 3.2-1.2.6 1.5.2 2.7.1 3 .7.8 1.2 1.8 1.2 3.1 0 4.4-2.7 5.4-5.3 5.7.4.4.8 1.1.8 2.2v3.2c0 .3.2.6.8.5a11.4 11.4 0 0 0 7.8-10.8C23.4 5.8 18.3.7 12 .7Z" />
        </svg>
      );
    default:
      return null;
  }
}

export function SeverityBadge({ severity, size = 'default' }) {
  const value = typeof severity === 'string' ? severity.toLowerCase() : 'unknown';
  return (
    <span className={`severity-badge severity--${value} severity-badge--${size}`}>
      <span className="severity-badge__dot" aria-hidden="true" />
      {value === 'unknown' ? 'Unclassified' : value}
    </span>
  );
}

export function SourceBadge({
  fallbackUsed,
  source,
  model,
  compact = false,
}) {
  const kind =
    fallbackUsed || source === 'fallback'
      ? 'fallback'
      : source === 'backup'
        ? 'backup'
        : 'primary';
  const label =
    kind === 'fallback'
      ? 'Rule fallback'
      : kind === 'backup'
        ? 'Gemini Backup'
        : 'Gemini Primary';
  const title =
    kind === 'fallback'
      ? 'Deterministic rule-based triage produced this result. No AI content was returned.'
      : `${label}${model ? ` · ${model}` : ''} returned the structured triage result.`;

  return (
    <span
      className={`source-badge source-badge--${kind} ${
        compact ? 'source-badge--compact' : ''
      }`}
      title={title}
    >
      <Icon name={kind === 'fallback' ? 'terminal' : 'sparkles'} size={compact ? 13 : 14} />
      {label}
    </span>
  );
}

export function StatusDot({ tone = 'neutral', pulse = false }) {
  return (
    <span
      className={`status-dot status-dot--${tone} ${pulse ? 'status-dot--pulse' : ''}`}
      aria-hidden="true"
    />
  );
}

export function EmptyState({ icon = 'sparkles', title, description, action }) {
  return (
    <div className="empty-state">
      <span className="empty-state__icon">
        <Icon name={icon} size={24} />
      </span>
      <h3>{title}</h3>
      {description ? <p>{description}</p> : null}
      {action ? <div className="empty-state__action">{action}</div> : null}
    </div>
  );
}

export function AgentOrb({ state = 'idle', size = 'md', className = '' }) {
  return (
    <div
      className={`agent-orb agent-orb--${state} agent-orb--${size} ${className}`.trim()}
      aria-hidden="true"
    >
      <span className="agent-orb__halo" />
      <span className="agent-orb__ring agent-orb__ring--outer">
        <span className="agent-orb__node agent-orb__node--one" />
        <span className="agent-orb__node agent-orb__node--two" />
      </span>
      <span className="agent-orb__ring agent-orb__ring--inner" />
      <span className="agent-orb__panel agent-orb__panel--top" />
      <span className="agent-orb__panel agent-orb__panel--bottom" />
      <span className="agent-orb__core">
        <Icon name="sparkles" size={size === 'hero' ? 34 : size === 'lg' ? 26 : 20} />
      </span>
      <span className="agent-orb__scan" />
    </div>
  );
}

export function InlineSpinner({ label = 'Loading' }) {
  return <span className="inline-spinner" role="status" aria-label={label} />;
}
