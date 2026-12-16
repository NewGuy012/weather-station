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
  evaluateForecastSearch,
  getForecastMetricTempF,
} from './forecastSearch';
import { MAP_HEIGHT, MAP_WIDTH } from './mapGeometry';
import { resolveStateSlice } from './scales';
import {
  type ParsedTempCondition,
  TEMP_OPERATOR_META,
  type TempCondition,
  type TempConditionCombinator,
  type TempConditionOperator,
  convertConditionsUnit,
  getCombinatorJoiners,
  matchesTempCondition,
  parseTempThreshold,
} from './tempConditions';

export type ExportScope = 'national' | 'custom' | 'state';
export type ExportFormat = 'pdf' | 'csv' | 'json' | 'png';
export type CustomFilterMode = 'states' | 'temperature';
export type TempFilterSource = 'snapshot' | 'forecast';

export interface ResolvedForecastExportDetails {
  forecast: StatesForecastResponse;
  config: ForecastSearchConfig;
  evaluation: ForecastSearchEvaluation;
  previewSlot: ResolvedForecastDaySlot | null;
  referencedSlots: ResolvedForecastDaySlot[];
  rows: ForecastSearchMatch[];
}

export interface ExportFilterConfig {
  mode: CustomFilterMode;
  selectedCodes: string[];
  tempSource?: TempFilterSource;
  tempCombinator: TempConditionCombinator;
  tempConditions: TempCondition[];
  forecastPreviewOffset?: ForecastDayOffset;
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
  tempSource?: TempFilterSource;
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
  forecastDetails: ResolvedForecastExportDetails | null;
  stateAlerts: WeatherAlert[];
  reportTitle: string;
  previewTitle: string;
  pngTitle: string;
  filenames: { csv: string; json: string; png: string };
}

export const DEFAULT_EXPORT_FILTER: ExportFilterConfig = {
  mode: 'states',
  selectedCodes: [],
  tempSource: 'snapshot',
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
    tempConditions: convertConditionsUnit(filter.tempConditions, fromUnit, toUnit),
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
): string {
  const full = `${prefix}-${parts.join(`-${combinator}-`)}${unit.toLowerCase()}`;
  return parts.length > 3 || full.length > 80
    ? `${prefix}-${parts.length}-conds-${combinator}-${unit.toLowerCase()}`
    : full;
}

function formatThresholdSlug(threshold: number): string {
  return String(threshold)
    .replace(/^-/, 'neg')
    .replace(/\./g, '_')
    .replace(/[^a-zA-Z0-9_-]/g, '-');
}

export function withTempFilterSource(
  filter: ExportFilterConfig,
  nextSource: TempFilterSource,
): ExportFilterConfig {
  return {
    ...filter,
    tempSource: nextSource,
    ...(nextSource === 'forecast'
      ? {
          forecastPreviewOffset: filter.forecastPreviewOffset ?? 3,
          tempConditions: filter.tempConditions.map((c) => ({
            ...c,
            dayOffset: c.dayOffset ?? 3,
            tempMetric: c.tempMetric ?? 'max',
          })),
        }
      : {}),
  };
}

export function toForecastSearchConfig(filter: ExportFilterConfig): ForecastSearchConfig {
  return {
    combinator: filter.tempCombinator,
    conditions: filter.tempConditions.map((cond) => ({
      id: cond.id,
      dayOffset: cond.dayOffset ?? 3,
      tempMetric: cond.tempMetric ?? 'max',
      operator: cond.operator,
      value: cond.value,
    })),
  };
}

export function resolveForecastExportDetails(
  filter: ExportFilterConfig,
  forecast: StatesForecastResponse | null | undefined,
  unit: TempUnit,
  timeZoneMode: TimeZoneMode = 'local',
  localNow = new Date(),
): ResolvedForecastExportDetails | null {
  if (filter.mode !== 'temperature' || filter.tempSource !== 'forecast' || !forecast) {
    return null;
  }
  const config = toForecastSearchConfig(filter);
  const evaluation = evaluateForecastSearch(forecast, config, unit, localNow, timeZoneMode);
  const slotByOffset = new Map(evaluation.slots.map((s) => [s.offset, s]));
  const referencedSlots = evaluation.referencedOffsets
    .map((offset) => slotByOffset.get(offset))
    .filter((s): s is ResolvedForecastDaySlot => Boolean(s));
  const previewSlot =
    (filter.forecastPreviewOffset !== undefined
      ? referencedSlots.find((s) => s.offset === filter.forecastPreviewOffset)
      : undefined) ??
    referencedSlots[referencedSlots.length - 1] ??
    evaluation.slots[0] ??
    null;

  return {
    forecast,
    config,
    evaluation,
    previewSlot,
    referencedSlots,
    rows: evaluation.matches,
  };
}

