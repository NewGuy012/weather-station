import { STATE_BY_CODE, US_STATES } from '../../shared/states';
import type {
  DailyPoint,
  DataWarning,
  HourlyPoint,
  StateCitiesWeatherResponse,
  StateCurrentMetrics,
  StateDetailResponse,
  StateMeta,
  StateWeatherSnapshot,
  TimelinePoint,
  TopCityMeta,
  WeatherDatasetResponse,
  WeatherMode,
} from '../../shared/types';
import { fToC } from '../../shared/units';
import { TOP_CITIES_BY_STATE, findStateCity } from '../../shared/topCities';
import { fetchBoundedJson, logUpstreamWarning } from './http';

const FORECAST_BASE = 'https://api.open-meteo.com/v1/forecast';
const ARCHIVE_BASE = 'https://archive-api.open-meteo.com/v1/archive';
const AIR_QUALITY_BASE = 'https://air-quality-api.open-meteo.com/v1/air-quality';
const AQ_ARCHIVE_START = '2022-08-01';
const MAX_OPEN_METEO_BYTES = 8 * 1024 * 1024;
const STATE_BATCH_CHUNK_SIZE = 17;

const CURRENT_WEATHER_FIELDS = [
  'temperature_2m',
  'relative_humidity_2m',
  'apparent_temperature',
  'dew_point_2m',
  'precipitation',
  'weather_code',
  'cloud_cover',
  'surface_pressure',
  'wind_speed_10m',
  'wind_direction_10m',
  'wind_gusts_10m',
];

const HOURLY_TIMELINE_FIELDS = [
  'temperature_2m',
  'apparent_temperature',
  'relative_humidity_2m',
  'precipitation',
  'weather_code',
  'wind_speed_10m',
  'wind_direction_10m',
];

const HOURLY_BASE_FIELDS = [
  ...HOURLY_TIMELINE_FIELDS,
  'dew_point_2m',
  'wind_gusts_10m',
  'surface_pressure',
  'cloud_cover',
];

const DAILY_BATCH_FIELDS = [
  'temperature_2m_max',
  'temperature_2m_min',
  'precipitation_sum',
  'sunrise',
  'sunset',
];

const DAILY_BASE_FIELDS = [...DAILY_BATCH_FIELDS, 'weather_code'];

export interface OpenMeteoLocationPayload {
  latitude: number;
  longitude: number;
  elevation?: number;
  timezone?: string;
  current?: {
    time: string;
    temperature_2m?: number | null;
    relative_humidity_2m?: number | null;
    apparent_temperature?: number | null;
    precipitation?: number | null;
    weather_code?: number | null;
    wind_speed_10m?: number | null;
    wind_direction_10m?: number | null;
    wind_gusts_10m?: number | null;
    surface_pressure?: number | null;
    cloud_cover?: number | null;
    dew_point_2m?: number | null;
  };
  hourly?: {
    time: string[];
    temperature_2m?: (number | null)[];
    apparent_temperature?: (number | null)[];
    relative_humidity_2m?: (number | null)[];
    dew_point_2m?: (number | null)[];
    precipitation?: (number | null)[];
    precipitation_probability?: (number | null)[];
    weather_code?: (number | null)[];
    wind_speed_10m?: (number | null)[];
    wind_direction_10m?: (number | null)[];
    wind_gusts_10m?: (number | null)[];
    surface_pressure?: (number | null)[];
    cloud_cover?: (number | null)[];
    uv_index?: (number | null)[];
  };
  daily?: {
    time: string[];
    temperature_2m_max?: (number | null)[];
    temperature_2m_min?: (number | null)[];
    precipitation_sum?: (number | null)[];
    precipitation_probability_max?: (number | null)[];
    wind_speed_10m_max?: (number | null)[];
    wind_direction_10m_dominant?: (number | null)[];
    uv_index_max?: (number | null)[];
    weather_code?: (number | null)[];
    sunrise?: (string | null)[];
    sunset?: (string | null)[];
  };
}

interface OpenMeteoAirQualityPayload {
  current?: {
    us_aqi?: number | null;
    pm2_5?: number | null;
    uv_index?: number | null;
  };
  hourly?: {
    time: string[];
    us_aqi?: (number | null)[];
    pm2_5?: (number | null)[];
    uv_index?: (number | null)[];
  };
}

function num(val: number | null | undefined, fallback = 0): number {
  return typeof val === 'number' && Number.isFinite(val) ? val : fallback;
}

function optNum(val: number | null | undefined): number | null {
  return typeof val === 'number' && Number.isFinite(val) ? val : null;
}

export function ensureUtcIso(timeStr: string): string {
  if (timeStr.endsWith('Z')) return timeStr;
  return timeStr.length === 16 ? `${timeStr}Z` : timeStr;
}

function estimateDewPointF(tempF: number, rh: number): number {
  const tempC = fToC(tempF);
  const clampedRh = Math.max(1, Math.min(100, rh));
  const a = 17.625;
  const b = 243.04;
  const alpha = Math.log(clampedRh / 100) + (a * tempC) / (b + tempC);
  const dewC = (b * alpha) / (a - alpha);
  return (dewC * 9) / 5 + 32;
}

