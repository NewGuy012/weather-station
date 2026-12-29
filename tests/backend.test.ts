import { describe, expect, test } from 'bun:test';
import { type GeoPermissibleObjects, geoContains } from 'd3-geo';
import { getUsStateFeatures } from '../src/client/utils/mapGeometry';
import {
  fetchBoundedJson,
  fetchNoRedirect,
  getUpstreamRetryDelayMs,
  isRateLimitError,
} from '../src/server/providers/http';
import { parseNwsAlerts } from '../src/server/providers/nws';
import {
  type OpenMeteoLocationPayload,
  assembleStatesDataset,
  assembleStatesForecastDataset,
  buildCityBatchDataset,
  buildStateDetailFromPayloads,
  computeTimelineStride,
  ensureUtcIso,
  fetchAllStatesForecast,
  fetchAllStatesLive,
  fetchStateDetail,
} from '../src/server/providers/openMeteo';
import { isValidPngBytes, parseNoaaCapabilitiesTimes } from '../src/server/providers/radar';
import {
  CLIMATE_NORMALS_PERIOD,
  CLIMATE_NORMALS_PERIOD_LABEL,
  computeTempAnomalyF,
  getExpectedNormalTempF,
} from '../src/shared/climateNormals';
import normalsJson from '../src/shared/climateNormals.json';
import { buildHistoricalRadarFrames, formatRadarFrameLabel } from '../src/shared/radar';
import { STATE_BY_CODE, US_STATES, findStateCity } from '../src/shared/states';
import { TOP_CITIES_BY_STATE } from '../src/shared/topCities';
import {
  compareWeatherAlerts,
  convertTempDelta,
  degToCompass,
  fToC,
  formatPrecip,
  formatPrecipCompact,
  formatPrecipDisplay,
  formatPrecipProb,
  formatPrecipRate,
  formatTemp,
  formatTempDelta,
  formatUv,
} from '../src/shared/units';
import { getWmoInfo } from '../src/shared/wmoCodes';
import { expectRejection, requestUrl, withMutedConsole } from './helpers';

function makeLocationPayload(
  lat: number,
  lon: number,
  temps: (number | null)[],
  extra?: Partial<OpenMeteoLocationPayload>,
): OpenMeteoLocationPayload {
  const finiteTemps = temps.filter((t): t is number => t !== null);
  const maxTemp = finiteTemps.length ? Math.max(...finiteTemps) : 0;
  const minTemp = finiteTemps.length ? Math.min(...finiteTemps) : 0;
  return {
    latitude: lat,
    longitude: lon,
    timezone: 'GMT',
    hourly: {
      time: ['2026-11-15T00:00', '2026-11-15T01:00', '2026-11-15T02:00'],
      temperature_2m: temps,
      relative_humidity_2m: [70, 68, 65],
      precipitation: [0, 0.2, 0],
      precipitation_probability: [10, 55, 90],
      wind_speed_10m: [5, 7, 9],
      wind_direction_10m: [180, 190, 200],
      weather_code: [0, 61, 71],
    },
    daily: {
      time: ['2026-11-15'],
      temperature_2m_max: [maxTemp + 2],
      temperature_2m_min: [minTemp - 2],
      precipitation_sum: [4.6],
      precipitation_probability_max: [85],
    },
    ...extra,
  };
}

