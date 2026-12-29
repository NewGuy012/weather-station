import { isoDateDaysAgo } from '../../shared/presets';
import { STATE_BY_CODE, US_STATES, findStateCity } from '../../shared/states';
import type {
  DailyPoint,
  DataWarning,
  ForecastDaySummary,
  HourlyPoint,
  StateCitiesWeatherResponse,
  StateCurrentMetrics,
  StateDetailResponse,
  StateForecastSnapshot,
  StateMeta,
  StateWeatherSnapshot,
  StatesForecastResponse,
  TimelinePoint,
  TopCityMeta,
  WeatherDatasetResponse,
  WeatherMode,
} from '../../shared/types';
import { cToF, clamp, fToC, round1 } from '../../shared/units';
import { TOP_CITIES_BY_STATE } from '../../shared/topCities';
import {
  RateLimitError,
  fetchBoundedJson,
  getUpstreamRetryDelayMs,
  isRateLimitError,
  logUpstreamWarning,
} from './http';

const FORECAST_BASE = 'https://api.open-meteo.com/v1/forecast';
const ARCHIVE_BASE = 'https://archive-api.open-meteo.com/v1/archive';
const AIR_QUALITY_BASE = 'https://air-quality-api.open-meteo.com/v1/air-quality';
const AQ_ARCHIVE_START = '2022-08-01';
const MAX_OPEN_METEO_BYTES = 8 * 1024 * 1024;
const STATE_BATCH_CHUNK_SIZE = 17;
const STATE_BATCH_CONCURRENCY = 2;

const CURRENT_BATCH_FIELDS = [
  'temperature_2m',
  'relative_humidity_2m',
  'apparent_temperature',
  'precipitation',
  'weather_code',
  'cloud_cover',
  'wind_speed_10m',
  'wind_direction_10m',
];

const CURRENT_DETAIL_FIELDS = [
  ...CURRENT_BATCH_FIELDS,
  'dew_point_2m',
  'surface_pressure',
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

const DAILY_BATCH_FIELDS = ['temperature_2m_max', 'temperature_2m_min', 'precipitation_sum'];

const DAILY_BASE_FIELDS = [...DAILY_BATCH_FIELDS, 'sunrise', 'sunset', 'weather_code'];

const DAILY_FORECAST_SEARCH_FIELDS = [
  'weather_code',
  'temperature_2m_max',
  'temperature_2m_min',
  'temperature_2m_mean',
  'apparent_temperature_max',
  'apparent_temperature_min',
  'precipitation_sum',
  'precipitation_probability_max',
  'wind_speed_10m_max',
  'wind_direction_10m_dominant',
  'relative_humidity_2m_mean',
  'uv_index_max',
];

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
    temperature_2m_mean?: (number | null)[];
    apparent_temperature_max?: (number | null)[];
    apparent_temperature_min?: (number | null)[];
    precipitation_sum?: (number | null)[];
    precipitation_probability_max?: (number | null)[];
    wind_speed_10m_max?: (number | null)[];
    wind_direction_10m_dominant?: (number | null)[];
    relative_humidity_2m_mean?: (number | null)[];
    uv_index_max?: (number | null)[];
    weather_code?: (number | null)[];
    sunrise?: (string | null)[];
    sunset?: (string | null)[];
  };
}

interface OpenMeteoAirQualityPayload {
  current?: {
    us_aqi?: number | null;
    uv_index?: number | null;
  };
  hourly?: {
    time: string[];
    us_aqi?: (number | null)[];
    uv_index?: (number | null)[];
  };
}

function num(val: number | null | undefined, fallback = 0): number {
  return typeof val === 'number' && Number.isFinite(val) ? val : fallback;
}

function optNum(val: number | null | undefined): number | null {
  return typeof val === 'number' && Number.isFinite(val) ? val : null;
}

function collectFinite(vals: (number | null)[] | undefined): number[] {
  return (vals ?? []).filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
}

export function ensureUtcIso(timeStr: string): string {
  if (timeStr.endsWith('Z')) return timeStr;
  return timeStr.length === 16 ? `${timeStr}Z` : timeStr;
}