export function computeTimelineStride(totalHours: number): number {
  if (totalHours <= 48) return 1;
  if (totalHours <= 96) return 2;
  return 3;
}

function normalizeArrayPayload<T>(raw: T | T[]): T[] {
  return Array.isArray(raw) ? raw : [raw];
}

function extractTimelinePoint(
  hourly: OpenMeteoLocationPayload['hourly'],
  idx: number,
  time: string,
  tempFallback = 0,
): TimelinePoint {
  const tempF = num(hourly?.temperature_2m?.[idx], tempFallback);
  const precipitationProb = optNum(hourly?.precipitation_probability?.[idx]);
  return {
    time,
    temperatureF: tempF,
    apparentTemperatureF: num(hourly?.apparent_temperature?.[idx], tempF),
    precipitationMm: num(hourly?.precipitation?.[idx]),
    ...(precipitationProb !== null ? { precipitationProb } : {}),
    windSpeedMph: num(hourly?.wind_speed_10m?.[idx]),
    windDirectionDeg: num(hourly?.wind_direction_10m?.[idx]),
    humidity: num(hourly?.relative_humidity_2m?.[idx], 50),
    weatherCode: num(hourly?.weather_code?.[idx], 0),
  };
}

function normalizeAqTimeKey(timeStr: string): string {
  return timeStr.endsWith('Z') ? timeStr.slice(0, -1) : timeStr;
}

function buildTimeIndexMap(times: string[] | undefined): Map<string, number> {
  const map = new Map<string, number>();
  if (!times) return map;
  for (let i = 0; i < times.length; i += 1) {
    const t = times[i];
    if (t) map.set(normalizeAqTimeKey(t), i);
  }
  return map;
}

function findFirstValidTempF(temps: (number | null)[] | undefined): number | null {
  if (!temps) return null;
  for (const val of temps) {
    const n = optNum(val);
    if (n !== null) return n;
  }
  return null;
}

function resolveHourlyTempF(
  temps: (number | null)[] | undefined,
  idx: number,
  fallbackTemp: number,
): number {
  const exact = optNum(temps?.[idx]);
  if (exact !== null) return exact;
  if (temps) {
    for (let offset = 1; offset < temps.length; offset += 1) {
      const left = idx - offset >= 0 ? optNum(temps[idx - offset]) : null;
      if (left !== null) return left;
      const right = idx + offset < temps.length ? optNum(temps[idx + offset]) : null;
      if (right !== null) return right;
    }
  }
  return fallbackTemp;
}

function extractHourlyPoint(
  hourly: OpenMeteoLocationPayload['hourly'],
  idx: number,
  time: string,
  aqUvVal: number | null,
  tempFallback: number,
): HourlyPoint {
  const base = extractTimelinePoint(hourly, idx, time, tempFallback);
  return {
    ...base,
    dewPointF: num(
      hourly?.dew_point_2m?.[idx],
      estimateDewPointF(base.temperatureF, base.humidity),
    ),
    precipitationProb: optNum(hourly?.precipitation_probability?.[idx]),
    windGustMph: optNum(hourly?.wind_gusts_10m?.[idx]),
    pressureHpa: optNum(hourly?.surface_pressure?.[idx]),
    cloudCoverPct: optNum(hourly?.cloud_cover?.[idx]),
    uvIndex: optNum(hourly?.uv_index?.[idx]) ?? aqUvVal,
  };
}

function findLiveHourIndex(times: string[], currentTime: string | undefined): number {
  if (!currentTime || times.length === 0) return 0;
  const hourPrefix = currentTime.slice(0, 13);
  const idx = times.findIndex((t) => t.startsWith(hourPrefix));
  return idx >= 0 ? idx : 0;
}

function resolveTimelineGrid(locations: OpenMeteoLocationPayload[]): {
  stride: number;
  timelineHours: string[];
} {
  const firstHourlyTimes =
    locations.find((loc) => (loc.hourly?.time?.length ?? 0) > 0)?.hourly?.time ?? [];
  const stride = computeTimelineStride(firstHourlyTimes.length);
  const timelineHours: string[] = [];
  for (let i = 0; i < firstHourlyTimes.length; i += stride) {
    const t = firstHourlyTimes[i];
    if (t) timelineHours.push(ensureUtcIso(t));
  }
  return { stride, timelineHours };
}

