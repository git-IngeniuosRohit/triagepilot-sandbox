const SLOT_DEFAULTS = {
  primary: {
    slot: 'primary',
    label: 'Primary Gemini',
    configured: false,
    status: 'unknown',
    model: '',
    message: 'Provider status is unavailable until the backend responds.',
    lastChecked: null,
  },
  backup: {
    slot: 'backup',
    label: 'Backup Gemini',
    configured: false,
    status: 'not_configured',
    model: '',
    message: 'The independent backup project is not configured.',
    lastChecked: null,
  },
};

const ACTIVE_DEFAULT = {
  provider: 'none',
  label: 'Not run yet',
  model: null,
};

const STATUS_LABELS = {
  active: 'Active',
  healthy: 'Healthy',
  configured: 'Ready',
  quota_exhausted: 'Quota exhausted',
  configuration_error: 'Config error',
  credential_rejected: 'Credential rejected',
  unavailable: 'Unavailable',
  not_configured: 'Not configured',
  unknown: 'Unknown',
};

const FAILURE_LABELS = {
  quota_exhausted: 'quota or rate limit exhausted',
  unavailable: 'service unavailable',
  configuration_error: 'configuration error',
  credential_rejected: 'credential rejected',
  not_configured: 'not configured',
  duplicate_key: 'duplicate key instead of an independent project',
  forced_for_testing: 'forced fallback enabled for local testing',
};

const CATEGORY_ALIASES = {
  gemini_quota_exhausted: 'quota_exhausted',
  gemini_not_configured: 'not_configured',
  gemini_unavailable: 'unavailable',
  gemini_all_providers_failed: 'unavailable',
};

function canonicalFailureCategory(category) {
  return CATEGORY_ALIASES[category] || category;
}

export function providerStatusLabel(status) {
  return STATUS_LABELS[status] || STATUS_LABELS.unknown;
}

export function providerTone(status) {
  if (status === 'healthy' || status === 'active') return 'success';
  if (status === 'configured') return 'accent';
  if (status === 'quota_exhausted' || status === 'unavailable') return 'warning';
  if (status === 'configuration_error' || status === 'credential_rejected') {
    return 'danger';
  }
  return 'neutral';
}

export function failureCategoryLabel(category) {
  return FAILURE_LABELS[canonicalFailureCategory(category)] || 'provider failure';
}

function safeString(value, fallback = '') {
  return typeof value === 'string' ? value : fallback;
}

function normalizeSlot(raw, slot) {
  const defaults = SLOT_DEFAULTS[slot];
  const source = raw && typeof raw === 'object' ? raw : {};
  const status = safeString(source.status, defaults.status) || defaults.status;
  return {
    slot,
    label: safeString(source.label, defaults.label) || defaults.label,
    configured:
      typeof source.configured === 'boolean' ? source.configured : defaults.configured,
    status,
    model: safeString(source.model, defaults.model),
    message: safeString(source.message, defaults.message) || defaults.message,
    lastChecked:
      safeString(source.last_checked, null) ||
      safeString(source.lastChecked, null) ||
      null,
  };
}

/**
 * Normalize the /api/health.gemini payload without inventing provider activity.
 * Missing fields remain explicitly unknown/not configured.
 */
export function normalizeProviderHealth(raw) {
  const source = raw && typeof raw === 'object' ? raw : {};
  const active =
    source.active && typeof source.active === 'object' ? source.active : {};
  const notification =
    source.notification && typeof source.notification === 'object'
      ? {
          id: safeString(source.notification.id),
          tone: ['success', 'warning', 'danger', 'note'].includes(
            source.notification.tone,
          )
            ? source.notification.tone
            : 'warning',
          title: safeString(source.notification.title, 'Provider notice'),
          message: safeString(source.notification.message),
        }
      : null;

  return {
    primary: normalizeSlot(source.primary, 'primary'),
    backup: normalizeSlot(source.backup, 'backup'),
    active: {
      provider: ['primary', 'backup', 'fallback', 'none'].includes(
        active.provider,
      )
        ? active.provider
        : 'none',
      label: safeString(active.label, ACTIVE_DEFAULT.label) || ACTIVE_DEFAULT.label,
      model: safeString(active.model, null) || null,
    },
    notification,
    quotaPolicy:
      safeString(source.quota_policy, '') || safeString(source.quotaPolicy, ''),
    updatedAt:
      safeString(source.updated_at, null) ||
      safeString(source.updatedAt, null) ||
      null,
  };
}

