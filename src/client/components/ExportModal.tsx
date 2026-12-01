import {
  Check,
  Download,
  FileJson,
  FileSpreadsheet,
  Image,
  Printer,
  Search,
  SlidersHorizontal,
  Thermometer,
  X,
} from './Icons';
import { useMemo, useState } from 'react';
import { US_STATES } from '../../shared/states';
import type {
  StateDetailResponse,
  TempUnit,
  TimeZoneMode,
  USRegion,
  WeatherAlert,
  WeatherDatasetResponse,
} from '../../shared/types';
import { formatTemp, formatWind } from '../../shared/units';
import { getWmoInfo } from '../../shared/wmoCodes';
import {
  DEFAULT_EXPORT_FILTER,
  type ExportFilterConfig,
  type ExportFormat,
  type ExportScope,
  TEMP_OPERATOR_META,
  type TempConditionOperator,
  buildFilteredDatasetPayload,
  buildStateDetailCsv,
  buildStatesCsv,
  exportMapAsPng,
  getSortedStates,
  getStatesTempRange,
  resolveActiveTimestamp,
  resolveExportSelection,
  triggerDownload,
} from '../utils/exporters';
import { resolveStateSlice } from '../utils/scales';
import { formatTimestampLabel } from '../utils/time';
import { useDismiss } from '../utils/useDismiss';

const US_REGIONS: readonly USRegion[] = [
  'Northeast',
  'Southeast',
  'Midwest',
  'Southwest',
  'West',
  'Pacific',
];

const REGION_STATE_CODES: Record<USRegion, string[]> = US_REGIONS.reduce(
  (acc, region) => {
    acc[region] = US_STATES.filter((s) => s.region === region).map((s) => s.code);
    return acc;
  },
  {} as Record<USRegion, string[]>,
);

const TEMP_OPERATORS: readonly TempConditionOperator[] = ['gt', 'eq', 'lt'];

const FORMAT_OPTIONS: ReadonlyArray<{
  id: ExportFormat;
  label: string;
  actionLabel: string;
  iconClass: string;
}> = [
  { id: 'pdf', label: 'Print / PDF', actionLabel: 'Print / Save as PDF', iconClass: 'text-slate-600 dark:text-slate-300' },
  { id: 'csv', label: 'CSV', actionLabel: 'Export CSV', iconClass: 'text-emerald-600 dark:text-emerald-400' },
  { id: 'json', label: 'JSON', actionLabel: 'Export JSON', iconClass: 'text-amber-600 dark:text-amber-400' },
  { id: 'png', label: 'Map PNG', actionLabel: 'Export Map PNG', iconClass: 'text-sky-600 dark:text-sky-400' },
];

function FormatIcon({
  format,
  size = 13,
  className,
}: {
  format: ExportFormat;
  size?: number;
  className?: string;
}) {
  switch (format) {
    case 'pdf':
      return <Printer size={size} className={className} />;
    case 'csv':
      return <FileSpreadsheet size={size} className={className} />;
    case 'json':
      return <FileJson size={size} className={className} />;
    case 'png':
      return <Image size={size} className={className} />;
  }
}

interface ExportModalProps {
  open: boolean;
  onClose: () => void;
  scope: ExportScope;
  onScopeChange: (s: ExportScope) => void;
  format?: ExportFormat;
  onFormatChange?: (f: ExportFormat) => void;
  filter?: ExportFilterConfig;
  onFilterChange?: (next: ExportFilterConfig) => void;
  dataset: WeatherDatasetResponse | null;
  detail: StateDetailResponse | null;
  alerts?: WeatherAlert[];
  unit: TempUnit;
  timelineIndex: number;
  useTimeline: boolean;
  isDark: boolean;
  timeZoneMode?: TimeZoneMode;
  mapContainerRef: React.RefObject<HTMLDivElement | null>;
}

