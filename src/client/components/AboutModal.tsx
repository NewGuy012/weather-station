import { type ComponentType, useEffect, useState } from 'react';
import { US_STATES } from '../../shared/states';
import { useDismiss } from '../utils/useDismiss';
import {
  ArrowUpRight,
  ChevronDown,
  CloudRain,
  Info,
  MapPinned,
  Radar,
  Radio,
  Thermometer,
  X,
} from './Icons';

interface AboutModalProps {
  open: boolean;
  onClose: () => void;
  initialPrimaryCitiesOpen?: boolean;
  onSelectState?: (code: string) => void;
}

type LicenseTone = 'sky' | 'emerald' | 'amber';

interface DataSourceEntry {
  id: string;
  name: string;
  url: string;
  licenseLabel: string;
  licenseUrl?: string;
  licenseTone: LicenseTone;
  summary: string;
  Icon: ComponentType<{ size?: number; className?: string }>;
  iconClass: string;
}

const LICENSE_BADGE_CLASSES: Record<LicenseTone, string> = {
  sky: 'bg-sky-50 text-sky-700 ring-1 ring-sky-200/80 dark:bg-sky-500/15 dark:text-sky-300 dark:ring-sky-500/30',
  emerald:
    'bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200/80 dark:bg-emerald-500/15 dark:text-emerald-300 dark:ring-emerald-500/30',
  amber:
    'bg-amber-50 text-amber-800 ring-1 ring-amber-200/80 dark:bg-amber-500/15 dark:text-amber-300 dark:ring-amber-500/30',
};

const DATA_SOURCES: readonly DataSourceEntry[] = [
  {
    id: 'open-meteo',
    name: 'Open-Meteo',
    url: 'https://open-meteo.com/',
    licenseLabel: 'CC BY 4.0',
    licenseUrl: 'https://creativecommons.org/licenses/by/4.0/',
    licenseTone: 'sky',
    summary:
      'Live weather, 72h forecasts, Temperature Conditions, ERA5 historical archives (1940–present), and US AQI/UV. Non-commercial free API; incorporates Copernicus C3S ERA5 & CAMS data.',
    Icon: CloudRain,
    iconClass: 'text-sky-600 dark:text-sky-400',
  },
  {
    id: 'noaa-nws',
    name: 'NOAA / National Weather Service (NWS)',
    url: 'https://www.weather.gov/',
    licenseLabel: 'Public Domain',
    licenseTone: 'emerald',
    summary:
      'Active severe weather alerts & polygons and live CONUS/AK/HI MRMS Doppler radar. U.S. Government work (17 U.S.C. § 105).',
    Icon: Radio,
    iconClass: 'text-emerald-600 dark:text-emerald-400',
  },
  {
    id: 'noaa-ncei',
    name: 'NOAA NCEI Climate Normals',
    url: 'https://www.ncei.noaa.gov/products/land-based-station/us-climate-normals',
    licenseLabel: 'Public Domain',
    licenseTone: 'emerald',
    summary:
      '1991–2020 monthly baselines used for Temp vs Normal anomalies. U.S. Government work (17 U.S.C. § 105).',
    Icon: Thermometer,
    iconClass: 'text-rose-500 dark:text-rose-400',
  },
  {
    id: 'isu-iem',
    name: 'Iowa Environmental Mesonet (IEM)',
    url: 'https://mesonet.agron.iastate.edu/',
    licenseLabel: 'Public Domain · ISU',
    licenseTone: 'amber',
    summary:
      'Historical CONUS NEXRAD radar mosaics (1995–present) provided by Iowa State University (attribution appreciated); raw NEXRAD from NOAA/NWS.',
    Icon: Radar,
    iconClass: 'text-amber-600 dark:text-amber-400',
  },
];

const SORTED_STATES = [...US_STATES].sort((a, b) => a.name.localeCompare(b.name));
const PRIMARY_CITY_MID = Math.ceil(SORTED_STATES.length / 2);
const PRIMARY_CITY_COLUMNS = [
  SORTED_STATES.slice(0, PRIMARY_CITY_MID),
  SORTED_STATES.slice(PRIMARY_CITY_MID),
] as const;