function statusFromFailure(category) {
  const canonical = canonicalFailureCategory(category);
  if (canonical === 'quota_exhausted') return 'quota_exhausted';
  if (canonical === 'configuration_error') return 'configuration_error';
  if (canonical === 'credential_rejected') return 'credential_rejected';
  if (canonical === 'not_configured') return 'not_configured';
  return 'unavailable';
}

function failureMessage(label, category) {
  return `${label} failed for the most recent request: ${failureCategoryLabel(category)}.`;
}

function fallbackCategory(result) {
  const direct = result?.primary_failure?.category;
  if (direct) return canonicalFailureCategory(direct);
  const reason = result?.fallback_reason;
  if (reason === 'gemini_quota_exhausted') return 'quota_exhausted';
  if (reason === 'gemini_not_configured') return 'not_configured';
  if (reason === 'forced_for_testing') return 'forced_for_testing';
  return 'unavailable';
}

/**
 * Update the provider snapshot from a real /api/triage response.
 * Nothing is changed when the response carries no source metadata.
 */
export function applyTriageOutcome(rawHealth, result) {
  const current = normalizeProviderHealth(rawHealth);
  if (!result || typeof result !== 'object') return current;

  const fallback =
    Boolean(result.fallback_used) || result.ai_source === 'fallback';
  const source = result.ai_source;
  if (!fallback && source !== 'primary' && source !== 'backup') {
    return current;
  }

  const at = new Date().toISOString();
  const primary = { ...current.primary };
  const backup = { ...current.backup };
  const notification = null;

  if (fallback) {
    const primaryCategory = fallbackCategory(result);
    const backupCategory = result?.backup_failure?.category || null;

    if (primaryCategory === 'forced_for_testing') {
      return {
        ...current,
        active: {
          provider: 'fallback',
          label: 'Deterministic fallback',
          model: null,
        },
        notification: {
          id: 'forced-fallback',
          tone: 'warning',
          title: 'Forced fallback enabled',
          message:
            'A local debug flag requested the deterministic fallback. No AI content was returned.',
        },
        updatedAt: at,
      };
    }

    const primaryStatus = statusFromFailure(primaryCategory);
    primary.status = primaryStatus;
    primary.configured = primaryStatus !== 'not_configured';
    primary.message =
      primaryStatus === 'not_configured'
        ? 'No primary Gemini API key is configured. The rule-based path produced this result.'
        : failureMessage('Primary Gemini', primaryCategory);
    primary.lastChecked = at;

    if (backupCategory) {
      backup.status = statusFromFailure(backupCategory);
      backup.configured = true;
      backup.message = failureMessage('Backup Gemini', backupCategory);
      backup.lastChecked = at;
    }

    const notification = backupCategory
      ? {
          id: 'both-failed',
          tone: 'danger',
          title: 'AI providers unavailable',
          message:
            'Primary and backup Gemini both failed. This result comes from the deterministic fallback; no AI-generated content was returned.',
        }
      : primaryStatus === 'not_configured'
        ? backup.configured
          ? {
              id: 'primary-not-configured',
              tone: 'warning',
              title: 'Primary Gemini not configured',
              message:
                'Primary Gemini has no usable API key and the backup project did not complete the request. This result came from the deterministic fallback.',
            }
          : {
              id: 'ai-not-configured',
              tone: 'danger',
              title: 'AI provider not configured',
              message:
                'No usable Gemini provider is configured. This result came from the deterministic fallback; no AI-generated content was returned.',
            }
        : {
            id: 'primary-failed-no-backup',
            tone: 'warning',
            title: 'Primary Gemini failed',
            message:
              'Primary Gemini failed and no independent backup project completed the request. This result came from the deterministic fallback.',
          };

    return {
      ...current,
      primary,
      backup,
      active: {
        provider: 'fallback',
        label: 'Deterministic fallback',
        model: null,
      },
      notification,
      updatedAt: at,
    };
  }

  if (source === 'backup') {
    const category = result?.primary_failure?.category || 'unavailable';
    primary.status = statusFromFailure(category);
    primary.configured = true;
    primary.message = failureMessage('Primary Gemini', category);
    primary.lastChecked = at;
    backup.status = 'active';
    backup.configured = true;
    backup.model = safeString(result.model, backup.model) || backup.model;
    backup.message = 'Backup Gemini processed the most recent request.';
    backup.lastChecked = at;
    return {
      ...current,
      primary,
      backup,
      active: {
        provider: 'backup',
        label: 'Gemini Backup',
        model: safeString(result.model, null) || null,
      },
      notification: {
        id: 'backup-active',
        tone: 'warning',
        title: 'Backup Gemini active',
        message:
          'Primary Gemini failed. The independently configured backup project processed the most recent request.',
      },
      updatedAt: at,
    };
  }

  primary.status = 'healthy';
  primary.configured = true;
  primary.model = safeString(result.model, primary.model) || primary.model;
  primary.message = 'Primary Gemini processed the most recent AI request.';
  primary.lastChecked = at;
  if (backup.configured && backup.status === 'active') {
    backup.status = 'configured';
    backup.message = 'Backup Gemini is configured and ready.';
  }
  return {
    ...current,
    primary,
    backup,
    active: {
      provider: 'primary',
      label: 'Gemini Primary',
      model: safeString(result.model, null) || null,
    },
    notification,
    updatedAt: at,
  };
}

