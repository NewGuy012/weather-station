import { CalendarSearch, ChevronRight, Thermometer, X } from './Icons';
import type { StatesForecastResponse } from '../../shared/types';
import type { ExportFilterConfig, ResolvedForecastExportDetails } from '../utils/exporters';
import { filterPillClass } from './TempFilterPanel';

interface MapTempConditionsBarProps {
  open: boolean;
  modalOpen: boolean;
  onOpenModal: () => void;
  filter: ExportFilterConfig;
  onUpdateFilter: (next: ExportFilterConfig) => void;
  onClear: () => void;
  matchedCount: number;
  filterSummary: string | null;
  emptyReason?: string | null;
  forecast?: StatesForecastResponse | null;
  forecastDetails?: ResolvedForecastExportDetails | null;
}

export function MapTempConditionsBar({
  open,
  modalOpen,
  onOpenModal,
  filter,
  onUpdateFilter,
  onClear,
  matchedCount,
  filterSummary,
  emptyReason,
  forecast,
  forecastDetails,
}: MapTempConditionsBarProps) {
  if (!open) return null;

  const isForecast = filter.tempSource === 'forecast' && Boolean(forecast);
  const referencedSlots = forecastDetails?.referencedSlots ?? [];
  const previewSlot = forecastDetails?.previewSlot ?? null;

  return (
    <div
      aria-label="Active temperature conditions map filter"
      className="no-print pointer-events-none fixed inset-x-3 top-28 z-30 flex flex-col items-center gap-2 md:top-20 md:pl-48 lg:pl-0"
    >
      <div className="pointer-events-auto flex max-w-full flex-wrap items-center justify-center gap-1.5 rounded-2xl border border-slate-200/85 bg-white/90 p-1 text-xs shadow-sm backdrop-blur-md dark:border-slate-700/70 dark:bg-slate-900/90">
        <button
          type="button"
          data-temp-filter-trigger="true"
          onClick={onOpenModal}
          aria-expanded={modalOpen}
          aria-haspopup="dialog"
          title="Edit active temperature conditions"
          className="flex min-w-0 cursor-pointer items-center gap-1.5 rounded-xl bg-sky-50 px-2.5 py-1 font-semibold text-sky-900 ring-1 ring-sky-200/90 transition hover:bg-sky-100/80 dark:bg-sky-500/20 dark:text-sky-100 dark:ring-sky-400/35 dark:hover:bg-sky-500/30"
        >
          {isForecast ? (
            <CalendarSearch size={13} className="shrink-0 text-sky-600 dark:text-sky-300" />
          ) : (
            <Thermometer size={13} className="shrink-0 text-sky-600 dark:text-sky-300" />
          )}
          <span className="whitespace-nowrap">Temperature Conditions</span>
          {filterSummary && (
            <span className="hidden max-w-[16rem] truncate rounded-md bg-white/80 px-1.5 py-0.5 text-[11px] font-medium text-sky-800 tabular-nums sm:inline dark:bg-slate-900/70 dark:text-sky-200">
              {filterSummary}
            </span>
          )}
          <span className="rounded-full bg-sky-600 px-1.5 py-0.5 text-[10px] leading-none font-bold text-white tabular-nums dark:bg-sky-400 dark:text-slate-950">
            {matchedCount}
          </span>
          <ChevronRight size={13} className="shrink-0 text-sky-600 dark:text-sky-300" />
        </button>

        {isForecast && referencedSlots.length > 1 && (
          <div
            role="group"
            aria-label="Map forecast preview day"
            className="flex items-center rounded-xl bg-slate-100 p-0.5 text-[11px] font-medium dark:bg-slate-800"
          >
            {referencedSlots.map((slot) => {
              const active = previewSlot?.offset === slot.offset;
              return (
                <button
                  key={slot.offset}
                  type="button"
                  onClick={() => onUpdateFilter({ ...filter, forecastPreviewOffset: slot.offset })}
                  aria-pressed={active}
                  title={`Show ${slot.label} temperatures on map`}
                  className={filterPillClass(active, 'px-2 py-0.5')}
                >
                  {slot.shortLabel}
                </button>
              );
            })}
          </div>
        )}

        <button
          type="button"
          onClick={onClear}
          aria-label="Clear temperature conditions filter"
          title="Clear condition filter and restore all 50 states"
          className="flex shrink-0 cursor-pointer items-center gap-1 rounded-xl px-2.5 py-1 text-[11px] font-semibold text-slate-600 transition hover:bg-slate-100 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-white"
        >
          <X size={12} />
          <span>Clear</span>
        </button>
      </div>

      {!modalOpen && matchedCount === 0 && emptyReason && (
        <button
          type="button"
          onClick={onOpenModal}
          className="pointer-events-auto cursor-pointer rounded-xl border border-amber-300/80 bg-amber-50/90 px-3 py-1 text-[11px] font-medium text-amber-800 shadow-xs backdrop-blur-md transition hover:bg-amber-100/90 dark:border-amber-500/35 dark:bg-amber-950/85 dark:text-amber-200 dark:hover:bg-amber-950"
        >
          {emptyReason}
        </button>
      )}
    </div>
  );
}
