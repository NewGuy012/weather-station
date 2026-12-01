import {
  ArrowLeftRight,
  Calendar,
  Check,
  Clock,
  Compass,
  Moon,
  Palette,
  Printer,
  Radio,
  RefreshCw,
  RotateCcw,
  Search,
  Settings,
  Sun,
} from './Icons';
import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { HISTORICAL_PRESETS } from '../../shared/presets';
import type {
  ColormapId,
  MetricLayer,
  PrecipView,
  StateMeta,
  TempUnit,
  ThemeMode,
  TimeZoneMode,
  WeatherMode,
} from '../../shared/types';
import { isEditableTarget } from '../utils/mapViewport';
import { COLORMAPS, resolveMetricStops, stopsToCssGradient } from '../utils/scales';
import {
  formatRelativeAge,
  formatTimestampLabel,
  getLocalTimeZoneAbbr,
} from '../utils/time';
import { useDismiss } from '../utils/useDismiss';

interface TopBarProps {
  mode: WeatherMode;
  onModeChange: (mode: WeatherMode) => void;
  unit: TempUnit;
  onUnitChange: (unit: TempUnit) => void;
  theme: ThemeMode;
  onThemeToggle: () => void;
  metric?: MetricLayer;
  precipView?: PrecipView;
  colormap?: ColormapId;
  onColormapChange?: (c: ColormapId) => void;
  reverseColormap?: boolean;
  onToggleReverseColormap?: () => void;
  startDate: string;
  endDate: string;
  activePresetId?: string;
  onSelectPreset: (presetId: string) => void;
  onSelectCustomDates: (startDate: string, endDate: string) => void;
  statesMeta: StateMeta[];
  onSelectState: (code: string) => void;
  onRefresh: () => void;
  onResetView?: () => void;
  canResetView?: boolean;
  onOpenExport: () => void;
  initialSettingsOpen?: boolean;
  isLoading: boolean;
  sourceLabel: string;
  liveTimestamp?: string;
  isCached?: boolean;
  isStale?: boolean;
  isPartialData?: boolean;
  alertsUnavailable?: boolean;
  timeZoneMode?: TimeZoneMode;
  onTimeZoneModeChange?: (tz: TimeZoneMode) => void;
}

function SegmentedSetting({
  label,
  fontClass = 'font-medium',
  options,
}: {
  label: string;
  fontClass?: string;
  options: Array<{
    key: string;
    active: boolean;
    onClick: () => void;
    content: ReactNode;
    activeClass?: string;
  }>;
}) {
  return (
    <div>
      <div className="mb-1.5 text-[10px] font-semibold tracking-wider text-slate-400 uppercase">
        {label}
      </div>
      <div className={`grid grid-cols-2 gap-1 rounded-xl bg-slate-100 p-0.5 text-xs ${fontClass} dark:bg-slate-800`}>
        {options.map((opt) => (
          <button
            key={opt.key}
            type="button"
            onClick={opt.onClick}
            aria-pressed={opt.active}
            className={`flex items-center justify-center gap-1.5 rounded-lg px-2 py-1.5 transition ${
              opt.active
                ? opt.activeClass ?? 'bg-white text-slate-900 shadow-xs dark:bg-slate-700 dark:text-white'
                : 'text-slate-500 hover:text-slate-700 dark:text-slate-400 dark:hover:text-slate-200'
            }`}
          >
            {opt.content}
          </button>
        ))}
      </div>
    </div>
  );
}

