import {
  AlertTriangle,
  ArrowUpRight,
  BarChart2,
  ChevronDown,
  ChevronUp,
  CloudRain,
  Droplets,
  GitCompare,
  MapPinned,
  Plus,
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
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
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
  degToCompass,
  formatPrecip,
  formatPrecipCompact,
  formatPrecipProb,
  formatPrecipRate,
  formatTemp,
  formatWind,
  uvCategory,
} from '../../shared/units';
import { getWmoInfo } from '../../shared/wmoCodes';
import { classifySnapshotPhenomenon } from '../../shared/weatherPhenomena';
import {
  DRAWER_DRAG_THRESHOLD_PX,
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
} from '../utils/scales';
import { formatHourShort, formatUtcDateLabel, getLocalTimeZoneAbbr } from '../utils/time';
import { usePointerDrag } from '../utils/usePointerDrag';
import { DrawerWeatherBackdrop } from './DrawerWeatherBackdrop';
import { HourlyChart } from './HourlyChart';
import { WeatherIcon } from './WeatherIcon';

interface StateDrawerProps {
  meta: StateMeta;
  snapshot: StateWeatherSnapshot;
  detail: StateDetailResponse | null;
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
  selectedCity: string;
  onSelectCity: (city: string) => void;
  compareCodes: string[];
  onToggleCompare: (code: string) => void;
  allStates: Record<string, StateWeatherSnapshot>;
  onSelectState: (code: string) => void;
  onPrintState: () => void;
  onClose: () => void;
  detailedStateMode?: boolean;
  onToggleDetailedStateMode?: () => void;
  citiesWeather?: StateCitiesWeatherResponse | null;
  citiesLoading?: boolean;
  citiesError?: string | null;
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

function renderDayPrecip(
  mode: WeatherMode,
  precipSumMm: number,
  unit: TempUnit,
  dayProb: string | null,
  hasDayPrecip: boolean,
  hasDayProb: boolean,
): ReactNode {
  if (mode !== 'live') return hasDayPrecip ? formatPrecipCompact(precipSumMm, unit) : null;
  if (hasDayProb) return dayProb;
  return hasDayPrecip ? formatPrecipCompact(precipSumMm, unit) : null;
}

type SectionAccent = 'emerald' | 'sky' | 'rose';

const SECTION_ACCENT_STYLES: Record<
  SectionAccent,
  { container: string; hover: string; title: string }
> = {
  emerald: {
    container:
      'border-emerald-200/70 bg-emerald-50/35 dark:border-emerald-500/25 dark:bg-emerald-950/20',
    hover: 'hover:bg-emerald-100/35 dark:hover:bg-emerald-950/35',
    title: 'text-emerald-800 dark:text-emerald-300',
  },
  sky: {
    container: 'border-sky-200/70 bg-sky-50/40 dark:border-sky-500/25 dark:bg-sky-950/25',
    hover: 'hover:bg-sky-100/35 dark:hover:bg-sky-950/45',
    title: 'text-sky-700 dark:text-sky-300',
  },
  rose: {
    container:
      'border-rose-200/70 bg-rose-50/35 dark:border-rose-500/25 dark:bg-rose-950/20',
    hover: 'hover:bg-rose-100/35 dark:hover:bg-rose-950/35',
    title: 'text-rose-800 dark:text-rose-200',
  },
};

type AlertSeverityStyle = {
  row: string;
  expandedRow: string;
  dot: string;
  badge: string;
  divider: string;
};

const ALERT_SEVERITY_STYLES: Record<WeatherAlert['severity'], AlertSeverityStyle> = {
  Extreme: {
    row: 'bg-rose-500/8 hover:bg-rose-500/14 dark:bg-rose-400/10 dark:hover:bg-rose-400/15',
    expandedRow:
      'bg-rose-500/12 dark:bg-rose-400/15 ring-1 ring-inset ring-rose-400/35 dark:ring-rose-400/25',
    dot: 'bg-rose-500 dark:bg-rose-400',
    badge: 'bg-rose-500/15 text-rose-700 dark:bg-rose-400/15 dark:text-rose-300',
    divider: 'border-rose-300/40 dark:border-rose-400/15',
  },
  Severe: {
    row: 'bg-orange-500/8 hover:bg-orange-500/14 dark:bg-orange-400/10 dark:hover:bg-orange-400/15',
    expandedRow:
      'bg-orange-500/12 dark:bg-orange-400/15 ring-1 ring-inset ring-orange-400/35 dark:ring-orange-400/25',
    dot: 'bg-orange-500 dark:bg-orange-400',
    badge: 'bg-orange-500/15 text-orange-700 dark:bg-orange-400/15 dark:text-orange-300',
    divider: 'border-orange-300/40 dark:border-orange-400/15',
  },
  Moderate: {
    row: 'bg-amber-500/8 hover:bg-amber-500/14 dark:bg-amber-400/10 dark:hover:bg-amber-400/15',
    expandedRow:
      'bg-amber-500/12 dark:bg-amber-400/15 ring-1 ring-inset ring-amber-400/35 dark:ring-amber-400/25',
    dot: 'bg-amber-500 dark:bg-amber-400',
    badge: 'bg-amber-500/15 text-amber-800 dark:bg-amber-400/15 dark:text-amber-300',
    divider: 'border-amber-300/40 dark:border-amber-400/15',
  },
  Minor: {
    row: 'bg-rose-500/6 hover:bg-rose-500/10 dark:bg-rose-400/7 dark:hover:bg-rose-400/12',
    expandedRow:
      'bg-rose-500/10 dark:bg-rose-400/12 ring-1 ring-inset ring-rose-300/40 dark:ring-rose-400/20',
    dot: 'bg-amber-400 dark:bg-amber-300',
    badge: 'bg-slate-500/10 text-slate-600 dark:bg-slate-400/15 dark:text-slate-300',
    divider: 'border-rose-300/35 dark:border-rose-400/15',
  },
  Unknown: {
    row: 'bg-rose-500/6 hover:bg-rose-500/10 dark:bg-rose-400/7 dark:hover:bg-rose-400/12',
    expandedRow:
      'bg-rose-500/10 dark:bg-rose-400/12 ring-1 ring-inset ring-rose-300/40 dark:ring-rose-400/20',
    dot: 'bg-slate-400',
    badge: 'bg-slate-500/10 text-slate-600 dark:bg-slate-400/15 dark:text-slate-300',
    divider: 'border-rose-300/35 dark:border-rose-400/15',
  },
};

interface CollapsibleSectionProps {
  sectionRef?: RefObject<HTMLDivElement | null>;
  accent: SectionAccent;
  highlighted: boolean;
  expanded: boolean;
  onToggle: () => void;
  buttonTitle: string;
  icon: ReactNode;
  label: string;
  hint?: string;
  children: ReactNode;
}

/** Accordion card shell shared by collapsible sections in StateDrawer. */
function CollapsibleSection({
  sectionRef,
  accent,
  highlighted,
  expanded,
  onToggle,
  buttonTitle,
  icon,
  label,
  hint,
  children,
}: CollapsibleSectionProps) {
  const styles = SECTION_ACCENT_STYLES[accent];
  return (
    <div
      ref={sectionRef}
      className={`rounded-xl border transition-colors ${
        highlighted
          ? styles.container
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
        } ${highlighted ? styles.hover : 'hover:bg-slate-100/60 dark:hover:bg-slate-800/50'}`}
      >
        <div className="flex items-center gap-1.5">
          {icon}
          <span
            className={`text-xs font-medium ${
              highlighted ? styles.title : 'text-slate-600 dark:text-slate-300'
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

/** Collapsible NWS alerts section in StateDrawer, collapsed by default. */
export function AlertsSection({
  alerts,
  defaultOpen = false,
}: {
  alerts: WeatherAlert[];
  defaultOpen?: boolean;
}) {
  const [isOpen, setIsOpen] = useState(defaultOpen);
  const [expandedAlertId, setExpandedAlertId] = useState<string | null>(null);

  return (
    <CollapsibleSection
      accent="rose"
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
          const style = ALERT_SEVERITY_STYLES[al.severity];
          return (
            <div
              key={al.id}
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

export function StateDrawer({
  meta,
  snapshot,
  detail,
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
  selectedCity,
  onSelectCity,
  compareCodes,
  onToggleCompare,
  allStates,
  onSelectState,
  onPrintState,
  onClose,
  detailedStateMode = false,
  onToggleDetailedStateMode,
  citiesWeather = null,
  citiesLoading = false,
  citiesError = null,
}: StateDrawerProps) {
  const [isDetailedViewOpen, setIsDetailedViewOpen] = useState(true);
  const [isCompareOpen, setIsCompareOpen] = useState(compareCodes.length > 0);
  const asideRef = useRef<HTMLElement | null>(null);
  const [dragOffset, setDragOffset] = useState<DrawerOffset>({ x: 0, y: 0 });
  const [dragActive, setDragActive] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const dragOffsetRef = useRef(dragOffset);
  dragOffsetRef.current = dragOffset;
  const dragSessionRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    origOffset: DrawerOffset;
    baseRect: DrawerRect;
    moved: boolean;
  } | null>(null);
  const isMoved = dragOffset.x !== 0 || dragOffset.y !== 0;

  usePointerDrag(
    dragActive,
    (e) => {
      const session = dragSessionRef.current;
      if (!session || e.pointerId !== session.pointerId) return;
      const dx = e.clientX - session.startX;
      const dy = e.clientY - session.startY;
      if (!session.moved && Math.hypot(dx, dy) > DRAWER_DRAG_THRESHOLD_PX) {
        session.moved = true;
        setIsDragging(true);
      }
      if (session.moved) {
        setDragOffset(
          clampDrawerOffset(
            { x: session.origOffset.x + dx, y: session.origOffset.y + dy },
            session.baseRect,
            { width: window.innerWidth, height: window.innerHeight },
          ),
        );
      }
    },
    (e) => {
      const session = dragSessionRef.current;
      if (e && (!session || e.pointerId !== session.pointerId)) return;
      dragSessionRef.current = null;
      setIsDragging(false);
      setDragActive(false);
    },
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

  const handleHeaderPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || isInteractiveTarget(e.target)) return;
    const aside = asideRef.current;
    if (!aside) return;
    e.preventDefault();
    const rect = aside.getBoundingClientRect();
    const currentOffset = dragOffsetRef.current;
    dragSessionRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      origOffset: currentOffset,
      baseRect: getBaseRectFromRendered(
        { left: rect.left, top: rect.top, width: rect.width, height: rect.height },
        currentOffset,
      ),
      moved: false,
    };
    setDragActive(true);
  };

  const handleHeaderDoubleClick = (e: ReactMouseEvent<HTMLDivElement>) => {
    if (isInteractiveTarget(e.target)) return;
    setDragOffset({ x: 0, y: 0 });
  };

  const activeDetail = detail?.code === meta.code ? detail : null;
  const stateAlerts = activeDetail?.alerts.length ? activeDetail.alerts : alerts;
  const drawerAlertsUnavailable = Boolean(
    alertsUnavailable || activeDetail?.warnings?.includes('alerts-unavailable'),
  );
  const drawerAqUnavailable = Boolean(
    aqUnavailable || activeDetail?.warnings?.includes('aq-unavailable'),
  );
  const drawerIsStale = activeDetail
    ? Boolean(activeDetail.stale || activeDetail.warnings?.includes('stale-cache'))
    : Boolean(isStale);
  const baseCurrent = activeDetail?.current ?? snapshot.current;
  const timelineActive = mode === 'historical' && useTimeline;
  const activeSlice = resolveStateSlice(snapshot, timelineIndex, timelineActive);
  const daily = useMemo(
    () => (mode === 'live' ? (activeDetail?.daily ?? []).slice(0, 5) : (activeDetail?.daily ?? [])),
    [activeDetail?.daily, mode],
  );

  const matchedHourlyIdx = useMemo(() => {
    const hourly = activeDetail?.hourly;
    if (!hourly?.length || !timelineActive) return null;
    const denom = Math.max(1, (timelineTotal || snapshot.timeline.length) - 1);
    return Math.min(hourly.length - 1, Math.max(0, Math.round((timelineIndex / denom) * (hourly.length - 1))));
  }, [activeDetail?.hourly, timelineActive, timelineIndex, timelineTotal, snapshot.timeline.length]);

  const matchedHour =
    matchedHourlyIdx !== null && activeDetail?.hourly ? activeDetail.hourly[matchedHourlyIdx] : null;
  const useStateSliceFallback =
    timelineActive &&
    !matchedHour &&
    (!selectedCity || selectedCity.toLowerCase() === snapshot.city.toLowerCase());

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
  const aqiInfo = aqiCategory(current.usAqi);
  const isComparing = compareCodes.includes(meta.code);
  const isTop10Open = detailedStateMode;
  const top10Ref = useRef<HTMLDivElement | null>(null);
  const prevTop10OpenRef = useRef(isTop10Open);
  const skipTop10ScrollRef = useRef(false);

  useEffect(() => {
    if (!prevTop10OpenRef.current && isTop10Open) {
      if (skipTop10ScrollRef.current) {
        skipTop10ScrollRef.current = false;
      } else {
        top10Ref.current?.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' });
      }
    } else {
      skipTop10ScrollRef.current = false;
    }
    prevTop10OpenRef.current = isTop10Open;
  }, [isTop10Open]);

  const top10ToggleTitle = isTop10Open
    ? 'Collapse top 10 populated cities (D)'
    : 'Load top 10 populated cities (D)';

  const handleToggleTop10 = (scrollIntoViewOnExpand = true) => {
    if (!onToggleDetailedStateMode) return;
    skipTop10ScrollRef.current = !scrollIntoViewOnExpand;
    onToggleDetailedStateMode();
  };

  const totalPrecipMm = Math.max(0, baseCurrent.precipitationTotalMm ?? activeSlice.precipitationTotalMm);

  const precipOutlook = useMemo(() => {
    const hourly = activeDetail?.hourly ?? [];
    if (mode === 'live') {
      const start = matchedHourlyIdx ?? 0;
      const slice24 = hourly.slice(start, start + 24);
      let peakProb = -1;
      let peakProbTime = '';
      let peakRate = 0;
      let peakRateTime = '';
      for (const h of slice24) {
        if (h.precipitationProb !== null && h.precipitationProb > peakProb) {
          peakProb = h.precipitationProb;
          peakProbTime = h.time;
        }
        if (h.precipitationMm > peakRate) {
          peakRate = h.precipitationMm;
          peakRateTime = h.time;
        }
      }
      if (peakProb >= 15) {
        return {
          primary: `Peak ${Math.round(peakProb)}%`,
          sub: peakRate >= TRACE_PRECIP_MM ? `@ ${formatHourShort(peakProbTime)} • ${formatPrecipRate(peakRate, unit)}` : `@ ${formatHourShort(peakProbTime)}`,
        };
      }
      if (peakRate >= TRACE_PRECIP_MM) {
        return {
          primary: formatPrecipRate(peakRate, unit),
          sub: `@ ${formatHourShort(peakRateTime)}`,
        };
      }
      if (baseCurrent.precipitationProbMax !== null && (baseCurrent.precipitationProbMax ?? 0) >= 15) {
        return {
          primary: `Max ${Math.round(baseCurrent.precipitationProbMax!)}%`,
          sub: 'Today peak',
        };
      }
      return { primary: 'Dry 24h', sub: 'Low chance' };
    }

    let peakRate = 0;
    let peakTime = '';
    for (const h of hourly) {
      if (h.precipitationMm > peakRate) {
        peakRate = h.precipitationMm;
        peakTime = h.time;
      }
    }
    if (peakRate >= TRACE_PRECIP_MM) {
      return {
        primary: formatPrecipRate(peakRate, unit),
        sub: `${peakTime.slice(5, 10)} ${formatHourShort(peakTime)}`,
      };
    }
    return { primary: 'Dry', sub: 'No measurable rain' };
  }, [activeDetail?.hourly, mode, matchedHourlyIdx, unit, baseCurrent.precipitationProbMax]);

  const activeProbLabel = formatPrecipProb(current.precipitationProb);
  const isActivelyWet = current.precipitationMm >= TRACE_PRECIP_MM;
  const tzAbbr = useMemo(
    () => (activeDetail?.timezone ? getLocalTimeZoneAbbr(new Date(), activeDetail.timezone) : null),
    [activeDetail?.timezone],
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

  const formatSunTime = (iso: string | undefined) => {
    if (!iso) return '—';
    const timePart = iso.slice(11, 16);
    return timePart || iso;
  };

  const fallbackTopCities = useMemo(() => TOP_CITIES_BY_STATE[meta.code] ?? [], [meta.code]);
  const cityOptions = useMemo(() => {
    const baseCities =
      detailedStateMode && citiesWeather?.code === meta.code
        ? citiesWeather.cities.map((c) => c.name)
        : detailedStateMode && fallbackTopCities.length > 0
          ? fallbackTopCities.map((c) => c.name)
          : meta.cities.map((c) => c.name);
    const seen = new Set(baseCities.map((n) => n.toLowerCase()));
    const result = [...baseCities];
    const currentCity = selectedCity || activeDetail?.city || snapshot.city;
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
    const target = (selectedCity || activeDetail?.city || snapshot.city).toLowerCase();
    return cityOptions.find((n) => n.toLowerCase() === target) ?? cityOptions[0] ?? '';
  }, [cityOptions, selectedCity, activeDetail?.city, snapshot.city]);

  return (
    <aside
      ref={asideRef}
      style={
        isMoved
          ? { transform: `translate3d(${dragOffset.x}px, ${dragOffset.y}px, 0)` }
          : undefined
      }
      className={`no-print fixed top-28 right-3 z-30 flex max-h-[calc(100vh-8rem)] w-[calc(100vw-1.5rem)] flex-col overflow-hidden rounded-2xl border border-slate-200/80 bg-white/95 shadow-2xl backdrop-blur-lg sm:w-[min(26.25rem,calc(100vw-1.5rem))] md:top-20 md:max-h-[calc(100vh-6rem)] dark:border-slate-700/70 dark:bg-slate-900/95 ${
        isDragging ? 'select-none ring-1 ring-sky-500/25' : ''
      }`}
    >
      <div
        onPointerDown={handleHeaderPointerDown}
        onDoubleClick={handleHeaderDoubleClick}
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
                onClick={() => setDragOffset({ x: 0, y: 0 })}
                aria-label="Reset panel position"
                title="Reset panel position"
                className="shrink-0 cursor-pointer rounded-lg p-1.5 text-sky-600 hover:bg-sky-50 dark:text-sky-400 dark:hover:bg-sky-500/15"
              >
                <RotateCcw size={13} />
              </button>
            )}
            <button
              type="button"
              onClick={onPrintState}
              aria-label="Print state weather report"
              title="Print state weather report"
              className="shrink-0 cursor-pointer rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200"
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
                onPointerDown={(e) => e.stopPropagation()}
                className="max-w-full appearance-none rounded-lg border border-slate-200/80 bg-slate-50/90 py-1 pr-6 pl-2 text-xs font-medium text-slate-800 transition hover:border-slate-300 focus:border-sky-500 focus:outline-none dark:border-slate-700/80 dark:bg-slate-800/80 dark:text-slate-100 dark:hover:border-slate-600"
              >
                {cityOptions.map((cityName) => (
                  <option
                    key={cityName}
                    value={cityName}
                    className="bg-white text-slate-900 dark:bg-slate-900 dark:text-slate-100"
                  >
                    {cityName}
                  </option>
                ))}
              </select>
              <ChevronDown size={12} className="pointer-events-none absolute right-2 text-slate-400" />
            </div>

            <button
              type="button"
              onClick={() => handleToggleTop10(false)}
              onPointerDown={(e) => e.stopPropagation()}
              aria-expanded={isTop10Open}
              aria-label={top10ToggleTitle}
              title={top10ToggleTitle}
              className={`inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-lg border px-2 py-1 text-xs font-medium transition ${
                isTop10Open
                  ? 'border-emerald-200/80 bg-emerald-50/70 text-emerald-800 hover:bg-emerald-100/70 dark:border-emerald-500/35 dark:bg-emerald-950/40 dark:text-emerald-300 dark:hover:bg-emerald-950/60'
                  : 'border-slate-200/80 bg-slate-50/90 text-slate-600 hover:border-slate-300 hover:bg-slate-100/80 dark:border-slate-700/80 dark:bg-slate-800/80 dark:text-slate-300 dark:hover:border-slate-600 dark:hover:bg-slate-800'
              }`}
            >
              <MapPinned
                size={12}
                className={`shrink-0 ${
                  isTop10Open ? 'text-emerald-600 dark:text-emerald-400' : 'text-slate-400'
                }`}
              />
              <span>Top 10</span>
              {isTop10Open ? (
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
                </div>
              </div>
            </div>

            <div className="text-right tabular-nums text-xs">
              <div className="font-semibold text-slate-800 dark:text-slate-200">
                H {formatTemp(current.tempHighF, unit)} / L {formatTemp(current.tempLowF, unit)}
              </div>
              {mode === 'historical' && (
                <div className="mt-0.5 text-[11px] text-slate-400">Window</div>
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
            <AlertTriangle size={13} className="mt-0.5 shrink-0 text-amber-600 dark:text-amber-400" />
            <span>NWS active weather alerts are temporarily unavailable.</span>
          </div>
        )}

        {mode === 'live' && !drawerAlertsUnavailable && stateAlerts.length > 0 && (
          <AlertsSection key={meta.code} alerts={stateAlerts} />
        )}

        <CollapsibleSection
          sectionRef={top10Ref}
          accent="emerald"
          highlighted={isTop10Open}
          expanded={isTop10Open}
          onToggle={() => handleToggleTop10(true)}
          buttonTitle={top10ToggleTitle}
          icon={
            <MapPinned
              size={13}
              className={
                isTop10Open
                  ? 'text-emerald-600 dark:text-emerald-400'
                  : 'text-slate-400'
              }
            />
          }
          label="Top 10 Cities"
          hint={
            isTop10Open
              ? citiesLoading
                ? 'Fetching...'
                : 'Select city'
              : 'D'
          }
        >
          <div className="px-3 pb-3">
            {citiesError ? (
              <div className="rounded-lg bg-rose-50 px-2.5 py-2 text-[11px] text-rose-700 dark:bg-rose-950/60 dark:text-rose-300">
                {citiesError}
              </div>
            ) : citiesWeather && citiesWeather.code === meta.code ? (
              <div className="space-y-1">
                {citiesWeather.cities.map((c) => {
                  const slice = resolveStateSlice(c, timelineIndex, timelineActive);
                  const active = c.name.toLowerCase() === selectedCity.toLowerCase();
                  const rawMetric = extractMetricValue(metric, slice, c.current, precipView);
                  const isPrecipMetric = metric === 'precipitation';
                  const isCityWet = isPrecipMetric
                    ? rawMetric !== null && rawMetric >= (precipView === 'chance' ? 15 : TRACE_PRECIP_MM)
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
                    <span className="h-3 w-12 animate-pulse rounded bg-slate-200 dark:bg-slate-700" />
                  </div>
                ))}
              </div>
            )}
          </div>
        </CollapsibleSection>

        <CollapsibleSection
          accent="sky"
          highlighted={false}
          expanded={isDetailedViewOpen}
          onToggle={() => setIsDetailedViewOpen((v) => !v)}
          buttonTitle={isDetailedViewOpen ? 'Collapse detailed view' : 'Expand detailed view'}
          icon={
            <BarChart2
              size={13}
              className={
                isDetailedViewOpen ? 'text-sky-600 dark:text-sky-400' : 'text-slate-400'
              }
            />
          }
          label="Detailed View"
          hint={!isDetailedViewOpen ? 'Charts & stats' : undefined}
        >
          <div className="space-y-2.5 px-3 pb-3">
            {isLoading && !activeDetail ? (
              <div className="h-24 animate-pulse rounded-xl bg-slate-100 dark:bg-slate-800/70" />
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
                  {mode === 'historical' ? 'Daily Summary' : '5-Day Forecast'}
                </div>
                <div className="grid grid-cols-[minmax(2.75rem,max-content)_16px_minmax(1.875rem,auto)_minmax(24px,auto)_1fr_minmax(24px,auto)] items-center gap-x-2.5 gap-y-1.5 text-xs">
                  {daily.map((d, idx) => {
                    const leftPct = ((d.tempMinF - weekMin) / weekSpan) * 100;
                    const widthPct = Math.max(8, ((d.tempMaxF - d.tempMinF) / weekSpan) * 100);
                    const fullDateLabel = formatUtcDateLabel(d.date, 'full');
                    const dayLabel =
                      mode === 'live'
                        ? idx === 0
                          ? 'Today'
                          : formatUtcDateLabel(d.date, 'weekday')
                        : formatUtcDateLabel(d.date, 'monthDay');
                    const dayProb = formatPrecipProb(d.precipitationProbMax);
                    const hasDayPrecip = d.precipitationSumMm >= TRACE_PRECIP_MM;
                    const hasDayProb = d.precipitationProbMax !== null && d.precipitationProbMax >= 10;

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
                                  hasDayPrecip ? `${formatPrecip(d.precipitationSumMm, unit)} total` : null,
                                ]
                                  .filter(Boolean)
                                  .join(' • ')
                              : 'Dry'
                          }
                          className="text-right tabular-nums text-[10px] font-medium text-blue-600/90 dark:text-sky-400/90"
                        >
                          {renderDayPrecip(
                            mode,
                            d.precipitationSumMm,
                            unit,
                            dayProb,
                            hasDayPrecip,
                            hasDayProb,
                          )}
                        </span>
                        <span className="text-right tabular-nums text-[11px] text-slate-400">
                          {formatTemp(d.tempMinF, unit)}
                        </span>
                        <div className="relative h-1 rounded-full bg-slate-200/80 dark:bg-slate-700/70">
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
                        style={{ transform: `rotate(${(current.windDirectionDeg + 180) % 360}deg)` }}
                        className="shrink-0 text-sky-500"
                      />
                      <span>
                        {formatWind(current.windSpeedMph, unit)} {degToCompass(current.windDirectionDeg)}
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
                  label="Air & UV"
                  title={
                    current.usAqi === null && drawerAqUnavailable
                      ? 'Open-Meteo Air Quality feed temporarily unavailable'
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
                <div className="flex items-center justify-between px-3 py-1.5 text-[11px] text-slate-500 dark:text-slate-400">
                  <div className="flex items-center gap-1.5">
                    <Sunrise size={12} className="text-amber-500" />
                    <span>Sunrise</span>
                    <span className="tabular-nums font-medium text-slate-700 dark:text-slate-200">
                      {formatSunTime(current.sunrise)}
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <Sunset size={12} className="text-orange-500" />
                    <span>Sunset</span>
                    <span className="tabular-nums font-medium text-slate-700 dark:text-slate-200">
                      {formatSunTime(current.sunset)}
                    </span>
                  </div>
                </div>
              )}
            </div>
          </div>
        </CollapsibleSection>

        <CollapsibleSection
          accent="sky"
          highlighted={isCompareOpen || compareCodes.length > 0}
          expanded={isCompareOpen}
          onToggle={() => setIsCompareOpen((v) => !v)}
          buttonTitle={isCompareOpen ? 'Collapse state comparison' : 'Compare up to 3 states'}
          icon={
            <GitCompare
              size={13}
              className={
                isCompareOpen || compareCodes.length > 0
                  ? 'text-sky-600 dark:text-sky-400'
                  : 'text-slate-400'
              }
            />
          }
          label="Compare States"
          hint={
            compareCodes.length > 0
              ? `${compareCodes.length}/3`
              : isCompareOpen
                ? 'Pin up to 3'
                : undefined
          }
        >
          <div className="space-y-1.5 px-3 pb-3">
            {compareCodes.map((c) => {
              const s = allStates[c];
              if (!s) return null;
              const slice = resolveStateSlice(s, timelineIndex, timelineActive);
              const isCurrent = c === meta.code;
              return (
                <div
                  key={c}
                  className={`flex items-center justify-between rounded-lg bg-white/80 px-2.5 py-1.5 text-xs dark:bg-slate-900/80 ${
                    isCurrent ? 'ring-1 ring-sky-400/60 dark:ring-sky-500/40' : ''
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => onSelectState(c)}
                    className="flex items-center gap-1.5 font-medium hover:text-sky-600"
                  >
                    <span className="font-semibold">{s.code}</span>
                    <span className="text-slate-500 dark:text-slate-400">{s.city}</span>
                  </button>
                  <div className="flex items-center gap-2 tabular-nums">
                    <span className="font-semibold">{formatTemp(slice.temperatureF, unit)}</span>
                    {(metric === 'precipitation' || slice.precipitationMm >= TRACE_PRECIP_MM) && (
                      <span className="text-[11px] font-semibold text-blue-600 dark:text-sky-400">
                        {formatPrecipCompact(
                          metric === 'precipitation' && precipView === 'total'
                            ? slice.precipitationTotalMm
                            : slice.precipitationMm,
                          unit,
                        )}
                      </span>
                    )}
                    <span className="text-[11px] text-slate-400">
                      {formatWind(slice.windSpeedMph, unit)}
                    </span>
                    <button
                      type="button"
                      onClick={() => onToggleCompare(c)}
                      className="text-slate-400 hover:text-rose-500"
                      aria-label={`Remove ${c}`}
                      title={isCurrent ? `Unpin ${c}` : `Remove ${c}`}
                    >
                      <X size={12} />
                    </button>
                  </div>
                </div>
              );
            })}

            {!isComparing && (
              <button
                type="button"
                onClick={() => onToggleCompare(meta.code)}
                title={
                  compareCodes.length >= 3
                    ? `Pin ${meta.name} (${meta.code}) — replaces oldest`
                    : `Pin ${meta.name} (${meta.code}) to comparison`
                }
                className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-dashed border-sky-300 bg-white/75 px-2.5 py-1.5 text-xs font-medium text-sky-700 transition hover:border-sky-400 hover:bg-white dark:border-sky-500/40 dark:bg-slate-900/60 dark:text-sky-300 dark:hover:border-sky-400/60 dark:hover:bg-slate-900"
              >
                <Plus size={13} />
                <span>
                  Pin {meta.name} ({meta.code})
                  {compareCodes.length >= 3 ? ' (replaces oldest)' : ''}
                </span>
              </button>
            )}

            {isComparing && compareCodes.length < 3 && (
              <p className="text-[10px] text-slate-400">
                Select another state on the map to add it to comparison.
              </p>
            )}
          </div>
        </CollapsibleSection>
      </div>
    </aside>
  );
}
