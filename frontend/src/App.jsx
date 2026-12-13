import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import AgentWorkspace from './components/AgentWorkspace';
import ActivityView from './components/ActivityView';
import ApprovalCenter from './components/ApprovalCenter';
import IssueQueue from './components/IssueQueue';
import Overview from './components/Overview';
import RunHistory from './components/RunHistory';
import Sidebar from './components/Sidebar';
import Topbar from './components/Topbar';
import {
  apiErrorMessage,
  getHealth,
  getIssues,
  requestTriage,
  submitApproval,
  WARMUP_THRESHOLD_MS,
} from './lib/api';
import {
  computeSessionStats,
  normalizeSeverity,
} from './lib/dashboard';
import {
  clearStoredRuns,
  loadStoredPreferences,
  loadStoredRuns,
  saveStoredPreferences,
  saveStoredRuns,
} from './lib/storage';
import {
  buildApprovalPayload,
  DEFAULT_AGENT_INSTRUCTION,
  normalizeLabels,
  normalizeTriageResponse,
} from './lib/triageResult';
import { applyTriageOutcome, normalizeProviderHealth } from './lib/providers';
import { viewMeta } from './lib/navigation';

const DEMO_ISSUES = [
  {
    number: 1,
    title: 'Sample #1 · Investigate GitHub issue 1',
    body: '',
    html_url: null,
    user: 'demo-fallback',
    labels: ['demo', 'sample'],
    created_at: null,
    isDemo: true,
  },
  {
    number: 2,
    title: 'Sample #2 · Investigate GitHub issue 2',
    body: '',
    html_url: null,
    user: 'demo-fallback',
    labels: ['demo', 'sample'],
    created_at: null,
    isDemo: true,
  },
  {
    number: 3,
    title: 'Sample #3 · Investigate GitHub issue 3',
    body: '',
    html_url: null,
    user: 'demo-fallback',
    labels: ['demo', 'sample'],
    created_at: null,
    isDemo: true,
  },
];

const IDLE_INVESTIGATION = {
  status: 'idle',
  issueNumber: null,
  startedAt: null,
  completedAt: null,
  durationMs: null,
  error: '',
};

function sortedRuns(nextRun, previous) {
  return [nextRun, ...previous];
}

function connectionState(health, queue, refreshing, warmingUp) {
  if (warmingUp && (health.status === 'loading' || queue.status === 'loading')) {
    return {
      tone: 'accent',
      label: 'Backend waking up on Render…',
      detail: 'Cold start in progress. You can wait or click Retry.',
    };
  }
  if (refreshing) {
    return {
      tone: 'accent',
      label: 'Refreshing repository…',
      detail: 'Reloading /api/health and /api/issues.',
    };
  }
  if (health.status === 'loading' || queue.status === 'loading') {
    return {
      tone: 'neutral',
      label: 'Checking control plane',
      detail: 'Contacting /api/health and /api/issues.',
    };
  }
  if (health.status === 'offline') {
    if (queue.status === 'ready') {
      return {
        tone: 'warning',
        label: 'Issue feed online · health degraded',
        detail: health.error || '/api/health did not respond.',
      };
    }
    return {
      tone: 'danger',
      label: 'Backend unreachable',
      detail: health.error || '/api/health did not respond.',
    };
  }
  if (!health.repo && !queue.repo) {
    return {
      tone: 'warning',
      label: 'Repository not configured',
      detail: 'Set GITHUB_REPO in the backend environment.',
    };
  }
  if (queue.status === 'demo') {
    return {
      tone: 'warning',
      label: 'Backend online · feed fallback',
      detail: queue.error || 'Issue feed unavailable; demo data shown.',
    };
  }
  if (queue.syncError) {
    return {
      tone: 'warning',
      label: 'Connected · feed sync degraded',
      detail: queue.syncError,
    };
  }
  return {
    tone: 'success',
    label: 'Repository connected',
    detail: queue.status === 'ready' ? 'Health endpoint and issue feed responded.' : 'Awaiting issue feed.',
  };
}

