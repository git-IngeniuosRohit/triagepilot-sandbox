export const NAV_ITEMS = [
  {
    id: 'overview',
    label: 'Overview',
    icon: 'overview',
    eyebrow: 'Command Center',
    description: 'Repository health, queue signals, and recent agent work.',
  },
  {
    id: 'queue',
    label: 'Issue Queue',
    icon: 'queue',
    eyebrow: 'Repository Feed',
    description: 'Live open issues with search and label filtering.',
  },
  {
    id: 'workspace',
    label: 'Agent Workspace',
    icon: 'sparkles',
    eyebrow: 'Investigation',
    description: 'Run Gemini triage and inspect the proposed resolution.',
  },
  {
    id: 'activity',
    label: 'Agent Activity',
    icon: 'activity',
    eyebrow: 'Telemetry',
    description: 'Truthful request state and completed agent steps.',
  },
  {
    id: 'approval',
    label: 'Approval Center',
    icon: 'shield',
    eyebrow: 'Human-in-the-loop',
    description: 'Review and explicitly approve every GitHub write.',
  },
  {
    id: 'history',
    label: 'Run History',
    icon: 'history',
    eyebrow: 'Session Analytics',
    description: 'Completed investigations from this browser session.',
  },
];

export function viewMeta(view) {
  return NAV_ITEMS.find((item) => item.id === view) || NAV_ITEMS[0];
}
