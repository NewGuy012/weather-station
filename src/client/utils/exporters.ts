import type {
  StateDetailResponse,
  StateForecastSnapshot,
  StateWeatherSnapshot,
  StatesForecastResponse,
  TempUnit,
  TimeZoneMode,
  WeatherAlert,
  WeatherDatasetResponse,
} from '../../shared/types';
import { convertTemp, convertWind, degToCompass, formatPrecipValue } from '../../shared/units';
import { getWmoInfo } from '../../shared/wmoCodes';
import {
  type ForecastDayOffset,
  type ForecastTempMetric,
  formatMatchedChecks,
} from './forecastSearch';
import { MAP_HEIGHT, MAP_WIDTH } from './mapGeometry';
import { resolveStateSlice } from './scales';
import {
  TEMP_OPERATOR_META,
  type TempConditionCombinator,
  type TempConditionOperator,
} from './tempConditions';
import {
  type CustomFilterMode,
  DEFAULT_EXPORT_FILTER,
  type ExportFilterConfig,
  type ResolvedForecastExportDetails,
  type TempFilterSource,
  buildConditionFilenameBase,
  convertExportFilterUnit,
  evaluateSnapshotTempConditions,
  formatThresholdSlug,
  getActiveTempConditions,
  getSortedStates,
  getStatesTempRange,
  resolveActiveTimestamp,
  resolveFilteredMapView,
  resolveForecastExportDetails,
  toForecastMapSnapshot,
  toForecastSearchConfig,
  withTempFilterSource,
} from './tempSearch';

export {
  DEFAULT_EXPORT_FILTER,
  convertExportFilterUnit,
  evaluateSnapshotTempConditions,
  getSortedStates,
  getStatesTempRange,
  resolveActiveTimestamp,
  resolveFilteredMapView,
  resolveForecastExportDetails,
  toForecastSearchConfig,
  withTempFilterSource,
};
export type {
  CustomFilterMode,
  ExportFilterConfig,
  ResolvedForecastExportDetails,
  TempFilterSource,
};

export type ExportScope = 'national' | 'custom' | 'state';
export type ExportFormat = 'pdf' | 'csv' | 'json' | 'png';

export const PNG_HEADER_HEIGHT = 110;
export const PNG_MAP_HEIGHT = 1220;
export const PNG_EXPORT_WIDTH = 1950;
export const PNG_EXPORT_HEIGHT = PNG_HEADER_HEIGHT + PNG_MAP_HEIGHT;

export interface ResolvedExportSelection {
  states: StateWeatherSnapshot[];
  isFiltered: boolean;
  filterSummary: string | null;
  filenameBase: string;
  emptyReason: string | null;
}

interface ExportFilterMetadata {
  mode: CustomFilterMode;
  tempSource?: TempFilterSource;
  summary: string | null;
  matchedCount: number;
  totalStates: number;
  selectedCodes?: string[];
  timestamp?: string;
  temperatureFilter?: {
    combinator: TempConditionCombinator;
    conditions: Array<{
      dayOffset?: ForecastDayOffset;
      date?: string;
      tempMetric?: ForecastTempMetric;
      operator: TempConditionOperator;
      value: number;
      unit: TempUnit;
    }>;
  };
}

type FilteredDatasetPayload =
  | (WeatherDatasetResponse & { exportFilter?: ExportFilterMetadata })
  | {
      source: StatesForecastResponse['source'];
      fetchedAt: string;
      forecastDate: string | null;
      forecastLabel: string | null;
      dates: string[];
      states: Record<string, StateForecastSnapshot>;
      exportFilter: ExportFilterMetadata;
    };

interface ExportMapPngOptions {
  includedCodes?: ReadonlySet<string>;
  filename?: string;
}

export interface ExportContext {
  activeScope: ExportScope;
  showState: boolean;
  activeTimestamp: string;
  selection: ResolvedExportSelection;
  forecastDetails: ResolvedForecastExportDetails | null;
  stateAlerts: WeatherAlert[];
  reportTitle: string;
  previewTitle: string;
  pngTitle: string;
  filenames: { csv: string; json: string; png: string };
}

const FORMULA_PREFIX = /^\s*[=+\-@|]|^[\t\r]/;
const NUMERIC_LITERAL = /^-?\d+(?:\.\d+)?$/;

