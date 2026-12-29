import { CloudRain, Flame, Snowflake, Wind } from './Icons';
import { useMemo } from 'react';
import type {
  MetricLayer,
  PrecipView,
  StateWeatherSnapshot,
  TempUnit,
  WeatherMode,
} from '../../shared/types';
import {
  TRACE_PRECIP_MM,
  formatPrecip,
  formatPrecipCompact,
  formatPrecipRate,
  formatTemp,
  formatTempDelta,
  formatWind,
} from '../../shared/units';
import { resolveStateSlice } from '../utils/scales';

interface ExtremesBarProps {
  states: Record<string, StateWeatherSnapshot>;
  unit: TempUnit;
  timelineIndex: number;
  useTimeline: boolean;
  referenceTimestamp?: string;
  onSelectState: (code: string) => void;
  mode?: WeatherMode;
  metric?: MetricLayer;
  precipView?: PrecipView;
  offsetForFilterBanner?: boolean;
}

export function ExtremesBar({
  states,
  unit,
  timelineIndex,
  useTimeline,
  referenceTimestamp,
  onSelectState,
  mode = 'live',
  metric = 'temperature',
  precipView = 'rate',
  offsetForFilterBanner = false,
}: ExtremesBarProps) {
  const summary = useMemo(() => {
    const entries = Object.values(states).map((snap) => ({
      snap,
      slice: resolveStateSlice(snap, timelineIndex, useTimeline, {
        stateCode: snap.code,
        timestamp: referenceTimestamp,
        includeAnomaly: metric === 'temperatureAnomaly',
      }),
    }));
    if (entries.length === 0) return null;

    let warmest = entries[0]!;
    let coldest = entries[0]!;
    let windiest = entries[0]!;
    let wettestRate = entries[0]!;
    let wettestTotal = entries[0]!;
    let wettestChance = entries[0]!;
    let highestAnomaly: (typeof entries)[number] | null = null;
    let lowestAnomaly: (typeof entries)[number] | null = null;
    let wetStateCount = 0;

    for (const item of entries) {
      if (item.slice.temperatureF > warmest.slice.temperatureF) warmest = item;
      if (item.slice.temperatureF < coldest.slice.temperatureF) coldest = item;
      if (item.slice.windSpeedMph > windiest.slice.windSpeedMph) windiest = item;
      if (item.slice.precipitationMm > wettestRate.slice.precipitationMm) wettestRate = item;
      if (item.slice.precipitationTotalMm > wettestTotal.slice.precipitationTotalMm) {
        wettestTotal = item;
      }
      if ((item.slice.precipitationProb ?? -1) > (wettestChance.slice.precipitationProb ?? -1)) {
        wettestChance = item;
      }
      if (item.slice.tempAnomalyF !== null) {
        if (
          !highestAnomaly ||
          item.slice.tempAnomalyF > (highestAnomaly.slice.tempAnomalyF ?? -Infinity)
        ) {
          highestAnomaly = item;
        }
        if (
          !lowestAnomaly ||
          item.slice.tempAnomalyF < (lowestAnomaly.slice.tempAnomalyF ?? Infinity)
        ) {
          lowestAnomaly = item;
        }
      }
      if (item.slice.precipitationMm >= TRACE_PRECIP_MM) wetStateCount++;
    }
    return {
      warmest,
      coldest,
      windiest,
      wettestRate,
      wettestTotal,
      wettestChance,
      highestAnomaly,
      lowestAnomaly,
      wetStateCount,
    };
  }, [states, timelineIndex, useTimeline, referenceTimestamp, metric]);

  const items = useMemo(() => {
    if (!summary) return [];
    const useChance = metric === 'precipitation' && precipView === 'chance' && mode === 'live';
    const useTotal = metric === 'precipitation' && precipView === 'total';
    const chanceVal = summary.wettestChance.slice.precipitationProb ?? 0;

    const makeTotalItem = (drySuffix?: string) => {
      const code = summary.wettestTotal.snap.code;
      const mm = summary.wettestTotal.slice.precipitationTotalMm;
      const period = mode === 'historical' ? 'Window total' : 'Today total';
      return {
        label: 'Wet',
        code,
        value: formatPrecipCompact(mm, unit),
        title: `Inspect ${code} (${period}: ${formatPrecip(mm, unit)}${drySuffix ?? ''})`,
        valueClass: 'text-blue-600 dark:text-blue-400',
        interactive: true,
      };
    };

    const precipItem =
      useChance && chanceVal > 0
        ? {
            label: 'Precip',
            code: summary.wettestChance.snap.code,
            value: `${Math.round(chanceVal)}%`,
            title: `Inspect ${summary.wettestChance.snap.code} (Peak precip chance: ${Math.round(chanceVal)}%)`,
            valueClass: 'text-blue-600 dark:text-blue-400',
            interactive: true,
          }
        : useTotal && summary.wettestTotal.slice.precipitationTotalMm >= TRACE_PRECIP_MM
          ? makeTotalItem()
          : summary.wettestRate.slice.precipitationMm >= TRACE_PRECIP_MM
            ? {
                label: 'Wet',
                code: summary.wettestRate.snap.code,
                value: formatPrecipCompact(summary.wettestRate.slice.precipitationMm, unit),
                title: `Inspect ${summary.wettestRate.snap.code} (Wettest: ${formatPrecipRate(summary.wettestRate.slice.precipitationMm, unit)}${
                  summary.wetStateCount > 0
                    ? ` • ${summary.wetStateCount} ${summary.wetStateCount === 1 ? 'state' : 'states'} with precip`
                    : ''
                })`,
                valueClass: 'text-blue-600 dark:text-blue-400',
                interactive: true,
              }
            : summary.wettestTotal.slice.precipitationTotalMm >= TRACE_PRECIP_MM
              ? makeTotalItem(' • Dry at current hour')
              : {
                  label: 'Precip',
                  code: '',
                  value: 'Dry',
                  title: 'No measurable precipitation nationwide',
                  valueClass: 'text-slate-400 dark:text-slate-500',
                  interactive: false,
                };

    const showAnomaly =
      metric === 'temperatureAnomaly' &&
      summary.highestAnomaly !== null &&
      summary.lowestAnomaly !== null;
    const warmTarget = showAnomaly ? summary.highestAnomaly! : summary.warmest;
    const coldTarget = showAnomaly ? summary.lowestAnomaly! : summary.coldest;
    const makeTempItem = (
      entry: typeof warmTarget,
      key: string,
      label: string,
      desc: string,
      icon: React.ReactNode,
      valueClass: string,
    ) => ({
      key,
      label,
      code: entry.snap.code,
      value: showAnomaly
        ? formatTempDelta(entry.slice.tempAnomalyF!, unit)
        : formatTemp(entry.slice.temperatureF, unit),
      title: `Inspect ${entry.snap.code} (${desc}: ${
        showAnomaly
          ? formatTempDelta(entry.slice.tempAnomalyF!, unit, true)
          : formatTemp(entry.slice.temperatureF, unit, true)
      })`,
      icon,
      valueClass,
      interactive: true,
    });

    return [
      makeTempItem(
        warmTarget,
        showAnomaly ? 'above-normal' : 'warm',
        showAnomaly ? 'Above' : 'Warm',
        showAnomaly ? 'Warmest vs normal' : 'Warmest',
        <Flame size={12} className="shrink-0 text-orange-500" />,
        'text-orange-600 dark:text-orange-400',
      ),
      makeTempItem(
        coldTarget,
        showAnomaly ? 'below-normal' : 'cold',
        showAnomaly ? 'Below' : 'Cold',
        showAnomaly ? 'Coldest vs normal' : 'Coldest',
        <Snowflake size={12} className="shrink-0 text-sky-500" />,
        'text-sky-600 dark:text-sky-400',
      ),
      {
        key: 'wind',
        label: 'Wind',
        code: summary.windiest.snap.code,
        value: formatWind(summary.windiest.slice.windSpeedMph, unit),
        title: `Inspect ${summary.windiest.snap.code} (Windiest: ${formatWind(summary.windiest.slice.windSpeedMph, unit)})`,
        icon: <Wind size={12} className="shrink-0 text-teal-500" />,
        valueClass: 'text-teal-600 dark:text-teal-400',
        interactive: true,
      },
      {
        key: 'precip',
        label: precipItem.label,
        code: precipItem.code,
        value: precipItem.value,
        title: precipItem.title,
        icon: (
          <CloudRain
            size={12}
            className={`shrink-0 ${precipItem.interactive ? 'text-blue-500' : 'text-slate-400'}`}
          />
        ),
        valueClass: precipItem.valueClass,
        interactive: precipItem.interactive,
      },
    ];
  }, [summary, metric, precipView, mode, unit]);

  if (!summary) return null;

  return (
    <div
      role="region"
      aria-label="National weather extremes"
      className={`ws-glass print:hidden pointer-events-auto fixed left-3 z-20 flex flex-col gap-0.5 p-1.5 text-[11px] sm:min-w-44 max-[1279px]:[@media(max-height:720px)]:hidden xl:[@media(max-height:640px)]:hidden ${
        offsetForFilterBanner ? 'top-44 md:top-20' : 'top-[var(--top-bar-offset)]'
      }`}
    >
      <div className="mb-0.5 border-b border-slate-200/70 px-2 pt-0.5 pb-1 text-center text-[10px] font-semibold tracking-wider text-slate-500 uppercase dark:border-slate-700/60 dark:text-slate-400">
        State Extremes
      </div>
      {items.map((item) => {
        const content = (
          <>
            <span className="flex items-center gap-1.5">
              {item.icon}
              <span className="hidden text-slate-500 sm:inline dark:text-slate-400">
                {item.label}
              </span>
            </span>
            <span className="flex items-center gap-1.5 tabular-nums">
              {item.code && (
                <span className="w-5 shrink-0 font-semibold text-slate-900 dark:text-white">
                  {item.code}
                </span>
              )}
              <span className={`font-medium ${item.valueClass}`}>{item.value}</span>
            </span>
          </>
        );

        return item.interactive ? (
          <button
            key={item.key}
            type="button"
            onClick={() => onSelectState(item.code)}
            title={item.title}
            className="grid w-full grid-cols-[auto_1fr] items-center gap-2 rounded-xl px-2 py-1 text-left whitespace-nowrap transition hover:bg-slate-100 sm:grid-cols-[4.25rem_1fr] dark:hover:bg-slate-800"
          >
            {content}
          </button>
        ) : (
          <span
            key={item.key}
            title={item.title}
            className="grid w-full grid-cols-[auto_1fr] items-center gap-2 px-2 py-1 whitespace-nowrap sm:grid-cols-[4.25rem_1fr]"
          >
            {content}
          </span>
        );
      })}
    </div>
  );
}
