import {
  ArrowUpRight,
  CalendarSearch,
  ChevronDown,
  ChevronRight,
  Download,
  MapPinned,
  Plus,
  RefreshCw,
  X,
} from './Icons';
import { useMemo, useState } from 'react';
import type {
  ForecastDaySummary,
  StatesForecastResponse,
  TempUnit,
  TimeZoneMode,
} from '../../shared/types';
import {
  TRACE_PRECIP_MM,
  convertTemp,
  degToCompass,
  formatPrecip,
  formatPrecipProb,
  formatTemp,
  formatWind,
  isStaleResponse,
  uvCategory,
} from '../../shared/units';
import { getWmoInfo } from '../../shared/wmoCodes';
import {
  TEMP_COMBINATORS,
  TEMP_OPERATORS,
  TEMP_OPERATOR_META,
  type TempConditionOperator,
} from '../utils/tempConditions';
import {
  FORECAST_DAY_OFFSETS,
  FORECAST_METRIC_META,
  FORECAST_TEMP_METRICS,
  type ForecastDayOffset,
  type ForecastSearchConfig,
  type ForecastSearchMatch,
  type ForecastTempCondition,
  type ForecastTempMetric,
  type ResolvedForecastDaySlot,
  createForecastCondition,
  evaluateForecastSearch,
  getForecastMetricTempF,
  getForecastSearchExamples,
  getForecastTempRange,
} from '../utils/forecastSearch';
import { formatTimestampLabel } from '../utils/time';
import { useDismiss } from '../utils/useDismiss';
import { CircularProgress } from './CircularProgress';
import { WeatherIcon } from './WeatherIcon';

type SortColumn = 'name' | 'temp' | 'precip' | 'wind' | 'humidity' | 'uv';
type SortDirection = 'asc' | 'desc';

interface ForecastSearchModalProps {
  open: boolean;
  onClose: () => void;
  config: ForecastSearchConfig;
  onConfigChange: (next: ForecastSearchConfig) => void;
  forecast: StatesForecastResponse | null;
  isLoading: boolean;
  error: string | null;
  onRefresh: () => void;
  unit: TempUnit;
  timeZoneMode?: TimeZoneMode;
  referenceNow?: Date;
  onSelectState: (code: string) => void;
  onViewOnMap?: (previewOffset: ForecastDayOffset) => void;
  onExport?: (previewOffset: ForecastDayOffset) => void;
}

const pillClass = (active: boolean, extra = '') =>
  `cursor-pointer rounded-lg transition ${extra} ${
    active
      ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-700 dark:text-white'
      : 'text-slate-500 hover:text-slate-700 dark:text-slate-400 dark:hover:text-slate-200'
  }`;

const secondaryBtnClass =
  'cursor-pointer rounded-lg border border-slate-200 bg-white px-2.5 py-1 font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-40 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700';

const selectClass =
  'h-8 w-full cursor-pointer appearance-none rounded-lg border border-slate-200 bg-slate-50/90 pr-7 pl-2.5 text-xs font-medium text-slate-800 transition hover:border-slate-300 focus:border-sky-500 focus:outline-none dark:border-slate-700 dark:bg-slate-800/80 dark:text-slate-100 dark:hover:border-slate-600 dark:[color-scheme:dark]';

function resolvePreferredTempMetric(
  config: ForecastSearchConfig,
  previewOffset: ForecastDayOffset | undefined,
): ForecastTempMetric {
  const matchingConds = config.conditions.filter(
    (c) => c.value.trim().length > 0 && (previewOffset === undefined || c.dayOffset === previewOffset),
  );
  const firstMetric = matchingConds[0]?.tempMetric;
  if (firstMetric && matchingConds.every((c) => c.tempMetric === firstMetric)) {
    return firstMetric;
  }
  return config.conditions[0]?.tempMetric ?? 'max';
}

function getForecastSortMetric(
  match: ForecastSearchMatch,
  previewDate: string | undefined,
  sortBy: SortColumn,
  tempMetric: ForecastTempMetric,
): number | string {
  if (sortBy === 'name' || !previewDate) return match.state.name;
  const day = match.dayByDate[previewDate];
  if (!day) return -Infinity;
  switch (sortBy) {
    case 'temp':
      return getForecastMetricTempF(day, tempMetric);
    case 'precip':
      return (day.precipitationProbMax ?? -1) * 1000 + day.precipitationSumMm;
    case 'wind':
      return day.windSpeedMaxMph;
    case 'humidity':
      return day.humidityMean ?? -1;
    case 'uv':
      return day.uvIndexMax ?? -1;
  }
}