function buildCurrentMetrics(params: {
  mode: WeatherMode;
  temperatureF: number;
  locCurrent?: OpenMeteoLocationPayload['current'];
  aq: OpenMeteoAirQualityPayload | null;
  aqHourIdx: number;
  repHour?: Partial<HourlyPoint>;
  tempHighF: number;
  tempLowF: number;
  precipitationTotalMm?: number;
  precipitationProbMax?: number | null;
  uvFallback?: number | null;
  sunrise?: string;
  sunset?: string;
}): StateCurrentMetrics {
  const {
    mode,
    temperatureF,
    locCurrent,
    aq,
    aqHourIdx,
    repHour,
    tempHighF,
    tempLowF,
    precipitationTotalMm,
    precipitationProbMax,
    uvFallback,
    sunrise,
    sunset,
  } = params;
  const useLiveCurrent = mode === 'live' && Boolean(locCurrent);
  const humidity =
    (useLiveCurrent ? optNum(locCurrent?.relative_humidity_2m) : null) ??
    repHour?.humidity ??
    50;

  return {
    temperatureF,
    apparentTemperatureF:
      (useLiveCurrent ? optNum(locCurrent?.apparent_temperature) : null) ??
      repHour?.apparentTemperatureF ??
      temperatureF,
    humidity,
    dewPointF:
      (useLiveCurrent ? optNum(locCurrent?.dew_point_2m) : null) ??
      repHour?.dewPointF ??
      estimateDewPointF(temperatureF, humidity),
    precipitationMm:
      (useLiveCurrent ? optNum(locCurrent?.precipitation) : null) ??
      repHour?.precipitationMm ??
      0,
    precipitationProb: repHour?.precipitationProb ?? null,
    ...(precipitationTotalMm !== undefined ? { precipitationTotalMm } : {}),
    ...(precipitationProbMax !== undefined ? { precipitationProbMax } : {}),
    windSpeedMph:
      (useLiveCurrent ? optNum(locCurrent?.wind_speed_10m) : null) ??
      repHour?.windSpeedMph ??
      0,
    windGustMph:
      (useLiveCurrent ? optNum(locCurrent?.wind_gusts_10m) : null) ??
      repHour?.windGustMph ??
      null,
    windDirectionDeg:
      (useLiveCurrent ? optNum(locCurrent?.wind_direction_10m) : null) ??
      repHour?.windDirectionDeg ??
      0,
    pressureHpa:
      (useLiveCurrent ? optNum(locCurrent?.surface_pressure) : null) ??
      repHour?.pressureHpa ??
      null,
    cloudCoverPct:
      (useLiveCurrent ? optNum(locCurrent?.cloud_cover) : null) ??
      repHour?.cloudCoverPct ??
      null,
    weatherCode:
      (useLiveCurrent ? optNum(locCurrent?.weather_code) : null) ??
      repHour?.weatherCode ??
      0,
    uvIndex:
      mode === 'live'
        ? optNum(aq?.current?.uv_index) ?? uvFallback ?? null
        : aqHourIdx >= 0
          ? optNum(aq?.hourly?.uv_index?.[aqHourIdx]) ?? uvFallback ?? null
          : uvFallback ?? null,
    usAqi:
      mode === 'live'
        ? optNum(aq?.current?.us_aqi)
        : aqHourIdx >= 0
          ? optNum(aq?.hourly?.us_aqi?.[aqHourIdx])
          : null,
    pm25:
      mode === 'live'
        ? optNum(aq?.current?.pm2_5)
        : aqHourIdx >= 0
          ? optNum(aq?.hourly?.pm2_5?.[aqHourIdx])
          : null,
    tempHighF,
    tempLowF,
    sunrise,
    sunset,
  };
}

