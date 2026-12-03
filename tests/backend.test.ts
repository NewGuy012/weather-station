import { describe, expect, test } from 'bun:test';
import { type GeoPermissibleObjects, geoContains } from 'd3-geo';
import { getUsStateFeatures } from '../src/client/utils/mapGeometry';
import { fetchBoundedJson, fetchNoRedirect } from '../src/server/providers/http';
import { parseNwsAlerts } from '../src/server/providers/nws';
import {
  type OpenMeteoLocationPayload,
  assembleStatesDataset,
  buildCityBatchDataset,
  buildStateDetailFromPayloads,
  computeTimelineStride,
  ensureUtcIso,
  fetchAllStatesLive,
} from '../src/server/providers/openMeteo';
import { STATE_BY_CODE, US_STATES } from '../src/shared/states';
import { isValidPngBytes, parseNoaaCapabilitiesTimes } from '../src/server/providers/radar';
import { buildHistoricalRadarFrames } from '../src/shared/radar';
import { TOP_CITIES_BY_STATE } from '../src/shared/topCities';
import {
  degToCompass,
  fToC,
  formatPrecip,
  formatPrecipCompact,
  formatPrecipDisplay,
  formatPrecipProb,
  formatPrecipRate,
  formatTemp,
} from '../src/shared/units';
import { getWmoInfo } from '../src/shared/wmoCodes';

function makeLocationPayload(
  lat: number,
  lon: number,
  temps: number[],
  extra?: Partial<OpenMeteoLocationPayload>,
): OpenMeteoLocationPayload {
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
      temperature_2m_max: [Math.max(...temps) + 2],
      temperature_2m_min: [Math.min(...temps) - 2],
      precipitation_sum: [4.6],
      precipitation_probability_max: [85],
    },
    ...extra,
  };
}

async function withMutedWarn<T>(fn: () => Promise<T>): Promise<T> {
  const origWarn = console.warn;
  console.warn = () => {};
  try {
    return await fn();
  } finally {
    console.warn = origWarn;
  }
}

describe('50-State & Top-10 City Registry', () => {
  test('contains 50 unique US states and 10 ranked cities inside each state boundary', () => {
    expect(US_STATES).toHaveLength(50);
    expect(new Set(US_STATES.map((s) => s.code)).size).toBe(50);
    expect(new Set(US_STATES.map((s) => s.fips)).size).toBe(50);

    const byFips = new Map(
      getUsStateFeatures().map((f) => [String(f.id ?? '').padStart(2, '0'), f]),
    );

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
        expect(geoContains(feat as unknown as GeoPermissibleObjects, [city.lon, city.lat])).toBe(true);
      }
    }
  });
});