export function TopBar({
  mode,
  onModeChange,
  unit,
  onUnitChange,
  theme,
  onThemeToggle,
  metric = 'temperature',
  precipView = 'rate',
  colormap = 'default',
  onColormapChange,
  reverseColormap = false,
  onToggleReverseColormap,
  startDate,
  endDate,
  activePresetId,
  onSelectPreset,
  onSelectCustomDates,
  statesMeta,
  onSelectState,
  onRefresh,
  onResetView,
  canResetView = false,
  onOpenExport,
  initialSettingsOpen = false,
  isLoading,
  sourceLabel,
  liveTimestamp,
  isCached = false,
  isStale = false,
  isPartialData = false,
  alertsUnavailable = false,
  timeZoneMode = 'local',
  onTimeZoneModeChange,
}: TopBarProps) {
  const [searchQuery, setSearchQuery] = useState('');
  const [searchOpen, setSearchOpen] = useState(false);
  const [dateMenuOpen, setDateMenuOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(initialSettingsOpen);
  const [customStart, setCustomStart] = useState(startDate);
  const [customEnd, setCustomEnd] = useState(endDate);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const searchRef = useRef<HTMLDivElement>(null);
  const dateMenuRef = useRef<HTMLDivElement>(null);
  const settingsRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setCustomStart(startDate);
    setCustomEnd(endDate);
  }, [startDate, endDate]);

  useDismiss(dateMenuOpen, () => setDateMenuOpen(false), dateMenuRef);
  useDismiss(searchOpen, () => setSearchOpen(false), searchRef);
  useDismiss(settingsOpen, () => setSettingsOpen(false), settingsRef);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const openSearch =
        ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') ||
        (e.key === '/' && !isEditableTarget(e.target));
      if (!openSearch) return;
      e.preventDefault();
      setDateMenuOpen(false);
      setSettingsOpen(false);
      setSearchOpen(true);
      requestAnimationFrame(() => searchInputRef.current?.focus());
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const searchResults = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return statesMeta.slice(0, 8);
    return statesMeta
      .filter(
        (s) =>
          s.name.toLowerCase().includes(q) ||
          s.code.toLowerCase() === q ||
          s.primaryCity.toLowerCase().includes(q) ||
          s.cities.some((c) => c.name.toLowerCase().includes(q)),
      )
      .slice(0, 8);
  }, [searchQuery, statesMeta]);

  const localTzAbbr = useMemo(() => getLocalTimeZoneAbbr(), []);
  const liveLabel = liveTimestamp ? formatTimestampLabel(liveTimestamp, timeZoneMode) : null;
  const isDegraded = isStale || isPartialData || alertsUnavailable;
  const displaySourceLabel = alertsUnavailable ? `${sourceLabel} • Alerts N/A` : sourceLabel;
  const sourceTooltip = [
    sourceLabel,
    'Weather & Air Quality: Open-Meteo',
    mode === 'live' ? 'Alerts & Radar: NOAA/NWS' : 'Historical Radar: Iowa State IEM NEXRAD',
    isStale ? 'Serving cached weather within 6h grace while upstream refreshes' : null,
    isPartialData ? 'Some state batches fell back to prior snapshots' : null,
    alertsUnavailable ? 'NWS alerts feed is temporarily unavailable' : null,
  ]
    .filter(Boolean)
    .join(' • ');
  const liveTitle = liveTimestamp
    ? [
        `Live observations: ${(() => {
          const localStr = formatTimestampLabel(liveTimestamp, 'local');
          const utcStr = formatTimestampLabel(liveTimestamp, 'utc');
          return localStr === utcStr ? utcStr : `${localStr} (${utcStr})`;
        })()}`,
        formatRelativeAge(liveTimestamp),
        isStale ? 'Stale cache' : isCached ? 'Cached' : 'Fresh',
        onTimeZoneModeChange ? 'Click to switch Local / UTC' : null,
      ]
        .filter(Boolean)
        .join(' • ')
    : 'Loading live weather timestamp...';

  const livePillClass = isStale
    ? 'flex shrink-0 items-center gap-1.5 rounded-xl border border-amber-300/80 bg-amber-50/70 px-2 py-1.5 text-xs font-medium whitespace-nowrap text-amber-800 transition lg:px-2.5 dark:border-amber-500/40 dark:bg-amber-950/40 dark:text-amber-200'
    : 'flex shrink-0 items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-2 py-1.5 text-xs font-medium whitespace-nowrap text-slate-700 transition lg:px-2.5 dark:border-slate-700 dark:bg-slate-800/80 dark:text-slate-200';
  const livePillContent = liveLabel ? (
    <>
      <Clock size={13} className={`shrink-0 ${isStale ? 'text-amber-500' : 'text-emerald-500'}`} />
      <span className="tabular-nums">{liveLabel}</span>
    </>
  ) : (
    <>
      <Clock size={13} className="shrink-0 animate-pulse text-emerald-500/70" />
      <span className="tabular-nums text-slate-400 dark:text-slate-500">Syncing...</span>
    </>
  );

  return (
    <header className="no-print pointer-events-none fixed inset-x-0 top-3 z-[45] flex justify-center px-3">
      <div className="pointer-events-auto flex w-full max-w-[86.25rem] flex-wrap items-center justify-between gap-x-1.5 gap-y-1.5 rounded-2xl border border-slate-200/80 bg-white/85 px-2.5 py-2 shadow-sm backdrop-blur-md lg:gap-x-2 lg:px-3 dark:border-slate-700/60 dark:bg-slate-900/85">
        <div className="order-1 flex shrink-0 items-center gap-2">
          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-slate-900 text-white dark:bg-sky-500 dark:text-slate-950">
            <Compass size={17} />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h1 className="text-sm font-semibold tracking-tight whitespace-nowrap text-slate-900 dark:text-white">
                US Weather Station
              </h1>
              <span className="hidden shrink-0 rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-medium text-slate-600 2xl:inline-block dark:bg-slate-800 dark:text-slate-300">
                50 States
              </span>
            </div>
            <p
              title={sourceTooltip}
              className={`hidden max-w-[18rem] truncate text-[11px] lg:block ${
                isDegraded
                  ? 'font-medium text-amber-600 dark:text-amber-400'
                  : 'text-slate-500 dark:text-slate-400'
              }`}
            >
              {displaySourceLabel}
            </p>
          </div>
        </div>

        <div className="order-3 flex w-full min-w-0 items-center justify-between gap-1.5 md:contents">
          <div className="flex min-w-0 shrink-0 items-center gap-1.5 md:order-2 md:mx-auto lg:gap-2">
            <div className="flex shrink-0 items-center rounded-xl bg-slate-100 p-0.5 dark:bg-slate-800">
            <button
              type="button"
              onClick={() => onModeChange('live')}
              aria-label="Live mode"
              title="Live mode"
              className={`flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium whitespace-nowrap transition ${
                mode === 'live'
                  ? 'bg-white text-sky-700 shadow-xs dark:bg-sky-500/20 dark:text-sky-300'
                  : 'text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200'
              }`}
            >
              <Radio size={13} className={mode === 'live' ? 'animate-pulse text-emerald-500' : ''} />
              <span className="hidden min-[860px]:inline">Live</span>
            </button>
            <button
              type="button"
              onClick={() => onModeChange('historical')}
              aria-label="Historical mode"
              title="Historical mode"
              className={`flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium whitespace-nowrap transition ${
                mode === 'historical'
                  ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-700 dark:text-white'
                  : 'text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200'
              }`}
            >
              <Calendar size={13} />
              <span className="hidden min-[860px]:inline">Historical</span>
            </button>
          </div>

          {mode === 'live' &&
            (onTimeZoneModeChange && liveLabel ? (
              <button
                type="button"
                onClick={() => onTimeZoneModeChange(timeZoneMode === 'local' ? 'utc' : 'local')}
                aria-label={`Live timestamp: ${liveLabel}. Switch to ${timeZoneMode === 'local' ? 'UTC' : 'local time'}`}
                title={liveTitle}
                className={`${livePillClass} hover:bg-slate-50 dark:hover:bg-slate-800`}
              >
                {livePillContent}
              </button>
            ) : (
              <div
                aria-label={liveLabel ? `Live timestamp: ${liveLabel}` : 'Syncing live timestamp'}
                title={liveTitle}
                className={livePillClass}
              >
                {livePillContent}
              </div>
            ))}

          {mode === 'historical' && (
            <div ref={dateMenuRef} className="relative shrink-0">
              <button
                type="button"
                onClick={() => {
                  setSettingsOpen(false);
                  setSearchOpen(false);
                  setDateMenuOpen((v) => !v);
                }}
                className="flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-1.5 py-1.5 text-xs font-medium whitespace-nowrap text-slate-700 hover:bg-slate-50 sm:px-2 lg:px-2.5 dark:border-slate-700 dark:bg-slate-800/80 dark:text-slate-200 dark:hover:bg-slate-800"
              >
                <Calendar size={13} className="shrink-0 text-sky-500" />
                <span className="tabular-nums">
                  {startDate} → {endDate}
                </span>
              </button>

              {dateMenuOpen && (
                <div className="absolute top-11 -left-16 z-50 w-[min(20rem,calc(100vw-2rem))] rounded-2xl border border-slate-200 bg-white p-3 shadow-xl sm:left-0 dark:border-slate-700 dark:bg-slate-900">
                  <div className="text-[11px] font-semibold tracking-wider text-slate-400 uppercase">
                    Curated Archive Events
                  </div>
                  <div className="mt-1.5 flex flex-col gap-1">
                    {HISTORICAL_PRESETS.map((p) => (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => {
                          onSelectPreset(p.id);
                          setDateMenuOpen(false);
                        }}
                        className={`rounded-xl px-2.5 py-2 text-left transition ${
                          activePresetId === p.id
                            ? 'bg-sky-50 text-sky-900 ring-1 ring-sky-200 dark:bg-sky-500/15 dark:text-sky-200 dark:ring-sky-500/30'
                            : 'hover:bg-slate-50 dark:hover:bg-slate-800/70'
                        }`}
                      >
                        <div className="text-xs font-semibold">{p.label}</div>
                        <div className="text-[11px] text-slate-500 dark:text-slate-400">
                          {p.subtitle}
                        </div>
                      </button>
                    ))}
                  </div>

                  <div className="mt-3 border-t border-slate-100 pt-3 dark:border-slate-800">
                    <div className="text-[11px] font-semibold tracking-wider text-slate-400 uppercase">
                      Custom Date Range (1940–Present, ≤10d)
                    </div>
                    <div className="mt-2 grid grid-cols-2 gap-2">
                      <input
                        type="date"
                        value={customStart}
                        min="1940-01-01"
                        onChange={(e) => setCustomStart(e.target.value)}
                        className="rounded-lg border border-slate-200 bg-slate-50 px-2 py-1 text-xs dark:border-slate-700 dark:bg-slate-800"
                      />
                      <input
                        type="date"
                        value={customEnd}
                        min="1940-01-01"
                        onChange={(e) => setCustomEnd(e.target.value)}
                        className="rounded-lg border border-slate-200 bg-slate-50 px-2 py-1 text-xs dark:border-slate-700 dark:bg-slate-800"
                      />
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        onSelectCustomDates(customStart, customEnd);
                        setDateMenuOpen(false);
                      }}
                      className="mt-2 w-full rounded-lg bg-slate-900 py-1.5 text-xs font-medium text-white hover:bg-slate-800 dark:bg-sky-500 dark:text-slate-950 dark:hover:bg-sky-400"
                    >
                      Load Historical Window
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}
          </div>

          <div ref={searchRef} className="relative min-w-0 flex-1 md:order-3 md:flex-initial md:shrink">
            <div className="flex min-w-0 items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-2 py-1.5 text-xs lg:px-2.5 dark:border-slate-700 dark:bg-slate-800/80">
              <Search size={13} className="shrink-0 text-slate-400" />
              <input
                ref={searchInputRef}
                type="text"
                value={searchQuery}
                onFocus={() => {
                  setDateMenuOpen(false);
                  setSettingsOpen(false);
                  setSearchOpen(true);
                }}
                onChange={(e) => {
                  setSearchQuery(e.target.value);
                  setSearchOpen(true);
                }}
                placeholder="Find state or city..."
                className="w-full min-w-0 shrink bg-transparent text-xs text-slate-800 placeholder:text-slate-400 focus:outline-none md:w-24 md:min-w-20 lg:w-28 xl:w-32 min-[1440px]:w-36 dark:text-slate-100"
              />
              <kbd className="hidden shrink-0 rounded bg-slate-100 px-1 py-0.5 text-[10px] text-slate-400 xl:inline dark:bg-slate-700">
                ⌘K
              </kbd>
            </div>

            {searchOpen && searchResults.length > 0 && (
              <div className="absolute top-10 right-0 z-50 w-64 rounded-xl border border-slate-200 bg-white p-1.5 shadow-xl dark:border-slate-700 dark:bg-slate-900">
                {searchResults.map((s) => (
                  <button
                    key={s.code}
                    type="button"
                    onClick={() => {
                      onSelectState(s.code);
                      setSearchQuery('');
                      setSearchOpen(false);
                    }}
                    className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-xs hover:bg-slate-100 dark:hover:bg-slate-800"
                  >
                    <div>
                      <span className="font-medium text-slate-900 dark:text-slate-100">{s.name}</span>
                      <span className="ml-1.5 text-[11px] text-slate-400">{s.primaryCity}</span>
                    </div>
                    <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold text-slate-500 dark:bg-slate-800 dark:text-slate-400">
                      {s.code}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>

        <div className="order-2 flex shrink-0 flex-nowrap items-center gap-1.5 md:order-4">
          <button
            type="button"
            onClick={() => {
              setDateMenuOpen(false);
              setSearchOpen(false);
              setSettingsOpen(false);
              onResetView?.();
            }}
            disabled={!canResetView || !onResetView}
            aria-label="Reset map view"
            title={
              canResetView
                ? 'Reset map zoom and pan (0)'
                : 'Map is at default zoom and pan'
            }
            className={`flex shrink-0 items-center gap-1.5 rounded-xl border px-2.5 py-1.5 text-xs font-medium whitespace-nowrap transition ${
              canResetView && onResetView
                ? 'border-slate-200 bg-white text-sky-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-sky-300 dark:hover:bg-slate-700'
                : 'cursor-default border-slate-200 bg-white text-slate-400 opacity-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-500'
            }`}
          >
            <RotateCcw size={13} className="shrink-0" />
            <span className="hidden min-[360px]:inline">Reset View</span>
          </button>

          <div ref={settingsRef} className="relative shrink-0">
            <button
              type="button"
              onClick={() => {
                setDateMenuOpen(false);
                setSearchOpen(false);
                setSettingsOpen((v) => !v);
              }}
              aria-label="Settings"
              aria-expanded={settingsOpen}
              aria-haspopup="dialog"
              title="Display, Colormap, Refresh & Export Settings"
              className={`flex h-[30px] w-[30px] shrink-0 items-center justify-center rounded-xl border transition ${
                settingsOpen
                  ? 'border-sky-500 bg-sky-50 text-sky-700 dark:border-sky-400 dark:bg-sky-500/20 dark:text-sky-300'
                  : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700'
              }`}
            >
              <Settings size={15} />
            </button>

            {settingsOpen && (
              <div
                role="dialog"
                aria-label="Display, colormap, refresh, and export settings"
                className="absolute top-11 right-0 z-50 w-72 max-h-[calc(100vh-5.5rem)] overflow-y-auto rounded-2xl border border-slate-200/90 bg-white/95 p-3 shadow-xl backdrop-blur-lg dark:border-slate-700/80 dark:bg-slate-900/95"
              >
                <div className="space-y-2.5">
                  <SegmentedSetting
                    label="Units"
                    fontClass="font-semibold"
                    options={[
                      { key: 'F', active: unit === 'F', onClick: () => onUnitChange('F'), content: '°F • Imperial' },
                      { key: 'C', active: unit === 'C', onClick: () => onUnitChange('C'), content: '°C • Metric' },
                    ]}
                  />

                  <SegmentedSetting
                    label="Appearance"
                    options={[
                      {
                        key: 'light',
                        active: theme === 'light',
                        onClick: () => {
                          if (theme !== 'light') onThemeToggle();
                        },
                        activeClass: 'bg-white text-slate-900 shadow-xs',
                        content: (
                          <>
                            <Sun size={13} className={theme === 'light' ? 'text-amber-500' : ''} />
                            <span>Light</span>
                          </>
                        ),
                      },
                      {
                        key: 'dark',
                        active: theme === 'dark',
                        onClick: () => {
                          if (theme !== 'dark') onThemeToggle();
                        },
                        activeClass: 'bg-slate-700 text-white shadow-xs',
                        content: (
                          <>
                            <Moon size={13} />
                            <span>Dark</span>
                          </>
                        ),
                      },
                    ]}
                  />

                  {onTimeZoneModeChange && (
                    <SegmentedSetting
                      label="Time Zone"
                      options={[
                        {
                          key: 'local',
                          active: timeZoneMode === 'local',
                          onClick: () => onTimeZoneModeChange('local'),
                          content: localTzAbbr ? `Local (${localTzAbbr})` : 'Local',
                        },
                        {
                          key: 'utc',
                          active: timeZoneMode === 'utc',
                          onClick: () => onTimeZoneModeChange('utc'),
                          content: 'UTC',
                        },
                      ]}
                    />
                  )}

                  {onColormapChange && (
                    <div className="border-t border-slate-100 pt-2.5 dark:border-slate-800">
                      <div className="mb-1.5 flex items-center justify-between">
                        <div className="flex items-center gap-1.5">
                          <Palette size={12} className="text-sky-500" />
                          <span className="text-[10px] font-semibold tracking-wider text-slate-400 uppercase">
                            Colormap
                          </span>
                          <kbd className="rounded bg-slate-100 px-1 py-0.5 text-[9px] font-semibold text-slate-400 dark:bg-slate-800 dark:text-slate-500">
                            C
                          </kbd>
                        </div>
                        {onToggleReverseColormap && (
                          <button
                            type="button"
                            onClick={onToggleReverseColormap}
                            aria-pressed={reverseColormap}
                            title="Reverse color scale (Shift+C)"
                            className={`flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[10px] font-medium transition ${
                              reverseColormap
                                ? 'bg-sky-600 text-white dark:bg-sky-500 dark:text-slate-950'
                                : 'bg-slate-100 text-slate-600 hover:bg-slate-200/70 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700'
                            }`}
                          >
                            <ArrowLeftRight size={10} />
                            <span>Flip</span>
                          </button>
                        )}
                      </div>

                      <div className="space-y-0.5">
                        {COLORMAPS.map((opt) => {
                          const selected = opt.id === colormap;
                          const previewStops = resolveMetricStops(
                            metric,
                            opt.id,
                            reverseColormap,
                            unit,
                            precipView,
                          );
                          const previewGradient = stopsToCssGradient(previewStops);
                          return (
                            <button
                              key={opt.id}
                              type="button"
                              onClick={() => onColormapChange(opt.id)}
                              aria-pressed={selected}
                              className={`flex w-full items-center gap-2.5 rounded-xl px-2 py-1.5 text-left transition ${
                                selected
                                  ? 'bg-sky-50 text-sky-900 ring-1 ring-sky-200 dark:bg-sky-500/15 dark:text-sky-200 dark:ring-sky-500/30'
                                  : 'hover:bg-slate-100/80 dark:hover:bg-slate-800/70'
                              }`}
                            >
                              <span
                                className="h-2.5 w-10 shrink-0 rounded-full ring-1 ring-black/10 dark:ring-white/10"
                                style={{ background: previewGradient }}
                              />
                              <div className="min-w-0 flex-1">
                                <div className="text-xs leading-tight font-semibold text-slate-900 dark:text-white">
                                  {opt.label}
                                </div>
                                <div className="truncate text-[10px] text-slate-500 dark:text-slate-400">
                                  {opt.description}
                                </div>
                              </div>
                              {selected && (
                                <Check size={13} className="shrink-0 text-sky-600 dark:text-sky-400" />
                              )}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  <div className="space-y-1.5 border-t border-slate-100 pt-2.5 dark:border-slate-800">
                    {mode === 'live' && (
                      <button
                        type="button"
                        onClick={onRefresh}
                        disabled={isLoading}
                        aria-label="Refresh live weather data"
                        title="Refresh live weather data"
                        className="flex w-full items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 transition hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
                      >
                        <RefreshCw size={13} className={isLoading ? 'animate-spin' : ''} />
                        <span>{isLoading ? 'Refreshing Live Data...' : 'Refresh Live Data'}</span>
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => {
                        setSettingsOpen(false);
                        onOpenExport();
                      }}
                      className="flex w-full items-center justify-center gap-1.5 rounded-xl bg-slate-900 px-3 py-2 text-xs font-medium text-white transition hover:bg-slate-800 dark:bg-sky-500 dark:text-slate-950 dark:hover:bg-sky-400"
                    >
                      <Printer size={14} />
                      <span>Print / Export Briefing</span>
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </header>
  );
}