function extractLocationSnapshot(
  loc: OpenMeteoLocationPayload,
  aq: OpenMeteoAirQualityPayload | null,
  stride: number,
  opts: { mode: WeatherMode; defaultFrameIndex?: number },
): { timezone: string; current: StateCurrentMetrics; timeline: TimelinePoint[] } | null {
  const hourly = loc.hourly;
  const daily = loc.daily;
  const times = hourly?.time ?? [];
  const currentTemp = opts.mode === 'live' ? optNum(loc.current?.temperature_2m) : null;
  const firstHourlyTemp = findFirstValidTempF(hourly?.temperature_2m);

  // Omit states/cities whose Open-Meteo payload lacks any valid temperature rather than faking 0°F
  if (currentTemp === null && firstHourlyTemp === null) {
    return null;
  }

  const seedTemp = currentTemp ?? firstHourlyTemp!;
  const timeline: TimelinePoint[] = [];
  for (let h = 0; h < times.length; h += stride) {
    const t = times[h];
    if (!t) continue;
    const hourTempFallback = resolveHourlyTempF(hourly?.temperature_2m, h, seedTemp);
    timeline.push(extractTimelinePoint(hourly, h, ensureUtcIso(t), hourTempFallback));
  }

  const repHourIdx =
    opts.mode === 'live'
      ? findLiveHourIndex(times, loc.current?.time)
      : Math.min(
          Math.min(
            Math.max(0, opts.defaultFrameIndex ?? Math.floor(timeline.length / 2)),
            Math.max(0, timeline.length - 1),
          ) * stride,
          Math.max(0, times.length - 1),
        );

  const repTempFallback =
    times.length > 0 ? resolveHourlyTempF(hourly?.temperature_2m, repHourIdx, seedTemp) : seedTemp;
  const aqTimesMap = buildTimeIndexMap(aq?.hourly?.time);
  const repTimeStr = times[repHourIdx];
  const aqHourIdx = repTimeStr ? (aqTimesMap.get(normalizeAqTimeKey(repTimeStr)) ?? -1) : -1;
  const repAqUv = aqHourIdx >= 0 ? optNum(aq?.hourly?.uv_index?.[aqHourIdx]) : null;
  const repHour =
    times.length > 0
      ? extractHourlyPoint(hourly, repHourIdx, repTimeStr!, repAqUv, repTempFallback)
      : undefined;

  const temperatureF = currentTemp ?? repHour?.temperatureF ?? seedTemp;
  const dailyHighs = (daily?.temperature_2m_max ?? []).filter(
    (v): v is number => typeof v === 'number' && Number.isFinite(v),
  );
  const dailyLows = (daily?.temperature_2m_min ?? []).filter(
    (v): v is number => typeof v === 'number' && Number.isFinite(v),
  );
  const dailyPrecipSums = (daily?.precipitation_sum ?? []).filter(
    (v): v is number => typeof v === 'number' && Number.isFinite(v),
  );
  const precipitationTotalMm =
    opts.mode === 'live'
      ? num(daily?.precipitation_sum?.[0], 0)
      : dailyPrecipSums.length > 0
        ? Number(dailyPrecipSums.reduce((acc, v) => acc + Math.max(0, v), 0).toFixed(2))
        : 0;
  const precipitationProbMax =
    opts.mode === 'live' ? optNum(daily?.precipitation_probability_max?.[0]) : null;

  const current = buildCurrentMetrics({
    mode: opts.mode,
    temperatureF,
    locCurrent: loc.current,
    aq,
    aqHourIdx,
    repHour,
    tempHighF:
      opts.mode === 'live'
        ? optNum(daily?.temperature_2m_max?.[0]) ?? temperatureF
        : dailyHighs.length > 0
          ? Math.max(...dailyHighs)
          : temperatureF,
    tempLowF:
      opts.mode === 'live'
        ? optNum(daily?.temperature_2m_min?.[0]) ?? temperatureF
        : dailyLows.length > 0
          ? Math.min(...dailyLows)
          : temperatureF,
    precipitationTotalMm,
    precipitationProbMax,
    uvFallback: optNum(daily?.uv_index_max?.[0]),
    sunrise: daily?.sunrise?.[0] ?? undefined,
    sunset: daily?.sunset?.[0] ?? undefined,
  });

  return { timezone: loc.timezone ?? 'UTC', current, timeline };
}

function extractBatchSnapshots<M>(
  items: M[],
  locations: OpenMeteoLocationPayload[],
  aqLocations: (OpenMeteoAirQualityPayload | null)[],
  opts: { mode: WeatherMode; defaultFrameIndex?: number },
): {
  timelineHours: string[];
  droppedCount: number;
  entries: Array<{
    item: M;
    extracted: { timezone: string; current: StateCurrentMetrics; timeline: TimelinePoint[] };
  }>;
} {
  const { stride, timelineHours } = resolveTimelineGrid(locations);
  const entries: Array<{
    item: M;
    extracted: { timezone: string; current: StateCurrentMetrics; timeline: TimelinePoint[] };
  }> = [];
  let droppedCount = 0;
  for (let idx = 0; idx < items.length; idx++) {
    const item = items[idx];
    const loc = locations[idx];
    if (!item || !loc) {
      droppedCount += 1;
      continue;
    }
    const extracted = extractLocationSnapshot(loc, aqLocations[idx] ?? null, stride, opts);
    if (!extracted) {
      droppedCount += 1;
      continue;
    }
    entries.push({ item, extracted });
  }
  return { timelineHours, droppedCount, entries };
}

export function buildBatchDataset(
  locations: OpenMeteoLocationPayload[],
  aqLocations: (OpenMeteoAirQualityPayload | null)[],
  statesList: StateMeta[],
  opts: {
    mode: WeatherMode;
    source: WeatherDatasetResponse['source'];
    startDate: string;
    endDate: string;
    presetId?: string;
    presetLabel?: string;
    defaultFrameIndex?: number;
    warnings?: DataWarning[];
  },
): WeatherDatasetResponse {
  const { timelineHours, droppedCount, entries } = extractBatchSnapshots(
    statesList,
    locations,
    aqLocations,
    opts,
  );
  const states: Record<string, StateWeatherSnapshot> = {};
  for (const { item: meta, extracted } of entries) {
    states[meta.code] = {
      code: meta.code,
      name: meta.name,
      city: meta.primaryCity,
      lat: meta.lat,
      lon: meta.lon,
      ...extracted,
    };
  }
  const warningList = new Set<DataWarning>(opts.warnings ?? []);
  if (droppedCount > 0) warningList.add('partial-data');

  return {
    mode: opts.mode,
    source: opts.source,
    cached: false,
    ...(warningList.size > 0 ? { warnings: Array.from(warningList) } : {}),
    fetchedAt: new Date().toISOString(),
    startDate: opts.startDate,
    endDate: opts.endDate,
    presetId: opts.presetId,
    presetLabel: opts.presetLabel,
    timelineHours,
    states,
  };
}

