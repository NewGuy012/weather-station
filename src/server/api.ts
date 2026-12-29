import { setBoundedLru } from '../shared/lru';
import {
  DEFAULT_HISTORICAL_PRESET,
  PRESET_BY_ID,
  findHistoricalPresetByRange,
  validateArchiveDateRange,
} from '../shared/presets';
import { RADAR_BBOX_4326, type RadarRegion, formatUtcIsoSeconds } from '../shared/radar';
import { STATE_BY_CODE, findStateCity } from '../shared/states';
import type {
  AlertsResponse,
  DataWarning,
  HistoricalPreset,
  RadarFramesResponse,
  StateCitiesWeatherResponse,
  StateDetailResponse,
  StatesForecastResponse,
  WeatherDatasetResponse,
  WeatherMode,
} from '../shared/types';
import { clamp } from '../shared/units';
import type { WorkerWeatherCache } from '../worker/cache';
import {
  RateLimitError,
  getUpstreamRetryDelayMs,
  isRateLimitError,
  isTimeoutError,
  logUpstreamWarning,
} from './providers/http';
import { fetchActiveNwsAlerts } from './providers/nws';
import {
  fetchAllStatesForecast,
  fetchAllStatesHistorical,
  fetchAllStatesLive,
  fetchStateDetail,
  fetchStateTopCitiesWeather,
  shouldUseArchiveEndpoint,
} from './providers/openMeteo';
import { fetchLiveRadarFrames, fetchRadarImagePng } from './providers/radar';

const LIVE_WEATHER_TTL_MS = 15 * 60_000;
const PARTIAL_LIVE_TTL_MS = 2 * 60_000;
const ALERTS_TTL_MS = 5 * 60_000;
const WEATHER_STALE_GRACE_MS = 24 * 60 * 60_000;
const NO_STALE_GRACE_MS = 0;
const RADAR_FRAMES_TTL_MS = 3 * 60_000;
const RADAR_FALLBACK_TTL_MS = 30_000;
const LIVE_RADAR_IMAGE_TTL_MS = 15 * 60_000;
const LIVE_REFRESH_COOLDOWN_MS = 60_000;
const LIVE_WEATHER_BROWSER_MAX_AGE_S = 180;
const DEGRADED_WEATHER_BROWSER_MAX_AGE_S = 60;
const ALERTS_BROWSER_MAX_AGE_S = 120;
const RADAR_FRAMES_BROWSER_MAX_AGE_S = 120;
const RADAR_FALLBACK_BROWSER_MAX_AGE_S = 30;
const LIVE_RADAR_IMAGE_BROWSER_MAX_AGE_S = 900;
const MIN_RADAR_MS = Date.UTC(1995, 0, 1);
const UPSTREAM_ERROR_COOLDOWN_MS = 20_000;
const MIN_RATE_LIMIT_COOLDOWN_MS = 5_000;
const DEFAULT_RATE_LIMIT_COOLDOWN_MS = 30_000;
const MAX_RATE_LIMIT_COOLDOWN_MS = 65_000;
const MAX_COOLDOWN_ENTRIES = 64;

interface UpstreamCooldownEntry {
  until: number;
  rateLimited: boolean;
}

const upstreamCooldowns = new Map<string, UpstreamCooldownEntry>();

export function clearApiCooldowns(): void {
  upstreamCooldowns.clear();
}

export const HSTS_HEADER = 'max-age=31536000; includeSubDomains';

const BASE_SECURITY_HEADERS: Record<string, string> = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Cross-Origin-Resource-Policy': 'same-origin',
};

export const API_SECURITY_HEADERS: Record<string, string> = {
  ...BASE_SECURITY_HEADERS,
  'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
};

export const ASSET_SECURITY_HEADERS: Record<string, string> = {
  ...BASE_SECURITY_HEADERS,
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  'Content-Security-Policy':
    "default-src 'self'; script-src 'self'; script-src-attr 'none'; style-src 'self' 'unsafe-inline'; style-src-elem 'self'; style-src-attr 'unsafe-inline'; img-src 'self' blob:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
};

