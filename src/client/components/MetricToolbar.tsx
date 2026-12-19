import { AlertTriangle, Check, ChevronDown, CloudRain, Radar, Thermometer, Wind } from './Icons';
import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import type {
  ColormapId,
  MetricLayer,
  PrecipView,
  TempUnit,
  WeatherAlert,
  WeatherMode,
} from '../../shared/types';
import { getUniqueSortedAlerts } from '../utils/alerts';
import {
  METRIC_LIST,
  getMetricDisplayLabel,
  getMetricUnitLabel,
  resolveMetricStops,
  stopsToCssGradient,
} from '../utils/scales';
import { useDismiss } from '../utils/useDismiss';
import { AlertsFeedPopover } from './AlertsFeedPopover';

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
  alertsUnavailable?: boolean;
  alertsByState?: Record<string, WeatherAlert[]>;
  onSelectAlert?: (alert: WeatherAlert) => void;
  tempFilterActive?: boolean;
  onToggleTempFilter?: () => void;
  tempFilterCount?: number;
  tempFilterOpen?: boolean;
  onToggleTempFilterEditor?: () => void;
  onOpenPrimaryCities?: () => void;
}

type LayerAccent = 'sky' | 'teal' | 'indigo' | 'rose';

const LAYER_ACCENT_STYLES: Record<
  LayerAccent,
  { row: string; icon: string; track: string; badge?: string }
> = {
  sky: {
    row: 'bg-sky-50/85 text-sky-900 ring-1 ring-sky-200/90 dark:bg-sky-500/15 dark:text-sky-200 dark:ring-sky-400/30',
    icon: 'text-sky-600 dark:text-sky-400',
    track: 'bg-sky-500',
  },
  teal: {
    row: 'bg-teal-50/85 text-teal-900 ring-1 ring-teal-200/90 dark:bg-teal-500/15 dark:text-teal-200 dark:ring-teal-400/30',
    icon: 'text-teal-600 dark:text-teal-400',
    track: 'bg-teal-500',
  },
  indigo: {
    row: 'bg-indigo-50/85 text-indigo-900 ring-1 ring-indigo-200/90 dark:bg-indigo-500/15 dark:text-indigo-200 dark:ring-indigo-400/30',
    icon: 'text-indigo-600 dark:text-indigo-400',
    track: 'bg-indigo-500',
  },
  rose: {
    row: 'bg-rose-50/85 text-rose-900 ring-1 ring-rose-200/90 dark:bg-rose-500/15 dark:text-rose-200 dark:ring-rose-400/30',
    icon: 'text-rose-600 dark:text-rose-400',
    track: 'bg-rose-500',
    badge: 'bg-rose-500/15 text-rose-700 dark:bg-rose-500/25 dark:text-rose-200',
  },
};

const PRECIP_VIEW_OPTIONS: ReadonlyArray<{ id: PrecipView; label: string; liveOnly?: boolean }> = [
  { id: 'rate', label: 'Rate' },
  { id: 'total', label: 'Total' },
  { id: 'chance', label: 'Chance', liveOnly: true },
];

