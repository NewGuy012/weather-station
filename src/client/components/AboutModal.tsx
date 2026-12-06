import type { ComponentType } from 'react';
import { useDismiss } from '../utils/useDismiss';
import {
  AlertTriangle,
  ArrowUpRight,
  CloudRain,
  Compass,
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
}

type LicenseTone = 'sky' | 'emerald' | 'amber' | 'slate';

interface DataSourceEntry {
  id: string;
  name: string;
  role: string;
  url: string;
  urlLabel: string;
  licenseLabel: string;
  licenseUrl?: string;
  licenseTone: LicenseTone;
  coverage: string;
  copyright: string;
  Icon: ComponentType<{ size?: number; className?: string }>;
  iconClass: string;
}

interface NoticeEntry {
  id: string;
  title: string;
  licenseLabel: string;
  licenseTone: LicenseTone;
  url?: string;
  urlLabel?: string;
  description: string;
}

const LICENSE_BADGE_CLASSES: Record<LicenseTone, string> = {
  sky: 'bg-sky-50 text-sky-700 ring-1 ring-sky-200/80 dark:bg-sky-500/15 dark:text-sky-300 dark:ring-sky-500/30',
  emerald:
    'bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200/80 dark:bg-emerald-500/15 dark:text-emerald-300 dark:ring-emerald-500/30',
  amber:
    'bg-amber-50 text-amber-800 ring-1 ring-amber-200/80 dark:bg-amber-500/15 dark:text-amber-300 dark:ring-amber-500/30',
  slate:
    'bg-slate-100 text-slate-700 ring-1 ring-slate-200/80 dark:bg-slate-800 dark:text-slate-300 dark:ring-slate-700',
};

const DATA_SOURCES: readonly DataSourceEntry[] = [
  {
    id: 'open-meteo',
    name: 'Open-Meteo',
    role: 'Live Weather, 72h Forecast, Historical Archive (1940–Present) & Air Quality',
    url: 'https://open-meteo.com/',
    urlLabel: 'open-meteo.com',
    licenseLabel: 'CC BY 4.0',
    licenseUrl: 'https://creativecommons.org/licenses/by/4.0/',
    licenseTone: 'sky',
    coverage:
      'Powers live observations, hourly and daily charts, the 72h Forecast Sweep, Forecast Mode (Swimming Creatures), ERA5 historical archives (including the bundled baseline seed snapshot), and US AQI & UV index via api.open-meteo.com, archive-api.open-meteo.com, and air-quality-api.open-meteo.com.',
    copyright:
      'Weather & air quality data by Open-Meteo.com under the Creative Commons Attribution 4.0 International (CC BY 4.0) license. Historical reanalysis incorporates Copernicus Climate Change Service (C3S) ERA5 information; air quality incorporates Copernicus Atmosphere Monitoring Service (CAMS) data. Free public Open-Meteo API endpoints are restricted to non-commercial use.',
    Icon: CloudRain,
    iconClass: 'text-sky-600 dark:text-sky-400',
  },
  {
    id: 'noaa-nws',
    name: 'NOAA / National Weather Service (NWS)',
    role: 'Active Severe Weather Alerts & Live MRMS Doppler Radar',
    url: 'https://www.weather.gov/',
    urlLabel: 'weather.gov',
    licenseLabel: 'Public Domain (U.S. Gov.)',
    licenseTone: 'emerald',
    coverage:
      'Provides real-time watches, warnings, advisories, and polygon boundaries (api.weather.gov/alerts/active), plus live CONUS, Alaska, and Hawaii Doppler base-reflectivity radar loops via NOAA NCEP GeoServer MRMS WMS (opengeo.ncep.noaa.gov).',
    copyright:
      'Works of the U.S. Federal Government (NOAA / National Weather Service) are in the public domain under 17 U.S.C. § 105 and are not subject to copyright.',
    Icon: Radio,
    iconClass: 'text-emerald-600 dark:text-emerald-400',
  },
  {
    id: 'noaa-ncei',
    name: 'NOAA NCEI Climate Normals',
    role: '1991–2020 Baseline for Temp vs Normal Anomaly',
    url: 'https://www.ncei.noaa.gov/products/land-based-station/us-climate-normals',
    urlLabel: 'ncei.noaa.gov',
    licenseLabel: 'Public Domain (U.S. Gov.)',
    licenseTone: 'emerald',
    coverage:
      'Supplies the 30-year (1991–2020) monthly average high and low temperature baselines bundled for all 50 states from each state’s nearest NOAA/NWS reference station to compute Temp vs Normal anomalies.',
    copyright:
      'Compiled from NOAA National Centers for Environmental Information (NCEI) 1991–2020 U.S. Climate Normals — U.S. Government works in the public domain under 17 U.S.C. § 105.',
    Icon: Thermometer,
    iconClass: 'text-rose-500 dark:text-rose-400',
  },
  {
    id: 'isu-iem',
    name: 'Iowa Environmental Mesonet (IEM)',
    role: 'Historical Archive NEXRAD Doppler Radar (1995–Present)',
    url: 'https://mesonet.agron.iastate.edu/',
    urlLabel: 'mesonet.agron.iastate.edu',
    licenseLabel: 'Public Domain · Attribution',
    licenseTone: 'amber',
    coverage:
      'Provides historical CONUS NEXRAD composite base-reflectivity WMS-T radar mosaic frames (1995–present) when inspecting Historical Archive events.',
    copyright:
      'Radar mosaics provided by the Iowa Environmental Mesonet (IEM) of Iowa State University (public domain; attribution to ISU IEM appreciated). Underlying NEXRAD radar data originates from NOAA/NWS (public domain).',
    Icon: Radar,
    iconClass: 'text-amber-600 dark:text-amber-400',
  },
];