function ForecastStatusBadge({
  forecast,
}: {
  forecast: StatesForecastResponse;
}) {
  const stale = isStaleResponse(forecast);
  const partial = Boolean(forecast.warnings?.includes('partial-data'));
  if (stale) {
    return (
      <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-semibold text-amber-800 dark:bg-amber-500/20 dark:text-amber-300">
        Stale Cache
      </span>
    );
  }
  if (partial) {
    return (
      <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-semibold text-amber-800 dark:bg-amber-500/20 dark:text-amber-300">
        Partial
      </span>
    );
  }
  if (forecast.cached) {
    return (
      <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-semibold text-slate-600 dark:bg-slate-800 dark:text-slate-300">
        Cached
      </span>
    );
  }
  return (
    <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-semibold text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300">
      Fresh
    </span>
  );
}

function SortableHeaderButton({
  label,
  column,
  activeColumn,
  direction,
  align = 'left',
  onToggle,
}: {
  label: string;
  column: SortColumn;
  activeColumn: SortColumn;
  direction: SortDirection;
  align?: 'left' | 'right';
  onToggle: (column: SortColumn) => void;
}) {
  const active = activeColumn === column;
  return (
    <button
      type="button"
      onClick={() => onToggle(column)}
      className={`inline-flex cursor-pointer items-center gap-1 text-[10px] font-semibold tracking-wider uppercase transition ${
        align === 'right' ? 'ml-auto flex-row-reverse' : ''
      } ${
        active
          ? 'text-sky-700 dark:text-sky-300'
          : 'text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200'
      }`}
    >
      <span>{label}</span>
      {active && <span aria-hidden="true">{direction === 'asc' ? '↑' : '↓'}</span>}
    </button>
  );
}

function ForecastDayDetailCells({
  day,
  unit,
}: {
  day: ForecastDaySummary | undefined;
  unit: TempUnit;
}) {
  if (!day) {
    return (
      <>
        <td className="px-3 py-2.5 text-slate-400">—</td>
        <td className="px-3 py-2.5 text-slate-400">—</td>
        <td className="px-3 py-2.5 text-slate-400">—</td>
        <td className="px-3 py-2.5 text-slate-400">—</td>
        <td className="px-3 py-2.5 text-slate-400">—</td>
      </>
    );
  }

  const wmo = getWmoInfo(day.weatherCode);
  const probText = formatPrecipProb(day.precipitationProbMax);
  const precipText = formatPrecip(day.precipitationSumMm, unit);
  const hasPrecip = day.precipitationSumMm >= TRACE_PRECIP_MM;

  return (
    <>
      <td className="px-3 py-2.5 whitespace-nowrap">
        <div className="flex items-center gap-1.5" title={wmo.label}>
          <WeatherIcon code={day.weatherCode} size={15} />
          <span className="text-xs font-medium text-slate-700 dark:text-slate-200">
            {wmo.shortLabel}
          </span>
        </div>
      </td>
      <td className="px-3 py-2.5 whitespace-nowrap tabular-nums">
        <div className="text-xs font-medium text-slate-700 dark:text-slate-200">
          {probText ?? (hasPrecip ? precipText : '0%')}
        </div>
        <div className="text-[10px] text-slate-400">{precipText}</div>
      </td>
      <td className="px-3 py-2.5 whitespace-nowrap tabular-nums">
        <span className="inline-flex items-center gap-1 text-xs font-medium text-slate-700 dark:text-slate-200">
          <ArrowUpRight
            size={12}
            style={{ transform: `rotate(${(day.windDirectionDominantDeg + 180) % 360}deg)` }}
            className="shrink-0 text-sky-500"
          />
          <span>{formatWind(day.windSpeedMaxMph, unit)}</span>
          <span className="text-[10px] font-normal text-slate-400">
            {degToCompass(day.windDirectionDominantDeg)}
          </span>
        </span>
      </td>
      <td className="px-3 py-2.5 text-xs font-medium whitespace-nowrap text-slate-700 tabular-nums dark:text-slate-200">
        {day.humidityMean !== null ? `${Math.round(day.humidityMean)}%` : '—'}
      </td>
      <td className="px-3 py-2.5 whitespace-nowrap tabular-nums">
        {day.uvIndexMax !== null ? (
          <div>
            <span className="text-xs font-medium text-slate-700 dark:text-slate-200">
              {day.uvIndexMax.toFixed(1).replace(/\.0$/, '')}
            </span>
            <span className="ml-1 text-[10px] text-slate-400">({uvCategory(day.uvIndexMax)})</span>
          </div>
        ) : (
          <span className="text-xs text-slate-400">—</span>
        )}
      </td>
    </>
  );
}

