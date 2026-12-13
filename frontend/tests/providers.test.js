import assert from 'node:assert/strict';
import test from 'node:test';

import {
  applyTriageOutcome,
  failureCategoryLabel,
  normalizeProviderHealth,
  providerStatusLabel,
  providerSummary,
  providerTone,
  runProviderInfo,
} from '../src/lib/providers.js';

const HEALTH = {
  primary: {
    slot: 'primary',
    label: 'Primary Gemini',
    configured: true,
    status: 'healthy',
    model: 'gemini-3.8-flash',
    message: 'Primary Gemini processed the most recent AI request.',
    last_checked: '2026-12-13T12:00:00Z',
  },
  backup: {
    slot: 'backup',
    label: 'Backup Gemini',
    configured: true,
    status: 'configured',
    model: 'gemini-3.9-flash',
    message: 'Backup Gemini is configured and ready.',
    last_checked: null,
  },
  active: { provider: 'primary', label: 'Gemini Primary', model: 'gemini-3.8-flash' },
  notification: null,
  quota_policy: 'Google controls quota resets.',
  updated_at: '2026-12-13T12:00:00Z',
};

test('normalizes provider health without inventing provider activity', () => {
  const empty = normalizeProviderHealth(undefined);
  assert.equal(empty.primary.configured, false);
  assert.equal(empty.primary.status, 'unknown');
  assert.equal(empty.backup.status, 'not_configured');
  assert.equal(empty.active.provider, 'none');
  assert.equal(empty.notification, null);

  const health = normalizeProviderHealth(HEALTH);
  assert.equal(health.primary.status, 'healthy');
  assert.equal(health.backup.model, 'gemini-3.9-flash');
  assert.equal(health.active.provider, 'primary');
  assert.equal(health.quotaPolicy, 'Google controls quota resets.');
});

test('maps provider statuses to honest labels and tones', () => {
  assert.equal(providerStatusLabel('quota_exhausted'), 'Quota exhausted');
  assert.equal(providerStatusLabel('credential_rejected'), 'Credential rejected');
  assert.equal(providerTone('healthy'), 'success');
  assert.equal(providerTone('quota_exhausted'), 'warning');
  assert.equal(providerTone('credential_rejected'), 'danger');
  assert.equal(providerTone('not_configured'), 'neutral');
  assert.equal(failureCategoryLabel('duplicate_key'), 'duplicate key instead of an independent project');
  assert.equal(failureCategoryLabel('gemini_quota_exhausted'), 'quota or rate limit exhausted');
  assert.equal(failureCategoryLabel('gemini_not_configured'), 'not configured');
});

test('summarizes the active source and flags fallback mode', () => {
  const primary = providerSummary(HEALTH);
  assert.equal(primary.label, 'Gemini Primary');
  assert.equal(primary.detail, 'gemini-3.8-flash');
  assert.equal(primary.tone, 'success');

  const backup = providerSummary({
    ...HEALTH,
    active: { provider: 'backup', label: 'Gemini Backup', model: 'gemini-3.9-flash' },
  });
  assert.equal(backup.label, 'Gemini Backup');
  assert.equal(backup.tone, 'warning');

  const fallback = providerSummary({
    ...HEALTH,
    active: { provider: 'fallback', label: 'Deterministic fallback', model: null },
  });
  assert.equal(fallback.tone, 'danger');
  assert.match(fallback.detail, /Both providers failed/);
});

test('applies a real primary success to the provider snapshot', () => {
  const before = normalizeProviderHealth(HEALTH);
  const after = applyTriageOutcome(before, {
    fallback_used: false,
    ai_source: 'primary',
    model: 'gemini-4.0-flash',
  });

  assert.equal(after.primary.status, 'healthy');
  assert.equal(after.primary.configured, true);
  assert.equal(after.primary.model, 'gemini-4.0-flash');
  assert.equal(after.active.provider, 'primary');
  assert.equal(after.active.model, 'gemini-4.0-flash');
  assert.equal(after.notification, null);
  assert.equal(before.primary.model, 'gemini-3.8-flash', 'Input must not be mutated');
});

