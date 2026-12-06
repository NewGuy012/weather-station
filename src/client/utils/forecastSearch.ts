import type {
  ForecastDaySummary,
  StateForecastSnapshot,
  StatesForecastResponse,
  TempUnit,
  TimeZoneMode,
} from '../../shared/types';
import { convertTemp } from '../../shared/units';
import {
  type ForecastDayOffset,
  type ForecastTempMetric,
  TEMP_OPERATOR_META,
  type TempConditionCombinator,
  type TempConditionOperator,
  convertConditionsUnit,
  getCombinatorJoiners,
  matchesTempCondition,
  nextConditionId,
  parseTempThreshold,
} from './tempConditions';
import { formatUtcDateLabel } from './time';

export type { ForecastDayOffset, ForecastTempMetric };

export interface ForecastTempCondition {
  id: string;
  dayOffset: ForecastDayOffset;
  tempMetric: ForecastTempMetric;
  operator: TempConditionOperator;
  value: string;
}

export interface ForecastSearchConfig {
  combinator: TempConditionCombinator;
  conditions: ForecastTempCondition[];
}

export interface ResolvedForecastDaySlot {
  offset: ForecastDayOffset;
  date: string;
  shortLabel: string;
  dateLabel: string;
  label: string;
}

export interface ForecastConditionCheck {
  conditionId: string;
  dayOffset: ForecastDayOffset;
  date: string;
  dayShortLabel: string;
  tempMetric: ForecastTempMetric;
  operator: TempConditionOperator;
  threshold: number;
  observedTempF: number | null;
  observedTemp: number | null;
  matched: boolean;
}

export interface ForecastSearchMatch {
  state: StateForecastSnapshot;
  dayByDate: Record<string, ForecastDaySummary>;
  checks: ForecastConditionCheck[];
}

export interface ForecastSearchEvaluation {
  slots: ResolvedForecastDaySlot[];
  matches: ForecastSearchMatch[];
  activeConditionCount: number;
  hasAnyInput: boolean;
  filterSummary: string | null;
  emptyReason: string | null;
  referencedOffsets: ForecastDayOffset[];
}

export interface ForecastSearchExample {
  id: string;
  title: string;
  subtitle: string;
  combinator: TempConditionCombinator;
  conditions: Array<Omit<ForecastTempCondition, 'id'>>;
}

export const FORECAST_DAY_OFFSETS: readonly ForecastDayOffset[] = [0, 1, 2, 3];
export const FORECAST_TEMP_METRICS: readonly ForecastTempMetric[] = ['max', 'min', 'mean'];

export const FORECAST_METRIC_META: Record<
  ForecastTempMetric,
  { label: string; shortLabel: string; compactLabel: string }
> = {
  max: { label: 'Daily High', shortLabel: 'High', compactLabel: 'Hi' },
  min: { label: 'Daily Low', shortLabel: 'Low', compactLabel: 'Lo' },
  mean: { label: 'Daily Average', shortLabel: 'Avg', compactLabel: 'Avg' },
};

export function createForecastCondition(
  overrides: Partial<Omit<ForecastTempCondition, 'id'>> = {},
): ForecastTempCondition {
  return {
    id: nextConditionId('fc'),
    dayOffset: overrides.dayOffset ?? 3,
    tempMetric: overrides.tempMetric ?? 'max',
    operator: overrides.operator ?? 'gt',
    value: overrides.value ?? '',
  };
}

export function formatMatchedChecks(checks: readonly ForecastConditionCheck[]): string {
  return checks
    .filter((c) => c.matched)
    .map(
      (c) =>
        `${c.dayShortLabel} ${FORECAST_METRIC_META[c.tempMetric].compactLabel} ${c.observedTemp ?? '—'}°`,
    )
    .join(', ');
}

export const DEFAULT_FORECAST_SEARCH_CONFIG: ForecastSearchConfig = {
  combinator: 'and',
  conditions: [
    {
      id: 'fc-1',
      dayOffset: 3,
      tempMetric: 'max',
      operator: 'gt',
      value: '',
    },
  ],
};

