import { setBoundedLru, touchLru } from '../../shared/lru';
import type { TimeZoneMode } from '../../shared/types';

const MAX_FORMATTER_CACHE = 32;
const formatterCache = new Map<string, Intl.DateTimeFormat>();

function getFormatter(key: string, options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const hit = formatterCache.get(key);
  if (hit) {
    touchLru(formatterCache, key, hit);
    return hit;
  }
  let fmt: Intl.DateTimeFormat;
  try {
    fmt = new Intl.DateTimeFormat('en-US', options);
  } catch {
    const { timeZone: _ignored, ...fallbackOpts } = options;
    fmt = new Intl.DateTimeFormat('en-US', fallbackOpts);
  }
  setBoundedLru(formatterCache, key, fmt, MAX_FORMATTER_CACHE);
  return fmt;
}

function partsMap(
  date: Date,
  key: string,
  options: Intl.DateTimeFormatOptions,
): Partial<Record<Intl.DateTimeFormatPartTypes, string>> {
  const map: Partial<Record<Intl.DateTimeFormatPartTypes, string>> = {};
  for (const part of getFormatter(key, options).formatToParts(date)) {
    if (!map[part.type]) map[part.type] = part.value;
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
  const key = `${includeDate ? 'd' : 't'}:${timeZoneMode}:${localTimeZone ?? ''}`;
  const m = partsMap(d, key, {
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

export function formatTimestampLabel(
  iso: string | undefined,
  timeZoneMode: TimeZoneMode = 'local',
  localTimeZone?: string,
): string {
  return formatDateOrTime(iso, true, timeZoneMode, localTimeZone);
}

export function formatTimeOnlyLabel(
  iso: string | undefined,
  timeZoneMode: TimeZoneMode = 'local',
  localTimeZone?: string,
): string {
  return formatDateOrTime(iso, false, timeZoneMode, localTimeZone);
}

export function formatHourShort(iso: string): string {
  const h = Number(iso.slice(11, 13));
  if (Number.isNaN(h)) return iso.slice(11, 16);
  if (h === 0) return '12a';
  if (h === 12) return '12p';
  return h > 12 ? `${h - 12}p` : `${h}a`;
}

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

export function getLocalTimeZoneAbbr(date = new Date(), localTimeZone?: string): string | null {
  const m = partsMap(date, `tz:${localTimeZone ?? ''}`, {
    timeZoneName: 'short',
    ...(localTimeZone ? { timeZone: localTimeZone } : {}),
  });
  return m.timeZoneName ?? null;
}

const UTC_DATE_FORMATS: Record<'full' | 'weekday' | 'monthDay', Intl.DateTimeFormatOptions> = {
  full: { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' },
  weekday: { weekday: 'short', timeZone: 'UTC' },
  monthDay: { month: 'short', day: 'numeric', timeZone: 'UTC' },
};

export function formatUtcDateLabel(
  isoDate: string,
  variant: 'full' | 'weekday' | 'monthDay',
): string {
  const date = new Date(`${isoDate}T12:00:00Z`);
  if (Number.isNaN(date.getTime())) return isoDate;
  return getFormatter(`utcDate:${variant}`, UTC_DATE_FORMATS[variant]).format(date);
}

function parseIsoMs(iso: string | undefined): number | null {
  if (!iso) return null;
  const normalized = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}Z$/.test(iso)
    ? `${iso.slice(0, -1)}:00Z`
    : iso;
  const ms = Date.parse(normalized);
  return Number.isFinite(ms) ? ms : null;
}

/** Find the timeline frame index closest to a reference ISO timestamp (defaults to now). */
export function findNearestTimelineIndex(
  timelineHours: readonly string[],
  referenceIso?: string,
): number {
  if (timelineHours.length === 0) return 0;
  const refMs = parseIsoMs(referenceIso) ?? Date.now();
  let bestIdx = 0;
  let bestDiff = Infinity;
  for (let i = 0; i < timelineHours.length; i++) {
    const ms = parseIsoMs(timelineHours[i]);
    if (ms === null) continue;
    const diff = Math.abs(ms - refMs);
    if (diff < bestDiff) {
      bestDiff = diff;
      bestIdx = i;
    }
  }
  return bestIdx;
}

/** Format a compact relative hour offset label (e.g., "Now", "+6h", "-2h"). */
export function formatRelativeHoursOffset(
  targetIso: string | undefined,
  referenceIso: string | undefined,
): string | null {
  const targetMs = parseIsoMs(targetIso);
  const refMs = parseIsoMs(referenceIso);
  if (targetMs === null || refMs === null) return null;
  const diffHours = Math.round((targetMs - refMs) / 3_600_000);
  if (diffHours === 0) return 'Now';
  return diffHours > 0 ? `+${diffHours}h` : `${diffHours}h`;
}

/** Map a UTC timeline timestamp onto an hourly series expressed in a location timezone. */
export function findMatchingHourlyIndex(
  hourly: ReadonlyArray<{ time: string }>,
  targetUtcIso: string | undefined,
  locationTimeZone = 'UTC',
): number | null {
  if (hourly.length === 0 || !targetUtcIso) return null;
  const ms = parseIsoMs(targetUtcIso);
  if (ms === null) return null;

  const tz = hourly[0]?.time.endsWith('Z') ? 'UTC' : locationTimeZone || 'UTC';
  let localHourKey: string;
  try {
    const parts = partsMap(new Date(ms), `hourKey:${tz}`, {
      timeZone: tz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      hourCycle: 'h23',
    });
    if (!parts.year || !parts.month || !parts.day || !parts.hour) return null;
    const hour = parts.hour === '24' ? '00' : parts.hour;
    localHourKey = `${parts.year}-${parts.month}-${parts.day}T${hour}`;
  } catch {
    return null;
  }

  const exact = hourly.findIndex((pt) => pt.time.startsWith(localHourKey));
  if (exact >= 0) return exact;

  const firstKey = hourly[0]!.time.slice(0, 13);
  const lastKey = hourly[hourly.length - 1]!.time.slice(0, 13);
  if (localHourKey < firstKey || localHourKey > lastKey) return null;

  // Handle DST spring-forward gaps where the exact local wall-clock hour does not exist
  for (let i = 0; i < hourly.length; i++) {
    if (hourly[i]!.time.slice(0, 13) >= localHourKey) return i;
  }
  return hourly.length - 1;
}
