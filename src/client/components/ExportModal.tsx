import {
  CalendarSearch,
  Check,
  ChevronDown,
  Download,
  FileJson,
  FileSpreadsheet,
  Image,
  Plus,
  Printer,
  Search,
  Thermometer,
  X,
} from './Icons';
import { type ComponentType, useMemo, useState } from 'react';
import { REGION_STATE_CODES, US_REGIONS } from '../../shared/states';
import type {
  StateDetailResponse,
  StateWeatherSnapshot,
  StatesForecastResponse,
  TempUnit,
  TimeZoneMode,
  USRegion,
  WeatherAlert,
  WeatherDatasetResponse,
} from '../../shared/types';
import { convertTemp, formatTemp, formatWind } from '../../shared/units';
import { getWmoInfo } from '../../shared/wmoCodes';
import {
  type CustomFilterMode,
  type ExportFilterConfig,
  type ExportFormat,
  type ExportScope,
  type ResolvedExportSelection,
  type ResolvedForecastExportDetails,
  TEMP_COMBINATORS,
  TEMP_OPERATORS,
  TEMP_OPERATOR_META,
  type TempCondition,
  type TempConditionOperator,
  type TempFilterSource,
  buildFilteredDatasetPayload,
  buildForecastStatesCsv,
  buildStateDetailCsv,
  buildStatesCsv,
  createTempCondition,
  exportMapAsPng,
  getSortedStates,
  getStatesTempRange,
  resolveExportContext,
  resolveForecastExportDetails,
  triggerDownload,
} from '../utils/exporters';
import {
  FORECAST_DAY_OFFSETS,
  FORECAST_METRIC_META,
  FORECAST_TEMP_METRICS,
  type ForecastDayOffset,
  type ForecastTempMetric,
  getForecastTempRange,
  resolveForecastDaySlots,
} from '../utils/forecastSearch';
import { resolveStateSlice } from '../utils/scales';
import { formatTimestampLabel } from '../utils/time';
import { useDismiss } from '../utils/useDismiss';

const FORMAT_OPTIONS: ReadonlyArray<{
  id: ExportFormat;
  label: string;
  Icon: ComponentType<{ size?: number; className?: string }>;
  iconClass: string;
}> = [
  { id: 'pdf', label: 'PDF', Icon: Printer, iconClass: 'text-slate-600 dark:text-slate-300' },
  { id: 'csv', label: 'CSV', Icon: FileSpreadsheet, iconClass: 'text-emerald-600 dark:text-emerald-400' },
  { id: 'json', label: 'JSON', Icon: FileJson, iconClass: 'text-amber-600 dark:text-amber-400' },
  { id: 'png', label: 'Map PNG', Icon: Image, iconClass: 'text-sky-600 dark:text-sky-400' },
];

const pillClass = (active: boolean, extra = '') =>
  `cursor-pointer rounded-lg transition ${extra} ${
    active
      ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-700 dark:text-white'
      : 'text-slate-500 hover:text-slate-700 dark:text-slate-400 dark:hover:text-slate-200'
  }`;

const secondaryBtnClass =
  'cursor-pointer rounded-lg border border-slate-200 bg-white px-2.5 py-1 font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-40 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700';

const countBadgeClass = (active: boolean) =>
  `rounded-full px-1.5 py-0.5 text-[10px] leading-none font-semibold tabular-nums ${
    active
      ? 'bg-sky-100 text-sky-700 dark:bg-sky-500/25 dark:text-sky-300'
      : 'bg-slate-200/80 text-slate-600 dark:bg-slate-700 dark:text-slate-300'
  }`;

interface ExportModalProps {
  open: boolean;
  onClose: () => void;
  scope: ExportScope;
  onScopeChange: (s: ExportScope) => void;
  format: ExportFormat;
  onFormatChange: (f: ExportFormat) => void;
  filter: ExportFilterConfig;
  onFilterChange: (next: ExportFilterConfig) => void;
  dataset: WeatherDatasetResponse | null;
  forecast?: StatesForecastResponse | null;
  detail: StateDetailResponse | null;
  alerts?: WeatherAlert[];
  unit: TempUnit;
  timelineIndex: number;
  useTimeline: boolean;
  isDark: boolean;
  timeZoneMode?: TimeZoneMode;
  referenceNow?: Date;
  mapContainerRef: React.RefObject<HTMLDivElement | null>;
  onEditForecastSearch?: () => void;
}

