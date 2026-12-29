import {
  ArrowLeftRight,
  Calendar,
  Check,
  Clock,
  Compass,
  Info,
  Moon,
  Palette,
  Printer,
  Radio,
  RefreshCw,
  Search,
  Settings,
  Sun,
  Thermometer,
} from './Icons';
import { type ReactNode, memo, useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  HISTORICAL_PRESETS,
  MIN_ARCHIVE_DATE,
  isoDateDaysAgo,
  validateArchiveDateRange,
} from '../../shared/presets';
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
import { formatRelativeAge, formatTimestampLabel, getLocalTimeZoneAbbr } from '../utils/time';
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
  onSelectState: (code: string, city?: string) => void;
  onRefresh: () => void;
  onOpenExport: () => void;
  exportOpen?: boolean;
  onOpenTempConditions: () => void;
  tempConditionsOpen?: boolean;
  onOpenAbout?: () => void;
  aboutOpen?: boolean;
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

export function GradientOptionItem({
  selected,
  gradient,
  label,
  subtitle,
  onClick,
  role,
  swatchWidthClass = 'w-10',
}: {
  selected: boolean;
  gradient: string;
  label: string;
  subtitle: string;
  onClick: () => void;
  role?: 'option';
  swatchWidthClass?: string;
}) {
  return (
    <button
      type="button"
      role={role}
      aria-selected={role === 'option' ? selected : undefined}
      aria-pressed={role === 'option' ? undefined : selected}
      onClick={onClick}
      className={`flex w-full items-center gap-2.5 rounded-xl px-2 py-1.5 text-left transition ${
        selected
          ? 'bg-sky-50 text-sky-900 ring-1 ring-sky-200 dark:bg-sky-500/15 dark:text-sky-200 dark:ring-sky-500/30'
          : 'hover:bg-slate-100/80 dark:hover:bg-slate-800/70'
      }`}
    >
      <span
        className={`h-2.5 ${swatchWidthClass} shrink-0 rounded-full ring-1 ring-black/10 dark:ring-white/10`}
        style={{ background: gradient }}
      />
      <div className="min-w-0 flex-1">
        <div className="truncate text-xs leading-tight font-semibold text-slate-900 dark:text-white">
          {label}
        </div>
        <div className="truncate text-[10px] text-slate-500 dark:text-slate-400">{subtitle}</div>
      </div>
      {selected && <Check size={13} className="shrink-0 text-sky-600 dark:text-sky-400" />}
    </button>
  );
}

function SegmentedSetting({
  label,
  fontClass = 'font-medium',
  containerClass,
  options,
}: {
  label?: string;
  fontClass?: string;
  containerClass?: string;
  options: Array<{
    key: string;
    active: boolean;
    onClick: () => void;
    content: ReactNode;
    activeClass?: string;
    ariaLabel?: string;
    title?: string;
    buttonClass?: string;
  }>;
}) {
  const buttons = (
    <div
      className={
        containerClass ??
        `grid grid-cols-2 gap-1 rounded-xl bg-slate-100 p-0.5 text-xs ${fontClass} dark:bg-slate-800`
      }
    >
      {options.map((opt) => (
        <button
          key={opt.key}
          type="button"
          onClick={opt.onClick}
          aria-pressed={opt.active}
          aria-label={opt.ariaLabel}
          title={opt.title}
          className={
            opt.buttonClass ??
            `flex items-center justify-center gap-1.5 rounded-lg px-2 py-1.5 transition ${
              opt.active
                ? (opt.activeClass ??
                  'bg-white text-slate-900 shadow-xs dark:bg-slate-700 dark:text-white')
                : 'text-slate-500 hover:text-slate-700 dark:text-slate-400 dark:hover:text-slate-200'
            }`
          }
        >
          {opt.content}
        </button>
      ))}
    </div>
  );
  if (!label) return buttons;
  return (
    <div>
      <div className="mb-1.5 text-[10px] font-semibold tracking-wider text-slate-400 uppercase">
        {label}
      </div>
      {buttons}
    </div>
  );
}