function LicenseBadge({
  label,
  tone,
  href,
}: {
  label: string;
  tone: LicenseTone;
  href?: string;
}) {
  const cls = `inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold whitespace-nowrap ${LICENSE_BADGE_CLASSES[tone]}`;
  if (href) {
    return (
      <a
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        className={`${cls} transition hover:brightness-95 dark:hover:brightness-110`}
      >
        <span>{label}</span>
        <ArrowUpRight size={10} />
      </a>
    );
  }
  return <span className={cls}>{label}</span>;
}

/** Concise modal detailing upstream data sources, attributions, and copyright notices. */
export function AboutModal({
  open,
  onClose,
  initialPrimaryCitiesOpen = false,
  onSelectState,
}: AboutModalProps) {
  const [primaryCitiesOpen, setPrimaryCitiesOpen] = useState(initialPrimaryCitiesOpen);
  useDismiss(open, onClose);

  useEffect(() => {
    if (open) setPrimaryCitiesOpen(initialPrimaryCitiesOpen);
  }, [open, initialPrimaryCitiesOpen]);

  if (!open) return null;

  return (
    <div
      className="no-print fixed inset-0 z-50 flex items-center justify-center bg-slate-950/55 p-3 backdrop-blur-xs sm:p-4"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="about-modal-title"
        className="flex max-h-[90vh] w-full max-w-xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl dark:border-slate-700 dark:bg-slate-900"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-slate-100 px-5 py-3.5 dark:border-slate-800">
          <div className="flex min-w-0 items-center gap-3">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-sky-50 text-sky-600 ring-1 ring-sky-200/80 dark:bg-sky-500/15 dark:text-sky-300 dark:ring-sky-500/30">
              <Info size={16} />
            </div>
            <div className="min-w-0">
              <h2
                id="about-modal-title"
                className="text-sm font-semibold text-slate-900 dark:text-white"
              >
                About US Weather Station
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Data sources, attributions &amp; copyrights
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close about modal"
            className="cursor-pointer rounded-xl p-1.5 text-slate-400 transition hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200"
          >
            <X size={16} />
          </button>
        </div>

        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">
          <section aria-labelledby="about-sampling-heading" className="space-y-2">
            <h3
              id="about-sampling-heading"
              className="text-[11px] font-semibold tracking-wider text-slate-400 uppercase"
            >
              State Sampling
            </h3>
            <div className="divide-y divide-slate-100 overflow-hidden rounded-xl border border-slate-200/90 bg-slate-50/40 dark:divide-slate-800 dark:border-slate-800 dark:bg-slate-950/35">
              <p className="p-3 text-[11.5px] leading-relaxed text-slate-600 dark:text-slate-300">
                Each state uses one fixed primary city—usually its largest city or capital—rather
                than a statewide average. Readings pull Open-Meteo model grid data (2 m air
                temperature) at those coordinates, with live snapshots cached for 15 minutes.
              </p>

              <div>
                <button
                  type="button"
                  onClick={() => setPrimaryCitiesOpen((v) => !v)}
                  aria-expanded={primaryCitiesOpen}
                  className="flex w-full cursor-pointer items-center justify-between gap-2 px-3 py-2.5 text-left transition hover:bg-slate-100/70 dark:hover:bg-slate-800/50"
                >
                  <span className="inline-flex items-center gap-2 text-xs font-semibold text-slate-900 dark:text-white">
                    <MapPinned size={14} className="shrink-0 text-sky-600 dark:text-sky-400" />
                    <span>Primary Cities (50 States)</span>
                  </span>
                  <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-slate-400">
                    <span>{primaryCitiesOpen ? 'Hide' : 'View list'}</span>
                    <ChevronDown
                      size={13}
                      className={`transition-transform ${primaryCitiesOpen ? 'rotate-180' : ''}`}
                    />
                  </span>
                </button>

                {primaryCitiesOpen && (
                  <div className="grid max-h-56 grid-cols-1 gap-1 overflow-y-auto border-t border-slate-200/80 p-2 sm:grid-cols-2 dark:border-slate-800">
                    {PRIMARY_CITY_COLUMNS.map((column, colIdx) => (
                      <div key={colIdx} className="flex flex-col gap-1">
                        {column.map((st) => (
                          <button
                            key={st.code}
                            type="button"
                            disabled={!onSelectState}
                            onClick={() => {
                              onSelectState?.(st.code);
                              onClose();
                            }}
                            className="flex cursor-pointer items-center justify-between gap-2 rounded-lg px-2 py-1 text-left text-[11.5px] transition hover:bg-sky-50/80 disabled:cursor-default disabled:hover:bg-transparent dark:hover:bg-sky-500/10"
                          >
                            <span className="flex min-w-0 items-center gap-1.5">
                              <span className="w-6 shrink-0 rounded bg-slate-200/70 py-0.5 text-center text-[10px] font-bold text-slate-700 dark:bg-slate-800 dark:text-slate-300">
                                {st.code}
                              </span>
                              <span className="truncate font-medium text-slate-800 dark:text-slate-200">
                                {st.name}
                              </span>
                            </span>
                            <span className="shrink-0 text-slate-500 dark:text-slate-400">
                              {st.primaryCity}
                            </span>
                          </button>
                        ))}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </section>

          <section aria-labelledby="about-datasources-heading" className="space-y-2">
            <h3
              id="about-datasources-heading"
              className="text-[11px] font-semibold tracking-wider text-slate-400 uppercase"
            >
              Data Sources
            </h3>
            <div className="divide-y divide-slate-100 rounded-xl border border-slate-200/90 bg-slate-50/40 dark:divide-slate-800 dark:border-slate-800 dark:bg-slate-950/35">
              {DATA_SOURCES.map((src) => {
                const Icon = src.Icon;
                return (
                  <div key={src.id} className="p-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <a
                        href={src.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-2 text-xs font-semibold text-slate-900 transition hover:text-sky-600 dark:text-white dark:hover:text-sky-400"
                      >
                        <Icon size={14} className={src.iconClass} />
                        <span>{src.name}</span>
                        <ArrowUpRight size={12} className="text-slate-400" />
                      </a>
                      <LicenseBadge
                        label={src.licenseLabel}
                        tone={src.licenseTone}
                        href={src.licenseUrl}
                      />
                    </div>
                    <p className="mt-1 pl-[22px] text-[11.5px] leading-relaxed text-slate-600 dark:text-slate-300">
                      {src.summary}
                    </p>
                  </div>
                );
              })}
            </div>
          </section>

          <section aria-labelledby="about-copyrights-heading" className="space-y-1.5">
            <h3
              id="about-copyrights-heading"
              className="text-[11px] font-semibold tracking-wider text-slate-400 uppercase"
            >
              Map &amp; Software Copyrights
            </h3>
            <div className="space-y-1.5 rounded-xl border border-slate-200/80 bg-slate-50/60 p-3 text-[11.5px] leading-relaxed text-slate-600 dark:border-slate-800 dark:bg-slate-950/35 dark:text-slate-300">
              <p>
                <strong className="font-semibold text-slate-800 dark:text-slate-100">
                  Boundaries &amp; Cities:
                </strong>{' '}
                U.S. Census Bureau shapefiles &amp; city populations (Public Domain) via{' '}
                <a
                  href="https://github.com/topojson/us-atlas"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="font-medium text-sky-600 hover:underline dark:text-sky-400"
                >
                  us-atlas
                </a>{' '}
                (ISC License, © Mike Bostock).
              </p>
              <p>
                <strong className="font-semibold text-slate-800 dark:text-slate-100">
                  Libraries:
                </strong>{' '}
                <a
                  href="https://d3js.org/d3-geo"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="font-medium text-sky-600 hover:underline dark:text-sky-400"
                >
                  d3-geo
                </a>{' '}
                (ISC, © 2010–2026 Mike Bostock; GeographicLib MIT, © 2008–2012 Charles Karney),
                React &amp; React DOM (MIT, © Meta Platforms), and Tailwind CSS (MIT, © Tailwind
                Labs).
              </p>
            </div>
          </section>
        </div>

        <div className="flex shrink-0 items-center justify-between gap-3 border-t border-slate-100 px-5 py-3 dark:border-slate-800">
          <span className="min-w-0 text-[11px] leading-snug text-slate-400">
            Informational only — follow official{' '}
            <a
              href="https://www.weather.gov/"
              target="_blank"
              rel="noopener noreferrer"
              className="underline hover:text-slate-600 dark:hover:text-slate-300"
            >
              NWS alerts
            </a>{' '}
            during severe weather.
          </span>
          <button
            type="button"
            onClick={onClose}
            className="ml-auto shrink-0 cursor-pointer rounded-xl bg-slate-900 px-4 py-1.5 text-xs font-semibold text-white transition hover:bg-slate-800 dark:bg-sky-500 dark:text-slate-950 dark:hover:bg-sky-400"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
