import type {
  ForecastDaySummary,
  StateForecastSnapshot,
  StateWeatherSnapshot,
  StatesForecastResponse,
  TempUnit,
  TimeZoneMode,
  WeatherDatasetResponse,
} from '../../shared/types';
import { convertTemp } from '../../shared/units';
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
import { resolveStateSlice } from './scales';
import {
  type ParsedTempCondition,
  TEMP_OPERATOR_META,
  type TempCondition,
  type TempConditionCombinator,
  convertConditionsUnit,
  getCombinatorJoiners,
  matchesTempCondition,
  parseTempThreshold,
} from './tempConditions';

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

export const DEFAULT_EXPORT_FILTER: ExportFilterConfig = {
  mode: 'states',
  selectedCodes: [],
  tempSource: 'snapshot',
  tempCombinator: 'or',
  tempConditions: [{ id: 'tc-1', operator: 'gt', value: '' }],
};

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
  return useTimeline
    ? (dataset.timelineHours[timelineIndex] ?? dataset.fetchedAt)
    : dataset.fetchedAt;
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

export function getActiveTempConditions(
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

export function buildConditionFilenameBase(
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

export function formatThresholdSlug(threshold: number): string {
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

export function resolvePreferredTempMetric(
  config: ForecastSearchConfig,
  previewOffset: ForecastDayOffset | undefined,
): ForecastTempMetric {
  const matchingConds = config.conditions.filter(
    (c) =>
      c.value.trim().length > 0 && (previewOffset === undefined || c.dayOffset === previewOffset),
  );
  const firstMetric = matchingConds[0]?.tempMetric;
  if (firstMetric && matchingConds.every((c) => c.tempMetric === firstMetric)) {
    return firstMetric;
  }
  return config.conditions[0]?.tempMetric ?? 'max';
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

export function toForecastMapSnapshot(
  state: StateForecastSnapshot,
  day?: ForecastDaySummary,
  baseSnap?: StateWeatherSnapshot,
  metricKey: ForecastTempMetric = 'max',
): StateWeatherSnapshot {
  const tempF = day
    ? getForecastMetricTempF(day, metricKey)
    : (baseSnap?.current.temperatureF ?? 0);
  const apparentF = day
    ? metricKey === 'min'
      ? day.apparentTempMinF
      : metricKey === 'mean'
        ? Math.round((day.apparentTempMaxF + day.apparentTempMinF) / 2)
        : day.apparentTempMaxF
    : (baseSnap?.current.apparentTemperatureF ?? tempF);
  return {
    code: state.code,
    name: state.name,
    city: state.city,
    lat: state.lat,
    lon: state.lon,
    timezone: state.timezone,
    // Keep live-only fields (AQI, pressure, cloud cover, hourly precip rate) null on future forecast days
    current: {
      temperatureF: tempF,
      apparentTemperatureF: apparentF,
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

export interface ResolvedFilteredMapView {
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
  if (effectiveFilter.tempSource === 'forecast') {
    const details = resolveForecastExportDetails(
      effectiveFilter,
      forecast,
      unit,
      timeZoneMode,
      localNow,
    );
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
    const previewDate = details.previewSlot?.date;
    // Use one uniform metric across matched states so the choropleth color scale stays consistent
    const uniformMetric = resolvePreferredTempMetric(details.config, details.previewSlot?.offset);
    for (const row of details.rows) {
      const day = previewDate ? row.dayByDate[previewDate] : undefined;
      states[row.state.code] = toForecastMapSnapshot(
        row.state,
        day,
        dataset.states[row.state.code],
        uniformMetric,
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

  const snapshotEval = evaluateSnapshotTempConditions(
    dataset,
    effectiveFilter,
    unit,
    timelineIndex,
    useTimeline,
  );
  const states: Record<string, StateWeatherSnapshot> = {};
  for (const snap of snapshotEval.matches) {
    states[snap.code] = snap;
  }
  return {
    states,
    matchedCount: snapshotEval.matches.length,
    totalCount: Object.keys(dataset.states).length,
    filterSummary: snapshotEval.filterSummary,
    forecastDetails: null,
    emptyReason: snapshotEval.emptyReason,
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

export interface SnapshotTempEvaluation {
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