export function ForecastSearchModal({
  open,
  onClose,
  config,
  onConfigChange,
  forecast,
  isLoading,
  error,
  onRefresh,
  unit,
  timeZoneMode = 'local',
  referenceNow,
  onSelectState,
  onViewOnMap,
  onExport,
}: ForecastSearchModalProps) {
  const [selectedPreviewOffset, setSelectedPreviewOffset] = useState<ForecastDayOffset | null>(null);
  const [sortBy, setSortBy] = useState<SortColumn>('name');
  const [sortDir, setSortDir] = useState<SortDirection>('asc');

  useDismiss(open, onClose);

  const evaluation = useMemo(
    () => (forecast ? evaluateForecastSearch(forecast, config, unit, referenceNow, timeZoneMode) : null),
    [forecast, config, unit, referenceNow, timeZoneMode],
  );

  const slots: ResolvedForecastDaySlot[] = evaluation?.slots ?? [];

  const activePreviewSlot = useMemo(() => {
    if (slots.length === 0) return null;
    const refs = evaluation?.referencedOffsets ?? [];
    if (selectedPreviewOffset !== null && refs.includes(selectedPreviewOffset)) {
      return slots.find((s) => s.offset === selectedPreviewOffset) ?? null;
    }
    const defaultOffset = refs[refs.length - 1] ?? config.conditions[0]?.dayOffset ?? 3;
    return slots.find((s) => s.offset === defaultOffset) ?? slots[slots.length - 1] ?? null;
  }, [slots, evaluation, selectedPreviewOffset, config.conditions]);

  const preferredTempMetric = useMemo(
    () => resolvePreferredTempMetric(config, activePreviewSlot?.offset),
    [config, activePreviewSlot],
  );

  const rangeHint = useMemo(() => {
    if (!forecast || slots.length === 0) return null;
    const firstCond = config.conditions[0];
    const targetSlot =
      (firstCond && slots.find((s) => s.offset === firstCond.dayOffset)) ??
      activePreviewSlot ??
      slots[0];
    if (!targetSlot) return null;
    const metric = firstCond?.tempMetric ?? 'max';
    const range = getForecastTempRange(forecast, targetSlot.date, metric, unit);
    if (!range) return null;
    return {
      slot: targetSlot,
      metric,
      range,
    };
  }, [forecast, slots, config.conditions, activePreviewSlot, unit]);

  const sortedMatches = useMemo(() => {
    if (!evaluation) return [];
    const list = [...evaluation.matches];
    if (sortBy === 'name' && sortDir === 'asc') return list;
    const previewDate = activePreviewSlot?.date;
    list.sort((a, b) => {
      const av = getForecastSortMetric(a, previewDate, sortBy, preferredTempMetric);
      const bv = getForecastSortMetric(b, previewDate, sortBy, preferredTempMetric);
      let cmp: number;
      if (typeof av === 'string' && typeof bv === 'string') {
        cmp = av.localeCompare(bv);
      } else {
        cmp = Number(av) - Number(bv);
      }
      if (cmp === 0) cmp = a.state.name.localeCompare(b.state.name);
      return sortDir === 'asc' ? cmp : -cmp;
    });
    return list;
  }, [evaluation, sortBy, sortDir, activePreviewSlot, preferredTempMetric]);

  const examples = useMemo(() => getForecastSearchExamples(unit), [unit]);

  if (!open) return null;

  const updateCondition = (
    id: string,
    patch: Partial<Omit<ForecastTempCondition, 'id'>>,
  ) => {
    onConfigChange({
      ...config,
      conditions: config.conditions.map((c) => (c.id === id ? { ...c, ...patch } : c)),
    });
  };

  const applyQuickDay = (dayOffset: ForecastDayOffset) => {
    setSelectedPreviewOffset(dayOffset);
    onConfigChange({
      ...config,
      conditions: config.conditions.map((c) => ({ ...c, dayOffset })),
    });
  };

  const handleAddCondition = () => {
    const last = config.conditions[config.conditions.length - 1];
    onConfigChange({
      ...config,
      conditions: [
        ...config.conditions,
        createForecastCondition({
          dayOffset: last?.dayOffset ?? 3,
          tempMetric: last?.tempMetric ?? 'max',
          operator: 'gt',
          value: '',
        }),
      ],
    });
  };

  const handleClear = () => {
    const first = config.conditions[0];
    onConfigChange({
      ...config,
      conditions: [
        first
          ? {
              ...first,
              dayOffset: config.conditions.length > 1 ? 3 : first.dayOffset,
              tempMetric: config.conditions.length > 1 ? 'max' : first.tempMetric,
              operator: config.conditions.length > 1 ? 'gt' : first.operator,
              value: '',
            }
          : createForecastCondition({ dayOffset: 3, tempMetric: 'max', operator: 'gt', value: '' }),
      ],
    });
  };

  const toggleSort = (col: SortColumn) => {
    if (sortBy === col) {
      setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortBy(col);
      setSortDir(col === 'name' ? 'asc' : 'desc');
    }
  };
  const ariaSortFor = (col: SortColumn) =>
    sortBy === col ? (sortDir === 'asc' ? 'ascending' : 'descending') : undefined;

  const sharedOffset = config.conditions.every((c) => c.dayOffset === config.conditions[0]?.dayOffset)
    ? config.conditions[0]?.dayOffset
    : null;
  const totalStates = forecast ? Object.keys(forecast.states).length : 50;
  const matchedCount = evaluation?.matches.length ?? 0;
  const hasDirtyConditions = config.conditions.length > 1 || config.conditions.some((c) => c.value !== '');
  const referencedSlots = (evaluation?.referencedOffsets ?? [])
    .map((offset) => slots.find((s) => s.offset === offset))
    .filter((s): s is ResolvedForecastDaySlot => Boolean(s));

  return (
    <div
      className="no-print fixed inset-0 z-50 flex items-center justify-center bg-slate-950/55 p-3 backdrop-blur-xs sm:p-4"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="forecast-search-modal-title"
        className="flex max-h-[90vh] w-full max-w-5xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl dark:border-slate-700 dark:bg-slate-900"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-slate-100 px-5 py-3.5 dark:border-slate-800">
          <div className="flex min-w-0 items-center gap-3">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-sky-50 text-sky-600 ring-1 ring-sky-200/80 dark:bg-sky-500/15 dark:text-sky-300 dark:ring-sky-500/30">
              <CalendarSearch size={18} />
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2
                  id="forecast-search-modal-title"
                  className="text-base font-semibold text-slate-900 dark:text-white"
                >
                  Swimming Creatures Mode
                </h2>
                {forecast && <ForecastStatusBadge forecast={forecast} />}
              </div>
              <p className="truncate text-xs text-slate-500 dark:text-slate-400">
                Custom forecast search — query all 50 states by forecasted High, Low, or Average temperature (Today through +3 days)
              </p>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={onRefresh}
              disabled={isLoading}
              aria-label="Refresh 50-state forecast"
              title="Refresh 50-state forecast"
              className="flex h-8 cursor-pointer items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-2.5 text-xs font-medium text-slate-700 transition hover:bg-slate-50 disabled:cursor-wait disabled:opacity-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
            >
              <RefreshCw size={13} className={isLoading ? 'animate-spin' : ''} />
              <span className="hidden sm:inline">{isLoading ? 'Syncing...' : 'Refresh'}</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close Swimming Creatures Mode"
              className="cursor-pointer rounded-xl p-1.5 text-slate-400 transition hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200"
            >
              <X size={16} />
            </button>
          </div>
        </div>

        <div className="shrink-0 space-y-2.5 border-b border-slate-100 bg-slate-50/70 px-5 py-3.5 dark:border-slate-800 dark:bg-slate-900/60">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-3">
              <div className="flex items-center gap-2">
                <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400">Match</span>
                <div
                  role="group"
                  aria-label="Forecast condition combinator"
                  className="flex items-center rounded-xl bg-slate-200/70 p-0.5 text-[11px] font-semibold dark:bg-slate-800"
                >
                  {TEMP_COMBINATORS.map((comb) => {
                    const active = config.combinator === comb;
                    return (
                      <button
                        key={comb}
                        type="button"
                        onClick={() => onConfigChange({ ...config, combinator: comb })}
                        aria-pressed={active}
                        title={
                          comb === 'or'
                            ? 'Match states satisfying any condition (OR)'
                            : 'Match states satisfying all conditions (AND)'
                        }
                        className={pillClass(active, 'px-2.5 py-0.5 uppercase')}
                      >
                        {comb.toUpperCase()}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="flex items-center gap-1.5">
                <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400">Day</span>
                <div
                  role="group"
                  aria-label="Quick forecast day selector"
                  className="flex items-center rounded-xl bg-slate-200/70 p-0.5 text-[11px] font-medium dark:bg-slate-800"
                >
                  {FORECAST_DAY_OFFSETS.map((offset) => {
                    const active = sharedOffset === offset;
                    const slot = slots.find((s) => s.offset === offset);
                    return (
                      <button
                        key={offset}
                        type="button"
                        onClick={() => applyQuickDay(offset)}
                        aria-pressed={active}
                        title={slot?.label ?? (offset === 0 ? 'Today' : `+${offset} Days`)}
                        className={pillClass(active, 'px-2 py-0.5')}
                      >
                        {offset === 0 ? 'Today' : `+${offset}d`}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>

            <div className="flex items-center gap-2 text-[11px]">
              <span className="font-medium text-slate-500 tabular-nums dark:text-slate-400">
                <span className="font-semibold text-slate-800 dark:text-slate-200">{matchedCount}</span> of{' '}
                {totalStates} matched
              </span>
              <button
                type="button"
                onClick={handleAddCondition}
                className={`flex items-center gap-1 ${secondaryBtnClass}`}
              >
                <Plus size={12} />
                <span>Add condition</span>
              </button>
              {hasDirtyConditions && (
                <button
                  type="button"
                  onClick={handleClear}
                  className="cursor-pointer rounded-lg px-2 py-1 font-medium text-slate-500 hover:bg-slate-200/70 hover:text-slate-700 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-200"
                >
                  Clear
                </button>
              )}
            </div>
          </div>

          <div className="max-h-44 divide-y divide-slate-100 overflow-y-auto rounded-xl border border-slate-200 bg-white dark:divide-slate-800/80 dark:border-slate-700/80 dark:bg-slate-950/60">
            {config.conditions.map((cond, idx) => (
              <div
                key={cond.id}
                className="flex flex-wrap items-center gap-2 px-3 py-2 transition-colors hover:bg-slate-50/70 dark:hover:bg-slate-900/40"
              >
                <div className="flex w-12 shrink-0 items-center">
                  {idx === 0 ? (
                    <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                      Where
                    </span>
                  ) : (
                    <span className="rounded-md bg-slate-100 px-1.5 py-0.5 text-[10px] font-bold tracking-wide text-slate-600 uppercase dark:bg-slate-800 dark:text-sky-400">
                      {config.combinator.toUpperCase()}
                    </span>
                  )}
                </div>

                <div className="relative flex min-w-[11rem] flex-1 items-center sm:flex-initial">
                  <select
                    value={cond.dayOffset}
                    onChange={(e) =>
                      updateCondition(cond.id, {
                        dayOffset: Number(e.target.value) as ForecastDayOffset,
                      })
                    }
                    aria-label={`Condition ${idx + 1} forecast day`}
                    className={`${selectClass} sm:w-48`}
                  >
                    {FORECAST_DAY_OFFSETS.map((offset) => {
                      const slot = slots.find((s) => s.offset === offset);
                      const fallbackLabel =
                        offset === 0 ? 'Today' : offset === 1 ? 'Tomorrow (+1d)' : `+${offset} Days`;
                      return (
                        <option
                          key={offset}
                          value={offset}
                          className="bg-white text-slate-900 dark:bg-slate-900 dark:text-slate-100"
                        >
                          {slot?.label ?? fallbackLabel}
                        </option>
                      );
                    })}
                  </select>
                  <ChevronDown
                    size={13}
                    className="pointer-events-none absolute right-2 text-slate-400"
                  />
                </div>

                <div className="relative flex min-w-[7.5rem] items-center">
                  <select
                    value={cond.tempMetric}
                    onChange={(e) =>
                      updateCondition(cond.id, {
                        tempMetric: e.target.value as ForecastTempMetric,
                      })
                    }
                    aria-label={`Condition ${idx + 1} temperature metric`}
                    className={`${selectClass} sm:w-32`}
                  >
                    {FORECAST_TEMP_METRICS.map((m) => (
                      <option
                        key={m}
                        value={m}
                        className="bg-white text-slate-900 dark:bg-slate-900 dark:text-slate-100"
                      >
                        {FORECAST_METRIC_META[m].label}
                      </option>
                    ))}
                  </select>
                  <ChevronDown
                    size={13}
                    className="pointer-events-none absolute right-2 text-slate-400"
                  />
                </div>

                <div className="relative flex min-w-[10.5rem] flex-1 items-center sm:flex-initial">
                  <select
                    value={cond.operator}
                    onChange={(e) =>
                      updateCondition(cond.id, {
                        operator: e.target.value as TempConditionOperator,
                      })
                    }
                    aria-label={`Condition ${idx + 1} operator`}
                    className={`${selectClass} sm:w-52`}
                  >
                    {TEMP_OPERATORS.map((op) => {
                      const meta = TEMP_OPERATOR_META[op];
                      return (
                        <option
                          key={op}
                          value={op}
                          className="bg-white text-slate-900 dark:bg-slate-900 dark:text-slate-100"
                        >
                          {meta.symbol} {meta.label}
                        </option>
                      );
                    })}
                  </select>
                  <ChevronDown
                    size={13}
                    className="pointer-events-none absolute right-2 text-slate-400"
                  />
                </div>

                <div className="relative flex shrink-0 items-center">
                  <input
                    type="number"
                    step="1"
                    inputMode="numeric"
                    value={cond.value}
                    onChange={(e) => updateCondition(cond.id, { value: e.target.value })}
                    placeholder={unit === 'C' ? 'e.g. 29' : 'e.g. 85'}
                    aria-label={`Condition ${idx + 1} temperature threshold in degrees ${unit}`}
                    className="h-8 w-28 [appearance:textfield] rounded-lg border border-slate-200 bg-white pr-8 pl-2.5 text-xs font-semibold text-slate-900 tabular-nums placeholder:font-normal placeholder:text-slate-400 hover:border-slate-300 focus:border-sky-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-white dark:hover:border-slate-600 [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
                  />
                  <span className="pointer-events-none absolute right-2.5 text-xs font-semibold text-slate-400">
                    °{unit}
                  </span>
                </div>

                {config.conditions.length > 1 && (
                  <button
                    type="button"
                    onClick={() =>
                      onConfigChange({
                        ...config,
                        conditions: config.conditions.filter((c) => c.id !== cond.id),
                      })
                    }
                    aria-label={`Remove forecast condition ${idx + 1}`}
                    title="Remove condition"
                    className="ml-auto cursor-pointer rounded-lg p-1.5 text-slate-400 transition hover:bg-slate-200/70 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200"
                  >
                    <X size={13} />
                  </button>
                )}
              </div>
            ))}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500 tabular-nums dark:text-slate-400">
            <span>
              {rangeHint
                ? `${rangeHint.slot.dateLabel} (${rangeHint.slot.shortLabel}) ${FORECAST_METRIC_META[rangeHint.metric].label} range: ${rangeHint.range.min}°${unit} – ${rangeHint.range.max}°${unit}`
                : isLoading
                  ? 'Fetching 50-state local-day forecast...'
                  : 'Enter a temperature threshold to query forecasted states.'}
            </span>
            {evaluation?.filterSummary && (
              <span className="rounded-md bg-sky-50 px-2 py-0.5 text-[10.5px] font-semibold text-sky-700 ring-1 ring-sky-200 dark:bg-sky-500/15 dark:text-sky-300 dark:ring-sky-500/30">
                {evaluation.filterSummary}
              </span>
            )}
          </div>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto bg-white dark:bg-slate-900">
          {!forecast && isLoading ? (
            <div role="status" className="flex flex-col items-center justify-center gap-3 py-16 text-center">
              <CircularProgress size={40} label="Loading 50-state forecast" />
              <div className="space-y-0.5">
                <p className="text-sm font-medium text-slate-700 dark:text-slate-200">
                  Loading 50-state future forecast...
                </p>
                <p className="text-xs text-slate-400">
                  Fetching daily High, Low, Average, precipitation, wind, humidity, and UV
                </p>
              </div>
            </div>
          ) : !forecast && error ? (
            <div className="flex flex-col items-center justify-center gap-3 px-6 py-16 text-center">
              <p className="text-sm font-medium text-rose-600 dark:text-rose-400">{error}</p>
              <button
                type="button"
                onClick={onRefresh}
                className="cursor-pointer rounded-xl bg-slate-900 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-slate-800 dark:bg-sky-500 dark:text-slate-950"
              >
                Retry Forecast Load
              </button>
            </div>
          ) : forecast && evaluation ? (
            <>
              {error && (
                <div className="flex items-center justify-between gap-2 border-b border-rose-200/70 bg-rose-50 px-5 py-2 text-xs text-rose-700 dark:border-rose-500/30 dark:bg-rose-950/50 dark:text-rose-200">
                  <span>Forecast refresh failed ({error}) — showing cached results.</span>
                  <button
                    type="button"
                    onClick={onRefresh}
                    className="cursor-pointer font-semibold underline"
                  >
                    Retry
                  </button>
                </div>
              )}

              {evaluation.activeConditionCount === 0 ? (
                <div className="px-5 py-10">
                  <div className="mx-auto max-w-2xl text-center">
                    <p className="text-sm font-medium text-slate-700 dark:text-slate-200">
                      {evaluation.emptyReason}
                    </p>
                    <p className="mt-1 text-xs text-slate-400">
                      Combine conditions with AND / OR across Today through +3 days, or try an example query:
                    </p>
                  </div>
                  <div className="mx-auto mt-5 grid max-w-3xl grid-cols-1 gap-2.5 sm:grid-cols-2">
                    {examples.map((ex) => (
                      <button
                        key={ex.id}
                        type="button"
                        onClick={() =>
                          onConfigChange({
                            combinator: ex.combinator,
                            conditions: ex.conditions.map((c) => createForecastCondition(c)),
                          })
                        }
                        className="flex cursor-pointer items-center justify-between gap-3 rounded-xl border border-slate-200 bg-slate-50/70 px-3.5 py-2.5 text-left transition hover:border-sky-300 hover:bg-sky-50/60 dark:border-slate-800 dark:bg-slate-800/40 dark:hover:border-sky-500/40 dark:hover:bg-sky-500/10"
                      >
                        <div className="min-w-0">
                          <div className="text-xs font-semibold text-slate-800 dark:text-slate-100">
                            {ex.title}
                          </div>
                          <div className="mt-0.5 text-[11px] text-slate-500 tabular-nums dark:text-slate-400">
                            {ex.subtitle}
                          </div>
                        </div>
                        <ChevronRight size={14} className="shrink-0 text-slate-400" />
                      </button>
                    ))}
                  </div>
                </div>
              ) : sortedMatches.length === 0 ? (
                <div className="px-5 py-14 text-center">
                  <p className="text-sm font-medium text-slate-700 dark:text-slate-200">
                    {evaluation.emptyReason}
                  </p>
                  <p className="mt-1 text-xs text-slate-400">
                    Try adjusting the threshold, changing AND to OR, or switching the forecast day.
                  </p>
                </div>
              ) : (
                <div>
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 bg-slate-50/40 px-5 py-2 text-xs dark:border-slate-800 dark:bg-slate-900/40">
                    <span className="font-medium text-slate-600 tabular-nums dark:text-slate-300">
                      Showing <strong className="text-slate-900 dark:text-white">{sortedMatches.length}</strong>{' '}
                      matching {sortedMatches.length === 1 ? 'state' : 'states'}
                      {activePreviewSlot ? ` • Weather for ${activePreviewSlot.label}` : ''}
                    </span>

                    {referencedSlots.length > 1 && (
                      <div className="flex items-center gap-1.5">
                        <span className="text-[11px] text-slate-400">Details day:</span>
                        <div className="flex items-center rounded-lg bg-slate-100 p-0.5 text-[11px] font-medium dark:bg-slate-800">
                          {referencedSlots.map((slot) => {
                            const active = activePreviewSlot?.offset === slot.offset;
                            return (
                              <button
                                key={slot.offset}
                                type="button"
                                onClick={() => setSelectedPreviewOffset(slot.offset)}
                                aria-pressed={active}
                                className={pillClass(active, 'px-2 py-0.5')}
                              >
                                {slot.shortLabel}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    )}
                  </div>

                  <div className="overflow-x-auto">
                    <table className="w-full border-collapse text-left">
                      <thead className="sticky top-0 z-10 border-b border-slate-200 bg-slate-50/95 backdrop-blur-xs dark:border-slate-800 dark:bg-slate-900/95">
                        <tr>
                          <th aria-sort={ariaSortFor('name')} className="px-5 py-2.5">
                            <SortableHeaderButton
                              label="State"
                              column="name"
                              activeColumn={sortBy}
                              direction={sortDir}
                              onToggle={toggleSort}
                            />
                          </th>
                          <th aria-sort={ariaSortFor('temp')} className="px-3 py-2.5">
                            <SortableHeaderButton
                              label="Forecast Temp"
                              column="temp"
                              activeColumn={sortBy}
                              direction={sortDir}
                              onToggle={toggleSort}
                            />
                          </th>
                          <th className="px-3 py-2.5 text-[10px] font-semibold tracking-wider text-slate-500 uppercase dark:text-slate-400">
                            Condition
                          </th>
                          <th aria-sort={ariaSortFor('precip')} className="px-3 py-2.5">
                            <SortableHeaderButton
                              label="Precip"
                              column="precip"
                              activeColumn={sortBy}
                              direction={sortDir}
                              onToggle={toggleSort}
                            />
                          </th>
                          <th aria-sort={ariaSortFor('wind')} className="px-3 py-2.5">
                            <SortableHeaderButton
                              label="Wind"
                              column="wind"
                              activeColumn={sortBy}
                              direction={sortDir}
                              onToggle={toggleSort}
                            />
                          </th>
                          <th aria-sort={ariaSortFor('humidity')} className="px-3 py-2.5">
                            <SortableHeaderButton
                              label="Humidity"
                              column="humidity"
                              activeColumn={sortBy}
                              direction={sortDir}
                              onToggle={toggleSort}
                            />
                          </th>
                          <th aria-sort={ariaSortFor('uv')} className="px-3 py-2.5">
                            <SortableHeaderButton
                              label="UV"
                              column="uv"
                              activeColumn={sortBy}
                              direction={sortDir}
                              onToggle={toggleSort}
                            />
                          </th>
                          <th className="w-8 pr-4" aria-label="Open state" />
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                        {sortedMatches.map((match) => {
                          const { state, dayByDate, checks } = match;
                          const previewDay = activePreviewSlot
                            ? dayByDate[activePreviewSlot.date]
                            : undefined;
                          const showCheckPills =
                            checks.length > 1 ||
                            (checks[0] && activePreviewSlot && checks[0].date !== activePreviewSlot.date);

                          return (
                            <tr
                              key={state.code}
                              onClick={() => onSelectState(state.code)}
                              className="group cursor-pointer transition-colors hover:bg-sky-50/60 dark:hover:bg-sky-500/10"
                            >
                              <td className="px-5 py-2.5 whitespace-nowrap">
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    onSelectState(state.code);
                                  }}
                                  className="flex cursor-pointer items-center gap-2 text-left focus:outline-none"
                                >
                                  <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-bold text-slate-600 group-hover:bg-sky-100 group-hover:text-sky-700 dark:bg-slate-800 dark:text-slate-300 dark:group-hover:bg-sky-500/25 dark:group-hover:text-sky-300">
                                    {state.code}
                                  </span>
                                  <div>
                                    <div className="text-xs font-semibold text-slate-900 group-hover:text-sky-700 dark:text-slate-100 dark:group-hover:text-sky-300">
                                      {state.name}
                                    </div>
                                    <div className="text-[11px] text-slate-400">{state.city}</div>
                                  </div>
                                </button>
                              </td>

                              <td className="px-3 py-2.5 whitespace-nowrap tabular-nums">
                                {previewDay ? (
                                  <div>
                                    <div className="flex items-baseline gap-1.5 text-xs">
                                      <span
                                        className={
                                          preferredTempMetric === 'max'
                                            ? 'font-bold text-slate-900 dark:text-white'
                                            : 'font-medium text-slate-700 dark:text-slate-200'
                                        }
                                      >
                                        {formatTemp(previewDay.tempMaxF, unit, true)}
                                      </span>
                                      <span className="text-slate-300 dark:text-slate-600">/</span>
                                      <span
                                        className={
                                          preferredTempMetric === 'min'
                                            ? 'font-bold text-slate-900 dark:text-white'
                                            : 'text-slate-500 dark:text-slate-400'
                                        }
                                      >
                                        {formatTemp(previewDay.tempMinF, unit)}
                                      </span>
                                      <span
                                        className={`ml-1 text-[10px] ${
                                          preferredTempMetric === 'mean'
                                            ? 'font-bold text-sky-700 dark:text-sky-300'
                                            : 'text-slate-400'
                                        }`}
                                      >
                                        Avg {convertTemp(previewDay.tempMeanF, unit)}°
                                      </span>
                                    </div>
                                    {showCheckPills && (
                                      <div className="mt-1 flex flex-wrap gap-1">
                                        {checks.map((chk) => (
                                          <span
                                            key={chk.conditionId}
                                            className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${
                                              chk.matched
                                                ? 'bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200/80 dark:bg-emerald-500/15 dark:text-emerald-300 dark:ring-emerald-500/30'
                                                : 'bg-slate-100 text-slate-400 dark:bg-slate-800 dark:text-slate-500'
                                            }`}
                                          >
                                            {chk.dayShortLabel}{' '}
                                            {FORECAST_METRIC_META[chk.tempMetric].compactLabel}{' '}
                                            {chk.observedTemp !== null ? `${chk.observedTemp}°` : '—'}
                                          </span>
                                        ))}
                                      </div>
                                    )}
                                  </div>
                                ) : (
                                  <span className="text-xs text-slate-400">—</span>
                                )}
                              </td>

                              <ForecastDayDetailCells day={previewDay} unit={unit} />

                              <td className="pr-4 text-right text-slate-300 transition-transform group-hover:translate-x-0.5 group-hover:text-sky-500 dark:text-slate-600">
                                <ChevronRight size={14} />
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </>
          ) : null}
        </div>

        <div className="flex shrink-0 items-center justify-between gap-3 border-t border-slate-100 px-5 py-3 text-[11px] text-slate-400 dark:border-slate-800">
          <span className="min-w-0 flex-1 truncate">
            {forecast
              ? `Open-Meteo local-day forecast • Updated ${formatTimestampLabel(forecast.fetchedAt, timeZoneMode)}`
              : 'Open-Meteo local-day forecast (Today through +3 days)'}
            {sortedMatches.length > 0 ? ' • Click any state row to inspect on map' : ''}
          </span>
          <div className="ml-auto flex shrink-0 items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="cursor-pointer rounded-xl px-3 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
            >
              Close
            </button>
            {onViewOnMap && (
              <button
                type="button"
                disabled={!forecast || sortedMatches.length === 0}
                onClick={() => onViewOnMap(activePreviewSlot?.offset ?? 3)}
                title={
                  sortedMatches.length > 0
                    ? `Show ${sortedMatches.length} matched ${sortedMatches.length === 1 ? 'state' : 'states'} on the US map`
                    : 'Match at least one state to view on map'
                }
                className="flex cursor-pointer items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 transition hover:bg-slate-100 disabled:cursor-not-allowed disabled:opacity-45 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
              >
                <MapPinned size={14} />
                <span>Map View</span>
              </button>
            )}
            {onExport && (
              <button
                type="button"
                disabled={!forecast || sortedMatches.length === 0}
                onClick={() => onExport(activePreviewSlot?.offset ?? 3)}
                title={
                  sortedMatches.length > 0
                    ? `Send ${sortedMatches.length} matched ${sortedMatches.length === 1 ? 'state' : 'states'} and conditions to Export & Print`
                    : 'Match at least one state to export or print'
                }
                className="flex cursor-pointer items-center gap-1.5 rounded-xl bg-slate-900 px-3.5 py-1.5 text-xs font-semibold text-white transition hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-45 dark:bg-sky-500 dark:text-slate-950 dark:hover:bg-sky-400"
              >
                <Download size={14} />
                <span>Export / Print</span>
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