function securityHeaders(cacheControl: string, extraHeaders?: HeadersInit): Headers {
  const headers = new Headers(extraHeaders);
  for (const [k, v] of Object.entries(API_SECURITY_HEADERS)) {
    headers.set(k, v);
  }
  headers.set('Cache-Control', cacheControl);
  return headers;
}

const JSON_CONTENT_TYPE = 'application/json; charset=utf-8';

function rawJsonResponse(
  rawJson: BodyInit,
  status = 200,
  cacheControl = 'no-store',
  extraHeaders?: HeadersInit,
): Response {
  const headers = securityHeaders(cacheControl, extraHeaders);
  headers.set('Content-Type', JSON_CONTENT_TYPE);
  return new Response(rawJson, { status, headers });
}

function jsonResponse(
  data: unknown,
  status = 200,
  cacheControl = 'no-store',
  extraHeaders?: HeadersInit,
): Response {
  return Response.json(data, { status, headers: securityHeaders(cacheControl, extraHeaders) });
}

export function jsonError(status: number, message: string, extraHeaders?: HeadersInit): Response {
  return jsonResponse({ error: message }, status, 'no-store', extraHeaders);
}

function pngResponse(
  bytes: Uint8Array,
  contentType: string,
  cacheStatus: 'hit' | 'miss',
  mode: WeatherMode,
): Response {
  const cacheControl =
    mode === 'historical'
      ? 'public, max-age=86400'
      : `public, max-age=${LIVE_RADAR_IMAGE_BROWSER_MAX_AGE_S}`;
  return new Response(bytes as Uint8Array<ArrayBuffer>, {
    headers: securityHeaders(cacheControl, {
      'Content-Type': contentType,
      'X-Radar-Cache': cacheStatus,
    }),
  });
}

function parseMode(url: URL): WeatherMode {
  return url.searchParams.get('mode') === 'live' ? 'live' : 'historical';
}

function parseUtcTimestamp(
  value: string | null,
  opts: { liveWindowOnly?: boolean; stepMinutes?: number } = {},
): string | null {
  if (typeof value !== 'string') return null;
  const m = value.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.000)?)?Z$/);
  if (!m) return null;
  const [y = 0, mo = 1, d = 1, hh = 0, mm = 0, ss = 0] = m.slice(1).map((v) => Number(v ?? '0'));
  const dt = new Date(Date.UTC(y, mo - 1, d, hh, mm, ss));
  if (
    dt.getUTCFullYear() !== y ||
    dt.getUTCMonth() !== mo - 1 ||
    dt.getUTCDate() !== d ||
    dt.getUTCHours() !== hh ||
    dt.getUTCMinutes() !== mm ||
    dt.getUTCSeconds() !== ss
  ) {
    return null;
  }
  const ms = dt.getTime();
  const now = Date.now();
  if (ms < MIN_RADAR_MS || ms > now + 10 * 60_000) return null;
  if (opts.liveWindowOnly && ms < now - 6 * 3_600_000) return null;
  if (opts.stepMinutes && ms % (opts.stepMinutes * 60_000) !== 0) return null;
  return formatUtcIsoSeconds(ms);
}

function resolveHistoricalRange(
  url: URL,
):
  | { ok: true; startDate: string; endDate: string; preset?: HistoricalPreset }
  | { ok: false; error: Response } {
  const presetId = url.searchParams.get('preset');
  const preset = presetId !== null ? PRESET_BY_ID[presetId] : undefined;
  if (presetId !== null && !preset) {
    return { ok: false, error: jsonError(400, 'Unknown historical preset') };
  }
  if (preset) {
    return { ok: true, startDate: preset.startDate, endDate: preset.endDate, preset };
  }

  const startParam = url.searchParams.get('startDate');
  const endParam = url.searchParams.get('endDate');
  const startDate = startParam ?? DEFAULT_HISTORICAL_PRESET.startDate;
  const endDate = endParam ?? startParam ?? DEFAULT_HISTORICAL_PRESET.endDate;
  const err = validateArchiveDateRange(startDate, endDate);
  if (err) return { ok: false, error: jsonError(400, err) };
  // Canonicalize explicit ranges matching a preset so both URL forms share metadata and KV persistence
  const matchedPreset = findHistoricalPresetByRange(startDate, endDate);
  return { ok: true, startDate, endDate, ...(matchedPreset ? { preset: matchedPreset } : {}) };
}

