import { NAV_ITEMS } from '../lib/navigation';
import { providerSummary } from '../lib/providers';
import { Icon, StatusDot } from './ui';

function queueBadge(queueState, queueCount) {
  if (queueState === 'loading') return '…';
  if (queueState === 'error') return '!';
  return queueCount > 0 ? String(queueCount) : null;
}

export default function Sidebar({
  currentView,
  onNavigate,
  queueState,
  queueCount,
  pendingCount,
  hasDemo,
  agentState,
  repo,
  providerHealth,
  mobileOpen,
  onClose,
}) {
  const badge = queueBadge(queueState, queueCount);
  const provider = providerSummary(providerHealth);

  return (
    <aside className={`sidebar ${mobileOpen ? 'sidebar--open' : ''}`} aria-label="Primary navigation">
      <div className="sidebar__brand">
        <div className="brand-mark" aria-hidden="true">
          <svg viewBox="0 0 36 36" role="presentation">
            <defs>
              <linearGradient id="brandGradient" x1="5" y1="4" x2="31" y2="32">
                <stop offset="0" stopColor="#a7f3d0" />
                <stop offset="0.5" stopColor="#5eead4" />
                <stop offset="1" stopColor="#38bdf8" />
              </linearGradient>
            </defs>
            <circle cx="18" cy="18" r="16.2" fill="rgba(94,234,212,0.05)" stroke="rgba(94,234,212,0.3)" strokeWidth="1" />
            <path
              d="M18 4.5l2.75 8.75L29.5 16l-8.75 2.75L18 27.5l-2.75-8.75L6.5 16l8.75-2.75L18 4.5Z"
              fill="url(#brandGradient)"
            />
            <circle cx="18" cy="16" r="2.1" fill="#06110f" />
          </svg>
        </div>
        <div className="sidebar__brand-copy">
          <span className="sidebar__wordmark">TriagePilot</span>
          <span className="sidebar__overline">Agent control center</span>
        </div>
        <button
          type="button"
          className="icon-button sidebar__close"
          onClick={onClose}
          aria-label="Close navigation"
        >
          <Icon name="x" size={19} />
        </button>
      </div>

      <p className="sidebar__section-label">Operations</p>

      <nav className="sidebar__nav">
        {NAV_ITEMS.map((item) => {
          const isActive = item.id === currentView;
          const isQueue = item.id === 'queue';
          const isApproval = item.id === 'approval';
          return (
            <button
              type="button"
              key={item.id}
              data-view={item.id}
              className={`nav-item ${isActive ? 'nav-item--active' : ''}`}
              onClick={() => onNavigate(item.id)}
              aria-current={isActive ? 'page' : undefined}
            >
              <Icon name={item.icon} size={18} className="nav-item__icon" />
              <span className="nav-item__label">{item.label}</span>
              {isQueue && badge ? (
                <span className={`nav-item__badge ${queueState === 'error' ? 'nav-item__badge--warning' : ''}`}>
                  {badge}
                </span>
              ) : null}
              {isApproval && pendingCount > 0 ? (
                <span className="nav-item__badge nav-item__badge--accent">{pendingCount}</span>
              ) : null}
              {item.id === 'activity' && agentState.running ? (
                <span className="nav-item__live" title="Investigation in progress">
                  live
                </span>
              ) : null}
            </button>
          );
        })}
      </nav>

      <div className="sidebar__spacer" />

      <div className="sidebar__status">
        <div className="sidebar__status-heading">
          <span className="sidebar__section-label">Agent</span>
          <span className={`agent-state agent-state--${agentState.tone}`}>
            <StatusDot tone={agentState.tone} pulse={agentState.running} />
            {agentState.label}
          </span>
        </div>
        <p className="sidebar__status-copy">
          {agentState.detail}
        </p>
      </div>

      <div className="sidebar__repo">
        <span className="sidebar__repo-icon">
          <Icon name="github" size={15} />
        </span>
        <div className="sidebar__repo-copy">
          <span className="sidebar__repo-name">{repo || 'Repository not configured'}</span>
          <span className="sidebar__repo-meta">
            {hasDemo ? 'Demo fallback · live feed unavailable' : 'Open issue feed · approval gated'}
          </span>
        </div>
        <StatusDot tone={hasDemo ? 'warning' : 'success'} />
      </div>

      <div className={`sidebar__provider sidebar__provider--${provider.tone}`}>
        <StatusDot tone={provider.tone} />
        <div>
          <span className="sidebar__provider-label">{provider.label}</span>
          <span className="sidebar__provider-model">{provider.detail}</span>
        </div>
      </div>

      <div className="sidebar__footer">
        <span>Mission control</span>
        <span className="sidebar__footer-sep" aria-hidden="true">·</span>
        <span>Human approval gated</span>
      </div>
    </aside>
  );
}