describe('Registries & 1991–2020 Climate Normals', () => {
  test('contains 50 unique states, 10 bounded cities per state, and valid 12-month climate normals', () => {
    expect(US_STATES).toHaveLength(50);
    expect(new Set(US_STATES.map((s) => s.code)).size).toBe(50);
    expect(new Set(US_STATES.map((s) => s.fips)).size).toBe(50);
    expect(CLIMATE_NORMALS_PERIOD).toBe('1991-2020');

    const byFips = new Map(
      getUsStateFeatures().map((f) => [String(f.id ?? '').padStart(2, '0'), f]),
    );
    const normalsMap = normalsJson.states as unknown as Record<string, [number, number][]>;
    expect(Object.keys(normalsMap)).toHaveLength(50);

    for (const st of US_STATES) {
      expect(st.cities.length).toBeGreaterThanOrEqual(2);
      const cities = TOP_CITIES_BY_STATE[st.code] ?? [];
      expect(cities).toHaveLength(10);
      expect(new Set(cities.map((c) => c.name)).size).toBe(10);

      const feat = byFips.get(st.fips);
      expect(feat).toBeDefined();
      for (let i = 0; i < cities.length; i++) {
        const city = cities[i]!;
        expect(city.rank).toBe(i + 1);
        expect(city.population).toBeGreaterThan(0);
        if (i > 0) expect(city.population).toBeLessThanOrEqual(cities[i - 1]!.population);
        expect(geoContains(feat as unknown as GeoPermissibleObjects, [city.lon, city.lat])).toBe(
          true,
        );
      }

      const pairs = normalsMap[st.code];
      expect(pairs).toHaveLength(12);
      for (const [hi, lo] of pairs!) {
        expect(hi).toBeGreaterThan(lo);
        expect(hi).toBeLessThan(125);
        expect(lo).toBeGreaterThan(-30);
      }
    }

    const decEnd = getExpectedNormalTempF('TX', '2024-12-31T23:00:00Z')!;
    const janStart = getExpectedNormalTempF('TX', '2025-01-01T00:00:00Z')!;
    expect(Math.abs(decEnd.dailyMeanF - janStart.dailyMeanF)).toBeLessThan(0.2);

    const phxAfternoon = getExpectedNormalTempF('AZ', '2023-07-16T15:00', -112.07)!;
    const phxPredawn = getExpectedNormalTempF('AZ', '2023-07-16T03:00', -112.07)!;
    expect(Math.abs(phxAfternoon.normalF - phxAfternoon.dailyHighF)).toBeLessThan(0.2);
    expect(Math.abs(phxPredawn.normalF - phxPredawn.dailyLowF)).toBeLessThan(0.2);

    const laAfternoon = getExpectedNormalTempF('CA', '2023-07-16T23:00Z')!;
    const laNight = getExpectedNormalTempF('CA', '2023-07-16T11:00Z')!;
    expect(laAfternoon.normalF).toBeGreaterThan(laNight.normalF + 12);

    expect(getExpectedNormalTempF('__proto__', '2024-07-15T12:00Z')).toBeNull();
    expect(getExpectedNormalTempF('CA', '2024-02-31T12:00')).toBeNull();
    expect(computeTempAnomalyF(95, 'toString', '2024-07-15T12:00Z')).toBeNull();
  });
});