interface CachePolicy<T> {
  ttlMs: number | null | ((val: T) => number | null);
  staleGraceMs?: number;
  allowStale?: boolean;
  refreshCooldownMs?: number | ((cached: T) => number);
  kv?: {
    minWriteIntervalMs: number;
  };
}

const ALERTS_CACHE_POLICY: CachePolicy<AlertsResponse> = {
  ttlMs: ALERTS_TTL_MS,
  staleGraceMs: NO_STALE_GRACE_MS,
  allowStale: false,
};

function withWarnings(
  existing: DataWarning[] | undefined,
  ...add: DataWarning[]
): DataWarning[] | undefined {
  const set = new Set<DataWarning>(existing ?? []);
  for (const warning of add) set.add(warning);
  return set.size > 0 ? Array.from(set) : undefined;
}

function boundedPublicCacheControl(
  expiresAt: number | null,
  capSeconds: number,
  now = Date.now(),
): string {
  if (expiresAt === null) return `public, max-age=${capSeconds}`;
  const remainingSec = Math.ceil((expiresAt - now) / 1000);
  if (remainingSec <= 0) return 'no-store';
  return `public, max-age=${Math.min(capSeconds, remainingSec)}`;
}

function hasDegradedWarning(warnings?: DataWarning[]): boolean {
  return Boolean(
    warnings?.some(
      (w) => w === 'partial-data' || w === 'aq-unavailable' || w === 'alerts-unavailable',
    ),
  );
}

function weatherCacheControl(
  ttl: number | null,
  data: { stale?: boolean; warnings?: DataWarning[] },
  expiresAt: number | null,
): string {
  if (ttl === null) return 'public, max-age=86400';
  if (data.stale) return 'no-store';
  if (hasDegradedWarning(data.warnings)) {
    return boundedPublicCacheControl(expiresAt, DEGRADED_WEATHER_BROWSER_MAX_AGE_S);
  }
  return boundedPublicCacheControl(expiresAt, LIVE_WEATHER_BROWSER_MAX_AGE_S);
}

function weatherCachePolicy<T extends { warnings?: DataWarning[] }>(
  ttl: number | null,
  kv?: CachePolicy<T>['kv'],
): CachePolicy<T> {
  if (ttl === null) return { ttlMs: null, ...(kv ? { kv } : {}) };
  return {
    ttlMs: (val) => (hasDegradedWarning(val.warnings) ? PARTIAL_LIVE_TTL_MS : ttl),
    staleGraceMs: WEATHER_STALE_GRACE_MS,
    allowStale: true,
    ...(kv ? { kv } : {}),
  };
}

function resolveFailureCooldown(err: unknown, now = Date.now()): UpstreamCooldownEntry {
  if (isRateLimitError(err)) {
    const retryDelayMs = getUpstreamRetryDelayMs(err);
    const ms =
      retryDelayMs !== undefined
        ? clamp(retryDelayMs, MIN_RATE_LIMIT_COOLDOWN_MS, MAX_RATE_LIMIT_COOLDOWN_MS)
        : DEFAULT_RATE_LIMIT_COOLDOWN_MS;
    return { until: now + ms, rateLimited: true };
  }
  return { until: now + UPSTREAM_ERROR_COOLDOWN_MS, rateLimited: false };
}