export function buildCityBatchDataset(
  locations: OpenMeteoLocationPayload[],
  aqLocations: (OpenMeteoAirQualityPayload | null)[],
  citiesList: TopCityMeta[],
  stateMeta: Pick<StateMeta, 'code' | 'name'>,
  opts: {
    mode: WeatherMode;
    startDate: string;
    endDate: string;
    defaultFrameIndex?: number;
    warnings?: DataWarning[];
  },
): StateCitiesWeatherResponse {
  const { timelineHours, droppedCount, entries } = extractBatchSnapshots(
    citiesList,
    locations,
    aqLocations,
    opts,
  );
  if (entries.length === 0) {
    throw new Error(`Open-Meteo returned no valid city weather payloads for ${stateMeta.code}`);
  }
  const warningList = new Set<DataWarning>(opts.warnings ?? []);
  if (droppedCount > 0) warningList.add('partial-data');

  return {
    mode: opts.mode,
    code: stateMeta.code,
    name: stateMeta.name,
    cached: false,
    ...(warningList.size > 0 ? { warnings: Array.from(warningList) } : {}),
    fetchedAt: new Date().toISOString(),
    startDate: opts.startDate,
    endDate: opts.endDate,
    timelineHours,
    cities: entries.map(({ item: city, extracted }) => ({
      rank: city.rank,
      name: city.name,
      population: city.population,
      lat: city.lat,
      lon: city.lon,
      ...extracted,
    })),
  };
}

export function isoDateDaysAgo(daysAgo: number): string {
  return new Date(Date.now() - daysAgo * 86_400_000).toISOString().slice(0, 10);
}

export function shouldUseArchiveEndpoint(endDate: string): boolean {
  return endDate <= isoDateDaysAgo(5);
}

function isOpenMeteoError(raw: unknown): boolean {
  return Boolean(raw && typeof raw === 'object' && 'error' in raw && (raw as { error?: unknown }).error);
}

async function fetchJson<T>(url: string, timeoutMs = 18_000, retries?: number): Promise<T> {
  return fetchBoundedJson<T>(url, {
    timeoutMs,
    maxBytes: MAX_OPEN_METEO_BYTES,
    label: 'Open-Meteo',
    retries,
  });
}

function chunkArray<T>(items: readonly T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }
  return chunks;
}

async function fetchOpenMeteoPair<W, A>(opts: {
  latitude: string;
  longitude: string;
  timezone: string;
  isHistorical: boolean;
  startDate?: string;
  endDate?: string;
  hourlyFields: string[];
  dailyFields: string[];
  forecastDays: number;
  weatherTimeoutMs?: number;
  aqTimeoutMs?: number;
}): Promise<{
  weather: W;
  aq: A | null;
  aqUnavailable: boolean;
  startDate: string;
  endDate: string;
}> {
  const startDate = opts.isHistorical
    ? opts.startDate ?? isoDateDaysAgo(5)
    : isoDateDaysAgo(0);
  const endDate = opts.isHistorical
    ? opts.endDate ?? isoDateDaysAgo(1)
    : isoDateDaysAgo(-2);
  const useArchive = opts.isHistorical && shouldUseArchiveEndpoint(endDate);
  const baseUrl = useArchive ? ARCHIVE_BASE : FORECAST_BASE;

  const params = new URLSearchParams({
    latitude: opts.latitude,
    longitude: opts.longitude,
    hourly: opts.hourlyFields.join(','),
    daily: opts.dailyFields.join(','),
    temperature_unit: 'fahrenheit',
    wind_speed_unit: 'mph',
    timezone: opts.timezone,
  });
  if (opts.isHistorical) {
    params.set('start_date', startDate);
    params.set('end_date', endDate);
  } else {
    params.set('current', CURRENT_WEATHER_FIELDS.join(','));
    params.set('forecast_days', String(opts.forecastDays));
  }

  const canQueryAq = !opts.isHistorical || startDate >= AQ_ARCHIVE_START;
  const aqParams = new URLSearchParams({
    latitude: opts.latitude,
    longitude: opts.longitude,
    timezone: opts.timezone,
  });
  if (!opts.isHistorical) {
    aqParams.set('current', 'us_aqi,pm2_5,uv_index');
  } else {
    aqParams.set('start_date', startDate);
    aqParams.set('end_date', endDate);
    aqParams.set('hourly', 'us_aqi,pm2_5,uv_index');
  }

  let aqRequestFailed = false;
  const [weather, aq] = await Promise.all([
    fetchJson<W>(`${baseUrl}?${params.toString()}`, opts.weatherTimeoutMs),
    canQueryAq
      ? fetchJson<A>(`${AIR_QUALITY_BASE}?${aqParams.toString()}`, opts.aqTimeoutMs, 1).catch(
          (err) => {
            aqRequestFailed = true;
            logUpstreamWarning('Open-Meteo-AQ', err instanceof Error ? err.message : String(err));
            return null;
          },
        )
      : Promise.resolve(null),
  ]);

  const aqInvalid = canQueryAq && (!aq || isOpenMeteoError(aq));
  if (aqInvalid && !aqRequestFailed) {
    logUpstreamWarning('Open-Meteo-AQ', 'Open-Meteo Air Quality returned an error payload');
  }

  return {
    weather,
    aq: aqInvalid ? null : aq,
    aqUnavailable: canQueryAq && (aqRequestFailed || aqInvalid),
    startDate,
    endDate,
  };
}

