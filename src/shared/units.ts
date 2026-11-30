import type { TempUnit } from './types';

export function fToC(tempF: number): number {
  return ((tempF - 32) * 5) / 9;
}

export function convertTemp(tempF: number, unit: TempUnit): number {
  return Math.round(unit === 'C' ? fToC(tempF) : tempF);
}

export function formatTemp(tempF: number, unit: TempUnit, includeUnit = false): string {
  const rounded = convertTemp(tempF, unit);
  return includeUnit ? `${rounded}°${unit}` : `${rounded}°`;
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
  return unit === 'C' ? safe.toFixed(1) : (safe / 25.4).toFixed(2);
}

/** Trace-safe display value for precipitation (avoids showing "0.00" for light rain in inches). */
export function formatPrecipDisplay(mm: number, unit: TempUnit): string {
  if (!Number.isFinite(mm) || mm < 0.05) return '0';
  if (unit === 'C') return mm >= 10 ? mm.toFixed(1).replace(/\.0$/, '') : mm.toFixed(1);
  const inches = mm / 25.4;
  return inches < 0.01 ? '<0.01' : inches.toFixed(2);
}

export function formatPrecip(mm: number, unit: TempUnit, includeUnit = true): string {
  const val = formatPrecipDisplay(mm, unit);
  return includeUnit ? `${val} ${unit === 'C' ? 'mm' : 'in'}` : val;
}

export function formatPrecipRate(mm: number, unit: TempUnit, includeUnit = true): string {
  const val = formatPrecipDisplay(mm, unit);
  return includeUnit ? `${val} ${unit === 'C' ? 'mm/h' : 'in/h'}` : val;
}

export function formatPrecipCompact(mm: number, unit: TempUnit): string {
  if (!Number.isFinite(mm) || mm < 0.05) return unit === 'C' ? '0mm' : '0"';
  if (unit === 'C') return `${mm >= 10 ? Math.round(mm) : mm.toFixed(1)}mm`;
  const inches = mm / 25.4;
  return inches < 0.01 ? '<.01"' : `${inches.toFixed(2)}"`;
}

export function formatPrecipProb(prob: number | null | undefined): string | null {
  if (typeof prob !== 'number' || !Number.isFinite(prob)) return null;
  return `${Math.round(Math.max(0, Math.min(100, prob)))}%`;
}

export function degToCompass(deg: number): string {
  const dirs = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
  const idx = Math.round((((deg % 360) + 360) % 360) / 22.5) % 16;
  return dirs[idx] ?? 'N';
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

export function uvCategory(uv: number | null): string {
  if (uv === null || !Number.isFinite(uv)) return 'N/A';
  if (uv < 3) return 'Low';
  if (uv < 6) return 'Moderate';
  if (uv < 8) return 'High';
  if (uv < 11) return 'Very High';
  return 'Extreme';
}