function StateFilterPanel({
  allSortedStates,
  selectedCodes,
  matchedCount,
  unit,
  timelineIndex,
  useTimeline,
  onChangeSelectedCodes,
}: {
  allSortedStates: readonly StateWeatherSnapshot[];
  selectedCodes: readonly string[];
  matchedCount: number;
  unit: TempUnit;
  timelineIndex: number;
  useTimeline: boolean;
  onChangeSelectedCodes: (codes: string[]) => void;
}) {
  const [stateQuery, setStateQuery] = useState('');
  const selectedCodeSet = useMemo(() => new Set(selectedCodes), [selectedCodes]);

  const filteredToggleStates = useMemo(() => {
    const q = stateQuery.trim().toLowerCase();
    if (!q) return allSortedStates;
    return allSortedStates.filter(
      (snap) =>
        snap.name.toLowerCase().includes(q) ||
        snap.code.toLowerCase().includes(q) ||
        snap.city.toLowerCase().includes(q),
    );
  }, [allSortedStates, stateQuery]);

  const toggleState = (code: string) => {
    const next = new Set(selectedCodes);
    if (next.has(code)) next.delete(code);
    else next.add(code);
    onChangeSelectedCodes(Array.from(next));
  };

  const toggleRegion = (region: USRegion) => {
    const regionCodes = REGION_STATE_CODES[region];
    const allSelected = regionCodes.every((c) => selectedCodeSet.has(c));
    const next = new Set(selectedCodes);
    for (const c of regionCodes) {
      if (allSelected) next.delete(c);
      else next.add(c);
    }
    onChangeSelectedCodes(Array.from(next));
  };

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="relative min-w-[180px] flex-1">
          <Search
            size={13}
            className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-slate-400"
          />
          <input
            type="text"
            value={stateQuery}
            onChange={(e) => setStateQuery(e.target.value)}
            placeholder="Filter states by name, code, or city..."
            aria-label="Filter states"
            className="w-full rounded-lg border border-slate-200 bg-white py-1.5 pr-7 pl-8 text-xs text-slate-800 placeholder:text-slate-400 focus:border-sky-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
          />
          {stateQuery && (
            <button
              type="button"
              onClick={() => setStateQuery('')}
              aria-label="Clear state search"
              className="absolute top-1/2 right-2 -translate-y-1/2 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200"
            >
              <X size={12} />
            </button>
          )}
        </div>

        <div className="flex items-center gap-1.5 text-[11px]">
          <button
            type="button"
            onClick={() => onChangeSelectedCodes(allSortedStates.map((s) => s.code))}
            disabled={selectedCodes.length === allSortedStates.length}
            className={secondaryBtnClass}
          >
            Select All
          </button>
          <button
            type="button"
            onClick={() => onChangeSelectedCodes([])}
            disabled={selectedCodes.length === 0}
            className={secondaryBtnClass}
          >
            Clear
          </button>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-1">
        <span className="mr-1 text-[10px] font-semibold text-slate-400 uppercase">Regions:</span>
        {US_REGIONS.map((region) => {
          const codes = REGION_STATE_CODES[region];
          const inRegion = codes.filter((c) => selectedCodeSet.has(c)).length;
          const allInRegion = inRegion === codes.length;
          return (
            <button
              key={region}
              type="button"
              onClick={() => toggleRegion(region)}
              aria-pressed={allInRegion}
              className={`rounded-md border px-2 py-0.5 text-[10.5px] font-medium transition ${
                allInRegion
                  ? 'border-sky-500 bg-sky-500/15 text-sky-700 dark:border-sky-400 dark:text-sky-300'
                  : inRegion > 0
                    ? 'border-sky-300 bg-white text-slate-700 dark:border-sky-500/50 dark:bg-slate-800 dark:text-slate-200'
                    : 'border-slate-200 bg-white text-slate-500 hover:text-slate-800 dark:border-slate-700 dark:bg-slate-800/70 dark:text-slate-400 dark:hover:text-slate-200'
              }`}
            >
              {region}
              {inRegion > 0 ? ` (${inRegion})` : ''}
            </button>
          );
        })}
        <span className="ml-auto text-[11px] font-medium text-slate-500 tabular-nums dark:text-slate-400">
          <span className="font-semibold text-slate-800 dark:text-slate-200">{matchedCount}</span> of{' '}
          {allSortedStates.length} selected
        </span>
      </div>

      <div className="max-h-40 overflow-y-auto rounded-xl border border-slate-200 bg-white p-2 dark:border-slate-700/80 dark:bg-slate-950/60">
        {filteredToggleStates.length > 0 ? (
          <div className="grid grid-cols-2 gap-1 sm:grid-cols-3 md:grid-cols-4">
            {filteredToggleStates.map((snap) => {
              const checked = selectedCodeSet.has(snap.code);
              const slice = resolveStateSlice(snap, timelineIndex, useTimeline);
              return (
                <button
                  key={snap.code}
                  type="button"
                  role="switch"
                  aria-checked={checked}
                  onClick={() => toggleState(snap.code)}
                  title={`${snap.name} (${snap.code}) — ${snap.city}: ${formatTemp(slice.temperatureF, unit, true)}`}
                  className={`flex items-center justify-between gap-1.5 rounded-lg border px-2 py-1 text-left text-[11px] transition ${
                    checked
                      ? 'border-sky-500/70 bg-sky-50 text-sky-950 dark:border-sky-400/60 dark:bg-sky-500/20 dark:text-sky-100'
                      : 'border-transparent bg-slate-50/70 text-slate-700 hover:border-slate-200 hover:bg-slate-100 dark:bg-slate-900/70 dark:text-slate-300 dark:hover:border-slate-700 dark:hover:bg-slate-800'
                  }`}
                >
                  <span className="flex min-w-0 items-center gap-1.5">
                    <span
                      aria-hidden="true"
                      className={`flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded border ${
                        checked
                          ? 'border-sky-600 bg-sky-600 text-white dark:border-sky-400 dark:bg-sky-400 dark:text-slate-950'
                          : 'border-slate-300 bg-white dark:border-slate-600 dark:bg-slate-950'
                      }`}
                    >
                      {checked && <Check size={9} />}
                    </span>
                    <span className="truncate font-medium">{snap.name}</span>
                  </span>
                  <span className="shrink-0 text-[10px] text-slate-400 tabular-nums">
                    {formatTemp(slice.temperatureF, unit)}
                  </span>
                </button>
              );
            })}
          </div>
        ) : (
          <div className="py-4 text-center text-xs text-slate-400">
            No states match &ldquo;{stateQuery}&rdquo;.
          </div>
        )}
      </div>
    </div>
  );
}

