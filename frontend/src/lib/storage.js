export const RUNS_STORAGE_KEY = 'triagepilot.v1.runs';
export const PREFS_STORAGE_KEY = 'triagepilot.v1.preferences';

export const DEFAULT_PREFERENCES = {
  replyTone: 'balanced',
  instructionSuffix: '',
};

const MAX_STORED_RUNS = 50;

function getStorage() {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
    if (typeof globalThis !== 'undefined' && globalThis.localStorage) {
      return globalThis.localStorage;
    }
  } catch {
    return null;
  }
  return null;
}

export function loadStoredRuns() {
  const storage = getStorage();
  if (!storage) return [];
  try {
    const raw = storage.getItem(RUNS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (run) =>
        run &&
        typeof run === 'object' &&
        typeof run.id === 'string' &&
        Number.isInteger(run.issueNumber) &&
        run.result &&
        typeof run.result === 'object',
    );
  } catch {
    return [];
  }
}

export function saveStoredRuns(runs) {
  const storage = getStorage();
  if (!storage) return false;
  try {
    const safeRuns = Array.isArray(runs) ? runs.slice(0, MAX_STORED_RUNS) : [];
    storage.setItem(RUNS_STORAGE_KEY, JSON.stringify(safeRuns));
    return true;
  } catch {
    return false;
  }
}

export function clearStoredRuns() {
  const storage = getStorage();
  if (!storage) return false;
  try {
    storage.removeItem(RUNS_STORAGE_KEY);
    return true;
  } catch {
    return false;
  }
}

export function loadStoredPreferences() {
  const storage = getStorage();
  if (!storage) return { ...DEFAULT_PREFERENCES };
  try {
    const raw = storage.getItem(PREFS_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_PREFERENCES };
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') {
      return { ...DEFAULT_PREFERENCES };
    }
    const replyTone = ['balanced', 'concise', 'empathetic', 'technical'].includes(
      parsed.replyTone,
    )
      ? parsed.replyTone
      : DEFAULT_PREFERENCES.replyTone;
    const instructionSuffix =
      typeof parsed.instructionSuffix === 'string'
        ? parsed.instructionSuffix.slice(0, 300)
        : '';
    return { replyTone, instructionSuffix };
  } catch {
    return { ...DEFAULT_PREFERENCES };
  }
}

export function saveStoredPreferences(preferences) {
  const storage = getStorage();
  if (!storage) return false;
  try {
    const safe = {
      replyTone: ['balanced', 'concise', 'empathetic', 'technical'].includes(
        preferences?.replyTone,
      )
        ? preferences.replyTone
        : DEFAULT_PREFERENCES.replyTone,
      instructionSuffix:
        typeof preferences?.instructionSuffix === 'string'
          ? preferences.instructionSuffix.slice(0, 300)
          : '',
    };
    storage.setItem(PREFS_STORAGE_KEY, JSON.stringify(safe));
    return true;
  } catch {
    return false;
  }
}