async function getOrCache<T>(
  cache: WorkerWeatherCache,
  key: string,
  policy: CachePolicy<T>,
  fetcher: (previous?: T) => Promise<T>,
  forceRefresh = false,
  bakeCachedFlag = false,
): Promise<{
  value: T;
  rawJson?: string;
  fromCache: boolean;
  stale: boolean;
  degraded: boolean;
  cachedBaked: boolean;
  expiresAt: number | null;
}> {
  const now = Date.now();
  const allowRefresh = forceRefresh && policy.ttlMs !== null;
  const allowStale = policy.allowStale !== false;
  const hit = await cache.getJson<T>(key, now, allowStale, policy.kv ? { useKv: true } : undefined);
  const cooldownMs =
    hit && typeof policy.refreshCooldownMs === 'function'
      ? policy.refreshCooldownMs(hit.value)
      : typeof policy.refreshCooldownMs === 'number'
        ? policy.refreshCooldownMs
        : LIVE_REFRESH_COOLDOWN_MS;

  if (hit && !hit.stale && (!allowRefresh || now - hit.createdAt < cooldownMs)) {
    return {
      value: hit.value,
      rawJson: hit.rawJson,
      fromCache: true,
      stale: false,
      degraded: Boolean(hit.degraded),
      cachedBaked: Boolean(hit.cachedBaked),
      expiresAt: hit.expiresAt,
    };
  }

  const activeCooldown = upstreamCooldowns.get(key);
  if (activeCooldown) {
    if (activeCooldown.until <= now) {
      upstreamCooldowns.delete(key);
    } else if (hit && allowStale && (activeCooldown.rateLimited || !forceRefresh)) {
      return {
        value: hit.value,
        rawJson: hit.rawJson,
        fromCache: true,
        stale: Boolean(hit.stale),
        degraded: Boolean(hit.degraded),
        cachedBaked: Boolean(hit.cachedBaked),
        expiresAt: hit.stale ? null : hit.expiresAt,
      };
    } else if (activeCooldown.rateLimited) {
      throw new RateLimitError('Upstream rate-limit cooldown active', activeCooldown.until - now);
    }
  }

  try {
    // Keep fetches request-scoped; sharing promises across Worker requests triggers handle_cross_request_promise_resolution errors
    const val = await fetcher(hit?.value);
    const resolvedTtl = typeof policy.ttlMs === 'function' ? policy.ttlMs(val) : policy.ttlMs;
    const writeTime = Date.now();
    const degraded = hasDegradedWarning((val as { warnings?: DataWarning[] } | null)?.warnings);
    const cacheVal = bakeCachedFlag ? { ...val, cached: true } : val;
    const cacheRawJson = JSON.stringify(cacheVal);
    await cache.setJson(key, cacheVal, resolvedTtl, writeTime, policy.staleGraceMs, {
      ...(policy.kv ? { persistKv: true, minWriteIntervalMs: policy.kv.minWriteIntervalMs } : {}),
      degraded,
      cachedBaked: bakeCachedFlag,
      rawJson: cacheRawJson,
    });
    upstreamCooldowns.delete(key);
    return {
      value: val,
      rawJson: bakeCachedFlag ? undefined : cacheRawJson,
      fromCache: false,
      stale: false,
      degraded,
      cachedBaked: false,
      expiresAt: resolvedTtl === null ? null : writeTime + resolvedTtl,
    };
  } catch (err) {
    const failNow = Date.now();
    if (hit && allowStale) {
      const nextCooldown = resolveFailureCooldown(err, failNow);
      setBoundedLru(upstreamCooldowns, key, nextCooldown, MAX_COOLDOWN_ENTRIES);
      logUpstreamWarning('cache-stale-fallback', err instanceof Error ? err.message : String(err), {
        key,
        cooldownMs: Math.max(0, nextCooldown.until - failNow),
        rateLimited: nextCooldown.rateLimited,
      });
      return {
        value: hit.value,
        fromCache: true,
        stale: true,
        degraded: Boolean(hit.degraded),
        cachedBaked: false,
        expiresAt: null,
      };
    }
    if (isRateLimitError(err)) {
      const nextCooldown = resolveFailureCooldown(err, failNow);
      setBoundedLru(upstreamCooldowns, key, nextCooldown, MAX_COOLDOWN_ENTRIES);
      logUpstreamWarning(
        'cache-rate-limit-cooldown',
        err instanceof Error ? err.message : String(err),
        {
          key,
          cooldownMs: Math.max(0, nextCooldown.until - failNow),
          rateLimited: true,
        },
      );
    }
    throw err;
  }
}

