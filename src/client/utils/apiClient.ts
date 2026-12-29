import { useEffect, useRef, useState } from 'react';
import { setBoundedLru, touchLru } from '../../shared/lru';
import { clamp, isStaleResponse } from '../../shared/units';

export const LIVE_CLIENT_TTL_MS = 3 * 60_000;
export const ALERTS_CLIENT_TTL_MS = 2 * 60_000;
export const RADAR_FRAMES_CLIENT_TTL_MS = 2 * 60_000;
const RADAR_FALLBACK_CLIENT_TTL_MS = 30_000;
const DEGRADED_CLIENT_TTL_MS = 60_000;
const MAX_CLIENT_CACHE_ENTRIES = 30;
const IMMUTABLE_ARCHIVE_MAX_AGE_MS = 86_400_000;
const SHARED_FETCH_TIMEOUT_MS = 30_000;
const MAX_REQUEST_GEN_ENTRIES = 64;
const DEGRADED_WARNINGS = new Set(['partial-data', 'aq-unavailable', 'alerts-unavailable']);
export const STALE_RETRY_DELAYS_MS = [30_000, 60_000, 120_000] as const;
export const MAX_STALE_AUTO_RETRIES = 6;

const apiClientCache = new Map<
  string,
  { data: unknown; fetchedAt: number; ttlMs: number | null }
>();
const inFlightRequests = new Map<string, Promise<unknown>>();
const minAllowedCacheGen = new Map<string, number>();
let requestSeq = 0;

export function clearApiClientCache(): void {
  apiClientCache.clear();
  inFlightRequests.clear();
  minAllowedCacheGen.clear();
}

export class ApiRequestError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly retryAfterMs?: number,
  ) {
    super(message);
    this.name = 'ApiRequestError';
  }
}

export function isAbortError(err: unknown): boolean {
  return err instanceof DOMException && err.name === 'AbortError';
}

export function getStaleRetryDelayMs(attempt: number): number {
  const idx = clamp(Math.floor(attempt), 0, STALE_RETRY_DELAYS_MS.length - 1);
  return STALE_RETRY_DELAYS_MS[idx]!;
}

function getCachedApiEntry<T>(url: string): T | null {
  const hit = apiClientCache.get(url);
  if (!hit) return null;
  if (hit.ttlMs !== null && Date.now() - hit.fetchedAt >= hit.ttlMs) {
    apiClientCache.delete(url);
    return null;
  }
  touchLru(apiClientCache, url, hit);
  return hit.data as T;
}

export function parseCacheControlMaxAgeMs(header: string | null | undefined): number | null {
  if (!header) return null;
  const lower = header.toLowerCase();
  if (/\bno-store\b/.test(lower)) return 0;
  const match = lower.match(/\bmax-age\s*=\s*(\d+)\b/);
  return match ? Number(match[1]) * 1000 : null;
}

export function resolveClientTtl(
  ttlMs: number | null | undefined,
  data: unknown,
  cacheControlHeader?: string | null,
): number | null {
  const serverMaxAgeMs = parseCacheControlMaxAgeMs(cacheControlHeader);
  if (serverMaxAgeMs === 0) return 0;

  const d =
    data && typeof data === 'object'
      ? (data as { stale?: boolean; fallback?: boolean; warnings?: unknown[] })
      : null;
  if (isStaleResponse(d)) return 0;

  const warnings = Array.isArray(d?.warnings) ? d.warnings : [];
  const isFallback = Boolean(d?.fallback || warnings.includes('radar-fallback'));
  const isDegraded = warnings.some((w) => typeof w === 'string' && DEGRADED_WARNINGS.has(w));
  const cap = isFallback
    ? RADAR_FALLBACK_CLIENT_TTL_MS
    : isDegraded
      ? DEGRADED_CLIENT_TTL_MS
      : null;

  // Prefer server Cache-Control when present; fall back to caller ttlMs if header is absent
  let resolved: number | null;
  if (ttlMs === null || ttlMs === undefined) {
    if (
      serverMaxAgeMs !== null &&
      (ttlMs === undefined || serverMaxAgeMs < IMMUTABLE_ARCHIVE_MAX_AGE_MS)
    ) {
      resolved = serverMaxAgeMs;
    } else {
      resolved = null;
    }
  } else {
    resolved = serverMaxAgeMs !== null ? Math.min(ttlMs, serverMaxAgeMs) : ttlMs;
  }

  if (cap !== null) {
    return resolved !== null ? Math.min(resolved, cap) : cap;
  }
  return resolved;
}

function createTimeoutCombinedSignal(signal?: AbortSignal): {
  signal: AbortSignal;
  cleanup: () => void;
} {
  if (!signal) {
    return { signal: AbortSignal.timeout(SHARED_FETCH_TIMEOUT_MS), cleanup: () => {} };
  }
  if (typeof AbortSignal.any === 'function') {
    return {
      signal: AbortSignal.any([signal, AbortSignal.timeout(SHARED_FETCH_TIMEOUT_MS)]),
      cleanup: () => {},
    };
  }
  const controller = new AbortController();
  const timerId = setTimeout(
    () => controller.abort(new DOMException('Request timed out', 'TimeoutError')),
    SHARED_FETCH_TIMEOUT_MS,
  );
  const onAbort = () => controller.abort(signal.reason);
  if (signal.aborted) {
    onAbort();
  } else {
    signal.addEventListener('abort', onAbort, { once: true });
  }
  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timerId);
      signal.removeEventListener('abort', onAbort);
    },
  };
}