test('applies a genuine backup success and records the primary failure', () => {
  const after = applyTriageOutcome(HEALTH, {
    fallback_used: false,
    ai_source: 'backup',
    model: 'gemini-3.9-flash',
    primary_failure: { category: 'quota_exhausted', message: '429' },
  });

  assert.equal(after.primary.status, 'quota_exhausted');
  assert.equal(after.backup.status, 'active');
  assert.equal(after.active.provider, 'backup');
  assert.equal(after.active.label, 'Gemini Backup');
  assert.equal(after.notification.id, 'backup-active');
  assert.match(after.notification.message, /backup project/);
});

test('marks both providers failed only when both failures were returned', () => {
  const after = applyTriageOutcome(HEALTH, {
    fallback_used: true,
    ai_source: 'fallback',
    fallback_reason: 'gemini_all_providers_failed',
    primary_failure: { category: 'quota_exhausted' },
    backup_failure: { category: 'unavailable' },
  });

  assert.equal(after.primary.status, 'quota_exhausted');
  assert.equal(after.backup.status, 'unavailable');
  assert.equal(after.active.provider, 'fallback');
  assert.equal(after.notification.id, 'both-failed');
  assert.match(after.notification.message, /no AI-generated content/i);
});

test('forced fallback does not claim that a provider failed', () => {
  const after = applyTriageOutcome(HEALTH, {
    fallback_used: true,
    fallback_reason: 'forced_for_testing',
  });

  assert.equal(after.primary.status, 'healthy');
  assert.equal(after.backup.status, 'configured');
  assert.equal(after.active.provider, 'fallback');
  assert.equal(after.notification.id, 'forced-fallback');
  assert.match(providerSummary(after).detail, /Forced local debug flag/);
});

test('maps legacy fallback reasons without misreporting the provider state', () => {
  const quota = applyTriageOutcome(HEALTH, {
    fallback_used: true,
    ai_source: 'fallback',
    fallback_reason: 'gemini_quota_exhausted',
    primary_failure: { category: 'gemini_quota_exhausted' },
    backup_failure: null,
  });
  assert.equal(quota.primary.status, 'quota_exhausted');
  assert.equal(quota.primary.configured, true);
  assert.equal(quota.notification.id, 'primary-failed-no-backup');
  assert.match(quota.primary.message, /quota or rate limit exhausted/);

  const missing = applyTriageOutcome(normalizeProviderHealth(undefined), {
    fallback_used: true,
    ai_source: 'fallback',
    fallback_reason: 'gemini_not_configured',
    primary_failure: { category: 'gemini_not_configured' },
    backup_failure: null,
  });
  assert.equal(missing.primary.status, 'not_configured');
  assert.equal(missing.primary.configured, false);
  assert.equal(missing.notification.id, 'ai-not-configured');
  assert.equal(providerSummary(missing).detail, 'Gemini is not configured');
});

test('derives per-run source labels, including honest fallback', () => {
  assert.deepEqual(
    runProviderInfo({
      fallbackUsed: false,
      result: { ai_source: 'backup', model: 'gemini-3.9-flash' },
    }),
    { kind: 'backup', label: 'Gemini Backup', model: 'gemini-3.9-flash' },
  );
  assert.deepEqual(runProviderInfo({ fallbackUsed: true, result: {} }), {
    kind: 'fallback',
    label: 'Rule fallback',
    model: null,
  });
});

test('resets backup status from active back to ready when primary handles next request', () => {
  const afterBackup = applyTriageOutcome(HEALTH, {
    fallback_used: false,
    ai_source: 'backup',
    model: 'gemini-3.9-flash',
    primary_failure: { category: 'unavailable' },
  });
  assert.equal(afterBackup.backup.status, 'active');

  const afterPrimary = applyTriageOutcome(afterBackup, {
    fallback_used: false,
    ai_source: 'primary',
    model: 'gemini-3.8-flash',
  });
  assert.equal(afterPrimary.primary.status, 'healthy');
  assert.equal(afterPrimary.backup.status, 'configured');
  assert.equal(afterPrimary.active.provider, 'primary');
});
