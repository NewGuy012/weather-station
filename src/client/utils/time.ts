import type { TimeZoneMode } from '../../shared/types';

function partsMap(
  date: Date,
  options: Intl.DateTimeFormatOptions,
): Partial<Record<Intl.DateTimeFormatPartTypes, string>> {
  const parts = new Intl.DateTimeFormat('en-US', options).formatToParts(date);
  const map: Partial<Record<Intl.DateTimeFormatPartTypes, string>> = {};
  for (const part of parts) {
    if (!map[part.type]) {
      map[part.type] = part.value;
    }
  }
  return map;
}

function formatDateOrTime(
  iso: string | undefined,
  includeDate: boolean,
  timeZoneMode: TimeZoneMode = 'local',
  localTimeZone?: string,
): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;

  const isUtc = timeZoneMode === 'utc';
  const m = partsMap(d, {
    ...(includeDate ? { month: 'short', day: 'numeric' } : {}),
    hour: isUtc ? '2-digit' : 'numeric',
    minute: '2-digit',
    ...(isUtc
      ? { hourCycle: 'h23', timeZone: 'UTC' }
      : { timeZoneName: 'short', ...(localTimeZone ? { timeZone: localTimeZone } : {}) }),
  });

  const timeStr = isUtc
    ? `${m.hour ?? '00'}:${m.minute ?? '00'} UTC`
    : `${m.hour ?? '0'}:${m.minute ?? '00'}${m.dayPeriod ? ` ${m.dayPeriod}` : ''}${m.timeZoneName ? ` ${m.timeZoneName}` : ''}`;

  return includeDate ? `${m.month ?? ''} ${m.day ?? ''}, ${timeStr}`.trim() : timeStr;
}

/**
 * Formats an ISO timestamp for UI badges and timeline readouts in either
 * the user's local timezone (with short zone label) or 24-hour UTC.
 */
export function formatTimestampLabel(
  iso: string | undefined,
  timeZoneMode: TimeZoneMode = 'local',
  localTimeZone?: string,
): string {
  return formatDateOrTime(iso, true, timeZoneMode, localTimeZone);
}

/** Formats an ISO timestamp as time-only (e.g. for radar frames) in Local or UTC. */
export function formatTimeOnlyLabel(
  iso: string | undefined,
  timeZoneMode: TimeZoneMode = 'local',
  localTimeZone?: string,
): string {
  return formatDateOrTime(iso, false, timeZoneMode, localTimeZone);
}

/** Returns a concise relative age string (e.g. "just now", "8m ago", "2h ago"). */
export function formatRelativeAge(iso: string | undefined, nowMs = Date.now()): string | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return null;
  const diffMin = Math.max(0, Math.floor((nowMs - ms) / 60_000));
  if (diffMin < 1) return 'just now';
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHours = Math.floor(diffMin / 60);
  if (diffHours < 24) return `${diffHours}h ago`;
  return `${Math.floor(diffHours / 24)}d ago`;
}

/** Returns the browser's short local timezone abbreviation (e.g. "PST", "EST"). */
export function getLocalTimeZoneAbbr(date = new Date(), localTimeZone?: string): string | null {
  const m = partsMap(date, {
    timeZoneName: 'short',
    ...(localTimeZone ? { timeZone: localTimeZone } : {}),
  });
  return m.timeZoneName ?? null;
}
