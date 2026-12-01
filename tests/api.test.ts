import { describe, expect, test } from 'bun:test';
import { handleApiRequest } from '../src/server/api';
import { setRetryBaseDelayMs } from '../src/server/providers/http';
import type {
  AlertsResponse,
  RadarFramesResponse,
  StateCitiesWeatherResponse,
  StateDetailResponse,
  WeatherDatasetResponse,
} from '../src/shared/types';
import seedHistorical from '../src/server/data/seedHistorical.json';
import { WorkerWeatherCache, clearWorkerMemoryCache } from '../src/worker/cache';
import workerApp from '../src/worker/index';

describe('API Router & Security', () => {
  test('serves health without cache stats, sets security headers, and serves baseline seed', async () => {
    clearWorkerMemoryCache();
    const cache = new WorkerWeatherCache();

    const healthRes = await handleApiRequest(new Request('http://localhost/api/health'), cache);
    expect(healthRes?.status).toBe(200);
    expect(healthRes?.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(healthRes?.headers.get('X-Frame-Options')).toBe('DENY');
    expect(healthRes?.headers.get('Referrer-Policy')).toBe('strict-origin-when-cross-origin');
    expect(healthRes?.headers.get('Cross-Origin-Resource-Policy')).toBe('same-origin');
    expect(healthRes?.headers.get('Content-Security-Policy')).toBe(
      "default-src 'none'; frame-ancestors 'none'",
    );
    expect(healthRes?.headers.get('Cache-Control')).toBe('no-store');
    const healthBody = (await healthRes?.json()) as Record<string, unknown>;
    expect(healthBody.ok).toBe(true);
    expect('cache' in healthBody).toBe(false);

    const headRes = await handleApiRequest(
      new Request('http://localhost/api/states', { method: 'HEAD' }),
      cache,
    );
    expect(headRes?.status).toBe(200);
    expect(await headRes?.text()).toBe('');

    const metaRes = await handleApiRequest(new Request('http://localhost/api/meta'), cache);
    expect(metaRes?.status).toBe(404);
    expect(((await metaRes?.json()) as { error: string }).error).toBe('Unknown endpoint');

    const statesRes = await handleApiRequest(new Request('http://localhost/api/states'), cache);
    const data = (await statesRes?.json()) as WeatherDatasetResponse;
    expect(statesRes?.status).toBe(200);
    expect(data.source).toBe('seed-archive');
    expect(Object.keys(data.states)).toHaveLength(50);
    expect(data.timelineHours.length).toBeGreaterThanOrEqual(24);
  });

  test('enforces HTTP methods, input validation, prototype safety, and stale-on-error fallback', async () => {
    clearWorkerMemoryCache();
    const cache = new WorkerWeatherCache();

    const badMethod = await handleApiRequest(
      new Request('http://localhost/api/states', { method: 'POST' }),
      cache,
    );
    expect(badMethod?.status).toBe(405);
    expect(badMethod?.headers.get('Allow')).toBe('GET, HEAD');

    const badRequests = [
      'http://localhost/api/states?mode=historical&startDate=2024-02-10&endDate=2024-02-01',
      'http://localhost/api/states?mode=historical&startDate=2024-01-01&endDate=2024-01-25',
      'http://localhost/api/states?mode=historical&startDate=2024-99-99',
      'http://localhost/api/states?mode=historical&startDate=1939-12-31&endDate=1939-12-31',
      'http://localhost/api/states?mode=historical&startDate=2099-01-01&endDate=2099-01-02',
      'http://localhost/api/state/CA?city=NotARealCity',
      'http://localhost/api/radar/frames?mode=historical&anchor=invalid-ts',
      'http://localhost/api/radar/frames?mode=historical&anchor=2026-02-31T00:00:00Z',
      'http://localhost/api/radar/frames?mode=historical&anchor=2099-01-01T00:00:00Z',
      'http://localhost/api/radar/image?region=mars&ts=2026-11-18T18:00:00Z',
      'http://localhost/api/radar/image?region=toString&ts=2026-11-18T18:00:00Z',
      'http://localhost/api/radar/image?region=__proto__&ts=2026-11-18T18:00:00Z',
      'http://localhost/api/radar/image?region=conus&ts=not-a-timestamp',
      'http://localhost/api/radar/image?region=conus&ts=2026-11-18T18:00:00.123Z',
      'http://localhost/api/radar/image?mode=live&region=conus&ts=2020-01-01T00:00:00Z',
    ];
    for (const url of badRequests) {
      const res = await handleApiRequest(new Request(url), cache);
      expect(res?.status).toBe(400);
    }

    for (const url of [
      'http://localhost/api/state/ZZ',
      'http://localhost/api/state/toString',
      'http://localhost/api/state/CA/unknown-probe',
    ]) {
      const res = await handleApiRequest(new Request(url), cache);
      expect(res?.status).toBe(404);
      const body = (await res?.json()) as { error: string };
      expect(body.error).not.toContain('unknown-probe');
    }

    const cachedCitiesPayload: StateCitiesWeatherResponse = {
      mode: 'live',
      code: 'CA',
      name: 'California',
      cached: false,
      fetchedAt: '2026-11-24T12:00:00Z',
      startDate: '2026-11-24',
      endDate: '2026-11-26',
      timelineHours: ['2026-11-24T12:00Z'],
      cities: [],
    };
    await cache.setJson('live:cities:CA', cachedCitiesPayload, 60_000);
    const hitRes = await handleApiRequest(
      new Request('http://localhost/api/state/CA/cities?mode=live'),
      cache,
    );
    expect(hitRes?.status).toBe(200);
    expect(((await hitRes?.json()) as StateCitiesWeatherResponse).cached).toBe(true);

    // Weather Stale-If-Error (6h grace fallback on upstream error, sync refresh on success) vs NWS alerts zero-stale policy
    const seedDataset = seedHistorical as unknown as WeatherDatasetResponse;
    const waitUntilOps: Promise<unknown>[] = [];
    const fallbackCache = new WorkerWeatherCache({
      waitUntil(promise) {
        waitUntilOps.push(promise);
      },
    });
    const staleStatesSnapshot: WeatherDatasetResponse = {
      ...seedDataset,
      mode: 'live',
      source: 'open-meteo-forecast',
      cached: false,
      fetchedAt: 'stale-states-t',
    };
    await fallbackCache.setJson(
      'live:states',
      staleStatesSnapshot,
      900_000,
      Date.now() - 1_200_000,
      6 * 60 * 60_000,
    );

    await fallbackCache.setJson(
      'live:alerts',
      {
        fetchedAt: 'stale-t',
        cached: false,
        totalActive: 1,
        byState: { CA: [] },
        featuresGeoJson: { type: 'FeatureCollection', features: [] },
      } satisfies AlertsResponse,
      300_000,
      Date.now() - 600_000,
      0,
    );

    const origFetch = globalThis.fetch;
    setRetryBaseDelayMs(0);
    globalThis.fetch = (() => Promise.reject(new Error('network down'))) as unknown as typeof fetch;
    try {
      // Weather returns 200 stale within 6h grace with no-store ONLY when upstream fails
      const staleWeatherRes = await handleApiRequest(
        new Request('http://localhost/api/states?mode=live'),
        fallbackCache,
      );
      expect(staleWeatherRes?.status).toBe(200);
      expect(staleWeatherRes?.headers.get('Cache-Control')).toBe('no-store');
      const staleWeatherBody = (await staleWeatherRes?.json()) as WeatherDatasetResponse;
      expect(staleWeatherBody.fetchedAt).toBe('stale-states-t');
      expect(staleWeatherBody.cached).toBe(true);
      expect(staleWeatherBody.stale).toBe(true);
      expect(staleWeatherBody.warnings).toContain('stale-cache');
      await Promise.allSettled(waitUntilOps);

      // Expired weather within 6h grace refreshes synchronously when Open-Meteo succeeds
      globalThis.fetch = ((input: RequestInfo | URL) => {
        const reqUrl = new URL(typeof input === 'string' ? input : input.toString());
        if (reqUrl.hostname === 'air-quality-api.open-meteo.com') {
          return Promise.resolve(Response.json({ error: true, reason: 'skip aq' }, { status: 400 }));
        }
        const count = (reqUrl.searchParams.get('latitude') ?? '').split(',').filter(Boolean).length;
        const locations = Array.from({ length: count }, () => ({
          latitude: 34.05,
          longitude: -118.24,
          current: { time: '2026-12-01T18:00', temperature_2m: 67 },
          hourly: { time: ['2026-12-01T18:00'], temperature_2m: [67] },
          daily: { time: ['2026-12-01'], temperature_2m_max: [70], temperature_2m_min: [55] },
        }));
        return Promise.resolve(Response.json(locations));
      }) as unknown as typeof fetch;

      const syncRefreshedRes = await handleApiRequest(
        new Request('http://localhost/api/states?mode=live'),
        fallbackCache,
      );
      expect(syncRefreshedRes?.status).toBe(200);
      expect(syncRefreshedRes?.headers.get('Cache-Control')).toBe('public, max-age=60');
      const syncRefreshedBody = (await syncRefreshedRes?.json()) as WeatherDatasetResponse;
      expect(syncRefreshedBody.fetchedAt).not.toBe('stale-states-t');
      expect(syncRefreshedBody.cached).toBe(false);
      expect(syncRefreshedBody.stale).toBeUndefined();
      expect(syncRefreshedBody.warnings).toContain('aq-unavailable');

      // Fresh live weather caps browser max-age to remaining server TTL (<= 180s)
      await fallbackCache.setJson('live:states', staleStatesSnapshot, 45_000, Date.now(), 6 * 60 * 60_000);
      const shortRemainingRes = await handleApiRequest(
        new Request('http://localhost/api/states?mode=live'),
        fallbackCache,
      );
      expect(shortRemainingRes?.status).toBe(200);
      const shortMaxAge = Number(
        shortRemainingRes?.headers.get('Cache-Control')?.match(/max-age=(\d+)/)?.[1] ?? NaN,
      );
      expect(shortMaxAge).toBeGreaterThan(0);
      expect(shortMaxAge).toBeLessThanOrEqual(45);

      globalThis.fetch = (() => Promise.reject(new Error('network down'))) as unknown as typeof fetch;

      // Expired weather beyond 6h grace returns 502 on upstream failure
      await fallbackCache.setJson(
        'live:states',
        staleStatesSnapshot,
        900_000,
        Date.now() - 7 * 60 * 60_000,
        6 * 60 * 60_000,
      );
      const expiredWeatherRes = await handleApiRequest(
        new Request('http://localhost/api/states?mode=live'),
        fallbackCache,
      );
      expect(expiredWeatherRes?.status).toBe(502);

      // NWS alerts NEVER serve stale when expired, and cap fresh browser max-age at <= 120s
      const expiredAlertsRes = await handleApiRequest(
        new Request('http://localhost/api/alerts'),
        fallbackCache,
      );
      expect(expiredAlertsRes?.status).toBe(502);

      await fallbackCache.setJson(
        'live:alerts',
        {
          fetchedAt: 'fresh-t',
          cached: false,
          totalActive: 0,
          byState: {},
          featuresGeoJson: { type: 'FeatureCollection', features: [] },
        } satisfies AlertsResponse,
        300_000,
        Date.now(),
        0,
      );
      const freshAlertsRes = await handleApiRequest(
        new Request('http://localhost/api/alerts'),
        fallbackCache,
      );
      expect(freshAlertsRes?.status).toBe(200);
      expect(freshAlertsRes?.headers.get('Cache-Control')).toBe('public, max-age=120');

      await fallbackCache.setJson(
        'live:alerts',
        {
          fetchedAt: 'expiring-t',
          cached: false,
          totalActive: 0,
          byState: {},
          featuresGeoJson: { type: 'FeatureCollection', features: [] },
        } satisfies AlertsResponse,
        35_000,
        Date.now(),
        0,
      );
      const expiringAlertsRes = await handleApiRequest(
        new Request('http://localhost/api/alerts'),
        fallbackCache,
      );
      expect(expiringAlertsRes?.status).toBe(200);
      const alertsMaxAge = Number(
        expiringAlertsRes?.headers.get('Cache-Control')?.match(/max-age=(\d+)/)?.[1] ?? NaN,
      );
      expect(alertsMaxAge).toBeGreaterThan(0);
      expect(alertsMaxAge).toBeLessThanOrEqual(35);

      // Reset live:alerts to expired so state detail tests alerts-unavailable fallback
      await fallbackCache.setJson(
        'live:alerts',
        {
          fetchedAt: 'stale-t',
          cached: false,
          totalActive: 0,
          byState: {},
          featuresGeoJson: { type: 'FeatureCollection', features: [] },
        } satisfies AlertsResponse,
        300_000,
        Date.now() - 600_000,
        0,
      );

      // Live state detail keeps 200 response with alerts-unavailable warning when NWS fails
      await fallbackCache.setJson(
        'live:detail:CA:Los Angeles',
        {
          mode: 'live',
          code: 'CA',
          name: 'California',
          city: 'Los Angeles',
          lat: 34.05,
          lon: -118.24,
          elevationM: 87,
          timezone: 'America/Los_Angeles',
          fetchedAt: new Date().toISOString(),
          cached: false,
          startDate: '2026-11-30',
          endDate: '2026-12-04',
          current: seedDataset.states.CA!.current,
          hourly: [],
          daily: [],
          alerts: [],
        } satisfies StateDetailResponse,
        900_000,
      );
      const detailRes = await handleApiRequest(
        new Request('http://localhost/api/state/CA?mode=live'),
        fallbackCache,
      );
      expect(detailRes?.status).toBe(200);
      expect(detailRes?.headers.get('Cache-Control')).toBe('public, max-age=60');
      const detailBody = (await detailRes?.json()) as StateDetailResponse;
      expect(detailBody.alerts).toEqual([]);
      expect(detailBody.warnings).toContain('alerts-unavailable');

      // Failed NOAA capabilities fallback sets fallback metadata & short 30s Cache-Control (both miss & cache hit)
      const fallbackFrames = await handleApiRequest(
        new Request('http://localhost/api/radar/frames?mode=live'),
        cache,
      );
      expect(fallbackFrames?.status).toBe(200);
      expect(fallbackFrames?.headers.get('Cache-Control')).toBe('public, max-age=30');
      const framesJson = (await fallbackFrames?.json()) as RadarFramesResponse;
      expect(framesJson.fallback).toBe(true);
      expect(framesJson.warnings).toContain('radar-fallback');

      const cachedFallbackFrames = await handleApiRequest(
        new Request('http://localhost/api/radar/frames?mode=live'),
        cache,
      );
      expect(cachedFallbackFrames?.status).toBe(200);
      expect(cachedFallbackFrames?.headers.get('Cache-Control')).toBe('public, max-age=30');

      // ?refresh=1 immediately bypasses radar frames cooldown and caps browser cache at 120s
      globalThis.fetch = (() =>
        Promise.resolve(
          new Response('<Dimension name="time">2026-11-30T20:05:00Z</Dimension>', { status: 200 }),
        )) as unknown as typeof fetch;
      const refreshedFrames = await handleApiRequest(
        new Request('http://localhost/api/radar/frames?mode=live&refresh=1'),
        cache,
      );
      expect(refreshedFrames?.status).toBe(200);
      expect(refreshedFrames?.headers.get('Cache-Control')).toBe('public, max-age=120');
      expect(((await refreshedFrames?.json()) as RadarFramesResponse).fallback).toBeUndefined();
    } finally {
      globalThis.fetch = origFetch;
      setRetryBaseDelayMs(250);
    }

    // Live NOAA MRMS timestamps (.000Z) canonicalize cleanly to ...Z cache keys and cache 15m in browser
    const liveTs = new Date(Math.floor(Date.now() / 60_000) * 60_000 - 120_000).toISOString();
    expect(liveTs).toMatch(/\.000Z$/);
    const samplePng = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]);
    await cache.setBlob(`radar:live:conus:${liveTs.replace(/\.000Z$/, 'Z')}`, samplePng, 'image/png', 60_000);
    const liveImgRes = await handleApiRequest(
      new Request(`http://localhost/api/radar/image?mode=live&region=conus&ts=${encodeURIComponent(liveTs)}`),
      cache,
    );
    expect(liveImgRes?.status).toBe(200);
    expect(liveImgRes?.headers.get('Content-Type')).toBe('image/png');
    expect(liveImgRes?.headers.get('Cache-Control')).toBe('public, max-age=900');
    expect(liveImgRes?.headers.get('X-Radar-Cache')).toBe('hit');
  });

  test('rejects oversized, redirect, or error upstream payloads without poisoning cache', async () => {
    clearWorkerMemoryCache();
    const cache = new WorkerWeatherCache();
    const origFetch = globalThis.fetch;
    const redirectModes: Array<RequestRedirect | undefined> = [];

    globalThis.fetch = ((_input: RequestInfo | URL, init?: RequestInit) => {
      redirectModes.push(init?.redirect);
      return Promise.resolve(
        new Response(JSON.stringify({ error: true, reason: 'rate limit' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );
    }) as unknown as typeof fetch;

    try {
      const errRes = await handleApiRequest(
        new Request('http://localhost/api/states?mode=live'),
        cache,
      );
      expect(errRes?.status).toBe(502);
      expect(redirectModes.length).toBeGreaterThan(0);
      expect(redirectModes.every((mode) => mode === 'manual')).toBe(true);
      expect(await cache.getJson('live:states')).toBeNull();

      // Upstream 3xx redirects are rejected without following
      globalThis.fetch = ((_input: RequestInfo | URL, init?: RequestInit) => {
        expect(init?.redirect).toBe('manual');
        return Promise.resolve(
          new Response(null, { status: 302, headers: { Location: 'https://example.com/' } }),
        );
      }) as unknown as typeof fetch;

      const redirRes = await handleApiRequest(
        new Request('http://localhost/api/states?mode=live'),
        cache,
      );
      expect(redirRes?.status).toBe(502);
      expect(await cache.getJson('live:states')).toBeNull();

      // Oversized chunked radar stream without Content-Length is aborted and not cached
      const liveTs = new Date(Math.floor(Date.now() / 60_000) * 60_000 - 180_000).toISOString();
      const bigStream = new ReadableStream<Uint8Array>({
        start(ctrl) {
          ctrl.enqueue(new Uint8Array(1.5 * 1024 * 1024));
          ctrl.enqueue(new Uint8Array(1.5 * 1024 * 1024));
          ctrl.close();
        },
      });
      globalThis.fetch = ((_input: RequestInfo | URL, init?: RequestInit) => {
        expect(init?.redirect).toBe('manual');
        return Promise.resolve(
          new Response(bigStream, { status: 200, headers: { 'Content-Type': 'image/png' } }),
        );
      }) as unknown as typeof fetch;

      const overRes = await handleApiRequest(
        new Request(`http://localhost/api/radar/image?mode=live&region=conus&ts=${encodeURIComponent(liveTs)}`),
        cache,
      );
      expect(overRes?.status).toBe(404);
      expect(await cache.getBlob(`radar:live:conus:${liveTs}`)).toBeNull();
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});

describe('Cloudflare Worker Entrypoint & Cache', () => {
  test('enforces TTLs, 16MB blob memory cap, and Worker routing', async () => {
    clearWorkerMemoryCache();
    const cache = new WorkerWeatherCache();
    const now = 2_000_000;

    await cache.setJson('live:sample', { temp: 74 }, 5_000, now, 0);
    expect((await cache.getJson<{ temp: number }>('live:sample', now + 1000))?.value.temp).toBe(74);
    expect(await cache.getJson('live:sample', now + 6000)).toBeNull();

    // Non-stale reads keep expired entries inside their stale grace window for fallback callers
    await cache.setJson('live:grace', { temp: 68 }, 5_000, now, 60_000);
    expect(await cache.getJson('live:grace', now + 6000, false)).toBeNull();
    expect((await cache.getJson<{ temp: number }>('live:grace', now + 6000, true))?.stale).toBe(true);

    await cache.setJson('hist:sample', { temp: 31 }, null, now);
    expect((await cache.getJson<{ temp: number }>('hist:sample', now + 999_999_999))?.value.temp).toBe(31);

    // 3 x 6MB blobs exceed 16MB budget -> oldest evicted
    const bigBlob = new Uint8Array(6 * 1024 * 1024);
    await cache.setBlob('b1', bigBlob, 'image/png', 10_000, now);
    await cache.setBlob('b2', bigBlob, 'image/png', 10_000, now);
    await cache.setBlob('b3', bigBlob, 'image/png', 10_000, now);
    expect(await cache.getBlob('b1', now)).toBeNull();
    expect(await cache.getBlob('b2', now)).not.toBeNull();
    expect(await cache.getBlob('b3', now)).not.toBeNull();

    clearWorkerMemoryCache();

    const statesRes = await workerApp.fetch(new Request('http://localhost/api/states'));
    expect(statesRes.status).toBe(200);
    const statesJson = (await statesRes.json()) as WeatherDatasetResponse;
    expect(Object.keys(statesJson.states)).toHaveLength(50);

    const unknownRes = await workerApp.fetch(new Request('http://localhost/api/does-not-exist'));
    expect(unknownRes.status).toBe(404);
    expect(unknownRes.headers.get('X-Content-Type-Options')).toBe('nosniff');

    // Expired isolate memory entries check edge cache before returning stale
    clearWorkerMemoryCache();
    const edgeStore = new Map<string, Response>();
    const origCaches = (globalThis as unknown as { caches?: unknown }).caches;
    (globalThis as unknown as { caches?: unknown }).caches = {
      default: {
        async match(req: Request) {
          return edgeStore.get(req.url)?.clone() ?? undefined;
        },
        async put(req: Request, res: Response) {
          edgeStore.set(req.url, res.clone());
        },
      },
    };
    try {
      const edgeCache = new WorkerWeatherCache();
      await edgeCache.setJson('live:edge-sync', { version: 'old' }, 5_000, 1_000, 60_000);
      // Simulate another isolate writing a fresh value directly to Cloudflare's edge cache
      edgeStore.set(
        'https://weather-station-cache.internal/json/live%3Aedge-sync',
        new Response(JSON.stringify({ version: 'new-from-edge' }), {
          headers: {
            'Content-Type': 'application/json; charset=utf-8',
            'X-Cache-Created-At': '8000',
            'X-Cache-Expires-At': '13000',
            'X-Cache-Stale-Until': '73000',
          },
        }),
      );
      const hitFromEdge = await edgeCache.getJson<{ version: string }>('live:edge-sync', 9_000, true);
      expect(hitFromEdge?.stale).toBe(false);
      expect(hitFromEdge?.value.version).toBe('new-from-edge');

      // When edge cache is also expired, prefer whichever stale copy is newer
      edgeStore.set(
        'https://weather-station-cache.internal/json/live%3Aedge-sync2',
        new Response(JSON.stringify({ version: 'stale-edge-older' }), {
          headers: {
            'Content-Type': 'application/json; charset=utf-8',
            'X-Cache-Created-At': '1000',
            'X-Cache-Expires-At': '4000',
            'X-Cache-Stale-Until': '64000',
          },
        }),
      );
      await edgeCache.setJson('live:edge-sync2', { version: 'stale-mem-newer' }, 5_000, 3_000, 60_000);
      // Overwrite edge back to older stale to ensure newer memory entry wins
      edgeStore.set(
        'https://weather-station-cache.internal/json/live%3Aedge-sync2',
        new Response(JSON.stringify({ version: 'stale-edge-older' }), {
          headers: {
            'Content-Type': 'application/json; charset=utf-8',
            'X-Cache-Created-At': '1000',
            'X-Cache-Expires-At': '4000',
            'X-Cache-Stale-Until': '64000',
          },
        }),
      );
      const newerMemHit = await edgeCache.getJson<{ version: string }>('live:edge-sync2', 9_000, true);
      expect(newerMemHit?.stale).toBe(true);
      expect(newerMemHit?.value.version).toBe('stale-mem-newer');
    } finally {
      clearWorkerMemoryCache();
      if (origCaches === undefined) {
        delete (globalThis as unknown as { caches?: unknown }).caches;
      } else {
        (globalThis as unknown as { caches?: unknown }).caches = origCaches;
      }
    }
  });
});
