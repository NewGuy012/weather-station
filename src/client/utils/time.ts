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
