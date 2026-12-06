import { memo } from 'react';
import type {
  StateDetailResponse,
  StatesForecastResponse,
  TempUnit,
  TimeZoneMode,
  WeatherAlert,
  WeatherDatasetResponse,
} from '../../shared/types';
import {
  TRACE_PRECIP_MM,
  convertTemp,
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
  resolveExportContext,
  resolveForecastExportDetails,
} from '../utils/exporters';
import { FORECAST_METRIC_META } from '../utils/forecastSearch';
import { resolveStateSlice } from '../utils/scales';
import { formatTimestampLabel } from '../utils/time';

interface PrintSheetProps {
  scope: ExportScope;
  filter?: ExportFilterConfig;
  dataset: WeatherDatasetResponse | null;
  forecast?: StatesForecastResponse | null;
  detail: StateDetailResponse | null;
  alerts?: WeatherAlert[];
  unit: TempUnit;
  timelineIndex: number;
  useTimeline: boolean;
  timeZoneMode?: TimeZoneMode;
  referenceNow?: Date;
}

export const PrintSheet = memo(function PrintSheet({
  scope,
  filter = DEFAULT_EXPORT_FILTER,
  dataset,
  forecast = null,
  detail,
  alerts = [],
  unit,
  timelineIndex,
  useTimeline,
  timeZoneMode = 'local',
  referenceNow,
}: PrintSheetProps) {
  if (!dataset) return null;

  const resolvedNow = referenceNow ?? new Date();
  const { activeScope, showState, activeTimestamp, selection, stateAlerts, reportTitle } = resolveExportContext(
    dataset,
    scope,
    filter,
    detail,
    alerts,
    unit,
    timelineIndex,
    useTimeline,
    forecast,
    timeZoneMode,
    resolvedNow,
  );
  const forecastDetails =
    activeScope === 'custom' && filter.mode === 'temperature' && filter.tempSource === 'forecast'
      ? resolveForecastExportDetails(filter, forecast, unit, timeZoneMode, resolvedNow)
      : null;
  const forecastPreviewDate = forecastDetails?.previewSlot?.date;
  const formattedTime = formatTimestampLabel(activeTimestamp, timeZoneMode);
  const totalStatesCount = forecastDetails
    ? Object.keys(forecastDetails.forecast.states).length
    : Object.keys(dataset.states).length;
  const isLive = dataset.mode === 'live';
  const detailTotalPrecipMm = showState && detail ? Math.max(0, detail.current.precipitationTotalMm ?? 0) : 0;

  return (
    <div className="print-only bg-white text-slate-900">
      <div className="flex items-end justify-between gap-4 border-b-2 border-slate-900 pb-2.5">
        <div className="min-w-0">
          <div className="text-[9.5px] font-semibold tracking-widest text-slate-500 uppercase">
            US Weather Station • Meteorological Briefing
          </div>
          <h1 className="mt-0.5 text-xl leading-tight font-bold text-slate-900">{reportTitle}</h1>
          {!showState && selection.isFiltered && (
            <div className="mt-1 text-[11px] font-medium text-slate-600 tabular-nums">
              {selection.filterSummary ? `Filter: ${selection.filterSummary} • ` : ''}
              {selection.states.length} of {totalStatesCount}{' '}
              {selection.states.length === 1 ? 'state' : 'states'} included
            </div>
          )}
        </div>
        <div className="shrink-0 text-right text-[10.5px] leading-snug whitespace-nowrap text-slate-600 tabular-nums">
          {forecastDetails?.previewSlot ? (
            <>
              <div className="font-semibold text-slate-800">Swimming Creatures Forecast</div>
              <div>Target: {forecastDetails.previewSlot.label}</div>
              <div>
                Updated: {formatTimestampLabel(forecastDetails.forecast.fetchedAt, timeZoneMode)}
              </div>
            </>
          ) : (
            <>
              <div className="font-semibold text-slate-800">
                {dataset.mode === 'historical'
                  ? 'Historical Archive'
                  : useTimeline
                    ? 'Live Forecast Preview'
                    : 'Live Observations'}
              </div>
              <div>
                Window: {dataset.startDate} → {dataset.endDate}
              </div>
              <div>Snapshot: {formattedTime}</div>
            </>
          )}
        </div>
      </div>

      {showState && detail ? (
        <div className="mt-3 space-y-3">
          <div className="print-card grid grid-cols-4 gap-3 rounded-lg border border-slate-300 p-3">
            <div className="min-w-0">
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
            <div className="min-w-0">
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
            <div className="min-w-0">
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
            <div className="min-w-0">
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
            <table className="w-full text-left text-[11px] leading-tight tabular-nums">
              <thead>
                <tr className="border-b border-slate-300 text-[9.5px] font-bold text-slate-500 uppercase">
                  <th className="py-1 pr-2 pl-0 whitespace-nowrap">Date</th>
                  <th className="px-2 py-1 whitespace-nowrap">Condition</th>
                  <th className="px-2 py-1 text-right whitespace-nowrap">Low</th>
                  <th className="px-2 py-1 text-right whitespace-nowrap">High</th>
                  <th className="px-2 py-1 text-right whitespace-nowrap">Precip</th>
                  {isLive && <th className="px-2 py-1 text-right whitespace-nowrap">Chance</th>}
                  <th className="py-1 pr-0 pl-2 text-right whitespace-nowrap">Max Wind</th>
                </tr>
              </thead>
              <tbody>
                {detail.daily.map((d) => (
                  <tr key={d.date} className="border-b border-slate-200">
                    <td className="py-1 pr-2 pl-0 font-medium whitespace-nowrap">{d.date}</td>
                    <td className="px-2 py-1">{getWmoInfo(d.weatherCode).label}</td>
                    <td className="px-2 py-1 text-right whitespace-nowrap">
                      {formatTemp(d.tempMinF, unit, true)}
                    </td>
                    <td className="px-2 py-1 text-right font-semibold whitespace-nowrap">
                      {formatTemp(d.tempMaxF, unit, true)}
                    </td>
                    <td
                      className={`px-2 py-1 text-right whitespace-nowrap ${d.precipitationSumMm >= TRACE_PRECIP_MM ? 'font-semibold text-blue-700' : ''}`}
                    >
                      {formatPrecip(d.precipitationSumMm, unit)}
                    </td>
                    {isLive && (
                      <td className="px-2 py-1 text-right whitespace-nowrap">
                        {formatPrecipProb(d.precipitationProbMax) ?? '—'}
                      </td>
                    )}
                    <td className="py-1 pr-0 pl-2 text-right whitespace-nowrap">
                      {formatWind(d.windSpeedMaxMph, unit)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div>
            <h2 className="mb-1.5 text-xs font-bold tracking-wider text-slate-700 uppercase">
              Hourly Observations (24h Sample)
            </h2>
            <table className="w-full text-left text-[10.5px] leading-tight tabular-nums">
              <thead>
                <tr className="border-b border-slate-300 text-[9.5px] font-bold text-slate-500 uppercase">
                  <th className="py-1 pr-2 pl-0 whitespace-nowrap">Time</th>
                  <th className="px-1.5 py-1 text-right whitespace-nowrap">Temp</th>
                  <th className="py-1 pr-2 pl-1.5 text-right whitespace-nowrap">Feels</th>
                  <th className="px-2 py-1 whitespace-nowrap">Condition</th>
                  <th className="px-1.5 py-1 whitespace-nowrap">Wind</th>
                  <th className="px-1.5 py-1 text-right whitespace-nowrap">RH</th>
                  <th
                    className={`py-1 text-right whitespace-nowrap ${isLive ? 'px-1.5' : 'pr-0 pl-1.5'}`}
                  >
                    Precip
                  </th>
                  {isLive && <th className="py-1 pr-0 pl-1.5 text-right whitespace-nowrap">Chance</th>}
                </tr>
              </thead>
              <tbody>
                {detail.hourly.slice(0, 24).map((h) => (
                  <tr key={h.time} className="border-b border-slate-200">
                    <td className="py-0.5 pr-2 pl-0 whitespace-nowrap">{h.time.replace('T', ' ')}</td>
                    <td className="px-1.5 py-0.5 text-right font-semibold whitespace-nowrap">
                      {formatTemp(h.temperatureF, unit, true)}
                    </td>
                    <td className="py-0.5 pr-2 pl-1.5 text-right whitespace-nowrap">
                      {formatTemp(h.apparentTemperatureF, unit)}
                    </td>
                    <td className="px-2 py-0.5 whitespace-nowrap">
                      {getWmoInfo(h.weatherCode).shortLabel}
                    </td>
                    <td className="px-1.5 py-0.5 whitespace-nowrap">
                      {formatWind(h.windSpeedMph, unit)} {degToCompass(h.windDirectionDeg)}
                    </td>
                    <td className="px-1.5 py-0.5 text-right whitespace-nowrap">
                      {Math.round(h.humidity)}%
                    </td>
                    <td
                      className={`py-0.5 text-right whitespace-nowrap ${isLive ? 'px-1.5' : 'pr-0 pl-1.5'} ${h.precipitationMm >= TRACE_PRECIP_MM ? 'font-semibold text-blue-700' : ''}`}
                    >
                      {formatPrecipRate(h.precipitationMm, unit)}
                    </td>
                    {isLive && (
                      <td className="py-0.5 pr-0 pl-1.5 text-right whitespace-nowrap">
                        {formatPrecipProb(h.precipitationProb) ?? '—'}
                      </td>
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
      ) : forecastDetails && forecastPreviewDate ? (
        <div className="mt-3">
          <table className="w-full text-left text-[10px] leading-tight tabular-nums">
            <thead>
              <tr className="border-b-2 border-slate-400 text-[8.5px] font-bold tracking-[0.02em] text-slate-600 uppercase">
                <th className="py-1.5 pr-2 pl-0 whitespace-nowrap">State</th>
                <th className="px-1.5 py-1.5 whitespace-nowrap">City</th>
                <th className="px-1.5 py-1.5 text-right whitespace-nowrap">Hi / Lo</th>
                <th className="px-1.5 py-1.5 text-right whitespace-nowrap">Avg</th>
                <th className="px-2 py-1.5 whitespace-nowrap">Condition</th>
                <th className="px-1.5 py-1.5 whitespace-nowrap">Max Wind</th>
                <th className="px-1.5 py-1.5 text-right whitespace-nowrap">RH</th>
                <th className="px-1.5 py-1.5 text-right whitespace-nowrap">Precip</th>
                <th className="px-1.5 py-1.5 text-right whitespace-nowrap">Chance</th>
                <th className="py-1.5 pr-0 pl-1.5 text-right whitespace-nowrap">UV</th>
              </tr>
            </thead>
            <tbody>
              {forecastDetails.rows.map((row) => {
                const day = row.dayByDate[forecastPreviewDate];
                return (
                  <tr key={row.state.code} className="border-b border-slate-200">
                    <td className="py-1 pr-2 pl-0 font-semibold whitespace-nowrap">
                      {row.state.name} ({row.state.code})
                      {row.checks.length > 1 && (
                        <span className="ml-1 font-normal text-slate-500">
                          [
                          {row.checks
                            .filter((c) => c.matched)
                            .map(
                              (c) =>
                                `${c.dayShortLabel} ${FORECAST_METRIC_META[c.tempMetric].compactLabel} ${c.observedTemp ?? '—'}°`,
                            )
                            .join(', ')}
                          ]
                        </span>
                      )}
                    </td>
                    <td className="px-1.5 py-1 text-slate-600 whitespace-nowrap">{row.state.city}</td>
                    <td className="px-1.5 py-1 text-right font-bold whitespace-nowrap">
                      {day
                        ? `${formatTemp(day.tempMaxF, unit, true)} / ${formatTemp(day.tempMinF, unit)}`
                        : '—'}
                    </td>
                    <td className="px-1.5 py-1 text-right whitespace-nowrap">
                      {day ? `${convertTemp(day.tempMeanF, unit)}°${unit}` : '—'}
                    </td>
                    <td className="px-2 py-1 whitespace-nowrap">
                      {day ? getWmoInfo(day.weatherCode).shortLabel : '—'}
                    </td>
                    <td className="px-1.5 py-1 whitespace-nowrap">
                      {day
                        ? `${formatWind(day.windSpeedMaxMph, unit)} ${degToCompass(day.windDirectionDominantDeg)}`
                        : '—'}
                    </td>
                    <td className="px-1.5 py-1 text-right whitespace-nowrap">
                      {day && day.humidityMean !== null ? `${Math.round(day.humidityMean)}%` : '—'}
                    </td>
                    <td
                      className={`px-1.5 py-1 text-right whitespace-nowrap ${day && day.precipitationSumMm >= TRACE_PRECIP_MM ? 'font-semibold text-blue-700' : ''}`}
                    >
                      {day ? formatPrecip(day.precipitationSumMm, unit) : '—'}
                    </td>
                    <td className="px-1.5 py-1 text-right whitespace-nowrap">
                      {day ? (formatPrecipProb(day.precipitationProbMax) ?? '—') : '—'}
                    </td>
                    <td className="py-1 pr-0 pl-1.5 text-right whitespace-nowrap">
                      {day && day.uvIndexMax !== null
                        ? day.uvIndexMax.toFixed(1).replace(/\.0$/, '')
                        : '—'}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="mt-3">
          <table className="w-full text-left text-[10px] leading-tight tabular-nums">
            <thead>
              <tr className="border-b-2 border-slate-400 text-[8.5px] font-bold tracking-[0.02em] text-slate-600 uppercase">
                <th className="py-1.5 pr-2 pl-0 whitespace-nowrap">State</th>
                <th className="px-1.5 py-1.5 whitespace-nowrap">City</th>
                <th className="px-1.5 py-1.5 text-right whitespace-nowrap">Temp</th>
                <th className="py-1.5 pr-2 pl-1.5 text-right whitespace-nowrap">Hi/Lo</th>
                <th className="px-2 py-1.5 whitespace-nowrap">Condition</th>
                <th className="px-1.5 py-1.5 whitespace-nowrap">Wind</th>
                <th className="px-1.5 py-1.5 text-right whitespace-nowrap">RH</th>
                <th className="px-1.5 py-1.5 text-right whitespace-nowrap">Precip</th>
                <th className="px-1.5 py-1.5 text-right whitespace-nowrap">
                  {isLive ? 'Today' : 'Total'}
                </th>
                {isLive && <th className="px-1.5 py-1.5 text-right whitespace-nowrap">Chance</th>}
                <th className="py-1.5 pr-0 pl-1.5 text-right whitespace-nowrap">AQI</th>
              </tr>
            </thead>
            <tbody>
              {selection.states.map((snap) => {
                const s = resolveStateSlice(snap, timelineIndex, useTimeline);
                return (
                  <tr key={snap.code} className="border-b border-slate-200">
                    <td className="py-1 pr-2 pl-0 font-semibold whitespace-nowrap">
                      {snap.name} ({snap.code})
                    </td>
                    <td className="px-1.5 py-1 text-slate-600 whitespace-nowrap">{snap.city}</td>
                    <td className="px-1.5 py-1 text-right font-bold whitespace-nowrap">
                      {formatTemp(s.temperatureF, unit, true)}
                    </td>
                    <td className="py-1 pr-2 pl-1.5 text-right whitespace-nowrap">
                      {formatTemp(snap.current.tempHighF, unit)}/
                      {formatTemp(snap.current.tempLowF, unit)}
                    </td>
                    <td className="px-2 py-1 whitespace-nowrap">
                      {getWmoInfo(s.weatherCode).shortLabel}
                    </td>
                    <td className="px-1.5 py-1 whitespace-nowrap">
                      {formatWind(s.windSpeedMph, unit)} {degToCompass(s.windDirectionDeg)}
                    </td>
                    <td className="px-1.5 py-1 text-right whitespace-nowrap">
                      {Math.round(s.humidity)}%
                    </td>
                    <td
                      className={`px-1.5 py-1 text-right whitespace-nowrap ${s.precipitationMm >= TRACE_PRECIP_MM ? 'font-semibold text-blue-700' : ''}`}
                    >
                      {formatPrecipRate(s.precipitationMm, unit)}
                    </td>
                    <td
                      className={`px-1.5 py-1 text-right whitespace-nowrap ${s.precipitationTotalMm >= TRACE_PRECIP_MM ? 'font-semibold text-blue-700' : ''}`}
                    >
                      {formatPrecip(s.precipitationTotalMm, unit)}
                    </td>
                    {isLive && (
                      <td className="px-1.5 py-1 text-right whitespace-nowrap">
                        {formatPrecipProb(s.precipitationProb) ?? '—'}
                      </td>
                    )}
                    <td className="py-1 pr-0 pl-1.5 text-right whitespace-nowrap">
                      {snap.current.usAqi ?? '—'}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <div className="mt-3 border-t border-slate-300 pt-2 text-[9px] text-slate-500">
        Data sources: Open-Meteo Forecast, ERA5 Archive &amp; Air Quality (statewide metrics sampled
        at each state&apos;s primary city) • Alerts &amp; live radar: NOAA National Weather Service
        (api.weather.gov / MRMS). Generated by US Weather Station.
      </div>
    </div>
  );
});