export function getForecastSearchExamples(unit: TempUnit): ForecastSearchExample[] {
  const hot85 = unit === 'C' ? '29' : '85';
  const freeze32 = unit === 'C' ? '0' : '32';
  const warm80 = unit === 'C' ? '27' : '80';
  const chilly35 = unit === 'C' ? '2' : '35';
  const cool60 = unit === 'C' ? '16' : '60';
  const mild70 = unit === 'C' ? '21' : '70';
  const u = `°${unit}`;

  return [
    {
      id: 'hot-3d',
      title: `Hot in 3 days (> ${hot85}${u})`,
      subtitle: `+3d High > ${hot85}${u}`,
      combinator: 'and',
      conditions: [{ dayOffset: 3, tempMetric: 'max', operator: 'gt', value: hot85 }],
    },
    {
      id: 'freeze-1d',
      title: `Freezing tomorrow (≤ ${freeze32}${u})`,
      subtitle: `+1d Low ≤ ${freeze32}${u}`,
      combinator: 'and',
      conditions: [{ dayOffset: 1, tempMetric: 'min', operator: 'lte', value: freeze32 }],
    },
    {
      id: 'extremes-3d',
      title: `Warm or freezing in 3 days`,
      subtitle: `+3d High > ${warm80}${u} OR +3d Low < ${chilly35}${u}`,
      combinator: 'or',
      conditions: [
        { dayOffset: 3, tempMetric: 'max', operator: 'gt', value: warm80 },
        { dayOffset: 3, tempMetric: 'min', operator: 'lt', value: chilly35 },
      ],
    },
    {
      id: 'warming-trend',
      title: `Warming trend (+1d to +3d)`,
      subtitle: `+1d High < ${cool60}${u} AND +3d High > ${mild70}${u}`,
      combinator: 'and',
      conditions: [
        { dayOffset: 1, tempMetric: 'max', operator: 'lt', value: cool60 },
        { dayOffset: 3, tempMetric: 'max', operator: 'gt', value: mild70 },
      ],
    },
  ];
}

function formatCalendarIsoDate(date: Date, timeZoneMode: TimeZoneMode = 'local'): string {
  if (timeZoneMode === 'utc') {
    return date.toISOString().slice(0, 10);
  }
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function addDaysToIsoDate(isoDate: string, days: number): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(isoDate)) return null;
  const [y, m, d] = isoDate.split('-').map(Number);
  if (!y || !m || !d) return null;
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return Number.isNaN(dt.getTime()) ? null : dt.toISOString().slice(0, 10);
}

function buildForecastDaySlot(offset: ForecastDayOffset, date: string): ResolvedForecastDaySlot {
  const dateLabel = formatUtcDateLabel(date, 'full');
  const shortLabel = offset === 0 ? 'Today' : `+${offset}d`;
  const prefixLabel =
    offset === 0 ? 'Today' : offset === 1 ? 'Tomorrow (+1d)' : `+${offset} Days`;
  return {
    offset,
    date,
    shortLabel,
    dateLabel,
    label: `${prefixLabel} • ${dateLabel}`,
  };
}

export function resolveForecastDaySlots(
  forecast: Pick<StatesForecastResponse, 'dates' | 'fetchedAt'>,
  localNow = new Date(),
  timeZoneMode: TimeZoneMode = 'local',
): ResolvedForecastDaySlot[] {
  const uniqueDates = Array.from(new Set(forecast.dates)).sort((a, b) => a.localeCompare(b));
  if (uniqueDates.length === 0) return [];
  const dateSet = new Set(uniqueDates);

  const hasWindow = (anchor: string): string[] | null => {
    const windowDates: string[] = [];
    for (const offset of FORECAST_DAY_OFFSETS) {
      const next = addDaysToIsoDate(anchor, offset);
      if (!next || !dateSet.has(next)) return null;
      windowDates.push(next);
    }
    return windowDates;
  };

  const candidates: string[] = [formatCalendarIsoDate(localNow, timeZoneMode)];
  const fetchedDt = new Date(forecast.fetchedAt);
  if (!Number.isNaN(fetchedDt.getTime())) {
    candidates.push(formatCalendarIsoDate(fetchedDt, timeZoneMode));
  }
  const fetchedUtcDate = forecast.fetchedAt.slice(0, 10);
  if (/^\d{4}-\d{2}-\d{2}$/.test(fetchedUtcDate)) {
    candidates.push(fetchedUtcDate);
  }

  for (const candidate of candidates) {
    const matchedWindow = hasWindow(candidate);
    if (matchedWindow) {
      return matchedWindow.map((date, idx) => buildForecastDaySlot(idx as ForecastDayOffset, date));
    }
  }

  // Fallback for fixtures or edge rollovers: skip yesterday when past_days=1 (6-day payload)
  const fallbackDates =
    uniqueDates.length >= 5 ? uniqueDates.slice(1, 5) : uniqueDates.slice(0, 4);
  return fallbackDates.map((date, idx) => buildForecastDaySlot(idx as ForecastDayOffset, date));
}

export function convertForecastSearchUnit(
  config: ForecastSearchConfig,
  fromUnit: TempUnit,
  toUnit: TempUnit,
): ForecastSearchConfig {
  if (fromUnit === toUnit) return config;
  return {
    ...config,
    conditions: convertConditionsUnit(config.conditions, fromUnit, toUnit),
  };
}

export function getForecastMetricTempF(
  day: ForecastDaySummary,
  metric: ForecastTempMetric,
): number {
  switch (metric) {
    case 'max':
      return day.tempMaxF;
    case 'min':
      return day.tempMinF;
    case 'mean':
      return day.tempMeanF;
  }
}

