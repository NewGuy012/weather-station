import type {
  ForecastDaySummary,
  StateDetailResponse,
  StateForecastSnapshot,
  StateWeatherSnapshot,
  StatesForecastResponse,
  TempUnit,
  TimeZoneMode,
  WeatherAlert,
  WeatherDatasetResponse,
} from '../../shared/types';
import {
  convertTemp,
  convertWind,
  degToCompass,
  formatPrecip,
  formatPrecipValue,
  formatWind,
} from '../../shared/units';
import { getWmoInfo } from '../../shared/wmoCodes';
import {
  type ForecastDayOffset,
  type ForecastSearchConfig,
  type ForecastSearchEvaluation,
  type ForecastSearchMatch,
  type ForecastTempMetric,
  type ResolvedForecastDaySlot,
  convertForecastSearchUnit,
  evaluateForecastSearch,
} from './forecastSearch';
import { resolveStateSlice } from './scales';
import {
  type ParsedTempCondition,
  TEMP_COMBINATORS,
  TEMP_OPERATORS,
  TEMP_OPERATOR_META,
  type TempCondition,
  type TempConditionCombinator,
  type TempConditionOperator,
  convertTempThresholdInput,
  createTempCondition,
  matchesTempCondition,
  parseTempThreshold,
} from './tempConditions';

export {
  TEMP_COMBINATORS,
  TEMP_OPERATORS,
  TEMP_OPERATOR_META,
  type TempCondition,
  type TempConditionCombinator,
  type TempConditionOperator,
  convertTempThresholdInput,
  createTempCondition,
  matchesTempCondition,
  parseTempThreshold,
};

export type ExportScope = 'national' | 'custom' | 'state';
export type ExportFormat = 'pdf' | 'csv' | 'json' | 'png';
export type CustomFilterMode = 'states' | 'temperature' | 'forecast';

export interface ForecastExportContext {
  forecast: StatesForecastResponse;
  config: ForecastSearchConfig;
  previewOffset: ForecastDayOffset;
  localNowMs?: number;
}

export interface ResolvedForecastExportDetails {
  forecast: StatesForecastResponse;
  config: ForecastSearchConfig;
  evaluation: ForecastSearchEvaluation;
  previewSlot: ResolvedForecastDaySlot | null;
  referencedSlots: ResolvedForecastDaySlot[];
  rows: ForecastSearchMatch[];
  matchedTotalCount: number;
}

export interface ExportFilterConfig {
  mode: CustomFilterMode;
  selectedCodes: string[];
  tempCombinator: TempConditionCombinator;
  tempConditions: TempCondition[];
  forecastContext?: ForecastExportContext;
}

export interface ResolvedExportSelection {
  states: StateWeatherSnapshot[];
  isFiltered: boolean;
  filterSummary: string | null;
  filenameBase: string;
  emptyReason: string | null;
}

