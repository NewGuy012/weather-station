import { CalendarSearch, ChevronDown, Plus, X } from './Icons';
import { useMemo } from 'react';
import type { StatesForecastResponse, TempUnit, TimeZoneMode } from '../../shared/types';
import type {
  ExportFilterConfig,
  ResolvedForecastExportDetails,
  TempFilterSource,
} from '../utils/exporters';
import {
  TEMP_COMBINATORS,
  TEMP_OPERATORS,
  TEMP_OPERATOR_META,
  type TempCondition,
  type TempConditionOperator,
  createTempCondition,
} from '../utils/tempConditions';
import {
  FORECAST_DAY_OFFSETS,
  FORECAST_METRIC_META,
  FORECAST_TEMP_METRICS,
  type ForecastDayOffset,
  type ForecastTempMetric,
  getForecastTempRange,
  resolveForecastDaySlots,
} from '../utils/forecastSearch';

export const filterPillClass = (active: boolean, extra = '') =>
  `cursor-pointer rounded-lg transition ${extra} ${
    active
      ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-700 dark:text-white'
      : 'text-slate-500 hover:text-slate-700 dark:text-slate-400 dark:hover:text-slate-200'
  }`;

export const filterSecondaryBtnClass =
  'cursor-pointer rounded-lg border border-slate-200 bg-white px-2.5 py-1 font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-40 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700';

interface TempFilterPanelProps {
  filter: ExportFilterConfig;
  matchedCount: number;
  totalCount: number;
  unit: TempUnit;
  tempRange: { min: number; max: number } | null;
  forecast?: StatesForecastResponse | null;
  forecastLoading?: boolean;
  forecastDetails?: ResolvedForecastExportDetails | null;
  timeZoneMode?: TimeZoneMode;
  referenceNow?: Date;
  lockedForecast?: boolean;
  onQuickDayChange?: (offset: ForecastDayOffset) => void;
  summaryBadge?: string | null;
  onUpdateFilter: (next: ExportFilterConfig) => void;
  onEditForecastSearch?: () => void;
  onClear?: () => void;
}