export function getForecastTempRange(
  forecast: StatesForecastResponse,
  date: string,
  metric: ForecastTempMetric,
  unit: TempUnit,
): { min: number; max: number } | null {
  let min = Infinity;
  let max = -Infinity;
  for (const snap of Object.values(forecast.states)) {
    const day = snap.days.find((d) => d.date === date);
    if (!day) continue;
    const val = convertTemp(getForecastMetricTempF(day, metric), unit);
    if (val < min) min = val;
    if (val > max) max = val;
  }
  return Number.isFinite(min) && Number.isFinite(max) ? { min, max } : null;
}

export function evaluateForecastSearch(
  forecast: StatesForecastResponse,
  config: ForecastSearchConfig,
  unit: TempUnit,
  localNow = new Date(),
  timeZoneMode: TimeZoneMode = 'local',
): ForecastSearchEvaluation {
  const slots = resolveForecastDaySlots(forecast, localNow, timeZoneMode);
  const slotByOffset = new Map<ForecastDayOffset, ResolvedForecastDaySlot>(
    slots.map((s) => [s.offset, s]),
  );

  const hasAnyInput = config.conditions.some((c) => c.value.trim().length > 0);
  const parsedConditions: Array<{
    cond: ForecastTempCondition;
    slot: ResolvedForecastDaySlot;
    threshold: number;
  }> = [];

  for (const cond of config.conditions) {
    const threshold = parseTempThreshold(cond.value);
    const slot = slotByOffset.get(cond.dayOffset);
    if (threshold !== null && slot) {
      parsedConditions.push({ cond, slot, threshold });
    }
  }

  const referencedSet = new Set<ForecastDayOffset>();
  for (const item of parsedConditions) {
    referencedSet.add(item.slot.offset);
  }
  if (referencedSet.size === 0) {
    const fallbackOffset = config.conditions[0]?.dayOffset ?? 3;
    if (slotByOffset.has(fallbackOffset)) referencedSet.add(fallbackOffset);
    else if (slots[0]) referencedSet.add(slots[0].offset);
  }
  const referencedOffsets = Array.from(referencedSet).sort((a, b) => a - b);

  if (parsedConditions.length === 0) {
    return {
      slots,
      matches: [],
      activeConditionCount: 0,
      hasAnyInput,
      filterSummary: null,
      emptyReason: `Enter a temperature threshold in °${unit} to search forecasted states.`,
      referencedOffsets,
    };
  }

  const sortedStates = Object.values(forecast.states).sort((a, b) => a.name.localeCompare(b.name));
  const matches: ForecastSearchMatch[] = [];

  for (const state of sortedStates) {
    const dayByDate: Record<string, ForecastDaySummary> = Object.create(null);
    for (const day of state.days) {
      dayByDate[day.date] = day;
    }

    const checks: ForecastConditionCheck[] = parsedConditions.map(({ cond, slot, threshold }) => {
      const day = dayByDate[slot.date];
      const observedTempF = day ? getForecastMetricTempF(day, cond.tempMetric) : null;
      const observedTemp = observedTempF !== null ? convertTemp(observedTempF, unit) : null;
      const matched =
        observedTempF !== null &&
        matchesTempCondition(observedTempF, unit, cond.operator, threshold);

      return {
        conditionId: cond.id,
        dayOffset: slot.offset,
        date: slot.date,
        dayShortLabel: slot.shortLabel,
        tempMetric: cond.tempMetric,
        operator: cond.operator,
        threshold,
        observedTempF,
        observedTemp,
        matched,
      };
    });

    const isMatch =
      config.combinator === 'and'
        ? checks.every((c) => c.matched)
        : checks.some((c) => c.matched);
    if (isMatch) {
      matches.push({ state, dayByDate, checks });
    }
  }

  const { symbol: joinerSymbol, words: joinerWords } = getCombinatorJoiners(config.combinator);
  const summaryParts = parsedConditions.map(
    ({ cond, slot, threshold }) =>
      `${slot.shortLabel} ${FORECAST_METRIC_META[cond.tempMetric].shortLabel} ${TEMP_OPERATOR_META[cond.operator].symbol} ${threshold}°${unit}`,
  );
  const reasonParts = parsedConditions.map(
    ({ cond, slot, threshold }) =>
      `${slot.shortLabel} ${FORECAST_METRIC_META[cond.tempMetric].label.toLowerCase()} ${TEMP_OPERATOR_META[cond.operator].label.toLowerCase()} ${threshold}°${unit}`,
  );

  return {
    slots,
    matches,
    activeConditionCount: parsedConditions.length,
    hasAnyInput,
    filterSummary: summaryParts.join(joinerSymbol),
    emptyReason:
      matches.length === 0
        ? `No states match ${reasonParts.join(joinerWords)}.`
        : null,
    referencedOffsets,
  };
}
