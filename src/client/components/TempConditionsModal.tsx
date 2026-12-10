import {
  ArrowUpRight,
  CalendarSearch,
  ChevronRight,
  Download,
  MapPinned,
  Thermometer,
  X,
} from './Icons';
import { useMemo, useState } from 'react';
import type {
  ForecastDaySummary,
  StatesForecastResponse,
  TempUnit,
  TimeZoneMode,
  WeatherDatasetResponse,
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
import {
  type ExportFilterConfig,
  type TempFilterSource,
  evaluateSnapshotTempConditions,
  getStatesTempRange,
  resolveActiveTimestamp,
  toForecastSearchConfig,
} from '../utils/exporters';
import {
  FORECAST_METRIC_META,
  type ForecastConditionCheck,
  type ForecastDayOffset,
  type ForecastSearchConfig,
  type ForecastTempMetric,
  type ResolvedForecastDaySlot,
  createForecastCondition,
  evaluateForecastSearch,
  getForecastMetricTempF,
  getForecastSearchExamples,
} from '../utils/forecastSearch';
import { type ResolvedStateSlice, resolveStateSlice } from '../utils/scales';
import { createTempCondition, getSnapshotSearchExamples } from '../utils/tempConditions';
import { formatTimestampLabel } from '../utils/time';
import { useDismiss } from '../utils/useDismiss';
import { CircularProgress } from './CircularProgress';
import { TempFilterPanel, filterPillClass as pillClass } from './TempFilterPanel';
import { WeatherIcon } from './WeatherIcon';

type SortColumn = 'name' | 'temp' | 'precip' | 'wind' | 'humidity' | 'uv';
type SortDirection = 'asc' | 'desc';

interface TempConditionsModalProps {
  open: boolean;
  onClose: () => void;
  filter: ExportFilterConfig;
  onFilterChange: (next: ExportFilterConfig) => void;
  dataset: WeatherDatasetResponse | null;
  datasetLoading?: boolean;
  timelineIndex: number;
  useTimeline: boolean;
  forecast: StatesForecastResponse | null;
  forecastLoading: boolean;
  forecastError: string | null;
  onRefreshForecast: () => void;
  unit: TempUnit;
  timeZoneMode?: TimeZoneMode;
  referenceNow?: Date;
  mapFilterActive?: boolean;
  onClearMapFilter?: () => void;
  onSelectState: (code: string, source: TempFilterSource) => void;
  onViewOnMap?: (previewOffset?: ForecastDayOffset) => void;
  onExport?: (previewOffset?: ForecastDayOffset) => void;
}

interface WeatherRowData {
  code: string;
  name: string;
  city: string;
  sortTempF: number;
  sortPrecip: number;
  sortWindMph: number;
  sortHumidity: number;
  sortUv: number;
  weatherCode: number | null;
  precipProb: number | null;
  precipMm: number | null;
  windSpeedMph: number | null;
  windDirectionDeg: number | null;
  humidity: number | null;
  uvIndex: number | null;
  forecastDay?: ForecastDaySummary;
  checks?: ForecastConditionCheck[];
  snapshotSlice?: ResolvedStateSlice;
  snapshotHighLow?: { highF: number; lowF: number } | null;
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

function getRowSortValue(row: WeatherRowData, sortBy: SortColumn): number | string {
  switch (sortBy) {
    case 'name':
      return row.name;
    case 'temp':
      return row.sortTempF;
    case 'precip':
      return row.sortPrecip;
    case 'wind':
      return row.sortWindMph;
    case 'humidity':
      return row.sortHumidity;
    case 'uv':
      return row.sortUv;
  }
}

function DataStatusBadge({
  cached,
  stale,
  partial,
  historical = false,
}: {
  cached?: boolean;
  stale?: boolean;
  partial?: boolean;
  historical?: boolean;
}) {
  if (historical) {
    return (
      <span className="rounded-full bg-indigo-100 px-2 py-0.5 text-[10px] font-semibold text-indigo-700 dark:bg-indigo-500/20 dark:text-indigo-300">
        Historical
      </span>
    );
  }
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
  if (cached) {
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
  onToggle,
}: {
  label: string;
  column: SortColumn;
  activeColumn: SortColumn;
  direction: SortDirection;
  onToggle: (column: SortColumn) => void;
}) {
  const active = activeColumn === column;
  return (
    <button
      type="button"
      onClick={() => onToggle(column)}
      className={`inline-flex cursor-pointer items-center gap-1 text-[10px] font-semibold tracking-wider uppercase transition ${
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

function WeatherDetailCells({ row, unit }: { row: WeatherRowData; unit: TempUnit }) {
  if (row.weatherCode === null) {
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

  const wmo = getWmoInfo(row.weatherCode);
  const probText = formatPrecipProb(row.precipProb);
  const precipText = row.precipMm !== null ? formatPrecip(row.precipMm, unit) : '—';
  const hasPrecip = (row.precipMm ?? 0) >= TRACE_PRECIP_MM;

  return (
    <>
      <td className="px-3 py-2.5 whitespace-nowrap">
        <div className="flex items-center gap-1.5" title={wmo.label}>
          <WeatherIcon code={row.weatherCode} size={15} />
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
        {row.windSpeedMph !== null && row.windDirectionDeg !== null ? (
          <span className="inline-flex items-center gap-1 text-xs font-medium text-slate-700 dark:text-slate-200">
            <ArrowUpRight
              size={12}
              style={{ transform: `rotate(${(row.windDirectionDeg + 180) % 360}deg)` }}
              className="shrink-0 text-sky-500"
            />
            <span>{formatWind(row.windSpeedMph, unit)}</span>
            <span className="text-[10px] font-normal text-slate-400">
              {degToCompass(row.windDirectionDeg)}
            </span>
          </span>
        ) : (
          <span className="text-xs text-slate-400">—</span>
        )}
      </td>
      <td className="px-3 py-2.5 text-xs font-medium whitespace-nowrap text-slate-700 tabular-nums dark:text-slate-200">
        {row.humidity !== null ? `${Math.round(row.humidity)}%` : '—'}
      </td>
      <td className="px-3 py-2.5 whitespace-nowrap tabular-nums">
        {row.uvIndex !== null ? (
          <div>
            <span className="text-xs font-medium text-slate-700 dark:text-slate-200">
              {formatUv(row.uvIndex)}
            </span>
            <span className="ml-1 text-[10px] text-slate-400">({uvCategory(row.uvIndex)})</span>
          </div>
        ) : (
          <span className="text-xs text-slate-400">—</span>
        )}
      </td>
    </>
  );
}

export function TempConditionsModal({
  open,
  onClose,
  filter,
  onFilterChange,
  dataset,
  datasetLoading = false,
  timelineIndex,
  useTimeline,
  forecast,
  forecastLoading,
  forecastError,
  onRefreshForecast,
  unit,
  timeZoneMode = 'local',
  referenceNow,
  mapFilterActive = false,
  onClearMapFilter,
  onSelectState,
  onViewOnMap,
  onExport,
}: TempConditionsModalProps) {
  const [selectedPreviewOffset, setSelectedPreviewOffset] = useState<ForecastDayOffset | null>(null);
  const [sortBy, setSortBy] = useState<SortColumn>('name');
  const [sortDir, setSortDir] = useState<SortDirection>('asc');

  useDismiss(open, onClose);

  const activeSource: TempFilterSource = filter.tempSource === 'forecast' ? 'forecast' : 'snapshot';
  const isForecast = activeSource === 'forecast';
  const forecastConfig = useMemo(() => toForecastSearchConfig(filter), [filter]);

  const forecastEval = useMemo(
    () =>
      isForecast && forecast
        ? evaluateForecastSearch(forecast, forecastConfig, unit, referenceNow, timeZoneMode)
        : null,
    [isForecast, forecast, forecastConfig, unit, referenceNow, timeZoneMode],
  );

  const snapshotEval = useMemo(
    () =>
      !isForecast && dataset
        ? evaluateSnapshotTempConditions(dataset, filter, unit, timelineIndex, useTimeline)
        : null,
    [isForecast, dataset, filter, unit, timelineIndex, useTimeline],
  );

  const snapshotTempRange = useMemo(
    () =>
      !isForecast && dataset
        ? getStatesTempRange(dataset.states, unit, timelineIndex, useTimeline)
        : null,
    [isForecast, dataset, unit, timelineIndex, useTimeline],
  );

  const slots: ResolvedForecastDaySlot[] = forecastEval?.slots ?? [];
  const activePreviewSlot = useMemo(() => {
    if (!isForecast || slots.length === 0) return null;
    const refs = forecastEval?.referencedOffsets ?? [];
    if (selectedPreviewOffset !== null && refs.includes(selectedPreviewOffset)) {
      return slots.find((s) => s.offset === selectedPreviewOffset) ?? null;
    }
    if (filter.forecastPreviewOffset !== undefined && refs.includes(filter.forecastPreviewOffset)) {
      return slots.find((s) => s.offset === filter.forecastPreviewOffset) ?? null;
    }
    const defaultOffset = refs[refs.length - 1] ?? forecastConfig.conditions[0]?.dayOffset ?? 3;
    return slots.find((s) => s.offset === defaultOffset) ?? slots[slots.length - 1] ?? null;
  }, [isForecast, slots, forecastEval, selectedPreviewOffset, filter.forecastPreviewOffset, forecastConfig.conditions]);

  const preferredTempMetric = useMemo(
    () => resolvePreferredTempMetric(forecastConfig, activePreviewSlot?.offset),
    [forecastConfig, activePreviewSlot],
  );

  const panelFilter = useMemo<ExportFilterConfig>(
    () => ({
      ...filter,
      mode: 'temperature',
      tempSource: activeSource,
      ...(isForecast
        ? {
            forecastPreviewOffset: activePreviewSlot?.offset ?? filter.forecastPreviewOffset ?? 3,
            tempConditions: filter.tempConditions.map((c) => ({
              ...c,
              dayOffset: c.dayOffset ?? 3,
              tempMetric: c.tempMetric ?? 'max',
            })),
          }
        : {}),
    }),
    [filter, activeSource, isForecast, activePreviewSlot?.offset],
  );

  const tableRows = useMemo<WeatherRowData[]>(() => {
    if (isForecast) {
      if (!forecastEval) return [];
      const previewDate = activePreviewSlot?.date;
      return forecastEval.matches.map((match) => {
        const day = previewDate ? match.dayByDate[previewDate] : undefined;
        return {
          code: match.state.code,
          name: match.state.name,
          city: match.state.city,
          sortTempF: day ? getForecastMetricTempF(day, preferredTempMetric) : -Infinity,
          sortPrecip: day ? (day.precipitationProbMax ?? -1) * 1000 + day.precipitationSumMm : -Infinity,
          sortWindMph: day ? day.windSpeedMaxMph : -Infinity,
          sortHumidity: day?.humidityMean ?? -1,
          sortUv: day?.uvIndexMax ?? -1,
          weatherCode: day?.weatherCode ?? null,
          precipProb: day?.precipitationProbMax ?? null,
          precipMm: day?.precipitationSumMm ?? null,
          windSpeedMph: day?.windSpeedMaxMph ?? null,
          windDirectionDeg: day?.windDirectionDominantDeg ?? null,
          humidity: day?.humidityMean ?? null,
          uvIndex: day?.uvIndexMax ?? null,
          forecastDay: day,
          checks: match.checks,
        };
      });
    }

    if (!snapshotEval) return [];
    return snapshotEval.matches.map((snap) => {
      const slice = resolveStateSlice(snap, timelineIndex, useTimeline);
      const uv = useTimeline ? null : snap.current.uvIndex;
      return {
        code: snap.code,
        name: snap.name,
        city: snap.city,
        sortTempF: slice.temperatureF,
        sortPrecip: (slice.precipitationProb ?? -1) * 1000 + slice.precipitationMm,
        sortWindMph: slice.windSpeedMph,
        sortHumidity: slice.humidity,
        sortUv: uv ?? -1,
        weatherCode: slice.weatherCode,
        precipProb: slice.precipitationProb,
        precipMm: slice.precipitationMm,
        windSpeedMph: slice.windSpeedMph,
        windDirectionDeg: slice.windDirectionDeg,
        humidity: slice.humidity,
        uvIndex: uv,
        snapshotSlice: slice,
        snapshotHighLow: useTimeline
          ? null
          : { highF: snap.current.tempHighF, lowF: snap.current.tempLowF },
      };
    });
  }, [isForecast, forecastEval, snapshotEval, activePreviewSlot, preferredTempMetric, timelineIndex, useTimeline]);

  const sortedRows = useMemo(() => {
    if (sortBy === 'name' && sortDir === 'asc') return tableRows;
    const list = [...tableRows];
    list.sort((a, b) => {
      const av = getRowSortValue(a, sortBy);
      const bv = getRowSortValue(b, sortBy);
      let cmp =
        typeof av === 'string' && typeof bv === 'string'
          ? av.localeCompare(bv)
          : Number(av) - Number(bv);
      if (cmp === 0) cmp = a.name.localeCompare(b.name);
      return sortDir === 'asc' ? cmp : -cmp;
    });
    return list;
  }, [tableRows, sortBy, sortDir]);

  const forecastExamples = useMemo(() => getForecastSearchExamples(unit), [unit]);
  const snapshotExamples = useMemo(() => getSnapshotSearchExamples(unit), [unit]);

  if (!open) return null;

  const setTempSource = (nextSource: TempFilterSource) => {
    if (nextSource === activeSource) return;
    onFilterChange({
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

  const applyQuickDay = (dayOffset: ForecastDayOffset) => {
    setSelectedPreviewOffset(dayOffset);
    onFilterChange({
      ...filter,
      tempSource: 'forecast',
      forecastPreviewOffset: dayOffset,
      tempConditions: filter.tempConditions.map((c) => ({ ...c, dayOffset })),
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

  const totalStates = isForecast
    ? forecast
      ? Object.keys(forecast.states).length
      : 50
    : dataset
      ? Object.keys(dataset.states).length
      : 50;
  const activeConditionCount = isForecast
    ? (forecastEval?.activeConditionCount ?? 0)
    : (snapshotEval?.activeConditionCount ?? 0);
  const filterSummary = isForecast
    ? (forecastEval?.filterSummary ?? null)
    : (snapshotEval?.filterSummary ?? null);
  const emptyReason = isForecast
    ? (forecastEval?.emptyReason ?? null)
    : (snapshotEval?.emptyReason ?? null);
  const referencedSlots = (forecastEval?.referencedOffsets ?? [])
    .map((offset) => slots.find((s) => s.offset === offset))
    .filter((s): s is ResolvedForecastDaySlot => Boolean(s));

  const snapshotTimestamp = dataset
    ? resolveActiveTimestamp(dataset, timelineIndex, useTimeline)
    : null;
  const snapshotContextLabel = !dataset
    ? 'Snapshot'
    : dataset.mode === 'historical'
      ? `Historical Archive${dataset.presetLabel ? ` (${dataset.presetLabel})` : ''}`
      : useTimeline
        ? 'Live 72h Timeline Preview'
        : 'Live Current Observations';

  const dataReady = isForecast ? Boolean(forecast && forecastEval) : Boolean(dataset && snapshotEval);
  const hasMatches = dataReady && sortedRows.length > 0;
  const previewOffsetArg = isForecast ? (activePreviewSlot?.offset ?? 3) : undefined;

  return (
    <div
      className="no-print fixed inset-0 z-50 flex items-center justify-center bg-slate-950/55 p-3 backdrop-blur-xs sm:p-4"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="temp-conditions-modal-title"
        className="flex max-h-[90vh] w-full max-w-5xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl dark:border-slate-700 dark:bg-slate-900"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 px-5 py-3.5 dark:border-slate-800">
          <div className="flex min-w-0 flex-1 items-center gap-3">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-sky-50 text-sky-600 ring-1 ring-sky-200/80 dark:bg-sky-500/15 dark:text-sky-300 dark:ring-sky-500/30">
              {isForecast ? <CalendarSearch size={18} /> : <Thermometer size={18} />}
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2
                  id="temp-conditions-modal-title"
                  className="text-base font-semibold text-slate-900 dark:text-white"
                >
                  Temperature Conditions
                </h2>
                {isForecast
                  ? forecast && (
                      <DataStatusBadge
                        cached={forecast.cached}
                        stale={isStaleResponse(forecast)}
                        partial={Boolean(forecast.warnings?.includes('partial-data'))}
                      />
                    )
                  : dataset && (
                      <DataStatusBadge
                        historical={dataset.mode === 'historical'}
                        cached={dataset.cached}
                        stale={isStaleResponse(dataset)}
                        partial={Boolean(dataset.warnings?.includes('partial-data'))}
                      />
                    )}
              </div>
              <p className="truncate text-xs text-slate-500 dark:text-slate-400">
                {isForecast
                  ? 'Query all 50 states by forecasted High, Low, or Average temperature (Today through +3 days)'
                  : `Query all 50 states by ${snapshotContextLabel.toLowerCase()} temperature`}
              </p>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            <div
              role="group"
              aria-label="Temperature condition data source"
              className="flex items-center rounded-xl bg-slate-100 p-0.5 text-xs font-semibold dark:bg-slate-800"
            >
              <button
                type="button"
                onClick={() => setTempSource('snapshot')}
                aria-pressed={!isForecast}
                className={pillClass(!isForecast, 'flex items-center gap-1.5 px-3 py-1')}
              >
                <Thermometer size={12} />
                <span>Snapshot</span>
              </button>
              <button
                type="button"
                onClick={() => setTempSource('forecast')}
                aria-pressed={isForecast}
                className={pillClass(isForecast, 'flex items-center gap-1.5 px-3 py-1')}
              >
                <CalendarSearch size={12} />
                <span>Forecast</span>
              </button>
            </div>

            <button
              type="button"
              onClick={onClose}
              aria-label="Close Temperature Conditions"
              className="shrink-0 cursor-pointer rounded-xl p-1.5 text-slate-400 transition hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200"
            >
              <X size={16} />
            </button>
          </div>
        </div>

        <div className="shrink-0 border-b border-slate-100 bg-slate-50/70 px-5 py-3.5 dark:border-slate-800 dark:bg-slate-900/60">
          <TempFilterPanel
            filter={panelFilter}
            matchedCount={sortedRows.length}
            totalCount={totalStates}
            unit={unit}
            tempRange={snapshotTempRange}
            forecast={forecast}
            forecastLoading={forecastLoading}
            timeZoneMode={timeZoneMode}
            referenceNow={referenceNow}
            showSourceToggle={false}
            onQuickDayChange={isForecast ? applyQuickDay : undefined}
            summaryBadge={filterSummary}
            onUpdateFilter={(next) =>
              onFilterChange({
                ...filter,
                ...next,
                tempSource: activeSource,
              })
            }
          />
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto bg-white dark:bg-slate-900">
          {isForecast && !forecast && forecastLoading ? (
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
          ) : isForecast && !forecast && forecastError ? (
            <div className="flex flex-col items-center justify-center gap-3 px-6 py-16 text-center">
              <p className="text-sm font-medium text-rose-600 dark:text-rose-400">{forecastError}</p>
              <button
                type="button"
                onClick={onRefreshForecast}
                className="cursor-pointer rounded-xl bg-slate-900 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-slate-800 dark:bg-sky-500 dark:text-slate-950"
              >
                Retry Forecast Load
              </button>
            </div>
          ) : !isForecast && !dataset && datasetLoading ? (
            <div role="status" className="flex flex-col items-center justify-center gap-3 py-16 text-center">
              <CircularProgress size={40} label="Loading 50-state snapshot" />
              <p className="text-sm font-medium text-slate-700 dark:text-slate-200">
                Loading 50-state weather snapshot...
              </p>
            </div>
          ) : !isForecast && !dataset ? (
            <div className="px-6 py-16 text-center text-sm text-slate-500 dark:text-slate-400">
              Snapshot weather data is unavailable right now.
            </div>
          ) : dataReady ? (
            <>
              {isForecast && forecastError && (
                <div className="flex items-center justify-between gap-2 border-b border-rose-200/70 bg-rose-50 px-5 py-2 text-xs text-rose-700 dark:border-rose-500/30 dark:bg-rose-950/50 dark:text-rose-200">
                  <span>Forecast refresh failed ({forecastError}) — showing cached results.</span>
                  <button
                    type="button"
                    onClick={onRefreshForecast}
                    className="cursor-pointer font-semibold underline"
                  >
                    Retry
                  </button>
                </div>
              )}

              {activeConditionCount === 0 ? (
                <div className="px-5 py-10">
                  <div className="mx-auto max-w-2xl text-center">
                    <p className="text-sm font-medium text-slate-700 dark:text-slate-200">
                      {emptyReason}
                    </p>
                    <p className="mt-1 text-xs text-slate-400">
                      {isForecast
                        ? 'Combine conditions with AND / OR across Today through +3 days, or try an example query:'
                        : 'Combine thresholds with AND / OR on the active snapshot, or try an example query:'}
                    </p>
                  </div>
                  <div className="mx-auto mt-5 grid max-w-3xl grid-cols-1 gap-2.5 sm:grid-cols-2">
                    {isForecast
                      ? forecastExamples.map((ex) => (
                          <button
                            key={ex.id}
                            type="button"
                            onClick={() =>
                              onFilterChange({
                                ...filter,
                                tempSource: 'forecast',
                                tempCombinator: ex.combinator,
                                tempConditions: ex.conditions.map((c) => createForecastCondition(c)),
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
                        ))
                      : snapshotExamples.map((ex) => (
                          <button
                            key={ex.id}
                            type="button"
                            onClick={() =>
                              onFilterChange({
                                ...filter,
                                tempSource: 'snapshot',
                                tempCombinator: ex.combinator,
                                tempConditions: ex.conditions.map((c) =>
                                  createTempCondition(c.operator, c.value),
                                ),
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
              ) : sortedRows.length === 0 ? (
                <div className="px-5 py-14 text-center">
                  <p className="text-sm font-medium text-slate-700 dark:text-slate-200">
                    {emptyReason}
                  </p>
                  <p className="mt-1 text-xs text-slate-400">
                    {isForecast
                      ? 'Try adjusting the threshold, changing AND to OR, or switching the forecast day.'
                      : 'Try adjusting the threshold or switching between AND and OR.'}
                  </p>
                </div>
              ) : (
                <div>
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 bg-slate-50/40 px-5 py-2 text-xs dark:border-slate-800 dark:bg-slate-900/40">
                    <span className="font-medium text-slate-600 tabular-nums dark:text-slate-300">
                      Showing <strong className="text-slate-900 dark:text-white">{sortedRows.length}</strong>{' '}
                      matching {sortedRows.length === 1 ? 'state' : 'states'}
                      {isForecast && activePreviewSlot
                        ? ` • Weather for ${activePreviewSlot.label}`
                        : !isForecast && snapshotTimestamp
                          ? ` • ${snapshotContextLabel}`
                          : ''}
                    </span>

                    {isForecast && referencedSlots.length > 1 && (
                      <div className="flex items-center gap-1.5">
                        <span className="text-[11px] text-slate-400">Details day:</span>
                        <div className="flex items-center rounded-lg bg-slate-100 p-0.5 text-[11px] font-medium dark:bg-slate-800">
                          {referencedSlots.map((slot) => {
                            const active = activePreviewSlot?.offset === slot.offset;
                            return (
                              <button
                                key={slot.offset}
                                type="button"
                                onClick={() => {
                                  setSelectedPreviewOffset(slot.offset);
                                  onFilterChange({ ...filter, forecastPreviewOffset: slot.offset });
                                }}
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
                              label={isForecast ? 'Forecast Temp' : 'Temp'}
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
                        {sortedRows.map((row) => {
                          const checks = row.checks ?? [];
                          const showCheckPills =
                            isForecast &&
                            (checks.length > 1 ||
                              (checks[0] && activePreviewSlot && checks[0].date !== activePreviewSlot.date));

                          return (
                            <tr
                              key={row.code}
                              onClick={() => onSelectState(row.code, activeSource)}
                              className="group cursor-pointer transition-colors hover:bg-sky-50/60 dark:hover:bg-sky-500/10"
                            >
                              <td className="px-5 py-2.5 whitespace-nowrap">
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    onSelectState(row.code, activeSource);
                                  }}
                                  className="flex cursor-pointer items-center gap-2 text-left focus:outline-none"
                                >
                                  <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-bold text-slate-600 group-hover:bg-sky-100 group-hover:text-sky-700 dark:bg-slate-800 dark:text-slate-300 dark:group-hover:bg-sky-500/25 dark:group-hover:text-sky-300">
                                    {row.code}
                                  </span>
                                  <div>
                                    <div className="text-xs font-semibold text-slate-900 group-hover:text-sky-700 dark:text-slate-100 dark:group-hover:text-sky-300">
                                      {row.name}
                                    </div>
                                    <div className="text-[11px] text-slate-400">{row.city}</div>
                                  </div>
                                </button>
                              </td>

                              <td className="px-3 py-2.5 whitespace-nowrap tabular-nums">
                                {isForecast ? (
                                  row.forecastDay ? (
                                    <div>
                                      <div className="flex items-baseline gap-1.5 text-xs">
                                        <span
                                          className={
                                            preferredTempMetric === 'max'
                                              ? 'font-bold text-slate-900 dark:text-white'
                                              : 'font-medium text-slate-700 dark:text-slate-200'
                                          }
                                        >
                                          {formatTemp(row.forecastDay.tempMaxF, unit, true)}
                                        </span>
                                        <span className="text-slate-300 dark:text-slate-600">/</span>
                                        <span
                                          className={
                                            preferredTempMetric === 'min'
                                              ? 'font-bold text-slate-900 dark:text-white'
                                              : 'text-slate-500 dark:text-slate-400'
                                          }
                                        >
                                          {formatTemp(row.forecastDay.tempMinF, unit)}
                                        </span>
                                        <span
                                          className={`ml-1 text-[10px] ${
                                            preferredTempMetric === 'mean'
                                              ? 'font-bold text-sky-700 dark:text-sky-300'
                                              : 'text-slate-400'
                                          }`}
                                        >
                                          Avg {convertTemp(row.forecastDay.tempMeanF, unit)}°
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
                                  )
                                ) : row.snapshotSlice ? (
                                  <div>
                                    <div className="flex items-baseline gap-1.5 text-xs">
                                      <span className="font-bold text-slate-900 dark:text-white">
                                        {formatTemp(row.snapshotSlice.temperatureF, unit, true)}
                                      </span>
                                      <span className="text-[11px] text-slate-400">
                                        Feels {formatTemp(row.snapshotSlice.apparentTemperatureF, unit)}
                                      </span>
                                    </div>
                                    {row.snapshotHighLow && (
                                      <div className="text-[10px] text-slate-400">
                                        H {formatTemp(row.snapshotHighLow.highF, unit)} / L{' '}
                                        {formatTemp(row.snapshotHighLow.lowF, unit)}
                                      </div>
                                    )}
                                  </div>
                                ) : (
                                  <span className="text-xs text-slate-400">—</span>
                                )}
                              </td>

                              <WeatherDetailCells row={row} unit={unit} />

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

        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 px-5 py-3 text-[11px] text-slate-400 dark:border-slate-800">
          <span className="min-w-0 flex-1 truncate">
            {isForecast
              ? forecast
                ? `Open-Meteo local-day forecast • Updated ${formatTimestampLabel(forecast.fetchedAt, timeZoneMode)}`
                : 'Open-Meteo local-day forecast (Today through +3 days)'
              : snapshotTimestamp
                ? `${snapshotContextLabel} • ${formatTimestampLabel(snapshotTimestamp, timeZoneMode)}`
                : '50-state snapshot'}
            {hasMatches ? ' • Click any state row to inspect on map' : ''}
          </span>
          <div className="ml-auto flex shrink-0 items-center gap-2">
            {mapFilterActive && onClearMapFilter && (
              <button
                type="button"
                onClick={onClearMapFilter}
                className="cursor-pointer rounded-xl border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-600 transition hover:bg-slate-100 hover:text-slate-900 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700 dark:hover:text-white"
              >
                Clear Map Filter
              </button>
            )}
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
                disabled={!hasMatches}
                onClick={() => onViewOnMap(previewOffsetArg)}
                title={
                  hasMatches
                    ? `Show ${sortedRows.length} matched ${sortedRows.length === 1 ? 'state' : 'states'} on the US map`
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
                disabled={!hasMatches}
                onClick={() => onExport(previewOffsetArg)}
                title={
                  hasMatches
                    ? `Send ${sortedRows.length} matched ${sortedRows.length === 1 ? 'state' : 'states'} and conditions to Export & Print`
                    : 'Match at least one state to export or print'
                }
                className="flex cursor-pointer items-center gap-1.5 rounded-xl bg-slate-900 px-3.5 py-1.5 text-xs font-semibold text-white transition hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-45 dark:bg-sky-500 dark:text-slate-950 dark:hover:bg-sky-400"
              >
                <Download size={14} />
                <span>Export</span>
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