function escapeCsv(val: string | number | null | undefined): string {
  if (val === null || val === undefined) return '';
  if (typeof val === 'number' && !Number.isFinite(val)) return '';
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

function serializeCsv(
  header: readonly string[],
  rows: ReadonlyArray<ReadonlyArray<string | number | null | undefined>>,
): string {
  const lines = [header.map(escapeCsv).join(',')];
  for (const row of rows) {
    lines.push(row.map(escapeCsv).join(','));
  }
  return lines.join('\n');
}

export function resolveExportSelection(
  dataset: WeatherDatasetResponse,
  scope: ExportScope,
  filter: ExportFilterConfig,
  unit: TempUnit,
  timelineIndex: number,
  useTimeline: boolean,
  forecast: StatesForecastResponse | null = null,
  timeZoneMode: TimeZoneMode = 'local',
  localNow = new Date(),
  precomputedForecastDetails?: ResolvedForecastExportDetails | null,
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

  if (filter.tempSource === 'forecast') {
    if (!forecast) {
      return {
        states: [],
        isFiltered: true,
        filterSummary: null,
        filenameBase: 'us-states-forecast',
        emptyReason: '50-state forecast data is unavailable.',
      };
    }
    const details =
      precomputedForecastDetails !== undefined
        ? precomputedForecastDetails
        : resolveForecastExportDetails(filter, forecast, unit, timeZoneMode, localNow);
    if (!details || !details.previewSlot) {
      return {
        states: [],
        isFiltered: true,
        filterSummary: null,
        filenameBase: 'us-states-forecast',
        emptyReason: `Enter a temperature value in °${unit} to filter forecasted states.`,
      };
    }

    const previewDate = details.previewSlot.date;
    const states = details.rows.map((row) => {
      const existing = dataset.states[row.state.code];
      if (existing) return existing;
      const day = row.dayByDate[previewDate];
      return toForecastMapSnapshot(row.state, day);
    });

    const slugParts = details.evaluation.activeConditions.map(
      (c) =>
        `d${c.dayOffset}-${c.tempMetric}-${TEMP_OPERATOR_META[c.operator].slug}-${formatThresholdSlug(c.threshold)}`,
    );
    const filenameBase =
      slugParts.length > 0
        ? buildConditionFilenameBase(
            'us-states-forecast',
            slugParts,
            details.config.combinator,
            unit,
          )
        : 'us-states-forecast';

    return {
      states,
      isFiltered: true,
      filterSummary: details.evaluation.filterSummary,
      filenameBase,
      emptyReason: details.evaluation.emptyReason,
    };
  }

  const snapshotEval = evaluateSnapshotTempConditions(
    dataset,
    filter,
    unit,
    timelineIndex,
    useTimeline,
  );
  return {
    states: snapshotEval.matches,
    isFiltered: true,
    filterSummary: snapshotEval.filterSummary,
    filenameBase: snapshotEval.filenameBase,
    emptyReason: snapshotEval.emptyReason,
  };
}

export function resolveExportContext(
  dataset: WeatherDatasetResponse,
  scope: ExportScope,
  filter: ExportFilterConfig,
  detail: StateDetailResponse | null,
  alerts: WeatherAlert[],
  unit: TempUnit,
  timelineIndex: number,
  useTimeline: boolean,
  forecast: StatesForecastResponse | null = null,
  timeZoneMode: TimeZoneMode = 'local',
  localNow = new Date(),
): ExportContext {
  const activeScope: ExportScope = scope === 'state' && !detail ? 'national' : scope;
  const showState = activeScope === 'state' && detail !== null;
  const activeTimestamp = resolveActiveTimestamp(dataset, timelineIndex, useTimeline);
  const forecastDetails =
    activeScope === 'custom'
      ? resolveForecastExportDetails(filter, forecast, unit, timeZoneMode, localNow)
      : null;
  const selection = resolveExportSelection(
    dataset,
    activeScope,
    filter,
    unit,
    timelineIndex,
    useTimeline,
    forecast,
    timeZoneMode,
    localNow,
    forecastDetails,
  );
  const stateAlerts = detail?.alerts.length ? detail.alerts : alerts;
  const count = selection.states.length;
  const stateCountLabel = `${count} ${count === 1 ? 'State' : 'States'}`;
  const isForecastMode = Boolean(forecastDetails);

  let reportTitle: string;
  let previewTitle: string;
  let pngTitle: string;
  let filenames: { csv: string; json: string; png: string };

  if (showState) {
    const codeLower = detail.code.toLowerCase().replace(/[^a-z0-9_-]/g, '');
    reportTitle = `${detail.name} (${detail.code}) — ${detail.city}`;
    previewTitle = reportTitle;
    pngTitle = `US Weather Station — ${detail.name} (${detail.code})`;
    filenames = {
      csv: `weather-${codeLower}.csv`,
      json: `weather-${codeLower}.json`,
      png: `weather-${codeLower}-map.png`,
    };
  } else {
    reportTitle = isForecastMode
      ? 'United States Custom Forecast Report'
      : selection.isFiltered
        ? 'United States Custom Weather Report'
        : 'United States 50-State Weather Report';
    previewTitle = isForecastMode
      ? `Custom Forecast Briefing Preview (${stateCountLabel})`
      : activeScope === 'custom'
        ? `Custom Weather Briefing Preview (${stateCountLabel})`
        : '50-State Weather Briefing Preview';
    pngTitle =
      activeScope === 'custom'
        ? `US Weather Station — ${stateCountLabel}${selection.filterSummary ? ` (${selection.filterSummary})` : ''}`
        : 'US Weather Station — 50-State Snapshot';
    filenames = {
      csv: `${selection.filenameBase}.csv`,
      json: `${selection.filenameBase}.json`,
      png: activeScope === 'custom' ? `${selection.filenameBase}.png` : 'us-weather-station.png',
    };
  }

  return {
    activeScope,
    showState,
    activeTimestamp,
    selection,
    forecastDetails,
    stateAlerts,
    reportTitle,
    previewTitle,
    pngTitle,
    filenames,
  };
}

export function buildStateDetailJson(
  detail: StateDetailResponse,
  stateAlerts: readonly WeatherAlert[],
): StateDetailResponse {
  return {
    ...detail,
    alerts: [...stateAlerts],
  };
}

export function buildFilteredDatasetPayload(
  dataset: WeatherDatasetResponse,
  selection: ResolvedExportSelection,
  filter: ExportFilterConfig,
  unit: TempUnit,
  forecast: StatesForecastResponse | null = null,
  timeZoneMode: TimeZoneMode = 'local',
  localNow = new Date(),
  precomputedForecastDetails?: ResolvedForecastExportDetails | null,
  activeTimestamp?: string,
): FilteredDatasetPayload {
  if (!selection.isFiltered) return dataset;

  if (filter.mode === 'temperature' && filter.tempSource === 'forecast') {
    const details =
      precomputedForecastDetails !== undefined
        ? precomputedForecastDetails
        : resolveForecastExportDetails(filter, forecast, unit, timeZoneMode, localNow);
    if (!details) {
      return {
        source: 'open-meteo-forecast',
        fetchedAt: forecast?.fetchedAt ?? dataset.fetchedAt,
        forecastDate: null,
        forecastLabel: null,
        dates: forecast?.dates ?? [],
        states: {},
        exportFilter: {
          mode: 'temperature',
          tempSource: 'forecast',
          summary: selection.filterSummary,
          matchedCount: 0,
          totalStates: forecast ? Object.keys(forecast.states).length : 0,
          selectedCodes: [],
        },
      };
    }
    const states: Record<string, StateForecastSnapshot> = {};
    for (const row of details.rows) {
      states[row.state.code] = row.state;
    }
    const activeConditions = details.evaluation.activeConditions.map((c) => ({
      dayOffset: c.dayOffset,
      date: c.date,
      tempMetric: c.tempMetric,
      operator: c.operator,
      value: c.threshold,
      unit,
    }));

    return {
      source: details.forecast.source,
      fetchedAt: details.forecast.fetchedAt,
      forecastDate: details.previewSlot?.date ?? null,
      forecastLabel: details.previewSlot?.label ?? null,
      dates: details.forecast.dates,
      states,
      exportFilter: {
        mode: 'temperature',
        tempSource: 'forecast',
        summary: selection.filterSummary,
        matchedCount: details.rows.length,
        totalStates: Object.keys(details.forecast.states).length,
        selectedCodes: details.rows.map((r) => r.state.code),
        ...(activeConditions.length > 0
          ? {
              temperatureFilter: {
                combinator: details.config.combinator,
                conditions: activeConditions,
              },
            }
          : {}),
      },
    };
  }

  const states: Record<string, StateWeatherSnapshot> = {};
  for (const snap of selection.states) {
    states[snap.code] = snap;
  }

  const activeConditions =
    filter.mode === 'temperature' ? getActiveTempConditions(filter.tempConditions) : [];
  const selectedCodes = selection.states.map((s) => s.code);
  const exportFilter: ExportFilterMetadata = {
    mode: filter.mode,
    ...(filter.mode === 'temperature' ? { tempSource: 'snapshot' as const } : {}),
    summary: selection.filterSummary,
    matchedCount: selection.states.length,
    totalStates: Object.keys(dataset.states).length,
    selectedCodes,
    ...(activeTimestamp ? { timestamp: activeTimestamp } : {}),
    ...(filter.mode === 'temperature' && activeConditions.length > 0
      ? {
          temperatureFilter: {
            combinator: filter.tempCombinator,
            conditions: activeConditions.map((c) => ({
              operator: c.operator,
              value: c.threshold,
              unit,
            })),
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

export function buildForecastStatesCsv(
  details: ResolvedForecastExportDetails,
  unit: TempUnit,
): string {
  const previewDate = details.previewSlot?.date ?? '';
  const header = [
    'Code',
    'State',
    'City',
    `High (${unit})`,
    `Low (${unit})`,
    `Average (${unit})`,
    `Feels High (${unit})`,
    `Feels Low (${unit})`,
    'Condition',
    unit === 'C' ? 'Max Wind (km/h)' : 'Max Wind (mph)',
    'Wind Direction',
    'Humidity (%)',
    unit === 'C' ? 'Precip Total (mm)' : 'Precip Total (in)',
    'Precip Chance (%)',
    'UV Max',
    'Forecast Date',
    'Matched Conditions',
  ];

  const rows = details.rows.map((row) => {
    const day = row.dayByDate[previewDate];
    return [
      row.state.code,
      row.state.name,
      row.state.city,
      day ? convertTemp(day.tempMaxF, unit) : '',
      day ? convertTemp(day.tempMinF, unit) : '',
      day ? convertTemp(day.tempMeanF, unit) : '',
      day ? convertTemp(day.apparentTempMaxF, unit) : '',
      day ? convertTemp(day.apparentTempMinF, unit) : '',
      day ? getWmoInfo(day.weatherCode).label : '',
      day ? convertWind(day.windSpeedMaxMph, unit) : '',
      day ? degToCompass(day.windDirectionDominantDeg) : '',
      day && day.humidityMean !== null ? Math.round(day.humidityMean) : '',
      day ? formatPrecipValue(day.precipitationSumMm, unit) : '',
      day && day.precipitationProbMax !== null ? Math.round(day.precipitationProbMax) : '',
      day?.uvIndexMax ?? '',
      previewDate,
      formatMatchedChecks(row.checks),
    ];
  });

  return serializeCsv(header, rows);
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
      useTimeline ? '' : convertTemp(snap.current.tempHighF, unit),
      useTimeline ? '' : convertTemp(snap.current.tempLowF, unit),
      getWmoInfo(slice.weatherCode).label,
      convertWind(slice.windSpeedMph, unit),
      degToCompass(slice.windDirectionDeg),
      Math.round(slice.humidity),
      formatPrecipValue(slice.precipitationMm, unit),
      formatPrecipValue(slice.precipitationTotalMm, unit),
      slice.precipitationProb !== null ? Math.round(slice.precipitationProb) : '',
      useTimeline ? '' : (snap.current.usAqi ?? ''),
      useTimeline ? '' : (snap.current.uvIndex ?? ''),
      ts,
    ];
  });

  return serializeCsv(header, rows);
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
    unit === 'C' ? 'Wind (km/h)' : 'Wind (mph)',
    'Wind Dir',
    unit === 'C' ? 'Precip (mm/h)' : 'Precip (in/h)',
    'Precip Chance (%)',
    'Pressure (hPa)',
  ];

  const rows = detail.hourly.map((h) => [
    detail.code,
    detail.city,
    h.time,
    convertTemp(h.temperatureF, unit),
    convertTemp(h.apparentTemperatureF, unit),
    convertTemp(h.dewPointF, unit),
    getWmoInfo(h.weatherCode).label,
    Math.round(h.humidity),
    convertWind(h.windSpeedMph, unit),
    degToCompass(h.windDirectionDeg),
    formatPrecipValue(h.precipitationMm, unit),
    h.precipitationProb !== null ? Math.round(h.precipitationProb) : '',
    h.pressureHpa ?? '',
  ]);

  return serializeCsv(header, rows);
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

export function computePngMapLayout(
  outW = PNG_EXPORT_WIDTH,
  headerH = PNG_HEADER_HEIGHT,
  mapH = PNG_MAP_HEIGHT,
  padLeft = 64,
  padRight = 16,
) {
  const vbX = -padLeft;
  const vbW = MAP_WIDTH + padLeft + padRight;
  const vbH = MAP_HEIGHT;
  const scale = Math.min(outW / vbW, mapH / vbH);
  const svgW = vbW * scale;
  const svgH = vbH * scale;
  const svgX = (outW - svgW) / 2;
  const svgY = headerH + (mapH - svgH) / 2;
  return {
    viewBox: `${vbX} 0 ${vbW} ${vbH}`,
    scale,
    svgX,
    svgY,
    svgW,
    svgH,
    canvasX: svgX + padLeft * scale,
    canvasY: svgY,
    canvasW: MAP_WIDTH * scale,
    canvasH: svgH,
  };
}

export async function exportMapAsPng(
  mapStageEl: HTMLDivElement,
  title: string,
  subtitle: string,
  isDark: boolean,
  options?: ExportMapPngOptions,
): Promise<void> {
  const outW = PNG_EXPORT_WIDTH;
  const outH = PNG_EXPORT_HEIGHT;
  const layout = computePngMapLayout(outW, PNG_HEADER_HEIGHT, PNG_MAP_HEIGHT);

  const canvas = document.createElement('canvas');
  canvas.width = outW;
  canvas.height = outH;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas unavailable');

  ctx.fillStyle = isDark ? '#090e1a' : '#f5f7fa';
  ctx.fillRect(0, 0, outW, outH);

  ctx.fillStyle = isDark ? '#f8fafc' : '#0f172a';
  ctx.font = '600 34px -apple-system, BlinkMacSystemFont, Inter, sans-serif';
  ctx.fillText(title, 54, 56, outW - 108);

  ctx.fillStyle = isDark ? '#94a3b8' : '#475569';
  ctx.font = '400 22px -apple-system, BlinkMacSystemFont, Inter, sans-serif';
  ctx.fillText(subtitle, 54, 90, outW - 108);

  const baseSvg =
    mapStageEl.querySelector<SVGSVGElement>('[data-map-layer="base"]') ??
    mapStageEl.querySelectorAll<SVGSVGElement>(':scope > svg')[0] ??
    null;
  const labelSvg =
    mapStageEl.querySelector<SVGSVGElement>('[data-map-layer="labels"]') ??
    mapStageEl.querySelectorAll<SVGSVGElement>(':scope > svg')[1] ??
    null;
  const explicitCanvases = Array.from(
    mapStageEl.querySelectorAll<HTMLCanvasElement>('[data-map-layer="overlay"]'),
  );
  const canvases =
    explicitCanvases.length > 0
      ? explicitCanvases
      : Array.from(mapStageEl.querySelectorAll<HTMLCanvasElement>(':scope > canvas'));

  const drawSvg = async (svg: SVGSVGElement) => {
    const clone = svg.cloneNode(true) as SVGSVGElement;
    clone.setAttribute('viewBox', layout.viewBox);
    clone.setAttribute('overflow', 'visible');
    clone.setAttribute('width', String(layout.svgW));
    clone.setAttribute('height', String(layout.svgH));
    clone.setAttribute('font-family', '-apple-system, BlinkMacSystemFont, Inter, sans-serif');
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
      img.width = layout.svgW;
      img.height = layout.svgH;
      await new Promise<void>((resolve, reject) => {
        img.onload = () => resolve();
        img.onerror = () => reject(new Error('SVG rasterize failed'));
        img.src = url;
      });
      ctx.drawImage(img, layout.svgX, layout.svgY, layout.svgW, layout.svgH);
    } finally {
      URL.revokeObjectURL(url);
    }
  };

  if (baseSvg) await drawSvg(baseSvg);
  for (const layerCanvas of canvases) {
    if (layerCanvas.width === 0 || layerCanvas.height === 0) continue;
    const op = Number(layerCanvas.style.opacity || '1');
    ctx.save();
    ctx.globalAlpha = Number.isFinite(op) ? op : 1;
    ctx.drawImage(layerCanvas, layout.canvasX, layout.canvasY, layout.canvasW, layout.canvasH);
    ctx.restore();
  }
  if (labelSvg) await drawSvg(labelSvg);

  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
  if (!blob) throw new Error('PNG encoding failed');
  triggerDownload(options?.filename ?? 'us-weather-station.png', blob, 'image/png');
}
