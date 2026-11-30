import { AlertTriangle, Check, ChevronDown, CloudRain, Radar, Wind } from './Icons';
import { useMemo, useRef, useState } from 'react';
import type {
  ColormapId,
  MetricLayer,
  PrecipView,
  TempUnit,
  WeatherMode,
} from '../../shared/types';
import {
  METRIC_LIST,
  getMetricDisplayLabel,
  getMetricUnitLabel,
  resolveMetricStops,
  stopsToCssGradient,
} from '../utils/scales';
import { useDismiss } from '../utils/useDismiss';

interface MetricToolbarProps {
  metric: MetricLayer;
  onMetricChange: (m: MetricLayer) => void;
  precipView?: PrecipView;
  onPrecipViewChange?: (view: PrecipView) => void;
  colormap?: ColormapId;
  reverseColormap?: boolean;
  onCycleColormap?: () => void;
  unit: TempUnit;
  mode: WeatherMode;
  showRadar: boolean;
  onToggleRadar: () => void;
  showWind: boolean;
  onToggleWind: () => void;
  showWeatherFx?: boolean;
  onToggleWeatherFx?: () => void;
  fxShowcase?: boolean;
  showAlertPolygons: boolean;
  onToggleAlertPolygons: () => void;
  alertsCount: number;
}

const PRECIP_VIEW_OPTIONS: ReadonlyArray<{ id: PrecipView; label: string; liveOnly?: boolean }> = [
  { id: 'rate', label: 'Rate' },
  { id: 'total', label: 'Total' },
  { id: 'chance', label: 'Chance', liveOnly: true },
];