function deriveAgentState(investigation, activeRun) {
  if (investigation.status === 'running') {
    return {
      label: 'Investigating',
      tone: 'accent',
      running: true,
      detail: 'Request in flight. No GitHub write has occurred.',
    };
  }
  if (investigation.status === 'failed') {
    return {
      label: 'Request failed',
      tone: 'danger',
      running: false,
      detail: 'Open the workspace to review the backend error and retry.',
    };
  }
  if (investigation.status === 'completed' && activeRun?.approval.status === 'applied') {
    return {
      label: 'Changes applied',
      tone: 'success',
      running: false,
      detail: 'The GitHub receipt is available in Approval Center and history.',
    };
  }
  if (investigation.status === 'completed' && activeRun?.approval.status === 'failed') {
    return {
      label: 'Write failed',
      tone: 'danger',
      running: false,
      detail: 'GitHub rejected the approved write. Verify the issue before retrying.',
    };
  }
  if (investigation.status === 'completed' && activeRun) {
    return {
      label: 'Review ready',
      tone: 'warning',
      running: false,
      detail: 'A triage proposal is waiting for explicit human approval.',
    };
  }
  return {
    label: 'Ready',
    tone: 'success',
    running: false,
    detail: 'Read-only until an investigation is approved.',
  };
}