const MAP_AND_SOFTWARE_NOTICES: readonly NoticeEntry[] = [
  {
    id: 'us-boundaries',
    title: 'U.S. State Boundaries & Cities',
    licenseLabel: 'Public Domain & ISC',
    licenseTone: 'slate',
    url: 'https://github.com/topojson/us-atlas',
    urlLabel: 'us-atlas / U.S. Census Bureau',
    description:
      '50-state TopoJSON boundaries derive from U.S. Census Bureau cartographic boundary shapefiles (U.S. Government public domain) via us-atlas (ISC License, Copyright Mike Bostock). State primary cities and top-10 city lists use U.S. Census Bureau population estimates and public geographic coordinates.',
  },
  {
    id: 'd3-geo',
    title: 'd3-geo Projection & Path Engine',
    licenseLabel: 'ISC & MIT',
    licenseTone: 'slate',
    url: 'https://d3js.org/d3-geo',
    urlLabel: 'd3js.org/d3-geo',
    description:
      'Albers USA projection and GeoJSON rendering powered by d3-geo — ISC License, Copyright 2010–2026 Mike Bostock (includes GeographicLib portions under the MIT License, Copyright 2008–2012 Charles Karney).',
  },
  {
    id: 'ui-stack',
    title: 'React, React DOM & Tailwind CSS',
    licenseLabel: 'MIT License',
    licenseTone: 'slate',
    description:
      'Interface built with React & React DOM (MIT License, Copyright Meta Platforms, Inc. and affiliates) and styled with Tailwind CSS (MIT License, Copyright Tailwind Labs, Inc.).',
  },
];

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

