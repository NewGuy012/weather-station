import { CalendarSearch, ChevronDown, Plus, Thermometer, X } from './Icons';
import { useMemo } from 'react';
import type { StatesForecastResponse, TempUnit, TimeZoneMode } from '../../shared/types';
import {
  type ExportFilterConfig,
  type ResolvedForecastExportDetails,
  type TempFilterSource,
  withTempFilterSource,
} from '../utils/tempSearch';
import {
  TEMP_COMBINATORS,
  TEMP_OPERATORS,
  TEMP_OPERATOR_META,
  type TempCondition,
  type TempConditionOperator,
  createTempCondition,
  nextConditionId,
} from '../utils/tempConditions';
import {
  FORECAST_DAY_OFFSETS,
  FORECAST_METRIC_META,
  FORECAST_TEMP_METRICS,
  type ForecastDayOffset,
  type ForecastTempMetric,
  type ResolvedForecastDaySlot,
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

export function ForecastPreviewDayPills({
  slots,
  activeOffset,
  onSelect,
  label,
  ariaLabel,
  groupClassName = 'rounded-lg bg-slate-200/70 p-0.5 font-medium dark:bg-slate-800',
  buttonTitle,
}: {
  slots: readonly ResolvedForecastDaySlot[];
  activeOffset?: ForecastDayOffset;
  onSelect: (offset: ForecastDayOffset) => void;
  label?: string;
  ariaLabel?: string;
  groupClassName?: string;
  buttonTitle?: (slot: ResolvedForecastDaySlot) => string;
}) {
  if (slots.length <= 1) return null;
  const group = (
    <div role="group" aria-label={ariaLabel} className={`flex items-center ${groupClassName}`}>
      {slots.map((slot) => {
        const active = activeOffset === slot.offset;
        return (
          <button
            key={slot.offset}
            type="button"
            onClick={() => onSelect(slot.offset)}
            aria-pressed={active}
            title={buttonTitle?.(slot)}
            className={filterPillClass(active, 'px-2 py-0.5')}
          >
            {slot.shortLabel}
          </button>
        );
      })}
    </div>
  );
  if (!label) return group;
  return (
    <div className="flex items-center gap-1.5">
      <span className="text-[11px] text-slate-400">{label}</span>
      {group}
    </div>
  );
}

export function TempSourceToggle({
  source,
  onSelect,
  forecastAvailable = true,
  forecastLoading = false,
  withIcons = false,
  containerClassName = 'bg-slate-200/70 p-0.5 text-[11px] dark:bg-slate-800',
  buttonPaddingClass = 'px-2.5 py-0.5',
}: {
  source: TempFilterSource;
  onSelect: (next: TempFilterSource) => void;
  forecastAvailable?: boolean;
  forecastLoading?: boolean;
  withIcons?: boolean;
  containerClassName?: string;
  buttonPaddingClass?: string;
}) {
  const isForecast = source === 'forecast';
  return (
    <div
      role="group"
      aria-label="Temperature condition data source"
      className={`flex items-center rounded-xl font-semibold ${containerClassName}`}
    >
      <button
        type="button"
        onClick={() => onSelect('snapshot')}
        aria-pressed={!isForecast}
        className={filterPillClass(
          !isForecast,
          `${withIcons ? 'flex items-center gap-1.5 ' : ''}${buttonPaddingClass}`,
        )}
      >
        {withIcons && <Thermometer size={12} />}
        <span>Snapshot</span>
      </button>
      <button
        type="button"
        onClick={() => onSelect('forecast')}
        disabled={!forecastAvailable}
        aria-pressed={isForecast}
        className={filterPillClass(
          isForecast,
          `flex items-center ${withIcons ? 'gap-1.5' : 'gap-1'} ${buttonPaddingClass} disabled:opacity-50`,
        )}
      >
        <CalendarSearch size={withIcons ? 12 : 11} />
        <span>{forecastLoading && !forecastAvailable ? 'Forecast...' : 'Forecast'}</span>
      </button>
    </div>
  );
}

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
  variant?: 'compact' | 'modal';
  onQuickDayChange?: (offset: ForecastDayOffset) => void;
  summaryBadge?: string | null;
  onUpdateFilter: (next: ExportFilterConfig) => void;
  onOpenTempConditions?: () => void;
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
  variant = 'compact',
  onQuickDayChange,
  summaryBadge,
  onUpdateFilter,
  onOpenTempConditions,
}: TempFilterPanelProps) {
  const wideModalLayout = variant === 'modal';
  const showSourceToggle = !wideModalLayout;
  const isForecast = filter.tempSource === 'forecast' && (Boolean(forecast) || wideModalLayout);
  const defaultDayOffset: ForecastDayOffset = filter.forecastPreviewOffset ?? 3;
  const forecastSlots = useMemo(
    () =>
      forecast ? resolveForecastDaySlots(forecast, referenceNow ?? new Date(), timeZoneMode) : [],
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
    onUpdateFilter(withTempFilterSource(filter, nextSource));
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
      next.dayOffset = last?.dayOffset ?? previewSlot?.offset ?? defaultDayOffset;
      next.tempMetric = last?.tempMetric ?? 'max';
    }
    onUpdateFilter({
      ...filter,
      tempConditions: [...filter.tempConditions, next],
    });
  };

  const clearConditions = () => {
    const first = filter.tempConditions[0];
    const multi = filter.tempConditions.length > 1;
    const base: TempCondition = {
      id: first?.id ?? nextConditionId('tc'),
      operator: multi ? 'gt' : (first?.operator ?? 'gt'),
      value: '',
      ...(isForecast
        ? {
            dayOffset: multi ? defaultDayOffset : (first?.dayOffset ?? defaultDayOffset),
            tempMetric: multi ? 'max' : (first?.tempMetric ?? 'max'),
          }
        : {}),
    };
    onUpdateFilter({
      ...filter,
      tempConditions: [base],
    });
  };

  const selectCls =
    'h-8 cursor-pointer appearance-none rounded-lg border border-slate-200 bg-slate-50/90 pr-7 pl-2.5 text-xs font-medium text-slate-800 transition hover:border-slate-300 focus:border-sky-500 focus:outline-none dark:border-slate-700 dark:bg-slate-800/80 dark:text-slate-100 dark:hover:border-slate-600 dark:[color-scheme:dark]';
  const optionCls = 'bg-white text-slate-900 dark:bg-slate-900 dark:text-slate-100';
  const renderSourceToggle =
    showSourceToggle && (Boolean(forecast) || forecastLoading || filter.tempSource === 'forecast');
  const sharedOffset =
    onQuickDayChange &&
    filter.tempConditions.every((c) => c.dayOffset === filter.tempConditions[0]?.dayOffset)
      ? (filter.tempConditions[0]?.dayOffset ?? null)
      : null;
  const showClear =
    filter.tempConditions.length > 1 || filter.tempConditions.some((c) => c.value !== '');

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2.5">
          {renderSourceToggle && (
            <div className="flex items-center gap-1.5">
              <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                Source
              </span>
              <TempSourceToggle
                source={filter.tempSource === 'forecast' ? 'forecast' : 'snapshot'}
                onSelect={setTempSource}
                forecastAvailable={Boolean(forecast)}
                forecastLoading={forecastLoading}
              />
            </div>
          )}

          <div className="flex items-center gap-2">
            <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
              Match
            </span>
            <div
              role="group"
              aria-label="Temperature condition combinator"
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
            {!onQuickDayChange && (
              <span className="text-[11px] text-slate-500 dark:text-slate-400">
                {filter.tempCombinator === 'or' ? 'any condition' : 'all conditions'}
              </span>
            )}
          </div>

          {isForecast && onQuickDayChange && (
            <div className="flex items-center gap-1.5">
              <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                Day
              </span>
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
          {!onQuickDayChange && isForecast && (
            <ForecastPreviewDayPills
              slots={referencedSlots}
              activeOffset={previewSlot?.offset}
              onSelect={(offset) => onUpdateFilter({ ...filter, forecastPreviewOffset: offset })}
              label="Day:"
            />
          )}
          <span className="font-medium text-slate-500 tabular-nums dark:text-slate-400">
            <span className="font-semibold text-slate-800 dark:text-slate-200">{matchedCount}</span>{' '}
            of {totalCount} matched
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
                  {isForecast ? 'Where' : 'Temp'}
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
                    aria-label={`Temperature condition ${idx + 1} forecast day`}
                    className={`${selectCls} ${wideModalLayout ? 'w-44 sm:w-48' : 'w-36'}`}
                  >
                    {FORECAST_DAY_OFFSETS.map((offset) => {
                      const slot = forecastSlots.find((s) => s.offset === offset);
                      const fallback =
                        offset === 0
                          ? 'Today'
                          : offset === 1
                            ? 'Tomorrow (+1d)'
                            : `+${offset} Days`;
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
                    aria-label={`Temperature condition ${idx + 1} metric`}
                    className={`${selectCls} ${wideModalLayout ? 'w-32' : 'w-20'}`}
                  >
                    {FORECAST_TEMP_METRICS.map((metric) => (
                      <option key={metric} value={metric} className={optionCls}>
                        {wideModalLayout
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
                aria-label={`Temperature condition ${idx + 1} operator`}
                className={`${selectCls} w-full pr-8 ${wideModalLayout ? 'sm:w-52' : isForecast ? 'sm:w-44' : 'sm:w-56'}`}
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
                value={cond.value}
                onChange={(e) => updateCondition(cond.id, { value: e.target.value })}
                placeholder={
                  isForecast
                    ? unit === 'C'
                      ? 'e.g. 29'
                      : 'e.g. 85'
                    : unit === 'C'
                      ? 'e.g. 20'
                      : 'e.g. 65'
                }
                aria-label={`Temperature condition ${idx + 1} threshold in degrees ${unit}`}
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
                aria-label={`Remove temperature condition ${idx + 1}`}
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
              ? `${activeForecastSlot.dateLabel} (${activeForecastSlot.shortLabel}) ${FORECAST_METRIC_META[rangeMetric].label} range: ${forecastRange.min}°${unit} – ${forecastRange.max}°${unit}`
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
        ) : onOpenTempConditions ? (
          <button
            type="button"
            onClick={onOpenTempConditions}
            className={`flex items-center gap-1 ${filterSecondaryBtnClass}`}
          >
            <Thermometer size={11} />
            <span>Open in Temperature Conditions</span>
          </button>
        ) : null}
      </div>
    </div>
  );
}