async function cachedJson<
  T extends { cached?: boolean; stale?: boolean; warnings?: DataWarning[] },
>(
  cache: WorkerWeatherCache,
  key: string,
  policy: CachePolicy<T>,
  fetcher: (previous?: T) => Promise<T>,
  forceRefresh = false,
): Promise<{ data: T; rawJson?: string; expiresAt: number | null }> {
  const res = await getOrCache(cache, key, policy, fetcher, forceRefresh, true);
  if (!res.fromCache) return { data: res.value, expiresAt: res.expiresAt };
  if (!res.stale) {
    if (res.cachedBaked && res.rawJson !== undefined) {
      return { data: res.value, rawJson: res.rawJson, expiresAt: res.expiresAt };
    }
    return { data: { ...res.value, cached: true }, expiresAt: res.expiresAt };
  }
  const warnings = withWarnings(res.value.warnings, 'stale-cache');
  return {
    data: {
      ...res.value,
      cached: true,
      stale: true,
      ...(warnings ? { warnings } : {}),
    },
    expiresAt: null,
  };
}

/** Fast-path raw JSON response avoiding JSON.parse + JSON.stringify on fresh L1/Edge hits. */
async function cachedJsonResponse<
  T extends { cached?: boolean; stale?: boolean; warnings?: DataWarning[] },
>(
  cache: WorkerWeatherCache,
  key: string,
  policy: CachePolicy<T>,
  ttl: number | null,
  fetcher: (previous?: T) => Promise<T>,
  forceRefresh = false,
  buildCacheControl?: (
    data: { stale?: boolean; warnings?: DataWarning[] },
    expiresAt: number | null,
    degraded: boolean,
  ) => string,
): Promise<Response> {
  const now = Date.now();
  const allowRefresh = forceRefresh && policy.ttlMs !== null;
  const fixedCooldownMs =
    typeof policy.refreshCooldownMs === 'number'
      ? policy.refreshCooldownMs
      : LIVE_REFRESH_COOLDOWN_MS;
  if (!allowRefresh || typeof policy.refreshCooldownMs !== 'function') {
    const rawHit = await cache.getJsonRaw(key, now, false, policy.kv ? { useKv: true } : undefined);
    if (
      rawHit &&
      rawHit.cachedBaked &&
      (!allowRefresh || now - rawHit.createdAt < fixedCooldownMs)
    ) {
      const degraded = Boolean(rawHit.degraded);
      const cc = buildCacheControl
        ? buildCacheControl({}, rawHit.expiresAt, degraded)
        : weatherCacheControl(
            ttl,
            { warnings: degraded ? ['partial-data'] : undefined },
            rawHit.expiresAt,
          );
      return rawJsonResponse(rawHit.rawJson, 200, cc);
    }
  }
  const { data, rawJson, expiresAt } = await cachedJson(cache, key, policy, fetcher, forceRefresh);
  const cc = buildCacheControl
    ? buildCacheControl(data, expiresAt, hasDegradedWarning(data.warnings))
    : weatherCacheControl(ttl, data, expiresAt);
  return rawJson !== undefined ? rawJsonResponse(rawJson, 200, cc) : jsonResponse(data, 200, cc);
}

function historicalTtl(endDate: string): number | null {
  return shouldUseArchiveEndpoint(endDate) ? null : LIVE_WEATHER_TTL_MS;
}

export interface HandleApiOptions {
  loadSeed?: () => Promise<BodyInit | null>;
}