async function fetchBatchedWeatherAndAq(
  coords: Array<{ lat: number; lon: number }>,
  opts: {
    mode: WeatherMode;
    startDate?: string;
    endDate?: string;
    precision?: number;
  },
): Promise<{
  locations: OpenMeteoLocationPayload[];
  aqLocations: (OpenMeteoAirQualityPayload | null)[];
  aqUnavailable: boolean;
  startDate: string;
  endDate: string;
}> {
  const precision = opts.precision ?? 2;
  const isHistorical = opts.mode === 'historical';
  const { weather, aq, aqUnavailable, startDate, endDate } = await fetchOpenMeteoPair<
    OpenMeteoLocationPayload | OpenMeteoLocationPayload[],
    OpenMeteoAirQualityPayload | OpenMeteoAirQualityPayload[]
  >({
    latitude: coords.map((c) => c.lat.toFixed(precision)).join(','),
    longitude: coords.map((c) => c.lon.toFixed(precision)).join(','),
    timezone: 'UTC',
    isHistorical,
    startDate: opts.startDate,
    endDate: opts.endDate,
    hourlyFields: isHistorical
      ? HOURLY_BASE_FIELDS
      : [...HOURLY_TIMELINE_FIELDS, 'precipitation_probability'],
    dailyFields: isHistorical
      ? DAILY_BATCH_FIELDS
      : [...DAILY_BATCH_FIELDS, 'precipitation_probability_max', 'uv_index_max'],
    forecastDays: 3,
    weatherTimeoutMs: isHistorical ? 25_000 : 18_000,
    aqTimeoutMs: isHistorical ? 15_000 : 8_000,
  });

  if (!weather || isOpenMeteoError(weather)) {
    throw new Error('Open-Meteo returned an error payload');
  }
  const locations = normalizeArrayPayload(weather);
  if (locations.length !== coords.length) {
    throw new Error(`Open-Meteo location count mismatch (${locations.length}/${coords.length})`);
  }
  const normalizedAq = aq ? normalizeArrayPayload(aq) : [];

  return {
    locations,
    aqLocations: coords.map((_, idx) => normalizedAq[idx] ?? null),
    aqUnavailable,
    startDate,
    endDate,
  };
}

async function fetchChunkedStatesBatch(opts: {
  mode: WeatherMode;
  source: WeatherDatasetResponse['source'];
  startDate?: string;
  endDate?: string;
  presetId?: string;
  presetLabel?: string;
  defaultFrameIndex?: number;
  previousStates?: Record<string, StateWeatherSnapshot>;
}): Promise<WeatherDatasetResponse> {
  const chunks = chunkArray(US_STATES, STATE_BATCH_CHUNK_SIZE);
  const settled = await Promise.allSettled(
    chunks.map((chunk) =>
      fetchBatchedWeatherAndAq(chunk, {
        mode: opts.mode,
        startDate: opts.startDate,
        endDate: opts.endDate,
        precision: 2,
      }),
    ),
  );

  const states: Record<string, StateWeatherSnapshot> = {};
  let timelineHours: string[] = [];
  let resolvedStartDate = opts.startDate ?? isoDateDaysAgo(opts.mode === 'historical' ? 5 : 0);
  let resolvedEndDate = opts.endDate ?? isoDateDaysAgo(opts.mode === 'historical' ? 1 : -2);
  let freshCount = 0;
  let hasRejectedChunk = false;
  let anyAqUnavailable = false;
  let droppedLocations = 0;

  for (let i = 0; i < settled.length; i += 1) {
    const result = settled[i]!;
    const chunkMeta = chunks[i]!;
    if (result.status === 'rejected') {
      hasRejectedChunk = true;
      logUpstreamWarning(
        'Open-Meteo-batch',
        result.reason instanceof Error ? result.reason.message : String(result.reason),
        { chunk: i, size: chunkMeta.length },
      );
      continue;
    }

    const batch = result.value;
    if (batch.aqUnavailable) anyAqUnavailable = true;
    resolvedStartDate = batch.startDate;
    resolvedEndDate = batch.endDate;

    const extracted = extractBatchSnapshots(chunkMeta, batch.locations, batch.aqLocations, {
      mode: opts.mode,
      defaultFrameIndex: opts.defaultFrameIndex,
    });
    droppedLocations += extracted.droppedCount;
    if (timelineHours.length === 0 && extracted.timelineHours.length > 0) {
      timelineHours = extracted.timelineHours;
    }

    for (const { item: meta, extracted: stateData } of extracted.entries) {
      states[meta.code] = {
        code: meta.code,
        name: meta.name,
        city: meta.primaryCity,
        lat: meta.lat,
        lon: meta.lon,
        ...stateData,
      };
      freshCount += 1;
    }
  }

  if (freshCount === 0) {
    throw new Error('All Open-Meteo state batches failed');
  }

  let backfilledMissing = false;
  for (const meta of US_STATES) {
    if (states[meta.code]) continue;
    backfilledMissing = true;
    const prev = opts.previousStates?.[meta.code];
    if (prev) {
      states[meta.code] = prev;
    }
  }

  const warnings: DataWarning[] = [];
  if (hasRejectedChunk || backfilledMissing || droppedLocations > 0) {
    warnings.push('partial-data');
  }
  if (anyAqUnavailable) {
    warnings.push('aq-unavailable');
  }

  return {
    mode: opts.mode,
    source: opts.source,
    cached: false,
    ...(warnings.length > 0 ? { warnings } : {}),
    fetchedAt: new Date().toISOString(),
    startDate: resolvedStartDate,
    endDate: resolvedEndDate,
    presetId: opts.presetId,
    presetLabel: opts.presetLabel,
    timelineHours,
    states,
  };
}