export const TopBar = memo(function TopBar({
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
  onOpenExport,
  exportOpen = false,
  onOpenTempConditions,
  tempConditionsOpen = false,
  onOpenAbout,
  aboutOpen = false,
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
  const [activeSearchIdx, setActiveSearchIdx] = useState(0);
  const [openMenu, setOpenMenu] = useState<'date' | 'search' | 'settings' | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [customStart, setCustomStart] = useState(startDate);
  const [customEnd, setCustomEnd] = useState(endDate);
  const searchListId = useId();
  const searchInputRef = useRef<HTMLInputElement>(null);
  const searchRef = useRef<HTMLDivElement>(null);
  const dateMenuRef = useRef<HTMLDivElement>(null);
  const settingsRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setCustomStart(startDate);
    setCustomEnd(endDate);
  }, [startDate, endDate]);

  useEffect(() => {
    if (mode !== 'live' || !liveTimestamp) return;
    setNowMs(Date.now());
    const id = window.setInterval(() => setNowMs(Date.now()), 30_000);
    return () => window.clearInterval(id);
  }, [mode, liveTimestamp]);

  useDismiss(openMenu !== null, () => setOpenMenu(null), [dateMenuRef, searchRef, settingsRef]);

  useEffect(() => {
    if (aboutOpen || tempConditionsOpen || exportOpen) return;
    const onKey = (e: KeyboardEvent) => {
      const openSearch =
        ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') ||
        (e.key === '/' && !e.metaKey && !e.ctrlKey && !e.altKey && !isEditableTarget(e.target));
      if (!openSearch) return;
      e.preventDefault();
      setOpenMenu('search');
      requestAnimationFrame(() => searchInputRef.current?.focus());
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [aboutOpen, tempConditionsOpen, exportOpen]);

  const searchResults = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q)
      return statesMeta
        .slice(0, 8)
        .map((state) => ({ state, matchedCity: undefined as string | undefined }));
    const results: Array<{ state: StateMeta; matchedCity?: string }> = [];
    for (const s of statesMeta) {
      const nameMatch = s.name.toLowerCase().includes(q) || s.code.toLowerCase() === q;
      const cityMatch = s.cities.find((c) => c.name.toLowerCase().includes(q));
      if (nameMatch || cityMatch) {
        results.push({
          state: s,
          matchedCity: cityMatch && cityMatch.name !== s.primaryCity ? cityMatch.name : undefined,
        });
        if (results.length >= 8) break;
      }
    }
    return results;
  }, [searchQuery, statesMeta]);

  const localTzAbbr = useMemo(() => getLocalTimeZoneAbbr(), []);
  const maxArchiveDate = isoDateDaysAgo(-2);
  const customDateError = useMemo(
    () => validateArchiveDateRange(customStart, customEnd),
    [customStart, customEnd],
  );
  const liveLabel = liveTimestamp ? formatTimestampLabel(liveTimestamp, timeZoneMode) : null;
  const liveAge = mode === 'live' && liveTimestamp ? formatRelativeAge(liveTimestamp, nowMs) : null;
  const datedSourceLabel =
    (isStale || (isCached && !isPartialData)) && liveAge && liveAge !== 'just now'
      ? `${sourceLabel} (${liveAge})`
      : sourceLabel;
  const isDegraded = isStale || isPartialData || alertsUnavailable;
  const canRetryInline = mode === 'live' && isDegraded;
  const displaySourceLabel = alertsUnavailable
    ? `${datedSourceLabel} • Alerts N/A`
    : datedSourceLabel;
  const sourceTooltip = [
    datedSourceLabel,
    'Weather & Air Quality: Open-Meteo',
    mode === 'live' ? 'Alerts & Radar: NOAA/NWS' : 'Historical Radar: Iowa State IEM NEXRAD',
    isStale ? 'Open-Meteo unavailable — serving cached weather within 24h fallback window' : null,
    isPartialData ? 'Some state batches fell back to prior snapshots' : null,
    alertsUnavailable ? 'NWS alerts feed is temporarily unavailable' : null,
    canRetryInline ? 'Click to retry' : null,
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
        liveAge,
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
  ) : isLoading ? (
    <>
      <Clock size={13} className="shrink-0 motion-safe:animate-pulse text-emerald-500/70" />
      <span className="tabular-nums text-slate-400 dark:text-slate-500">Syncing...</span>
    </>
  ) : (
    <>
      <Clock size={13} className="shrink-0 text-rose-500/80" />
      <span className="tabular-nums text-rose-600 dark:text-rose-400">Unavailable</span>
    </>
  );

  const iconBtnClass = (active: boolean) =>
    `flex h-[30px] w-[30px] shrink-0 items-center justify-center rounded-xl border transition ${
      active
        ? 'border-sky-500 bg-sky-50 text-sky-700 dark:border-sky-400 dark:bg-sky-500/20 dark:text-sky-300'
        : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700'
    }`;

  return (
    <header className="print:hidden pointer-events-none fixed inset-x-0 top-3 z-[45] flex justify-center px-3">
      <div className="ws-glass pointer-events-auto flex w-full max-w-[86.25rem] flex-wrap items-center justify-between gap-x-1.5 px-2.5 py-2 md:flex-nowrap lg:gap-x-2 lg:px-3">
        <div className="order-1 flex shrink-0 items-center gap-2 md:min-w-0 md:flex-1 md:basis-0 md:shrink">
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
            {canRetryInline ? (
              <button
                type="button"
                onClick={() => {
                  setOpenMenu(null);
                  onRefresh();
                }}
                disabled={isLoading}
                aria-label="Retry live weather refresh"
                title={sourceTooltip}
                className="group hidden max-w-[18rem] cursor-pointer items-center gap-1 text-left text-[11px] font-medium text-amber-600 transition hover:text-amber-700 disabled:cursor-wait disabled:opacity-70 lg:inline-flex dark:text-amber-400 dark:hover:text-amber-300"
              >
                <span className="truncate">{displaySourceLabel}</span>
                <RefreshCw
                  size={10}
                  className={`shrink-0 ${
                    isLoading
                      ? 'motion-safe:animate-spin'
                      : 'opacity-80 transition group-hover:rotate-45'
                  }`}
                />
              </button>
            ) : (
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
            )}
          </div>
        </div>

        <div className="order-4 mt-1.5 flex min-w-0 shrink-0 items-center gap-1.5 md:order-2 md:mt-0 lg:gap-2">
          <SegmentedSetting
            containerClass="flex shrink-0 items-center rounded-xl bg-slate-100 p-0.5 dark:bg-slate-800"
            options={[
              {
                key: 'live',
                active: mode === 'live',
                onClick: () => onModeChange('live'),
                ariaLabel: 'Live mode',
                title: 'Live mode',
                buttonClass: `flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium whitespace-nowrap transition ${
                  mode === 'live'
                    ? 'bg-white text-sky-700 shadow-xs dark:bg-sky-500/20 dark:text-sky-300'
                    : 'text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200'
                }`,
                content: (
                  <>
                    <Radio
                      size={13}
                      className={
                        mode === 'live' ? 'motion-safe:animate-pulse text-emerald-500' : ''
                      }
                    />
                    <span className="hidden min-[860px]:inline">Live</span>
                  </>
                ),
              },
              {
                key: 'historical',
                active: mode === 'historical',
                onClick: () => onModeChange('historical'),
                ariaLabel: 'Historical mode',
                title: 'Historical mode',
                buttonClass: `flex items-center gap-1 rounded-lg px-2 py-1 text-xs font-medium whitespace-nowrap transition ${
                  mode === 'historical'
                    ? 'bg-white text-slate-900 shadow-xs dark:bg-slate-700 dark:text-white'
                    : 'text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200'
                }`,
                content: (
                  <>
                    <Calendar size={13} />
                    <span className="hidden min-[860px]:inline">Historical</span>
                  </>
                ),
              },
            ]}
          />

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
                aria-expanded={openMenu === 'date'}
                aria-haspopup="dialog"
                onClick={() => setOpenMenu((m) => (m === 'date' ? null : 'date'))}
                className="flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-1.5 py-1.5 text-xs font-medium whitespace-nowrap text-slate-700 hover:bg-slate-50 sm:px-2 lg:px-2.5 dark:border-slate-700 dark:bg-slate-800/80 dark:text-slate-200 dark:hover:bg-slate-800"
              >
                <Calendar size={13} className="shrink-0 text-sky-500" />
                <span className="tabular-nums">
                  {startDate} → {endDate}
                </span>
              </button>

              {openMenu === 'date' && (
                <div
                  role="dialog"
                  aria-label="Historical archive date range"
                  className="ws-popover absolute top-11 left-0 z-50 w-[min(20rem,calc(100vw-2.5rem))] p-3"
                >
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
                          setOpenMenu(null);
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
                        aria-label="Archive start date"
                        value={customStart}
                        min={MIN_ARCHIVE_DATE}
                        max={maxArchiveDate}
                        onChange={(e) => setCustomStart(e.target.value)}
                        className="rounded-lg border border-slate-200 bg-slate-50 px-2 py-1 text-xs dark:border-slate-700 dark:bg-slate-800"
                      />
                      <input
                        type="date"
                        aria-label="Archive end date"
                        value={customEnd}
                        min={MIN_ARCHIVE_DATE}
                        max={maxArchiveDate}
                        onChange={(e) => setCustomEnd(e.target.value)}
                        className="rounded-lg border border-slate-200 bg-slate-50 px-2 py-1 text-xs dark:border-slate-700 dark:bg-slate-800"
                      />
                    </div>
                    {customDateError && (
                      <p className="mt-1.5 text-[11px] text-rose-600 dark:text-rose-400">
                        {customDateError}
                      </p>
                    )}
                    <button
                      type="button"
                      disabled={Boolean(customDateError)}
                      onClick={() => {
                        if (customDateError) return;
                        onSelectCustomDates(customStart, customEnd);
                        setOpenMenu(null);
                      }}
                      className="mt-2 w-full rounded-lg bg-slate-900 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-45 dark:bg-sky-500 dark:text-slate-950 dark:hover:bg-sky-400"
                    >
                      Load Historical Window
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        <div className="contents md:order-3 md:flex md:flex-1 md:basis-0 md:items-center md:justify-end md:gap-1.5 lg:gap-2">
          <div
            ref={searchRef}
            className="relative order-5 mt-1.5 min-w-14 flex-1 md:order-none md:mt-0 md:min-w-0 md:flex-initial md:shrink"
          >
            <div className="flex min-w-0 items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-2 py-1.5 text-xs lg:px-2.5 dark:border-slate-700 dark:bg-slate-800/80">
              <Search size={13} className="shrink-0 text-slate-400" />
              <input
                ref={searchInputRef}
                type="text"
                role="combobox"
                aria-label="Find state or city"
                aria-expanded={openMenu === 'search' && searchResults.length > 0}
                aria-controls={searchListId}
                aria-autocomplete="list"
                aria-activedescendant={
                  openMenu === 'search' && searchResults[activeSearchIdx]
                    ? `${searchListId}-${searchResults[activeSearchIdx].state.code}`
                    : undefined
                }
                value={searchQuery}
                onFocus={() => setOpenMenu('search')}
                onChange={(e) => {
                  setSearchQuery(e.target.value);
                  setActiveSearchIdx(0);
                  setOpenMenu('search');
                }}
                onKeyDown={(e) => {
                  if (e.key === 'ArrowDown' && searchResults.length > 0) {
                    e.preventDefault();
                    setOpenMenu('search');
                    setActiveSearchIdx((i) => (i + 1) % searchResults.length);
                  } else if (e.key === 'ArrowUp' && searchResults.length > 0) {
                    e.preventDefault();
                    setOpenMenu('search');
                    setActiveSearchIdx(
                      (i) => (i - 1 + searchResults.length) % searchResults.length,
                    );
                  } else if (e.key === 'Enter') {
                    const hit = searchResults[activeSearchIdx] ?? searchResults[0];
                    if (!hit) return;
                    e.preventDefault();
                    onSelectState(hit.state.code, hit.matchedCity);
                    setSearchQuery('');
                    setActiveSearchIdx(0);
                    setOpenMenu(null);
                  }
                }}
                placeholder="Find state or city..."
                className="w-full min-w-0 shrink bg-transparent text-xs text-slate-800 placeholder:text-slate-400 focus:outline-none md:w-24 md:min-w-14 lg:w-28 xl:w-32 min-[1440px]:w-36 dark:text-slate-100"
              />
              <kbd className="hidden shrink-0 rounded bg-slate-100 px-1 py-0.5 text-[10px] text-slate-400 xl:inline dark:bg-slate-700">
                ⌘K
              </kbd>
            </div>

            {openMenu === 'search' &&
              (searchResults.length > 0 || searchQuery.trim().length > 0) && (
                <div
                  id={searchListId}
                  role="listbox"
                  aria-label="Matching states and cities"
                  className="ws-popover absolute top-10 right-0 z-50 w-64 p-1.5"
                >
                  {searchResults.length === 0 ? (
                    <div className="px-2.5 py-2 text-center text-xs text-slate-400">
                      No matching state or city
                    </div>
                  ) : (
                    searchResults.map(({ state: s, matchedCity }, idx) => {
                      const highlighted = idx === activeSearchIdx;
                      return (
                        <button
                          key={s.code}
                          id={`${searchListId}-${s.code}`}
                          type="button"
                          role="option"
                          aria-selected={highlighted}
                          onMouseEnter={() => setActiveSearchIdx(idx)}
                          onClick={() => {
                            onSelectState(s.code, matchedCity);
                            setSearchQuery('');
                            setActiveSearchIdx(0);
                            setOpenMenu(null);
                          }}
                          className={`flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-xs ${
                            highlighted
                              ? 'bg-slate-100 dark:bg-slate-800'
                              : 'hover:bg-slate-100 dark:hover:bg-slate-800'
                          }`}
                        >
                          <div>
                            <span className="font-medium text-slate-900 dark:text-slate-100">
                              {s.name}
                            </span>
                            <span className="ml-1.5 text-[11px] text-slate-400">
                              {matchedCity ?? s.primaryCity}
                            </span>
                          </div>
                          <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold text-slate-500 dark:bg-slate-800 dark:text-slate-400">
                            {s.code}
                          </span>
                        </button>
                      );
                    })
                  )}
                </div>
              )}
          </div>

          <div className="order-2 flex shrink-0 items-center gap-1 sm:gap-1.5 md:order-none lg:gap-2">
            {(
              [
                {
                  key: 'export',
                  label: 'Print or export briefing',
                  title: 'Print / Export Briefing',
                  open: exportOpen,
                  onClick: onOpenExport,
                  Icon: Printer,
                },
                {
                  key: 'temp',
                  label: 'Temperature Conditions',
                  title: 'Temperature Conditions',
                  open: tempConditionsOpen,
                  onClick: onOpenTempConditions,
                  Icon: Thermometer,
                },
                {
                  key: 'about',
                  label: 'About',
                  title: 'About, Data Sources & Copyrights',
                  open: aboutOpen,
                  onClick: () => onOpenAbout?.(),
                  Icon: Info,
                },
              ] as const
            ).map(({ key, label, title, open, onClick, Icon }) => (
              <button
                key={key}
                type="button"
                onClick={() => {
                  setOpenMenu(null);
                  onClick();
                }}
                aria-label={label}
                aria-expanded={open}
                aria-haspopup="dialog"
                title={title}
                className={iconBtnClass(open)}
              >
                <Icon size={15} />
              </button>
            ))}

            <div ref={settingsRef} className="relative shrink-0">
              <button
                type="button"
                onClick={() => setOpenMenu((m) => (m === 'settings' ? null : 'settings'))}
                aria-label="Settings"
                aria-expanded={openMenu === 'settings'}
                aria-haspopup="dialog"
                title="Display, Colormap & Refresh Settings"
                className={iconBtnClass(openMenu === 'settings')}
              >
                <Settings size={15} />
              </button>

              {openMenu === 'settings' && (
                <SettingsMenu
                  mode={mode}
                  unit={unit}
                  onUnitChange={onUnitChange}
                  theme={theme}
                  onThemeToggle={onThemeToggle}
                  timeZoneMode={timeZoneMode}
                  localTzAbbr={localTzAbbr}
                  onTimeZoneModeChange={onTimeZoneModeChange}
                  metric={metric}
                  precipView={precipView}
                  colormap={colormap}
                  onColormapChange={onColormapChange}
                  reverseColormap={reverseColormap}
                  onToggleReverseColormap={onToggleReverseColormap}
                  isLoading={isLoading}
                  onRefresh={onRefresh}
                />
              )}
            </div>
          </div>
        </div>

        <div aria-hidden="true" className="order-3 h-0 basis-full md:hidden" />
      </div>
    </header>
  );
});

