import {
  AlertTriangle,
  ArrowUpRight,
  BarChart2,
  ChevronDown,
  ChevronUp,
  CloudRain,
  Droplets,
  MapPinned,
  Printer,
  RotateCcw,
  Sunrise,
  Sunset,
  Wind,
  X,
} from './Icons';
import {
  Fragment,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type RefObject,
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { CLIMATE_NORMALS_PERIOD_LABEL, computeTempAnomalyF } from '../../shared/climateNormals';
import { TOP_CITIES_BY_STATE } from '../../shared/topCities';
import type {
  MetricLayer,
  PrecipView,
  StateCitiesWeatherResponse,
  StateDetailResponse,
  StateMeta,
  StateWeatherSnapshot,
  TempUnit,
  WeatherAlert,
  WeatherMode,
} from '../../shared/types';
import {
  TRACE_PRECIP_MM,
  aqiCategory,
  clamp,
  degToCompass,
  formatPrecip,
  formatPrecipCompact,
  formatPrecipProb,
  formatPrecipRate,
  formatTemp,
  formatTempDelta,
  formatWind,
  isStaleResponse,
  parseIsoMs,
  uvCategory,
} from '../../shared/units';
import { getWmoInfo } from '../../shared/wmoCodes';
import { classifySnapshotPhenomenon } from '../../shared/weatherPhenomena';
import { ALERT_SEVERITY_STYLES } from '../utils/alerts';
import {
  type DrawerOffset,
  type DrawerRect,
  clampDrawerOffset,
  getBaseRectFromRendered,
} from '../utils/drawerDrag';
import { isInteractiveTarget } from '../utils/mapViewport';
import {
  extractMetricValue,
  formatMetricMapValue,
  resolveStateSlice,
  tempAnomalyBadgeClass,
} from '../utils/scales';
import {
  findMatchingHourlyIndex,
  formatHourShort,
  formatMonthDayHour,
  formatUtcDateLabel,
  getLocalTimeZoneAbbr,
} from '../utils/time';
import { useDismiss } from '../utils/useDismiss';
import { usePointerDrag } from '../utils/usePointerDrag';
import { DrawerWeatherBackdrop } from './DrawerWeatherBackdrop';
import { HourlyChart } from './HourlyChart';
import { WeatherIcon } from './WeatherIcon';

interface StateDrawerProps {
  meta: StateMeta;
  snapshot: StateWeatherSnapshot;
  detail: StateDetailResponse | null;
  detailError?: string | null;
  alerts?: WeatherAlert[];
  alertsUnavailable?: boolean;
  aqUnavailable?: boolean;
  isStale?: boolean;
  isLoading: boolean;
  mode: WeatherMode;
  unit: TempUnit;
  metric?: MetricLayer;
  precipView?: PrecipView;
  timelineIndex?: number;
  timelineTotal?: number;
  useTimeline?: boolean;
  activeTimelineIso?: string;
  referenceTimestamp?: string;
  selectedCity: string;
  onSelectCity: (city: string) => void;
  onPrintState: () => void;
  onClose: () => void;
  detailedStateMode?: boolean;
  onToggleDetailedStateMode?: () => void;
  citiesWeather?: StateCitiesWeatherResponse | null;
  citiesLoading?: boolean;
  citiesError?: string | null;
  focusedAlertId?: string | null;
  dismissEnabled?: boolean;
}

function formatPopulation(pop: number): string {
  if (pop >= 1_000_000) return `${(pop / 1_000_000).toFixed(2)}M`;
  if (pop >= 10_000) return `${Math.round(pop / 1_000)}k`;
  return `${(pop / 1_000).toFixed(1)}k`;
}

function ConditionCell({
  icon,
  label,
  value,
  sub,
  title,
}: {
  icon?: ReactNode;
  label: string;
  value: ReactNode;
  sub: ReactNode;
  title?: string;
}) {
  return (
    <div title={title} className="min-w-0">
      <div className="flex items-center gap-1 text-[11px] text-slate-400">
        {icon}
        <span>{label}</span>
      </div>
      <div className="mt-0.5 truncate tabular-nums text-[13px] font-semibold text-slate-900 dark:text-slate-100">
        {value}
      </div>
      <div className="truncate text-[11px] text-slate-400 tabular-nums">{sub}</div>
    </div>
  );
}

function formatSunTime(iso: string | undefined): string {
  if (!iso) return '—';
  const hhmm = iso.slice(11, 16);
  return /^\d{2}:\d{2}$/.test(hhmm) ? hhmm : iso;
}

interface CollapsibleSectionProps {
  sectionRef?: RefObject<HTMLDivElement | null>;
  highlighted?: boolean;
  expanded: boolean;
  onToggle: () => void;
  buttonTitle: string;
  icon: ReactNode;
  label: string;
  hint?: string;
  children: ReactNode;
}

function CollapsibleSection({
  sectionRef,
  highlighted = false,
  expanded,
  onToggle,
  buttonTitle,
  icon,
  label,
  hint,
  children,
}: CollapsibleSectionProps) {
  return (
    <div
      ref={sectionRef}
      className={`rounded-xl border transition-colors ${
        highlighted
          ? 'border-rose-200/70 bg-rose-50/35 dark:border-rose-500/25 dark:bg-rose-950/20'
          : 'border-slate-200/60 bg-slate-50/50 dark:border-slate-800/70 dark:bg-slate-800/30'
      }`}
    >
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={expanded}
        title={buttonTitle}
        className={`flex w-full items-center justify-between gap-2 px-3 py-2 text-left transition ${
          expanded ? 'rounded-t-xl' : 'rounded-xl'
        } ${
          highlighted
            ? 'hover:bg-rose-100/35 dark:hover:bg-rose-950/35'
            : 'hover:bg-slate-100/60 dark:hover:bg-slate-800/50'
        }`}
      >
        <div className="flex items-center gap-1.5">
          {icon}
          <span
            className={`text-xs font-medium ${
              highlighted
                ? 'text-rose-800 dark:text-rose-200'
                : 'text-slate-600 dark:text-slate-300'
            }`}
          >
            {label}
          </span>
        </div>
        <div className="flex items-center gap-1.5 text-slate-400">
          {hint && <span className="text-[11px]">{hint}</span>}
          {expanded ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
        </div>
      </button>

      {expanded && children}
    </div>
  );
}

function AlertsSection({
  alerts,
  focusedAlertId = null,
}: {
  alerts: WeatherAlert[];
  focusedAlertId?: string | null;
}) {
  const matchedFocusedId =
    focusedAlertId && alerts.some((a) => a.id === focusedAlertId) ? focusedAlertId : null;
  const [isOpen, setIsOpen] = useState(() => Boolean(matchedFocusedId));
  const [expandedAlertId, setExpandedAlertId] = useState<string | null>(() => matchedFocusedId);
  const focusedItemRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!matchedFocusedId) return;
    setIsOpen(true);
    setExpandedAlertId(matchedFocusedId);
    const rafId = requestAnimationFrame(() => {
      focusedItemRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' });
    });
    return () => cancelAnimationFrame(rafId);
  }, [matchedFocusedId]);

  return (
    <CollapsibleSection
      highlighted
      expanded={isOpen}
      onToggle={() => setIsOpen((v) => !v)}
      buttonTitle={isOpen ? 'Collapse active alerts' : 'Expand active alerts'}
      icon={<AlertTriangle size={13} className="shrink-0 text-rose-600 dark:text-rose-400" />}
      label="Alerts"
      hint={`${alerts.length} active`}
    >
      <div className="max-h-72 space-y-1 overflow-y-auto px-3 pb-3">
        {alerts.map((al) => {
          const expanded = expandedAlertId === al.id;
          const isFocused = matchedFocusedId === al.id;
          const style = ALERT_SEVERITY_STYLES[al.severity] ?? ALERT_SEVERITY_STYLES.Unknown;
          return (
            <div
              key={al.id}
              ref={isFocused ? focusedItemRef : undefined}
              className={`rounded-lg transition-colors ${expanded ? style.expandedRow : style.row}`}
            >
              <button
                type="button"
                onClick={() => setExpandedAlertId(expanded ? null : al.id)}
                aria-expanded={expanded}
                className="flex w-full cursor-pointer items-start justify-between gap-2 px-2.5 py-2 text-left"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5">
                    <span
                      aria-hidden="true"
                      className={`h-1.5 w-1.5 shrink-0 rounded-full ${style.dot}`}
                    />
                    <span className="truncate text-xs font-medium text-slate-900 dark:text-slate-100">
                      {al.event}
                    </span>
                    {al.severity !== 'Unknown' && (
                      <span
                        className={`shrink-0 rounded px-1.5 py-0.5 text-[9.5px] font-semibold tracking-wide ${style.badge}`}
                      >
                        {al.severity}
                      </span>
                    )}
                  </div>
                  {al.areaDesc && (
                    <p
                      className={`mt-0.5 pl-3 text-[11px] leading-snug text-slate-500 dark:text-slate-400 ${
                        expanded ? '' : 'line-clamp-1'
                      }`}
                    >
                      {al.areaDesc}
                    </p>
                  )}
                </div>
                <span className="mt-0.5 shrink-0 text-slate-400">
                  {expanded ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
                </span>
              </button>
              {expanded && (
                <div
                  className={`mx-2.5 space-y-1.5 border-t pt-2 pb-2.5 pl-3 text-[11px] leading-relaxed text-slate-600 dark:text-slate-300 ${style.divider}`}
                >
                  {(al.description || al.headline) && (
                    <p className="whitespace-pre-line">
                      {(al.description || al.headline).slice(0, 600)}
                    </p>
                  )}
                  {al.instruction && (
                    <p className="font-medium text-slate-800 dark:text-slate-100">
                      Action: {al.instruction}
                    </p>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </CollapsibleSection>
  );
}

export function StateDrawer(props: StateDrawerProps) {
  const { meta, onClose, dismissEnabled = true } = props;
  const asideRef = useRef<HTMLElement | null>(null);
  const [dragOffset, setDragOffset] = useState<DrawerOffset>({ x: 0, y: 0 });
  const [isDragging, setIsDragging] = useState(false);
  const dragOffsetRef = useRef(dragOffset);
  dragOffsetRef.current = dragOffset;
  const isMoved = dragOffset.x !== 0 || dragOffset.y !== 0;

  useDismiss(dismissEnabled, onClose);

  const { start: startDrawerDrag } = usePointerDrag<{
    origOffset: DrawerOffset;
    baseRect: DrawerRect;
  }>(
    (dx, dy, session) => {
      if (!session.moved) return;
      setIsDragging(true);
      setDragOffset(
        clampDrawerOffset(
          { x: session.meta.origOffset.x + dx, y: session.meta.origOffset.y + dy },
          session.meta.baseRect,
          { width: window.innerWidth, height: window.innerHeight },
        ),
      );
    },
    () => setIsDragging(false),
  );

  useEffect(() => {
    if (!isMoved) return;
    const reclamp = () => {
      const aside = asideRef.current;
      if (!aside) return;
      const rect = aside.getBoundingClientRect();
      const current = dragOffsetRef.current;
      const baseRect = getBaseRectFromRendered(
        { left: rect.left, top: rect.top, width: rect.width, height: rect.height },
        current,
      );
      const clamped = clampDrawerOffset(current, baseRect, {
        width: window.innerWidth,
        height: window.innerHeight,
      });
      if (clamped.x !== current.x || clamped.y !== current.y) {
        setDragOffset(clamped);
      }
    };

    window.addEventListener('resize', reclamp);
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(reclamp) : null;
    if (ro && asideRef.current) ro.observe(asideRef.current);
    return () => {
      window.removeEventListener('resize', reclamp);
      ro?.disconnect();
    };
  }, [isMoved]);

  const handleHeaderPointerDown = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>) => {
      if (e.button !== 0 || isInteractiveTarget(e.target)) return;
      const aside = asideRef.current;
      if (!aside) return;
      e.preventDefault();
      const rect = aside.getBoundingClientRect();
      const currentOffset = dragOffsetRef.current;
      startDrawerDrag(e.pointerId, e.clientX, e.clientY, {
        origOffset: currentOffset,
        baseRect: getBaseRectFromRendered(
          { left: rect.left, top: rect.top, width: rect.width, height: rect.height },
          currentOffset,
        ),
      });
    },
    [startDrawerDrag],
  );

  const handleResetPosition = useCallback(() => {
    setDragOffset({ x: 0, y: 0 });
  }, []);

  const handleHeaderDoubleClick = useCallback((e: ReactMouseEvent<HTMLDivElement>) => {
    if (isInteractiveTarget(e.target)) return;
    setDragOffset({ x: 0, y: 0 });
  }, []);

  return (
    <aside
      ref={asideRef}
      aria-label={`${meta.name} weather details`}
      style={
        isMoved ? { transform: `translate3d(${dragOffset.x}px, ${dragOffset.y}px, 0)` } : undefined
      }
      className={`ws-popover print:hidden fixed top-[var(--top-bar-offset)] right-3 z-30 flex max-h-[calc(100vh-8rem)] w-[calc(100vw-1.5rem)] flex-col overflow-hidden shadow-2xl sm:w-[min(26.25rem,calc(100vw-1.5rem))] md:max-h-[calc(100vh-6rem)] ${
        isDragging ? 'select-none ring-1 ring-sky-500/25' : ''
      }`}
    >
      <StateDrawerContent
        {...props}
        isMoved={isMoved}
        isDragging={isDragging}
        onHeaderPointerDown={handleHeaderPointerDown}
        onHeaderDoubleClick={handleHeaderDoubleClick}
        onResetPosition={handleResetPosition}
      />
    </aside>
  );
}

const StateDrawerContent = memo(function StateDrawerContent({
  meta,
  snapshot,
  detail,
  detailError = null,
  alerts = [],
  alertsUnavailable = false,
  aqUnavailable = false,
  isStale = false,
  isLoading,
  mode,
  unit,
  metric = 'temperature',
  precipView = 'rate',
  timelineIndex = 0,
  timelineTotal = 0,
  useTimeline = false,
  activeTimelineIso,
  referenceTimestamp,
  selectedCity,
  onSelectCity,
  onPrintState,
  onClose,
  detailedStateMode = false,
  onToggleDetailedStateMode,
  citiesWeather = null,
  citiesLoading = false,
  citiesError = null,
  focusedAlertId = null,
  isMoved,
  isDragging,
  onHeaderPointerDown,
  onHeaderDoubleClick,
  onResetPosition,
}: StateDrawerProps & {
  isMoved: boolean;
  isDragging: boolean;
  onHeaderPointerDown: (e: ReactPointerEvent<HTMLDivElement>) => void;
  onHeaderDoubleClick: (e: ReactMouseEvent<HTMLDivElement>) => void;
  onResetPosition: () => void;
}) {
  const [isDetailedViewOpen, setIsDetailedViewOpen] = useState(true);

  const activeDetail = detail?.code === meta.code ? detail : null;
  const stateAlerts = activeDetail?.alerts.length ? activeDetail.alerts : alerts;
  const drawerAlertsUnavailable = Boolean(
    alertsUnavailable || activeDetail?.warnings?.includes('alerts-unavailable'),
  );
  const drawerAqUnavailable = Boolean(
    aqUnavailable || activeDetail?.warnings?.includes('aq-unavailable'),
  );
  const drawerIsStale = activeDetail ? isStaleResponse(activeDetail) : Boolean(isStale);
  const baseCurrent = activeDetail?.current ?? snapshot.current;
  const timelineSlotIso = useTimeline
    ? (activeTimelineIso ?? snapshot.timeline[timelineIndex]?.time)
    : undefined;
  const resolvedTimestamp = timelineSlotIso ?? referenceTimestamp ?? activeDetail?.fetchedAt;
  const activeSlice = resolveStateSlice(snapshot, timelineIndex, useTimeline, {
    stateCode: meta.code,
    timestamp: resolvedTimestamp,
    includeAnomaly: true,
  });
  const daily = useMemo(
    () => (mode === 'live' ? (activeDetail?.daily ?? []).slice(0, 3) : (activeDetail?.daily ?? [])),
    [activeDetail?.daily, mode],
  );

  const matchedHourlyIdx = useMemo(() => {
    const hourly = activeDetail?.hourly;
    if (!hourly?.length || !useTimeline) return null;
    if (timelineSlotIso) {
      return findMatchingHourlyIndex(hourly, timelineSlotIso, activeDetail?.timezone);
    }
    const denom = Math.max(1, (timelineTotal || snapshot.timeline.length) - 1);
    return clamp(Math.round((timelineIndex / denom) * (hourly.length - 1)), 0, hourly.length - 1);
  }, [
    activeDetail?.hourly,
    activeDetail?.timezone,
    useTimeline,
    timelineSlotIso,
    snapshot.timeline.length,
    timelineIndex,
    timelineTotal,
  ]);

  const matchedHour =
    matchedHourlyIdx !== null && activeDetail?.hourly
      ? activeDetail.hourly[matchedHourlyIdx]
      : null;
  const normalizedSelectedCity = selectedCity.trim().toLowerCase();
  const useStateSliceFallback =
    useTimeline &&
    !matchedHour &&
    (!normalizedSelectedCity || normalizedSelectedCity === snapshot.city.trim().toLowerCase());
  const isFutureDayScrub = Boolean(
    mode === 'live' &&
    useTimeline &&
    matchedHour?.time &&
    activeDetail?.daily?.[0]?.date &&
    matchedHour.time.slice(0, 10) !== activeDetail.daily[0].date,
  );

  const current = matchedHour
    ? {
        ...baseCurrent,
        ...matchedHour,
        precipitationProb: matchedHour.precipitationProb ?? baseCurrent.precipitationProb,
        windGustMph: matchedHour.windGustMph ?? baseCurrent.windGustMph,
        pressureHpa: matchedHour.pressureHpa ?? baseCurrent.pressureHpa,
        cloudCoverPct: matchedHour.cloudCoverPct ?? baseCurrent.cloudCoverPct,
        uvIndex: matchedHour.uvIndex ?? baseCurrent.uvIndex,
      }
    : useStateSliceFallback
      ? {
          ...baseCurrent,
          ...activeSlice,
          precipitationProb: activeSlice.precipitationProb ?? baseCurrent.precipitationProb,
        }
      : baseCurrent;

  const wmo = getWmoInfo(current.weatherCode);
  const heroPhenomenon = classifySnapshotPhenomenon(current, current, stateAlerts, metric);
  const heroTimestamp = matchedHour?.time ?? resolvedTimestamp;
  const heroAnomalyF = heroTimestamp
    ? computeTempAnomalyF(
        current.temperatureF,
        meta.code,
        heroTimestamp,
        activeDetail?.lon ?? meta.lon,
      )
    : activeSlice.tempAnomalyF;
  const aqiInfo = aqiCategory(current.usAqi);
  const top10Ref = useRef<HTMLDivElement | null>(null);
  const prevTop10OpenRef = useRef(detailedStateMode);
  const skipTop10ScrollRef = useRef(false);

  useEffect(() => {
    if (!prevTop10OpenRef.current && detailedStateMode) {
      if (skipTop10ScrollRef.current) {
        skipTop10ScrollRef.current = false;
      } else {
        top10Ref.current?.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' });
      }
    } else {
      skipTop10ScrollRef.current = false;
    }
    prevTop10OpenRef.current = detailedStateMode;
  }, [detailedStateMode]);

  const top10ToggleTitle = detailedStateMode
    ? 'Collapse top 10 populated cities (D)'
    : 'Load top 10 populated cities (D)';

  const handleToggleTop10 = (scrollIntoViewOnExpand = true) => {
    if (!onToggleDetailedStateMode) return;
    skipTop10ScrollRef.current = !scrollIntoViewOnExpand;
    onToggleDetailedStateMode();
  };

  const totalPrecipMm = Math.max(
    0,
    baseCurrent.precipitationTotalMm ?? activeSlice.precipitationTotalMm,
  );

  const liveCurrentHourlyIdx = useMemo(() => {
    if (mode !== 'live' || !activeDetail?.hourly?.length) return null;
    if (matchedHourlyIdx !== null) return matchedHourlyIdx;
    return findMatchingHourlyIndex(
      activeDetail.hourly,
      referenceTimestamp ?? activeDetail.fetchedAt,
      activeDetail.timezone,
    );
  }, [
    mode,
    activeDetail?.hourly,
    activeDetail?.fetchedAt,
    activeDetail?.timezone,
    matchedHourlyIdx,
    referenceTimestamp,
  ]);

  const precipOutlook = useMemo(() => {
    const hourly = activeDetail?.hourly ?? [];
    const start = mode === 'live' ? (liveCurrentHourlyIdx ?? 0) : 0;
    const windowHours = mode === 'live' ? hourly.slice(start, start + 24) : hourly;
    let peakProb = -1;
    let peakProbTime = '';
    let peakRate = 0;
    let peakRateTime = '';
    for (const h of windowHours) {
      if (mode === 'live' && h.precipitationProb !== null && h.precipitationProb > peakProb) {
        peakProb = h.precipitationProb;
        peakProbTime = h.time;
      }
      if (h.precipitationMm > peakRate) {
        peakRate = h.precipitationMm;
        peakRateTime = h.time;
      }
    }

    if (mode === 'live') {
      if (peakProb >= 15) {
        return {
          primary: `Peak ${Math.round(peakProb)}%`,
          sub:
            peakRate >= TRACE_PRECIP_MM
              ? `@ ${formatHourShort(peakProbTime)} • ${formatPrecipRate(peakRate, unit)}`
              : `@ ${formatHourShort(peakProbTime)}`,
        };
      }
      if (peakRate >= TRACE_PRECIP_MM) {
        return {
          primary: formatPrecipRate(peakRate, unit),
          sub: `@ ${formatHourShort(peakRateTime)}`,
        };
      }
      if (baseCurrent.precipitationProbMax != null && baseCurrent.precipitationProbMax >= 15) {
        return {
          primary: `Max ${Math.round(baseCurrent.precipitationProbMax)}%`,
          sub: 'Today peak',
        };
      }
      return { primary: 'Dry 24h', sub: 'Low chance' };
    }

    return peakRate >= TRACE_PRECIP_MM
      ? {
          primary: formatPrecipRate(peakRate, unit),
          sub: formatMonthDayHour(peakRateTime),
        }
      : { primary: 'Dry', sub: 'No measurable rain' };
  }, [activeDetail?.hourly, mode, liveCurrentHourlyIdx, unit, baseCurrent.precipitationProbMax]);

  const activeProbLabel = formatPrecipProb(current.precipitationProb);
  const isActivelyWet = current.precipitationMm >= TRACE_PRECIP_MM;
  const tzRefMs = parseIsoMs(resolvedTimestamp);
  const tzAbbr = useMemo(
    () =>
      activeDetail?.timezone
        ? getLocalTimeZoneAbbr(
            tzRefMs !== null ? new Date(tzRefMs) : new Date(),
            activeDetail.timezone,
          )
        : null,
    [activeDetail?.timezone, tzRefMs],
  );
  const precipSummaryParts = [
    `${mode === 'historical' ? 'Window' : 'Today'} ${formatPrecip(totalPrecipMm, unit)}`,
    mode === 'live' && precipOutlook.primary !== 'Dry 24h' ? precipOutlook.primary : null,
  ].filter(Boolean);
  const precipTooltip = [
    activeProbLabel ? `${activeProbLabel} chance now` : null,
    precipOutlook.primary !== 'Dry 24h' && precipOutlook.primary !== 'Dry'
      ? `${precipOutlook.primary} ${precipOutlook.sub}`
      : null,
  ]
    .filter(Boolean)
    .join(' • ');

  const weekMin = daily.length > 0 ? Math.min(...daily.map((d) => d.tempMinF)) : current.tempLowF;
  const weekMax = daily.length > 0 ? Math.max(...daily.map((d) => d.tempMaxF)) : current.tempHighF;
  const weekSpan = Math.max(1, weekMax - weekMin);

  const fallbackTopCities = useMemo(() => TOP_CITIES_BY_STATE[meta.code] ?? [], [meta.code]);
  const cityOptions = useMemo(() => {
    const baseCities =
      detailedStateMode && citiesWeather?.code === meta.code
        ? citiesWeather.cities.map((c) => c.name)
        : detailedStateMode && fallbackTopCities.length > 0
          ? fallbackTopCities.map((c) => c.name)
          : meta.cities.map((c) => c.name);
    const seen = new Set(baseCities.map((n) => n.trim().toLowerCase()));
    const result = [...baseCities];
    const currentCity = (selectedCity || activeDetail?.city || snapshot.city).trim();
    if (currentCity && !seen.has(currentCity.toLowerCase())) {
      result.unshift(currentCity);
    }
    return result;
  }, [
    detailedStateMode,
    citiesWeather,
    fallbackTopCities,
    meta.code,
    meta.cities,
    selectedCity,
    activeDetail?.city,
    snapshot.city,
  ]);

  const activeCityValue = useMemo(() => {
    const target = (selectedCity || activeDetail?.city || snapshot.city).trim().toLowerCase();
    return cityOptions.find((n) => n.trim().toLowerCase() === target) ?? cityOptions[0] ?? '';
  }, [cityOptions, selectedCity, activeDetail?.city, snapshot.city]);
  const primaryCityLower = meta.primaryCity.trim().toLowerCase();
  const isPrimaryCitySelected = activeCityValue.trim().toLowerCase() === primaryCityLower;

  return (
    <>
      <div
        onPointerDown={onHeaderPointerDown}
        onDoubleClick={onHeaderDoubleClick}
        title="Drag to move panel • Double-click to reset position"
        className={`group touch-none select-none border-b border-slate-100/90 px-4 pt-2 pb-2.5 dark:border-slate-800/80 ${
          isDragging ? 'cursor-grabbing' : 'cursor-grab'
        }`}
      >
        <div
          aria-hidden="true"
          className="mx-auto mb-1.5 h-1 w-8 rounded-full bg-slate-300/75 transition-colors group-hover:bg-slate-400/80 dark:bg-slate-600/70 dark:group-hover:bg-slate-500/80"
        />

        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 flex-1 items-baseline gap-2">
            <h2 className="truncate text-[15px] font-semibold text-slate-900 dark:text-white">
              {meta.name}
            </h2>
            <span className="shrink-0 text-[11px] text-slate-400">
              {meta.code} · {meta.region}
            </span>
          </div>

          <div className="-mr-1 flex shrink-0 items-center gap-0.5">
            {isMoved && (
              <button
                type="button"
                onClick={onResetPosition}
                aria-label="Reset panel position"
                title="Reset panel position"
                className="shrink-0 cursor-pointer rounded-lg p-1.5 text-sky-600 hover:bg-sky-50 dark:text-sky-400 dark:hover:bg-sky-500/15"
              >
                <RotateCcw size={13} />
              </button>
            )}
            <button
              type="button"
              disabled={!activeDetail}
              onClick={onPrintState}
              aria-label="Print state weather report"
              title={
                activeDetail
                  ? 'Print state weather report'
                  : detailError
                    ? 'State details unavailable'
                    : 'Loading state details...'
              }
              className="shrink-0 cursor-pointer rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 disabled:cursor-not-allowed disabled:opacity-40 dark:hover:bg-slate-800 dark:hover:text-slate-200"
            >
              <Printer size={14} />
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close state details"
              className="shrink-0 cursor-pointer rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200"
            >
              <X size={15} />
            </button>
          </div>
        </div>

        <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            <div className="relative inline-flex max-w-full shrink-0 items-center">
              <select
                aria-label="Select city"
                value={activeCityValue}
                onChange={(e) => onSelectCity(e.target.value)}
                className="max-w-full appearance-none rounded-lg border border-slate-200/80 bg-slate-50/90 py-1 pr-6 pl-2 text-xs font-medium text-slate-800 transition hover:border-slate-300 focus:border-sky-500 focus:outline-none dark:border-slate-700/80 dark:bg-slate-800/80 dark:text-slate-100 dark:hover:border-slate-600"
              >
                {cityOptions.map((cityName) => (
                  <option
                    key={cityName}
                    value={cityName}
                    className="bg-white text-slate-900 dark:bg-slate-900 dark:text-slate-100"
                  >
                    {cityName.trim().toLowerCase() === primaryCityLower
                      ? `${cityName} (Primary)`
                      : cityName}
                  </option>
                ))}
              </select>
              <ChevronDown
                size={12}
                className="pointer-events-none absolute right-2 text-slate-400"
              />
            </div>

            <button
              type="button"
              onClick={() => handleToggleTop10(false)}
              aria-expanded={detailedStateMode}
              aria-label={top10ToggleTitle}
              title={top10ToggleTitle}
              className={`inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-lg border px-2 py-1 text-xs font-medium transition ${
                detailedStateMode
                  ? 'border-sky-200/80 bg-sky-50/70 text-sky-800 hover:bg-sky-100/70 dark:border-sky-500/35 dark:bg-sky-950/40 dark:text-sky-300 dark:hover:bg-sky-950/60'
                  : 'border-slate-200/80 bg-slate-50/90 text-slate-600 hover:border-slate-300 hover:bg-slate-100/80 dark:border-slate-700/80 dark:bg-slate-800/80 dark:text-slate-300 dark:hover:border-slate-600 dark:hover:bg-slate-800'
              }`}
            >
              <MapPinned
                size={12}
                className={`shrink-0 ${
                  detailedStateMode ? 'text-sky-600 dark:text-sky-400' : 'text-slate-400'
                }`}
              />
              <span>Top 10</span>
              {detailedStateMode ? (
                <ChevronUp size={12} className="opacity-75" />
              ) : (
                <ChevronDown size={12} className="opacity-75" />
              )}
            </button>
          </div>

          {activeDetail && (
            <span
              title={`Elevation ${activeDetail.elevationM}m • ${activeDetail.timezone}`}
              className="text-[11px] tabular-nums text-slate-400"
            >
              {activeDetail.elevationM}m{tzAbbr ? ` · ${tzAbbr}` : ''}
            </span>
          )}
        </div>

        {!isPrimaryCitySelected && (
          <div className="mt-1 flex items-center gap-1 text-[11px] text-slate-400 dark:text-slate-500">
            <span>State map samples</span>
            <button
              type="button"
              onClick={() => onSelectCity(meta.primaryCity)}
              className="cursor-pointer font-medium text-sky-600 hover:underline dark:text-sky-400"
            >
              {meta.primaryCity}
            </button>
          </div>
        )}
      </div>

      <div className="flex-1 space-y-2.5 overflow-y-auto px-4 py-3">
        <div className="relative overflow-hidden rounded-xl border border-slate-200/70 px-3.5 py-2.5 dark:border-slate-800/80">
          <DrawerWeatherBackdrop phenomenon={heroPhenomenon.phenomenon} />
          <div className="relative z-10 flex items-center justify-between gap-2">
            <div className="flex items-center gap-3">
              <WeatherIcon
                code={current.weatherCode}
                phenomenon={heroPhenomenon.phenomenon}
                size={28}
                animated
              />
              <div>
                <div className="tabular-nums text-[28px] leading-none font-bold tracking-tight text-slate-900 dark:text-white">
                  {formatTemp(current.temperatureF, unit, true)}
                </div>
                <div className="mt-1 text-xs text-slate-600 dark:text-slate-300">
                  {wmo.label} · Feels {formatTemp(current.apparentTemperatureF, unit)}
                  {heroAnomalyF !== null &&
                    (metric === 'temperatureAnomaly' || Math.abs(heroAnomalyF) >= 3) && (
                      <span
                        title={`Compared against ${CLIMATE_NORMALS_PERIOD_LABEL} NOAA NCEI state primary-city normal`}
                        className={`ml-1.5 inline-block rounded px-1.5 py-0.5 tabular-nums text-[10px] font-semibold ${tempAnomalyBadgeClass(heroAnomalyF)}`}
                      >
                        {formatTempDelta(heroAnomalyF, unit)} vs normal
                      </span>
                    )}
                </div>
              </div>
            </div>

            <div className="text-right tabular-nums text-xs">
              <div
                title={isFutureDayScrub ? 'Base-day (Today) high and low' : undefined}
                className="font-semibold text-slate-800 dark:text-slate-200"
              >
                {isFutureDayScrub && (
                  <span className="mr-1 text-[10px] font-normal text-slate-400">Today</span>
                )}
                H {formatTemp(current.tempHighF, unit)} / L {formatTemp(current.tempLowF, unit)}
              </div>
              {mode === 'historical' && (
                <div className="mt-0.5 text-[11px] text-slate-400">Window</div>
              )}
              {mode === 'live' && useTimeline && (
                <div className="mt-0.5 text-[10px] font-semibold text-sky-600 dark:text-sky-400">
                  Forecast
                </div>
              )}
              {mode === 'live' && drawerIsStale && (
                <div className="mt-0.5 text-[10px] font-medium text-amber-600 dark:text-amber-400">
                  Cached (stale)
                </div>
              )}
              {isActivelyWet && (
                <div className="mt-0.5 flex items-center justify-end gap-1 text-[11px] font-medium text-blue-600 dark:text-sky-300">
                  <CloudRain size={11} className="shrink-0" />
                  <span>{formatPrecipRate(current.precipitationMm, unit)}</span>
                </div>
              )}
            </div>
          </div>
        </div>

        {mode === 'live' && drawerAlertsUnavailable && (
          <div className="flex items-start gap-2 rounded-xl border border-amber-200/80 bg-amber-50/70 px-3 py-2 text-[11px] text-amber-800 dark:border-amber-500/30 dark:bg-amber-950/35 dark:text-amber-200">
            <AlertTriangle
              size={13}
              className="mt-0.5 shrink-0 text-amber-600 dark:text-amber-400"
            />
            <span>NWS active weather alerts are temporarily unavailable.</span>
          </div>
        )}

        {mode === 'live' && !drawerAlertsUnavailable && stateAlerts.length > 0 && (
          <AlertsSection key={meta.code} alerts={stateAlerts} focusedAlertId={focusedAlertId} />
        )}

        <CollapsibleSection
          sectionRef={top10Ref}
          expanded={detailedStateMode}
          onToggle={() => handleToggleTop10(true)}
          buttonTitle={top10ToggleTitle}
          icon={
            <MapPinned
              size={13}
              className={detailedStateMode ? 'text-sky-600 dark:text-sky-400' : 'text-slate-400'}
            />
          }
          label="Top 10 Cities"
          hint={detailedStateMode ? (citiesLoading ? 'Fetching...' : 'Select city') : 'D'}
        >
          <div className="px-3 pb-3">
            {citiesError ? (
              <div className="rounded-lg bg-rose-50 px-2.5 py-2 text-[11px] text-rose-700 dark:bg-rose-950/60 dark:text-rose-300">
                {citiesError}
              </div>
            ) : citiesWeather && citiesWeather.code === meta.code ? (
              <div className="space-y-1">
                {citiesWeather.cities.map((c) => {
                  const slice = resolveStateSlice(c, timelineIndex, useTimeline, {
                    stateCode: meta.code,
                    timestamp: resolvedTimestamp,
                  });
                  const active = c.name.trim().toLowerCase() === normalizedSelectedCity;
                  const rawMetric = extractMetricValue(metric, slice, c.current, precipView);
                  const isPrecipMetric = metric === 'precipitation';
                  const isCityWet = isPrecipMetric
                    ? rawMetric !== null &&
                      rawMetric >= (precipView === 'chance' ? 15 : TRACE_PRECIP_MM)
                    : slice.precipitationMm >= TRACE_PRECIP_MM;
                  const metricDisplay =
                    isPrecipMetric && precipView !== 'chance'
                      ? formatPrecipCompact(rawMetric ?? 0, unit)
                      : formatMetricMapValue(metric, rawMetric, unit, precipView);

                  return (
                    <button
                      key={`${c.rank}-${c.name}`}
                      type="button"
                      onClick={() => onSelectCity(c.name)}
                      className={`flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left text-xs transition sm:px-2.5 ${
                        active
                          ? 'bg-sky-600 text-white shadow-xs dark:bg-sky-500 dark:text-slate-950'
                          : 'bg-white/85 text-slate-800 hover:bg-white dark:bg-slate-900/75 dark:text-slate-100 dark:hover:bg-slate-900'
                      }`}
                    >
                      <div className="flex min-w-0 items-center gap-1.5 sm:gap-2">
                        <span
                          className={`w-4 shrink-0 text-right tabular-nums text-[10px] font-semibold ${
                            active ? 'text-white/80 dark:text-slate-950/75' : 'text-slate-400'
                          }`}
                        >
                          {c.rank}
                        </span>
                        <span className="leading-tight font-medium">{c.name}</span>
                        <span
                          className={`shrink-0 tabular-nums text-[10px] ${
                            active ? 'text-white/75 dark:text-slate-950/70' : 'text-slate-400'
                          }`}
                        >
                          {formatPopulation(c.population)}
                        </span>
                      </div>
                      <div className="flex shrink-0 items-center gap-1.5 tabular-nums sm:gap-2">
                        <WeatherIcon code={slice.weatherCode} size={14} />
                        <span className="font-semibold">
                          {formatTemp(slice.temperatureF, unit, true)}
                        </span>
                        <span
                          className={`w-14 text-right text-[10px] sm:w-16 ${
                            active
                              ? 'text-white/90 dark:text-slate-950/85'
                              : isCityWet
                                ? 'font-semibold text-blue-600 dark:text-sky-400'
                                : 'text-slate-400'
                          }`}
                        >
                          {isPrecipMetric
                            ? metricDisplay
                            : slice.precipitationMm >= TRACE_PRECIP_MM
                              ? formatPrecipCompact(slice.precipitationMm, unit)
                              : metric === 'temperature'
                                ? formatWind(slice.windSpeedMph, unit)
                                : metricDisplay}
                        </span>
                      </div>
                    </button>
                  );
                })}
              </div>
            ) : (
              <div className="space-y-1">
                {fallbackTopCities.map((c) => (
                  <div
                    key={c.rank}
                    className="flex items-center justify-between rounded-lg bg-white/60 px-2.5 py-1.5 text-xs text-slate-500 dark:bg-slate-900/50 dark:text-slate-400"
                  >
                    <div className="flex items-center gap-2">
                      <span className="w-4 text-right tabular-nums text-[10px]">{c.rank}</span>
                      <span>{c.name}</span>
                    </div>
                    <span className="h-3 w-12 motion-safe:animate-pulse rounded bg-slate-200 dark:bg-slate-700" />
                  </div>
                ))}
              </div>
            )}
          </div>
        </CollapsibleSection>

        <CollapsibleSection
          expanded={isDetailedViewOpen}
          onToggle={() => setIsDetailedViewOpen((v) => !v)}
          buttonTitle={isDetailedViewOpen ? 'Collapse detailed view' : 'Expand detailed view'}
          icon={
            <BarChart2
              size={13}
              className={isDetailedViewOpen ? 'text-sky-600 dark:text-sky-400' : 'text-slate-400'}
            />
          }
          label="Detailed View"
          hint={!isDetailedViewOpen ? 'Charts & stats' : undefined}
        >
          <div className="space-y-2.5 px-3 pb-3">
            {detailError && !isLoading && (
              <div
                role="alert"
                className="rounded-lg bg-rose-50 px-2.5 py-2 text-[11px] text-rose-700 dark:bg-rose-950/60 dark:text-rose-300"
              >
                {detailError}
              </div>
            )}
            {isLoading && !activeDetail ? (
              <div className="h-24 motion-safe:animate-pulse rounded-xl bg-slate-100 dark:bg-slate-800/70" />
            ) : activeDetail?.hourly?.length ? (
              <HourlyChart
                hourly={activeDetail.hourly}
                unit={unit}
                activeIndex={matchedHourlyIdx}
                emphasizePrecip={metric === 'precipitation'}
              />
            ) : null}

            {daily.length > 0 && (
              <div className="rounded-xl border border-slate-200/60 bg-slate-50/50 px-3 py-2.5 dark:border-slate-800/70 dark:bg-slate-800/30">
                <div className="mb-2 text-[11px] font-medium text-slate-500 dark:text-slate-400">
                  {mode === 'historical' ? 'Daily Summary' : '3-Day Forecast'}
                </div>
                <div className="grid grid-cols-[minmax(2.75rem,max-content)_16px_minmax(1.875rem,auto)_minmax(24px,auto)_1fr_minmax(24px,auto)] items-center gap-x-2.5 gap-y-1.5 text-xs">
                  {daily.map((d, idx) => {
                    const widthPct = clamp(((d.tempMaxF - d.tempMinF) / weekSpan) * 100, 8, 100);
                    const leftPct = clamp(
                      ((d.tempMinF - weekMin) / weekSpan) * 100,
                      0,
                      100 - widthPct,
                    );
                    const fullDateLabel = formatUtcDateLabel(d.date, 'full');
                    const dayLabel =
                      mode === 'live'
                        ? idx === 0
                          ? 'Today'
                          : formatUtcDateLabel(d.date, 'weekday')
                        : formatUtcDateLabel(d.date, 'monthDay');
                    const dayProb = formatPrecipProb(d.precipitationProbMax);
                    const hasDayPrecip = d.precipitationSumMm >= TRACE_PRECIP_MM;
                    const hasDayProb =
                      d.precipitationProbMax !== null && d.precipitationProbMax >= 10;

                    return (
                      <Fragment key={d.date}>
                        <span
                          title={fullDateLabel}
                          className="whitespace-nowrap text-[11px] font-medium text-slate-600 dark:text-slate-300"
                        >
                          {dayLabel}
                        </span>
                        <WeatherIcon code={d.weatherCode} size={14} />
                        <span
                          title={
                            hasDayPrecip || hasDayProb
                              ? [
                                  dayProb ? `${dayProb} chance` : null,
                                  hasDayPrecip
                                    ? `${formatPrecip(d.precipitationSumMm, unit)} total`
                                    : null,
                                ]
                                  .filter(Boolean)
                                  .join(' • ')
                              : 'Dry'
                          }
                          className="text-right tabular-nums text-[10px] font-medium text-blue-600/90 dark:text-sky-400/90"
                        >
                          {mode === 'live' && hasDayProb
                            ? dayProb
                            : hasDayPrecip
                              ? formatPrecipCompact(d.precipitationSumMm, unit)
                              : null}
                        </span>
                        <span className="text-right tabular-nums text-[11px] text-slate-400">
                          {formatTemp(d.tempMinF, unit)}
                        </span>
                        <div className="relative h-1 overflow-hidden rounded-full bg-slate-200/80 dark:bg-slate-700/70">
                          <div
                            className="absolute top-0 h-1 rounded-full bg-gradient-to-r from-sky-400 via-amber-400 to-orange-500"
                            style={{ left: `${leftPct}%`, width: `${widthPct}%` }}
                          />
                        </div>
                        <span className="text-right tabular-nums text-[11px] font-medium text-slate-800 dark:text-slate-100">
                          {formatTemp(d.tempMaxF, unit)}
                        </span>
                      </Fragment>
                    );
                  })}
                </div>
              </div>
            )}

            <div className="divide-y divide-slate-200/60 rounded-xl border border-slate-200/60 bg-slate-50/50 dark:divide-slate-800/70 dark:border-slate-800/70 dark:bg-slate-800/30">
              <div className="grid grid-cols-2 gap-x-4 gap-y-2.5 px-3 py-2.5">
                <ConditionCell
                  icon={<Wind size={11} />}
                  label="Wind"
                  value={
                    <span className="inline-flex items-center gap-1">
                      <ArrowUpRight
                        size={12}
                        style={{
                          transform: `rotate(${(current.windDirectionDeg + 135) % 360}deg)`,
                        }}
                        className="shrink-0 text-sky-500"
                      />
                      <span>
                        {formatWind(current.windSpeedMph, unit)}{' '}
                        {degToCompass(current.windDirectionDeg)}
                      </span>
                    </span>
                  }
                  sub={
                    current.windGustMph !== null
                      ? `Gusts ${formatWind(current.windGustMph, unit)}`
                      : 'Steady'
                  }
                />

                <ConditionCell
                  icon={<Droplets size={11} />}
                  label="Humidity"
                  value={`${Math.round(current.humidity)}%`}
                  sub={`Dew pt ${formatTemp(current.dewPointF, unit, true)}`}
                />

                <ConditionCell
                  icon={
                    <CloudRain
                      size={11}
                      className={isActivelyWet ? 'text-blue-500 dark:text-sky-400' : undefined}
                    />
                  }
                  label="Precipitation"
                  value={formatPrecipRate(current.precipitationMm, unit)}
                  sub={precipSummaryParts.join(' · ')}
                  title={precipTooltip || undefined}
                />

                <ConditionCell
                  label={isFutureDayScrub ? 'Air (Today) & UV' : 'Air & UV'}
                  title={
                    current.usAqi === null && drawerAqUnavailable
                      ? 'Open-Meteo Air Quality feed temporarily unavailable'
                      : isFutureDayScrub
                        ? 'US AQI reflects today’s baseline reading'
                        : undefined
                  }
                  value={
                    <span className="inline-flex items-center gap-1.5">
                      <span
                        className={
                          current.usAqi === null && drawerAqUnavailable
                            ? 'text-amber-600 dark:text-amber-400'
                            : undefined
                        }
                      >
                        {current.usAqi !== null
                          ? `${Math.round(current.usAqi)} AQI`
                          : drawerAqUnavailable
                            ? 'Unavailable'
                            : 'N/A'}
                      </span>
                      {current.usAqi !== null && (
                        <span className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-500 dark:text-slate-400">
                          <span
                            aria-hidden="true"
                            className="h-2 w-2 rounded-full"
                            style={{ backgroundColor: aqiInfo.color }}
                          />
                          <span>{aqiInfo.label}</span>
                        </span>
                      )}
                    </span>
                  }
                  sub={`UV ${
                    current.uvIndex !== null
                      ? `${current.uvIndex.toFixed(1)} (${uvCategory(current.uvIndex)})`
                      : drawerAqUnavailable
                        ? 'Unavailable'
                        : 'N/A'
                  }`}
                />
              </div>

              {(current.sunrise || current.sunset) && (
                <div
                  title={isFutureDayScrub ? 'Base-day (Today) sunrise and sunset times' : undefined}
                  className="flex items-center justify-between px-3 py-1.5 text-[11px] text-slate-500 dark:text-slate-400"
                >
                  <div className="flex items-center gap-1.5">
                    <Sunrise size={12} className="text-amber-500" />
                    <span>{isFutureDayScrub ? 'Sunrise (Today)' : 'Sunrise'}</span>
                    <span className="tabular-nums font-medium text-slate-700 dark:text-slate-200">
                      {formatSunTime(current.sunrise)}
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <Sunset size={12} className="text-orange-500" />
                    <span>{isFutureDayScrub ? 'Sunset (Today)' : 'Sunset'}</span>
                    <span className="tabular-nums font-medium text-slate-700 dark:text-slate-200">
                      {formatSunTime(current.sunset)}
                    </span>
                  </div>
                </div>
              )}
            </div>
          </div>
        </CollapsibleSection>
      </div>
    </>
  );
});
