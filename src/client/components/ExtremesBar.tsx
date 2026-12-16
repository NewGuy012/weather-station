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
  }, [states, timelineIndex, useTimeline, referenceTimestamp]);

  if (!summary) return null;

  const precipItem = (() => {
    const useChance = metric === 'precipitation' && precipView === 'chance' && mode === 'live';
    const useTotal = metric === 'precipitation' && precipView === 'total';
    const chanceVal = summary.wettestChance.slice.precipitationProb ?? 0;

    if (useChance && chanceVal > 0) {
      const code = summary.wettestChance.snap.code;
      const city = summary.wettestChance.snap.city;
      const val = `${Math.round(chanceVal)}%`;
      return {
        label: 'Precip',
        code,
        city,
        value: val,
        title: `Inspect ${code} — ${city} (Peak precip chance: ${val})`,
        valueClass: 'text-blue-600 dark:text-blue-400',
        interactive: true,
      };
    }

    const makeTotalItem = (drySuffix?: string) => {
      const code = summary.wettestTotal.snap.code;
      const city = summary.wettestTotal.snap.city;
      const mm = summary.wettestTotal.slice.precipitationTotalMm;
      const period = mode === 'historical' ? 'Window total' : 'Today total';
      return {
        label: 'Wet',
        code,
        city,
        value: formatPrecipCompact(mm, unit),
        title: `Inspect ${code} — ${city} (${period}: ${formatPrecip(mm, unit)}${drySuffix ?? ''})`,
        valueClass: 'text-blue-600 dark:text-blue-400',
        interactive: true,
      };
    };

    if (useTotal && summary.wettestTotal.slice.precipitationTotalMm >= TRACE_PRECIP_MM) {
      return makeTotalItem();
    }

    if (summary.wettestRate.slice.precipitationMm >= TRACE_PRECIP_MM) {
      const code = summary.wettestRate.snap.code;
      const city = summary.wettestRate.snap.city;
      const mm = summary.wettestRate.slice.precipitationMm;
      const countNote =
        summary.wetStateCount > 0
          ? ` • ${summary.wetStateCount} ${summary.wetStateCount === 1 ? 'state' : 'states'} with precip`
          : '';
      return {
        label: 'Wet',
        code,
        city,
        value: formatPrecipCompact(mm, unit),
        title: `Inspect ${code} — ${city} (Wettest: ${formatPrecipRate(mm, unit)}${countNote})`,
        valueClass: 'text-blue-600 dark:text-blue-400',
        interactive: true,
      };
    }

    if (summary.wettestTotal.slice.precipitationTotalMm >= TRACE_PRECIP_MM) {
      return makeTotalItem(' • Dry at current hour');
    }

    return {
      label: 'Precip',
      code: '',
      city: '',
      value: 'Dry',
      title: 'No measurable precipitation nationwide',
      valueClass: 'text-slate-400 dark:text-slate-500',
      interactive: false,
    };
  })();

  const showAnomalyExtremes =
    metric === 'temperatureAnomaly' &&
    summary.highestAnomaly !== null &&
    summary.lowestAnomaly !== null;

  const items = [
    showAnomalyExtremes
      ? {
          key: 'above-normal',
          label: 'Above',
          code: summary.highestAnomaly!.snap.code,
          city: summary.highestAnomaly!.snap.city,
          value: formatTempDelta(summary.highestAnomaly!.slice.tempAnomalyF!, unit),
          title: `Inspect ${summary.highestAnomaly!.snap.code} — ${summary.highestAnomaly!.snap.city} (Warmest vs normal: ${formatTempDelta(summary.highestAnomaly!.slice.tempAnomalyF!, unit, true)})`,
          icon: <Flame size={12} className="shrink-0 text-orange-500" />,
          valueClass: 'text-orange-600 dark:text-orange-400',
          interactive: true,
        }
      : {
          key: 'warm',
          label: 'Warm',
          code: summary.warmest.snap.code,
          city: summary.warmest.snap.city,
          value: formatTemp(summary.warmest.slice.temperatureF, unit),
          title: `Inspect ${summary.warmest.snap.code} — ${summary.warmest.snap.city} (Warmest: ${formatTemp(summary.warmest.slice.temperatureF, unit, true)})`,
          icon: <Flame size={12} className="shrink-0 text-orange-500" />,
          valueClass: 'text-orange-600 dark:text-orange-400',
          interactive: true,
        },
    showAnomalyExtremes
      ? {
          key: 'below-normal',
          label: 'Below',
          code: summary.lowestAnomaly!.snap.code,
          city: summary.lowestAnomaly!.snap.city,
          value: formatTempDelta(summary.lowestAnomaly!.slice.tempAnomalyF!, unit),
          title: `Inspect ${summary.lowestAnomaly!.snap.code} — ${summary.lowestAnomaly!.snap.city} (Coldest vs normal: ${formatTempDelta(summary.lowestAnomaly!.slice.tempAnomalyF!, unit, true)})`,
          icon: <Snowflake size={12} className="shrink-0 text-sky-500" />,
          valueClass: 'text-sky-600 dark:text-sky-400',
          interactive: true,
        }
      : {
          key: 'cold',
          label: 'Cold',
          code: summary.coldest.snap.code,
          city: summary.coldest.snap.city,
          value: formatTemp(summary.coldest.slice.temperatureF, unit),
          title: `Inspect ${summary.coldest.snap.code} — ${summary.coldest.snap.city} (Coldest: ${formatTemp(summary.coldest.slice.temperatureF, unit, true)})`,
          icon: <Snowflake size={12} className="shrink-0 text-sky-500" />,
          valueClass: 'text-sky-600 dark:text-sky-400',
          interactive: true,
        },
    {
      key: 'wind',
      label: 'Wind',
      code: summary.windiest.snap.code,
      city: summary.windiest.snap.city,
      value: formatWind(summary.windiest.slice.windSpeedMph, unit),
      title: `Inspect ${summary.windiest.snap.code} — ${summary.windiest.snap.city} (Windiest: ${formatWind(summary.windiest.slice.windSpeedMph, unit)})`,
      icon: <Wind size={12} className="shrink-0 text-teal-500" />,
      valueClass: 'text-teal-600 dark:text-teal-400',
      interactive: true,
    },
    {
      key: 'precip',
      label: precipItem.label,
      code: precipItem.code,
      city: precipItem.city,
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

  return (
    <div
      aria-label="National weather extremes"
      className={`no-print pointer-events-auto fixed left-3 z-20 flex flex-col gap-0.5 rounded-2xl border border-slate-200/80 bg-white/85 p-1.5 text-[11px] shadow-sm backdrop-blur-md sm:min-w-52 md:top-20 dark:border-slate-700/60 dark:bg-slate-900/85 ${
        offsetForFilterBanner ? 'top-44' : 'top-28'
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
            <span className="flex min-w-0 items-center gap-1.5 tabular-nums">
              {item.code && (
                <span className="inline-flex min-w-0 items-baseline gap-1">
                  <span className="shrink-0 font-semibold text-slate-900 dark:text-white">
                    {item.code}
                  </span>
                  {item.city && (
                    <span className="hidden max-w-[7.5rem] truncate font-normal text-slate-500 sm:inline dark:text-slate-400">
                      · {item.city}
                    </span>
                  )}
                </span>
              )}
              <span className={`shrink-0 font-medium ${item.valueClass}`}>{item.value}</span>
            </span>
          </>
        );

        return item.interactive ? (
          <button
            key={item.key}
            type="button"
            onClick={() => onSelectState(item.code)}
            title={item.title}
            className="flex w-full items-center justify-between gap-2.5 rounded-xl px-2 py-1 text-left whitespace-nowrap transition hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            {content}
          </button>
        ) : (
          <span
            key={item.key}
            title={item.title}
            className="flex w-full items-center justify-between gap-2.5 px-2 py-1 whitespace-nowrap"
          >
            {content}
          </span>
        );
      })}
    </div>
  );
}