interface SettingsMenuProps {
  mode: WeatherMode;
  unit: TempUnit;
  onUnitChange: (unit: TempUnit) => void;
  theme: ThemeMode;
  onThemeToggle: () => void;
  timeZoneMode: TimeZoneMode;
  localTzAbbr?: string | null;
  onTimeZoneModeChange?: (tz: TimeZoneMode) => void;
  metric: MetricLayer;
  precipView: PrecipView;
  colormap: ColormapId;
  onColormapChange?: (c: ColormapId) => void;
  reverseColormap: boolean;
  onToggleReverseColormap?: () => void;
  isLoading: boolean;
  onRefresh: () => void;
}

export function SettingsMenu({
  mode,
  unit,
  onUnitChange,
  theme,
  onThemeToggle,
  timeZoneMode,
  localTzAbbr,
  onTimeZoneModeChange,
  metric,
  precipView,
  colormap,
  onColormapChange,
  reverseColormap,
  onToggleReverseColormap,
  isLoading,
  onRefresh,
}: SettingsMenuProps) {
  return (
    <div
      role="dialog"
      aria-label="Display, colormap, and refresh settings"
      className="ws-popover absolute top-11 right-0 z-50 w-72 max-h-[calc(100vh-5.5rem)] overflow-y-auto p-3"
    >
      <div className="space-y-2.5">
        {mode === 'live' && (
          <div className="border-b border-slate-100 pb-2.5 dark:border-slate-800">
            <button
              type="button"
              onClick={onRefresh}
              disabled={isLoading}
              aria-label="Refresh live weather data"
              title="Refresh live weather data"
              className="flex w-full items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-700 transition hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
            >
              <RefreshCw size={13} className={isLoading ? 'motion-safe:animate-spin' : ''} />
              <span>{isLoading ? 'Refreshing Live Data...' : 'Refresh Live Data'}</span>
            </button>
          </div>
        )}

        <SegmentedSetting
          label="Units"
          fontClass="font-semibold"
          options={[
            {
              key: 'F',
              active: unit === 'F',
              onClick: () => onUnitChange('F'),
              content: '°F • Imperial',
            },
            {
              key: 'C',
              active: unit === 'C',
              onClick: () => onUnitChange('C'),
              content: '°C • Metric',
            },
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
                const previewStops = resolveMetricStops(
                  metric,
                  opt.id,
                  reverseColormap,
                  unit,
                  precipView,
                );
                return (
                  <GradientOptionItem
                    key={opt.id}
                    selected={opt.id === colormap}
                    gradient={stopsToCssGradient(previewStops)}
                    label={opt.label}
                    subtitle={opt.description}
                    onClick={() => onColormapChange(opt.id)}
                  />
                );
              })}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