export function MetricToolbar({
  metric,
  onMetricChange,
  precipView = 'rate',
  onPrecipViewChange,
  colormap = 'default',
  reverseColormap = false,
  onCycleColormap,
  unit,
  mode,
  showRadar,
  onToggleRadar,
  showWind,
  onToggleWind,
  showWeatherFx = false,
  onToggleWeatherFx,
  fxShowcase = false,
  showAlertPolygons,
  onToggleAlertPolygons,
  alertsCount,
}: MetricToolbarProps) {
  const [metricMenuOpen, setMetricMenuOpen] = useState(false);
  const metricCardRef = useRef<HTMLDivElement | null>(null);

  useDismiss(metricMenuOpen, () => setMetricMenuOpen(false), metricCardRef);

  const activeStops = useMemo(
    () => resolveMetricStops(metric, colormap, reverseColormap, unit, precipView),
    [metric, colormap, reverseColormap, unit, precipView],
  );
  const gradient = stopsToCssGradient(activeStops);
  const metricLabel = getMetricDisplayLabel(metric, precipView, mode);
  const unitLabel = getMetricUnitLabel(metric, unit, precipView);
  const visiblePrecipOptions = PRECIP_VIEW_OPTIONS.filter((opt) => !opt.liveOnly || mode === 'live');

  return (
    <div className="no-print pointer-events-none fixed bottom-24 left-3 z-20 flex w-[220px] flex-col items-start gap-1.5 xl:bottom-3">
      <div className="pointer-events-auto flex w-44 flex-col gap-1 rounded-2xl border border-slate-200/80 bg-white/85 p-1.5 shadow-sm backdrop-blur-md dark:border-slate-700/60 dark:bg-slate-900/85">
        <button
          type="button"
          onClick={onToggleRadar}
          aria-pressed={showRadar}
          className={`flex w-full items-center gap-2 rounded-xl px-2.5 py-1.5 text-xs font-medium transition ${
            showRadar
              ? 'bg-sky-600 text-white shadow-xs dark:bg-sky-500 dark:text-slate-950'
              : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'
          }`}
        >
          <Radar
            size={14}
            className={showRadar ? 'shrink-0 animate-spin' : 'shrink-0'}
            style={{ animationDuration: '4s' }}
          />
          <span>Doppler Radar</span>
        </button>

        <button
          type="button"
          onClick={onToggleWind}
          aria-pressed={showWind}
          className={`flex w-full items-center gap-2 rounded-xl px-2.5 py-1.5 text-xs font-medium transition ${
            showWind
              ? 'bg-teal-600 text-white shadow-xs dark:bg-teal-500 dark:text-slate-950'
              : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'
          }`}
        >
          <Wind size={14} className="shrink-0" />
          <span>Wind Flow</span>
        </button>

        {onToggleWeatherFx && (
          <button
            type="button"
            onClick={onToggleWeatherFx}
            aria-pressed={showWeatherFx}
            title="Toggle animated Weather FX on map (A)"
            className={`flex w-full items-center gap-2 rounded-xl px-2.5 py-1.5 text-xs font-medium transition ${
              showWeatherFx
                ? 'bg-indigo-600 text-white shadow-xs dark:bg-indigo-500 dark:text-slate-950'
                : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'
            }`}
          >
            <CloudRain size={14} className="shrink-0" />
            <span>Weather FX</span>
            {showWeatherFx && fxShowcase && (
              <span
                aria-hidden="true"
                className="ml-auto h-1.5 w-1.5 rounded-full bg-amber-300 dark:bg-slate-950"
              />
            )}
          </button>
        )}

        {mode === 'live' && (
          <button
            type="button"
            onClick={onToggleAlertPolygons}
            aria-pressed={showAlertPolygons}
            className={`flex w-full items-center gap-2 rounded-xl px-2.5 py-1.5 text-xs font-medium transition ${
              showAlertPolygons
                ? 'bg-rose-600 text-white shadow-xs'
                : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'
            }`}
          >
            <AlertTriangle size={14} className="shrink-0" />
            <span>Alerts</span>
            <span
              className={`ml-auto rounded-md px-1.5 py-0.5 tabular-nums text-[10px] font-semibold ${
                showAlertPolygons
                  ? 'bg-white/20 text-white'
                  : 'bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400'
              }`}
            >
              {alertsCount}
            </span>
          </button>
        )}
      </div>

      <div
        ref={metricCardRef}
        className="pointer-events-auto relative flex w-full flex-col gap-2 rounded-2xl border border-slate-200/80 bg-white/85 p-2 shadow-sm backdrop-blur-md dark:border-slate-700/60 dark:bg-slate-900/85"
      >
        {metricMenuOpen && (
          <div
            role="listbox"
            aria-label="Choose map weather metric"
            className="absolute bottom-full left-0 z-40 mb-2 w-60 max-h-[calc(100vh-8rem)] overflow-y-auto rounded-2xl border border-slate-200/90 bg-white/95 p-2 shadow-xl backdrop-blur-lg sm:bottom-0 sm:left-full sm:mb-0 sm:ml-2 dark:border-slate-700/80 dark:bg-slate-900/95"
          >
            <div className="mb-1.5 flex items-center justify-between px-1">
              <span className="text-[10px] font-semibold tracking-wider text-slate-400 uppercase">
                Map Layer
              </span>
              <span className="text-[10px] text-slate-400">
                <kbd className="rounded bg-slate-100 px-1 py-0.5 text-[9px] font-semibold dark:bg-slate-800">
                  P
                </kbd>{' '}
                Precip
              </span>
            </div>

            <div className="space-y-0.5">
              {METRIC_LIST.map((m) => {
                const selected = m.id === metric;
                const itemPrecipView: PrecipView = m.id === 'precipitation' ? precipView : 'rate';
                const previewStops = resolveMetricStops(
                  m.id,
                  colormap,
                  reverseColormap,
                  unit,
                  itemPrecipView,
                );
                const previewGradient = stopsToCssGradient(previewStops);
                return (
                  <button
                    key={m.id}
                    type="button"
                    role="option"
                    aria-selected={selected}
                    onClick={() => {
                      onMetricChange(m.id);
                      setMetricMenuOpen(false);
                    }}
                    className={`flex w-full items-center gap-2.5 rounded-xl px-2 py-1.5 text-left transition ${
                      selected
                        ? 'bg-sky-50 text-sky-900 ring-1 ring-sky-200 dark:bg-sky-500/15 dark:text-sky-200 dark:ring-sky-500/30'
                        : 'hover:bg-slate-100/80 dark:hover:bg-slate-800/70'
                    }`}
                  >
                    <span
                      className="h-2.5 w-9 shrink-0 rounded-full ring-1 ring-black/10 dark:ring-white/10"
                      style={{ background: previewGradient }}
                    />
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-xs leading-tight font-semibold text-slate-900 dark:text-white">
                        {m.label}
                      </div>
                      <div className="text-[10px] text-slate-500 dark:text-slate-400">
                        {getMetricUnitLabel(m.id, unit, itemPrecipView)}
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

        <button
          type="button"
          onClick={() => setMetricMenuOpen((v) => !v)}
          aria-expanded={metricMenuOpen}
          aria-haspopup="listbox"
          aria-label={`Map metric layer: ${metricLabel} (${unitLabel})`}
          title="Choose weather map layer (P for Precipitation)"
          className="flex w-full items-center justify-between gap-2 rounded-xl bg-slate-100/85 px-2.5 py-1.5 text-left text-xs font-semibold text-slate-900 transition hover:bg-slate-200/75 dark:bg-slate-800/85 dark:text-white dark:hover:bg-slate-700/80"
        >
          <span className="truncate">{metricLabel}</span>
          <span className="flex shrink-0 items-center gap-1.5">
            <span className="text-[10px] font-medium text-slate-500 dark:text-slate-400">
              {unitLabel}
            </span>
            <ChevronDown
              size={13}
              className={`text-slate-400 transition-transform ${metricMenuOpen ? 'rotate-180' : ''}`}
            />
          </span>
        </button>

        {metric === 'precipitation' && onPrecipViewChange && (
          <div className="flex items-center gap-1">
            <div className="flex flex-1 items-center rounded-lg bg-slate-100/90 p-0.5 dark:bg-slate-800/90">
              {visiblePrecipOptions.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => onPrecipViewChange(opt.id)}
                  aria-pressed={precipView === opt.id}
                  className={`flex-1 rounded-md px-1.5 py-0.5 text-[10px] font-semibold transition ${
                    precipView === opt.id
                      ? 'bg-blue-600 text-white shadow-xs dark:bg-sky-500 dark:text-slate-950'
                      : 'text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
            {!showRadar && (
              <button
                type="button"
                onClick={onToggleRadar}
                title="Overlay live/archive Doppler Radar"
                className="flex shrink-0 items-center gap-1 rounded-lg border border-sky-200 bg-sky-50 px-1.5 py-1 text-[10px] font-semibold text-sky-700 transition hover:bg-sky-100 dark:border-sky-500/30 dark:bg-sky-500/15 dark:text-sky-300 dark:hover:bg-sky-500/25"
              >
                <Radar size={11} />
                <span>Radar</span>
              </button>
            )}
          </div>
        )}

        <div className="px-0.5">
          <button
            type="button"
            onClick={onCycleColormap}
            disabled={!onCycleColormap}
            aria-label="Cycle map colormap"
            title="Click or press C to cycle colormap • Open Settings for all options"
            className="block h-2 w-full cursor-pointer rounded-full ring-1 ring-black/5 transition hover:ring-sky-500/60 disabled:cursor-default dark:ring-white/10"
            style={{ background: gradient }}
          />
          <div className="mt-1 flex justify-between text-[9px] text-slate-400 tabular-nums">
            <span>{activeStops[0]?.label}</span>
            <span>{activeStops[Math.floor(activeStops.length / 2)]?.label}</span>
            <span>{activeStops[activeStops.length - 1]?.label}</span>
          </div>
        </div>
      </div>
    </div>
  );
}