export async function fetchAllStatesLive(
  previousStates?: Record<string, StateWeatherSnapshot>,
): Promise<WeatherDatasetResponse> {
  return fetchChunkedStatesBatch({
    mode: 'live',
    source: 'open-meteo-forecast',
    previousStates,
  });
}

export async function fetchAllStatesHistorical(opts: {
  startDate: string;
  endDate: string;
  presetId?: string;
  presetLabel?: string;
  defaultFrameIndex?: number;
  previousStates?: Record<string, StateWeatherSnapshot>;
}): Promise<WeatherDatasetResponse> {
  return fetchChunkedStatesBatch({
    mode: 'historical',
    source: 'open-meteo-archive',
    startDate: opts.startDate,
    endDate: opts.endDate,
    presetId: opts.presetId,
    presetLabel: opts.presetLabel,
    defaultFrameIndex: opts.defaultFrameIndex,
    previousStates: opts.previousStates,
  });
}

export async function fetchStateTopCitiesWeather(opts: {
  code: string;
  mode: WeatherMode;
  startDate?: string;
  endDate?: string;
  defaultFrameIndex?: number;
}): Promise<StateCitiesWeatherResponse> {
  const upperCode = opts.code.toUpperCase();
  const meta = Object.hasOwn(STATE_BY_CODE, upperCode) ? STATE_BY_CODE[upperCode] : undefined;
  const citiesList = Object.hasOwn(TOP_CITIES_BY_STATE, upperCode)
    ? TOP_CITIES_BY_STATE[upperCode]
    : undefined;
  if (!meta || !citiesList?.length) {
    throw new Error(`Unknown state code: ${opts.code}`);
  }

  const { locations, aqLocations, aqUnavailable, startDate, endDate } =
    await fetchBatchedWeatherAndAq(citiesList, {
      mode: opts.mode,
      startDate: opts.startDate,
      endDate: opts.endDate,
      precision: 4,
    });

  return buildCityBatchDataset(locations, aqLocations, citiesList, meta, {
    mode: opts.mode,
    startDate,
    endDate,
    defaultFrameIndex: opts.defaultFrameIndex,
    warnings: aqUnavailable ? ['aq-unavailable'] : undefined,
  });
}