export async function handleApiRequest(
  req: Request,
  cache: WorkerWeatherCache,
  opts?: HandleApiOptions,
): Promise<Response | null> {
  const url = new URL(req.url);
  const path = url.pathname;

  if (!path.startsWith('/api/')) {
    return null;
  }

  const rawRes =
    req.method !== 'GET' && req.method !== 'HEAD'
      ? jsonError(405, 'Method not allowed', { Allow: 'GET, HEAD' })
      : await dispatchApi(url, path, cache, opts);

  let res = rawRes;
  if (req.method === 'HEAD') {
    await rawRes.body?.cancel().catch(() => {});
    res = new Response(null, { status: rawRes.status, headers: rawRes.headers });
  }
  if (url.protocol === 'https:') {
    res.headers.set('Strict-Transport-Security', HSTS_HEADER);
  }
  return res;
}

async function dispatchApi(
  url: URL,
  path: string,
  cache: WorkerWeatherCache,
  opts?: HandleApiOptions,
): Promise<Response> {
  try {
    if (path === '/api/health') {
      return jsonResponse({ ok: true, timestamp: new Date().toISOString() });
    }

    if (path === '/api/states') {
      const mode = parseMode(url);
      const forceRefresh = url.searchParams.get('refresh') === '1';

      if (mode === 'live') {
        return await cachedJsonResponse<WeatherDatasetResponse>(
          cache,
          'live:states',
          weatherCachePolicy(LIVE_WEATHER_TTL_MS, { minWriteIntervalMs: 5 * 60_000 }),
          LIVE_WEATHER_TTL_MS,
          (previous) => fetchAllStatesLive(previous?.states),
          forceRefresh,
        );
      }

      const range = resolveHistoricalRange(url);
      if (!range.ok) return range.error;
      const { startDate, endDate, preset } = range;

      if (
        startDate === DEFAULT_HISTORICAL_PRESET.startDate &&
        endDate === DEFAULT_HISTORICAL_PRESET.endDate &&
        opts?.loadSeed
      ) {
        const seedBody = await opts.loadSeed();
        if (seedBody !== null) {
          return rawJsonResponse(seedBody, 200, 'public, max-age=86400');
        }
      }

      const ttl = historicalTtl(endDate);
      return await cachedJsonResponse<WeatherDatasetResponse>(
        cache,
        `hist:states:${startDate}:${endDate}`,
        weatherCachePolicy(ttl, preset ? { minWriteIntervalMs: 60 * 60_000 } : undefined),
        ttl,
        (previous) =>
          fetchAllStatesHistorical({
            startDate,
            endDate,
            presetId: preset?.id,
            presetLabel: preset?.label,
            defaultFrameIndex: preset?.defaultFrameIndex,
            previousStates: previous?.states,
          }),
        forceRefresh,
      );
    }

    if (path === '/api/forecast/states') {
      const forceRefresh = url.searchParams.get('refresh') === '1';
      return await cachedJsonResponse<StatesForecastResponse>(
        cache,
        'live:forecast:states',
        weatherCachePolicy(LIVE_WEATHER_TTL_MS, { minWriteIntervalMs: 5 * 60_000 }),
        LIVE_WEATHER_TTL_MS,
        (previous) => fetchAllStatesForecast(previous?.states),
        forceRefresh,
      );
    }

    if (path.startsWith('/api/state/')) {
      const segments = path.slice('/api/state/'.length).split('/').filter(Boolean);
      const code = (segments[0] ?? '').trim().toUpperCase();
      if (!STATE_BY_CODE[code] || segments.length > 2) {
        return jsonError(404, 'Unknown state endpoint');
      }

      const mode = parseMode(url);
      const forceRefresh = url.searchParams.get('refresh') === '1';
      const range = mode === 'historical' ? resolveHistoricalRange(url) : null;
      if (range && !range.ok) return range.error;
      const ttl = mode === 'live' ? LIVE_WEATHER_TTL_MS : historicalTtl(range!.endDate);

      if (segments.length === 2) {
        if (segments[1] !== 'cities') {
          return jsonError(404, 'Unknown state endpoint');
        }

        const cacheKey =
          mode === 'live'
            ? `live:cities:${code}`
            : `hist:cities:${code}:${range!.startDate}:${range!.endDate}`;

        return await cachedJsonResponse<StateCitiesWeatherResponse>(
          cache,
          cacheKey,
          weatherCachePolicy(ttl),
          ttl,
          () =>
            fetchStateTopCitiesWeather({
              code,
              mode,
              startDate: range?.ok ? range.startDate : undefined,
              endDate: range?.ok ? range.endDate : undefined,
              defaultFrameIndex: range?.ok ? range.preset?.defaultFrameIndex : undefined,
            }),
          forceRefresh,
        );
      }

      const city = findStateCity(code, url.searchParams.get('city'))?.name ?? null;
      if (!city) {
        return jsonError(400, `Unknown city for state ${code}`);
      }

      const cacheKey =
        mode === 'live'
          ? `live:detail:${code}:${city}`
          : `hist:detail:${code}:${city}:${range!.startDate}:${range!.endDate}`;

      const fetchDetail = () =>
        fetchStateDetail({
          code,
          cityName: city,
          mode,
          startDate: range?.ok ? range.startDate : undefined,
          endDate: range?.ok ? range.endDate : undefined,
        });

      const shouldMergeAlerts = mode === 'live' && url.searchParams.get('alerts') !== '0';
      if (!shouldMergeAlerts) {
        return await cachedJsonResponse<StateDetailResponse>(
          cache,
          cacheKey,
          weatherCachePolicy(ttl),
          ttl,
          fetchDetail,
          forceRefresh,
        );
      }

      let alertsUnavailable = false;
      const [{ data: detail, expiresAt: detailExpiresAt }, alertsRes] = await Promise.all([
        cachedJson<StateDetailResponse>(
          cache,
          cacheKey,
          weatherCachePolicy(ttl),
          fetchDetail,
          forceRefresh,
        ),
        cachedJson(cache, 'live:alerts', ALERTS_CACHE_POLICY, fetchActiveNwsAlerts).catch((err) => {
          alertsUnavailable = true;
          logUpstreamWarning(
            'state-detail-alerts',
            err instanceof Error ? err.message : String(err),
            { code },
          );
          return null;
        }),
      ]);
      const warnings = alertsUnavailable
        ? withWarnings(detail.warnings, 'alerts-unavailable')
        : detail.warnings;
      const payload: StateDetailResponse = {
        ...detail,
        alerts: alertsRes?.data.byState[code] ?? [],
        ...(warnings ? { warnings } : {}),
      };
      const combinedExpiresAt =
        detailExpiresAt !== null && alertsRes?.expiresAt != null
          ? Math.min(detailExpiresAt, alertsRes.expiresAt)
          : detailExpiresAt;
      return jsonResponse(payload, 200, weatherCacheControl(ttl, payload, combinedExpiresAt));
    }

    if (path === '/api/alerts') {
      const forceRefresh = url.searchParams.get('refresh') === '1';
      return await cachedJsonResponse<AlertsResponse>(
        cache,
        'live:alerts',
        ALERTS_CACHE_POLICY,
        ALERTS_TTL_MS,
        fetchActiveNwsAlerts,
        forceRefresh,
        (_data, expiresAt) => boundedPublicCacheControl(expiresAt, ALERTS_BROWSER_MAX_AGE_S),
      );
    }

    if (path === '/api/radar/frames') {
      if (parseMode(url) !== 'live') {
        return jsonError(400, 'Only live radar frames are served by this endpoint');
      }

      const forceRefresh = url.searchParams.get('refresh') === '1';
      const {
        value: frames,
        rawJson,
        expiresAt,
      } = await getOrCache<RadarFramesResponse>(
        cache,
        'live:radar:frames',
        {
          ttlMs: (val) => (val.fallback ? RADAR_FALLBACK_TTL_MS : RADAR_FRAMES_TTL_MS),
          staleGraceMs: NO_STALE_GRACE_MS,
          allowStale: false,
          refreshCooldownMs: (val) => (val.fallback ? 0 : LIVE_REFRESH_COOLDOWN_MS),
        },
        fetchLiveRadarFrames,
        forceRefresh,
      );
      const cc = boundedPublicCacheControl(
        expiresAt,
        frames.fallback ? RADAR_FALLBACK_BROWSER_MAX_AGE_S : RADAR_FRAMES_BROWSER_MAX_AGE_S,
      );
      return rawJson !== undefined
        ? rawJsonResponse(rawJson, 200, cc)
        : jsonResponse(frames, 200, cc);
    }

    if (path === '/api/radar/image') {
      const mode = parseMode(url);
      const regionParam = url.searchParams.get('region') ?? 'conus';
      if (!RADAR_BBOX_4326[regionParam as RadarRegion]) {
        return jsonError(400, 'Invalid radar region');
      }
      const region = regionParam as RadarRegion;
      const ts = parseUtcTimestamp(
        url.searchParams.get('ts'),
        mode === 'live' ? { liveWindowOnly: true, stepMinutes: 1 } : { stepMinutes: 5 },
      );
      if (!ts) {
        return jsonError(400, 'Invalid ts query parameter');
      }
      if (mode === 'historical' && region !== 'conus') {
        return jsonError(404, 'Historical radar archive is only available for CONUS');
      }

      const key = `radar:${mode}:${region}:${ts}`;
      const hit = await cache.getBlob(key);
      if (hit) {
        return pngResponse(hit.data, hit.contentType, 'hit', mode);
      }

      const radarCooldownKey = `radar:src:${mode}`;
      const radarNow = Date.now();
      const activeRadarCooldown = upstreamCooldowns.get(radarCooldownKey);
      if (activeRadarCooldown) {
        if (activeRadarCooldown.until <= radarNow) {
          upstreamCooldowns.delete(radarCooldownKey);
        } else if (activeRadarCooldown.rateLimited) {
          throw new RateLimitError(
            'Radar upstream rate-limit cooldown active',
            activeRadarCooldown.until - radarNow,
          );
        } else {
          throw new Error('Radar upstream temporarily unavailable');
        }
      }

      let png: Uint8Array | null;
      try {
        png = await fetchRadarImagePng({ mode, region, timestamp: ts });
      } catch (err) {
        const failNow = Date.now();
        const nextCooldown = resolveFailureCooldown(err, failNow);
        setBoundedLru(upstreamCooldowns, radarCooldownKey, nextCooldown, MAX_COOLDOWN_ENTRIES);
        throw err;
      }
      if (png) {
        upstreamCooldowns.delete(radarCooldownKey);
        await cache.setBlob(
          key,
          png,
          'image/png',
          mode === 'live' ? LIVE_RADAR_IMAGE_TTL_MS : null,
        );
      }

      if (!png) {
        return jsonError(404, 'Radar frame unavailable for region/timestamp');
      }
      return pngResponse(png, 'image/png', 'miss', mode);
    }

    return jsonError(404, 'Unknown endpoint');
  } catch (err) {
    const rateLimited = isRateLimitError(err);
    const timedOut = !rateLimited && isTimeoutError(err);
    const kind = rateLimited ? 'rate_limit' : timedOut ? 'timeout' : 'upstream_error';
    console.error(
      JSON.stringify({
        level: 'error',
        event: 'api_error',
        path,
        kind,
        reason: err instanceof Error ? err.message : String(err),
      }),
    );
    const retryAfterMs = rateLimited ? getUpstreamRetryDelayMs(err) : undefined;
    const extraHeaders =
      retryAfterMs !== undefined && retryAfterMs > 0
        ? { 'Retry-After': String(Math.max(1, Math.ceil(retryAfterMs / 1000))) }
        : undefined;
    if (rateLimited) {
      return jsonError(
        503,
        'Weather service is temporarily rate-limited — retry shortly',
        extraHeaders,
      );
    }
    if (timedOut) {
      return jsonError(504, 'Upstream weather service timed out — please retry', extraHeaders);
    }
    return jsonError(502, 'Upstream weather service unavailable', extraHeaders);
  }
}
