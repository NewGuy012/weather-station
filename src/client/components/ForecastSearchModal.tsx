import {
  ArrowUpRight,
  CalendarSearch,
  ChevronRight,
  Download,
  MapPinned,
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
  formatUv,
  formatWind,
  isStaleResponse,
  uvCategory,
} from '../../shared/units';
import { getWmoInfo } from '../../shared/wmoCodes';
import type { ExportFilterConfig } from '../utils/exporters';
import {
  FORECAST_METRIC_META,
  type ForecastDayOffset,
  type ForecastSearchConfig,
  type ForecastSearchMatch,
  type ForecastTempMetric,
  type ResolvedForecastDaySlot,
  createForecastCondition,
  evaluateForecastSearch,
  getForecastMetricTempF,
  getForecastSearchExamples,
} from '../utils/forecastSearch';
import { formatTimestampLabel } from '../utils/time';
import { useDismiss } from '../utils/useDismiss';
import { CircularProgress } from './CircularProgress';
import { TempFilterPanel, filterPillClass as pillClass } from './TempFilterPanel';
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
              {formatUv(day.uvIndexMax)}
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

  const panelFilter = useMemo<ExportFilterConfig>(
    () => ({
      mode: 'temperature',
      tempSource: 'forecast',
      selectedCodes: [],
      tempCombinator: config.combinator,
      tempConditions: config.conditions,
      forecastPreviewOffset: activePreviewSlot?.offset ?? 3,
    }),
    [config, activePreviewSlot?.offset],
  );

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

  const applyQuickDay = (dayOffset: ForecastDayOffset) => {
    setSelectedPreviewOffset(dayOffset);
    onConfigChange({
      ...config,
      conditions: config.conditions.map((c) => ({ ...c, dayOffset })),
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

  const totalStates = forecast ? Object.keys(forecast.states).length : 50;
  const matchedCount = evaluation?.matches.length ?? 0;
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
                  Forecast Mode (Swimming Creatures)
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
              aria-label="Close Forecast Mode (Swimming Creatures)"
              className="cursor-pointer rounded-xl p-1.5 text-slate-400 transition hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200"
            >
              <X size={16} />
            </button>
          </div>
        </div>

        <div className="shrink-0 border-b border-slate-100 bg-slate-50/70 px-5 py-3.5 dark:border-slate-800 dark:bg-slate-900/60">
          <TempFilterPanel
            filter={panelFilter}
            matchedCount={matchedCount}
            totalCount={totalStates}
            unit={unit}
            tempRange={null}
            forecast={forecast}
            forecastLoading={isLoading}
            timeZoneMode={timeZoneMode}
            referenceNow={referenceNow}
            lockedForecast
            onQuickDayChange={applyQuickDay}
            summaryBadge={evaluation?.filterSummary}
            onUpdateFilter={(next) =>
              onConfigChange({
                combinator: next.tempCombinator,
                conditions: next.tempConditions.map((c) => ({
                  id: c.id,
                  dayOffset: c.dayOffset ?? 3,
                  tempMetric: c.tempMetric ?? 'max',
                  operator: c.operator,
                  value: c.value,
                })),
              })
            }
          />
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