function TempFilterPanel({
  filter,
  matchedCount,
  totalCount,
  unit,
  tempRange,
  forecast,
  forecastDetails,
  timeZoneMode = 'local',
  referenceNow,
  onUpdateFilter,
  onEditForecastSearch,
}: {
  filter: ExportFilterConfig;
  matchedCount: number;
  totalCount: number;
  unit: TempUnit;
  tempRange: { min: number; max: number } | null;
  forecast?: StatesForecastResponse | null;
  forecastDetails?: ResolvedForecastExportDetails | null;
  timeZoneMode?: TimeZoneMode;
  referenceNow?: Date;
  onUpdateFilter: (next: ExportFilterConfig) => void;
  onEditForecastSearch?: () => void;
}) {
  const isForecast = filter.tempSource === 'forecast' && Boolean(forecast);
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
      next.dayOffset = previewSlot?.offset ?? defaultDayOffset;
      next.tempMetric = 'max';
    }
    onUpdateFilter({
      ...filter,
      tempConditions: [...filter.tempConditions, next],
    });
  };

  const clearConditions = () => {
    const first = filter.tempConditions[0];
    const fallback = createTempCondition('gt', '');
    const base: TempCondition = first
      ? {
          id: first.id,
          operator: filter.tempConditions.length > 1 ? 'gt' : first.operator,
          value: '',
          ...(isForecast
            ? { dayOffset: first.dayOffset ?? defaultDayOffset, tempMetric: first.tempMetric ?? 'max' }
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

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2.5">
          {forecast && (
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
                  aria-pressed={!isForecast}
                  className={pillClass(!isForecast, 'px-2.5 py-0.5')}
                >
                  Snapshot
                </button>
                <button
                  type="button"
                  onClick={() => setTempSource('forecast')}
                  aria-pressed={isForecast}
                  className={pillClass(isForecast, 'flex items-center gap-1 px-2.5 py-0.5')}
                >
                  <CalendarSearch size={11} />
                  <span>Forecast</span>
                </button>
              </div>
            </div>
          )}

          <div className="flex items-center gap-2">
            <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400">Match</span>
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
                    className={pillClass(active, 'px-2.5 py-0.5 uppercase')}
                  >
                    {comb.toUpperCase()}
                  </button>
                );
              })}
            </div>
            <span className="text-[11px] text-slate-500 dark:text-slate-400">
              {filter.tempCombinator === 'or' ? 'any condition' : 'all conditions'}
            </span>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-[11px]">
          {isForecast && referencedSlots.length > 1 && (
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
                      className={pillClass(active, 'px-2 py-0.5')}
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
            className={`flex items-center gap-1 ${secondaryBtnClass}`}
          >
            <Plus size={12} />
            <span>Add condition</span>
          </button>
          {(filter.tempConditions.length > 1 || filter.tempConditions.some((c) => c.value !== '')) && (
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
                  {isForecast ? 'When' : 'Temp'}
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
                    className={`${selectCls} w-36`}
                  >
                    {FORECAST_DAY_OFFSETS.map((offset) => {
                      const slot = forecastSlots.find((s) => s.offset === offset);
                      const fallback = offset === 0 ? 'Today' : `+${offset}d`;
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
                    className={`${selectCls} w-20`}
                  >
                    {FORECAST_TEMP_METRICS.map((metric) => (
                      <option key={metric} value={metric} className={optionCls}>
                        {FORECAST_METRIC_META[metric].shortLabel}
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
                className={`${selectCls} w-full pr-8 ${isForecast ? 'sm:w-44' : 'sm:w-56'}`}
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
                placeholder={unit === 'C' ? 'e.g. 20' : 'e.g. 65'}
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
            ? forecastRange
              ? `${activeForecastSlot?.label ?? 'Forecast'} ${FORECAST_METRIC_META[rangeMetric].shortLabel} range: ${forecastRange.min}°${unit} – ${forecastRange.max}°${unit} (compared against rounded forecast °${unit})`
              : 'Enter a forecast temperature threshold to filter states.'
            : tempRange
              ? `Snapshot temperature range: ${tempRange.min}°${unit} – ${tempRange.max}°${unit} (compared against displayed rounded temp)`
              : 'Enter a temperature threshold to filter states.'}
        </span>
        {isForecast && onEditForecastSearch && (
          <button
            type="button"
            onClick={onEditForecastSearch}
            className={`flex items-center gap-1 ${secondaryBtnClass}`}
          >
            <CalendarSearch size={11} />
            <span>Edit in Swimming Creatures Mode</span>
          </button>
        )}
      </div>
    </div>
  );
}

function ExportPreviewCard({
  activeScope,
  isCustomEmpty,
  showState,
  format,
  formatLabel,
  dataset,
  detail,
  selection,
  forecastDetails,
  stateAlerts,
  totalStatesCount,
  previewTitle,
  pngTitle,
  pngFilename,
  formattedTimestamp,
  unit,
  timelineIndex,
  useTimeline,
  isDark,
}: {
  activeScope: ExportScope;
  isCustomEmpty: boolean;
  showState: boolean;
  format: ExportFormat;
  formatLabel: string;
  dataset: WeatherDatasetResponse;
  detail: StateDetailResponse | null;
  selection: ResolvedExportSelection;
  forecastDetails: ResolvedForecastExportDetails | null;
  stateAlerts: readonly WeatherAlert[];
  totalStatesCount: number;
  previewTitle: string;
  pngTitle: string;
  pngFilename: string;
  formattedTimestamp: string;
  unit: TempUnit;
  timelineIndex: number;
  useTimeline: boolean;
  isDark: boolean;
}) {
  const previewRows = selection.states.slice(0, 15);
  const forecastPreviewRows = forecastDetails ? forecastDetails.rows.slice(0, 15) : [];
  const forecastPreviewDate = forecastDetails?.previewSlot?.date;

  return (
    <div className="bg-slate-50/70 p-5 dark:bg-slate-950/50">
      <div className="rounded-xl border border-slate-200 bg-white p-4 text-slate-900 shadow-xs">
        <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-slate-200 pb-2">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-bold">{previewTitle}</span>
            {selection.filterSummary && (
              <span className="rounded-md bg-sky-50 px-2 py-0.5 text-[10px] font-semibold text-sky-700 ring-1 ring-sky-200">
                {selection.filterSummary}
              </span>
            )}
          </div>
          <div className="text-[11px] text-slate-500 tabular-nums">
            {forecastDetails?.previewSlot
              ? forecastDetails.previewSlot.label
              : dataset.mode === 'historical'
                ? `${dataset.startDate} → ${dataset.endDate}`
                : formattedTimestamp}
          </div>
        </div>

        {isCustomEmpty ? (
          <div className="py-8 text-center">
            <p className="text-xs font-medium text-slate-600">{selection.emptyReason}</p>
            <p className="mt-1 text-[11px] text-slate-400">
              Adjust your selection or condition above to enable export.
            </p>
          </div>
        ) : format === 'png' ? (
          <div className="mt-3 space-y-2.5 text-xs">
            <div className="grid grid-cols-2 gap-2 rounded-lg bg-slate-50 p-3 sm:grid-cols-3">
              <div>
                <div className="text-[10px] text-slate-500 uppercase">Snapshot Title</div>
                <div className="mt-0.5 font-semibold text-slate-800">{pngTitle}</div>
              </div>
              <div>
                <div className="text-[10px] text-slate-500 uppercase">Resolution &amp; Theme</div>
                <div className="mt-0.5 font-medium text-slate-700 tabular-nums">
                  1950 × 1330 px • {isDark ? 'Dark' : 'Light'}
                </div>
              </div>
              <div>
                <div className="text-[10px] text-slate-500 uppercase">Output File</div>
                <div className="mt-0.5 truncate font-mono text-[11px] text-slate-700">
                  {pngFilename}
                </div>
              </div>
            </div>
            {activeScope === 'custom' && (
              <p className="text-[11px] text-slate-500">
                Highlighting {selection.states.length} of {totalStatesCount} states on the exported map
                ({selection.states.slice(0, 12).map((s) => s.code).join(', ')}
                {selection.states.length > 12 ? `, +${selection.states.length - 12} more` : ''});
                remaining states will be dimmed.
              </p>
            )}
          </div>
        ) : showState && detail ? (
          <div className="mt-3 space-y-2 text-xs">
            <div className="grid grid-cols-3 gap-2 rounded-lg bg-slate-50 p-2.5">
              <div>
                <div className="text-[10px] text-slate-500">Current</div>
                <div className="text-lg font-bold tabular-nums">
                  {formatTemp(detail.current.temperatureF, unit, true)}
                </div>
              </div>
              <div>
                <div className="text-[10px] text-slate-500">Condition</div>
                <div className="font-medium">{getWmoInfo(detail.current.weatherCode).label}</div>
              </div>
              <div>
                <div className="text-[10px] text-slate-500">Wind</div>
                <div className="font-medium tabular-nums">
                  {formatWind(detail.current.windSpeedMph, unit)}
                </div>
              </div>
            </div>
            <p className="text-[11px] text-slate-500">
              {format === 'pdf'
                ? `Full printable sheet includes ${detail.daily.length} daily rows, ${Math.min(24, detail.hourly.length)} hourly rows${
                    stateAlerts.length > 0 ? `, and ${stateAlerts.length} NWS alerts` : ''
                  }.`
                : format === 'csv'
                  ? `CSV export includes ${detail.hourly.length} hourly observation rows for ${detail.city}, ${detail.code}.`
                  : `JSON export includes full current conditions, ${detail.daily.length} daily forecasts, ${detail.hourly.length} hourly points, and alerts.`}
            </p>
          </div>
        ) : forecastDetails && forecastPreviewDate ? (
          <div className="mt-3 max-h-56 overflow-y-auto">
            <table className="w-full text-left text-[11px] tabular-nums">
              <thead>
                <tr className="border-b border-slate-200 text-[10px] text-slate-500 uppercase">
                  <th className="py-1">State</th>
                  <th className="py-1">City</th>
                  <th className="py-1">High / Low (Avg)</th>
                  <th className="py-1">Condition</th>
                  <th className="py-1">Max Wind</th>
                </tr>
              </thead>
              <tbody>
                {forecastPreviewRows.map((row) => {
                  const day = row.dayByDate[forecastPreviewDate];
                  return (
                    <tr key={row.state.code} className="border-b border-slate-100">
                      <td className="py-1 font-medium">
                        {row.state.name} ({row.state.code})
                      </td>
                      <td className="py-1 text-slate-500">{row.state.city}</td>
                      <td className="py-1 font-semibold">
                        {day ? (
                          <span>
                            {formatTemp(day.tempMaxF, unit, true)} / {formatTemp(day.tempMinF, unit)}
                            <span className="ml-1 font-normal text-slate-500">
                              (Avg {convertTemp(day.tempMeanF, unit)}°)
                            </span>
                          </span>
                        ) : (
                          '—'
                        )}
                        {row.checks.length > 1 && (
                          <span className="ml-1.5 text-[10px] font-normal text-slate-400">
                            [
                            {row.checks
                              .filter((c) => c.matched)
                              .map(
                                (c) =>
                                  `${c.dayShortLabel} ${FORECAST_METRIC_META[c.tempMetric].compactLabel} ${c.observedTemp ?? '—'}°`,
                              )
                              .join(', ')}
                            ]
                          </span>
                        )}
                      </td>
                      <td className="py-1">
                        {day ? getWmoInfo(day.weatherCode).shortLabel : '—'}
                      </td>
                      <td className="py-1">
                        {day ? formatWind(day.windSpeedMaxMph, unit) : '—'}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            <div className="mt-2 text-center text-[10px] text-slate-400">
              {forecastDetails.rows.length > forecastPreviewRows.length
                ? `Showing ${forecastPreviewRows.length} of ${forecastDetails.rows.length} states in preview • All ${forecastDetails.rows.length} states included in ${formatLabel}`
                : `Showing all ${forecastDetails.rows.length} ${
                    forecastDetails.rows.length === 1 ? 'state' : 'states'
                  } included in ${formatLabel}`}
            </div>
          </div>
        ) : (
          <div className="mt-3 max-h-56 overflow-y-auto">
            <table className="w-full text-left text-[11px] tabular-nums">
              <thead>
                <tr className="border-b border-slate-200 text-[10px] text-slate-500 uppercase">
                  <th className="py-1">State</th>
                  <th className="py-1">City</th>
                  <th className="py-1">Temp</th>
                  <th className="py-1">Condition</th>
                  <th className="py-1">Wind</th>
                </tr>
              </thead>
              <tbody>
                {previewRows.map((snap) => {
                  const s = resolveStateSlice(snap, timelineIndex, useTimeline);
                  return (
                    <tr key={snap.code} className="border-b border-slate-100">
                      <td className="py-1 font-medium">
                        {snap.name} ({snap.code})
                      </td>
                      <td className="py-1 text-slate-500">{snap.city}</td>
                      <td className="py-1 font-semibold">{formatTemp(s.temperatureF, unit, true)}</td>
                      <td className="py-1">{getWmoInfo(s.weatherCode).shortLabel}</td>
                      <td className="py-1">{formatWind(s.windSpeedMph, unit)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            <div className="mt-2 text-center text-[10px] text-slate-400">
              {selection.states.length > previewRows.length
                ? `Showing ${previewRows.length} of ${selection.states.length} states in preview • All ${selection.states.length} states included in ${formatLabel}`
                : `Showing all ${selection.states.length} ${
                    selection.states.length === 1 ? 'state' : 'states'
                  } included in ${formatLabel}`}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

export function ExportModal({
  open,
  onClose,
  scope,
  onScopeChange,
  format,
  onFormatChange,
  filter,
  onFilterChange,
  dataset,
  forecast = null,
  detail,
  alerts = [],
  unit,
  timelineIndex,
  useTimeline,
  isDark,
  timeZoneMode = 'local',
  referenceNow,
  mapContainerRef,
  onEditForecastSearch,
}: ExportModalProps) {
  const [pngBusy, setPngBusy] = useState(false);
  const [pngError, setPngError] = useState<string | null>(null);
  const [fallbackNow] = useState(() => new Date());
  const resolvedNow = referenceNow ?? fallbackNow;
  useDismiss(open, onClose);

  const setFormat = (next: ExportFormat) => {
    setPngError(null);
    onFormatChange(next);
  };

  const updateFilter = (next: ExportFilterConfig) => {
    setPngError(null);
    onFilterChange(next);
  };

  const allSortedStates = useMemo(
    () => (dataset ? getSortedStates(dataset.states) : []),
    [dataset],
  );

  const context = useMemo(
    () =>
      dataset
        ? resolveExportContext(
            dataset,
            scope,
            filter,
            detail,
            alerts,
            unit,
            timelineIndex,
            useTimeline,
            forecast,
            timeZoneMode,
            resolvedNow,
          )
        : null,
    [dataset, scope, filter, detail, alerts, unit, timelineIndex, useTimeline, forecast, timeZoneMode, resolvedNow],
  );

  const forecastDetails = useMemo(
    () => resolveForecastExportDetails(filter, forecast, unit, timeZoneMode, resolvedNow),
    [filter, forecast, unit, timeZoneMode, resolvedNow],
  );

  const tempRange = useMemo(
    () => (dataset ? getStatesTempRange(dataset.states, unit, timelineIndex, useTimeline) : null),
    [dataset, unit, timelineIndex, useTimeline],
  );

  if (!open || !dataset || !context) return null;

  const { activeScope, showState, activeTimestamp, selection, stateAlerts, previewTitle, pngTitle, filenames } =
    context;
  const formattedTimestamp = formatTimestampLabel(activeTimestamp, timeZoneMode);
  const isCustomEmpty = activeScope === 'custom' && selection.states.length === 0;
  const isSelectStates = activeScope === 'custom' && filter.mode === 'states';
  const isTempConditions = activeScope === 'custom' && filter.mode === 'temperature';
  const isForecastSearch = isTempConditions && filter.tempSource === 'forecast' && Boolean(forecastDetails);
  const selectStatesCount = isSelectStates
    ? selection.states.length
    : filter.selectedCodes.length > 0
      ? filter.selectedCodes.length
      : null;
  const tempConditionsCount = isTempConditions ? selection.states.length : null;

  const selectCustomScope = (mode: CustomFilterMode) => {
    onScopeChange('custom');
    if (filter.mode !== mode) updateFilter({ ...filter, mode });
  };

  const handleDownloadPng = async () => {
    if (!mapContainerRef.current) {
      setPngError('Map preview is unavailable for PNG export.');
      return;
    }
    setPngBusy(true);
    setPngError(null);
    try {
      const pngSubtitle =
        isForecastSearch && forecastDetails?.previewSlot
          ? `Forecast Search • ${forecastDetails.previewSlot.label}`
          : `${dataset.mode === 'historical' ? 'Historical Archive' : 'Live Feed'} • ${formattedTimestamp}`;
      await exportMapAsPng(
        mapContainerRef.current,
        pngTitle,
        pngSubtitle,
        isDark,
        {
          filename: filenames.png,
          ...(activeScope === 'custom'
            ? { includedCodes: new Set(selection.states.map((s) => s.code)) }
            : {}),
        },
      );
    } catch (err) {
      setPngError(err instanceof Error ? err.message : 'PNG export failed');
    } finally {
      setPngBusy(false);
    }
  };

  const handlePrimaryExport = () => {
    if (isCustomEmpty) return;
    switch (format) {
      case 'pdf':
        window.print();
        break;
      case 'csv':
        triggerDownload(
          filenames.csv,
          showState && detail
            ? buildStateDetailCsv(detail, unit)
            : isForecastSearch && forecastDetails
              ? buildForecastStatesCsv(forecastDetails, unit)
              : buildStatesCsv(dataset, unit, timelineIndex, useTimeline, selection.states),
          'text/csv;charset=utf-8',
        );
        break;
      case 'json':
        triggerDownload(
          filenames.json,
          JSON.stringify(
            showState && detail
              ? detail
              : buildFilteredDatasetPayload(dataset, selection, filter, unit, forecast, timeZoneMode, resolvedNow),
            null,
            2,
          ),
          'application/json',
        );
        break;
      case 'png':
        void handleDownloadPng();
        break;
    }
  };

  const activeFormatMeta = FORMAT_OPTIONS.find((f) => f.id === format) ?? FORMAT_OPTIONS[0]!;
  const ActiveIcon = activeFormatMeta.Icon;
  const primaryDisabled = isCustomEmpty || (format === 'png' && pngBusy);

  const footerHint =
    pngError ??
    (format === 'pdf'
      ? 'Ink-friendly white paper layout enabled for print'
      : format === 'csv'
        ? `UTF-8 CSV spreadsheet • ${filenames.csv}`
        : format === 'json'
          ? `Structured JSON dataset • ${filenames.json}`
          : activeScope === 'custom'
            ? `High-res 1950×1330 map PNG (non-matching states dimmed) • ${filenames.png}`
            : `High-res 1950×1330 map PNG • ${filenames.png}`);

  return (
    <div
      className="no-print fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4 backdrop-blur-xs"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="export-modal-title"
        className="flex max-h-[90vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl dark:border-slate-700 dark:bg-slate-900"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-slate-100 px-5 py-3.5 dark:border-slate-800">
          <div>
            <h2 id="export-modal-title" className="text-base font-semibold text-slate-900 dark:text-white">
              Export Weather Report
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {showState && detail
                ? `Detailed weather briefing for ${detail.name} (${detail.code}) — choose an export format`
                : 'Choose scope, optional state or temperature filters, and export format'}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close export modal"
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800"
          >
            <X size={16} />
          </button>
        </div>

        <div className="space-y-2.5 border-b border-slate-100 px-5 py-3 dark:border-slate-800">
          {showState && detail ? (
            <div className="flex flex-wrap items-center justify-between gap-2.5">
              <div className="flex items-center gap-2.5">
                <span className="w-14 shrink-0 text-[10px] font-semibold tracking-wider text-slate-400 uppercase">
                  Scope
                </span>
                <span className="inline-flex items-center rounded-xl bg-slate-100 px-3 py-1.5 text-xs font-semibold text-slate-900 dark:bg-slate-800 dark:text-white">
                  {detail.name} ({detail.code}) — {detail.city}
                </span>
              </div>
              <button
                type="button"
                onClick={() => onScopeChange('national')}
                className="cursor-pointer text-[11px] font-medium text-sky-600 hover:underline dark:text-sky-400"
              >
                Switch to All 50 States
              </button>
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-2.5">
              <span className="w-14 shrink-0 text-[10px] font-semibold tracking-wider text-slate-400 uppercase">
                Scope
              </span>
              <div className="flex flex-wrap items-center rounded-xl bg-slate-100 p-0.5 text-xs font-medium dark:bg-slate-800">
                <button
                  type="button"
                  onClick={() => onScopeChange('national')}
                  aria-pressed={activeScope === 'national'}
                  className={pillClass(activeScope === 'national', 'px-3 py-1.5')}
                >
                  All 50 States
                </button>
                <button
                  type="button"
                  onClick={() => selectCustomScope('states')}
                  aria-pressed={isSelectStates}
                  className={pillClass(isSelectStates, 'flex items-center gap-1.5 px-3 py-1.5')}
                >
                  <Check size={12} />
                  <span>Select States</span>
                  {selectStatesCount !== null && (
                    <span className={countBadgeClass(isSelectStates)}>{selectStatesCount}</span>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => selectCustomScope('temperature')}
                  aria-pressed={isTempConditions}
                  className={pillClass(isTempConditions, 'flex items-center gap-1.5 px-3 py-1.5')}
                >
                  <Thermometer size={12} />
                  <span>Temperature Conditions</span>
                  {tempConditionsCount !== null && (
                    <span className={countBadgeClass(isTempConditions)}>{tempConditionsCount}</span>
                  )}
                </button>
              </div>
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2.5">
            <span
              id="export-format-label"
              className="w-14 shrink-0 text-[10px] font-semibold tracking-wider text-slate-400 uppercase"
            >
              Format
            </span>
            <div
              role="radiogroup"
              aria-labelledby="export-format-label"
              className="flex flex-wrap items-center gap-1.5"
            >
              {FORMAT_OPTIONS.map((opt) => {
                const checked = format === opt.id;
                const Icon = opt.Icon;
                return (
                  <label
                    key={opt.id}
                    className={`flex cursor-pointer items-center gap-2 rounded-xl border px-3 py-1.5 text-xs font-medium transition focus-within:ring-2 focus-within:ring-sky-500/60 ${
                      checked
                        ? 'border-sky-500 bg-sky-50 text-slate-900 shadow-xs dark:border-sky-400 dark:bg-sky-500/15 dark:text-white'
                        : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300 dark:hover:bg-slate-800'
                    }`}
                  >
                    <input
                      type="radio"
                      name="export-format"
                      value={opt.id}
                      checked={checked}
                      onChange={() => setFormat(opt.id)}
                      className="sr-only"
                    />
                    <span
                      aria-hidden="true"
                      className={`flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-full border transition ${
                        checked
                          ? 'border-sky-600 dark:border-sky-400'
                          : 'border-slate-300 dark:border-slate-600'
                      }`}
                    >
                      {checked && <span className="h-1.5 w-1.5 rounded-full bg-sky-600 dark:bg-sky-400" />}
                    </span>
                    <Icon size={13} className={opt.iconClass} />
                    <span>{opt.label}</span>
                  </label>
                );
              })}
            </div>
          </div>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto">
          {activeScope === 'custom' && (
            <div className="space-y-3 border-b border-slate-100 bg-slate-50/70 px-5 py-3 dark:border-slate-800 dark:bg-slate-900/60">
              {filter.mode === 'states' ? (
                <StateFilterPanel
                  allSortedStates={allSortedStates}
                  selectedCodes={filter.selectedCodes}
                  matchedCount={selection.states.length}
                  unit={unit}
                  timelineIndex={timelineIndex}
                  useTimeline={useTimeline}
                  onChangeSelectedCodes={(selectedCodes) => updateFilter({ ...filter, selectedCodes })}
                />
              ) : (
                <TempFilterPanel
                  filter={filter}
                  matchedCount={selection.states.length}
                  totalCount={
                    isForecastSearch && forecastDetails
                      ? Object.keys(forecastDetails.forecast.states).length
                      : allSortedStates.length
                  }
                  unit={unit}
                  tempRange={tempRange}
                  forecast={forecast}
                  forecastDetails={isForecastSearch ? forecastDetails : null}
                  timeZoneMode={timeZoneMode}
                  referenceNow={resolvedNow}
                  onUpdateFilter={updateFilter}
                  onEditForecastSearch={onEditForecastSearch}
                />
              )}
            </div>
          )}

          <ExportPreviewCard
            activeScope={activeScope}
            isCustomEmpty={isCustomEmpty}
            showState={showState}
            format={format}
            formatLabel={activeFormatMeta.label}
            dataset={dataset}
            detail={detail}
            selection={selection}
            forecastDetails={isForecastSearch ? forecastDetails : null}
            stateAlerts={stateAlerts}
            totalStatesCount={
              isForecastSearch && forecastDetails
                ? Object.keys(forecastDetails.forecast.states).length
                : allSortedStates.length
            }
            previewTitle={previewTitle}
            pngTitle={pngTitle}
            pngFilename={filenames.png}
            formattedTimestamp={formattedTimestamp}
            unit={unit}
            timelineIndex={timelineIndex}
            useTimeline={useTimeline}
            isDark={isDark}
          />
        </div>

        <div className="flex shrink-0 items-center justify-between gap-3 border-t border-slate-100 px-5 py-3 dark:border-slate-800">
          <span title={footerHint} className="flex min-w-0 flex-1 items-center gap-1.5 text-[11px] text-slate-400">
            <Download size={12} className="shrink-0" />
            <span className={`truncate ${pngError ? 'text-rose-500' : ''}`}>{footerHint}</span>
          </span>
          <div className="ml-auto flex shrink-0 items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="cursor-pointer rounded-xl px-3 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
            >
              Close
            </button>
            <button
              type="button"
              disabled={primaryDisabled}
              onClick={handlePrimaryExport}
              className="flex cursor-pointer items-center gap-1.5 rounded-xl bg-slate-900 px-4 py-1.5 text-xs font-semibold text-white hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-45 dark:bg-sky-500 dark:text-slate-950 dark:hover:bg-sky-400"
            >
              <ActiveIcon size={14} />
              <span>{format === 'png' && pngBusy ? 'Saving PNG...' : 'Export'}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