function toForecastMapSnapshot(
  state: StateForecastSnapshot,
  day?: ForecastDaySummary,
  baseSnap?: StateWeatherSnapshot,
  metricKey: ForecastTempMetric = 'max',
): StateWeatherSnapshot {
  const tempF = day
    ? getForecastMetricTempF(day, metricKey)
    : baseSnap?.current.temperatureF ?? 0;
  const apparentF = day
    ? metricKey === 'min'
      ? day.apparentTempMinF
      : metricKey === 'mean'
        ? Math.round((day.apparentTempMaxF + day.apparentTempMinF) / 2)
        : day.apparentTempMaxF
    : baseSnap?.current.apparentTemperatureF ?? tempF;
  return {
    code: state.code,
    name: state.name,
    city: state.city,
    lat: state.lat,
    lon: state.lon,
    timezone: state.timezone,
    current: {
      temperatureF: tempF,
      apparentTemperatureF: apparentF,
      humidity: day?.humidityMean ?? baseSnap?.current.humidity ?? 50,
      dewPointF: baseSnap?.current.dewPointF ?? tempF,
      precipitationMm: day?.precipitationSumMm ?? baseSnap?.current.precipitationMm ?? 0,
      precipitationProb:
        day?.precipitationProbMax ?? baseSnap?.current.precipitationProb ?? null,
      precipitationTotalMm:
        day?.precipitationSumMm ?? baseSnap?.current.precipitationTotalMm ?? 0,
      precipitationProbMax:
        day?.precipitationProbMax ?? baseSnap?.current.precipitationProbMax ?? null,
      windSpeedMph: day?.windSpeedMaxMph ?? baseSnap?.current.windSpeedMph ?? 0,
      windGustMph: null,
      windDirectionDeg:
        day?.windDirectionDominantDeg ?? baseSnap?.current.windDirectionDeg ?? 0,
      pressureHpa: baseSnap?.current.pressureHpa ?? null,
      cloudCoverPct: baseSnap?.current.cloudCoverPct ?? null,
      weatherCode: day?.weatherCode ?? baseSnap?.current.weatherCode ?? 0,
      uvIndex: day?.uvIndexMax ?? baseSnap?.current.uvIndex ?? null,
      usAqi: baseSnap?.current.usAqi ?? null,
      tempHighF: day?.tempMaxF ?? baseSnap?.current.tempHighF ?? tempF,
      tempLowF: day?.tempMinF ?? baseSnap?.current.tempLowF ?? tempF,
    },
    timeline: [],
  };
}

interface ResolvedFilteredMapView {
  states: Record<string, StateWeatherSnapshot>;
  matchedCount: number;
  totalCount: number;
  filterSummary: string | null;
  forecastDetails: ResolvedForecastExportDetails | null;
  emptyReason: string | null;
}

