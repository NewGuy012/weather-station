import type { HistoricalPreset } from './types';
import { toNullProto } from './units';

export const HISTORICAL_PRESETS: HistoricalPreset[] = [
  {
    id: 'recent-nov-2026',
    label: 'Recent 5-Day US Archive',
    subtitle: 'Nov 15 – Nov 19, 2026 • Full 50-state baseline',
    startDate: '2026-11-15',
    endDate: '2026-11-19',
    defaultFrameIndex: 30,
  },
  {
    id: 'jan-2024-arctic',
    label: 'Jan 2024 Arctic Outbreak',
    subtitle: 'Jan 13 – Jan 16, 2024 • Coast-to-coast polar plunge',
    startDate: '2024-01-13',
    endDate: '2024-01-16',
    defaultFrameIndex: 14,
  },
  {
    id: 'jul-2023-heat',
    label: 'July 2023 Heat Dome',
    subtitle: 'Jul 17 – Jul 20, 2023 • Historic Southwest & Plains heat',
    startDate: '2023-07-17',
    endDate: '2023-07-20',
    defaultFrameIndex: 15,
  },
  {
    id: 'feb-2021-freeze',
    label: 'Feb 2021 Deep Freeze',
    subtitle: 'Feb 14 – Feb 17, 2021 • Historic Texas & Central US freeze',
    startDate: '2021-02-14',
    endDate: '2021-02-17',
    defaultFrameIndex: 14,
  },
  {
    id: 'oct-2012-sandy',
    label: 'Oct 2012 Superstorm Sandy',
    subtitle: 'Oct 28 – Oct 30, 2012 • Historic East Coast landfall',
    startDate: '2012-10-28',
    endDate: '2012-10-30',
    defaultFrameIndex: 15,
  },
];

export const DEFAULT_HISTORICAL_PRESET = HISTORICAL_PRESETS[0]!;

export const PRESET_BY_ID: Record<string, HistoricalPreset> = toNullProto(
  Object.fromEntries(HISTORICAL_PRESETS.map((p) => [p.id, p])),
);

export function findHistoricalPresetByRange(
  startDate: string,
  endDate: string,
): HistoricalPreset | undefined {
  return HISTORICAL_PRESETS.find((p) => p.startDate === startDate && p.endDate === endDate);
}

export const MIN_ARCHIVE_DATE = '1940-01-01';
const MAX_HISTORICAL_SPAN_DAYS = 10;

export function isoDateDaysAgo(daysAgo: number): string {
  return new Date(Date.now() - daysAgo * 86_400_000).toISOString().slice(0, 10);
}

export function isValidArchiveDate(value: string | null | undefined): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  if (value < MIN_ARCHIVE_DATE || value > isoDateDaysAgo(-2)) return false;
  const [y = 0, m = 1, d = 1] = value.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

export function validateArchiveDateRange(startDate: string, endDate: string): string | null {
  if (!isValidArchiveDate(startDate)) {
    return `Invalid startDate (expected YYYY-MM-DD from ${MIN_ARCHIVE_DATE} to 2 days ahead)`;
  }
  if (!isValidArchiveDate(endDate)) {
    return `Invalid endDate (expected YYYY-MM-DD from ${MIN_ARCHIVE_DATE} to 2 days ahead)`;
  }
  if (startDate > endDate) return 'startDate must be before or equal to endDate';
  const span = Math.round(
    (Date.parse(`${endDate}T00:00:00Z`) - Date.parse(`${startDate}T00:00:00Z`)) / 86_400_000,
  );
  if (span > MAX_HISTORICAL_SPAN_DAYS) {
    return `Historical range cannot exceed ${MAX_HISTORICAL_SPAN_DAYS + 1} calendar days`;
  }
  return null;
}