/** Modal detailing upstream weather/radar/map data sources, attributions, and copyright notices. */
export function AboutModal({ open, onClose }: AboutModalProps) {
  useDismiss(open, onClose);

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
        className="flex max-h-[90vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl dark:border-slate-700 dark:bg-slate-900"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-slate-100 px-5 py-3.5 dark:border-slate-800">
          <div className="flex min-w-0 items-center gap-3">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-sky-50 text-sky-600 ring-1 ring-sky-200/80 dark:bg-sky-500/15 dark:text-sky-300 dark:ring-sky-500/30">
              <Info size={18} />
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2
                  id="about-modal-title"
                  className="text-base font-semibold text-slate-900 dark:text-white"
                >
                  About US Weather Station
                </h2>
                <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-semibold text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                  50 States
                </span>
              </div>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Data sources, attributions, licenses &amp; copyrights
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

        <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-5 py-4">
          <div className="flex items-start gap-2.5 rounded-xl border border-slate-200/80 bg-slate-50/80 px-3.5 py-2.5 text-xs leading-relaxed text-slate-600 dark:border-slate-800 dark:bg-slate-800/40 dark:text-slate-300">
            <Compass size={15} className="mt-0.5 shrink-0 text-sky-600 dark:text-sky-400" />
            <p>
              Interactive 50-state US weather atlas combining live conditions, 72-hour forecasts,
              active NWS severe alerts, animated Doppler radar, wind streamlines, and 1940–present
              historical archives. Statewide map readings sample each state&apos;s primary city
              coordinates; enabling <strong className="font-semibold text-slate-800 dark:text-slate-100">Detailed State Mode</strong> samples its top 10 populated cities.
            </p>
          </div>

          <section aria-labelledby="about-datasources-heading" className="space-y-2.5">
            <h3
              id="about-datasources-heading"
              className="text-[11px] font-semibold tracking-wider text-slate-400 uppercase"
            >
              Weather, Alert &amp; Radar Data Sources
            </h3>
            <div className="space-y-2.5">
              {DATA_SOURCES.map((src) => {
                const Icon = src.Icon;
                return (
                  <article
                    key={src.id}
                    className="rounded-xl border border-slate-200/90 bg-white p-3.5 dark:border-slate-800 dark:bg-slate-950/40"
                  >
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="flex min-w-0 items-start gap-2.5">
                        <div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-slate-100 dark:bg-slate-800/90">
                          <Icon size={15} className={src.iconClass} />
                        </div>
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                            <a
                              href={src.url}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 text-sm font-semibold text-slate-900 transition hover:text-sky-600 dark:text-white dark:hover:text-sky-400"
                            >
                              <span>{src.name}</span>
                              <ArrowUpRight size={13} className="text-slate-400" />
                            </a>
                            <span className="text-[11px] text-slate-400">{src.urlLabel}</span>
                          </div>
                          <div className="text-xs font-medium text-slate-600 dark:text-slate-300">
                            {src.role}
                          </div>
                        </div>
                      </div>
                      <LicenseBadge
                        label={src.licenseLabel}
                        tone={src.licenseTone}
                        href={src.licenseUrl}
                      />
                    </div>

                    <p className="mt-2.5 text-xs leading-relaxed text-slate-600 dark:text-slate-300">
                      {src.coverage}
                    </p>
                    <p className="mt-2 rounded-lg bg-slate-50 px-2.5 py-1.5 text-[11px] leading-relaxed text-slate-500 dark:bg-slate-900/90 dark:text-slate-400">
                      <span className="font-semibold text-slate-700 dark:text-slate-300">
                        Copyright &amp; Attribution:{' '}
                      </span>
                      {src.copyright}
                    </p>
                  </article>
                );
              })}
            </div>
          </section>

          <section aria-labelledby="about-copyrights-heading" className="space-y-2.5">
            <div className="flex items-center gap-1.5">
              <MapPinned size={13} className="text-slate-400" />
              <h3
                id="about-copyrights-heading"
                className="text-[11px] font-semibold tracking-wider text-slate-400 uppercase"
              >
                Map Geometry, Cities &amp; Software Copyrights
              </h3>
            </div>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {MAP_AND_SOFTWARE_NOTICES.map((item, idx) => (
                <div
                  key={item.id}
                  className={`rounded-xl border border-slate-200/80 bg-slate-50/60 p-3 dark:border-slate-800 dark:bg-slate-950/35 ${
                    idx === MAP_AND_SOFTWARE_NOTICES.length - 1 && MAP_AND_SOFTWARE_NOTICES.length % 2 === 1
                      ? 'sm:col-span-2'
                      : ''
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-1.5">
                    <span className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                      {item.title}
                    </span>
                    <LicenseBadge label={item.licenseLabel} tone={item.licenseTone} />
                  </div>
                  <p className="mt-1.5 text-[11px] leading-relaxed text-slate-500 dark:text-slate-400">
                    {item.description}
                  </p>
                  {item.url && item.urlLabel && (
                    <a
                      href={item.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="mt-1.5 inline-flex items-center gap-1 text-[11px] font-medium text-sky-600 hover:underline dark:text-sky-400"
                    >
                      <span>{item.urlLabel}</span>
                      <ArrowUpRight size={11} />
                    </a>
                  )}
                </div>
              ))}
            </div>
          </section>

          <div className="flex items-start gap-2 rounded-xl border border-amber-200/80 bg-amber-50/60 px-3.5 py-2.5 text-[11px] leading-relaxed text-amber-900 dark:border-amber-500/30 dark:bg-amber-950/30 dark:text-amber-200">
            <AlertTriangle size={14} className="mt-0.5 shrink-0 text-amber-600 dark:text-amber-400" />
            <p>
              <strong className="font-semibold">Informational Use Only:</strong> Weather maps,
              forecasts, radar loops, and alerts are displayed for informational purposes and are
              not an official life-safety alerting service. Always monitor official{' '}
              <a
                href="https://www.weather.gov/"
                target="_blank"
                rel="noopener noreferrer"
                className="font-semibold underline"
              >
                NOAA / National Weather Service
              </a>{' '}
              broadcasts and local emergency management guidance during severe weather.
            </p>
          </div>
        </div>

        <div className="flex shrink-0 items-center justify-between gap-3 border-t border-slate-100 px-5 py-3 dark:border-slate-800">
          <span className="min-w-0 text-[11px] leading-snug text-slate-400">
            All dataset and open-source software copyrights belong to their respective owners.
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