function TogglePill({ active, trackClass }: { active: boolean; trackClass: string }) {
  return (
    <span
      aria-hidden="true"
      className={`inline-flex h-3.5 w-6 shrink-0 items-center rounded-full p-0.5 transition-colors ${
        active ? trackClass : 'bg-slate-300/85 dark:bg-slate-700'
      }`}
    >
      <span
        className={`h-2.5 w-2.5 rounded-full bg-white shadow-xs transition-transform ${
          active ? 'translate-x-2.5' : 'translate-x-0'
        }`}
      />
    </span>
  );
}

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
  alertsUnavailable = false,
  alertsByState,
  onSelectAlert,
  tempFilterActive = false,
  onToggleTempFilter,
  tempFilterCount = 0,
  tempFilterOpen = false,
  onToggleTempFilterEditor,
  onOpenPrimaryCities,
}: MetricToolbarProps) {
  const [metricMenuOpen, setMetricMenuOpen] = useState(false);
  const [alertsMenuOpen, setAlertsMenuOpen] = useState(false);
  const metricCardRef = useRef<HTMLDivElement | null>(null);

  useDismiss(
    metricMenuOpen || alertsMenuOpen,
    () => {
      setMetricMenuOpen(false);
      setAlertsMenuOpen(false);
    },
    metricCardRef,
  );

  const uniqueAlerts = useMemo(
    () => (mode === 'live' && !alertsUnavailable ? getUniqueSortedAlerts(alertsByState) : []),
    [mode, alertsUnavailable, alertsByState],
  );
  const resolvedAlertsCount = uniqueAlerts.length > 0 ? uniqueAlerts.length : alertsCount;
  const hasAlertsFeed =
    mode === 'live' && !alertsUnavailable && uniqueAlerts.length > 0 && Boolean(onSelectAlert);

  useEffect(() => {
    if (!hasAlertsFeed && alertsMenuOpen) setAlertsMenuOpen(false);
  }, [hasAlertsFeed, alertsMenuOpen]);

  const activeStops = useMemo(
    () => resolveMetricStops(metric, colormap, reverseColormap, unit, precipView),
    [metric, colormap, reverseColormap, unit, precipView],
  );
  const gradient = stopsToCssGradient(activeStops);
  const metricLabel = getMetricDisplayLabel(metric, precipView, mode);
  const unitLabel = getMetricUnitLabel(metric, unit, precipView);
  const visiblePrecipOptions = PRECIP_VIEW_OPTIONS.filter(
    (opt) => !opt.liveOnly || mode === 'live',
  );

  const overlayButtons: Array<{
    key: string;
    label: string;
    active: boolean;
    onClick: () => void;
    accent: LayerAccent;
    renderIcon: (iconClass: string) => ReactNode;
    title?: string;
    accessory?: ReactNode;
    splitAction?: ReactNode;
  }> = [
    ...(onToggleWeatherFx
      ? [
          {
            key: 'fx',
            label: 'Weather FX',
            active: showWeatherFx,
            onClick: onToggleWeatherFx,
            title: 'Toggle animated Weather FX on map (A)',
            accent: 'indigo' as const,
            renderIcon: (iconClass: string) => <CloudRain size={14} className={iconClass} />,
            accessory:
              showWeatherFx && fxShowcase ? (
                <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-amber-400" />
              ) : undefined,
          },
        ]
      : []),
    ...(mode === 'live'
      ? [
          {
            key: 'alerts',
            label: 'Alerts',
            active: showAlertPolygons,
            onClick: onToggleAlertPolygons,
            title: hasAlertsFeed ? 'Toggle NWS alert polygons on map' : undefined,
            accent: 'rose' as const,
            renderIcon: (iconClass: string) => <AlertTriangle size={14} className={iconClass} />,
            splitAction: hasAlertsFeed ? (
              <button
                type="button"
                onClick={() => {
                  setMetricMenuOpen(false);
                  setAlertsMenuOpen((v) => !v);
                }}
                aria-expanded={alertsMenuOpen}
                aria-haspopup="dialog"
                aria-label={`Browse ${resolvedAlertsCount} active alerts`}
                title="Browse active NWS alerts"
                className={`shrink-0 cursor-pointer rounded-md px-1.5 py-0.5 tabular-nums text-[10px] font-semibold transition ${
                  alertsMenuOpen
                    ? 'bg-rose-600 text-white dark:bg-rose-500 dark:text-slate-950'
                    : showAlertPolygons
                      ? `${LAYER_ACCENT_STYLES.rose.badge} hover:ring-1 hover:ring-rose-400/60`
                      : 'bg-slate-200/70 text-slate-600 hover:bg-slate-300/70 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700'
                }`}
              >
                {resolvedAlertsCount}
              </button>
            ) : undefined,
            accessory: hasAlertsFeed ? undefined : alertsUnavailable ? (
              <span
                title="NWS active weather alerts temporarily unavailable"
                className="rounded-md bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-amber-700 dark:bg-amber-500/20 dark:text-amber-300"
              >
                N/A
              </span>
            ) : (
              <span
                className={`rounded-md px-1.5 py-0.5 tabular-nums text-[10px] font-semibold ${
                  showAlertPolygons
                    ? LAYER_ACCENT_STYLES.rose.badge
                    : 'bg-slate-200/70 text-slate-600 dark:bg-slate-800 dark:text-slate-400'
                }`}
              >
                {resolvedAlertsCount}
              </span>
            ),
          },
        ]
      : []),
    ...(onToggleTempFilter
      ? [
          {
            key: 'temp-conditions',
            label: 'Temp. Conditions',
            active: tempFilterActive,
            onClick: onToggleTempFilter,
            title: tempFilterActive
              ? 'Clear temperature conditions filter and show all 50 states'
              : 'Filter US map by temperature conditions',
            accent: 'sky' as const,
            renderIcon: (iconClass: string) => <Thermometer size={14} className={iconClass} />,
            splitAction:
              tempFilterActive && onToggleTempFilterEditor ? (
                <button
                  type="button"
                  onClick={() => {
                    setMetricMenuOpen(false);
                    setAlertsMenuOpen(false);
                    onToggleTempFilterEditor();
                  }}
                  aria-expanded={tempFilterOpen}
                  aria-haspopup="dialog"
                  aria-label={`Edit temperature conditions (${tempFilterCount} matched)`}
                  title="Edit active temperature conditions"
                  className={`shrink-0 cursor-pointer rounded-md px-1.5 py-0.5 tabular-nums text-[10px] font-semibold transition ${
                    tempFilterOpen
                      ? 'bg-sky-600 text-white dark:bg-sky-500 dark:text-slate-950'
                      : 'bg-sky-500/15 text-sky-700 hover:ring-1 hover:ring-sky-400/60 dark:bg-sky-500/25 dark:text-sky-200'
                  }`}
                >
                  {tempFilterCount}
                </button>
              ) : undefined,
          },
        ]
      : []),
    {
      key: 'radar',
      label: 'Doppler Radar',
      active: showRadar,
      onClick: onToggleRadar,
      accent: 'sky',
      renderIcon: (iconClass) => (
        <Radar
          size={14}
          className={`${iconClass} ${showRadar ? 'motion-safe:animate-spin' : ''}`}
          style={{ animationDuration: '4s' }}
        />
      ),
    },
    {
      key: 'wind',
      label: 'Wind Flow',
      active: showWind,
      onClick: onToggleWind,
      accent: 'teal',
      renderIcon: (iconClass) => <Wind size={14} className={iconClass} />,
    },
  ];

  return (
    <div className="print:hidden pointer-events-none fixed bottom-24 left-3 z-20 flex w-[244px] flex-col items-start xl:bottom-3">
      <div
        ref={metricCardRef}
        aria-label="Map layers"
        className="pointer-events-auto relative flex w-full flex-col rounded-2xl border border-slate-200/80 bg-white/85 p-2 shadow-sm backdrop-blur-md dark:border-slate-700/60 dark:bg-slate-900/85"
      >
        <div className="mb-1.5 border-b border-slate-200/70 px-2.5 pt-0.5 pb-1 text-center text-[10px] font-semibold tracking-wider text-slate-500 uppercase dark:border-slate-700/60 dark:text-slate-400">
          Map Layers
        </div>

        <div className="mb-1 px-2.5 text-[9.5px] font-semibold tracking-wider text-slate-400 uppercase dark:text-slate-500">
          Overlays
        </div>

        <div className="flex flex-col gap-1">
          {overlayButtons.map((btn) => {
            const styles = LAYER_ACCENT_STYLES[btn.accent];
            const iconClass = `shrink-0 transition-colors ${
              btn.active ? styles.icon : 'text-slate-400 dark:text-slate-400'
            }`;
            const rowTone = btn.active
              ? styles.row
              : 'text-slate-600 hover:bg-slate-100/85 dark:text-slate-300 dark:hover:bg-slate-800/75';

            if (btn.splitAction) {
              return (
                <div
                  key={btn.key}
                  className={`flex w-full items-center gap-1 rounded-xl text-xs font-medium transition ${rowTone}`}
                >
                  <button
                    type="button"
                    onClick={btn.onClick}
                    aria-pressed={btn.active}
                    title={btn.title}
                    className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-l-xl py-1.5 pl-2.5 text-left"
                  >
                    {btn.renderIcon(iconClass)}
                    <span className="truncate">{btn.label}</span>
                  </button>
                  {btn.splitAction}
                  <button
                    type="button"
                    tabIndex={-1}
                    aria-hidden="true"
                    onClick={btn.onClick}
                    className="flex shrink-0 cursor-pointer items-center rounded-r-xl py-1.5 pr-2.5 pl-0.5"
                  >
                    <TogglePill active={btn.active} trackClass={styles.track} />
                  </button>
                </div>
              );
            }

            return (
              <button
                key={btn.key}
                type="button"
                onClick={btn.onClick}
                aria-pressed={btn.active}
                title={btn.title}
                className={`flex w-full items-center justify-between gap-2 rounded-xl px-2.5 py-1.5 text-xs font-medium transition ${rowTone}`}
              >
                <span className="flex min-w-0 items-center gap-2">
                  {btn.renderIcon(iconClass)}
                  <span className="truncate">{btn.label}</span>
                </span>
                <span className="flex shrink-0 items-center gap-1.5">
                  {btn.accessory}
                  <TogglePill active={btn.active} trackClass={styles.track} />
                </span>
              </button>
            );
          })}
        </div>

        {alertsMenuOpen && hasAlertsFeed && onSelectAlert && (
          <AlertsFeedPopover
            alerts={uniqueAlerts}
            onSelectAlert={(al) => {
              setAlertsMenuOpen(false);
              onSelectAlert(al);
            }}
            onClose={() => setAlertsMenuOpen(false)}
          />
        )}

        <div className="my-2 border-t border-slate-200/70 dark:border-slate-700/60" />

        <div className="mb-1 px-2.5 text-[9.5px] font-semibold tracking-wider text-slate-400 uppercase dark:text-slate-500">
          Base Fill
        </div>

        <div className="flex flex-col gap-2">
          {metricMenuOpen && (
            <div
              role="listbox"
              aria-label="Choose map weather metric"
              className="absolute bottom-full left-0 z-40 mb-2 w-60 max-h-[calc(100vh-8rem)] overflow-y-auto rounded-2xl border border-slate-200/90 bg-white/95 p-2 shadow-xl backdrop-blur-lg sm:bottom-0 sm:left-full sm:mb-0 sm:ml-2 dark:border-slate-700/80 dark:bg-slate-900/95"
            >
              <div className="mb-1.5 flex items-center justify-between px-1">
                <span className="text-[10px] font-semibold tracking-wider text-slate-400 uppercase">
                  Base Fill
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
            onClick={() => {
              setAlertsMenuOpen(false);
              setMetricMenuOpen((v) => !v);
            }}
            aria-expanded={metricMenuOpen}
            aria-haspopup="listbox"
            aria-label={`Map metric layer: ${metricLabel} (${unitLabel})`}
            title="Choose weather map layer (P for Precipitation)"
            className="flex w-full items-center justify-between gap-2 rounded-xl bg-slate-100/80 px-2.5 py-1.5 text-left text-xs font-medium text-slate-900 ring-1 ring-slate-200/80 transition hover:bg-slate-100 dark:bg-slate-800/75 dark:text-slate-100 dark:ring-slate-700/70 dark:hover:bg-slate-800"
          >
            <span className="flex min-w-0 items-center gap-2">
              <span
                aria-hidden="true"
                className="h-3.5 w-3.5 shrink-0 rounded-full ring-1 ring-black/15 dark:ring-white/20"
                style={{ background: gradient }}
              />
              <span className="truncate">{metricLabel}</span>
            </span>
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
            <div className="flex items-center rounded-xl bg-slate-100/80 p-0.5 ring-1 ring-slate-200/70 dark:bg-slate-800/70 dark:ring-slate-700/60">
              {visiblePrecipOptions.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => onPrecipViewChange(opt.id)}
                  aria-pressed={precipView === opt.id}
                  className={`flex-1 rounded-lg px-1.5 py-0.5 text-[10px] font-semibold transition ${
                    precipView === opt.id
                      ? 'bg-sky-50 text-sky-900 ring-1 ring-sky-200/90 dark:bg-sky-500/20 dark:text-sky-200 dark:ring-sky-400/35'
                      : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-200'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          )}

          <div className="px-2.5 pb-0.5">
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
            <button
              type="button"
              onClick={onOpenPrimaryCities}
              disabled={!onOpenPrimaryCities}
              title="View all 50 states' primary sampling cities"
              className={`mt-1.5 flex w-full items-center justify-between gap-1 text-left text-[10px] text-slate-400 transition dark:text-slate-500 ${
                onOpenPrimaryCities
                  ? 'cursor-pointer hover:text-sky-600 dark:hover:text-sky-400'
                  : 'cursor-default'
              }`}
            >
              <span className="truncate">Uses each state&apos;s primary city</span>
              {onOpenPrimaryCities && (
                <span className="shrink-0 font-medium underline decoration-dotted underline-offset-2">
                  All 50
                </span>
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