export function ExportModal({
  open,
  onClose,
  scope,
  onScopeChange,
  format: controlledFormat,
  onFormatChange,
  filter: controlledFilter,
  onFilterChange,
  dataset,
  detail,
  alerts = [],
  unit,
  timelineIndex,
  useTimeline,
  isDark,
  timeZoneMode = 'local',
  mapContainerRef,
}: ExportModalProps) {
  const [uncontrolledFormat, setUncontrolledFormat] = useState<ExportFormat>('pdf');
  const [uncontrolledFilter, setUncontrolledFilter] = useState<ExportFilterConfig>(DEFAULT_EXPORT_FILTER);
  const [stateQuery, setStateQuery] = useState('');
  const [pngBusy, setPngBusy] = useState(false);
  const [pngError, setPngError] = useState<string | null>(null);
  useDismiss(open, onClose);

  const format = controlledFormat ?? uncontrolledFormat;
  const setFormat = (next: ExportFormat) => {
    setPngError(null);
    if (onFormatChange) onFormatChange(next);
    else setUncontrolledFormat(next);
  };

  const filter = controlledFilter ?? uncontrolledFilter;
  const updateFilter = (next: ExportFilterConfig) => {
    setPngError(null);
    if (onFilterChange) onFilterChange(next);
    else setUncontrolledFilter(next);
  };

  const activeScope: ExportScope = scope === 'state' && !detail ? 'national' : scope;

  const allSortedStates = useMemo(
    () => (dataset ? getSortedStates(dataset.states) : []),
    [dataset],
  );

  const selection = useMemo(
    () =>
      dataset
        ? resolveExportSelection(dataset, activeScope, filter, unit, timelineIndex, useTimeline)
        : null,
    [dataset, activeScope, filter, unit, timelineIndex, useTimeline],
  );

  const tempRange = useMemo(
    () => (dataset ? getStatesTempRange(dataset.states, unit, timelineIndex, useTimeline) : null),
    [dataset, unit, timelineIndex, useTimeline],
  );

  const selectedCodeSet = useMemo(() => new Set(filter.selectedCodes), [filter.selectedCodes]);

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

  if (!open || !dataset || !selection) return null;

  const stateAlerts = detail?.alerts.length ? detail.alerts : alerts;
  const activeTimestamp = resolveActiveTimestamp(dataset, timelineIndex, useTimeline);
  const formattedTimestamp = formatTimestampLabel(activeTimestamp, timeZoneMode);
  const isCustomEmpty = activeScope === 'custom' && selection.states.length === 0;

  const csvFilename =
    activeScope === 'state' && detail
      ? `weather-${detail.code.toLowerCase()}.csv`
      : `${selection.filenameBase}.csv`;
  const jsonFilename =
    activeScope === 'state' && detail
      ? `weather-${detail.code.toLowerCase()}.json`
      : `${selection.filenameBase}.json`;
  const pngFilename =
    activeScope === 'state' && detail
      ? `weather-${detail.code.toLowerCase()}-map.png`
      : activeScope === 'custom'
        ? `${selection.filenameBase}.png`
        : 'us-weather-station.png';

  const pngTitle =
    activeScope === 'state' && detail
      ? `US Weather Station — ${detail.name} (${detail.code})`
      : activeScope === 'custom'
        ? `US Weather Station — ${selection.states.length} ${selection.states.length === 1 ? 'State' : 'States'}${
            selection.filterSummary ? ` (${selection.filterSummary})` : ''
          }`
        : 'US Weather Station — 50-State Snapshot';

  const handleToggleState = (code: string) => {
    const next = new Set(filter.selectedCodes);
    if (next.has(code)) next.delete(code);
    else next.add(code);
    updateFilter({ ...filter, selectedCodes: Array.from(next) });
  };

  const handleToggleRegion = (region: USRegion) => {
    const regionCodes = REGION_STATE_CODES[region];
    const allSelected = regionCodes.every((c) => selectedCodeSet.has(c));
    const next = new Set(filter.selectedCodes);
    for (const c of regionCodes) {
      if (allSelected) next.delete(c);
      else next.add(c);
    }
    updateFilter({ ...filter, selectedCodes: Array.from(next) });
  };

  const handleSelectAllStates = () => {
    updateFilter({ ...filter, selectedCodes: allSortedStates.map((s) => s.code) });
  };

  const handleClearStates = () => {
    updateFilter({ ...filter, selectedCodes: [] });
  };

  const handleDownloadCsv = () => {
    if (activeScope === 'state' && detail) {
      const csv = buildStateDetailCsv(detail, unit);
      triggerDownload(csvFilename, csv, 'text/csv;charset=utf-8');
    } else {
      const csv = buildStatesCsv(dataset, unit, timelineIndex, useTimeline, selection.states);
      triggerDownload(csvFilename, csv, 'text/csv;charset=utf-8');
    }
  };

  const handleDownloadJson = () => {
    const payload =
      activeScope === 'state' && detail
        ? detail
        : buildFilteredDatasetPayload(dataset, selection, filter, unit);
    triggerDownload(jsonFilename, JSON.stringify(payload, null, 2), 'application/json');
  };

  const handleDownloadPng = async () => {
    if (!mapContainerRef.current) return;
    setPngBusy(true);
    setPngError(null);
    try {
      await exportMapAsPng(
        mapContainerRef.current,
        pngTitle,
        `${dataset.mode === 'historical' ? 'Historical Archive' : 'Live Feed'} • ${formattedTimestamp}`,
        isDark,
        {
          filename: pngFilename,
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
        handleDownloadCsv();
        break;
      case 'json':
        handleDownloadJson();
        break;
      case 'png':
        void handleDownloadPng();
        break;
    }
  };

  const activeFormatMeta = FORMAT_OPTIONS.find((f) => f.id === format) ?? FORMAT_OPTIONS[0]!;
  const primaryDisabled = isCustomEmpty || (format === 'png' && pngBusy);

  const footerHint = pngError
    ? pngError
    : format === 'pdf'
      ? 'Ink-friendly white paper layout enabled for print'
      : format === 'csv'
        ? `UTF-8 CSV spreadsheet • ${csvFilename}`
        : format === 'json'
          ? `Structured JSON dataset • ${jsonFilename}`
          : activeScope === 'custom'
            ? `High-res 1950×1330 map PNG (non-matching states dimmed) • ${pngFilename}`
            : `High-res 1950×1330 map PNG • ${pngFilename}`;

  const previewRows = selection.states.slice(0, 15);
  const customTabCount =
    activeScope === 'custom'
      ? selection.states.length
      : filter.mode === 'states' && filter.selectedCodes.length > 0
        ? filter.selectedCodes.length
        : null;

  return (
    <div
      className="no-print fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4 backdrop-blur-xs"
      onClick={onClose}
    >
      <div
        className="flex max-h-[90vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl dark:border-slate-700 dark:bg-slate-900"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-slate-100 px-5 py-3.5 dark:border-slate-800">
          <div>
            <h2 className="text-base font-semibold text-slate-900 dark:text-white">
              Print &amp; Export Weather Report
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Choose scope, optional state or temperature filters, and export format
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

        {/* Scope & Format Configuration */}
        <div className="space-y-2.5 border-b border-slate-100 px-5 py-3 dark:border-slate-800">
          {/* Row 1: Scope */}
          <div className="flex flex-wrap items-center gap-2.5">
            <span className="w-14 shrink-0 text-[10px] font-semibold tracking-wider text-slate-400 uppercase">
              Scope
            </span>
            <div className="flex flex-wrap items-center rounded-xl bg-slate-100 p-0.5 text-xs font-medium dark:bg-slate-800">
              <button
                type="button"
                onClick={() => onScopeChange('national')}
                aria-pressed={activeScope === 'national'}
                className={`cursor-pointer rounded-lg px-3 py-1.5 transition ${
                  activeScope === 'national'
                    ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-700 dark:text-white'
                    : 'text-slate-500 hover:text-slate-700 dark:text-slate-400 dark:hover:text-slate-200'
                }`}
              >
                All 50 States
              </button>
              <button
                type="button"
                onClick={() => onScopeChange('custom')}
                aria-pressed={activeScope === 'custom'}
                className={`flex cursor-pointer items-center gap-1.5 rounded-lg px-3 py-1.5 transition ${
                  activeScope === 'custom'
                    ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-700 dark:text-white'
                    : 'text-slate-500 hover:text-slate-700 dark:text-slate-400 dark:hover:text-slate-200'
                }`}
              >
                <SlidersHorizontal size={12} />
                <span>Custom Subset</span>
                {customTabCount !== null && (
                  <span
                    className={`rounded-full px-1.5 py-0.5 text-[10px] leading-none font-semibold tabular-nums ${
                      activeScope === 'custom'
                        ? 'bg-sky-100 text-sky-700 dark:bg-sky-500/25 dark:text-sky-300'
                        : 'bg-slate-200/80 text-slate-600 dark:bg-slate-700 dark:text-slate-300'
                    }`}
                  >
                    {customTabCount}
                  </span>
                )}
              </button>
              <button
                type="button"
                disabled={!detail}
                onClick={() => onScopeChange('state')}
                aria-pressed={activeScope === 'state'}
                className={`cursor-pointer rounded-lg px-3 py-1.5 transition disabled:cursor-not-allowed disabled:opacity-40 ${
                  activeScope === 'state'
                    ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-700 dark:text-white'
                    : 'text-slate-500 hover:text-slate-700 dark:text-slate-400 dark:hover:text-slate-200'
                }`}
              >
                {detail ? `${detail.name} (${detail.code})` : 'Select a State to Enable'}
              </button>
            </div>
          </div>

          {/* Row 2: Export Format Radio Group */}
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
                      {checked && (
                        <span className="h-1.5 w-1.5 rounded-full bg-sky-600 dark:bg-sky-400" />
                      )}
                    </span>
                    <FormatIcon format={opt.id} size={13} className={opt.iconClass} />
                    <span>{opt.label}</span>
                  </label>
                );
              })}
            </div>
          </div>
        </div>

        {/* Scrollable Body: Custom Filter Panel + Preview Area */}
        <div className="min-h-0 flex-1 overflow-y-auto">
        {/* Custom Subset Filter Panel */}
        {activeScope === 'custom' && (
          <div className="space-y-3 border-b border-slate-100 bg-slate-50/70 px-5 py-3 dark:border-slate-800 dark:bg-slate-900/60">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center rounded-xl bg-slate-200/70 p-0.5 text-xs font-medium dark:bg-slate-800">
                <button
                  type="button"
                  onClick={() => updateFilter({ ...filter, mode: 'states' })}
                  aria-pressed={filter.mode === 'states'}
                  className={`flex items-center gap-1.5 rounded-lg px-2.5 py-1 transition ${
                    filter.mode === 'states'
                      ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-700 dark:text-white'
                      : 'text-slate-500 hover:text-slate-700 dark:text-slate-400 dark:hover:text-slate-200'
                  }`}
                >
                  <Check size={12} />
                  <span>Select States</span>
                </button>
                <button
                  type="button"
                  onClick={() => updateFilter({ ...filter, mode: 'temperature' })}
                  aria-pressed={filter.mode === 'temperature'}
                  className={`flex items-center gap-1.5 rounded-lg px-2.5 py-1 transition ${
                    filter.mode === 'temperature'
                      ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-700 dark:text-white'
                      : 'text-slate-500 hover:text-slate-700 dark:text-slate-400 dark:hover:text-slate-200'
                  }`}
                >
                  <Thermometer size={12} />
                  <span>Temperature Condition</span>
                </button>
              </div>

              <div className="text-[11px] font-medium text-slate-500 tabular-nums dark:text-slate-400">
                <span className="font-semibold text-slate-800 dark:text-slate-200">
                  {selection.states.length}
                </span>{' '}
                of {allSortedStates.length} states{' '}
                {filter.mode === 'states' ? 'selected' : 'matched'}
              </div>
            </div>

            {filter.mode === 'states' ? (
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
                      onClick={handleSelectAllStates}
                      disabled={filter.selectedCodes.length === allSortedStates.length}
                      className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-40 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
                    >
                      Select All
                    </button>
                    <button
                      type="button"
                      onClick={handleClearStates}
                      disabled={filter.selectedCodes.length === 0}
                      className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 font-medium text-slate-700 hover:bg-slate-100 disabled:opacity-40 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
                    >
                      Clear
                    </button>
                  </div>
                </div>

                {/* Region quick-toggles */}
                <div className="flex flex-wrap items-center gap-1">
                  <span className="mr-1 text-[10px] font-semibold text-slate-400 uppercase">
                    Regions:
                  </span>
                  {US_REGIONS.map((region) => {
                    const codes = REGION_STATE_CODES[region];
                    const selectedInRegion = codes.filter((c) => selectedCodeSet.has(c)).length;
                    const allInRegion = selectedInRegion === codes.length;
                    const someInRegion = selectedInRegion > 0 && !allInRegion;
                    return (
                      <button
                        key={region}
                        type="button"
                        onClick={() => handleToggleRegion(region)}
                        aria-pressed={allInRegion}
                        className={`rounded-md border px-2 py-0.5 text-[10.5px] font-medium transition ${
                          allInRegion
                            ? 'border-sky-500 bg-sky-500/15 text-sky-700 dark:border-sky-400 dark:text-sky-300'
                            : someInRegion
                              ? 'border-sky-300 bg-white text-slate-700 dark:border-sky-500/50 dark:bg-slate-800 dark:text-slate-200'
                              : 'border-slate-200 bg-white text-slate-500 hover:text-slate-800 dark:border-slate-700 dark:bg-slate-800/70 dark:text-slate-400 dark:hover:text-slate-200'
                        }`}
                      >
                        {region}
                        {selectedInRegion > 0 ? ` (${selectedInRegion})` : ''}
                      </button>
                    );
                  })}
                </div>

                {/* 50-state toggle grid */}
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
                            onClick={() => handleToggleState(snap.code)}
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
                            <span className="shrink-0 text-[10px] text-slate-400 tabular-nums dark:text-slate-400">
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
            ) : (
              /* Temperature Condition Builder */
              <div className="space-y-2.5">
                <div className="flex flex-wrap items-center gap-2">
                  <div
                    role="group"
                    aria-label="Temperature condition operator"
                    className="flex items-center rounded-xl bg-slate-200/70 p-0.5 text-xs font-medium dark:bg-slate-800"
                  >
                    {TEMP_OPERATORS.map((op) => {
                      const meta = TEMP_OPERATOR_META[op];
                      const active = filter.tempOperator === op;
                      return (
                        <button
                          key={op}
                          type="button"
                          onClick={() => updateFilter({ ...filter, tempOperator: op })}
                          aria-pressed={active}
                          className={`rounded-lg px-2.5 py-1.5 transition ${
                            active
                              ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-700 dark:text-white'
                              : 'text-slate-500 hover:text-slate-700 dark:text-slate-400 dark:hover:text-slate-200'
                          }`}
                        >
                          <span className="mr-1 font-mono font-bold text-sky-600 dark:text-sky-400">
                            {meta.symbol}
                          </span>
                          <span>{meta.label}</span>
                        </button>
                      );
                    })}
                  </div>

                  <div className="relative flex items-center">
                    <input
                      type="number"
                      step="1"
                      inputMode="numeric"
                      value={filter.tempValue}
                      onChange={(e) => updateFilter({ ...filter, tempValue: e.target.value })}
                      placeholder={unit === 'C' ? 'e.g. 20' : 'e.g. 65'}
                      aria-label={`Temperature threshold in degrees ${unit}`}
                      className="w-28 rounded-xl border border-slate-200 bg-white py-1.5 pr-9 pl-3 text-xs font-semibold text-slate-900 tabular-nums placeholder:font-normal placeholder:text-slate-400 focus:border-sky-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-white"
                    />
                    <span className="pointer-events-none absolute right-2.5 text-xs font-semibold text-slate-400">
                      °{unit}
                    </span>
                  </div>

                  {filter.tempValue && (
                    <button
                      type="button"
                      onClick={() => updateFilter({ ...filter, tempValue: '' })}
                      className="rounded-lg px-2 py-1 text-[11px] font-medium text-slate-500 hover:bg-slate-200/70 hover:text-slate-700 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-200"
                    >
                      Clear
                    </button>
                  )}
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500 dark:text-slate-400">
                  <span className="tabular-nums">
                    {tempRange
                      ? `Snapshot temperature range: ${tempRange.min}°${unit} – ${tempRange.max}°${unit} (compared against displayed rounded temp)`
                      : 'Enter a temperature threshold to filter states.'}
                  </span>
                  {selection.states.length > 0 && (
                    <button
                      type="button"
                      onClick={() =>
                        updateFilter({
                          ...filter,
                          mode: 'states',
                          selectedCodes: selection.states.map((s) => s.code),
                        })
                      }
                      className="font-medium text-sky-600 hover:underline dark:text-sky-400"
                    >
                      Edit {selection.states.length} matched in state list →
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>
        )}

        {/* Preview Area */}
        <div className="bg-slate-50/70 p-5 dark:bg-slate-950/50">
          <div className="rounded-xl border border-slate-200 bg-white p-4 text-slate-900 shadow-xs">
            <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-slate-200 pb-2">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm font-bold">
                  {activeScope === 'state' && detail
                    ? `${detail.name} (${detail.code}) — ${detail.city}`
                    : activeScope === 'custom'
                      ? `Custom Weather Briefing Preview (${selection.states.length} ${
                          selection.states.length === 1 ? 'State' : 'States'
                        })`
                      : '50-State Weather Briefing Preview'}
                </span>
                {selection.filterSummary && (
                  <span className="rounded-md bg-sky-50 px-2 py-0.5 text-[10px] font-semibold text-sky-700 ring-1 ring-sky-200">
                    {selection.filterSummary}
                  </span>
                )}
              </div>
              <div className="text-[11px] text-slate-500 tabular-nums">
                {dataset.mode === 'historical'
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
                    Highlighting {selection.states.length} of {allSortedStates.length} states on the
                    exported map ({selection.states.slice(0, 12).map((s) => s.code).join(', ')}
                    {selection.states.length > 12 ? `, +${selection.states.length - 12} more` : ''}
                    ); remaining states will be dimmed.
                  </p>
                )}
              </div>
            ) : activeScope === 'state' && detail ? (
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
                          <td className="py-1 font-semibold">
                            {formatTemp(s.temperatureF, unit, true)}
                          </td>
                          <td className="py-1">{getWmoInfo(s.weatherCode).shortLabel}</td>
                          <td className="py-1">{formatWind(s.windSpeedMph, unit)}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
                <div className="mt-2 text-center text-[10px] text-slate-400">
                  {selection.states.length > previewRows.length
                    ? `Showing ${previewRows.length} of ${selection.states.length} states in preview • All ${selection.states.length} states included in ${activeFormatMeta.label}`
                    : `Showing all ${selection.states.length} ${
                        selection.states.length === 1 ? 'state' : 'states'
                      } included in ${activeFormatMeta.label}`}
                </div>
              </div>
            )}
          </div>
        </div>
        </div>

        {/* Footer */}
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-slate-100 px-5 py-3 dark:border-slate-800">
          <span className="flex min-w-0 items-center gap-1.5 text-[11px] text-slate-400">
            <Download size={12} className="shrink-0" />
            <span className={`truncate ${pngError ? 'text-rose-500' : ''}`}>{footerHint}</span>
          </span>
          <div className="flex items-center gap-2">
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
              <FormatIcon format={format} size={14} />
              <span>
                {format === 'png' && pngBusy ? 'Saving PNG...' : activeFormatMeta.actionLabel}
              </span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
