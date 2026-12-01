import type {
  StateDetailResponse,
  StateWeatherSnapshot,
  TempUnit,
  WeatherDatasetResponse,
} from '../../shared/types';
import {
  cToF,
  convertTemp,
  convertWind,
  degToCompass,
  fToC,
  formatPrecip,
  formatPrecipValue,
  formatWind,
} from '../../shared/units';
import { getWmoInfo } from '../../shared/wmoCodes';
import { resolveStateSlice } from './scales';

export type ExportScope = 'national' | 'custom' | 'state';
export type ExportFormat = 'pdf' | 'csv' | 'json' | 'png';
export type CustomFilterMode = 'states' | 'temperature';
export type TempConditionOperator = 'gt' | 'eq' | 'lt';

export interface ExportFilterConfig {
  mode: CustomFilterMode;
  selectedCodes: string[];
  tempOperator: TempConditionOperator;
  tempValue: string;
}

export interface ResolvedExportSelection {
  states: StateWeatherSnapshot[];
  isFiltered: boolean;
  filterSummary: string | null;
  filenameBase: string;
  emptyReason: string | null;
}

export interface ExportFilterMetadata {
  mode: CustomFilterMode;
  summary: string | null;
  matchedCount: number;
  totalStates: number;
  selectedCodes?: string[];
  temperatureCondition?: {
    operator: TempConditionOperator;
    value: number;
    unit: TempUnit;
  };
}

export type FilteredDatasetPayload = WeatherDatasetResponse & {
  exportFilter?: ExportFilterMetadata;
};

export interface ExportMapPngOptions {
  includedCodes?: ReadonlySet<string>;
  filename?: string;
}

export const DEFAULT_EXPORT_FILTER: ExportFilterConfig = {
  mode: 'states',
  selectedCodes: [],
  tempOperator: 'gt',
  tempValue: '',
};

export const TEMP_OPERATOR_META: Record<
  TempConditionOperator,
  { symbol: string; label: string; slug: string }
> = {
  gt: { symbol: '>', label: 'Greater than', slug: 'gt' },
  eq: { symbol: '=', label: 'Equal to', slug: 'eq' },
  lt: { symbol: '<', label: 'Less than', slug: 'lt' },
};

const FORMULA_PREFIX = /^\s*[=+\-@|]|^[\t\r]/;
const NUMERIC_LITERAL = /^-?\d+(?:\.\d+)?$/;