export function buildStateDetailFromPayloads(
  weatherData: OpenMeteoLocationPayload,
  aqData: OpenMeteoAirQualityPayload | null,
  opts: {
    meta: StateMeta;
    city: { name: string; lat: number; lon: number };
    mode: WeatherMode;
    isHistorical: boolean;
    startDate?: string;
    endDate?: string;
    aqUnavailable?: boolean;
  },
): StateDetailResponse {
  if (!weatherData || isOpenMeteoError(weatherData) || !weatherData.hourly?.time?.length) {
    throw new Error('Open-Meteo returned invalid detail payload');
  }

  const hourlyRaw = weatherData.hourly;
  const dailyRaw = weatherData.daily;
  const hTimes = hourlyRaw?.time ?? [];
  const currentTemp = !opts.isHistorical ? optNum(weatherData.current?.temperature_2m) : null;
  const firstHourlyTemp = findFirstValidTempF(hourlyRaw?.temperature_2m);
  if (currentTemp === null && firstHourlyTemp === null) {
    throw new Error('Open-Meteo returned invalid detail payload');
  }
  const seedTemp = currentTemp ?? firstHourlyTemp!;

  const validAq = aqData && !isOpenMeteoError(aqData) ? aqData : null;
  const aqTimesMap = buildTimeIndexMap(validAq?.hourly?.time);
  const aqUvSeries = validAq?.hourly?.uv_index;
  const hourly: HourlyPoint[] = hTimes.map((t, idx) => {
    const hourTempFallback = resolveHourlyTempF(hourlyRaw?.temperature_2m, idx, seedTemp);
    const aqIdx = aqTimesMap.get(normalizeAqTimeKey(t));
    const aqUvVal = aqIdx !== undefined ? optNum(aqUvSeries?.[aqIdx]) : null;
    return extractHourlyPoint(hourlyRaw, idx, t, aqUvVal, hourTempFallback);
  });

  const dTimes = dailyRaw?.time ?? [];
  const daily: DailyPoint[] = dTimes.map((date, idx) => ({
    date,
    tempMaxF: optNum(dailyRaw?.temperature_2m_max?.[idx]) ?? seedTemp,
    tempMinF: optNum(dailyRaw?.temperature_2m_min?.[idx]) ?? seedTemp,
    precipitationSumMm: num(dailyRaw?.precipitation_sum?.[idx]),
    precipitationProbMax: optNum(dailyRaw?.precipitation_probability_max?.[idx]),
    windSpeedMaxMph: num(dailyRaw?.wind_speed_10m_max?.[idx]),
    windDirectionDomDeg: num(dailyRaw?.wind_direction_10m_dominant?.[idx]),
    uvIndexMax: optNum(dailyRaw?.uv_index_max?.[idx]),
    weatherCode: num(dailyRaw?.weather_code?.[idx], 0),
    sunrise: dailyRaw?.sunrise?.[idx] ?? undefined,
    sunset: dailyRaw?.sunset?.[idx] ?? undefined,
  }));

  const repHourIdx = opts.isHistorical
    ? Math.min(Math.floor(hourly.length / 2), Math.max(0, hourly.length - 1))
    : findLiveHourIndex(hTimes, weatherData.current?.time);
  const repHour = hourly[repHourIdx];
  const repDay = daily[0];
  const temperatureF = currentTemp ?? repHour?.temperatureF ?? seedTemp;

  const precipitationTotalMm = opts.isHistorical
    ? Number(daily.reduce((acc, d) => acc + Math.max(0, d.precipitationSumMm), 0).toFixed(2))
    : repDay?.precipitationSumMm ?? 0;

  const repTimeStr = hTimes[repHourIdx];
  const aqHourIdx = repTimeStr ? (aqTimesMap.get(normalizeAqTimeKey(repTimeStr)) ?? -1) : -1;

  const current = buildCurrentMetrics({
    mode: opts.isHistorical ? 'historical' : 'live',
    temperatureF,
    locCurrent: weatherData.current,
    aq: validAq,
    aqHourIdx,
    repHour,
    tempHighF: repDay?.tempMaxF ?? temperatureF,
    tempLowF: repDay?.tempMinF ?? temperatureF,
    precipitationTotalMm,
    precipitationProbMax: opts.isHistorical ? null : repDay?.precipitationProbMax ?? null,
    uvFallback: opts.isHistorical ? null : repDay?.uvIndexMax ?? null,
    sunrise: repDay?.sunrise,
    sunset: repDay?.sunset,
  });

  const warnings: DataWarning[] = [];
  if (opts.aqUnavailable) warnings.push('aq-unavailable');

  return {
    mode: opts.mode,
    code: opts.meta.code,
    name: opts.meta.name,
    city: opts.city.name,
    lat: opts.city.lat,
    lon: opts.city.lon,
    elevationM: Math.round(num(weatherData.elevation, 0)),
    timezone: weatherData.timezone ?? 'UTC',
    fetchedAt: new Date().toISOString(),
    cached: false,
    ...(warnings.length > 0 ? { warnings } : {}),
    startDate: opts.startDate ?? dTimes[0] ?? isoDateDaysAgo(0),
    endDate: opts.endDate ?? dTimes[dTimes.length - 1] ?? isoDateDaysAgo(0),
    current,
    hourly,
    daily,
    alerts: [],
  };
}

export async function fetchStateDetail(opts: {
  code: string;
  cityName?: string;
  mode: WeatherMode;
  startDate?: string;
  endDate?: string;
}): Promise<StateDetailResponse> {
  const upperCode = opts.code.toUpperCase();
  const meta = Object.hasOwn(STATE_BY_CODE, upperCode) ? STATE_BY_CODE[upperCode] : undefined;
  if (!meta) {
    throw new Error(`Unknown state code: ${opts.code}`);
  }

  const cityObj = findStateCity(upperCode, opts.cityName) ?? meta.cities[0]!;

  const isHistorical = opts.mode === 'historical' && Boolean(opts.startDate && opts.endDate);
  const useArchive = isHistorical && shouldUseArchiveEndpoint(opts.endDate!);

  const { weather: weatherData, aq: aqData, aqUnavailable } = await fetchOpenMeteoPair<
    OpenMeteoLocationPayload,
    OpenMeteoAirQualityPayload
  >({
    latitude: cityObj.lat.toFixed(4),
    longitude: cityObj.lon.toFixed(4),
    timezone: 'auto',
    isHistorical,
    startDate: opts.startDate,
    endDate: opts.endDate,
    hourlyFields: useArchive
      ? HOURLY_BASE_FIELDS
      : [...HOURLY_BASE_FIELDS, 'precipitation_probability', 'uv_index'],
    dailyFields: [
      ...DAILY_BASE_FIELDS,
      ...(useArchive ? [] : ['precipitation_probability_max', 'uv_index_max']),
      'wind_speed_10m_max',
      'wind_direction_10m_dominant',
    ],
    forecastDays: 5,
  });

  return buildStateDetailFromPayloads(weatherData, aqData, {
    meta,
    city: cityObj,
    mode: opts.mode,
    isHistorical,
    startDate: opts.startDate,
    endDate: opts.endDate,
    aqUnavailable,
  });
}