export function resolveFilteredMapView(
  dataset: WeatherDatasetResponse,
  filter: ExportFilterConfig,
  unit: TempUnit,
  timelineIndex: number,
  useTimeline: boolean,
  forecast: StatesForecastResponse | null = null,
  timeZoneMode: TimeZoneMode = 'local',
  localNow = new Date(),
): ResolvedFilteredMapView {
  const effectiveFilter: ExportFilterConfig =
    filter.mode === 'temperature' ? filter : { ...filter, mode: 'temperature' };
  const details = resolveForecastExportDetails(
    effectiveFilter,
    forecast,
    unit,
    timeZoneMode,
    localNow,
  );
  if (effectiveFilter.tempSource === 'forecast') {
    if (!details) {
      return {
        states: {},
        matchedCount: 0,
        totalCount: Object.keys(dataset.states).length,
        filterSummary: null,
        forecastDetails: null,
        emptyReason: '50-state forecast data is unavailable.',
      };
    }
    const states: Record<string, StateWeatherSnapshot> = {};
    const previewOffset = details.previewSlot?.offset;
    const previewDate = details.previewSlot?.date;
    for (const row of details.rows) {
      const slotCheck =
        row.checks.find((c) => c.matched && c.dayOffset === previewOffset) ??
        row.checks.find((c) => c.dayOffset === previewOffset) ??
        row.checks.find((c) => c.matched);
      const metricKey: ForecastTempMetric = slotCheck?.tempMetric ?? 'max';
      const day = previewDate ? row.dayByDate[previewDate] : undefined;
      states[row.state.code] = toForecastMapSnapshot(
        row.state,
        day,
        dataset.states[row.state.code],
        metricKey,
      );
    }
    return {
      states,
      matchedCount: details.rows.length,
      totalCount: Object.keys(details.forecast.states).length,
      filterSummary: details.evaluation.filterSummary,
      forecastDetails: details,
      emptyReason: details.evaluation.emptyReason,
    };
  }

  const snapshotFilter: ExportFilterConfig = {
    ...effectiveFilter,
    mode: 'temperature',
    tempSource: 'snapshot',
  };
  const selection = resolveExportSelection(
    dataset,
    'custom',
    snapshotFilter,
    unit,
    timelineIndex,
    useTimeline,
    null,
    timeZoneMode,
    localNow,
  );
  const states: Record<string, StateWeatherSnapshot> = {};
  for (const snap of selection.states) {
    states[snap.code] = snap;
  }
  return {
    states,
    matchedCount: selection.states.length,
    totalCount: Object.keys(dataset.states).length,
    filterSummary: selection.filterSummary,
    forecastDetails: null,
    emptyReason: selection.emptyReason,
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

interface SnapshotTempEvaluation {
  matches: StateWeatherSnapshot[];
  activeConditionCount: number;
  filterSummary: string | null;
  filenameBase: string;
  emptyReason: string | null;
}

export function evaluateSnapshotTempConditions(
  dataset: WeatherDatasetResponse,
  filter: ExportFilterConfig,
  unit: TempUnit,
  timelineIndex: number,
  useTimeline: boolean,
): SnapshotTempEvaluation {
  const allSorted = getSortedStates(dataset.states);
  const activeConditions = getActiveTempConditions(filter.tempConditions);
  if (activeConditions.length === 0) {
    return {
      matches: [],
      activeConditionCount: 0,
      filterSummary: null,
      filenameBase: 'us-states-temp-filter',
      emptyReason: `Enter a temperature value in °${unit} to filter matching states.`,
    };
  }

  const combinator = filter.tempCombinator;
  const matches = allSorted.filter((snap) => {
    const slice = resolveStateSlice(snap, timelineIndex, useTimeline);
    return matchesTempConditions(slice.temperatureF, unit, activeConditions, combinator);
  });

  const { symbol: joinerSymbol, words: joinerWords } = getCombinatorJoiners(combinator);
  const summaryParts = activeConditions.map(
    (c) => `${TEMP_OPERATOR_META[c.operator].symbol} ${c.threshold}°${unit}`,
  );
  const slugParts = activeConditions.map(
    (c) => `${TEMP_OPERATOR_META[c.operator].slug}-${formatThresholdSlug(c.threshold)}`,
  );
  const reasonParts = activeConditions.map(
    (c) => `${TEMP_OPERATOR_META[c.operator].label.toLowerCase()} ${c.threshold}°${unit}`,
  );

  return {
    matches,
    activeConditionCount: activeConditions.length,
    filterSummary: `Temp ${summaryParts.join(joinerSymbol)}`,
    filenameBase: buildConditionFilenameBase('us-states-temp', slugParts, combinator, unit),
    emptyReason:
      matches.length === 0
        ? `No states have a temperature ${reasonParts.join(joinerWords)} for this snapshot.`
        : null,
  };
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

export function buildFilteredDatasetPayload(
  dataset: WeatherDatasetResponse,
  selection: ResolvedExportSelection,
  filter: ExportFilterConfig,
  unit: TempUnit,
  forecast: StatesForecastResponse | null = null,
  timeZoneMode: TimeZoneMode = 'local',
  localNow = new Date(),
): FilteredDatasetPayload {
  if (!selection.isFiltered) return dataset;

  const details = resolveForecastExportDetails(filter, forecast, unit, timeZoneMode, localNow);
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

export function computePngMapLayout(
  outW = 1950,
  headerH = 110,
  mapH = 1220,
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
  const outW = 1950;
  const headerH = 110;
  const mapH = 1220;
  const outH = headerH + mapH;
  const layout = computePngMapLayout(outW, headerH, mapH);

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

  if (svgs[0]) await drawSvg(svgs[0]);
  for (const layerCanvas of canvases) {
    if (layerCanvas.width === 0 || layerCanvas.height === 0) continue;
    const op = Number(layerCanvas.style.opacity || '1');
    ctx.save();
    ctx.globalAlpha = Number.isFinite(op) ? op : 1;
    ctx.drawImage(layerCanvas, layout.canvasX, layout.canvasY, layout.canvasW, layout.canvasH);
    ctx.restore();
  }
  if (svgs[1]) await drawSvg(svgs[1]);

  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
  if (!blob) throw new Error('PNG encoding failed');
  triggerDownload(options?.filename ?? 'us-weather-station.png', blob, 'image/png');
}
