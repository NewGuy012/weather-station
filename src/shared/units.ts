import type { TempUnit, WeatherAlert } from './types';

export const TRACE_PRECIP_MM = 0.05;
export const MM_PER_INCH = 25.4;

export function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

export function round1(val: number): number {
  return Math.round(val * 10) / 10;
}

export function parseIsoMs(iso: string | undefined): number | null {
  if (!iso) return null;
  const normalized = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}Z$/.test(iso) ? `${iso.slice(0, -1)}:00Z` : iso;
  const ms = Date.parse(normalized);
  return Number.isFinite(ms) ? ms : null;
}

export function toNullProto<T extends object>(obj: T): T {
  return Object.assign(Object.create(null) as T, obj);
}

const ALERT_SEVERITY_RANK: Record<WeatherAlert['severity'], number> = toNullProto({
  Extreme: 0,
  Severe: 1,
  Moderate: 2,
  Minor: 3,
  Unknown: 4,
});

export function compareWeatherAlerts(
  a: Pick<WeatherAlert, 'severity' | 'effective' | 'event'>,
  b: Pick<WeatherAlert, 'severity' | 'effective' | 'event'>,
): number {
  const sevDiff = (ALERT_SEVERITY_RANK[a.severity] ?? 4) - (ALERT_SEVERITY_RANK[b.severity] ?? 4);
  if (sevDiff !== 0) return sevDiff;
  const aMs = parseIsoMs(a.effective);
  const bMs = parseIsoMs(b.effective);
  const timeDiff =
    aMs !== null && bMs !== null ? bMs - aMs : b.effective.localeCompare(a.effective);
  return timeDiff || a.event.localeCompare(b.event);
}

export function isStaleResponse(
  data: { stale?: boolean; warnings?: readonly unknown[] } | null | undefined,
): boolean {
  return Boolean(data?.stale || data?.warnings?.includes('stale-cache'));
}

export function fToC(tempF: number): number {
  return ((tempF - 32) * 5) / 9;
}

export function cToF(tempC: number): number {
  return (tempC * 9) / 5 + 32;
}

export function convertTemp(tempF: number, unit: TempUnit): number {
  return Math.round(unit === 'C' ? fToC(tempF) : tempF);
}

export function formatTemp(tempF: number, unit: TempUnit, includeUnit = false): string {
  const rounded = convertTemp(tempF, unit);
  return includeUnit ? `${rounded}°${unit}` : `${rounded}°`;
}

export function convertTempDelta(deltaF: number, unit: TempUnit): number {
  const rounded = Math.round(unit === 'C' ? (deltaF * 5) / 9 : deltaF);
  return rounded === 0 ? 0 : rounded;
}

export function formatTempDelta(deltaF: number, unit: TempUnit, includeUnit = false): string {
  const val = convertTempDelta(deltaF, unit);
  const sign = val > 0 ? '+' : '';
  return includeUnit ? `${sign}${val}°${unit}` : `${sign}${val}°`;
}

export function convertWind(mph: number, unit: TempUnit): number {
  return Math.round(unit === 'C' ? mph * 1.60934 : mph);
}

export function formatWind(mph: number, unit: TempUnit, includeUnit = true): string {
  const val = convertWind(mph, unit);
  return includeUnit ? `${val} ${unit === 'C' ? 'km/h' : 'mph'}` : `${val}`;
}

/** Numeric precipitation value (for CSV exports and data tables). */
export function formatPrecipValue(mm: number, unit: TempUnit): string {
  const safe = Number.isFinite(mm) ? Math.max(0, mm) : 0;
  return unit === 'C' ? safe.toFixed(1) : (safe / MM_PER_INCH).toFixed(2);
}

/** Trace-safe precipitation display (avoids "0.00" for light rain in inches). */
export function formatPrecipDisplay(mm: number, unit: TempUnit): string {
  if (!Number.isFinite(mm) || mm < TRACE_PRECIP_MM) return '0';
  if (unit === 'C') {
    const rounded = round1(mm);
    return rounded >= 10 ? rounded.toFixed(1).replace(/\.0$/, '') : rounded.toFixed(1);
  }
  const inches = mm / MM_PER_INCH;
  return inches < 0.01 ? '<0.01' : inches.toFixed(2);
}

export function formatPrecip(mm: number, unit: TempUnit, includeUnit = true): string {
  const val = formatPrecipDisplay(mm, unit);
  return includeUnit ? `${val} ${unit === 'C' ? 'mm' : 'in'}` : val;
}

export function formatPrecipRate(mm: number, unit: TempUnit, includeUnit = true): string {
  return includeUnit ? `${formatPrecip(mm, unit)}/h` : formatPrecipDisplay(mm, unit);
}

export function formatPrecipCompact(mm: number, unit: TempUnit): string {
  if (!Number.isFinite(mm) || mm < TRACE_PRECIP_MM) return unit === 'C' ? '0mm' : '0"';
  if (unit === 'C') return `${round1(mm) >= 10 ? Math.round(mm) : mm.toFixed(1)}mm`;
  const inches = mm / MM_PER_INCH;
  return inches < 0.01 ? '<.01"' : `${inches.toFixed(2)}"`;
}

export function formatPercent(val: number | null | undefined): string | null {
  if (typeof val !== 'number' || !Number.isFinite(val)) return null;
  return `${Math.round(clamp(val, 0, 100))}%`;
}

export const formatPrecipProb = formatPercent;

const COMPASS_DIRS = [
  'N',
  'NNE',
  'NE',
  'ENE',
  'E',
  'ESE',
  'SE',
  'SSE',
  'S',
  'SSW',
  'SW',
  'WSW',
  'W',
  'WNW',
  'NW',
  'NNW',
] as const;

export function degToCompass(deg: number): string {
  const idx = Math.round((((deg % 360) + 360) % 360) / 22.5) % 16;
  return COMPASS_DIRS[idx] ?? 'N';
}

export function aqiCategory(aqi: number | null): { label: string; color: string } {
  if (aqi === null || !Number.isFinite(aqi)) return { label: 'N/A', color: '#94A3B8' };
  if (aqi <= 50) return { label: 'Good', color: '#10B981' };
  if (aqi <= 100) return { label: 'Moderate', color: '#F59E0B' };
  if (aqi <= 150) return { label: 'Sensitive', color: '#F97316' };
  if (aqi <= 200) return { label: 'Unhealthy', color: '#EF4444' };
  if (aqi <= 300) return { label: 'Very Unhealthy', color: '#8B5CF6' };
  return { label: 'Hazardous', color: '#991B1B' };
}

export function formatUv(uv: number): string {
  return uv.toFixed(1).replace(/\.0$/, '');
}

export function uvCategory(uv: number | null): string {
  if (uv === null || !Number.isFinite(uv)) return 'N/A';
  if (uv < 3) return 'Low';
  if (uv < 6) return 'Moderate';
  if (uv < 8) return 'High';
  if (uv < 11) return 'Very High';
  return 'Extreme';
}
