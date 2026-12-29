import { expect } from 'bun:test';
import seedHistorical from '../src/server/data/seedHistorical.json';
import type { OpenMeteoLocationPayload } from '../src/server/providers/openMeteo';
import type {
  HourlyPoint,
  StateDetailResponse,
  WeatherAlert,
  WeatherDatasetResponse,
} from '../src/shared/types';

export const seedDataset = seedHistorical as unknown as WeatherDatasetResponse;

export function requestUrl(input: RequestInfo | URL): string {
  return typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
}

export async function expectRejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (err) {
    return err;
  }
  expect.unreachable('Expected promise to reject');
}

export async function withMutedConsole<T>(fn: () => Promise<T>, includeError = true): Promise<T> {
  const origWarn = console.warn;
  const origError = console.error;
  console.warn = () => {};
  if (includeError) console.error = () => {};
  try {
    return await fn();
  } finally {
    console.warn = origWarn;
    console.error = origError;
  }
}

export async function withMockFetch<T>(
  mock: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>,
  fn: () => Promise<T>,
): Promise<T> {
  const origFetch = globalThis.fetch;
  globalThis.fetch = mock as unknown as typeof fetch;
  try {
    return await fn();
  } finally {
    globalThis.fetch = origFetch;
  }
}

export async function withMockEdgeCache<T>(
  fn: (store: Map<string, Response>) => Promise<T>,
  onMatch?: (req: Request, store: Map<string, Response>) => Response | undefined,
): Promise<T> {
  const store = new Map<string, Response>();
  const g = globalThis as unknown as { caches?: unknown };
  const origCaches = g.caches;
  g.caches = {
    default: {
      match(req: Request) {
        const hit = onMatch ? onMatch(req, store) : store.get(req.url)?.clone();
        return Promise.resolve(hit);
      },
      put(req: Request, res: Response) {
        store.set(req.url, res.clone());
        return Promise.resolve();
      },
    },
  };
  try {
    return await fn(store);
  } finally {
    if (origCaches === undefined) delete g.caches;
    else g.caches = origCaches;
  }
}

export function makeOpenMeteoPayload(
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

export function makeHourlyPoint(overrides: Partial<HourlyPoint> = {}): HourlyPoint {
  return {
    time: '2026-11-19T12:00',
    temperatureF: 64,
    apparentTemperatureF: 63,
    dewPointF: 52,
    humidity: 60,
    precipitationMm: 0,
    precipitationProb: 0,
    windSpeedMph: 6,
    windGustMph: 11,
    windDirectionDeg: 250,
    pressureHpa: 1015,
    cloudCoverPct: 30,
    uvIndex: 3,
    weatherCode: 0,
    ...overrides,
  };
}

export function makeStateDetail(overrides: Partial<StateDetailResponse> = {}): StateDetailResponse {
  return {
    mode: 'live',
    code: 'CA',
    name: 'California',
    city: 'San Jose',
    lat: 37.34,
    lon: -121.89,
    elevationM: 87,
    timezone: 'America/Los_Angeles',
    fetchedAt: seedDataset.fetchedAt,
    cached: true,
    startDate: '2026-11-15',
    endDate: '2026-11-19',
    current: seedDataset.states.CA!.current,
    hourly: [makeHourlyPoint()],
    daily: [],
    alerts: [],
    ...overrides,
  };
}

export function makeWeatherAlert(overrides: Partial<WeatherAlert> = {}): WeatherAlert {
  return {
    id: 'alert-default',
    event: 'Weather Alert',
    severity: 'Moderate',
    urgency: 'Expected',
    headline: 'Weather alert active',
    description: 'Check local forecasts.',
    instruction: null,
    effective: '2026-12-02T12:00:00Z',
    expires: '2026-12-03T00:00:00Z',
    areaDesc: 'Statewide',
    states: ['CA'],
    ...overrides,
  };
}
