import { DEFAULT_HISTORICAL_PRESET, HISTORICAL_PRESETS } from '../shared/presets';
import {
  RADAR_BBOX_4326,
  type RadarRegion,
  buildHistoricalRadarFrames,
} from '../shared/radar';
import { STATE_BY_CODE } from '../shared/states';
import { findStateCity } from '../shared/topCities';
import type {
  AlertsResponse,
  DataWarning,
  HistoricalPreset,
  RadarFramesResponse,
  StateCitiesWeatherResponse,
  StateDetailResponse,
  WeatherDatasetResponse,
  WeatherMode,
} from '../shared/types';
import type { WeatherCacheStore } from '../worker/cache';
import seedHistorical from './data/seedHistorical.json';
import { logUpstreamWarning } from './providers/http';
import { fetchActiveNwsAlerts } from './providers/nws';
import {
  fetchAllStatesHistorical,
  fetchAllStatesLive,
  fetchStateDetail,
  fetchStateTopCitiesWeather,
  isoDateDaysAgo,
  shouldUseArchiveEndpoint,
} from './providers/openMeteo';
import { fetchLiveRadarFrames, fetchRadarImagePng } from './providers/radar';

const LIVE_WEATHER_TTL_MS = 15 * 60_000;
const PARTIAL_LIVE_TTL_MS = 2 * 60_000;
const ALERTS_TTL_MS = 5 * 60_000;
const WEATHER_STALE_GRACE_MS = 6 * 60 * 60_000;
const NO_STALE_GRACE_MS = 0;
const RADAR_FRAMES_TTL_MS = 3 * 60_000;
const RADAR_FALLBACK_TTL_MS = 30_000;
const LIVE_RADAR_IMAGE_TTL_MS = 10 * 60_000;
const LIVE_REFRESH_COOLDOWN_MS = 60_000;
const MIN_ARCHIVE_DATE = '1940-01-01';
const MIN_RADAR_MS = Date.UTC(1995, 0, 1);

const inFlight = new Map<string, Promise<unknown>>();

const BASE_SECURITY_HEADERS: Record<string, string> = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Cross-Origin-Resource-Policy': 'same-origin',
};

export const ASSET_SECURITY_HEADERS: Record<string, string> = {
  ...BASE_SECURITY_HEADERS,
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  'Content-Security-Policy':
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; connect-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'; form-action 'none'",
};

function securityHeaders(cacheControl: string, extraHeaders?: HeadersInit): Headers {
  const headers = new Headers(extraHeaders);
  for (const [k, v] of Object.entries(BASE_SECURITY_HEADERS)) {
    headers.set(k, v);
  }
  headers.set('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'");
  headers.set('Cache-Control', cacheControl);
  return headers;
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
  return new Response(bytes as Uint8Array<ArrayBuffer>, {
    headers: securityHeaders(mode === 'historical' ? 'public, max-age=86400' : 'public, max-age=300', {
      'Content-Type': contentType,
      'X-Radar-Cache': cacheStatus,
    }),
  });
}

function parseMode(url: URL): WeatherMode {
  return url.searchParams.get('mode') === 'live' ? 'live' : 'historical';
}

function isValidIsoDate(value: string | null): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  if (value < MIN_ARCHIVE_DATE || value > isoDateDaysAgo(-2)) return false;
  const [y, m, d] = value.split('-').map(Number);
  const dt = new Date(Date.UTC(y!, m! - 1, d!));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m! - 1 && dt.getUTCDate() === d;
}

function parseUtcTimestamp(value: string | null, liveWindowOnly = false): string | null {
  if (typeof value !== 'string') return null;
  const m = value.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.000)?)?Z$/);
  if (!m) return null;
  const [y, mo, d, hh, mm, ss] = m.slice(1).map((v) => Number(v ?? '0'));
  const dt = new Date(Date.UTC(y!, mo! - 1, d!, hh!, mm!, ss!));
  if (
    dt.getUTCFullYear() !== y ||
    dt.getUTCMonth() !== mo! - 1 ||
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
  if (liveWindowOnly && ms < now - 6 * 3_600_000) return null;
  return dt.toISOString().replace(/\.\d{3}Z$/, 'Z');
}