function awaitWithSignal<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(new DOMException('Aborted', 'AbortError'));
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new DOMException('Aborted', 'AbortError'));
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (val) => {
        signal.removeEventListener('abort', onAbort);
        resolve(val);
      },
      (err: unknown) => {
        signal.removeEventListener('abort', onAbort);
        reject(err instanceof Error ? err : new Error(String(err)));
      },
    );
  });
}

async function fetchAndCacheJson<T>(
  url: string,
  ttlMs: number | null | undefined,
  forceRefresh: boolean,
  signal?: AbortSignal,
): Promise<T> {
  const gen = ++requestSeq;
  if (forceRefresh) {
    setBoundedLru(minAllowedCacheGen, url, gen, MAX_REQUEST_GEN_ENTRIES);
  }
  const reqUrl = forceRefresh ? `${url}${url.includes('?') ? '&' : '?'}refresh=1` : url;
  const combined = createTimeoutCombinedSignal(signal);
  let res: Response;
  try {
    res = await fetch(reqUrl, {
      signal: combined.signal,
      ...(forceRefresh ? { cache: 'no-store' as RequestCache } : {}),
    });
  } finally {
    combined.cleanup();
  }
  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as { error?: string };
    const retrySec = Number(res.headers.get('Retry-After'));
    const retryAfterMs =
      Number.isFinite(retrySec) && retrySec > 0 ? Math.round(retrySec * 1000) : undefined;
    throw new ApiRequestError(
      err.error ?? `Request failed (${res.status})`,
      res.status,
      retryAfterMs,
    );
  }
  let data: T;
  try {
    data = (await res.json()) as T;
  } catch {
    throw new Error('Invalid JSON response from server');
  }
  if (gen >= (minAllowedCacheGen.get(url) ?? 0)) {
    setBoundedLru(minAllowedCacheGen, url, gen, MAX_REQUEST_GEN_ENTRIES);
    const resolvedTtl = resolveClientTtl(ttlMs, data, res.headers.get('Cache-Control'));
    if (resolvedTtl === 0) {
      apiClientCache.delete(url);
    } else {
      setBoundedLru(
        apiClientCache,
        url,
        { data, fetchedAt: Date.now(), ttlMs: resolvedTtl },
        MAX_CLIENT_CACHE_ENTRIES,
      );
    }
  }
  return data;
}

export async function fetchCachedApiJson<T>(
  url: string,
  opts: { signal?: AbortSignal; ttlMs?: number | null; forceRefresh?: boolean } = {},
): Promise<T> {
  const { signal, ttlMs, forceRefresh = false } = opts;
  if (signal?.aborted) {
    return Promise.reject(new DOMException('Aborted', 'AbortError'));
  }
  if (forceRefresh) {
    return fetchAndCacheJson<T>(url, ttlMs, true, signal);
  }
  const hit = getCachedApiEntry<T>(url);
  if (hit) return hit;

  let shared = inFlightRequests.get(url) as Promise<T> | undefined;
  if (!shared) {
    shared = fetchAndCacheJson<T>(url, ttlMs, false).finally(() => {
      if (inFlightRequests.get(url) === shared) inFlightRequests.delete(url);
    });
    inFlightRequests.set(url, shared);
  }
  return awaitWithSignal(shared, signal);
}

export function useWeatherEndpoint<T>(
  url: string | null,
  opts: {
    ttlMs?: number | null;
    refreshTick: number;
    fallbackError: string;
    keepPrevious?: (prev: T) => boolean;
    clearOnNull?: boolean;
  },
): { data: T | null; loading: boolean; error: string | null } {
  const { ttlMs, refreshTick, fallbackError, keepPrevious, clearOnNull = true } = opts;
  const [data, setData] = useState<T | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const handledTickRef = useRef(refreshTick);
  const keepPreviousRef = useRef(keepPrevious);
  keepPreviousRef.current = keepPrevious;

  useEffect(() => {
    const forceRefresh = refreshTick !== handledTickRef.current;
    // Consume refreshTick synchronously so aborting mid-flight on URL change doesn't leak ?refresh=1 to the next URL
    handledTickRef.current = refreshTick;

    if (!url) {
      if (clearOnNull) setData(null);
      setLoading(false);
      setError(null);
      return;
    }

    const cached = !forceRefresh ? getCachedApiEntry<T>(url) : null;
    if (cached) {
      setData(cached);
      setLoading(false);
      setError(null);
      return;
    }

    const controller = new AbortController();
    setData((prev) => (prev && keepPreviousRef.current?.(prev) ? prev : null));
    setLoading(true);
    setError(null);

    fetchCachedApiJson<T>(url, { signal: controller.signal, ttlMs, forceRefresh })
      .then((res) => {
        if (!controller.signal.aborted) setData(res);
      })
      .catch((err) => {
        if (isAbortError(err) || controller.signal.aborted) return;
        setData((prev) => (prev && keepPreviousRef.current?.(prev) ? prev : null));
        setError(err instanceof Error ? err.message : fallbackError);
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setLoading(false);
        }
      });

    return () => controller.abort();
  }, [url, ttlMs, refreshTick, fallbackError, clearOnNull]);

  return { data, loading, error };
}