function escapeCsv(val: string | number | null | undefined): string {
  if (val === null || val === undefined) return '';
  let str = String(val);
  // Neutralize spreadsheet formula injection for non-numeric strings
  if (typeof val === 'string' && FORMULA_PREFIX.test(str) && !NUMERIC_LITERAL.test(str)) {
    str = `'${str}`;
  }
  if (str.includes(',') || str.includes('"') || str.includes('\n') || str.includes('\r')) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function getSortedStates(
  states: Record<string, StateWeatherSnapshot>,
): StateWeatherSnapshot[] {
  return Object.values(states).sort((a, b) => a.name.localeCompare(b.name));
}

export function resolveActiveTimestamp(
  dataset: Pick<WeatherDatasetResponse, 'timelineHours' | 'fetchedAt'>,
  timelineIndex: number,
  useTimeline: boolean,
): string {
  return useTimeline ? dataset.timelineHours[timelineIndex] ?? dataset.fetchedAt : dataset.fetchedAt;
}

export function parseTempThreshold(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const val = Number(trimmed);
  return Number.isFinite(val) ? val : null;
}

export function convertTempThresholdInput(
  raw: string,
  fromUnit: TempUnit,
  toUnit: TempUnit,
): string {
  if (fromUnit === toUnit) return raw;
  const parsed = parseTempThreshold(raw);
  if (parsed === null) return raw;
  const converted = toUnit === 'C' ? fToC(parsed) : cToF(parsed);
  return String(Math.round(converted));
}

export function matchesTempCondition(
  temperatureF: number,
  unit: TempUnit,
  operator: TempConditionOperator,
  threshold: number,
): boolean {
  const displayed = convertTemp(temperatureF, unit);
  switch (operator) {
    case 'gt':
      return displayed > threshold;
    case 'eq':
      return displayed === threshold;
    case 'lt':
      return displayed < threshold;
  }
}

export function getStatesTempRange(
  states: Record<string, StateWeatherSnapshot>,
  unit: TempUnit,
  timelineIndex: number,
  useTimeline: boolean,
): { min: number; max: number } | null {
  let min = Infinity;
  let max = -Infinity;
  for (const snap of Object.values(states)) {
    const slice = resolveStateSlice(snap, timelineIndex, useTimeline);
    const val = convertTemp(slice.temperatureF, unit);
    if (val < min) min = val;
    if (val > max) max = val;
  }
  return Number.isFinite(min) && Number.isFinite(max) ? { min, max } : null;
}

export function resolveExportSelection(
  dataset: WeatherDatasetResponse,
  scope: ExportScope,
  filter: ExportFilterConfig,
  unit: TempUnit,
  timelineIndex: number,
  useTimeline: boolean,
): ResolvedExportSelection {
  const allSorted = getSortedStates(dataset.states);
  if (scope !== 'custom') {
    return {
      states: allSorted,
      isFiltered: false,
      filterSummary: null,
      filenameBase: 'us-50-states-weather',
      emptyReason: null,
    };
  }

  if (filter.mode === 'states') {
    const selectedSet = new Set(filter.selectedCodes);
    const states = allSorted.filter((snap) => selectedSet.has(snap.code));
    const count = states.length;
    return {
      states,
      isFiltered: true,
      filterSummary:
        count === 0
          ? null
          : count === 1
            ? `${states[0]!.name} (${states[0]!.code})`
            : `${count} selected states`,
      filenameBase: `us-states-selected-${count}`,
      emptyReason:
        count === 0 ? 'Select one or more states above to include in your report.' : null,
    };
  }

  const threshold = parseTempThreshold(filter.tempValue);
  if (threshold === null) {
    return {
      states: [],
      isFiltered: true,
      filterSummary: null,
      filenameBase: 'us-states-temp-filter',
      emptyReason: `Enter a temperature value in °${unit} to filter matching states.`,
    };
  }

  const states = allSorted.filter((snap) => {
    const slice = resolveStateSlice(snap, timelineIndex, useTimeline);
    return matchesTempCondition(slice.temperatureF, unit, filter.tempOperator, threshold);
  });
  const op = TEMP_OPERATOR_META[filter.tempOperator];
  const thresholdSlug = String(threshold).replace(/^-/, 'neg').replace(/\./g, '_');

  return {
    states,
    isFiltered: true,
    filterSummary: `Temp ${op.symbol} ${threshold}°${unit}`,
    filenameBase: `us-states-temp-${op.slug}-${thresholdSlug}${unit.toLowerCase()}`,
    emptyReason:
      states.length === 0
        ? `No states have a temperature ${op.label.toLowerCase()} ${threshold}°${unit} for this snapshot.`
        : null,
  };
}

export function buildFilteredDatasetPayload(
  dataset: WeatherDatasetResponse,
  selection: ResolvedExportSelection,
  filter: ExportFilterConfig,
  unit: TempUnit,
): FilteredDatasetPayload {
  if (!selection.isFiltered) return dataset;

  const states: Record<string, StateWeatherSnapshot> = {};
  for (const snap of selection.states) {
    states[snap.code] = snap;
  }

  const threshold = parseTempThreshold(filter.tempValue);
  const exportFilter: ExportFilterMetadata = {
    mode: filter.mode,
    summary: selection.filterSummary,
    matchedCount: selection.states.length,
    totalStates: Object.keys(dataset.states).length,
    ...(filter.mode === 'states'
      ? { selectedCodes: selection.states.map((s) => s.code) }
      : threshold !== null
        ? {
            temperatureCondition: {
              operator: filter.tempOperator,
              value: threshold,
              unit,
            },
          }
        : {}),
  };

  return {
    ...dataset,
    states,
    exportFilter,
  };
}

export function buildStatesCsv(
  dataset: WeatherDatasetResponse,
  unit: TempUnit,
  timelineIndex: number,
  useTimeline: boolean,
  statesOverride?: readonly StateWeatherSnapshot[],
): string {
  const header = [
    'Code',
    'State',
    'City',
    `Temp (${unit})`,
    `Feels Like (${unit})`,
    `High (${unit})`,
    `Low (${unit})`,
    'Condition',
    unit === 'C' ? 'Wind (km/h)' : 'Wind (mph)',
    'Wind Direction',
    'Humidity (%)',
    unit === 'C' ? 'Precip (mm)' : 'Precip (in)',
    unit === 'C' ? 'Precip Total (mm)' : 'Precip Total (in)',
    'Precip Chance (%)',
    'US AQI',
    'UV Index',
    'Timestamp',
  ];

  const ts = resolveActiveTimestamp(dataset, timelineIndex, useTimeline);
  const targetStates = statesOverride ?? getSortedStates(dataset.states);
  const rows = targetStates.map((snap) => {
    const slice = resolveStateSlice(snap, timelineIndex, useTimeline);
    return [
      snap.code,
      snap.name,
      snap.city,
      convertTemp(slice.temperatureF, unit),
      convertTemp(slice.apparentTemperatureF, unit),
      convertTemp(snap.current.tempHighF, unit),
      convertTemp(snap.current.tempLowF, unit),
      getWmoInfo(slice.weatherCode).label,
      convertWind(slice.windSpeedMph, unit),
      degToCompass(slice.windDirectionDeg),
      Math.round(slice.humidity),
      formatPrecipValue(slice.precipitationMm, unit),
      formatPrecipValue(slice.precipitationTotalMm, unit),
      slice.precipitationProb !== null ? Math.round(slice.precipitationProb) : '',
      snap.current.usAqi ?? '',
      snap.current.uvIndex ?? '',
      ts,
    ]
      .map(escapeCsv)
      .join(',');
  });

  return [header.map(escapeCsv).join(','), ...rows].join('\n');
}

export function buildStateDetailCsv(detail: StateDetailResponse, unit: TempUnit): string {
  const header = [
    'State',
    'City',
    'Local Time',
    `Temp (${unit})`,
    `Feels Like (${unit})`,
    `Dew Point (${unit})`,
    'Condition',
    'Humidity (%)',
    'Wind',
    'Wind Dir',
    'Precip',
    'Precip Chance (%)',
    'Pressure (hPa)',
  ];

  const rows = detail.hourly.map((h) =>
    [
      detail.code,
      detail.city,
      h.time,
      convertTemp(h.temperatureF, unit),
      convertTemp(h.apparentTemperatureF, unit),
      convertTemp(h.dewPointF, unit),
      getWmoInfo(h.weatherCode).label,
      Math.round(h.humidity),
      formatWind(h.windSpeedMph, unit),
      degToCompass(h.windDirectionDeg),
      formatPrecip(h.precipitationMm, unit),
      h.precipitationProb !== null ? Math.round(h.precipitationProb) : '',
      h.pressureHpa ?? '',
    ]
      .map(escapeCsv)
      .join(','),
  );

  return [header.map(escapeCsv).join(','), ...rows].join('\n');
}

export function triggerDownload(filename: string, content: BlobPart, mimeType: string): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function exportMapAsPng(
  mapStageEl: HTMLDivElement,
  title: string,
  subtitle: string,
  isDark: boolean,
  options?: ExportMapPngOptions,
): Promise<void> {
  const outW = 1950;
  const headerH = 110;
  const mapH = 1220;
  const outH = headerH + mapH;

  const canvas = document.createElement('canvas');
  canvas.width = outW;
  canvas.height = outH;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas unavailable');

  ctx.fillStyle = isDark ? '#090e1a' : '#f5f7fa';
  ctx.fillRect(0, 0, outW, outH);

  ctx.fillStyle = isDark ? '#f8fafc' : '#0f172a';
  ctx.font = '600 34px -apple-system, BlinkMacSystemFont, Inter, sans-serif';
  ctx.fillText(title, 54, 56);

  ctx.fillStyle = isDark ? '#94a3b8' : '#475569';
  ctx.font = '400 22px -apple-system, BlinkMacSystemFont, Inter, sans-serif';
  ctx.fillText(subtitle, 54, 90);

  const svgs = Array.from(mapStageEl.querySelectorAll<SVGSVGElement>(':scope > svg'));
  const canvases = Array.from(mapStageEl.querySelectorAll<HTMLCanvasElement>(':scope > canvas'));

  const drawSvg = async (svg: SVGSVGElement) => {
    const clone = svg.cloneNode(true) as SVGSVGElement;
    clone.setAttribute('width', String(outW));
    clone.setAttribute('height', String(mapH));
    if (options?.includedCodes) {
      const allowed = options.includedCodes;
      clone.querySelectorAll<SVGElement>('[data-state-code]').forEach((el) => {
        const code = el.getAttribute('data-state-code');
        if (code && !allowed.has(code)) {
          if (el.tagName.toLowerCase() === 'path') {
            el.setAttribute('fill-opacity', '0.16');
            el.setAttribute('stroke-opacity', '0.35');
          } else {
            el.setAttribute('opacity', '0.16');
          }
        }
      });
    }
    const xml = new XMLSerializer().serializeToString(clone);
    const url = URL.createObjectURL(new Blob([xml], { type: 'image/svg+xml;charset=utf-8' }));
    try {
      const img = new Image();
      img.width = outW;
      img.height = mapH;
      await new Promise<void>((resolve, reject) => {
        img.onload = () => resolve();
        img.onerror = () => reject(new Error('SVG rasterize failed'));
        img.src = url;
      });
      ctx.drawImage(img, 0, headerH, outW, mapH);
    } finally {
      URL.revokeObjectURL(url);
    }
  };

  if (svgs[0]) await drawSvg(svgs[0]);
  for (const layerCanvas of canvases) {
    const op = Number(layerCanvas.style.opacity || '1');
    ctx.save();
    ctx.globalAlpha = Number.isFinite(op) ? op : 1;
    ctx.drawImage(layerCanvas, 0, headerH, outW, mapH);
    ctx.restore();
  }
  if (svgs[1]) await drawSvg(svgs[1]);

  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
  if (!blob) throw new Error('PNG encoding failed');
  triggerDownload(options?.filename ?? 'us-weather-station.png', blob, 'image/png');
}