function resolveHistoricalRange(url: URL):
  | { ok: true; startDate: string; endDate: string; preset?: HistoricalPreset }
  | { ok: false; error: Response } {
  const presetId = url.searchParams.get('preset');
  const preset = HISTORICAL_PRESETS.find((p) => p.id === presetId);
  const startParam = url.searchParams.get('startDate');
  const endParam = url.searchParams.get('endDate');

  if (!preset) {
    if (startParam !== null && !isValidIsoDate(startParam)) {
      return { ok: false, error: jsonError(400, 'Invalid startDate (expected YYYY-MM-DD in 1940..present)') };
    }
    if (endParam !== null && !isValidIsoDate(endParam)) {
      return { ok: false, error: jsonError(400, 'Invalid endDate (expected YYYY-MM-DD in 1940..present)') };
    }
  }

  const startDate = preset ? preset.startDate : startParam ?? DEFAULT_HISTORICAL_PRESET.startDate;
  const endDate = preset ? preset.endDate : endParam ?? startParam ?? DEFAULT_HISTORICAL_PRESET.endDate;

  if (startDate > endDate) {
    return { ok: false, error: jsonError(400, 'startDate must be before or equal to endDate') };
  }

  // Cap custom ranges at 10 days to keep Open-Meteo payloads lean
  const daySpan = Math.round(
    (Date.parse(`${endDate}T00:00:00Z`) - Date.parse(`${startDate}T00:00:00Z`)) / 86_400_000,
  );
  if (daySpan > 10) {
    return { ok: false, error: jsonError(400, 'Historical range cannot exceed 10 days') };
  }

  return { ok: true, startDate, endDate, preset };
}

function coalesce<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const existing = inFlight.get(key) as Promise<T> | undefined;
  if (existing) return existing;
  const promise = fn().finally(() => {
    inFlight.delete(key);
  });
  inFlight.set(key, promise);
  return promise;
}

