import {
  AlertTriangle,
  ArrowUpRight,
  ChevronDown,
  ChevronUp,
  CloudRain,
  Droplets,
  Gauge,
  GitCompare,
  MapPinned,
  Plus,
  Printer,
  Sunrise,
  Sunset,
  Wind,
  X,
} from './Icons';
import { Fragment, type ReactNode, type RefObject, useEffect, useMemo, useRef, useState } from 'react';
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
  extractMetricValue,
  formatMetricMapValue,
  resolveStateSlice,
} from '../utils/scales';
import { DrawerWeatherBackdrop } from './DrawerWeatherBackdrop';
import { HourlyChart } from './HourlyChart';
import { WeatherIcon } from './WeatherIcon';

interface StateDrawerProps {
  meta: StateMeta;
  snapshot: StateWeatherSnapshot;
  detail: StateDetailResponse | null;
  alerts?: WeatherAlert[];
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

function formatHourShort(iso: string): string {
  const h = Number(iso.slice(11, 13));
  if (Number.isNaN(h)) return iso.slice(11, 16);
  if (h === 0) return '12a';
  if (h === 12) return '12p';
  return h > 12 ? `${h - 12}p` : `${h}a`;
}

function formatPopulation(pop: number): string {
  if (pop >= 1_000_000) return `${(pop / 1_000_000).toFixed(2)}M`;
  if (pop >= 10_000) return `${Math.round(pop / 1_000)}k`;
  return `${(pop / 1_000).toFixed(1)}k`;
}

type SectionAccent = 'emerald' | 'sky' | 'rose';

const SECTION_ACCENT_STYLES: Record<
  SectionAccent,
  { container: string; hover: string; title: string }
> = {
  emerald: {
    container:
      'border-emerald-200/80 bg-emerald-50/40 dark:border-emerald-500/25 dark:bg-emerald-950/20',
    hover: 'hover:bg-emerald-100/40 dark:hover:bg-emerald-950/40',
    title: 'text-emerald-800 dark:text-emerald-300',
  },
  sky: {
    container: 'border-sky-200/80 bg-sky-50/50 dark:border-sky-500/25 dark:bg-sky-950/30',
    hover: 'hover:bg-sky-100/40 dark:hover:bg-sky-950/50',
    title: 'text-sky-700 dark:text-sky-300',
  },
  rose: {
    container:
      'border-rose-200/80 bg-rose-50/50 dark:border-rose-500/30 dark:bg-rose-950/30',
    hover: 'hover:bg-rose-100/50 dark:hover:bg-rose-950/50',
    title: 'text-rose-800 dark:text-rose-200',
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
  hint: string;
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
          : 'border-slate-200/80 bg-slate-50/70 dark:border-slate-800 dark:bg-slate-800/40'
      }`}
    >
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={expanded}
        title={buttonTitle}
        className={`flex w-full items-center justify-between gap-2 px-3 py-2 text-left transition ${
          expanded ? 'rounded-t-xl' : 'rounded-xl'
        } ${highlighted ? styles.hover : 'hover:bg-slate-100/70 dark:hover:bg-slate-800/60'}`}
      >
        <div className="flex items-center gap-1.5">
          {icon}
          <span
            className={`text-[11px] font-semibold tracking-wider uppercase ${
              highlighted ? styles.title : 'text-slate-600 dark:text-slate-300'
            }`}
          >
            {label}
          </span>
        </div>
        <div className="flex items-center gap-1.5 text-slate-400">
          <span className="text-[10px]">{hint}</span>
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
  defaultExpanded = false,
}: {
  alerts: WeatherAlert[];
  defaultExpanded?: boolean;
}) {
  const [isOpen, setIsOpen] = useState(defaultExpanded);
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
      <div className="space-y-1.5 px-3 pb-3">
        {alerts.map((al) => {
          const expanded = expandedAlertId === al.id;
          return (
            <div
              key={al.id}
              className="rounded-lg border border-rose-200/80 bg-white/80 p-2.5 dark:border-rose-500/30 dark:bg-rose-950/45"
            >
              <button
                type="button"
                onClick={() => setExpandedAlertId(expanded ? null : al.id)}
                aria-expanded={expanded}
                className="flex w-full items-center justify-between gap-2 text-left"
              >
                <div className="flex min-w-0 items-center gap-1.5">
                  <AlertTriangle
                    size={13}
                    className="shrink-0 text-rose-600 dark:text-rose-400"
                  />
                  <span className="text-xs font-semibold text-rose-800 dark:text-rose-200">
                    {al.event}
                  </span>
                </div>
                <span className="shrink-0 text-rose-500/80 dark:text-rose-300/80">
                  {expanded ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                </span>
              </button>
              {al.areaDesc && (
                <p className="mt-1 text-[11px] text-rose-700/90 dark:text-rose-300/90">
                  {al.areaDesc}
                </p>
              )}
              {expanded && (
                <div className="mt-2 space-y-1 border-t border-rose-200/70 pt-2 text-[11px] text-rose-900/90 dark:border-rose-800/50 dark:text-rose-100/90">
                  <p className="whitespace-pre-line">{al.description.slice(0, 600)}</p>
                  {al.instruction && (
                    <p className="font-medium text-rose-950 dark:text-rose-200">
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
  const [isCompareOpen, setIsCompareOpen] = useState(compareCodes.length > 0);

  const activeDetail = detail?.code === meta.code ? detail : null;
  const stateAlerts = activeDetail?.alerts.length ? activeDetail.alerts : alerts;
  const baseCurrent = activeDetail?.current ?? snapshot.current;
  const activeSlice = resolveStateSlice(snapshot, timelineIndex, useTimeline);
  const daily = activeDetail?.daily ?? [];

  const matchedHourlyIdx = useMemo(() => {
    const hourly = activeDetail?.hourly;
    if (!hourly?.length) return null;
    if (!useTimeline) return null;
    if (mode === 'historical') {
      const denom = Math.max(1, (timelineTotal || snapshot.timeline.length) - 1);
      return Math.min(hourly.length - 1, Math.max(0, Math.round((timelineIndex / denom) * (hourly.length - 1))));
    }
    const tl = snapshot.timeline;
    let stride = 1;
    if (tl.length >= 2) {
      const diffH = Math.round((Date.parse(tl[1]!.time) - Date.parse(tl[0]!.time)) / 3_600_000);
      if (Number.isFinite(diffH) && diffH > 0) stride = Math.min(6, diffH);
    }
    return Math.min(hourly.length - 1, Math.max(0, timelineIndex * stride));
  }, [activeDetail?.hourly, useTimeline, mode, timelineIndex, timelineTotal, snapshot.timeline]);

  const matchedHour =
    matchedHourlyIdx !== null && activeDetail?.hourly ? activeDetail.hourly[matchedHourlyIdx] : null;
  const useStateSliceFallback =
    useTimeline &&
    !matchedHour &&
    (!selectedCity || selectedCity.toLowerCase() === snapshot.city.toLowerCase());

  const current = matchedHour
    ? {
        ...baseCurrent,
        temperatureF: matchedHour.temperatureF,
        apparentTemperatureF: matchedHour.apparentTemperatureF,
        humidity: matchedHour.humidity,
        dewPointF: matchedHour.dewPointF,
        precipitationMm: matchedHour.precipitationMm,
        precipitationProb: matchedHour.precipitationProb ?? baseCurrent.precipitationProb,
        windSpeedMph: matchedHour.windSpeedMph,
        windGustMph: matchedHour.windGustMph ?? baseCurrent.windGustMph,
        windDirectionDeg: matchedHour.windDirectionDeg,
        pressureHpa: matchedHour.pressureHpa ?? baseCurrent.pressureHpa,
        cloudCoverPct: matchedHour.cloudCoverPct ?? baseCurrent.cloudCoverPct,
        weatherCode: matchedHour.weatherCode,
        uvIndex: matchedHour.uvIndex ?? baseCurrent.uvIndex,
      }
    : useStateSliceFallback
      ? {
          ...baseCurrent,
          temperatureF: activeSlice.temperatureF,
          apparentTemperatureF: activeSlice.apparentTemperatureF,
          humidity: activeSlice.humidity,
          precipitationMm: activeSlice.precipitationMm,
          precipitationProb: activeSlice.precipitationProb ?? baseCurrent.precipitationProb,
          windSpeedMph: activeSlice.windSpeedMph,
          windDirectionDeg: activeSlice.windDirectionDeg,
          weatherCode: activeSlice.weatherCode,
        }
      : baseCurrent;

  const wmo = getWmoInfo(current.weatherCode);
  const heroPhenomenon = classifySnapshotPhenomenon(current, current, stateAlerts, metric);
  const aqiInfo = aqiCategory(current.usAqi);
  const isComparing = compareCodes.includes(meta.code);
  const isTop10Open = detailedStateMode;
  const top10Ref = useRef<HTMLDivElement | null>(null);
  const prevTop10OpenRef = useRef(isTop10Open);

  useEffect(() => {
    if (!prevTop10OpenRef.current && isTop10Open) {
      top10Ref.current?.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' });
    }
    prevTop10OpenRef.current = isTop10Open;
  }, [isTop10Open]);

  const handleToggleTop10 = () => {
    onToggleDetailedStateMode?.();
  };

  const totalPrecipMm = useMemo(() => {
    if (daily.length > 0) {
      if (mode === 'live') return Math.max(0, daily[0]!.precipitationSumMm);
      return Number(
        daily.reduce((sum, d) => sum + Math.max(0, d.precipitationSumMm), 0).toFixed(2),
      );
    }
    return Math.max(0, baseCurrent.precipitationTotalMm ?? activeSlice.precipitationTotalMm);
  }, [daily, mode, baseCurrent.precipitationTotalMm, activeSlice.precipitationTotalMm]);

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
          sub: peakRate >= 0.05 ? `@ ${formatHourShort(peakProbTime)} • ${formatPrecipRate(peakRate, unit)}` : `@ ${formatHourShort(peakProbTime)}`,
        };
      }
      if (peakRate >= 0.05) {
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
    if (peakRate >= 0.05) {
      return {
        primary: formatPrecipRate(peakRate, unit),
        sub: `${peakTime.slice(5, 10)} ${formatHourShort(peakTime)}`,
      };
    }
    return { primary: 'Dry', sub: 'No measurable rain' };
  }, [activeDetail?.hourly, mode, matchedHourlyIdx, unit, baseCurrent.precipitationProbMax]);

  const activeProbLabel = formatPrecipProb(current.precipitationProb);
  const isWetHighlight =
    current.precipitationMm >= 0.05 ||
    (current.precipitationProb ?? 0) >= 25 ||
    totalPrecipMm >= 0.05;

  const precipPhaseLabel = (() => {
    switch (heroPhenomenon.phenomenon) {
      case 'thunderstorm':
      case 'hail':
      case 'cyclone':
        return 'Storm';
      case 'freezing-rain':
        return 'Freezing Rain';
      case 'snow':
      case 'blizzard':
        return 'Snow';
      case 'rain':
        return 'Rain';
      case 'drizzle':
        return 'Drizzle';
      default:
        if ((current.precipitationProb ?? 0) >= 30) return 'Likely';
        if (totalPrecipMm >= 0.05) return mode === 'historical' ? 'Wet Window' : 'Wet Today';
        return 'Dry';
    }
  })();

  const heroPrecipCallout = (() => {
    if (current.precipitationMm >= 0.05) {
      return activeProbLabel
        ? `${formatPrecipRate(current.precipitationMm, unit)} • ${activeProbLabel}`
        : formatPrecipRate(current.precipitationMm, unit);
    }
    if ((current.precipitationProb ?? 0) >= 20 && activeProbLabel) {
      return `${activeProbLabel} chance`;
    }
    if (totalPrecipMm >= 0.05) {
      return `${mode === 'historical' ? 'Window' : 'Today'} ${formatPrecip(totalPrecipMm, unit)}`;
    }
    return null;
  })();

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
    <aside className="no-print fixed top-28 right-3 bottom-4 z-30 flex w-[calc(100vw-1.5rem)] flex-col overflow-hidden rounded-2xl border border-slate-200/80 bg-white/95 shadow-2xl backdrop-blur-lg sm:w-[min(26.25rem,calc(100vw-1.5rem))] md:top-20 dark:border-slate-700/70 dark:bg-slate-900/95">
      <div className="border-b border-slate-100 px-4 py-2.5 dark:border-slate-800">
        <div className="flex items-start justify-between gap-2">
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1">
            <h2 className="text-base font-semibold text-slate-900 dark:text-white">{meta.name}</h2>
            <span className="shrink-0 rounded-md bg-slate-100 px-1.5 py-0.5 text-[11px] font-semibold text-slate-600 dark:bg-slate-800 dark:text-slate-300">
              {meta.code}
            </span>
            <span className="shrink-0 text-[11px] text-slate-400">{meta.region}</span>
          </div>

          <div className="-mt-0.5 -mr-1 flex shrink-0 items-center gap-1">
            <button
              type="button"
              onClick={onPrintState}
              title="Print state weather report"
              className="flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-slate-200 px-2.5 py-1 text-[11px] font-medium text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
            >
              <Printer size={12} />
              <span>Print</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close state details"
              className="shrink-0 rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200"
            >
              <X size={15} />
            </button>
          </div>
        </div>

        <div className="mt-1.5 flex flex-wrap items-center gap-x-2.5 gap-y-1">
          <div className="relative inline-flex max-w-full shrink-0 items-center">
            <select
              aria-label="Select city"
              value={activeCityValue}
              onChange={(e) => onSelectCity(e.target.value)}
              className="max-w-full appearance-none rounded-lg border border-slate-200 bg-slate-50 py-1 pr-6 pl-2 text-xs font-medium text-slate-800 transition hover:border-slate-300 focus:border-sky-500 focus:outline-none dark:border-slate-700 dark:bg-slate-800/90 dark:text-slate-100 dark:hover:border-slate-600"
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
            <ChevronDown
              size={12}
              className="pointer-events-none absolute right-2 text-slate-400 dark:text-slate-400"
            />
          </div>

          {activeDetail && (
            <span className="text-[11px] leading-snug text-slate-500 dark:text-slate-400">
              Elev {activeDetail.elevationM}m • {activeDetail.timezone}
            </span>
          )}
        </div>
      </div>

      <div className="flex-1 space-y-2.5 overflow-y-auto px-4 py-2.5">
        <div className="relative overflow-hidden rounded-xl border border-slate-200/75 px-3 py-2.5 dark:border-slate-800/80">
          <DrawerWeatherBackdrop phenomenon={heroPhenomenon.phenomenon} />
          <div className="relative z-10 flex items-center justify-between">
            <div className="flex items-center gap-2.5">
              <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-white/80 shadow-xs backdrop-blur-xs dark:bg-slate-900/75">
                <WeatherIcon
                  code={current.weatherCode}
                  phenomenon={heroPhenomenon.phenomenon}
                  size={25}
                  animated
                />
              </div>
              <div>
                <div className="flex items-baseline gap-2">
                  <span className="tabular-nums text-2xl font-bold tracking-tight text-slate-900 sm:text-[28px] dark:text-white">
                    {formatTemp(current.temperatureF, unit, true)}
                  </span>
                  <span className="text-xs text-slate-500 dark:text-slate-400">
                    Feels {formatTemp(current.apparentTemperatureF, unit)}
                  </span>
                </div>
                <div className="flex items-center gap-1.5 text-xs font-medium text-slate-600 dark:text-slate-300">
                  <span>{wmo.label}</span>
                  {heroPhenomenon.phenomenon !== 'clear' &&
                    heroPhenomenon.phenomenon !== 'partly-cloudy' &&
                    heroPhenomenon.phenomenon !== 'cloudy' &&
                    heroPhenomenon.label !== wmo.label && (
                      <span className="rounded-md bg-white/75 px-1.5 py-0.5 text-[10px] font-semibold text-slate-700 dark:bg-slate-800/80 dark:text-slate-200">
                        {heroPhenomenon.label}
                      </span>
                    )}
                </div>
              </div>
            </div>

            <div className="text-right tabular-nums text-xs">
              <div className="font-semibold text-slate-800 dark:text-slate-200">
                H {formatTemp(current.tempHighF, unit)} / L {formatTemp(current.tempLowF, unit)}
              </div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400">
                {mode === 'historical' ? 'Window Range' : 'Today'}
              </div>
              {heroPrecipCallout && (
                <div className="mt-1 inline-flex items-center gap-1 rounded-md bg-blue-500/12 px-1.5 py-0.5 text-[10px] font-semibold text-blue-700 dark:bg-sky-400/15 dark:text-sky-300">
                  <CloudRain size={10} className="shrink-0" />
                  <span>{heroPrecipCallout}</span>
                </div>
              )}
            </div>
          </div>
        </div>

        {mode === 'live' && stateAlerts.length > 0 && (
          <AlertsSection key={meta.code} alerts={stateAlerts} />
        )}

        {isLoading && !activeDetail ? (
          <div className="h-28 animate-pulse rounded-xl bg-slate-100 dark:bg-slate-800/70" />
        ) : activeDetail?.hourly?.length ? (
          <HourlyChart
            hourly={activeDetail.hourly}
            unit={unit}
            activeIndex={matchedHourlyIdx}
            emphasizePrecip={metric === 'precipitation'}
          />
        ) : null}

        {daily.length > 0 && (
          <div className="rounded-xl border border-slate-200/80 bg-slate-50/70 px-3 py-2 dark:border-slate-800 dark:bg-slate-800/40">
            <div className="mb-1.5 flex items-center justify-between text-[11px] font-semibold tracking-wider text-slate-400 uppercase">
              <span>{mode === 'historical' ? 'Daily Archive Summary' : '7-Day Forecast'}</span>
              <span className="text-[10px] font-medium text-blue-600/80 normal-case dark:text-sky-400/80">
                {mode === 'historical' ? 'Daily precip' : 'Chance / total'}
              </span>
            </div>
            <div className="grid grid-cols-[max-content_16px_minmax(44px,auto)_minmax(26px,auto)_1fr_minmax(26px,auto)] items-center gap-x-2 gap-y-1 text-xs">
              {daily.map((d) => {
                const leftPct = ((d.tempMinF - weekMin) / weekSpan) * 100;
                const widthPct = Math.max(8, ((d.tempMaxF - d.tempMinF) / weekSpan) * 100);
                const dayLabel = new Date(`${d.date}T12:00:00Z`).toLocaleDateString('en-US', {
                  weekday: 'short',
                  month: 'short',
                  day: 'numeric',
                  timeZone: 'UTC',
                });
                const dayProb = formatPrecipProb(d.precipitationProbMax);
                const hasDayPrecip = d.precipitationSumMm >= 0.05;
                const hasDayProb = d.precipitationProbMax !== null && d.precipitationProbMax >= 10;

                return (
                  <Fragment key={d.date}>
                    <span className="whitespace-nowrap text-[11px] font-medium text-slate-600 dark:text-slate-300">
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
                      className={`text-right tabular-nums text-[10px] leading-tight ${
                        hasDayPrecip || hasDayProb
                          ? 'font-semibold text-blue-600 dark:text-sky-400'
                          : 'text-slate-300 dark:text-slate-600'
                      }`}
                    >
                      {mode === 'live' ? (
                        hasDayProb && hasDayPrecip ? (
                          <span className="inline-flex items-baseline gap-1">
                            <span>{dayProb}</span>
                            <span className="text-[9px] font-medium text-blue-500/80 dark:text-sky-300/75">
                              {formatPrecipCompact(d.precipitationSumMm, unit)}
                            </span>
                          </span>
                        ) : hasDayProb ? (
                          dayProb
                        ) : hasDayPrecip ? (
                          formatPrecipCompact(d.precipitationSumMm, unit)
                        ) : (
                          '—'
                        )
                      ) : hasDayPrecip ? (
                        formatPrecipCompact(d.precipitationSumMm, unit)
                      ) : (
                        '—'
                      )}
                    </span>
                    <span className="text-right tabular-nums text-[11px] text-slate-400">
                      {formatTemp(d.tempMinF, unit)}
                    </span>
                    <div className="relative h-1.5 rounded-full bg-slate-200 dark:bg-slate-700">
                      <div
                        className="absolute top-0 h-1.5 rounded-full bg-gradient-to-r from-sky-400 via-amber-400 to-orange-500"
                        style={{ left: `${leftPct}%`, width: `${widthPct}%` }}
                      />
                    </div>
                    <span className="text-right tabular-nums text-[11px] font-semibold text-slate-800 dark:text-slate-100">
                      {formatTemp(d.tempMaxF, unit)}
                    </span>
                  </Fragment>
                );
              })}
            </div>
          </div>
        )}

        <div className="grid grid-cols-2 gap-1.5">
          <div
            className={`col-span-2 rounded-xl border px-3 py-2 transition-colors ${
              isWetHighlight
                ? 'border-sky-200/90 bg-sky-50/55 dark:border-sky-500/30 dark:bg-sky-950/25'
                : 'border-slate-200/80 dark:border-slate-800'
            }`}
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-[11px] font-medium text-slate-500 dark:text-slate-400">
                <CloudRain
                  size={12}
                  className={isWetHighlight ? 'text-blue-500 dark:text-sky-400' : 'text-slate-400'}
                />
                <span>Precipitation</span>
                <span
                  className={`rounded-md px-1.5 py-0.5 text-[10px] font-semibold ${
                    isWetHighlight
                      ? 'bg-blue-500/12 text-blue-700 dark:bg-sky-400/15 dark:text-sky-300'
                      : 'bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400'
                  }`}
                >
                  {precipPhaseLabel}
                </span>
              </div>
              {activeProbLabel && (
                <span className="tabular-nums text-[11px] font-semibold text-blue-600 dark:text-sky-400">
                  {activeProbLabel} chance
                </span>
              )}
            </div>

            <div className="mt-1.5 grid grid-cols-3 gap-2 tabular-nums">
              <div>
                <div className="text-[10px] text-slate-400">Current Rate</div>
                <div className="text-[13px] font-semibold text-slate-900 dark:text-white">
                  {formatPrecipRate(current.precipitationMm, unit)}
                </div>
              </div>
              <div>
                <div className="text-[10px] text-slate-400">
                  {mode === 'historical' ? 'Window Total' : 'Today Total'}
                </div>
                <div className="text-[13px] font-semibold text-slate-900 dark:text-white">
                  {formatPrecip(totalPrecipMm, unit)}
                </div>
              </div>
              <div>
                <div className="text-[10px] text-slate-400">
                  {mode === 'historical' ? 'Peak Rate' : '24h Outlook'}
                </div>
                <div className="truncate text-[13px] font-semibold text-slate-900 dark:text-white">
                  {precipOutlook.primary}
                </div>
                <div className="truncate text-[10px] text-slate-400">{precipOutlook.sub}</div>
              </div>
            </div>
          </div>

          <div className="rounded-xl border border-slate-200/80 px-2.5 py-1.5 dark:border-slate-800">
            <div className="flex items-center gap-1.5 text-[11px] text-slate-400">
              <Wind size={12} />
              <span>Wind</span>
            </div>
            <div className="mt-0.5 flex items-center gap-1.5 tabular-nums text-[13px] font-semibold">
              <ArrowUpRight
                size={13}
                style={{ transform: `rotate(${(current.windDirectionDeg + 180) % 360}deg)` }}
                className="text-sky-500"
              />
              <span>
                {formatWind(current.windSpeedMph, unit)} {degToCompass(current.windDirectionDeg)}
              </span>
            </div>
            <div className="text-[11px] text-slate-400 tabular-nums">
              {current.windGustMph !== null
                ? `Gusts ${formatWind(current.windGustMph, unit)}`
                : 'Steady flow'}
            </div>
          </div>

          <div className="rounded-xl border border-slate-200/80 px-2.5 py-1.5 dark:border-slate-800">
            <div className="flex items-center gap-1.5 text-[11px] text-slate-400">
              <Droplets size={12} />
              <span>Humidity</span>
            </div>
            <div className="mt-0.5 tabular-nums text-[13px] font-semibold">
              {Math.round(current.humidity)}%
            </div>
            <div className="text-[11px] text-slate-400 tabular-nums">
              Dew pt {formatTemp(current.dewPointF, unit, true)}
            </div>
          </div>

          <div className="rounded-xl border border-slate-200/80 px-2.5 py-1.5 dark:border-slate-800">
            <div className="flex items-center gap-1.5 text-[11px] text-slate-400">
              <Gauge size={12} />
              <span>Pressure & Clouds</span>
            </div>
            <div className="mt-0.5 tabular-nums text-[13px] font-semibold">
              {current.pressureHpa !== null ? `${Math.round(current.pressureHpa)} hPa` : '—'}
            </div>
            <div className="text-[11px] text-slate-400 tabular-nums">
              {current.cloudCoverPct !== null
                ? `Cloud cover ${Math.round(current.cloudCoverPct)}%`
                : 'Surface pressure'}
            </div>
          </div>

          <div className="rounded-xl border border-slate-200/80 px-2.5 py-1.5 dark:border-slate-800">
            <div className="text-[11px] text-slate-400">AQI & UV</div>
            <div className="mt-0.5 flex items-center gap-1.5 text-[13px] font-semibold tabular-nums">
              <span>{current.usAqi !== null ? `${Math.round(current.usAqi)} AQI` : 'N/A'}</span>
              {current.usAqi !== null && (
                <span
                  className="rounded px-1.5 py-0.5 text-[10px] font-semibold text-white"
                  style={{ backgroundColor: aqiInfo.color }}
                >
                  {aqiInfo.label}
                </span>
              )}
            </div>
            <div className="text-[11px] text-slate-400 tabular-nums">
              UV {current.uvIndex !== null ? `${current.uvIndex.toFixed(1)} (${uvCategory(current.uvIndex)})` : 'N/A'}
            </div>
          </div>
        </div>

        {(current.sunrise || current.sunset) && (
          <div className="flex items-center justify-between rounded-xl border border-slate-200/80 px-3 py-1.5 text-xs dark:border-slate-800">
            <div className="flex items-center gap-1.5 text-slate-600 dark:text-slate-300">
              <Sunrise size={13} className="text-amber-500" />
              <span>Sunrise</span>
              <span className="tabular-nums font-semibold">{formatSunTime(current.sunrise)}</span>
            </div>
            <div className="flex items-center gap-1.5 text-slate-600 dark:text-slate-300">
              <Sunset size={13} className="text-orange-500" />
              <span>Sunset</span>
              <span className="tabular-nums font-semibold">{formatSunTime(current.sunset)}</span>
            </div>
          </div>
        )}

        <CollapsibleSection
          sectionRef={top10Ref}
          accent="emerald"
          highlighted={isTop10Open}
          expanded={isTop10Open}
          onToggle={handleToggleTop10}
          buttonTitle={
            isTop10Open
              ? 'Collapse top 10 populated cities (D)'
              : 'Load top 10 populated cities (D)'
          }
          icon={
            <MapPinned
              size={13}
              className={
                isTop10Open
                  ? 'text-emerald-600 dark:text-emerald-400'
                  : 'text-slate-500 dark:text-slate-400'
              }
            />
          }
          label="Top 10 Populated Cities"
          hint={
            isTop10Open
              ? citiesLoading
                ? 'Fetching...'
                : 'Click city for chart'
              : 'Show cities (D)'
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
                  const slice = resolveStateSlice(c, timelineIndex, useTimeline);
                  const active = c.name.toLowerCase() === selectedCity.toLowerCase();
                  const rawMetric = extractMetricValue(metric, slice, c.current, precipView);
                  const isPrecipMetric = metric === 'precipitation';
                  const isCityWet = isPrecipMetric
                    ? rawMetric !== null && rawMetric >= (precipView === 'chance' ? 15 : 0.05)
                    : slice.precipitationMm >= 0.05;
                  const metricDisplay = isPrecipMetric
                    ? precipView === 'chance'
                      ? formatMetricMapValue(metric, rawMetric, unit, precipView)
                      : formatPrecipCompact(rawMetric ?? 0, unit)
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
                            : slice.precipitationMm >= 0.05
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
                  : 'text-slate-500 dark:text-slate-400'
              }
            />
          }
          label={`Compare States (${compareCodes.length}/3)`}
          hint={
            isCompareOpen
              ? compareCodes.length > 0
                ? 'Click state to jump'
                : 'Pin up to 3 states'
              : compareCodes.length > 0
                ? `${compareCodes.length} pinned`
                : 'Up to 3 states'
          }
        >
          <div className="space-y-1.5 px-3 pb-3">
            {compareCodes.map((c) => {
              const s = allStates[c];
              if (!s) return null;
              const slice = resolveStateSlice(s, timelineIndex, useTimeline);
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
                    {(metric === 'precipitation' || slice.precipitationMm >= 0.05) && (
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