export function providerSummary(rawHealth) {
  const health = normalizeProviderHealth(rawHealth);
  if (health.active.provider === 'fallback') {
    const notificationId = health.notification?.id;
    const detail =
      notificationId === 'forced-fallback'
        ? 'Forced local debug flag'
        : notificationId === 'ai-not-configured'
          ? 'Gemini is not configured'
          : notificationId === 'primary-not-configured'
            ? 'Primary provider not configured'
            : notificationId === 'primary-failed-no-backup'
              ? 'Primary failed; no usable backup'
              : notificationId === 'both-failed' ||
                  (health.primary.configured && health.backup.configured)
                ? 'Both providers failed'
                : 'No AI provider responded';
    return {
      tone: 'danger',
      label: 'Fallback mode',
      detail,
      provider: 'fallback',
    };
  }
  if (health.active.provider === 'backup') {
    return {
      tone: 'warning',
      label: 'Gemini Backup',
      detail: health.active.model || health.backup.model || 'Backup project',
      provider: 'backup',
    };
  }
  if (health.active.provider === 'primary') {
    return {
      tone: 'success',
      label: 'Gemini Primary',
      detail: health.active.model || health.primary.model || 'Primary project',
      provider: 'primary',
    };
  }
  if (health.primary.configured) {
    return {
      tone: providerTone(health.primary.status),
      label: 'Gemini Primary',
      detail: health.primary.model || 'Awaiting first request',
      provider: 'primary',
    };
  }
  if (health.backup.configured) {
    return {
      tone: providerTone(health.backup.status),
      label: 'Gemini Backup',
      detail: health.backup.model || 'Awaiting first request',
      provider: 'backup',
    };
  }
  if (health.primary.status === 'not_configured') {
    return {
      tone: 'warning',
      label: 'AI not configured',
      detail: 'Add a Gemini API key to the backend',
      provider: 'none',
    };
  }
  return {
    tone: 'neutral',
    label: 'AI routing',
    detail: 'Provider status unavailable',
    provider: 'none',
  };
}

export function runProviderInfo(run) {
  const result = run?.result && typeof run.result === 'object' ? run.result : {};
  if (run?.fallbackUsed || result.ai_source === 'fallback') {
    return { kind: 'fallback', label: 'Rule fallback', model: null };
  }
  if (result.ai_source === 'backup') {
    return {
      kind: 'backup',
      label: 'Gemini Backup',
      model: safeString(result.model, '') || null,
    };
  }
  if (result.ai_source === 'primary') {
    return {
      kind: 'primary',
      label: 'Gemini Primary',
      model: safeString(result.model, '') || null,
    };
  }
  return {
    kind: 'unknown',
    label: run?.fallbackUsed ? 'Rule fallback' : 'Gemini',
    model: safeString(result.model, '') || null,
  };
}