export function TempFilterPanel({
  filter,
  matchedCount,
  totalCount,
  unit,
  tempRange,
  forecast,
  forecastLoading = false,
  forecastDetails,
  timeZoneMode = 'local',
  referenceNow,
  lockedForecast = false,
  onQuickDayChange,
  summaryBadge,
  onUpdateFilter,
  onEditForecastSearch,
  onClear,
}: TempFilterPanelProps) {
  const isForecast = lockedForecast || (filter.tempSource === 'forecast' && Boolean(forecast));
  const defaultDayOffset: ForecastDayOffset = filter.forecastPreviewOffset ?? 3;
  const forecastSlots = useMemo(
    () => (forecast ? resolveForecastDaySlots(forecast, referenceNow ?? new Date(), timeZoneMode) : []),
    [forecast, referenceNow, timeZoneMode],
  );
  const referencedSlots = forecastDetails?.referencedSlots ?? [];
  const previewSlot = forecastDetails?.previewSlot ?? null;
  const firstCond = filter.tempConditions[0];
  const activeForecastSlot =
    previewSlot ??
    forecastSlots.find((s) => s.offset === (firstCond?.dayOffset ?? defaultDayOffset)) ??
    forecastSlots[0] ??
    null;
  const rangeMetric: ForecastTempMetric = firstCond?.tempMetric ?? 'max';
  const forecastRange = useMemo(() => {
    if (!isForecast || !forecast || !activeForecastSlot) return null;
    return getForecastTempRange(forecast, activeForecastSlot.date, rangeMetric, unit);
  }, [isForecast, forecast, activeForecastSlot, rangeMetric, unit]);

  const setTempSource = (nextSource: TempFilterSource) => {
    onUpdateFilter({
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
    });
  };

  const updateCondition = (
    id: string,
    patch: Partial<Pick<TempCondition, 'dayOffset' | 'tempMetric' | 'operator' | 'value'>>,
  ) => {
    onUpdateFilter({
      ...filter,
      tempConditions: filter.tempConditions.map((c) => (c.id === id ? { ...c, ...patch } : c)),
    });
  };

  const addCondition = () => {
    const next = createTempCondition('gt', '');
    if (isForecast) {
      const last = filter.tempConditions[filter.tempConditions.length - 1];
      next.dayOffset = lockedForecast
        ? (last?.dayOffset ?? defaultDayOffset)
        : (previewSlot?.offset ?? defaultDayOffset);
      next.tempMetric = lockedForecast ? (last?.tempMetric ?? 'max') : 'max';
    }
    onUpdateFilter({
      ...filter,
      tempConditions: [...filter.tempConditions, next],
    });
  };

  const clearConditions = () => {
    if (onClear) {
      onClear();
      return;
    }
    const first = filter.tempConditions[0];
    const multi = filter.tempConditions.length > 1;
    const fallback = createTempCondition('gt', '');
    const base: TempCondition = first
      ? {
          id: first.id,
          operator: multi ? 'gt' : first.operator,
          value: '',
          ...(isForecast
            ? {
                dayOffset: lockedForecast && multi ? 3 : (first.dayOffset ?? defaultDayOffset),
                tempMetric: lockedForecast && multi ? 'max' : (first.tempMetric ?? 'max'),
              }
            : {}),
        }
      : isForecast
        ? { ...fallback, dayOffset: defaultDayOffset, tempMetric: 'max' }
        : fallback;
    onUpdateFilter({
      ...filter,
      tempConditions: [base],
    });
  };

  const selectCls =
    'h-8 cursor-pointer appearance-none rounded-lg border border-slate-200 bg-slate-50/90 pr-7 pl-2.5 text-xs font-medium text-slate-800 transition hover:border-slate-300 focus:border-sky-500 focus:outline-none dark:border-slate-700 dark:bg-slate-800/80 dark:text-slate-100 dark:hover:border-slate-600 dark:[color-scheme:dark]';
  const optionCls = 'bg-white text-slate-900 dark:bg-slate-900 dark:text-slate-100';
  const showSourceToggle =
    !lockedForecast && (Boolean(forecast) || forecastLoading || filter.tempSource === 'forecast');
  const sharedOffset =
    onQuickDayChange &&
    filter.tempConditions.every((c) => c.dayOffset === filter.tempConditions[0]?.dayOffset)
      ? (filter.tempConditions[0]?.dayOffset ?? null)
      : null;
  const showClear =
    Boolean(onClear) || filter.tempConditions.length > 1 || filter.tempConditions.some((c) => c.value !== '');
  const combinatorAriaLabel = lockedForecast
    ? 'Forecast condition combinator'
    : 'Temperature condition combinator';
  const rowAriaPrefix = lockedForecast ? 'Condition' : 'Temperature condition';

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2.5">
          {showSourceToggle && (
            <div className="flex items-center gap-1.5">
              <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400">Source</span>
              <div
                role="group"
                aria-label="Temperature condition data source"
                className="flex items-center rounded-xl bg-slate-200/70 p-0.5 text-[11px] font-semibold dark:bg-slate-800"
              >
                <button
                  type="button"
                  onClick={() => setTempSource('snapshot')}
                  aria-pressed={!isForecast && filter.tempSource !== 'forecast'}
                  className={filterPillClass(filter.tempSource !== 'forecast', 'px-2.5 py-0.5')}
                >
                  Snapshot
                </button>
                <button
                  type="button"
                  onClick={() => setTempSource('forecast')}
                  disabled={!forecast}
                  aria-pressed={filter.tempSource === 'forecast'}
                  className={filterPillClass(
                    filter.tempSource === 'forecast',
                    'flex items-center gap-1 px-2.5 py-0.5 disabled:opacity-50',
                  )}
                >
                  <CalendarSearch size={11} />
                  <span>{forecastLoading && !forecast ? 'Forecast...' : 'Forecast'}</span>
                </button>
              </div>
            </div>
          )}

          <div className="flex items-center gap-2">
            <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400">Match</span>
            <div
              role="group"
              aria-label={combinatorAriaLabel}
              className="flex items-center rounded-xl bg-slate-200/70 p-0.5 text-[11px] font-semibold dark:bg-slate-800"
            >
              {TEMP_COMBINATORS.map((comb) => {
                const active = filter.tempCombinator === comb;
                return (
                  <button
                    key={comb}
                    type="button"
                    onClick={() => onUpdateFilter({ ...filter, tempCombinator: comb })}
                    aria-pressed={active}
                    title={
                      comb === 'or'
                        ? 'Match any temperature condition (OR)'
                        : 'Match all temperature conditions (AND)'
                    }
                    className={filterPillClass(active, 'px-2.5 py-0.5 uppercase')}
                  >
                    {comb.toUpperCase()}
                  </button>
                );
              })}
            </div>
            {!lockedForecast && (
              <span className="text-[11px] text-slate-500 dark:text-slate-400">
                {filter.tempCombinator === 'or' ? 'any condition' : 'all conditions'}
              </span>
            )}
          </div>

          {onQuickDayChange && (
            <div className="flex items-center gap-1.5">
              <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400">Day</span>
              <div
                role="group"
                aria-label="Quick forecast day selector"
                className="flex items-center rounded-xl bg-slate-200/70 p-0.5 text-[11px] font-medium dark:bg-slate-800"
              >
                {FORECAST_DAY_OFFSETS.map((offset) => {
                  const active = sharedOffset === offset;
                  const slot = forecastSlots.find((s) => s.offset === offset);
                  return (
                    <button
                      key={offset}
                      type="button"
                      onClick={() => onQuickDayChange(offset)}
                      aria-pressed={active}
                      title={slot?.label ?? (offset === 0 ? 'Today' : `+${offset} Days`)}
                      className={filterPillClass(active, 'px-2 py-0.5')}
                    >
                      {offset === 0 ? 'Today' : `+${offset}d`}
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2 text-[11px]">
          {!lockedForecast && isForecast && referencedSlots.length > 1 && (
            <div className="flex items-center gap-1">
              <span className="text-slate-400">Day:</span>
              <div className="flex items-center rounded-lg bg-slate-200/70 p-0.5 font-medium dark:bg-slate-800">
                {referencedSlots.map((slot) => {
                  const active = previewSlot?.offset === slot.offset;
                  return (
                    <button
                      key={slot.offset}
                      type="button"
                      onClick={() =>
                        onUpdateFilter({ ...filter, forecastPreviewOffset: slot.offset })
                      }
                      aria-pressed={active}
                      className={filterPillClass(active, 'px-2 py-0.5')}
                    >
                      {slot.shortLabel}
                    </button>
                  );
                })}
              </div>
            </div>
          )}
          <span className="font-medium text-slate-500 tabular-nums dark:text-slate-400">
            <span className="font-semibold text-slate-800 dark:text-slate-200">{matchedCount}</span> of{' '}
            {totalCount} matched
          </span>
          <button
            type="button"
            onClick={addCondition}
            className={`flex items-center gap-1 ${filterSecondaryBtnClass}`}
          >
            <Plus size={12} />
            <span>Add condition</span>
          </button>
          {showClear && (
            <button
              type="button"
              onClick={clearConditions}
              className="cursor-pointer rounded-lg px-2 py-1 font-medium text-slate-500 hover:bg-slate-200/70 hover:text-slate-700 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-200"
            >
              Clear
            </button>
          )}
        </div>
      </div>

      <div className="max-h-44 divide-y divide-slate-100 overflow-y-auto rounded-xl border border-slate-200 bg-white dark:divide-slate-800/80 dark:border-slate-700/80 dark:bg-slate-950/60">
        {filter.tempConditions.map((cond, idx) => (
          <div
            key={cond.id}
            className="flex flex-wrap items-center gap-2 px-3 py-1.5 transition-colors hover:bg-slate-50/70 dark:hover:bg-slate-900/40"
          >
            <div className="flex w-11 shrink-0 items-center">
              {idx === 0 ? (
                <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                  {lockedForecast ? 'Where' : isForecast ? 'When' : 'Temp'}
                </span>
              ) : (
                <span className="rounded-md bg-slate-100 px-1.5 py-0.5 text-[10px] font-bold tracking-wide text-slate-600 uppercase dark:bg-slate-800 dark:text-sky-400">
                  {filter.tempCombinator.toUpperCase()}
                </span>
              )}
            </div>

            {isForecast && (
              <>
                <div className="relative flex items-center">
                  <select
                    value={cond.dayOffset ?? defaultDayOffset}
                    onChange={(e) =>
                      updateCondition(cond.id, {
                        dayOffset: Number(e.target.value) as ForecastDayOffset,
                      })
                    }
                    aria-label={`${rowAriaPrefix} ${idx + 1} forecast day`}
                    className={`${selectCls} ${lockedForecast ? 'w-44 sm:w-48' : 'w-36'}`}
                  >
                    {FORECAST_DAY_OFFSETS.map((offset) => {
                      const slot = forecastSlots.find((s) => s.offset === offset);
                      const fallback =
                        offset === 0
                          ? 'Today'
                          : lockedForecast && offset === 1
                            ? 'Tomorrow (+1d)'
                            : lockedForecast
                              ? `+${offset} Days`
                              : `+${offset}d`;
                      return (
                        <option key={offset} value={offset} className={optionCls}>
                          {slot ? slot.label : fallback}
                        </option>
                      );
                    })}
                  </select>
                  <ChevronDown
                    size={13}
                    className="pointer-events-none absolute right-2 text-slate-400"
                  />
                </div>

                <div className="relative flex items-center">
                  <select
                    value={cond.tempMetric ?? 'max'}
                    onChange={(e) =>
                      updateCondition(cond.id, {
                        tempMetric: e.target.value as ForecastTempMetric,
                      })
                    }
                    aria-label={`${rowAriaPrefix} ${idx + 1} ${lockedForecast ? 'temperature metric' : 'metric'}`}
                    className={`${selectCls} ${lockedForecast ? 'w-32' : 'w-20'}`}
                  >
                    {FORECAST_TEMP_METRICS.map((metric) => (
                      <option key={metric} value={metric} className={optionCls}>
                        {lockedForecast
                          ? FORECAST_METRIC_META[metric].label
                          : FORECAST_METRIC_META[metric].shortLabel}
                      </option>
                    ))}
                  </select>
                  <ChevronDown
                    size={13}
                    className="pointer-events-none absolute right-2 text-slate-400"
                  />
                </div>
              </>
            )}

            <div className="relative flex min-w-[10.5rem] flex-1 items-center sm:flex-initial">
              <select
                value={cond.operator}
                onChange={(e) =>
                  updateCondition(cond.id, { operator: e.target.value as TempConditionOperator })
                }
                aria-label={`${rowAriaPrefix} ${idx + 1} operator`}
                className={`${selectCls} w-full pr-8 ${lockedForecast ? 'sm:w-52' : isForecast ? 'sm:w-44' : 'sm:w-56'}`}
              >
                {TEMP_OPERATORS.map((op) => {
                  const meta = TEMP_OPERATOR_META[op];
                  return (
                    <option key={op} value={op} className={optionCls}>
                      {meta.symbol} {meta.label}
                    </option>
                  );
                })}
              </select>
              <ChevronDown
                size={13}
                className="pointer-events-none absolute right-2.5 text-slate-400"
              />
            </div>

            <div className="relative flex shrink-0 items-center">
              <input
                type="number"
                step="1"
                inputMode="numeric"
                value={cond.value}
                onChange={(e) => updateCondition(cond.id, { value: e.target.value })}
                placeholder={
                  lockedForecast
                    ? unit === 'C'
                      ? 'e.g. 29'
                      : 'e.g. 85'
                    : unit === 'C'
                      ? 'e.g. 20'
                      : 'e.g. 65'
                }
                aria-label={`${rowAriaPrefix} ${idx + 1} ${lockedForecast ? 'temperature ' : ''}threshold in degrees ${unit}`}
                className="h-8 w-28 [appearance:textfield] rounded-lg border border-slate-200 bg-white pr-8 pl-2.5 text-xs font-semibold text-slate-900 tabular-nums placeholder:font-normal placeholder:text-slate-400 hover:border-slate-300 focus:border-sky-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-white dark:hover:border-slate-600 [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
              />
              <span className="pointer-events-none absolute right-2.5 text-xs font-semibold text-slate-400">
                °{unit}
              </span>
            </div>

            {filter.tempConditions.length > 1 && (
              <button
                type="button"
                onClick={() =>
                  onUpdateFilter({
                    ...filter,
                    tempConditions: filter.tempConditions.filter((c) => c.id !== cond.id),
                  })
                }
                aria-label={`Remove ${lockedForecast ? 'forecast' : 'temperature'} condition ${idx + 1}`}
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
          {isForecast
            ? forecastRange && activeForecastSlot
              ? lockedForecast
                ? `${activeForecastSlot.dateLabel} (${activeForecastSlot.shortLabel}) ${FORECAST_METRIC_META[rangeMetric].label} range: ${forecastRange.min}°${unit} – ${forecastRange.max}°${unit}`
                : `${activeForecastSlot.label} ${FORECAST_METRIC_META[rangeMetric].shortLabel} range: ${forecastRange.min}°${unit} – ${forecastRange.max}°${unit} (compared against rounded forecast °${unit})`
              : forecastLoading
                ? 'Fetching 50-state local-day forecast...'
                : 'Enter a forecast temperature threshold to filter states.'
            : tempRange
              ? `Snapshot temperature range: ${tempRange.min}°${unit} – ${tempRange.max}°${unit} (compared against displayed rounded temp)`
              : 'Enter a temperature threshold to filter states.'}
        </span>
        {summaryBadge ? (
          <span className="rounded-md bg-sky-50 px-2 py-0.5 text-[10.5px] font-semibold text-sky-700 ring-1 ring-sky-200 dark:bg-sky-500/15 dark:text-sky-300 dark:ring-sky-500/30">
            {summaryBadge}
          </span>
        ) : isForecast && onEditForecastSearch ? (
          <button
            type="button"
            onClick={onEditForecastSearch}
            className={`flex items-center gap-1 ${filterSecondaryBtnClass}`}
          >
            <CalendarSearch size={11} />
            <span>Edit in Forecast Mode (Swimming Creatures)</span>
          </button>
        ) : null}
      </div>
    </div>
  );
}