export default function App() {
  const [currentView, setCurrentView] = useState('overview');
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [warmingUp, setWarmingUp] = useState(false);
  const [health, setHealth] = useState({ status: 'loading', repo: '', error: '' });
  const [providerHealth, setProviderHealth] = useState(null);
  const [queue, setQueue] = useState({
    status: 'loading',
    issues: [],
    repo: '',
    error: '',
    syncError: '',
  });
  const [selectedIssueNumber, setSelectedIssueNumber] = useState(null);
  const [investigation, setInvestigation] = useState(IDLE_INVESTIGATION);
  const [runs, setRuns] = useState(() => loadStoredRuns());
  const [preferences, setPreferences] = useState(() => loadStoredPreferences());
  const [activeRunId, setActiveRunId] = useState(null);

  const mountedRef = useRef(true);
  const loadSequenceRef = useRef(0);
  const loadAbortRef = useRef(null);
  const triageSequenceRef = useRef(0);
  const triageInFlightRef = useRef(false);
  const approvalInFlightRef = useRef(false);
  const runCounterRef = useRef(0);
  const queueRef = useRef(queue);
  queueRef.current = queue;

  const activeRun = useMemo(
    () => runs.find((run) => run.id === activeRunId) || null,
    [runs, activeRunId],
  );

  const selectedIssue = useMemo(() => {
    if (selectedIssueNumber === null) return null;
    const found = queue.issues.find((issue) => issue.number === selectedIssueNumber);
    if (found) return found;

    const knownRun = runs.find((run) => run.issueNumber === selectedIssueNumber);
    return {
      number: selectedIssueNumber,
      title: knownRun ? knownRun.issueTitle : `Issue #${selectedIssueNumber}`,
      body: '',
      html_url: knownRun ? knownRun.issueUrl : null,
      user: knownRun ? knownRun.issueAuthor : '',
      labels: knownRun ? knownRun.issueLabels : [],
      created_at: null,
      manual: true,
    };
  }, [queue.issues, runs, selectedIssueNumber]);

  const loadRepository = useCallback(async ({ initial = false } = {}) => {
    loadSequenceRef.current += 1;
    const sequence = loadSequenceRef.current;

    if (loadAbortRef.current) {
      loadAbortRef.current.abort();
    }
    const controller = new AbortController();
    loadAbortRef.current = controller;

    setWarmingUp(false);
    const markWarmingUp = () => {
      if (
        !controller.signal.aborted &&
        sequence === loadSequenceRef.current &&
        mountedRef.current
      ) {
        setWarmingUp(true);
      }
    };

    if (initial) {
      setHealth((current) => ({ ...current, status: 'loading', error: '' }));
      setQueue((current) => ({ ...current, status: 'loading', error: '', syncError: '' }));
    } else {
      setRefreshing(true);
    }

    const [healthResult, issuesResult] = await Promise.allSettled([
      getHealth(controller.signal, { onSlow: markWarmingUp, slowMs: WARMUP_THRESHOLD_MS }),
      getIssues(controller.signal, { onSlow: markWarmingUp, slowMs: WARMUP_THRESHOLD_MS }),
    ]);

    if (
      controller.signal.aborted ||
      sequence !== loadSequenceRef.current ||
      !mountedRef.current
    ) {
      return;
    }

    setWarmingUp(false);

    if (healthResult.status === 'fulfilled') {
      const data = healthResult.value && typeof healthResult.value === 'object' ? healthResult.value : {};
      const online = data.status === 'ok';
      setHealth({
        status: online ? 'online' : 'offline',
        repo: typeof data.repo === 'string' ? data.repo : '',
        error: online ? '' : 'The health endpoint did not report an ok status.',
      });
      setProviderHealth(normalizeProviderHealth(data.gemini));
    } else {
      setHealth({
        status: 'offline',
        repo: '',
        error: apiErrorMessage(healthResult.reason),
      });
    }

    if (issuesResult.status === 'fulfilled') {
      const data = issuesResult.value && typeof issuesResult.value === 'object' ? issuesResult.value : {};
      const issues = Array.isArray(data.issues) ? data.issues : [];
      setQueue({
        status: 'ready',
        issues,
        repo: typeof data.repo === 'string' ? data.repo : '',
        error: '',
        syncError: '',
      });
      setSelectedIssueNumber((current) => {
        if (current !== null && issues.some((issue) => issue.number === current)) {
          return current;
        }
        if (current !== null) return current;
        return issues.length ? issues[0].number : null;
      });
    } else {
      const message = apiErrorMessage(issuesResult.reason);
      const previous = queueRef.current;
      if (previous.issues.length > 0 && previous.status !== 'demo') {
        setQueue((current) => ({
          ...current,
          status: 'ready',
          syncError: message,
        }));
      } else {
        setQueue({
          status: 'demo',
          issues: DEMO_ISSUES,
          repo: previous.repo || '',
          error: message,
          syncError: '',
        });
        setSelectedIssueNumber((current) =>
          current === null ? DEMO_ISSUES[0].number : current,
        );
      }
    }

    setRefreshing(false);
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    loadRepository({ initial: true });

    return () => {
      mountedRef.current = false;
      if (loadAbortRef.current) loadAbortRef.current.abort();
    };
  }, [loadRepository]);

  useEffect(() => {
    function handleKeyDown(event) {
      if (event.key === 'Escape') {
        setMobileNavOpen(false);
      }
    }
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  useEffect(() => {
    if (runs.length === 0) {
      clearStoredRuns();
    } else {
      saveStoredRuns(runs);
    }
  }, [runs]);

  useEffect(() => {
    saveStoredPreferences(preferences);
  }, [preferences]);

  const navigate = useCallback((nextView) => {
    setCurrentView(nextView);
    setMobileNavOpen(false);
  }, []);

  const handleRefresh = useCallback(() => {
    if (refreshing && !warmingUp) return;
    loadRepository({ initial: false });
  }, [loadRepository, refreshing, warmingUp]);

  const selectIssue = useCallback(
    (issue) => {
      if (!issue || investigation.status === 'running') return;
      if (issue.number === selectedIssueNumber) {
        setCurrentView('workspace');
        setMobileNavOpen(false);
        return;
      }

      triageSequenceRef.current += 1;
      setSelectedIssueNumber(issue.number);
      setInvestigation(IDLE_INVESTIGATION);
      setActiveRunId(null);
      setCurrentView('workspace');
      setMobileNavOpen(false);
    },
    [investigation.status, selectedIssueNumber],
  );

  const handleInvestigateManual = useCallback(
    (number) => {
      const loadedIssue = queue.issues.find((issue) => issue.number === number);
      selectIssue(
        loadedIssue || {
          number,
          title: `Issue #${number}`,
          body: '',
          html_url: null,
          user: '',
          labels: [],
          created_at: null,
          manual: true,
        },
      );
    },
    [queue.issues, selectIssue],
  );

  const handleOpenRun = useCallback(
    (run, destination = 'workspace') => {
      if (!run || investigation.status === 'running') return;
      setSelectedIssueNumber(run.issueNumber);
      setActiveRunId(run.id);
      setInvestigation({
        status: 'completed',
        issueNumber: run.issueNumber,
        startedAt: run.startedAt,
        completedAt: run.completedAt,
        durationMs: run.durationMs,
        error: '',
      });
      setCurrentView(destination);
      setMobileNavOpen(false);
    },
    [investigation.status],
  );

  const handleRunTriage = useCallback(async (instruction = '') => {
    if (!selectedIssue || investigation.status === 'running' || triageInFlightRef.current) {
      return;
    }

    // Overview and history pass the click event here; fall back to the default prompt.
    const baseInstruction =
      typeof instruction === 'string'
        ? instruction.trim()
        : DEFAULT_AGENT_INSTRUCTION;
    const toneGuidance =
      preferences.replyTone && preferences.replyTone !== 'balanced'
        ? `Use a ${preferences.replyTone} maintainer reply tone.`
        : '';
    const suffixGuidance = preferences.instructionSuffix?.trim() || '';
    const instructionText = [baseInstruction, toneGuidance, suffixGuidance]
      .filter(Boolean)
      .join(' ')
      .slice(0, 2000);

    triageInFlightRef.current = true;
    const requestId = triageSequenceRef.current + 1;
    triageSequenceRef.current = requestId;
    const startedAt = new Date().toISOString();

    setActiveRunId(null);
    setInvestigation({
      status: 'running',
      issueNumber: selectedIssue.number,
      startedAt,
      completedAt: null,
      durationMs: null,
      error: '',
    });

    try {
      const data = await requestTriage(selectedIssue.number, instructionText);
      if (requestId !== triageSequenceRef.current || !mountedRef.current) return;

      const normalized = normalizeTriageResponse(data, selectedIssue.number);
      if (!normalized.fallback_used && !String(normalized.reply_draft || '').trim()) {
        throw new Error('The triage API returned no reply draft. The proposal cannot be reviewed.');
      }

      const completedAt = new Date().toISOString();
      const durationMs = Math.max(0, Date.parse(completedAt) - Date.parse(startedAt));
      const normalizedResult = {
        ...normalized,
        summary:
          typeof normalized.summary === 'string' && normalized.summary.trim()
            ? normalized.summary
            : 'No summary returned by the triage API.',
        severity: normalizeSeverity(normalized.severity) || 'unknown',
        labels: normalizeLabels(normalized.labels),
        duplicate_candidates: Array.isArray(normalized.duplicate_candidates)
          ? normalized.duplicate_candidates
          : [],
      };

      setProviderHealth((current) => applyTriageOutcome(current, normalizedResult));

      runCounterRef.current += 1;
      const run = {
        id: `run-${Date.now()}-${runCounterRef.current}`,
        issueNumber: normalizedResult.issue_number,
        issueTitle: selectedIssue.title,
        issueUrl: selectedIssue.html_url || null,
        issueAuthor: selectedIssue.user || '',
        issueLabels: Array.isArray(selectedIssue.labels) ? selectedIssue.labels : [],
        issueDemo: Boolean(selectedIssue.isDemo),
        result: normalizedResult,
        fallbackUsed: Boolean(normalizedResult.fallback_used),
        instruction: instructionText,
        startedAt,
        completedAt,
        durationMs,
        draft: {
          labelsText: normalizedResult.labelsText,
          replyDraft: normalizedResult.reply_draft,
        },
        approval: {
          status: 'pending',
          result: null,
          error: '',
          appliedAt: null,
        },
      };

      setRuns((current) => sortedRuns(run, current));
      setActiveRunId(run.id);
      setInvestigation({
        status: 'completed',
        issueNumber: run.issueNumber,
        startedAt,
        completedAt,
        durationMs,
        error: '',
      });
    } catch (error) {
      if (requestId !== triageSequenceRef.current || !mountedRef.current) return;
      setActiveRunId(null);
      setInvestigation({
        status: 'failed',
        issueNumber: selectedIssue.number,
        startedAt,
        completedAt: new Date().toISOString(),
        durationMs: null,
        error: apiErrorMessage(error),
      });
    } finally {
      triageInFlightRef.current = false;
    }
  }, [investigation.status, preferences.instructionSuffix, preferences.replyTone, selectedIssue]);

  const handleClearHistory = useCallback(() => {
    clearStoredRuns();
    setRuns([]);
    setActiveRunId(null);
    setInvestigation((current) =>
      current.status === 'completed' ? IDLE_INVESTIGATION : current,
    );
  }, []);

  const handleUpdatePreferences = useCallback((patch) => {
    setPreferences((current) => ({ ...current, ...patch }));
  }, []);

  const handleUpdateDraft = useCallback((runId, patch) => {
    setRuns((current) =>
      current.map((run) =>
        run.id === runId
          ? {
              ...run,
              draft: {
                ...run.draft,
                ...patch,
              },
            }
          : run,
      ),
    );
  }, []);

  const handleApprove = useCallback(
    async (runId) => {
      const run = runs.find((candidate) => candidate.id === runId);
      if (!run) return;
      if (run.approval.status === 'applying' || run.approval.status === 'applied') return;
      if (approvalInFlightRef.current) return;
      if (runs.some((candidate) => candidate.approval.status === 'applying')) return;

      approvalInFlightRef.current = true;
      const payload = buildApprovalPayload(
        {
          ...run.result,
          issue_number: run.issueNumber,
          labelsText: run.draft.labelsText,
          reply_draft: run.draft.replyDraft,
        },
        run.issueNumber,
      );

      setRuns((current) =>
        current.map((candidate) =>
          candidate.id === runId
            ? {
                ...candidate,
                approval: {
                  ...candidate.approval,
                  status: 'applying',
                  error: '',
                },
              }
            : candidate,
        ),
      );

      try {
        const data = await submitApproval(payload);
        if (!mountedRef.current) return;
        const appliedAt = new Date().toISOString();
        const result = data && typeof data === 'object' ? data : {};
        const appliedLabels = Array.isArray(result.labels_applied)
          ? result.labels_applied
          : payload.labels;

        setRuns((current) =>
          current.map((candidate) =>
            candidate.id === runId
              ? {
                  ...candidate,
                  approval: {
                    status: 'applied',
                    result,
                    error: '',
                    appliedAt,
                  },
                }
              : candidate,
          ),
        );

        setQueue((current) => ({
          ...current,
          issues: current.issues.map((issue) =>
            issue.number === run.issueNumber
              ? {
                  ...issue,
                  labels: normalizeLabels([...(issue.labels || []), ...appliedLabels]),
                }
              : issue,
          ),
        }));
      } catch (error) {
        if (!mountedRef.current) return;
        setRuns((current) =>
          current.map((candidate) =>
            candidate.id === runId
              ? {
                  ...candidate,
                  approval: {
                    ...candidate.approval,
                    status: 'failed',
                    result: null,
                    error: apiErrorMessage(error),
                    appliedAt: null,
                  },
                }
              : candidate,
          ),
        );
      } finally {
        approvalInFlightRef.current = false;
      }
    },
    [runs],
  );

  const runTriageFromHistory = useCallback(() => {
    setCurrentView('workspace');
    handleRunTriage();
  }, [handleRunTriage]);

  const sessionStats = useMemo(() => computeSessionStats(runs), [runs]);
  const pendingCount = sessionStats.pendingApprovals;
  const agentState = deriveAgentState(investigation, activeRun);
  const connection = connectionState(health, queue, refreshing, warmingUp);
  const repo = health.repo || queue.repo || '';
  const approvalSelectedRun =
    activeRun || runs.find((run) => run.approval.status !== 'applied') || null;
  const canRun = Boolean(selectedIssue) && investigation.status !== 'running';
  const view = viewMeta(currentView);

  return (
    <div className="app-shell">
      <a className="skip-link" href="#main-content">
        Skip to main content
      </a>

      <Sidebar
        currentView={currentView}
        onNavigate={navigate}
        queueState={queue.status}
        queueCount={queue.issues.length}
        pendingCount={pendingCount}
        hasDemo={queue.status === 'demo'}
        agentState={agentState}
        repo={repo}
        providerHealth={providerHealth}
        mobileOpen={mobileNavOpen}
        onClose={() => setMobileNavOpen(false)}
      />

      {mobileNavOpen ? (
        <button
          type="button"
          className="nav-backdrop"
          aria-label="Close navigation"
          onClick={() => setMobileNavOpen(false)}
        />
      ) : null}

      <div className="app-main">
        <Topbar
          currentView={currentView}
          connection={connection}
          repo={repo}
          providerHealth={providerHealth}
          agentState={agentState}
          onRefresh={handleRefresh}
          refreshing={refreshing}
          onOpenNav={() => setMobileNavOpen(true)}
        />

        <main className="view-shell" id="main-content" aria-label={view.label}>
          <div className="view-enter" key={currentView}>
            {currentView === 'overview' ? (
              <Overview
                selectedIssue={selectedIssue}
                investigation={investigation}
                activeRun={activeRun}
                runs={runs}
                issues={queue.issues}
                queue={queue}
                providerHealth={providerHealth}
                loading={queue.status === 'loading'}
                warmingUp={warmingUp}
                refreshing={refreshing}
                onRunTriage={handleRunTriage}
                onOpenIssue={selectIssue}
                onOpenRun={handleOpenRun}
                onNavigate={navigate}
                onRefresh={handleRefresh}
              />
            ) : null}

            {currentView === 'queue' ? (
              <IssueQueue
                issues={queue.issues}
                queue={queue}
                selectedIssueNumber={selectedIssueNumber}
                investigationRunning={investigation.status === 'running'}
                warmingUp={warmingUp}
                onSelectIssue={selectIssue}
                onInvestigateManual={handleInvestigateManual}
                onRefresh={handleRefresh}
                refreshing={refreshing}
              />
            ) : null}

            {currentView === 'workspace' ? (
              <AgentWorkspace
                selectedIssue={selectedIssue}
                investigation={investigation}
                activeRun={activeRun}
                repo={repo}
                providerHealth={providerHealth}
                preferences={preferences}
                onUpdatePreferences={handleUpdatePreferences}
                running={investigation.status === 'running'}
                onRunTriage={handleRunTriage}
                onUpdateDraft={handleUpdateDraft}
                onNavigate={navigate}
              />
            ) : null}

            {currentView === 'activity' ? (
              <ActivityView
                investigation={investigation}
                activeRun={activeRun}
                selectedIssue={selectedIssue}
                runs={runs}
                health={health}
                queue={queue}
                providerHealth={providerHealth}
                onNavigate={navigate}
                onOpenRun={handleOpenRun}
              />
            ) : null}

            {currentView === 'approval' ? (
              <ApprovalCenter
                runs={runs}
                selectedRun={approvalSelectedRun}
                repo={repo}
                onSelectRun={(run) => handleOpenRun(run, 'approval')}
                onEditDraft={handleUpdateDraft}
                onApprove={handleApprove}
                onNavigate={navigate}
              />
            ) : null}

            {currentView === 'history' ? (
              <RunHistory
                runs={runs}
                onOpenRun={handleOpenRun}
                onNavigate={navigate}
                onRunTriage={runTriageFromHistory}
                onClearHistory={handleClearHistory}
                canRun={canRun}
              />
            ) : null}
          </div>
        </main>
      </div>
    </div>
  );
}