describe('Providers & Shared Utilities', () => {
  test('parses Open-Meteo historical and live current/hourly data accurately', () => {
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
      { mode: 'historical', source: 'open-meteo-archive', startDate: '2026-11-15', endDate: '2026-11-15', defaultFrameIndex: 1 },
    );
    expect(hist.timelineHours).toEqual(['2026-11-15T00:00Z', '2026-11-15T01:00Z', '2026-11-15T02:00Z']);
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
    expect(live.cities[0]?.current.precipitationTotalMm).toBe(4.6);
    expect(live.cities[0]?.current.precipitationProbMax).toBe(85);
    expect(live.cities[0]?.timeline[2]?.precipitationProb).toBe(90);
  });

  test('parses NWS alerts, NOAA radar capabilities, PNG headers, and units', () => {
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
            geocode: { UGC: ['CAZ006', 'PKZ999'] },
          },
        },
        {
          id: 'a2',
          type: 'Feature',
          geometry: { type: 'Polygon', coordinates: [[[0, 0], [1, 0], [1, 1], [0, 0]]] },
          properties: { id: 'a2', event: 'Tornado Warning', severity: 'Extreme', geocode: { UGC: ['OKC109', 'CAZ006'] } },
        },
      ],
    });
    expect(parsed.totalActive).toBe(2);
    expect(parsed.byState.CA?.map((a) => a.event)).toEqual(['Tornado Warning', 'Wind Advisory']);
    expect(parsed.byState.CA?.[1]?.description.length).toBe(4000);
    expect(parsed.byState.OK).toHaveLength(1);
    expect(parsed.featuresGeoJson.features).toHaveLength(1);

    const xml = '<Dimension name="time">2026-11-25T01:00:00Z,not-a-ts,2026-11-25T01:15:00Z</Dimension>';
    expect(parseNoaaCapabilitiesTimes(xml, 2)).toEqual(['2026-11-25T01:00:00Z', '2026-11-25T01:15:00Z']);
    const hist = buildHistoricalRadarFrames('2024-01-14T18:00:00Z', 6);
    expect(hist.frames).toHaveLength(6);
    expect(hist.frames[5]?.timestamp).toBe('2024-01-14T18:00:00Z');

    expect(isValidPngBytes(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe(true);
    expect(isValidPngBytes(new Uint8Array([0x3c, 0x68, 0x74, 0x6d, 0x6c, 0x3e, 0x00, 0x00]))).toBe(false);

    expect(Math.round(fToC(32))).toBe(0);
    expect(formatTemp(77, 'C', true)).toBe('25°C');
    expect(formatPrecipDisplay(0.1, 'F')).toBe('<0.01');
    expect(formatPrecipDisplay(2.54, 'F')).toBe('0.10');
    expect(formatPrecipDisplay(0.02, 'F')).toBe('0');
    expect(formatPrecipRate(0.1, 'F')).toBe('<0.01 in/h');
    expect(formatPrecip(2.54, 'C')).toBe('2.5 mm');
    expect(formatPrecipCompact(0.1, 'F')).toBe('<.01"');
    expect(formatPrecipCompact(2.7, 'C')).toBe('2.7mm');
    expect(formatPrecipProb(67.6)).toBe('68%');
    expect(formatPrecipProb(null)).toBeNull();
    expect(degToCompass(225)).toBe('SW');
    expect(getWmoInfo(95).category).toBe('thunderstorm');
  });

  test('retries transient HTTP 429/503 responses but refuses redirects and 4xx errors', async () => {
    const origFetch = globalThis.fetch;
    await withMutedWarn(async () => {
      try {
        let calls = 0;
        globalThis.fetch = (() => {
          calls += 1;
          if (calls === 1) {
            return Promise.resolve(new Response('rate limited', { status: 429, headers: { 'Retry-After': '0' } }));
          }
          if (calls === 2) {
            return Promise.resolve(new Response('unavailable', { status: 503 }));
          }
          return Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200 }));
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

        let redirCalls = 0;
        globalThis.fetch = (() => {
          redirCalls += 1;
          return Promise.resolve(new Response(null, { status: 302, headers: { Location: 'https://evil.test/' } }));
        }) as unknown as typeof fetch;
        await expect(
          fetchNoRedirect('https://example.test/redir', {
            timeoutMs: 2000,
            label: 'Test',
            retries: 2,
            retryBaseDelayMs: 5,
          }),
        ).rejects.toThrow(/redirect/i);
        expect(redirCalls).toBe(1);

        let badReqCalls = 0;
        globalThis.fetch = (() => {
          badReqCalls += 1;
          return Promise.resolve(new Response('bad input', { status: 400 }));
        }) as unknown as typeof fetch;
        await expect(
          fetchBoundedJson('https://example.test/bad', {
            timeoutMs: 2000,
            maxBytes: 1024,
            label: 'Test',
            retries: 2,
            retryBaseDelayMs: 5,
          }),
        ).rejects.toThrow(/HTTP 400/);
        expect(badReqCalls).toBe(1);
      } finally {
        globalThis.fetch = origFetch;
      }
    });
  });

  test('falls back to hourly temp, omits invalid zero-temp payloads, and aligns AQ by timestamp', () => {
    // Null current.temperature_2m falls back to matching hourly temperature instead of faking 0°F
    const alPayload = makeLocationPayload(33.52, -86.81, [58, 63, 66], {
      current: {
        time: '2026-11-15T01:15',
        temperature_2m: null,
        relative_humidity_2m: null,
        wind_speed_10m: 8,
      },
    });
    // Completely null temperatures (no current, all hourly null) must be omitted with partial-data warning
    const invalidAk = makeLocationPayload(61.22, -149.9, [null as unknown as number, null as unknown as number, null as unknown as number], {
      current: {
        time: '2026-11-15T01:15',
        temperature_2m: null,
      },
    });

    const partial = assembleStatesDataset(
      [{ items: US_STATES.slice(0, 2), locations: [alPayload, invalidAk], aqLocations: [null, null] }],
      { mode: 'live', source: 'open-meteo-forecast', startDate: '2026-11-15', endDate: '2026-11-17' },
    );
    expect(partial.states.AL?.current.temperatureF).toBe(63);
    expect(partial.states.AL?.current.humidity).toBe(68);
    expect(partial.states.AK).toBeUndefined();
    expect(partial.warnings).toContain('partial-data');

    // AQ hourly arrays aligned by timestamp and historical window H/L spans all days
    const caMeta = STATE_BY_CODE.CA!;
    const detailWeather = makeLocationPayload(caMeta.lat, caMeta.lon, [60, 62, 65], {
      daily: {
        time: ['2026-11-15', '2026-11-16'],
        temperature_2m_max: [62, 74],
        temperature_2m_min: [48, 39],
        precipitation_sum: [1.5, 3.1],
      },
    });
    const offsetAq = {
      hourly: {
        time: ['2026-11-15T02:00', '2026-11-15T03:00'],
        us_aqi: [92, 41],
        uv_index: [6.4, 2.0],
      },
    };
    const detail = buildStateDetailFromPayloads(detailWeather, offsetAq, {
      meta: caMeta,
      city: { name: caMeta.primaryCity, lat: caMeta.lat, lon: caMeta.lon },
      mode: 'historical',
      isHistorical: true,
      startDate: '2026-11-15',
      endDate: '2026-11-16',
      aqUnavailable: true,
    });
    expect(detail.current.tempHighF).toBe(74);
    expect(detail.current.tempLowF).toBe(39);
    expect(detail.current.precipitationTotalMm).toBe(4.6);
    expect(detail.hourly[0]?.uvIndex).toBeNull();
    expect(detail.hourly[1]?.uvIndex).toBeNull();
    expect(detail.hourly[2]?.uvIndex).toBe(6.4);
    expect(detail.warnings).toContain('aq-unavailable');
  });

  test('merges partial 50-state batches against prior snapshots and surfaces warnings', async () => {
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
      { mode: 'live', source: 'open-meteo-forecast', startDate: '2026-11-15', endDate: '2026-11-17' },
    );

    await withMutedWarn(async () => {
      try {
        globalThis.fetch = ((input: RequestInfo | URL) => {
          const url = String(input);
          const parsed = new URL(url);
          const lats = (parsed.searchParams.get('latitude') ?? '').split(',').filter(Boolean);
          if (url.includes('air-quality-api.open-meteo.com')) {
            return Promise.resolve(new Response('aq down', { status: 400 }));
          }
          // Fail only the 3rd chunk (16 states), succeed on chunks 1 & 2 (17 + 17 states)
          if (lats.length === 16) {
            return Promise.resolve(new Response('chunk bad', { status: 400 }));
          }
          const batch = lats.map((latStr, idx) =>
            makeLocationPayload(Number(latStr), -90 - idx, [71, 72, 73], {
              current: { time: '2026-11-15T01:00', temperature_2m: 71, wind_speed_10m: 5 },
            }),
          );
          return Promise.resolve(
            new Response(JSON.stringify(batch), {
              status: 200,
              headers: { 'Content-Type': 'application/json' },
            }),
          );
        }) as unknown as typeof fetch;

        const merged = await fetchAllStatesLive(prevDataset.states);
        expect(Object.keys(merged.states)).toHaveLength(50);
        expect(merged.states[US_STATES[0]!.code]?.current.temperatureF).toBe(71);
        expect(merged.states[US_STATES[49]!.code]?.current.temperatureF).toBe(56);
        expect(merged.warnings).toEqual(['partial-data', 'aq-unavailable']);
      } finally {
        globalThis.fetch = origFetch;
      }
    });
  });
});