describe('Providers & Shared Utilities', () => {
  test('parses Open-Meteo batches, falls back on missing temps, and backfills partial chunks', async () => {
    expect(ensureUtcIso('2026-11-15T12:00')).toBe('2026-11-15T12:00Z');
    expect(ensureUtcIso('2026-11-15T12:00Z')).toBe('2026-11-15T12:00Z');
    expect(computeTimelineStride(48)).toBe(1);
    expect(computeTimelineStride(96)).toBe(2);
    expect(computeTimelineStride(120)).toBe(3);

    const hist = assembleStatesDataset(
      [
        {
          items: US_STATES.slice(0, 2),
          locations: [
            makeLocationPayload(33.52, -86.81, [60, 62, 64]),
            makeLocationPayload(61.22, -149.9, [22, 21, 20]),
          ],
          aqLocations: [
            null,
            {
              hourly: {
                time: ['2026-11-15T00:00', '2026-11-15T01:00', '2026-11-15T02:00'],
                us_aqi: [18, 20, 19],
                uv_index: [0, 1, 0],
              },
            },
          ],
        },
      ],
      {
        mode: 'historical',
        source: 'open-meteo-archive',
        startDate: '2026-11-15',
        endDate: '2026-11-15',
        defaultFrameIndex: 1,
      },
    );
    expect(hist.timelineHours).toEqual([
      '2026-11-15T00:00Z',
      '2026-11-15T01:00Z',
      '2026-11-15T02:00Z',
    ]);
    expect(hist.states.AL?.current.temperatureF).toBe(62);
    expect(hist.states.AL?.current.precipitationTotalMm).toBe(4.6);
    expect(hist.states.AL?.current.precipitationProbMax).toBeNull();
    expect(hist.states.AK?.current.usAqi).toBe(20);
    expect(hist.states.AK?.timeline[2]?.weatherCode).toBe(71);
    expect(hist.states.AK?.timeline[1]?.precipitationProb).toBe(55);

    const live = buildCityBatchDataset(
      [
        makeLocationPayload(34.05, -118.24, [72, 69, 65], {
          current: {
            time: '2026-11-15T00:15',
            temperature_2m: 72,
            relative_humidity_2m: 45,
            apparent_temperature: 71,
            precipitation: 0,
            weather_code: 1,
            wind_speed_10m: 6,
            wind_direction_10m: 260,
          },
        }),
      ],
      [{ current: { us_aqi: 44, uv_index: 4 } }],
      (TOP_CITIES_BY_STATE.CA ?? []).slice(0, 1),
      { code: 'CA', name: 'California' },
      { mode: 'live', startDate: '2026-11-15', endDate: '2026-11-17' },
    );
    expect(live.cities[0]?.name).toBe('Los Angeles');
    expect(live.cities[0]?.current.usAqi).toBe(44);
    expect(live.cities[0]?.current.precipitationProb).toBe(10);
    expect(live.cities[0]?.current.precipitationProbMax).toBe(85);
    expect(live.cities[0]?.timeline[2]?.precipitationProb).toBe(90);

    const alFallback = makeLocationPayload(33.52, -86.81, [58, 63, 66], {
      current: {
        time: '2026-11-15T01:15',
        temperature_2m: null,
        relative_humidity_2m: null,
        wind_speed_10m: 8,
      },
    });
    const invalidAk = makeLocationPayload(61.22, -149.9, [null, null, null], {
      current: { time: '2026-11-15T01:15', temperature_2m: null },
    });
    const partial = assembleStatesDataset(
      [
        {
          items: US_STATES.slice(0, 2),
          locations: [alFallback, invalidAk],
          aqLocations: [null, null],
        },
      ],
      {
        mode: 'live',
        source: 'open-meteo-forecast',
        startDate: '2026-11-15',
        endDate: '2026-11-17',
      },
    );
    expect(partial.states.AL?.current.temperatureF).toBe(63);
    expect(partial.states.AL?.current.humidity).toBe(68);
    expect(partial.states.AK).toBeUndefined();
    expect(partial.warnings).toContain('partial-data');

    const caMeta = STATE_BY_CODE.CA!;
    const detail = buildStateDetailFromPayloads(
      makeLocationPayload(caMeta.lat, caMeta.lon, [60, 62, 65], {
        daily: {
          time: ['2026-11-15', '2026-11-16'],
          temperature_2m_max: [62, 74],
          temperature_2m_min: [48, 39],
          precipitation_sum: [1.5, 3.1],
        },
      }),
      {
        hourly: {
          time: ['2026-11-15T02:00', '2026-11-15T03:00'],
          us_aqi: [92, 41],
          uv_index: [6.4, 2.0],
        },
      },
      {
        meta: caMeta,
        city: { name: caMeta.primaryCity, lat: caMeta.lat, lon: caMeta.lon },
        mode: 'historical',
        isHistorical: true,
        startDate: '2026-11-15',
        endDate: '2026-11-16',
        aqUnavailable: true,
      },
    );
    expect(detail.current.tempHighF).toBe(74);
    expect(detail.current.tempLowF).toBe(39);
    expect(detail.current.precipitationTotalMm).toBe(4.6);
    expect(detail.hourly[0]?.uvIndex).toBeNull();
    expect(detail.hourly[2]?.uvIndex).toBe(6.4);
    expect(detail.warnings).toContain('aq-unavailable');

    let detailRateErr: unknown;
    try {
      buildStateDetailFromPayloads(
        {
          error: true,
          reason: 'Hourly API request limit exceeded',
        } as unknown as OpenMeteoLocationPayload,
        null,
        {
          meta: caMeta,
          city: { name: caMeta.primaryCity, lat: caMeta.lat, lon: caMeta.lon },
          mode: 'live',
          isHistorical: false,
          startDate: '2026-11-15',
          endDate: '2026-11-16',
          aqUnavailable: false,
        },
      );
    } catch (err) {
      detailRateErr = err;
    }
    expect(isRateLimitError(detailRateErr)).toBe(true);

    const origFetch = globalThis.fetch;
    const prevDataset = assembleStatesDataset(
      [
        {
          items: US_STATES,
          locations: US_STATES.map((s) =>
            makeLocationPayload(s.lat, s.lon, [55, 56, 57], {
              current: { time: '2026-11-15T01:00', temperature_2m: 56 },
            }),
          ),
          aqLocations: US_STATES.map(() => null),
        },
      ],
      {
        mode: 'live',
        source: 'open-meteo-forecast',
        startDate: '2026-11-15',
        endDate: '2026-11-17',
      },
    );

    await withMutedConsole(async () => {
      try {
        let inFlightNow = 0;
        let maxInFlight = 0;
        let aqBatchCalls = 0;
        const batchCurrentFields: string[] = [];
        const batchDailyFields: string[] = [];
        globalThis.fetch = (async (input: RequestInfo | URL) => {
          inFlightNow += 1;
          maxInFlight = Math.max(maxInFlight, inFlightNow);
          try {
            const urlObj = new URL(requestUrl(input));
            const lats = (urlObj.searchParams.get('latitude') ?? '').split(',').filter(Boolean);
            await Promise.resolve();
            if (urlObj.hostname === 'air-quality-api.open-meteo.com') {
              aqBatchCalls += 1;
              return new Response('fail', { status: 400 });
            }
            if (lats.length === 16) {
              return new Response('fail', { status: 400 });
            }
            batchCurrentFields.push(urlObj.searchParams.get('current') ?? '');
            batchDailyFields.push(urlObj.searchParams.get('daily') ?? '');
            return Response.json(
              lats.map((latStr, idx) =>
                makeLocationPayload(Number(latStr), -90 - idx, [71, 72, 73], {
                  current: { time: '2026-11-15T01:00', temperature_2m: 71, wind_speed_10m: 5 },
                }),
              ),
            );
          } finally {
            inFlightNow -= 1;
          }
        }) as unknown as typeof fetch;

        const merged = await fetchAllStatesLive(prevDataset.states);
        expect(Object.keys(merged.states)).toHaveLength(50);
        expect(merged.states[US_STATES[0]!.code]?.current.temperatureF).toBe(71);
        expect(merged.states[US_STATES[49]!.code]?.current.temperatureF).toBe(56);
        expect(merged.warnings).toEqual(['partial-data', 'aq-unavailable']);
        expect(aqBatchCalls).toBe(2);
        expect(maxInFlight).toBeLessThanOrEqual(4);
        expect(batchCurrentFields[0]).not.toContain('dew_point_2m');
        expect(batchCurrentFields[0]).not.toContain('surface_pressure');
        expect(batchCurrentFields[0]).not.toContain('wind_gusts_10m');
        expect(batchDailyFields[0]).not.toContain('sunrise');

        globalThis.fetch = ((input: RequestInfo | URL) => {
          const urlObj = new URL(requestUrl(input));
          const lats = (urlObj.searchParams.get('latitude') ?? '').split(',').filter(Boolean);
          if (urlObj.hostname === 'air-quality-api.open-meteo.com') {
            return Promise.resolve(Response.json([{ current: { us_aqi: 42, uv_index: 3 } }]));
          }
          return Promise.resolve(
            Response.json(
              lats.map((latStr, idx) =>
                makeLocationPayload(Number(latStr), -90 - idx, [71, 72, 73]),
              ),
            ),
          );
        }) as unknown as typeof fetch;
        const aqMismatch = await fetchAllStatesLive();
        expect(aqMismatch.states[US_STATES[0]!.code]?.current.usAqi).toBeNull();
        expect(aqMismatch.warnings).toContain('aq-unavailable');

        let detailCurrentParam = '';
        let detailDailyParam = '';
        globalThis.fetch = ((input: RequestInfo | URL) => {
          const urlObj = new URL(requestUrl(input));
          if (urlObj.hostname === 'air-quality-api.open-meteo.com') {
            return Promise.resolve(Response.json({ current: { us_aqi: 25, uv_index: 3 } }));
          }
          detailCurrentParam = urlObj.searchParams.get('current') ?? '';
          detailDailyParam = urlObj.searchParams.get('daily') ?? '';
          return Promise.resolve(Response.json(makeLocationPayload(34.05, -118.24, [70, 71, 72])));
        }) as unknown as typeof fetch;
        await fetchStateDetail({ code: 'CA', mode: 'live' });
        expect(detailCurrentParam).toContain('dew_point_2m');
        expect(detailCurrentParam).toContain('surface_pressure');
        expect(detailCurrentParam).toContain('wind_gusts_10m');
        expect(detailDailyParam).toContain('sunrise');

        let rateLimitedWeatherCalls = 0;
        const resetSec = Math.floor(Date.now() / 1000) + 42;
        globalThis.fetch = ((input: RequestInfo | URL) => {
          const urlObj = new URL(requestUrl(input));
          if (urlObj.hostname === 'air-quality-api.open-meteo.com') {
            return Promise.resolve(Response.json({ current: { us_aqi: 20 } }));
          }
          rateLimitedWeatherCalls += 1;
          return Promise.resolve(
            new Response('rate limited', {
              status: 429,
              headers: { 'X-RateLimit-Reset': String(resetSec) },
            }),
          );
        }) as unknown as typeof fetch;

        const batchErr = await expectRejection(fetchAllStatesLive());
        expect(rateLimitedWeatherCalls).toBe(2);
        expect(isRateLimitError(batchErr)).toBe(true);
        expect(getUpstreamRetryDelayMs(batchErr)).toBeGreaterThan(20_000);

        const forecastUnit = assembleStatesForecastDataset(
          [
            {
              items: US_STATES.slice(0, 2),
              locations: [
                {
                  latitude: 33.52,
                  longitude: -86.81,
                  timezone: 'America/Chicago',
                  daily: {
                    time: ['2026-12-04', '2026-12-05', '2026-12-06', '2026-12-07', '2026-12-08'],
                    temperature_2m_max: [65, 70, 74, 80, 86],
                    temperature_2m_min: [45, 48, 52, 56, 62],
                    temperature_2m_mean: [55, null, 63, 68, 74],
                    apparent_temperature_max: [64, null, 75, 82, 89],
                    apparent_temperature_min: [44, 47, null, 55, 61],
                    weather_code: [0, 1, 2, 61, 0],
                    precipitation_sum: [0, 0, 1.2, 8.4, 0],
                    precipitation_probability_max: [5, 10, 40, 80, 10],
                    wind_speed_10m_max: [8, 10, 14, 18, 9],
                    wind_direction_10m_dominant: [180, 200, 225, 270, 310],
                    relative_humidity_2m_mean: [55, 60, 72, 85, 50],
                    uv_index_max: [4, 5, 4, 2, 6],
                  },
                },
                {
                  latitude: 61.22,
                  longitude: -149.9,
                  timezone: 'America/Anchorage',
                  daily: {
                    time: ['2026-12-05', '2026-12-06', '2026-12-07', '2026-12-08'],
                    temperature_2m_max: [20, 22, 24, 26],
                    temperature_2m_min: [10, 12, 14, 16],
                  },
                },
              ],
            },
          ],
          { hasRejectedChunk: true },
        );
        expect(forecastUnit.dates).toEqual([
          '2026-12-05',
          '2026-12-06',
          '2026-12-07',
          '2026-12-08',
        ]);
        expect(forecastUnit.states.AL?.timezone).toBe('America/Chicago');
        expect(forecastUnit.states.AL?.days[1]?.tempMeanF).toBe(59);
        expect(forecastUnit.states.AL?.days[1]?.apparentTempMaxF).toBe(70);
        expect(forecastUnit.states.AK?.days[0]?.windDirectionDominantDeg).toBe(0);
        expect(forecastUnit.warnings).toContain('partial-data');

        let fcMaxInFlight = 0;
        let fcInFlight = 0;
        const fcUrls: URL[] = [];
        globalThis.fetch = (async (input: RequestInfo | URL) => {
          fcInFlight += 1;
          fcMaxInFlight = Math.max(fcMaxInFlight, fcInFlight);
          try {
            const urlObj = new URL(requestUrl(input));
            fcUrls.push(urlObj);
            const lats = (urlObj.searchParams.get('latitude') ?? '').split(',').filter(Boolean);
            await Promise.resolve();
            return Response.json(
              lats.map((latStr) => ({
                latitude: Number(latStr),
                longitude: -95,
                timezone: 'America/Chicago',
                daily: {
                  time: [
                    '2026-12-04',
                    '2026-12-05',
                    '2026-12-06',
                    '2026-12-07',
                    '2026-12-08',
                    '2026-12-09',
                  ],
                  temperature_2m_max: [62, 68, 72, 78, 86, 84],
                  temperature_2m_min: [42, 46, 50, 54, 60, 58],
                  temperature_2m_mean: [52, 57, 61, 66, 73, 71],
                  precipitation_sum: [0, 0, 0, 2, 0, 0],
                  precipitation_probability_max: [10, 15, 20, 60, 10, 10],
                  wind_speed_10m_max: [10, 11, 12, 15, 9, 8],
                  wind_direction_10m_dominant: [180, 190, 200, 210, 220, 230],
                  relative_humidity_2m_mean: [50, 55, 60, 75, 52, 48],
                  uv_index_max: [4, 5, 5, 3, 6, 6],
                  weather_code: [0, 1, 2, 61, 0, 1],
                },
              })),
            );
          } finally {
            fcInFlight -= 1;
          }
        }) as unknown as typeof fetch;

        const fcRes = await fetchAllStatesForecast();
        expect(Object.keys(fcRes.states)).toHaveLength(50);
        expect(fcMaxInFlight).toBeLessThanOrEqual(2);
        expect(fcUrls).toHaveLength(3);
        expect(fcUrls.every((u) => u.hostname === 'api.open-meteo.com')).toBe(true);
        expect(fcUrls[0]?.searchParams.get('timezone')).toBe('auto');
        expect(fcUrls[0]?.searchParams.get('past_days')).toBe('1');
        expect(fcUrls[0]?.searchParams.get('forecast_days')).toBe('5');
        expect(fcUrls[0]?.searchParams.get('daily')).toContain('temperature_2m_mean');
        expect(fcUrls[0]?.searchParams.get('daily')).toContain('relative_humidity_2m_mean');

        let fcRateCalls = 0;
        globalThis.fetch = (() => {
          fcRateCalls += 1;
          return Promise.resolve(
            new Response('rate limited', {
              status: 429,
              headers: { 'X-RateLimit-Reset': String(resetSec) },
            }),
          );
        }) as unknown as typeof fetch;
        const fcErr = await expectRejection(fetchAllStatesForecast());
        expect(fcRateCalls).toBe(2);
        expect(isRateLimitError(fcErr)).toBe(true);
      } finally {
        globalThis.fetch = origFetch;
      }
    });
  });

  test('parses NWS alerts safely, validates NOAA radar & PNG headers, and formats units', () => {
    const parsed = parseNwsAlerts({
      features: [
        {
          id: 'a1',
          type: 'Feature',
          geometry: { type: 'Point', coordinates: [-122, 37] },
          properties: {
            id: 'a1',
            event: 'Wind Advisory',
            severity: 'Minor',
            description: 'x'.repeat(5000),
            headline: 12345 as unknown as string,
            geocode: { UGC: ['CAZ006', 'PKZ999'] },
          },
        },
        {
          id: 'a2',
          type: 'Feature',
          geometry: {
            type: 'Polygon',
            coordinates: [
              [
                [0, 0],
                [1, 0],
                [1, 1],
                [0, 0],
              ],
            ],
            extraProp: 'strip-me',
          } as unknown as { type: string; coordinates: unknown },
          properties: {
            id: 'a2',
            event: 'Tornado Warning',
            severity: 'Extreme',
            geocode: { UGC: ['OKC109', 'CAZ006'] },
          },
        },
        {
          id: 'a3',
          type: 'Feature',
          geometry: {
            type: 'GeometryCollection',
            geometries: [
              { type: 'Point', coordinates: [-97, 35] },
              {
                type: 'Polygon',
                coordinates: [
                  [
                    [0, 0],
                    [2, 0],
                    [2, 2],
                    [0, 0],
                  ],
                ],
                evil: 1,
              },
            ],
          },
          properties: {
            id: 'a3',
            event: 'Flood Warning',
            severity: 'Severe',
            geocode: { UGC: ['TXC001'] },
          },
        },
        {
          id: 'a4',
          type: 'Feature',
          geometry: {
            type: 'GeometryCollection',
            geometries: [
              {
                type: 'GeometryCollection',
                geometries: [
                  {
                    type: 'GeometryCollection',
                    geometries: [
                      {
                        type: 'GeometryCollection',
                        geometries: [
                          {
                            type: 'GeometryCollection',
                            geometries: [
                              {
                                type: 'Polygon',
                                coordinates: [
                                  [
                                    [0, 0],
                                    [1, 0],
                                    [1, 1],
                                    [0, 0],
                                  ],
                                ],
                              },
                            ],
                          },
                        ],
                      },
                    ],
                  },
                ],
              },
            ],
          },
          properties: {
            id: 'a4',
            event: 'Deep Alert',
            severity: 'Minor',
            geocode: { UGC: ['TXC001'] },
          },
        },
      ],
    });
    expect(parsed.totalActive).toBe(4);
    expect(parsed.byState.CA?.map((a) => a.event)).toEqual(['Tornado Warning', 'Wind Advisory']);
    expect(parsed.byState.CA?.[1]?.description.length).toBe(800);
    expect(parsed.byState.CA?.[1]?.headline).toBe('Wind Advisory');
    expect(parsed.byState.OK).toHaveLength(1);
    expect(parsed.featuresGeoJson.features).toHaveLength(2);
    expect('extraProp' in parsed.featuresGeoJson.features[0]!.geometry).toBe(false);
    const gcGeom = parsed.featuresGeoJson.features[1]!.geometry as {
      geometries?: Array<Record<string, unknown>>;
    };
    expect(gcGeom.geometries).toHaveLength(1);
    expect(gcGeom.geometries?.[0]?.type).toBe('Polygon');
    expect('evil' in (gcGeom.geometries?.[0] ?? {})).toBe(false);

    const xml =
      '<Dimension name="time">2026-11-25T01:00:09.000Z,2026-11-25T01:00:20.000Z,not-a-ts,2026-11-25T01:14:55.000Z</Dimension>';
    expect(parseNoaaCapabilitiesTimes(xml, 2)).toEqual([
      '2026-11-25T01:00:00Z',
      '2026-11-25T01:15:00Z',
    ]);
    expect(parseNoaaCapabilitiesTimes(xml, 1)).toEqual(['2026-11-25T01:15:00Z']);
    const hist = buildHistoricalRadarFrames('2024-01-14T18:00:00Z', 6);
    expect(hist.frames).toHaveLength(6);
    expect(hist.frames[5]?.timestamp).toBe('2024-01-14T18:00:00Z');

    expect(isValidPngBytes(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe(
      true,
    );
    expect(isValidPngBytes(new Uint8Array([0x3c, 0x68, 0x74, 0x6d, 0x6c, 0x3e, 0x00, 0x00]))).toBe(
      false,
    );

    expect(Math.round(fToC(32))).toBe(0);
    expect(formatTemp(77, 'C', true)).toBe('25°C');
    expect(convertTempDelta(18, 'C')).toBe(10);
    expect(Object.is(convertTempDelta(-0.2, 'C'), -0)).toBe(false);
    expect(formatTempDelta(18, 'C', true)).toBe('+10°C');
    expect(formatTempDelta(-0.2, 'C')).toBe('0°');
    expect(formatPrecipDisplay(0.1, 'F')).toBe('<0.01');
    expect(formatPrecipDisplay(0.02, 'F')).toBe('0');
    expect(formatPrecipRate(0.1, 'F')).toBe('<0.01 in/h');
    expect(formatPrecip(2.54, 'C')).toBe('2.5 mm');
    expect(formatPrecipCompact(0.1, 'F')).toBe('<.01"');
    expect(formatPrecipProb(67.6)).toBe('68%');
    expect(formatPrecipProb(null)).toBeNull();
    expect(formatUv(3.0)).toBe('3');
    expect(formatUv(7.4)).toBe('7.4');
    expect(degToCompass(225)).toBe('SW');
    expect(getWmoInfo(95).category).toBe('thunderstorm');
    expect(
      compareWeatherAlerts(
        { severity: 'Severe', effective: '2026-12-02T13:00:00-05:00', event: 'EST Alert' },
        { severity: 'Severe', effective: '2026-12-02T11:00:00-08:00', event: 'PST Alert' },
      ),
    ).toBeGreaterThan(0);
    expect(formatRadarFrameLabel('2026-12-02T00:05:00Z')).toBe('00:05 UTC');
    const offsetHist = buildHistoricalRadarFrames('2024-01-15T12:00:00-05:00', 2);
    expect(offsetHist.frames[1]?.timestamp).toBe('2024-01-15T17:00:00Z');
    expect(getExpectedNormalTempF('NY', '2026-02-30T12:00:00Z')).toBeNull();
    expect(formatPrecipDisplay(9.96, 'C')).toBe('10');
    expect(formatPrecipCompact(9.96, 'C')).toBe('10mm');
  });

  test('retries transient 429/503 responses, refuses redirects/4xx/invalid JSON, and cancels oversized bodies', async () => {
    const origFetch = globalThis.fetch;
    await withMutedConsole(async () => {
      try {
        let calls = 0;
        globalThis.fetch = (() => {
          calls += 1;
          if (calls === 1)
            return Promise.resolve(
              new Response('rate', { status: 429, headers: { 'Retry-After': '0' } }),
            );
          if (calls === 2) return Promise.resolve(new Response('down', { status: 503 }));
          return Promise.resolve(Response.json({ ok: true }));
        }) as unknown as typeof fetch;

        const ok = await fetchBoundedJson<{ ok: boolean }>('https://example.test/weather', {
          timeoutMs: 2000,
          maxBytes: 1024,
          label: 'Test',
          retries: 2,
          retryBaseDelayMs: 5,
        });
        expect(ok.ok).toBe(true);
        expect(calls).toBe(3);

        let fastFailCalls = 0;
        const resetEpochSec = Math.floor(Date.now() / 1000) + 35;
        globalThis.fetch = (() => {
          fastFailCalls += 1;
          return Promise.resolve(
            new Response('rate', {
              status: 429,
              headers: { 'X-RateLimit-Reset': String(resetEpochSec) },
            }),
          );
        }) as unknown as typeof fetch;
        const rlErr = await expectRejection(
          fetchBoundedJson('https://example.test/ratelimit', {
            timeoutMs: 2000,
            maxBytes: 1024,
            label: 'Test',
            retries: 2,
            retryBaseDelayMs: 5,
          }),
        );
        expect(fastFailCalls).toBe(1);
        expect(isRateLimitError(rlErr)).toBe(true);
        expect(getUpstreamRetryDelayMs(rlErr)).toBeGreaterThan(20_000);

        let redirCalls = 0;
        globalThis.fetch = (() => {
          redirCalls += 1;
          return Promise.resolve(
            new Response(null, { status: 302, headers: { Location: 'https://evil.test/' } }),
          );
        }) as unknown as typeof fetch;
        expect(
          String(
            await expectRejection(
              fetchNoRedirect('https://example.test/redir', {
                timeoutMs: 2000,
                label: 'Test',
                retries: 2,
                retryBaseDelayMs: 5,
              }),
            ),
          ),
        ).toMatch(/redirect/i);
        expect(redirCalls).toBe(1);

        let badCalls = 0;
        globalThis.fetch = (() => {
          badCalls += 1;
          return Promise.resolve(new Response('<html>oops</html>', { status: 200 }));
        }) as unknown as typeof fetch;
        expect(
          String(
            await expectRejection(
              fetchBoundedJson('https://example.test/html', {
                timeoutMs: 2000,
                maxBytes: 1024,
                label: 'Test',
                retries: 2,
                retryBaseDelayMs: 5,
              }),
            ),
          ),
        ).toMatch(/invalid JSON/);
        expect(badCalls).toBe(1);

        let canceled = false;
        const stream = new ReadableStream({
          cancel() {
            canceled = true;
          },
        });
        globalThis.fetch = (() =>
          Promise.resolve(
            new Response(stream, { status: 200, headers: { 'Content-Length': '999999' } }),
          )) as unknown as typeof fetch;
        expect(
          String(
            await expectRejection(
              fetchBoundedJson('https://example.test/big', {
                timeoutMs: 2000,
                maxBytes: 1024,
                label: 'Test',
                retries: 1,
              }),
            ),
          ),
        ).toMatch(/exceeds/);
        expect(canceled).toBe(true);

        // Streamed overflow without Content-Length cancels reader
        let streamCanceled = false;
        const chunkStream = new ReadableStream<Uint8Array>({
          start(ctrl) {
            ctrl.enqueue(new Uint8Array(600));
            ctrl.enqueue(new Uint8Array(600));
          },
          cancel() {
            streamCanceled = true;
          },
        });
        globalThis.fetch = (() =>
          Promise.resolve(new Response(chunkStream, { status: 200 }))) as unknown as typeof fetch;
        expect(
          String(
            await expectRejection(
              fetchBoundedJson('https://example.test/stream-big', {
                timeoutMs: 2000,
                maxBytes: 1024,
                label: 'Test',
                retries: 0,
              }),
            ),
          ),
        ).toMatch(/exceeds/);
        expect(streamCanceled).toBe(true);
      } finally {
        globalThis.fetch = origFetch;
      }
    });
  });

  test('preserves zero city-coord drift, nighttime UV=0 over daily max, and local-day rollover', () => {
    expect(CLIMATE_NORMALS_PERIOD_LABEL).toBe('1991–2020');
    for (const st of US_STATES) {
      for (const top of TOP_CITIES_BY_STATE[st.code] ?? []) {
        const found = findStateCity(st.code, top.name);
        expect(found).toMatchObject({ name: top.name, lat: top.lat, lon: top.lon });
      }
    }

    const detail = buildStateDetailFromPayloads(
      makeLocationPayload(34.05, -118.24, [60, 61, 62], {
        current: {
          time: '2026-11-15T02:00',
          temperature_2m: 62,
          weather_code: 0,
        },
        daily: {
          time: ['2026-11-15'],
          temperature_2m_max: [70],
          temperature_2m_min: [50],
          uv_index_max: [8.5],
          precipitation_sum: [0],
          precipitation_probability_max: [0],
        },
      }),
      {
        hourly: {
          time: ['2026-11-15T00:00', '2026-11-15T01:00', '2026-11-15T02:00'],
          us_aqi: [30, 32, 35],
          uv_index: [0, 0, 0],
        },
      },
      {
        meta: STATE_BY_CODE.CA!,
        city: { name: 'Los Angeles', lat: 34.05, lon: -118.24 },
        mode: 'live',
        isHistorical: false,
        startDate: '2026-11-15',
        endDate: '2026-11-15',
      },
    );
    expect(detail.current.uvIndex).toBe(0);

    // Evening UTC rollover: batch with past_days=1 must pick the local day matching current.time
    const rolled = assembleStatesDataset(
      [
        {
          items: [STATE_BY_CODE.CA!],
          locations: [
            makeLocationPayload(34.05, -118.24, [55, 65, 70], {
              current: {
                time: '2026-11-15T20:00',
                temperature_2m: 64,
                weather_code: 0,
              },
              hourly: {
                time: ['2026-11-14T23:00', '2026-11-15T20:00', '2026-11-15T21:00'],
                temperature_2m: [55, 64, 66],
                relative_humidity_2m: [70, 50, 48],
                precipitation: [0, 0, 0],
                precipitation_probability: [0, 0, 0],
                wind_speed_10m: [4, 6, 8],
                wind_direction_10m: [180, 190, 200],
                weather_code: [0, 0, 0],
              },
              daily: {
                time: ['2026-11-14', '2026-11-15'],
                temperature_2m_max: [60, 77],
                temperature_2m_min: [40, 52],
                precipitation_sum: [9.9, 1.2],
                precipitation_probability_max: [90, 20],
              },
            }),
          ],
          aqLocations: [null],
        },
      ],
      {
        mode: 'live',
        source: 'open-meteo-forecast',
        startDate: '2026-11-15',
        endDate: '2026-11-15',
        fullUsCoverage: false,
      },
    );
    expect(rolled.states.CA?.current.tempHighF).toBe(77);
    expect(rolled.states.CA?.current.precipitationTotalMm).toBeCloseTo(1.2, 2);
  });
});