interface CachePolicy<T> {
  ttlMs: number | null | ((val: T) => number | null);
  staleGraceMs?: number;
  allowStale?: boolean;
  useBackgroundSwr?: boolean;
  refreshCooldownMs?: number;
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

function weatherCacheControl(
  ttl: number | null,
  data: { stale?: boolean; warnings?: DataWarning[] },
): string {
  if (ttl === null) return 'public, max-age=86400';
  if (
    data.stale ||
    data.warnings?.some(
      (w) => w === 'partial-data' || w === 'aq-unavailable' || w === 'alerts-unavailable',
    )
  ) {
    return 'public, max-age=60';
  }
  return 'public, max-age=300';
}

function weatherCachePolicy<T extends { warnings?: DataWarning[] }>(
  ttl: number | null,
): CachePolicy<T> {
  if (ttl === null) return { ttlMs: null };
  return {
    ttlMs: (val) =>
      val.warnings?.some((w) => w === 'partial-data' || w === 'aq-unavailable')
        ? PARTIAL_LIVE_TTL_MS
        : ttl,
    staleGraceMs: WEATHER_STALE_GRACE_MS,
    allowStale: true,
    useBackgroundSwr: true,
  };
}

async function getOrCache<T>(
  cache: WeatherCacheStore,
  key: string,
  policy: CachePolicy<T>,
  fetcher: (previous?: T) => Promise<T>,
  forceRefresh = false,
): Promise<{ value: T; fromCache: boolean; stale: boolean }> {
  const now = Date.now();
  const allowRefresh = forceRefresh && policy.ttlMs !== null;
  const cooldownMs = policy.refreshCooldownMs ?? LIVE_REFRESH_COOLDOWN_MS;
  const allowStale = policy.allowStale !== false;
  const hit = await cache.getJson<T>(key, now, allowStale);

  if (hit && !hit.stale && (!allowRefresh || now - hit.createdAt < cooldownMs)) {
    return { value: hit.value, fromCache: true, stale: false };
  }

  const fetchAndStore = () =>
    coalesce(key, async () => {
      const fresh = await fetcher(hit?.value);
      const resolvedTtl = typeof policy.ttlMs === 'function' ? policy.ttlMs(fresh) : policy.ttlMs;
      await cache.setJson(key, fresh, resolvedTtl, Date.now(), policy.staleGraceMs);
      return fresh;
    });

  if (hit && hit.stale && allowStale && !allowRefresh && policy.useBackgroundSwr) {
    const bgRefresh = fetchAndStore().catch((err) => {
      logUpstreamWarning('cache-swr', err instanceof Error ? err.message : String(err), { key });
    });
    cache.scheduleBackground?.(bgRefresh);
    return { value: hit.value, fromCache: true, stale: true };
  }

  try {
    const fresh = await fetchAndStore();
    return { value: fresh, fromCache: false, stale: false };
  } catch (err) {
    if (hit && allowStale) {
      logUpstreamWarning('cache-stale-fallback', err instanceof Error ? err.message : String(err), {
        key,
      });
      return { value: hit.value, fromCache: true, stale: true };
    }
    throw err;
  }
}

async function cachedJson<T extends { cached?: boolean; stale?: boolean; warnings?: DataWarning[] }>(
  cache: WeatherCacheStore,
  key: string,
  policy: CachePolicy<T>,
  fetcher: (previous?: T) => Promise<T>,
  forceRefresh = false,
): Promise<T> {
  const res = await getOrCache(cache, key, policy, fetcher, forceRefresh);
  if (!res.fromCache) return res.value;
  if (!res.stale) return { ...res.value, cached: true };
  const warnings = withWarnings(res.value.warnings, 'stale-cache');
  return {
    ...res.value,
    cached: true,
    stale: true,
    ...(warnings ? { warnings } : {}),
  };
}

function historicalTtl(endDate: string): number | null {
  return shouldUseArchiveEndpoint(endDate) ? null : LIVE_WEATHER_TTL_MS;
}

export async function handleApiRequest(
  req: Request,
  cache: WeatherCacheStore,
): Promise<Response | null> {
  const url = new URL(req.url);
  const path = url.pathname;

  if (!path.startsWith('/api/')) {
    return null;
  }

  if (req.method !== 'GET' && req.method !== 'HEAD') {
    return jsonError(405, 'Method not allowed', { Allow: 'GET, HEAD' });
  }

  const res = await dispatchApi(url, path, cache);
  return req.method === 'HEAD'
    ? new Response(null, { status: res.status, headers: res.headers })
    : res;
}

async function dispatchApi(
  url: URL,
  path: string,
  cache: WeatherCacheStore,
): Promise<Response> {
  try {
    if (path === '/api/health') {
      return jsonResponse({ ok: true, timestamp: new Date().toISOString() });
    }

    if (path === '/api/states') {
      const mode = parseMode(url);
      const forceRefresh = url.searchParams.get('refresh') === '1';

      if (mode === 'live') {
        const dataset = await cachedJson<WeatherDatasetResponse>(
          cache,
          'live:states',
          weatherCachePolicy(LIVE_WEATHER_TTL_MS),
          (previous) => fetchAllStatesLive(previous?.states),
          forceRefresh,
        );
        return jsonResponse(dataset, 200, weatherCacheControl(LIVE_WEATHER_TTL_MS, dataset));
      }

      const range = resolveHistoricalRange(url);
      if (!range.ok) return range.error;
      const { startDate, endDate, preset } = range;

      if (
        startDate === DEFAULT_HISTORICAL_PRESET.startDate &&
        endDate === DEFAULT_HISTORICAL_PRESET.endDate
      ) {
        return jsonResponse(
          { ...(seedHistorical as unknown as WeatherDatasetResponse), cached: true },
          200,
          'public, max-age=86400',
        );
      }

      const ttl = historicalTtl(endDate);
      const dataset = await cachedJson<WeatherDatasetResponse>(
        cache,
        `hist:states:${startDate}:${endDate}`,
        weatherCachePolicy(ttl),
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
      return jsonResponse(dataset, 200, weatherCacheControl(ttl, dataset));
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

        const citiesWeather = await cachedJson<StateCitiesWeatherResponse>(
          cache,
          cacheKey,
          weatherCachePolicy(ttl),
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
        return jsonResponse(citiesWeather, 200, weatherCacheControl(ttl, citiesWeather));
      }

      const city = findStateCity(code, url.searchParams.get('city'))?.name ?? null;
      if (!city) {
        return jsonError(400, `Unknown city for state ${code}`);
      }

      const cacheKey =
        mode === 'live'
          ? `live:detail:${code}:${city}`
          : `hist:detail:${code}:${city}:${range!.startDate}:${range!.endDate}`;

      const detail = await cachedJson<StateDetailResponse>(
        cache,
        cacheKey,
        weatherCachePolicy(ttl),
        () =>
          fetchStateDetail({
            code,
            cityName: city,
            mode,
            startDate: range?.ok ? range.startDate : undefined,
            endDate: range?.ok ? range.endDate : undefined,
          }),
        forceRefresh,
      );

      if (mode === 'live' && url.searchParams.get('alerts') !== '0') {
        let alertsUnavailable = false;
        const alerts = await cachedJson(
          cache,
          'live:alerts',
          ALERTS_CACHE_POLICY,
          fetchActiveNwsAlerts,
        ).catch((err) => {
          alertsUnavailable = true;
          logUpstreamWarning(
            'state-detail-alerts',
            err instanceof Error ? err.message : String(err),
            { code },
          );
          return null;
        });
        const warnings = alertsUnavailable
          ? withWarnings(detail.warnings, 'alerts-unavailable')
          : detail.warnings;
        const payload: StateDetailResponse = {
          ...detail,
          alerts: alerts?.byState[code] ?? [],
          ...(warnings ? { warnings } : {}),
        };
        return jsonResponse(payload, 200, weatherCacheControl(ttl, payload));
      }
      return jsonResponse(detail, 200, weatherCacheControl(ttl, detail));
    }

    if (path === '/api/alerts') {
      const forceRefresh = url.searchParams.get('refresh') === '1';
      const alerts = await cachedJson(
        cache,
        'live:alerts',
        ALERTS_CACHE_POLICY,
        fetchActiveNwsAlerts,
        forceRefresh,
      );
      return jsonResponse(alerts, 200, 'public, max-age=180');
    }

    if (path === '/api/radar/frames') {
      const mode = parseMode(url);
      if (mode === 'historical') {
        const anchorParam = url.searchParams.get('anchor');
        const parsedAnchor = anchorParam !== null ? parseUtcTimestamp(anchorParam) : '2026-11-18T18:00:00Z';
        if (!parsedAnchor) {
          return jsonError(400, 'Invalid anchor timestamp');
        }
        return jsonResponse(
          buildHistoricalRadarFrames(parsedAnchor, 12),
          200,
          'public, max-age=3600',
        );
      }

      const forceRefresh = url.searchParams.get('refresh') === '1';
      const { value: frames } = await getOrCache<RadarFramesResponse>(
        cache,
        'live:radar:frames',
        {
          ttlMs: (val) => (val.fallback ? RADAR_FALLBACK_TTL_MS : RADAR_FRAMES_TTL_MS),
          staleGraceMs: NO_STALE_GRACE_MS,
          allowStale: false,
          refreshCooldownMs: 0,
        },
        fetchLiveRadarFrames,
        forceRefresh,
      );
      return jsonResponse(
        frames,
        200,
        frames.fallback ? 'public, max-age=30' : 'public, max-age=180',
      );
    }

    if (path === '/api/radar/image') {
      const mode = parseMode(url);
      const regionParam = url.searchParams.get('region') ?? 'conus';
      if (!RADAR_BBOX_4326[regionParam as RadarRegion]) {
        return jsonError(400, 'Invalid radar region');
      }
      const region = regionParam as RadarRegion;
      const ts = parseUtcTimestamp(url.searchParams.get('ts'), mode === 'live');
      if (!ts) {
        return jsonError(400, 'Invalid ts query parameter');
      }

      const key = `radar:${mode}:${region}:${ts}`;
      const hit = await cache.getBlob(key);
      if (hit) {
        return pngResponse(hit.data, hit.contentType, 'hit', mode);
      }

      const png = await coalesce(key, async () => {
        const bytes = await fetchRadarImagePng({ mode, region, timestamp: ts });
        if (bytes) {
          await cache.setBlob(key, bytes, 'image/png', mode === 'live' ? LIVE_RADAR_IMAGE_TTL_MS : null);
        }
        return bytes;
      });

      if (!png) {
        return jsonError(404, 'Radar frame unavailable for region/timestamp');
      }
      return pngResponse(png, 'image/png', 'miss', mode);
    }

    return jsonError(404, 'Unknown endpoint');
  } catch (err) {
    console.error('API request failed:', path, err);
    return jsonError(502, 'Upstream weather service unavailable');
  }
}
