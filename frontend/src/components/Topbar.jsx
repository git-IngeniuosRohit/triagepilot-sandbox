import { viewMeta } from '../lib/navigation';
import { providerSummary } from '../lib/providers';
import { Icon, StatusDot } from './ui';

function githubUrl(repo) {
  if (!repo || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)) {
    return null;
  }
  return `https://github.com/${repo}`;
}

export default function Topbar({
  currentView,
  connection,
  repo,
  providerHealth,
  agentState,
  onRefresh,
  refreshing,
  onOpenNav,
}) {
  const meta = viewMeta(currentView);
  const repositoryUrl = githubUrl(repo);
  const provider = providerSummary(providerHealth);
  const agent = agentState || {
    label: 'Ready',
    tone: 'success',
    running: false,
  };

  return (
    <header className="topbar">
      <div className="topbar__lead">
        <button
          type="button"
          className="icon-button topbar__menu"
          onClick={onOpenNav}
          aria-label="Open navigation"
        >
          <Icon name="menu" size={20} />
        </button>
        <div className="topbar__title">
          <span className="eyebrow">{meta.eyebrow}</span>
          <h1>{meta.label}</h1>
        </div>
      </div>

      <div className="topbar__actions">
        <div
          className={`agent-pill agent-pill--${agent.tone}`}
          title={`Agent status: ${agent.label}`}
          data-testid="topbar-agent"
        >
          <StatusDot tone={agent.tone} pulse={agent.running} />
          <span className="agent-pill__label">{agent.label}</span>
        </div>

        <div
          className={`provider-pill provider-pill--${provider.tone}`}
          title={`${provider.label} · ${provider.detail}`}
          data-testid="topbar-provider"
        >
          <StatusDot tone={provider.tone} />
          <span className="provider-pill__copy">
            <span className="provider-pill__label">{provider.label}</span>
            <span className="provider-pill__detail">{provider.detail}</span>
          </span>
        </div>

        <div
          className={`connection-pill connection-pill--${connection.tone}`}
          title={connection.detail}
        >
          <StatusDot tone={connection.tone} pulse={refreshing || connection.tone === 'accent'} />
          <span className="connection-pill__copy">
            <span className="connection-pill__label" aria-live="polite">
              {refreshing ? 'Refreshing repository…' : connection.label}
            </span>
            <span className="connection-pill__detail">{repo || connection.detail}</span>
          </span>
        </div>

        {repositoryUrl ? (
          <a
            className="repo-link"
            href={repositoryUrl}
            target="_blank"
            rel="noreferrer"
            title={`Open ${repo} on GitHub`}
          >
            <Icon name="github" size={16} />
            <span>GitHub</span>
            <Icon name="external" size={13} />
          </a>
        ) : null}

        <button
          type="button"
          className="icon-button refresh-button"
          onClick={onRefresh}
          disabled={refreshing}
          aria-label="Refresh repository data"
          title="Refresh health and issue queue"
          data-testid="refresh-repository"
        >
          <Icon name="refresh" size={18} className={refreshing ? 'icon--spin' : ''} />
        </button>
      </div>
    </header>
  );
}
