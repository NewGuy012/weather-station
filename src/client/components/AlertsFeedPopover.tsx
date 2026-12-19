import { AlertTriangle, X } from './Icons';
import { useMemo, useState } from 'react';
import type { WeatherAlert } from '../../shared/types';
import {
  ALERT_SEVERITY_STYLES,
  countAlertsBySeverity,
  isHighSeverityAlert,
} from '../utils/alerts';

interface AlertsFeedPopoverProps {
  alerts: readonly WeatherAlert[];
  onSelectAlert: (alert: WeatherAlert) => void;
  onClose: () => void;
}

export function AlertsFeedPopover({
  alerts,
  onSelectAlert,
  onClose,
}: AlertsFeedPopoverProps) {
  const [filterMode, setFilterMode] = useState<'all' | 'severe'>('all');
  const counts = useMemo(() => countAlertsBySeverity(alerts), [alerts]);
  const showFilter = counts.severeOrExtreme > 0 && counts.severeOrExtreme < counts.total;
  const activeFilter = showFilter ? filterMode : 'all';

  const visibleAlerts = useMemo(
    () => (activeFilter === 'severe' ? alerts.filter(isHighSeverityAlert) : alerts),
    [alerts, activeFilter],
  );

  return (
    <div
      role="dialog"
      aria-label="Active NWS weather alerts feed"
      className="absolute bottom-full left-0 z-40 mb-2 flex w-[min(20.5rem,calc(100vw-1.5rem))] max-h-[calc(100vh-9rem)] flex-col overflow-hidden rounded-2xl border border-slate-200/90 bg-white/95 shadow-xl backdrop-blur-lg sm:bottom-0 sm:left-full sm:mb-0 sm:ml-2 sm:w-80 dark:border-slate-700/80 dark:bg-slate-900/95"
    >
      <div className="flex items-center justify-between gap-2 border-b border-slate-100 px-3 py-2 dark:border-slate-800">
        <div className="flex items-center gap-1.5">
          <AlertTriangle size={13} className="shrink-0 text-rose-500" />
          <span className="text-[11px] font-semibold tracking-wider text-slate-700 uppercase dark:text-slate-200">
            Active NWS Alerts
          </span>
          <span className="rounded-full bg-rose-500/15 px-1.5 py-0.5 tabular-nums text-[10px] font-semibold text-rose-700 dark:bg-rose-500/20 dark:text-rose-300">
            {counts.total}
          </span>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close active alerts feed"
          className="rounded-lg p-1 text-slate-400 transition hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200"
        >
          <X size={13} />
        </button>
      </div>

      {showFilter && (
        <div className="flex items-center gap-1 border-b border-slate-100 px-2.5 py-1.5 text-[11px] dark:border-slate-800">
          <button
            type="button"
            onClick={() => setFilterMode('all')}
            aria-pressed={activeFilter === 'all'}
            className={`flex-1 rounded-lg px-2 py-1 font-medium transition ${
              activeFilter === 'all'
                ? 'bg-slate-900 text-white dark:bg-slate-700 dark:text-white'
                : 'text-slate-500 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800'
            }`}
          >
            All ({counts.total})
          </button>
          <button
            type="button"
            onClick={() => setFilterMode('severe')}
            aria-pressed={activeFilter === 'severe'}
            className={`flex-1 rounded-lg px-2 py-1 font-medium transition ${
              activeFilter === 'severe'
                ? 'bg-rose-600 text-white dark:bg-rose-500 dark:text-slate-950'
                : 'text-slate-500 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800'
            }`}
          >
            Extreme &amp; Severe ({counts.severeOrExtreme})
          </button>
        </div>
      )}

      <div className="max-h-72 space-y-1 overflow-y-auto p-2">
        {visibleAlerts.length === 0 ? (
          <div className="px-2 py-4 text-center text-xs text-slate-400">
            No active weather alerts.
          </div>
        ) : (
          visibleAlerts.map((al) => {
            const style = ALERT_SEVERITY_STYLES[al.severity] ?? ALERT_SEVERITY_STYLES.Unknown;
            const shownStates = al.states.slice(0, 3);
            const extraStates = al.states.length - shownStates.length;
            return (
              <button
                key={al.id}
                type="button"
                onClick={() => onSelectAlert(al)}
                className={`flex w-full cursor-pointer flex-col gap-0.5 rounded-xl px-2.5 py-2 text-left transition-colors ${style.row}`}
              >
                <div className="flex items-center justify-between gap-1.5">
                  <div className="flex min-w-0 items-center gap-1.5">
                    <span
                      aria-hidden="true"
                      className={`h-1.5 w-1.5 shrink-0 rounded-full ${style.dot}`}
                    />
                    <span className="truncate text-xs font-semibold text-slate-900 dark:text-slate-100">
                      {al.event}
                    </span>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    {al.severity !== 'Unknown' && (
                      <span
                        className={`rounded px-1 py-0.5 text-[9px] font-semibold tracking-wide ${style.badge}`}
                      >
                        {al.severity}
                      </span>
                    )}
                    {shownStates.map((st) => (
                      <span
                        key={st}
                        className="rounded bg-slate-200/80 px-1 py-0.5 text-[9.5px] font-semibold text-slate-700 dark:bg-slate-800 dark:text-slate-300"
                      >
                        {st}
                      </span>
                    ))}
                    {extraStates > 0 && (
                      <span className="text-[9.5px] font-medium text-slate-400">
                        +{extraStates}
                      </span>
                    )}
                  </div>
                </div>
                {(al.areaDesc || al.headline) && (
                  <p className="line-clamp-1 pl-3 text-[11px] text-slate-500 dark:text-slate-400">
                    {al.areaDesc || al.headline}
                  </p>
                )}
              </button>
            );
          })
        )}
      </div>
    </div>
  );
}
