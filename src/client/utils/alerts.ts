import type { WeatherAlert } from '../../shared/types';

export const SEVERITY_RANK: Record<WeatherAlert['severity'], number> = {
  Extreme: 0,
  Severe: 1,
  Moderate: 2,
  Minor: 3,
  Unknown: 4,
};

export interface AlertSeverityStyle {
  row: string;
  expandedRow: string;
  dot: string;
  badge: string;
  divider: string;
}

const LOW_SEVERITY_ALERT_STYLE: Omit<AlertSeverityStyle, 'dot'> = {
  row: 'bg-rose-500/6 hover:bg-rose-500/10 dark:bg-rose-400/7 dark:hover:bg-rose-400/12',
  expandedRow:
    'bg-rose-500/10 dark:bg-rose-400/12 ring-1 ring-inset ring-rose-300/40 dark:ring-rose-400/20',
  badge: 'bg-slate-500/10 text-slate-600 dark:bg-slate-400/15 dark:text-slate-300',
  divider: 'border-rose-300/35 dark:border-rose-400/15',
};

export const ALERT_SEVERITY_STYLES: Record<WeatherAlert['severity'], AlertSeverityStyle> = {
  Extreme: {
    row: 'bg-rose-500/8 hover:bg-rose-500/14 dark:bg-rose-400/10 dark:hover:bg-rose-400/15',
    expandedRow:
      'bg-rose-500/12 dark:bg-rose-400/15 ring-1 ring-inset ring-rose-400/35 dark:ring-rose-400/25',
    dot: 'bg-rose-500 dark:bg-rose-400',
    badge: 'bg-rose-500/15 text-rose-700 dark:bg-rose-400/15 dark:text-rose-300',
    divider: 'border-rose-300/40 dark:border-rose-400/15',
  },
  Severe: {
    row: 'bg-orange-500/8 hover:bg-orange-500/14 dark:bg-orange-400/10 dark:hover:bg-orange-400/15',
    expandedRow:
      'bg-orange-500/12 dark:bg-orange-400/15 ring-1 ring-inset ring-orange-400/35 dark:ring-orange-400/25',
    dot: 'bg-orange-500 dark:bg-orange-400',
    badge: 'bg-orange-500/15 text-orange-700 dark:bg-orange-400/15 dark:text-orange-300',
    divider: 'border-orange-300/40 dark:border-orange-400/15',
  },
  Moderate: {
    row: 'bg-amber-500/8 hover:bg-amber-500/14 dark:bg-amber-400/10 dark:hover:bg-amber-400/15',
    expandedRow:
      'bg-amber-500/12 dark:bg-amber-400/15 ring-1 ring-inset ring-amber-400/35 dark:ring-amber-400/25',
    dot: 'bg-amber-500 dark:bg-amber-400',
    badge: 'bg-amber-500/15 text-amber-800 dark:bg-amber-400/15 dark:text-amber-300',
    divider: 'border-amber-300/40 dark:border-amber-400/15',
  },
  Minor: { ...LOW_SEVERITY_ALERT_STYLE, dot: 'bg-amber-400 dark:bg-amber-300' },
  Unknown: { ...LOW_SEVERITY_ALERT_STYLE, dot: 'bg-slate-400' },
};

export function isHighSeverityAlert(alert: Pick<WeatherAlert, 'severity'>): boolean {
  return alert.severity === 'Extreme' || alert.severity === 'Severe';
}

/** Deduplicate multi-state alerts by id and sort by severity then most recent effective time. */
export function getUniqueSortedAlerts(
  byState: Record<string, WeatherAlert[]> | undefined,
): WeatherAlert[] {
  if (!byState) return [];
  const byId = new Map<string, WeatherAlert>();
  for (const list of Object.values(byState)) {
    for (const al of list) {
      if (!byId.has(al.id)) byId.set(al.id, al);
    }
  }
  return Array.from(byId.values()).sort((a, b) => {
    const rankDiff = SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity];
    if (rankDiff !== 0) return rankDiff;
    const effDiff = b.effective.localeCompare(a.effective);
    if (effDiff !== 0) return effDiff;
    return a.event.localeCompare(b.event);
  });
}

export function countAlertsBySeverity(alerts: readonly WeatherAlert[]): {
  total: number;
  severeOrExtreme: number;
} {
  let severeOrExtreme = 0;
  for (const al of alerts) {
    if (isHighSeverityAlert(al)) severeOrExtreme++;
  }
  return { total: alerts.length, severeOrExtreme };
}
