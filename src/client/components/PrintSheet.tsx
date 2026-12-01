import { memo } from 'react';
import type {
  StateDetailResponse,
  TempUnit,
  TimeZoneMode,
  WeatherAlert,
  WeatherDatasetResponse,
} from '../../shared/types';
import {
  TRACE_PRECIP_MM,
  degToCompass,
  formatPrecip,
  formatPrecipProb,
  formatPrecipRate,
  formatTemp,
  formatWind,
} from '../../shared/units';
import { getWmoInfo } from '../../shared/wmoCodes';
import {
  DEFAULT_EXPORT_FILTER,
  type ExportFilterConfig,
  type ExportScope,
  resolveActiveTimestamp,
  resolveExportSelection,
} from '../utils/exporters';
import { resolveStateSlice } from '../utils/scales';
import { formatTimestampLabel } from '../utils/time';

interface PrintSheetProps {
  scope: ExportScope;
  filter?: ExportFilterConfig;
  dataset: WeatherDatasetResponse | null;
  detail: StateDetailResponse | null;
  alerts?: WeatherAlert[];
  unit: TempUnit;
  timelineIndex: number;
  useTimeline: boolean;
  timeZoneMode?: TimeZoneMode;
}

export const PrintSheet = memo(function PrintSheet({
  scope,
  filter = DEFAULT_EXPORT_FILTER,
  dataset,
  detail,
  alerts = [],
  unit,
  timelineIndex,
  useTimeline,
  timeZoneMode = 'local',
}: PrintSheetProps) {
  if (!dataset) return null;

  const activeTime = resolveActiveTimestamp(dataset, timelineIndex, useTimeline);
  const formattedTime = formatTimestampLabel(activeTime, timeZoneMode);
  const activeScope: ExportScope = scope === 'state' && !detail ? 'national' : scope;
  const showState = activeScope === 'state' && detail !== null;
  const selection = resolveExportSelection(
    dataset,
    activeScope,
    filter,
    unit,
    timelineIndex,
    useTimeline,
  );
  const totalStatesCount = Object.keys(dataset.states).length;
  const stateAlerts = detail?.alerts.length ? detail.alerts : alerts;
  const isLive = dataset.mode === 'live';
  const detailTotalPrecipMm = showState ? Math.max(0, detail.current.precipitationTotalMm ?? 0) : 0;

  return (
    <div className="print-only bg-white p-2 text-slate-900">
      <div className="flex items-end justify-between border-b-2 border-slate-900 pb-3">
        <div>
          <div className="text-[10px] font-semibold tracking-widest text-slate-500 uppercase">
            US Weather Station • Meteorological Briefing
          </div>
          <h1 className="mt-0.5 text-2xl font-bold text-slate-900">
            {showState
              ? `${detail.name} (${detail.code}) — ${detail.city}`
              : selection.isFiltered
                ? 'United States Custom Weather Report'
                : 'United States 50-State Weather Report'}
          </h1>
          {!showState && selection.isFiltered && (
            <div className="mt-1 text-xs font-medium text-slate-600 tabular-nums">
              {selection.filterSummary ? `Filter: ${selection.filterSummary} • ` : ''}
              {selection.states.length} of {totalStatesCount}{' '}
              {selection.states.length === 1 ? 'state' : 'states'} included
            </div>
          )}
        </div>
        <div className="text-right text-xs text-slate-600 tabular-nums">
          <div className="font-semibold">
            {dataset.mode === 'historical' ? 'Historical Archive' : 'Live Observations'}
          </div>
          <div>
            Window: {dataset.startDate} → {dataset.endDate}
          </div>
          <div>Snapshot: {formattedTime}</div>
        </div>
      </div>

      {showState ? (
        <div className="mt-4 space-y-4">
          <div className="print-card grid grid-cols-4 gap-3 rounded-lg border border-slate-300 p-3">
            <div>
              <div className="text-[10px] text-slate-500 uppercase">Temperature</div>
              <div className="text-2xl font-bold tabular-nums">
                {formatTemp(detail.current.temperatureF, unit, true)}
              </div>
              <div className="text-xs text-slate-600">
                Feels {formatTemp(detail.current.apparentTemperatureF, unit)} •{' '}
                {getWmoInfo(detail.current.weatherCode).label}
              </div>
              <div className="text-[11px] text-slate-500 tabular-nums">
                H {formatTemp(detail.current.tempHighF, unit)} / L{' '}
                {formatTemp(detail.current.tempLowF, unit)} • Elev {detail.elevationM}m
              </div>
            </div>
            <div>
              <div className="text-[10px] font-semibold text-blue-700 uppercase">Precipitation</div>
              <div className="text-lg font-bold text-slate-900 tabular-nums">
                {formatPrecipRate(detail.current.precipitationMm, unit)}
              </div>
              <div className="text-xs text-slate-700 tabular-nums">
                {isLive ? 'Today' : 'Window'} total: {formatPrecip(detailTotalPrecipMm, unit)}
              </div>
              {formatPrecipProb(detail.current.precipitationProb) && (
                <div className="text-[11px] font-medium text-blue-700 tabular-nums">
                  Chance: {formatPrecipProb(detail.current.precipitationProb)}
                </div>
              )}
            </div>
            <div>
              <div className="text-[10px] text-slate-500 uppercase">Wind & Pressure</div>
              <div className="text-sm font-semibold tabular-nums">
                {formatWind(detail.current.windSpeedMph, unit)}{' '}
                {degToCompass(detail.current.windDirectionDeg)}
              </div>
              <div className="text-xs text-slate-600 tabular-nums">
                {detail.current.pressureHpa !== null
                  ? `${Math.round(detail.current.pressureHpa)} hPa`
                  : '—'}
                {detail.current.cloudCoverPct !== null
                  ? ` • ${Math.round(detail.current.cloudCoverPct)}% clouds`
                  : ''}
              </div>
            </div>
            <div>
              <div className="text-[10px] text-slate-500 uppercase">Humidity & AQI</div>
              <div className="text-sm font-semibold tabular-nums">
                {Math.round(detail.current.humidity)}% RH
              </div>
              <div className="text-xs text-slate-600">
                US AQI: {detail.current.usAqi ?? 'N/A'} • UV: {detail.current.uvIndex ?? 'N/A'}
              </div>
            </div>
          </div>

          {stateAlerts.length > 0 && (
            <div className="print-card rounded-lg border border-rose-400 bg-rose-50 p-3">
              <div className="text-xs font-bold text-rose-800 uppercase">
                Active NWS Alerts ({stateAlerts.length})
              </div>
              {stateAlerts.map((al) => (
                <div key={al.id} className="mt-1.5 text-xs">
                  <span className="font-semibold">{al.event}</span> — {al.areaDesc}
                  <p className="mt-0.5 text-[11px] text-slate-700">{al.headline}</p>
                </div>
              ))}
            </div>
          )}

          <div>
            <h2 className="mb-1.5 text-xs font-bold tracking-wider text-slate-700 uppercase">
              Daily Summary
            </h2>
            <table className="text-left text-xs tabular-nums">
              <thead>
                <tr className="border-b border-slate-300 text-[10px] text-slate-500 uppercase">
                  <th className="py-1">Date</th>
                  <th className="py-1">Condition</th>
                  <th className="py-1">Low</th>
                  <th className="py-1">High</th>
                  <th className="py-1">Precip</th>
                  {isLive && <th className="py-1">Chance</th>}
                  <th className="py-1">Max Wind</th>
                </tr>
              </thead>
              <tbody>
                {detail.daily.map((d) => (
                  <tr key={d.date} className="border-b border-slate-200">
                    <td className="py-1 font-medium">{d.date}</td>
                    <td className="py-1">{getWmoInfo(d.weatherCode).label}</td>
                    <td className="py-1">{formatTemp(d.tempMinF, unit, true)}</td>
                    <td className="py-1 font-semibold">{formatTemp(d.tempMaxF, unit, true)}</td>
                    <td className={`py-1 ${d.precipitationSumMm >= TRACE_PRECIP_MM ? 'font-semibold text-blue-700' : ''}`}>
                      {formatPrecip(d.precipitationSumMm, unit)}
                    </td>
                    {isLive && (
                      <td className="py-1">{formatPrecipProb(d.precipitationProbMax) ?? '—'}</td>
                    )}
                    <td className="py-1">{formatWind(d.windSpeedMaxMph, unit)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div>
            <h2 className="mb-1.5 text-xs font-bold tracking-wider text-slate-700 uppercase">
              Hourly Observations (24h Sample)
            </h2>
            <table className="text-left text-[11px] tabular-nums">
              <thead>
                <tr className="border-b border-slate-300 text-[10px] text-slate-500 uppercase">
                  <th className="py-1">Time</th>
                  <th className="py-1">Temp</th>
                  <th className="py-1">Feels</th>
                  <th className="py-1">Condition</th>
                  <th className="py-1">Wind</th>
                  <th className="py-1">RH</th>
                  <th className="py-1">Precip</th>
                  {isLive && <th className="py-1">Chance</th>}
                </tr>
              </thead>
              <tbody>
                {detail.hourly.slice(0, 24).map((h) => (
                  <tr key={h.time} className="border-b border-slate-200">
                    <td className="py-0.5">{h.time.replace('T', ' ')}</td>
                    <td className="py-0.5 font-semibold">{formatTemp(h.temperatureF, unit, true)}</td>
                    <td className="py-0.5">{formatTemp(h.apparentTemperatureF, unit)}</td>
                    <td className="py-0.5">{getWmoInfo(h.weatherCode).shortLabel}</td>
                    <td className="py-0.5">
                      {formatWind(h.windSpeedMph, unit)} {degToCompass(h.windDirectionDeg)}
                    </td>
                    <td className="py-0.5">{Math.round(h.humidity)}%</td>
                    <td className={`py-0.5 ${h.precipitationMm >= TRACE_PRECIP_MM ? 'font-semibold text-blue-700' : ''}`}>
                      {formatPrecipRate(h.precipitationMm, unit)}
                    </td>
                    {isLive && (
                      <td className="py-0.5">{formatPrecipProb(h.precipitationProb) ?? '—'}</td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ) : selection.states.length === 0 ? (
        <div className="mt-6 rounded-lg border border-slate-300 p-6 text-center text-xs text-slate-600">
          {selection.emptyReason ?? 'No states match the active export filter.'}
        </div>
      ) : (
        <div className="mt-4">
          <table className="text-left text-[10.5px] tabular-nums">
            <thead>
              <tr className="border-b-2 border-slate-400 text-[9.5px] font-bold text-slate-600 uppercase">
                <th className="py-1">State</th>
                <th className="py-1">City</th>
                <th className="py-1">Temp</th>
                <th className="py-1">Hi / Lo</th>
                <th className="py-1">Condition</th>
                <th className="py-1">Wind</th>
                <th className="py-1">RH</th>
                <th className="py-1">Precip</th>
                <th className="py-1">{isLive ? 'Today' : 'Total'}</th>
                {isLive && <th className="py-1">Chance</th>}
                <th className="py-1">AQI</th>
              </tr>
            </thead>
            <tbody>
              {selection.states.map((snap) => {
                const s = resolveStateSlice(snap, timelineIndex, useTimeline);
                return (
                  <tr key={snap.code} className="border-b border-slate-200">
                    <td className="py-1 font-semibold">
                      {snap.name} ({snap.code})
                    </td>
                    <td className="py-1 text-slate-600">{snap.city}</td>
                    <td className="py-1 font-bold">{formatTemp(s.temperatureF, unit, true)}</td>
                    <td className="py-1">
                      {formatTemp(snap.current.tempHighF, unit)} /{' '}
                      {formatTemp(snap.current.tempLowF, unit)}
                    </td>
                    <td className="py-1">{getWmoInfo(s.weatherCode).shortLabel}</td>
                    <td className="py-1">
                      {formatWind(s.windSpeedMph, unit)} {degToCompass(s.windDirectionDeg)}
                    </td>
                    <td className="py-1">{Math.round(s.humidity)}%</td>
                    <td className={`py-1 ${s.precipitationMm >= TRACE_PRECIP_MM ? 'font-semibold text-blue-700' : ''}`}>
                      {formatPrecipRate(s.precipitationMm, unit)}
                    </td>
                    <td className={`py-1 ${s.precipitationTotalMm >= TRACE_PRECIP_MM ? 'font-semibold text-blue-700' : ''}`}>
                      {formatPrecip(s.precipitationTotalMm, unit)}
                    </td>
                    {isLive && (
                      <td className="py-1">{formatPrecipProb(s.precipitationProb) ?? '—'}</td>
                    )}
                    <td className="py-1">{snap.current.usAqi ?? '—'}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <div className="mt-4 border-t border-slate-300 pt-2 text-[9px] text-slate-500">
        Data sources: Open-Meteo Forecast, ERA5 Archive &amp; Air Quality (statewide metrics sampled
        at each state&apos;s primary city) • Alerts &amp; live radar: NOAA National Weather Service
        (api.weather.gov / MRMS). Generated by US Weather Station.
      </div>
    </div>
  );
});