interface ExportFilterMetadata {
  mode: CustomFilterMode;
  summary: string | null;
  matchedCount: number;
  totalStates: number;
  selectedCodes?: string[];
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
  | (WeatherDatasetResponse & {
      exportFilter?: ExportFilterMetadata;
    })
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

interface ExportContext {
  activeScope: ExportScope;
  showState: boolean;
  activeTimestamp: string;
  selection: ResolvedExportSelection;
  stateAlerts: WeatherAlert[];
  reportTitle: string;
  previewTitle: string;
  pngTitle: string;
  filenames: { csv: string; json: string; png: string };
}

export const DEFAULT_EXPORT_FILTER: ExportFilterConfig = {
  mode: 'states',
  selectedCodes: [],
  tempCombinator: 'or',
  tempConditions: [{ id: 'tc-1', operator: 'gt', value: '' }],
};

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

export function convertExportFilterUnit(
  filter: ExportFilterConfig,
  fromUnit: TempUnit,
  toUnit: TempUnit,
): ExportFilterConfig {
  if (fromUnit === toUnit) return filter;
  return {
    ...filter,
    tempConditions: filter.tempConditions.map((cond) => ({
      ...cond,
      value: convertTempThresholdInput(cond.value, fromUnit, toUnit),
    })),
    ...(filter.forecastContext
      ? {
          forecastContext: {
            ...filter.forecastContext,
            config: convertForecastSearchUnit(filter.forecastContext.config, fromUnit, toUnit),
          },
        }
      : {}),
  };
}

function getActiveTempConditions(
  conditions: readonly TempCondition[],
): ParsedTempCondition[] {
  const active: ParsedTempCondition[] = [];
  for (const cond of conditions) {
    const threshold = parseTempThreshold(cond.value);
    if (threshold !== null) {
      active.push({ operator: cond.operator, threshold });
    }
  }
  return active;
}

function matchesTempConditions(
  temperatureF: number,
  unit: TempUnit,
  conditions: readonly ParsedTempCondition[],
  combinator: TempConditionCombinator,
): boolean {
  if (conditions.length === 0) return false;
  const check = (c: ParsedTempCondition) =>
    matchesTempCondition(temperatureF, unit, c.operator, c.threshold);
  return combinator === 'and' ? conditions.every(check) : conditions.some(check);
}

function buildConditionFilenameBase(
  prefix: string,
  parts: readonly string[],
  combinator: TempConditionCombinator,
  unit: TempUnit,
  fallbackLabel: string,
): string {
  const full = `${prefix}-${parts.join(`-${combinator}-`)}${unit.toLowerCase()}`;
  return parts.length > 3 || full.length > 80
    ? `${prefix}-${parts.length}-${fallbackLabel}-${combinator}-${unit.toLowerCase()}`
    : full;
}

function formatThresholdSlug(threshold: number): string {
  return String(threshold)
    .replace(/^-/, 'neg')
    .replace(/\./g, '_')
    .replace(/[^a-zA-Z0-9_-]/g, '-');
}

export function resolveForecastExportDetails(
  filter: ExportFilterConfig,
  unit: TempUnit,
  timeZoneMode: TimeZoneMode = 'local',
): ResolvedForecastExportDetails | null {
  if (filter.mode !== 'forecast' || !filter.forecastContext) return null;
  const { forecast, config, previewOffset, localNowMs } = filter.forecastContext;
  const localNow = localNowMs !== undefined ? new Date(localNowMs) : new Date();
  const evaluation = evaluateForecastSearch(forecast, config, unit, localNow, timeZoneMode);
  const slotByOffset = new Map(evaluation.slots.map((s) => [s.offset, s]));
  const referencedSlots = evaluation.referencedOffsets
    .map((offset) => slotByOffset.get(offset))
    .filter((s): s is ResolvedForecastDaySlot => Boolean(s));
  const previewSlot =
    slotByOffset.get(previewOffset) ??
    referencedSlots[referencedSlots.length - 1] ??
    evaluation.slots[0] ??
    null;

  const selectedSet = new Set(filter.selectedCodes);
  const rows = evaluation.matches.filter((m) => selectedSet.has(m.state.code));

  return {
    forecast,
    config,
    evaluation,
    previewSlot,
    referencedSlots,
    rows,
    matchedTotalCount: evaluation.matches.length,
  };
}

function toExportSnapshotFallback(
  state: StateForecastSnapshot,
  day?: ForecastDaySummary,
): StateWeatherSnapshot {
  const tempF = day?.tempMaxF ?? 0;
  return {
    code: state.code,
    name: state.name,
    city: state.city,
    lat: state.lat,
    lon: state.lon,
    timezone: state.timezone,
    current: {
      temperatureF: tempF,
      apparentTemperatureF: day?.apparentTempMaxF ?? tempF,
      humidity: day?.humidityMean ?? 50,
      dewPointF: tempF,
      precipitationMm: 0,
      precipitationProb: day?.precipitationProbMax ?? null,
      precipitationTotalMm: day?.precipitationSumMm ?? 0,
      precipitationProbMax: day?.precipitationProbMax ?? null,
      windSpeedMph: day?.windSpeedMaxMph ?? 0,
      windGustMph: null,
      windDirectionDeg: day?.windDirectionDominantDeg ?? 0,
      pressureHpa: null,
      cloudCoverPct: null,
      weatherCode: day?.weatherCode ?? 0,
      uvIndex: day?.uvIndexMax ?? null,
      usAqi: null,
      tempHighF: day?.tempMaxF ?? tempF,
      tempLowF: day?.tempMinF ?? tempF,
    },
    timeline: [],
  };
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
  timeZoneMode: TimeZoneMode = 'local',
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

  if (filter.mode === 'forecast') {
    const details = resolveForecastExportDetails(filter, unit, timeZoneMode);
    if (!details || !details.previewSlot) {
      return {
        states: [],
        isFiltered: true,
        filterSummary: null,
        filenameBase: 'us-states-forecast',
        emptyReason: 'Run a search in Swimming Creatures Mode to populate forecast export data.',
      };
    }

    const previewDate = details.previewSlot.date;
    const states = details.rows.map((row) => {
      const existing = dataset.states[row.state.code];
      if (existing) return existing;
      const day = row.dayByDate[previewDate];
      return toExportSnapshotFallback(row.state, day);
    });

    const firstRowChecks = details.evaluation.matches[0]?.checks ?? [];
    const slugParts =
      firstRowChecks.length > 0
        ? firstRowChecks.map(
            (c) =>
              `d${c.dayOffset}-${c.tempMetric}-${TEMP_OPERATOR_META[c.operator].slug}-${formatThresholdSlug(c.threshold)}`,
          )
        : details.config.conditions
            .map((c) => {
              const t = parseTempThreshold(c.value);
              return t === null
                ? null
                : `d${c.dayOffset}-${c.tempMetric}-${TEMP_OPERATOR_META[c.operator].slug}-${formatThresholdSlug(t)}`;
            })
            .filter((s): s is string => Boolean(s));

    const filenameBase =
      slugParts.length > 0
        ? buildConditionFilenameBase(
            'us-states-forecast',
            slugParts,
            details.config.combinator,
            unit,
            'conds',
          )
        : 'us-states-forecast';

    const emptyReason =
      details.evaluation.activeConditionCount === 0 || details.matchedTotalCount === 0
        ? details.evaluation.emptyReason
        : states.length === 0
          ? 'Select one or more matched states above to include in your report.'
          : null;

    return {
      states,
      isFiltered: true,
      filterSummary: details.evaluation.filterSummary,
      filenameBase,
      emptyReason,
    };
  }

  const activeConditions = getActiveTempConditions(filter.tempConditions);
  if (activeConditions.length === 0) {
    return {
      states: [],
      isFiltered: true,
      filterSummary: null,
      filenameBase: 'us-states-temp-filter',
      emptyReason: `Enter a temperature value in °${unit} to filter matching states.`,
    };
  }

  const combinator = filter.tempCombinator;
  const states = allSorted.filter((snap) => {
    const slice = resolveStateSlice(snap, timelineIndex, useTimeline);
    return matchesTempConditions(slice.temperatureF, unit, activeConditions, combinator);
  });

  const joinerSymbol = combinator === 'and' ? ' AND ' : ' OR ';
  const joinerWords = combinator === 'and' ? ' and ' : ' or ';
  const summaryParts = activeConditions.map(
    (c) => `${TEMP_OPERATOR_META[c.operator].symbol} ${c.threshold}°${unit}`,
  );
  const slugParts = activeConditions.map(
    (c) => `${TEMP_OPERATOR_META[c.operator].slug}-${formatThresholdSlug(c.threshold)}`,
  );
  const reasonParts = activeConditions.map(
    (c) => `${TEMP_OPERATOR_META[c.operator].label.toLowerCase()} ${c.threshold}°${unit}`,
  );
  const filenameBase = buildConditionFilenameBase(
    'us-states-temp',
    slugParts,
    combinator,
    unit,
    'conds',
  );

  return {
    states,
    isFiltered: true,
    filterSummary: `Temp ${summaryParts.join(joinerSymbol)}`,
    filenameBase,
    emptyReason:
      states.length === 0
        ? `No states have a temperature ${reasonParts.join(joinerWords)} for this snapshot.`
        : null,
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
  timeZoneMode: TimeZoneMode = 'local',
): ExportContext {
  const activeScope: ExportScope = scope === 'state' && !detail ? 'national' : scope;
  const showState = activeScope === 'state' && detail !== null;
  const activeTimestamp = resolveActiveTimestamp(dataset, timelineIndex, useTimeline);
  const selection = resolveExportSelection(
    dataset,
    activeScope,
    filter,
    unit,
    timelineIndex,
    useTimeline,
    timeZoneMode,
  );
  const stateAlerts = detail?.alerts.length ? detail.alerts : alerts;
  const count = selection.states.length;
  const stateCountLabel = `${count} ${count === 1 ? 'State' : 'States'}`;
  const isForecastMode = activeScope === 'custom' && filter.mode === 'forecast' && Boolean(filter.forecastContext);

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
      ? `Swimming Creatures Forecast Preview (${stateCountLabel})`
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
    stateAlerts,
    reportTitle,
    previewTitle,
    pngTitle,
    filenames,
  };
}

export function buildFilteredDatasetPayload(
  dataset: WeatherDatasetResponse,
  selection: ResolvedExportSelection,
  filter: ExportFilterConfig,
  unit: TempUnit,
  timeZoneMode: TimeZoneMode = 'local',
): FilteredDatasetPayload {
  if (!selection.isFiltered) return dataset;

  if (filter.mode === 'forecast') {
    const details = resolveForecastExportDetails(filter, unit, timeZoneMode);
    if (details) {
      const states: Record<string, StateForecastSnapshot> = {};
      for (const row of details.rows) {
        states[row.state.code] = row.state;
      }
      const slotByOffset = new Map(details.evaluation.slots.map((s) => [s.offset, s]));
      const activeConditions = details.config.conditions
        .map((c) => {
          const threshold = parseTempThreshold(c.value);
          const slot = slotByOffset.get(c.dayOffset);
          if (threshold === null || !slot) return null;
          return {
            dayOffset: c.dayOffset,
            date: slot.date,
            tempMetric: c.tempMetric,
            operator: c.operator,
            value: threshold,
            unit,
          };
        })
        .filter((c): c is NonNullable<typeof c> => Boolean(c));

      return {
        source: details.forecast.source,
        fetchedAt: details.forecast.fetchedAt,
        forecastDate: details.previewSlot?.date ?? null,
        forecastLabel: details.previewSlot?.label ?? null,
        dates: details.forecast.dates,
        states,
        exportFilter: {
          mode: 'forecast',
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
  }

  const states: Record<string, StateWeatherSnapshot> = {};
  for (const snap of selection.states) {
    states[snap.code] = snap;
  }

  const activeConditions =
    filter.mode === 'temperature' ? getActiveTempConditions(filter.tempConditions) : [];
  const exportFilter: ExportFilterMetadata = {
    mode: filter.mode,
    summary: selection.filterSummary,
    matchedCount: selection.states.length,
    totalStates: Object.keys(dataset.states).length,
    ...(filter.mode === 'states'
      ? { selectedCodes: selection.states.map((s) => s.code) }
      : activeConditions.length > 0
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
    'Wind',
    'Wind Dir',
    'Precip',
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
    formatWind(h.windSpeedMph, unit),
    degToCompass(h.windDirectionDeg),
    formatPrecip(h.precipitationMm, unit),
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
  ctx.fillText(title, 54, 56, outW - 108);

  ctx.fillStyle = isDark ? '#94a3b8' : '#475569';
  ctx.font = '400 22px -apple-system, BlinkMacSystemFont, Inter, sans-serif';
  ctx.fillText(subtitle, 54, 90, outW - 108);

  const svgs = Array.from(mapStageEl.querySelectorAll<SVGSVGElement>(':scope > svg'));
  const canvases = Array.from(mapStageEl.querySelectorAll<HTMLCanvasElement>(':scope > canvas'));

  const drawSvg = async (svg: SVGSVGElement) => {
    const clone = svg.cloneNode(true) as SVGSVGElement;
    clone.setAttribute('width', String(outW));
    clone.setAttribute('height', String(mapH));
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
    if (layerCanvas.width === 0 || layerCanvas.height === 0) continue;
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
