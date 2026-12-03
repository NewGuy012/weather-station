import { AlertTriangle, CloudRain, Droplets, Wind } from './Icons';
import type { MetricLayer, StateWeatherSnapshot, TempUnit, WeatherAlert } from '../../shared/types';
import {
  TRACE_PRECIP_MM,
  degToCompass,
  formatPrecip,
  formatPrecipProb,
  formatPrecipRate,
  formatTemp,
  formatTempDelta,
  formatWind,
} from '../../shared/units';
import { type WeatherPhenomenon, classifySnapshotPhenomenon } from '../../shared/weatherPhenomena';
import { getWmoInfo } from '../../shared/wmoCodes';
import type { ResolvedStateSlice } from '../utils/scales';
import { WeatherIcon } from './WeatherIcon';

interface HoverTooltipProps {
  snapshot: StateWeatherSnapshot;
  slice: ResolvedStateSlice;
  unit: TempUnit;
  metric?: MetricLayer;
  x: number;
  y: number;
  alerts?: WeatherAlert[];
  highlightedAlert?: { event: string; severity: string } | null;
  phenomenon?: WeatherPhenomenon;
}

export function HoverTooltip({
  snapshot,
  slice,
  unit,
  metric = 'temperature',
  x,
  y,
  alerts = [],
  highlightedAlert = null,
  phenomenon,
}: HoverTooltipProps) {
  const wmo = getWmoInfo(slice.weatherCode);
  const resolvedPhenom =
    phenomenon ?? classifySnapshotPhenomenon(slice, snapshot.current, alerts).phenomenon;
  const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
  const vh = typeof window !== 'undefined' ? window.innerHeight : 800;

  const left = x > vw - 276 ? x - 252 : x + 16;
  const top = y > vh - 210 ? y - 176 : y + 16;

  const probLabel = formatPrecipProb(slice.precipitationProb);
  const hasActivePrecip = slice.precipitationMm >= TRACE_PRECIP_MM;
  const hasElevatedProb = (slice.precipitationProb ?? 0) >= 20;
  const hasTotalPrecip = slice.precipitationTotalMm >= TRACE_PRECIP_MM;
  const precipHighlighted = hasActivePrecip || hasElevatedProb;

  const precipText = hasActivePrecip
    ? probLabel
      ? `${formatPrecipRate(slice.precipitationMm, unit)} • ${probLabel}`
      : formatPrecipRate(slice.precipitationMm, unit)
    : probLabel && (slice.precipitationProb ?? 0) > 0
      ? `${probLabel} chance`
      : formatPrecip(0, unit);

  return (
    <div
      className="pointer-events-none fixed z-40 w-60 rounded-xl border border-slate-200/80 bg-white/95 p-3 shadow-lg backdrop-blur-md dark:border-slate-700/70 dark:bg-slate-900/95"
      style={{ left, top }}
    >
      <div className="flex items-start justify-between gap-2">
        <div>
          <div className="flex items-center gap-1.5">
            <span className="text-xs font-semibold tracking-wide text-slate-900 dark:text-slate-100">
              {snapshot.name}
            </span>
            <span className="rounded bg-slate-100 px-1 py-0.5 text-[10px] font-medium text-slate-500 dark:bg-slate-800 dark:text-slate-400">
              {snapshot.code}
            </span>
          </div>
          <p className="text-[11px] text-slate-500 dark:text-slate-400">
            {snapshot.city} (primary city sample)
          </p>
        </div>
        <div className="flex items-center gap-1.5">
          <WeatherIcon code={slice.weatherCode} phenomenon={resolvedPhenom} size={20} animated />
          <span className="tabular-nums text-lg font-semibold text-slate-900 dark:text-white">
            {formatTemp(slice.temperatureF, unit)}
          </span>
        </div>
      </div>

      <div className="mt-2 flex items-center justify-between border-t border-slate-100 pt-2 text-[11px] text-slate-600 dark:border-slate-800 dark:text-slate-300">
        <span>{wmo.shortLabel}</span>
        <span className="tabular-nums text-slate-500 dark:text-slate-400">
          Feels {formatTemp(slice.apparentTemperatureF, unit)}
        </span>
      </div>

      {slice.tempAnomalyF !== null &&
        (metric === 'temperatureAnomaly' || Math.abs(slice.tempAnomalyF) >= 3) && (
          <div
            className={`mt-1.5 flex items-center justify-between rounded-md px-2 py-0.5 text-[10px] font-medium ${
              slice.tempAnomalyF >= 3
                ? 'bg-rose-500/10 text-rose-700 dark:text-rose-300'
                : slice.tempAnomalyF <= -3
                  ? 'bg-sky-500/10 text-sky-700 dark:text-sky-300'
                  : 'bg-slate-500/10 text-slate-600 dark:text-slate-300'
            }`}
          >
            <span>Vs 1991–2020 normal</span>
            <span className="tabular-nums font-semibold">
              {formatTempDelta(slice.tempAnomalyF, unit, true)}
            </span>
          </div>
        )}

      <div className="mt-1.5 flex items-center justify-between gap-2 text-[10px] text-slate-500 dark:text-slate-400">
        <div className="flex items-center gap-1">
          <Wind size={11} />
          <span className="tabular-nums">
            {formatWind(slice.windSpeedMph, unit, false)} {degToCompass(slice.windDirectionDeg)}
          </span>
        </div>
        <div className="flex items-center gap-1">
          <Droplets size={11} />
          <span className="tabular-nums">{Math.round(slice.humidity)}%</span>
        </div>
        <div
          className={`flex items-center gap-1 tabular-nums ${
            precipHighlighted
              ? 'font-semibold text-blue-600 dark:text-blue-400'
              : 'text-slate-500 dark:text-slate-400'
          }`}
        >
          <CloudRain size={11} className="shrink-0" />
          <span>{precipText}</span>
        </div>
      </div>

      {hasTotalPrecip && (
        <div className="mt-1.5 flex items-center justify-between rounded-md bg-blue-500/10 px-2 py-0.5 text-[10px] font-medium text-blue-700 dark:text-blue-300">
          <span>Accumulation</span>
          <span className="tabular-nums font-semibold">
            {formatPrecip(slice.precipitationTotalMm, unit)}
          </span>
        </div>
      )}

      {(highlightedAlert || alerts.length > 0) && (
        <div className="mt-2 flex items-center gap-1 rounded-md bg-rose-500/10 px-2 py-1 text-[10px] font-medium text-rose-600 dark:text-rose-400">
          <AlertTriangle size={11} className="shrink-0" />
          <span className="truncate">{highlightedAlert?.event ?? alerts[0]?.event}</span>
        </div>
      )}

      <div className="mt-1.5 text-[10px] text-slate-400 dark:text-slate-500">
        {highlightedAlert ? 'Click alert polygon to inspect' : 'Click state for forecast & details'}
      </div>
    </div>
  );
}