function estimateDewPointF(tempF: number, rh: number): number {
  const tempC = fToC(tempF);
  const clampedRh = clamp(rh, 1, 100);
  const a = 17.625;
  const b = 243.04;
  const alpha = Math.log(clampedRh / 100) + (a * tempC) / (b + tempC);
  return cToF((b * alpha) / (a - alpha));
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
  resolvedTempF?: number,
): TimelinePoint {
  const tempF = resolvedTempF ?? num(hourly?.temperature_2m?.[idx], tempFallback);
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

function findAqHourIndex(times: string[] | undefined, timeStr: string | undefined): number {
  if (!times?.length || !timeStr) return -1;
  const target = normalizeAqTimeKey(timeStr);
  for (let i = 0; i < times.length; i += 1) {
    const t = times[i];
    if (t && normalizeAqTimeKey(t) === target) return i;
  }
  return -1;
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
  resolvedTempF?: number,
): HourlyPoint {
  const base = extractTimelinePoint(hourly, idx, time, tempFallback, resolvedTempF);
  return {
    ...base,
    dewPointF: num(
      hourly?.dew_point_2m?.[idx],
      estimateDewPointF(base.temperatureF, base.humidity),
    ),
    precipitationProb: base.precipitationProb ?? null,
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

function resolveLocalDailyIndex(
  dailyTimes: (string | null)[] | undefined,
  currentTime: string | undefined,
  lon: number | undefined,
): number {
  if (!dailyTimes?.length || !currentTime || typeof lon !== 'number' || !Number.isFinite(lon)) {
    return 0;
  }
  const utcMs = Date.parse(ensureUtcIso(currentTime));
  if (!Number.isFinite(utcMs)) return 0;
  // Approximate local solar offset so UTC-batched live daily[0] doesn't roll over early during US evenings
  const localDate = new Date(utcMs + Math.round(lon / 15) * 3_600_000).toISOString().slice(0, 10);
  const idx = dailyTimes.indexOf(localDate);
  return idx >= 0 ? idx : 0;
}

function summarizeDailyWindow(
  daily: OpenMeteoLocationPayload['daily'],
  isHistorical: boolean,
  fallbackTemp: number,
  localDailyIdx = 0,
): {
  tempHighF: number;
  tempLowF: number;
  precipitationTotalMm: number;
  precipitationProbMax: number | null;
  uvFallback: number | null;
  sunrise?: string;
  sunset?: string;
} {
  if (!isHistorical) {
    return {
      tempHighF: optNum(daily?.temperature_2m_max?.[localDailyIdx]) ?? fallbackTemp,
      tempLowF: optNum(daily?.temperature_2m_min?.[localDailyIdx]) ?? fallbackTemp,
      precipitationTotalMm: num(daily?.precipitation_sum?.[localDailyIdx], 0),
      precipitationProbMax: optNum(daily?.precipitation_probability_max?.[localDailyIdx]),
      uvFallback: optNum(daily?.uv_index_max?.[localDailyIdx]),
      sunrise: daily?.sunrise?.[localDailyIdx] ?? undefined,
      sunset: daily?.sunset?.[localDailyIdx] ?? undefined,
    };
  }
  const highs = collectFinite(daily?.temperature_2m_max);
  const lows = collectFinite(daily?.temperature_2m_min);
  const precips = collectFinite(daily?.precipitation_sum);
  return {
    tempHighF: highs.length > 0 ? Math.max(...highs) : fallbackTemp,
    tempLowF: lows.length > 0 ? Math.min(...lows) : fallbackTemp,
    precipitationTotalMm:
      precips.length > 0
        ? Number(precips.reduce((acc, v) => acc + Math.max(0, v), 0).toFixed(2))
        : 0,
    precipitationProbMax: null,
    uvFallback: null,
    sunrise: daily?.sunrise?.[0] ?? undefined,
    sunset: daily?.sunset?.[0] ?? undefined,
  };
}

function buildCurrentMetrics(params: {
  mode: WeatherMode;
  temperatureF: number;
  locCurrent?: OpenMeteoLocationPayload['current'];
  aq: OpenMeteoAirQualityPayload | null;
  aqHourIdx: number;
  repHour?: Partial<HourlyPoint>;
  dailySummary: ReturnType<typeof summarizeDailyWindow>;
}): StateCurrentMetrics {
  const { mode, temperatureF, locCurrent, aq, aqHourIdx, repHour, dailySummary } = params;
  const useLiveCurrent = mode === 'live' && Boolean(locCurrent);
  const liveNum = (val: number | null | undefined) => (useLiveCurrent ? optNum(val) : null);
  const aqVal = (cur: number | null | undefined, hourlyArr: (number | null)[] | undefined) =>
    mode === 'live' ? optNum(cur) : aqHourIdx >= 0 ? optNum(hourlyArr?.[aqHourIdx]) : null;
  const humidity = liveNum(locCurrent?.relative_humidity_2m) ?? repHour?.humidity ?? 50;

  return {
    temperatureF,
    apparentTemperatureF:
      liveNum(locCurrent?.apparent_temperature) ?? repHour?.apparentTemperatureF ?? temperatureF,
    humidity,
    dewPointF:
      liveNum(locCurrent?.dew_point_2m) ??
      repHour?.dewPointF ??
      estimateDewPointF(temperatureF, humidity),
    precipitationMm: liveNum(locCurrent?.precipitation) ?? repHour?.precipitationMm ?? 0,
    precipitationProb: repHour?.precipitationProb ?? null,
    precipitationTotalMm: dailySummary.precipitationTotalMm,
    precipitationProbMax: dailySummary.precipitationProbMax,
    windSpeedMph: liveNum(locCurrent?.wind_speed_10m) ?? repHour?.windSpeedMph ?? 0,
    windGustMph: liveNum(locCurrent?.wind_gusts_10m) ?? repHour?.windGustMph ?? null,
    windDirectionDeg: liveNum(locCurrent?.wind_direction_10m) ?? repHour?.windDirectionDeg ?? 0,
    pressureHpa: liveNum(locCurrent?.surface_pressure) ?? repHour?.pressureHpa ?? null,
    cloudCoverPct: liveNum(locCurrent?.cloud_cover) ?? repHour?.cloudCoverPct ?? null,
    weatherCode: liveNum(locCurrent?.weather_code) ?? repHour?.weatherCode ?? 0,
    uvIndex:
      aqVal(aq?.current?.uv_index, aq?.hourly?.uv_index) ??
      optNum(repHour?.uvIndex) ??
      dailySummary.uvFallback ??
      null,
    usAqi: aqVal(aq?.current?.us_aqi, aq?.hourly?.us_aqi),
    tempHighF: dailySummary.tempHighF,
    tempLowF: dailySummary.tempLowF,
    sunrise: dailySummary.sunrise,
    sunset: dailySummary.sunset,
  };
}

function resolveTemperatureSeed(
  loc: OpenMeteoLocationPayload,
  isHistorical: boolean,
): { currentTemp: number | null; seedTemp: number } | null {
  const currentTemp = !isHistorical ? optNum(loc.current?.temperature_2m) : null;
  const firstHourlyTemp =
    loc.hourly?.temperature_2m?.find(
      (v): v is number => typeof v === 'number' && Number.isFinite(v),
    ) ?? null;
  if (currentTemp === null && firstHourlyTemp === null) return null;
  return { currentTemp, seedTemp: currentTemp ?? firstHourlyTemp! };
}

function assembleLocationCurrent(params: {
  mode: WeatherMode;
  loc: OpenMeteoLocationPayload;
  aq: OpenMeteoAirQualityPayload | null;
  aqHourIdx: number;
  repHour: Partial<HourlyPoint> | undefined;
  currentTemp: number | null;
  seedTemp: number;
  useLocalDailyIdx?: boolean;
}): StateCurrentMetrics {
  const temperatureF = params.currentTemp ?? params.repHour?.temperatureF ?? params.seedTemp;
  const localDailyIdx =
    params.mode === 'live' && params.useLocalDailyIdx
      ? resolveLocalDailyIndex(
          params.loc.daily?.time,
          params.loc.current?.time,
          params.loc.longitude,
        )
      : 0;
  const dailySummary = summarizeDailyWindow(
    params.loc.daily,
    params.mode === 'historical',
    temperatureF,
    localDailyIdx,
  );
  return buildCurrentMetrics({
    mode: params.mode,
    temperatureF,
    locCurrent: params.loc.current,
    aq: params.aq,
    aqHourIdx: params.aqHourIdx,
    repHour: params.repHour,
    dailySummary,
  });
}

function extractLocationSnapshot(
  loc: OpenMeteoLocationPayload,
  aq: OpenMeteoAirQualityPayload | null,
  stride: number,
  opts: { mode: WeatherMode; defaultFrameIndex?: number },
): { timezone: string; current: StateCurrentMetrics; timeline: TimelinePoint[] } | null {
  const hourly = loc.hourly;
  const times = hourly?.time ?? [];
  // Omit states/cities lacking any valid temperature rather than synthesizing 0°F
  const resolved = resolveTemperatureSeed(loc, opts.mode === 'historical');
  if (!resolved) return null;
  const { currentTemp, seedTemp } = resolved;

  const timeline: TimelinePoint[] = [];
  for (let h = 0; h < times.length; h += stride) {
    const t = times[h];
    if (!t) continue;
    const hourTemp = resolveHourlyTempF(hourly?.temperature_2m, h, seedTemp);
    timeline.push(extractTimelinePoint(hourly, h, ensureUtcIso(t), seedTemp, hourTemp));
  }

  const repHourIdx =
    opts.mode === 'live'
      ? findLiveHourIndex(times, loc.current?.time)
      : Math.min(
          clamp(
            opts.defaultFrameIndex ?? Math.floor(timeline.length / 2),
            0,
            Math.max(0, timeline.length - 1),
          ) * stride,
          Math.max(0, times.length - 1),
        );

  const repTemp =
    times.length > 0 ? resolveHourlyTempF(hourly?.temperature_2m, repHourIdx, seedTemp) : seedTemp;
  const repTimeStr = times[repHourIdx];
  const aqHourIdx = opts.mode === 'historical' ? findAqHourIndex(aq?.hourly?.time, repTimeStr) : -1;
  const repAqUv = aqHourIdx >= 0 ? optNum(aq?.hourly?.uv_index?.[aqHourIdx]) : null;
  const repHour =
    times.length > 0
      ? extractHourlyPoint(hourly, repHourIdx, repTimeStr!, repAqUv, seedTemp, repTemp)
      : undefined;

  return {
    timezone: loc.timezone ?? 'UTC',
    current: assembleLocationCurrent({
      mode: opts.mode,
      loc,
      aq,
      aqHourIdx,
      repHour,
      currentTemp,
      seedTemp,
      useLocalDailyIdx: true,
    }),
    timeline,
  };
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

interface StateChunkBatch {
  items: StateMeta[];
  locations: OpenMeteoLocationPayload[];
  aqLocations: (OpenMeteoAirQualityPayload | null)[];
}

function backfillStatesAndWarnings<T>(
  states: Record<string, T>,
  opts: {
    fullUsCoverage?: boolean;
    backfillStates?: Record<string, T>;
    hasRejectedChunk?: boolean;
    droppedLocations: number;
    warnings?: DataWarning[];
  },
): DataWarning[] | undefined {
  let backfilledMissing = false;
  if (opts.fullUsCoverage) {
    for (const meta of US_STATES) {
      if (states[meta.code]) continue;
      backfilledMissing = true;
      const prev = opts.backfillStates?.[meta.code];
      if (prev) states[meta.code] = prev;
    }
  }
  const warningList = new Set<DataWarning>();
  if (opts.hasRejectedChunk || backfilledMissing || opts.droppedLocations > 0) {
    warningList.add('partial-data');
  }
  for (const w of opts.warnings ?? []) warningList.add(w);
  return warningList.size > 0 ? Array.from(warningList) : undefined;
}

function finalizeChunkedStates<T>(
  states: Record<string, T>,
  freshCount: number,
  errorMsg: string,
  opts: {
    fullUsCoverage?: boolean;
    backfillStates?: Record<string, T>;
    hasRejectedChunk?: boolean;
    droppedLocations: number;
    warnings?: DataWarning[];
  },
): DataWarning[] | undefined {
  if (opts.fullUsCoverage && freshCount === 0) {
    throw new Error(errorMsg);
  }
  return backfillStatesAndWarnings(states, opts);
}

function projectStateBase(meta: StateMeta) {
  return { code: meta.code, name: meta.name, city: meta.primaryCity, lat: meta.lat, lon: meta.lon };
}

export function assembleStatesDataset(
  chunks: StateChunkBatch[],
  opts: {
    mode: WeatherMode;
    source: WeatherDatasetResponse['source'];
    startDate: string;
    endDate: string;
    presetId?: string;
    presetLabel?: string;
    defaultFrameIndex?: number;
    warnings?: DataWarning[];
    hasRejectedChunk?: boolean;
    backfillStates?: Record<string, StateWeatherSnapshot>;
    fullUsCoverage?: boolean;
  },
): WeatherDatasetResponse {
  const states: Record<string, StateWeatherSnapshot> = {};
  let timelineHours: string[] = [];
  let droppedLocations = 0;
  let freshCount = 0;

  for (const chunk of chunks) {
    const extracted = extractBatchSnapshots(chunk.items, chunk.locations, chunk.aqLocations, opts);
    droppedLocations += extracted.droppedCount;
    if (timelineHours.length === 0 && extracted.timelineHours.length > 0) {
      timelineHours = extracted.timelineHours;
    }
    for (const { item: meta, extracted: stateData } of extracted.entries) {
      states[meta.code] = { ...projectStateBase(meta), ...stateData };
      freshCount += 1;
    }
  }

  const warnings = finalizeChunkedStates(
    states,
    freshCount,
    'All Open-Meteo state batches failed',
    { ...opts, droppedLocations },
  );

  return {
    mode: opts.mode,
    source: opts.source,
    cached: false,
    ...(warnings ? { warnings } : {}),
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

export function shouldUseArchiveEndpoint(endDate: string): boolean {
  return endDate <= isoDateDaysAgo(5);
}

function isOpenMeteoError(raw: unknown): boolean {
  return Boolean(
    raw && typeof raw === 'object' && 'error' in raw && (raw as { error?: unknown }).error,
  );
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

function buildBaseOpenMeteoParams(
  latitude: string,
  longitude: string,
  timezone: string,
  dailyFields: string[],
  extra: Record<string, string>,
): URLSearchParams {
  return new URLSearchParams({
    latitude,
    longitude,
    daily: dailyFields.join(','),
    temperature_unit: 'fahrenheit',
    wind_speed_unit: 'mph',
    timezone,
    ...extra,
  });
}

function sliceHourlyFromDate(
  hourly: OpenMeteoLocationPayload['hourly'],
  minDate: string,
): OpenMeteoLocationPayload['hourly'] {
  if (!hourly?.time?.length) return hourly;
  const startIdx = hourly.time.findIndex((t) => t.slice(0, 10) >= minDate);
  if (startIdx <= 0) return hourly;
  const sliced: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(hourly)) {
    sliced[k] = Array.isArray(v) ? v.slice(startIdx) : v;
  }
  return sliced as OpenMeteoLocationPayload['hourly'];
}

async function fetchOpenMeteoPair<W, A>(opts: {
  latitude: string;
  longitude: string;
  timezone: string;
  isHistorical: boolean;
  startDate?: string;
  endDate?: string;
  currentFields?: string[];
  hourlyFields: string[] | ((useArchive: boolean) => string[]);
  dailyFields: string[] | ((useArchive: boolean) => string[]);
  forecastDays: number;
  includePastDay?: boolean;
  weatherTimeoutMs?: number;
  weatherRetries?: number;
  aqTimeoutMs?: number;
  skipAq?: boolean;
}): Promise<{
  weather: W;
  aq: A | null;
  aqUnavailable: boolean;
  startDate: string;
  endDate: string;
}> {
  const startDate = opts.isHistorical ? (opts.startDate ?? isoDateDaysAgo(5)) : isoDateDaysAgo(0);
  const endDate = opts.isHistorical ? (opts.endDate ?? isoDateDaysAgo(1)) : isoDateDaysAgo(-2);
  const useArchive = opts.isHistorical && shouldUseArchiveEndpoint(endDate);
  const baseUrl = useArchive ? ARCHIVE_BASE : FORECAST_BASE;
  const hourlyFields =
    typeof opts.hourlyFields === 'function' ? opts.hourlyFields(useArchive) : opts.hourlyFields;
  const dailyFields =
    typeof opts.dailyFields === 'function' ? opts.dailyFields(useArchive) : opts.dailyFields;

  const params = buildBaseOpenMeteoParams(
    opts.latitude,
    opts.longitude,
    opts.timezone,
    dailyFields,
    {
      hourly: hourlyFields.join(','),
      ...(opts.isHistorical
        ? { start_date: startDate, end_date: endDate }
        : {
            current: (opts.currentFields ?? CURRENT_BATCH_FIELDS).join(','),
            forecast_days: String(opts.forecastDays),
            ...(opts.includePastDay ? { past_days: '1' } : {}),
          }),
    },
  );

  const wantAq = !opts.isHistorical || startDate >= AQ_ARCHIVE_START;
  const canQueryAq = wantAq && !opts.skipAq;
  const aqParams = new URLSearchParams({
    latitude: opts.latitude,
    longitude: opts.longitude,
    timezone: opts.timezone,
  });
  if (!opts.isHistorical) {
    aqParams.set('current', 'us_aqi,uv_index');
  } else {
    aqParams.set('start_date', startDate);
    aqParams.set('end_date', endDate);
    aqParams.set('hourly', 'us_aqi,uv_index');
  }

  let aqRequestFailed = false;
  const [weather, aq] = await Promise.all([
    fetchJson<W>(`${baseUrl}?${params.toString()}`, opts.weatherTimeoutMs, opts.weatherRetries),
    canQueryAq
      ? fetchJson<A>(`${AIR_QUALITY_BASE}?${aqParams.toString()}`, opts.aqTimeoutMs, 0).catch(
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
    aqUnavailable: wantAq && (Boolean(opts.skipAq) || aqRequestFailed || aqInvalid),
    startDate,
    endDate,
  };
}

function assertOpenMeteoOk(raw: unknown): void {
  if (!raw || typeof raw !== 'object' || isOpenMeteoError(raw)) {
    const rawReason =
      raw && typeof raw === 'object' && 'reason' in raw
        ? (raw as { reason?: unknown }).reason
        : undefined;
    const reason = typeof rawReason === 'string' ? rawReason : '';
    if (/limit|quota|too many/i.test(reason)) {
      throw new RateLimitError(`Open-Meteo rate limit: ${reason}`);
    }
    throw new Error(
      reason
        ? `Open-Meteo returned an error payload: ${reason}`
        : 'Open-Meteo returned an error payload',
    );
  }
}

function validateOpenMeteoBatchPayload(
  raw: OpenMeteoLocationPayload | OpenMeteoLocationPayload[] | null | undefined,
  expectedCount: number,
): OpenMeteoLocationPayload[] {
  assertOpenMeteoOk(raw);
  const locations = normalizeArrayPayload(raw!);
  if (locations.length !== expectedCount) {
    throw new Error(`Open-Meteo location count mismatch (${locations.length}/${expectedCount})`);
  }
  for (const loc of locations) assertOpenMeteoOk(loc);
  return locations;
}

async function fetchBatchedWeatherAndAq(
  coords: Array<{ lat: number; lon: number }>,
  opts: {
    mode: WeatherMode;
    startDate?: string;
    endDate?: string;
    precision?: number;
    skipAq?: boolean;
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
    currentFields: CURRENT_BATCH_FIELDS,
    hourlyFields: isHistorical
      ? [...HOURLY_TIMELINE_FIELDS, 'cloud_cover']
      : [...HOURLY_TIMELINE_FIELDS, 'precipitation_probability'],
    dailyFields: isHistorical
      ? DAILY_BATCH_FIELDS
      : [...DAILY_BATCH_FIELDS, 'precipitation_probability_max', 'uv_index_max'],
    forecastDays: 3,
    includePastDay: !isHistorical,
    weatherTimeoutMs: isHistorical ? 18_000 : 12_000,
    weatherRetries: 1,
    aqTimeoutMs: isHistorical ? 8_000 : 4_000,
    skipAq: opts.skipAq,
  });

  const locations = validateOpenMeteoBatchPayload(weather, coords.length).map((loc) =>
    isHistorical ? loc : { ...loc, hourly: sliceHourlyFromDate(loc.hourly, startDate) },
  );
  const normalizedAq = aq ? normalizeArrayPayload(aq) : [];
  const aqCountMismatch = !aqUnavailable && Boolean(aq) && normalizedAq.length !== coords.length;

  return {
    locations,
    aqLocations: aqCountMismatch
      ? coords.map(() => null)
      : coords.map((_, idx) => normalizedAq[idx] ?? null),
    aqUnavailable: aqUnavailable || aqCountMismatch,
    startDate,
    endDate,
  };
}

async function executeChunkedStateWaves<T>(
  fetchChunk: (chunk: StateMeta[]) => Promise<T>,
  logLabel: string,
): Promise<{
  goodChunks: Array<{ items: StateMeta[]; value: T }>;
  hasRejectedChunk: boolean;
}> {
  const chunks = chunkArray(US_STATES, STATE_BATCH_CHUNK_SIZE);
  const settled: PromiseSettledResult<T>[] = [];
  let abortedForRateLimit = false;

  // Limit wave size to 2 chunks (<=4 outbound requests) to stay under Worker connection limits
  for (let start = 0; start < chunks.length; start += STATE_BATCH_CONCURRENCY) {
    if (abortedForRateLimit) {
      for (let j = start; j < chunks.length; j += 1) {
        settled.push({
          status: 'rejected',
          reason: new RateLimitError('Skipped chunk after Open-Meteo rate limit'),
        });
      }
      break;
    }
    const wave = chunks.slice(start, start + STATE_BATCH_CONCURRENCY);
    const waveResults = await Promise.allSettled(wave.map(fetchChunk));
    settled.push(...waveResults);

    const anyFulfilledSoFar = settled.some((r) => r.status === 'fulfilled');
    const waveAllRateLimited = waveResults.every(
      (r) => r.status === 'rejected' && isRateLimitError(r.reason),
    );
    if (!anyFulfilledSoFar && waveAllRateLimited) {
      abortedForRateLimit = true;
    }
  }

  const goodChunks: Array<{ items: StateMeta[]; value: T }> = [];
  let hasRejectedChunk = false;
  let firstError: unknown;
  let anyRateLimited = false;
  let maxRetryDelayMs: number | undefined;

  for (let i = 0; i < settled.length; i += 1) {
    const result = settled[i]!;
    const chunkMeta = chunks[i]!;
    if (result.status === 'rejected') {
      hasRejectedChunk = true;
      if (firstError === undefined) firstError = result.reason;
      if (isRateLimitError(result.reason)) {
        anyRateLimited = true;
        const delayMs = getUpstreamRetryDelayMs(result.reason);
        if (delayMs !== undefined) {
          maxRetryDelayMs =
            maxRetryDelayMs === undefined ? delayMs : Math.max(maxRetryDelayMs, delayMs);
        }
      }
      logUpstreamWarning(
        logLabel,
        result.reason instanceof Error ? result.reason.message : String(result.reason),
        { chunk: i, size: chunkMeta.length },
      );
      continue;
    }
    goodChunks.push({ items: chunkMeta, value: result.value });
  }

  if (goodChunks.length === 0) {
    if (anyRateLimited) {
      throw new RateLimitError('All Open-Meteo state batches failed', maxRetryDelayMs);
    }
    throw new Error('All Open-Meteo state batches failed', { cause: firstError });
  }

  return { goodChunks, hasRejectedChunk };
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
  const resolvedStartDate = opts.startDate ?? isoDateDaysAgo(opts.mode === 'historical' ? 5 : 0);
  const resolvedEndDate = opts.endDate ?? isoDateDaysAgo(opts.mode === 'historical' ? 1 : -2);
  let skipRemainingAq = false;
  const { goodChunks: rawChunks, hasRejectedChunk } = await executeChunkedStateWaves(
    async (chunk) => {
      const batch = await fetchBatchedWeatherAndAq(chunk, {
        mode: opts.mode,
        startDate: resolvedStartDate,
        endDate: resolvedEndDate,
        precision: 2,
        skipAq: skipRemainingAq,
      });
      if (batch.aqUnavailable) skipRemainingAq = true;
      return batch;
    },
    'Open-Meteo-batch',
  );

  let anyAqUnavailable = false;
  const goodChunks: StateChunkBatch[] = rawChunks.map(({ items, value: batch }) => {
    if (batch.aqUnavailable) anyAqUnavailable = true;
    return {
      items,
      locations: batch.locations,
      aqLocations: batch.aqLocations,
    };
  });

  return assembleStatesDataset(goodChunks, {
    ...opts,
    startDate: resolvedStartDate,
    endDate: resolvedEndDate,
    warnings: anyAqUnavailable ? ['aq-unavailable'] : undefined,
    hasRejectedChunk,
    backfillStates: opts.previousStates,
    fullUsCoverage: true,
  });
}

function extractDailyBase(
  daily: OpenMeteoLocationPayload['daily'],
  idx: number,
  fallbackMaxF: number,
  fallbackMinF: number,
): DailyPoint {
  return {
    date: daily?.time?.[idx] ?? '',
    tempMaxF: fallbackMaxF,
    tempMinF: fallbackMinF,
    precipitationSumMm: Math.max(0, num(daily?.precipitation_sum?.[idx], 0)),
    precipitationProbMax: optNum(daily?.precipitation_probability_max?.[idx]),
    windSpeedMaxMph: Math.max(0, num(daily?.wind_speed_10m_max?.[idx], 0)),
    uvIndexMax: optNum(daily?.uv_index_max?.[idx]),
    weatherCode: num(daily?.weather_code?.[idx], 0),
    sunrise: daily?.sunrise?.[idx] ?? undefined,
    sunset: daily?.sunset?.[idx] ?? undefined,
  };
}

function extractStateForecastDays(loc: OpenMeteoLocationPayload): ForecastDaySummary[] {
  const daily = loc.daily;
  const times = daily?.time ?? [];
  const days: ForecastDaySummary[] = [];

  for (let i = 0; i < times.length; i += 1) {
    const date = times[i];
    if (!date) continue;
    const rawMax = optNum(daily?.temperature_2m_max?.[i]);
    const rawMin = optNum(daily?.temperature_2m_min?.[i]);
    const rawMean = optNum(daily?.temperature_2m_mean?.[i]);
    if (rawMax === null && rawMin === null && rawMean === null) continue;

    const tempMaxF = rawMax ?? rawMin ?? rawMean!;
    const tempMinF = rawMin ?? rawMax ?? rawMean!;
    const base = extractDailyBase(daily, i, tempMaxF, tempMinF);

    days.push({
      date: base.date,
      tempMaxF: base.tempMaxF,
      tempMinF: base.tempMinF,
      tempMeanF: rawMean ?? round1((tempMaxF + tempMinF) / 2),
      apparentTempMaxF: optNum(daily?.apparent_temperature_max?.[i]) ?? tempMaxF,
      apparentTempMinF: optNum(daily?.apparent_temperature_min?.[i]) ?? tempMinF,
      weatherCode: base.weatherCode,
      precipitationSumMm: base.precipitationSumMm,
      precipitationProbMax: base.precipitationProbMax,
      windSpeedMaxMph: base.windSpeedMaxMph,
      windDirectionDominantDeg: num(daily?.wind_direction_10m_dominant?.[i], 0),
      humidityMean: optNum(daily?.relative_humidity_2m_mean?.[i]),
      uvIndexMax: base.uvIndexMax,
    });
  }

  return days;
}

function resolveCanonicalForecastDates(states: readonly StateForecastSnapshot[]): string[] {
  let intersection: Set<string> | null = null;
  const union = new Set<string>();

  for (const snap of states) {
    const stateDates = new Set(snap.days.map((d) => d.date));
    for (const d of stateDates) union.add(d);
    if (intersection === null) {
      intersection = stateDates;
    } else {
      for (const d of Array.from(intersection)) {
        if (!stateDates.has(d)) intersection.delete(d);
      }
    }
  }

  const chosen = intersection && intersection.size > 0 ? intersection : union;
  return Array.from(chosen).sort((a, b) => a.localeCompare(b));
}

export function assembleStatesForecastDataset(
  chunks: ReadonlyArray<{ items: StateMeta[]; locations: OpenMeteoLocationPayload[] }>,
  opts: {
    hasRejectedChunk?: boolean;
    backfillStates?: Record<string, StateForecastSnapshot>;
  } = {},
): StatesForecastResponse {
  const states: Record<string, StateForecastSnapshot> = {};
  const freshStates: StateForecastSnapshot[] = [];
  let droppedLocations = 0;

  for (const chunk of chunks) {
    for (let idx = 0; idx < chunk.items.length; idx += 1) {
      const meta = chunk.items[idx];
      const loc = chunk.locations[idx];
      if (!meta || !loc) {
        droppedLocations += 1;
        continue;
      }
      const days = extractStateForecastDays(loc);
      if (days.length === 0) {
        droppedLocations += 1;
        continue;
      }
      const snap: StateForecastSnapshot = {
        ...projectStateBase(meta),
        timezone: loc.timezone ?? 'UTC',
        days,
      };
      states[meta.code] = snap;
      freshStates.push(snap);
    }
  }

  const warnings = finalizeChunkedStates(
    states,
    freshStates.length,
    'All Open-Meteo forecast batches failed',
    { ...opts, fullUsCoverage: true, droppedLocations },
  );

  return {
    source: 'open-meteo-forecast',
    cached: false,
    ...(warnings ? { warnings } : {}),
    fetchedAt: new Date().toISOString(),
    dates: resolveCanonicalForecastDates(freshStates),
    states,
  };
}

async function fetchForecastChunk(chunk: StateMeta[]): Promise<OpenMeteoLocationPayload[]> {
  const params = buildBaseOpenMeteoParams(
    chunk.map((c) => c.lat.toFixed(2)).join(','),
    chunk.map((c) => c.lon.toFixed(2)).join(','),
    'auto',
    DAILY_FORECAST_SEARCH_FIELDS,
    { past_days: '1', forecast_days: '5' },
  );
  const raw = await fetchJson<OpenMeteoLocationPayload | OpenMeteoLocationPayload[]>(
    `${FORECAST_BASE}?${params.toString()}`,
    12_000,
    1,
  );
  return validateOpenMeteoBatchPayload(raw, chunk.length);
}

export async function fetchAllStatesForecast(
  previousStates?: Record<string, StateForecastSnapshot>,
): Promise<StatesForecastResponse> {
  const { goodChunks, hasRejectedChunk } = await executeChunkedStateWaves(
    fetchForecastChunk,
    'Open-Meteo-forecast',
  );
  return assembleStatesForecastDataset(
    goodChunks.map(({ items, value }) => ({ items, locations: value })),
    { hasRejectedChunk, backfillStates: previousStates },
  );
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
    source: shouldUseArchiveEndpoint(opts.endDate) ? 'open-meteo-archive' : 'open-meteo-forecast',
    ...opts,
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
  const meta = STATE_BY_CODE[upperCode];
  const citiesList = TOP_CITIES_BY_STATE[upperCode];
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
  assertOpenMeteoOk(weatherData);
  const resolved = weatherData.hourly?.time?.length
    ? resolveTemperatureSeed(weatherData, opts.isHistorical)
    : null;
  if (!resolved) {
    throw new Error('Open-Meteo returned invalid detail payload');
  }
  const { currentTemp, seedTemp } = resolved;
  const hourlyRaw = weatherData.hourly!;
  const dailyRaw = weatherData.daily;
  const hTimes = hourlyRaw.time ?? [];

  const validAq = aqData && !isOpenMeteoError(aqData) ? aqData : null;
  const aqTimesMap = buildTimeIndexMap(validAq?.hourly?.time);
  const aqUvSeries = validAq?.hourly?.uv_index;
  const hourly: HourlyPoint[] = hTimes.map((t, idx) => {
    const hourTemp = resolveHourlyTempF(hourlyRaw?.temperature_2m, idx, seedTemp);
    const aqIdx = aqTimesMap.get(normalizeAqTimeKey(t));
    const aqUvVal = aqIdx !== undefined ? optNum(aqUvSeries?.[aqIdx]) : null;
    return extractHourlyPoint(hourlyRaw, idx, t, aqUvVal, seedTemp, hourTemp);
  });

  const dTimes = dailyRaw?.time ?? [];
  const daily: DailyPoint[] = dTimes.map((_date, idx) =>
    extractDailyBase(
      dailyRaw,
      idx,
      optNum(dailyRaw?.temperature_2m_max?.[idx]) ?? seedTemp,
      optNum(dailyRaw?.temperature_2m_min?.[idx]) ?? seedTemp,
    ),
  );

  const repHourIdx = opts.isHistorical
    ? clamp(Math.floor(hourly.length / 2), 0, Math.max(0, hourly.length - 1))
    : findLiveHourIndex(hTimes, weatherData.current?.time);
  const repTimeStr = hTimes[repHourIdx];
  const current = assembleLocationCurrent({
    mode: opts.isHistorical ? 'historical' : 'live',
    loc: weatherData,
    aq: validAq,
    aqHourIdx: repTimeStr ? (aqTimesMap.get(normalizeAqTimeKey(repTimeStr)) ?? -1) : -1,
    repHour: hourly[repHourIdx],
    currentTemp,
    seedTemp,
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
  const meta = STATE_BY_CODE[upperCode];
  if (!meta) {
    throw new Error(`Unknown state code: ${opts.code}`);
  }

  const cityObj = findStateCity(upperCode, opts.cityName) ?? meta.cities[0]!;

  const isHistorical = opts.mode === 'historical' && Boolean(opts.startDate && opts.endDate);

  const {
    weather: weatherData,
    aq: aqData,
    aqUnavailable,
  } = await fetchOpenMeteoPair<OpenMeteoLocationPayload, OpenMeteoAirQualityPayload>({
    latitude: cityObj.lat.toFixed(4),
    longitude: cityObj.lon.toFixed(4),
    timezone: 'auto',
    isHistorical,
    startDate: opts.startDate,
    endDate: opts.endDate,
    currentFields: CURRENT_DETAIL_FIELDS,
    hourlyFields: (useArchive) =>
      useArchive
        ? HOURLY_BASE_FIELDS
        : [...HOURLY_BASE_FIELDS, 'precipitation_probability', 'uv_index'],
    dailyFields: (useArchive) => [
      ...DAILY_BASE_FIELDS,
      ...(useArchive ? [] : ['precipitation_probability_max', 'uv_index_max']),
      'wind_speed_10m_max',
    ],
    forecastDays: 3,
    weatherTimeoutMs: 12_000,
    weatherRetries: 1,
    aqTimeoutMs: 6_000,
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
