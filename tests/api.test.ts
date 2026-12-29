import { describe, expect, test } from 'bun:test';
import { ASSET_SECURITY_HEADERS, clearApiCooldowns, handleApiRequest } from '../src/server/api';
import seedHistorical from '../src/server/data/seedHistorical.json';
import { serveBuiltAsset } from '../src/server/dev';
import { setRetryBaseDelayMs } from '../src/server/providers/http';
import type {
  AlertsResponse,
  RadarFramesResponse,
  StateCitiesWeatherResponse,
  StateDetailResponse,
  StatesForecastResponse,
  WeatherDatasetResponse,
} from '../src/shared/types';
import { DEFAULT_HISTORICAL_PRESET } from '../src/shared/presets';
import {
  type KvCacheNamespace,
  WorkerWeatherCache,
  clearWorkerMemoryCache,
} from '../src/worker/cache';
import workerApp, { SEED_ASSET_PATH } from '../src/worker/index';
import { requestUrl, withMockFetch, withMutedConsole } from './helpers';

function makeAlerts(
  fetchedAt: string,
  totalActive = 0,
  byState: AlertsResponse['byState'] = {},
): AlertsResponse {
  return {
    fetchedAt,
    cached: false,
    totalActive,
    byState,
    featuresGeoJson: { type: 'FeatureCollection', features: [] },
  };
}

function makeEdgeJson(
  value: unknown,
  createdAt: number,
  expiresAt: number,
  staleUntil: number,
): Response {
  return new Response(JSON.stringify(value), {
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'X-Cache-Created-At': String(createdAt),
      'X-Cache-Expires-At': String(expiresAt),
      'X-Cache-Stale-Until': String(staleUntil),
    },
  });
}

describe('API Router & Security', () => {
  test('serves health, HEAD requests, baseline seed, and conditional HSTS', async () => {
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
    expect(ASSET_SECURITY_HEADERS['Content-Security-Policy']).toContain("img-src 'self' blob:;");
    expect(ASSET_SECURITY_HEADERS['Content-Security-Policy']).toContain("base-uri 'none'");
    expect(ASSET_SECURITY_HEADERS['Content-Security-Policy']).toContain("style-src-elem 'self'");
    expect(ASSET_SECURITY_HEADERS['Content-Security-Policy']).toContain(
      "style-src-attr 'unsafe-inline'",
    );
    expect(ASSET_SECURITY_HEADERS['Content-Security-Policy']).not.toContain('data:');
    expect(healthRes?.headers.get('Cache-Control')).toBe('no-store');
    expect(healthRes?.headers.get('Strict-Transport-Security')).toBeNull();
    const healthBody = (await healthRes?.json()) as Record<string, unknown>;
    expect(healthBody.ok).toBe(true);
    expect('cache' in healthBody).toBe(false);

    const httpsRes = await handleApiRequest(new Request('https://example.com/api/health'), cache);
    expect(httpsRes?.headers.get('Strict-Transport-Security')).toBe(
      'max-age=31536000; includeSubDomains',
    );

    const seedOpts = { loadSeed: () => Promise.resolve(JSON.stringify(seedHistorical)) };
    const headRes = await handleApiRequest(
      new Request('http://localhost/api/states', { method: 'HEAD' }),
      cache,
      seedOpts,
    );
    expect(headRes?.status).toBe(200);
    expect(await headRes?.text()).toBe('');

    const unknownRes = await handleApiRequest(new Request('http://localhost/api/meta'), cache);
    expect(unknownRes?.status).toBe(404);
    expect(((await unknownRes?.json()) as { error: string }).error).toBe('Unknown endpoint');

    const statesRes = await handleApiRequest(
      new Request('http://localhost/api/states'),
      cache,
      seedOpts,
    );
    const data = (await statesRes?.json()) as WeatherDatasetResponse;
    expect(statesRes?.status).toBe(200);
    expect(data.source).toBe('seed-archive');
    expect(Object.keys(data.states)).toHaveLength(50);
    expect(data.timelineHours.length).toBeGreaterThanOrEqual(24);
  });

  test('enforces HTTP methods, input validation, prototype safety, and stale-on-error fallback', async () => {
    clearWorkerMemoryCache();
    clearApiCooldowns();
    const cache = new WorkerWeatherCache();

    const badMethod = await handleApiRequest(
      new Request('http://localhost/api/states', { method: 'POST' }),
      cache,
    );
    expect(badMethod?.status).toBe(405);
    expect(badMethod?.headers.get('Allow')).toBe('GET, HEAD');

    const badRequests = [
      'http://localhost/api/states?mode=historical&preset=nonexistent',
      'http://localhost/api/states?mode=historical&startDate=2024-02-10&endDate=2024-02-01',
      'http://localhost/api/states?mode=historical&startDate=2024-01-01&endDate=2024-01-25',
      'http://localhost/api/states?mode=historical&startDate=2024-99-99',
      'http://localhost/api/states?mode=historical&startDate=1939-12-31&endDate=1939-12-31',
      'http://localhost/api/states?mode=historical&startDate=2099-01-01&endDate=2099-01-02',
      'http://localhost/api/state/CA?city=NotARealCity',
      'http://localhost/api/radar/frames?mode=historical',
      'http://localhost/api/radar/image?region=mars&ts=2026-11-18T18:00:00Z',
      'http://localhost/api/radar/image?region=toString&ts=2026-11-18T18:00:00Z',
      'http://localhost/api/radar/image?region=__proto__&ts=2026-11-18T18:00:00Z',
      'http://localhost/api/radar/image?region=conus&ts=not-a-timestamp',
      'http://localhost/api/radar/image?region=conus&ts=2026-11-18T18:00:01Z',
      'http://localhost/api/radar/image?region=conus&ts=2026-11-18T18:00:00.123Z',
      'http://localhost/api/radar/image?mode=live&region=conus&ts=2020-01-01T00:00:00Z',
      `http://localhost/api/radar/image?mode=live&region=conus&ts=${new Date(Math.floor(Date.now() / 60_000) * 60_000 - 59_000).toISOString()}`,
    ];
    for (const url of badRequests) {
      expect((await handleApiRequest(new Request(url), cache))?.status).toBe(400);
    }

    for (const url of [
      'http://localhost/api/state/ZZ',
      'http://localhost/api/state/toString',
      'http://localhost/api/state/CA/unknown-probe',
    ]) {
      const res = await handleApiRequest(new Request(url), cache);
      expect(res?.status).toBe(404);
      expect(((await res?.json()) as { error: string }).error).not.toContain('unknown-probe');
    }

    await cache.setJson(
      'live:cities:CA',
      {
        mode: 'live',
        code: 'CA',
        name: 'California',
        cached: false,
        fetchedAt: '2026-11-24T12:00:00Z',
        startDate: '2026-11-24',
        endDate: '2026-11-26',
        timelineHours: ['2026-11-24T12:00Z'],
        cities: [],
      } satisfies StateCitiesWeatherResponse,
      60_000,
    );
    const hitRes = await handleApiRequest(
      new Request('http://localhost/api/state/CA/cities?mode=live'),
      cache,
    );
    expect(hitRes?.status).toBe(200);
    expect(((await hitRes?.json()) as StateCitiesWeatherResponse).cached).toBe(true);

    const seedDataset = seedHistorical as unknown as WeatherDatasetResponse;
    const fallbackCache = new WorkerWeatherCache();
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
      makeAlerts('stale-t', 1, { CA: [] }),
      300_000,
      Date.now() - 600_000,
      0,
    );

    const origFetch = globalThis.fetch;
    setRetryBaseDelayMs(0);
    await withMutedConsole(async () => {
      try {
        globalThis.fetch = (() =>
          Promise.reject(new Error('network down'))) as unknown as typeof fetch;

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

        let upstreamCalls = 0;
        globalThis.fetch = ((input: RequestInfo | URL) => {
          upstreamCalls += 1;
          const reqUrl = new URL(requestUrl(input));
          if (reqUrl.hostname === 'air-quality-api.open-meteo.com') {
            return Promise.resolve(
              Response.json({ error: true, reason: 'skip aq' }, { status: 400 }),
            );
          }
          const count = (reqUrl.searchParams.get('latitude') ?? '')
            .split(',')
            .filter(Boolean).length;
          return Promise.resolve(
            Response.json(
              Array.from({ length: count }, () => ({
                latitude: 34.05,
                longitude: -118.24,
                current: { time: '2026-12-01T18:00', temperature_2m: 67 },
                hourly: { time: ['2026-12-01T18:00'], temperature_2m: [67] },
                daily: { time: ['2026-12-01'], temperature_2m_max: [70], temperature_2m_min: [55] },
              })),
            ),
          );
        }) as unknown as typeof fetch;

        const cooledStaleRes = await handleApiRequest(
          new Request('http://localhost/api/states?mode=live'),
          fallbackCache,
        );
        expect(cooledStaleRes?.status).toBe(200);
        expect(cooledStaleRes?.headers.get('Cache-Control')).toBe('no-store');
        expect(((await cooledStaleRes?.json()) as WeatherDatasetResponse).stale).toBe(true);
        expect(upstreamCalls).toBe(0);

        const syncRefreshedRes = await handleApiRequest(
          new Request('http://localhost/api/states?mode=live&refresh=1'),
          fallbackCache,
        );
        expect(syncRefreshedRes?.status).toBe(200);
        expect(syncRefreshedRes?.headers.get('Cache-Control')).toBe('public, max-age=60');
        const syncRefreshedBody = (await syncRefreshedRes?.json()) as WeatherDatasetResponse;
        expect(syncRefreshedBody.fetchedAt).not.toBe('stale-states-t');
        expect(syncRefreshedBody.cached).toBe(false);
        expect(syncRefreshedBody.stale).toBeUndefined();
        expect(syncRefreshedBody.warnings).toContain('aq-unavailable');
        expect(upstreamCalls).toBeGreaterThan(0);

        await fallbackCache.setJson(
          'live:states',
          staleStatesSnapshot,
          900_000,
          Date.now() - 1_200_000,
          6 * 60 * 60_000,
        );
        let rateCalls = 0;
        const resetSec = Math.floor(Date.now() / 1000) + 45;
        globalThis.fetch = (() => {
          rateCalls += 1;
          return Promise.resolve(
            new Response('too many', {
              status: 429,
              headers: { 'X-RateLimit-Reset': String(resetSec) },
            }),
          );
        }) as unknown as typeof fetch;
        const rateStaleRes = await handleApiRequest(
          new Request('http://localhost/api/states?mode=live'),
          fallbackCache,
        );
        expect(rateStaleRes?.status).toBe(200);
        expect(((await rateStaleRes?.json()) as WeatherDatasetResponse).stale).toBe(true);
        const callsAfterInitial429 = rateCalls;
        expect(callsAfterInitial429).toBeGreaterThan(0);

        const blockedManualRes = await handleApiRequest(
          new Request('http://localhost/api/states?mode=live&refresh=1'),
          fallbackCache,
        );
        expect(blockedManualRes?.status).toBe(200);
        expect(((await blockedManualRes?.json()) as WeatherDatasetResponse).stale).toBe(true);
        expect(rateCalls).toBe(callsAfterInitial429);
        clearApiCooldowns();

        await fallbackCache.setJson(
          'live:states',
          staleStatesSnapshot,
          45_000,
          Date.now(),
          6 * 60 * 60_000,
        );
        const shortRemainingRes = await handleApiRequest(
          new Request('http://localhost/api/states?mode=live'),
          fallbackCache,
        );
        const shortMaxAge = Number(
          shortRemainingRes?.headers.get('Cache-Control')?.match(/max-age=(\d+)/)?.[1] ?? NaN,
        );
        expect(shortMaxAge).toBeGreaterThan(0);
        expect(shortMaxAge).toBeLessThanOrEqual(45);

        globalThis.fetch = (() =>
          Promise.reject(new Error('network down'))) as unknown as typeof fetch;

        await fallbackCache.setJson(
          'live:states',
          staleStatesSnapshot,
          900_000,
          Date.now() - 7 * 60 * 60_000,
          6 * 60 * 60_000,
        );
        expect(
          (
            await handleApiRequest(
              new Request('http://localhost/api/states?mode=live'),
              fallbackCache,
            )
          )?.status,
        ).toBe(502);
        expect(
          (await handleApiRequest(new Request('http://localhost/api/alerts'), fallbackCache))
            ?.status,
        ).toBe(502);

        await fallbackCache.setJson('live:alerts', makeAlerts('fresh-t'), 300_000, Date.now(), 0);
        const freshAlertsRes = await handleApiRequest(
          new Request('http://localhost/api/alerts'),
          fallbackCache,
        );
        expect(freshAlertsRes?.headers.get('Cache-Control')).toBe('public, max-age=120');

        await fallbackCache.setJson('live:alerts', makeAlerts('expiring-t'), 35_000, Date.now(), 0);
        const expiringAlertsRes = await handleApiRequest(
          new Request('http://localhost/api/alerts'),
          fallbackCache,
        );
        const alertsMaxAge = Number(
          expiringAlertsRes?.headers.get('Cache-Control')?.match(/max-age=(\d+)/)?.[1] ?? NaN,
        );
        expect(alertsMaxAge).toBeGreaterThan(0);
        expect(alertsMaxAge).toBeLessThanOrEqual(35);

        await fallbackCache.setJson(
          'live:alerts',
          makeAlerts('stale-t'),
          300_000,
          Date.now() - 600_000,
          0,
        );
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
        expect(((await detailRes?.json()) as StateDetailResponse).warnings).toContain(
          'alerts-unavailable',
        );

        const fallbackFrames = await handleApiRequest(
          new Request('http://localhost/api/radar/frames?mode=live'),
          cache,
        );
        expect(fallbackFrames?.headers.get('Cache-Control')).toBe('public, max-age=30');
        const framesJson = (await fallbackFrames?.json()) as RadarFramesResponse;
        expect(framesJson.fallback).toBe(true);
        expect(framesJson.warnings).toContain('radar-fallback');

        const cachedFallbackFrames = await handleApiRequest(
          new Request('http://localhost/api/radar/frames?mode=live'),
          cache,
        );
        expect(cachedFallbackFrames?.headers.get('Cache-Control')).toBe('public, max-age=30');

        let radarCalls = 0;
        const liveMinuteMs = Math.floor(Date.now() / 60_000) * 60_000 - 120_000;
        const driftedIso = new Date(liveMinuteMs + 9_000).toISOString();
        const expectedRoundedIso = new Date(liveMinuteMs).toISOString().replace(/\.000Z$/, 'Z');
        const samplePng = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]);
        globalThis.fetch = ((input: RequestInfo | URL) => {
          const reqUrl = requestUrl(input);
          if (reqUrl.includes('request=GetMap')) {
            return Promise.resolve(
              new Response(samplePng, { status: 200, headers: { 'Content-Type': 'image/png' } }),
            );
          }
          radarCalls += 1;
          return Promise.resolve(
            new Response(`<Dimension name="time">${driftedIso}</Dimension>`, { status: 200 }),
          );
        }) as unknown as typeof fetch;

        const refreshedFrames = await handleApiRequest(
          new Request('http://localhost/api/radar/frames?mode=live&refresh=1'),
          cache,
        );
        expect(refreshedFrames?.headers.get('Cache-Control')).toBe('public, max-age=120');
        const refreshedBody = (await refreshedFrames?.json()) as RadarFramesResponse;
        expect(refreshedBody.fallback).toBeUndefined();
        expect(refreshedBody.frames[0]?.timestamp).toBe(expectedRoundedIso);
        expect(radarCalls).toBe(1);

        const fetchedLiveImg = await handleApiRequest(
          new Request(
            `http://localhost/api/radar/image?mode=live&region=conus&ts=${encodeURIComponent(refreshedBody.frames[0]!.timestamp)}`,
          ),
          cache,
        );
        expect(fetchedLiveImg?.status).toBe(200);
        expect(fetchedLiveImg?.headers.get('Content-Type')).toBe('image/png');
        expect(fetchedLiveImg?.headers.get('X-Radar-Cache')).toBe('miss');

        const liveTs = new Date(liveMinuteMs).toISOString();
        const liveImgRes = await handleApiRequest(
          new Request(
            `http://localhost/api/radar/image?mode=live&region=conus&ts=${encodeURIComponent(liveTs)}`,
          ),
          cache,
        );
        expect(liveImgRes?.status).toBe(200);
        expect(liveImgRes?.headers.get('Content-Type')).toBe('image/png');
        expect(liveImgRes?.headers.get('Cache-Control')).toBe('public, max-age=900');
        expect(liveImgRes?.headers.get('X-Radar-Cache')).toBe('hit');

        await handleApiRequest(
          new Request('http://localhost/api/radar/frames?mode=live&refresh=1'),
          cache,
        );
        expect(radarCalls).toBe(1);
      } finally {
        clearApiCooldowns();
        globalThis.fetch = origFetch;
        setRetryBaseDelayMs(250);
      }
    });
  });

  test('rejects oversized, redirect, or error upstream payloads without poisoning cache', async () => {
    clearWorkerMemoryCache();
    clearApiCooldowns();
    const cache = new WorkerWeatherCache();
    const origFetch = globalThis.fetch;
    const redirectModes: Array<RequestRedirect | undefined> = [];
    setRetryBaseDelayMs(0);

    await withMutedConsole(async () => {
      try {
        globalThis.fetch = ((_input: RequestInfo | URL, init?: RequestInit) => {
          redirectModes.push(init?.redirect);
          return Promise.resolve(Response.json({ error: true, reason: 'rate limit' }));
        }) as unknown as typeof fetch;

        expect(
          (await handleApiRequest(new Request('http://localhost/api/states?mode=live'), cache))
            ?.status,
        ).toBe(503);
        expect(redirectModes.length).toBeGreaterThan(0);
        expect(redirectModes.every((m) => m === 'manual')).toBe(true);
        expect(await cache.getJson('live:states')).toBeNull();

        const callsBeforeCooldownCheck = redirectModes.length;
        const cooled503Res = await handleApiRequest(
          new Request('http://localhost/api/states?mode=live'),
          cache,
        );
        expect(cooled503Res?.status).toBe(503);
        expect(((await cooled503Res?.json()) as { error: string }).error).toContain('rate-limited');
        expect(Number(cooled503Res?.headers.get('Retry-After'))).toBeGreaterThan(0);
        expect(redirectModes.length).toBe(callsBeforeCooldownCheck);
        clearApiCooldowns();

        globalThis.fetch = (() =>
          Promise.reject(new DOMException('timed out', 'TimeoutError'))) as unknown as typeof fetch;
        const timeoutRes = await handleApiRequest(
          new Request('http://localhost/api/states?mode=live'),
          cache,
        );
        expect(timeoutRes?.status).toBe(504);
        expect(((await timeoutRes?.json()) as { error: string }).error).toContain('timed out');

        globalThis.fetch = ((_input: RequestInfo | URL, init?: RequestInit) => {
          expect(init?.redirect).toBe('manual');
          return Promise.resolve(
            new Response(null, { status: 302, headers: { Location: 'https://example.com/' } }),
          );
        }) as unknown as typeof fetch;

        expect(
          (await handleApiRequest(new Request('http://localhost/api/states?mode=live'), cache))
            ?.status,
        ).toBe(502);
        expect(await cache.getJson('live:states')).toBeNull();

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
          new Request(
            `http://localhost/api/radar/image?mode=live&region=conus&ts=${encodeURIComponent(liveTs)}`,
          ),
          cache,
        );
        expect(overRes?.status).toBe(404);
        expect(await cache.getBlob(`radar:live:conus:${liveTs}`)).toBeNull();

        let histRadarCalls = 0;
        globalThis.fetch = (() => {
          histRadarCalls += 1;
          return Promise.reject(new Error('should not fetch'));
        }) as unknown as typeof fetch;
        const histAkRes = await handleApiRequest(
          new Request(
            'http://localhost/api/radar/image?mode=historical&region=alaska&ts=2023-07-16T21:00:00Z',
          ),
          cache,
        );
        expect(histAkRes?.status).toBe(404);
        expect(histRadarCalls).toBe(0);
      } finally {
        clearApiCooldowns();
        globalThis.fetch = origFetch;
        setRetryBaseDelayMs(250);
      }
    });
  });

  test('does not share in-flight promises across requests so stalled requests cannot poison retries', async () => {
    clearWorkerMemoryCache();
    clearApiCooldowns();
    const cache = new WorkerWeatherCache();
    const origFetch = globalThis.fetch;
    const releaseStalled: Array<() => void> = [];
    let markFirstStarted!: () => void;
    const firstStarted = new Promise<void>((resolve) => {
      markFirstStarted = resolve;
    });
    let attempt = 0;

    globalThis.fetch = ((input: RequestInfo | URL) => {
      const reqUrl = new URL(requestUrl(input));
      if (attempt === 0) {
        markFirstStarted();
        return new Promise<Response>((resolve) => {
          releaseStalled.push(() => resolve(new Response('aborted', { status: 400 })));
        });
      }
      if (reqUrl.hostname === 'air-quality-api.open-meteo.com') {
        return Promise.resolve(Response.json({ error: true, reason: 'skip aq' }, { status: 400 }));
      }
      const count = (reqUrl.searchParams.get('latitude') ?? '').split(',').filter(Boolean).length;
      return Promise.resolve(
        Response.json(
          Array.from({ length: count }, () => ({
            latitude: 34.05,
            longitude: -118.24,
            current: { time: '2026-12-01T18:00', temperature_2m: 67 },
            hourly: { time: ['2026-12-01T18:00'], temperature_2m: [67] },
            daily: { time: ['2026-12-01'], temperature_2m_max: [70], temperature_2m_min: [55] },
          })),
        ),
      );
    }) as unknown as typeof fetch;

    await withMutedConsole(async () => {
      try {
        const stalledReq = handleApiRequest(
          new Request('http://localhost/api/states?mode=live'),
          cache,
        );
        await firstStarted;
        expect(releaseStalled.length).toBeGreaterThan(0);

        attempt = 1;
        const retryRes = await handleApiRequest(
          new Request('http://localhost/api/states?mode=live'),
          cache,
        );
        expect(retryRes?.status).toBe(200);
        for (const release of releaseStalled) release();
        await stalledReq;
      } finally {
        for (const release of releaseStalled) release();
        clearApiCooldowns();
        globalThis.fetch = origFetch;
      }
    });
  });
});

describe('Cloudflare Worker Entrypoint & Cache', () => {
  test('enforces TTLs, 16MB blob memory cap, edge sync, and Worker routing', async () => {
    clearWorkerMemoryCache();
    const cache = new WorkerWeatherCache();
    const now = 2_000_000;

    await cache.setJson('live:sample', { temp: 74 }, 5_000, now, 0);
    expect((await cache.getJson<{ temp: number }>('live:sample', now + 1000))?.value.temp).toBe(74);
    expect(await cache.getJson('live:sample', now + 6000)).toBeNull();

    await cache.setJson('live:grace', { temp: 68 }, 5_000, now, 60_000);
    expect(await cache.getJson('live:grace', now + 6000, false)).toBeNull();
    expect((await cache.getJson<{ temp: number }>('live:grace', now + 6000, true))?.stale).toBe(
      true,
    );

    await cache.setJson('hist:sample', { temp: 31 }, null, now);
    expect(
      (await cache.getJson<{ temp: number }>('hist:sample', now + 999_999_999))?.value.temp,
    ).toBe(31);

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
    expect(Object.keys(((await statesRes.json()) as WeatherDatasetResponse).states)).toHaveLength(
      50,
    );

    const unknownRes = await workerApp.fetch(new Request('http://localhost/api/does-not-exist'));
    expect(unknownRes.status).toBe(404);
    expect(unknownRes.headers.get('X-Content-Type-Options')).toBe('nosniff');

    clearWorkerMemoryCache();
    const edgeStore = new Map<string, Response>();
    const origCaches = (globalThis as unknown as { caches?: unknown }).caches;
    (globalThis as unknown as { caches?: unknown }).caches = {
      default: {
        match(req: Request) {
          return Promise.resolve(edgeStore.get(req.url)?.clone() ?? undefined);
        },
        put(req: Request, res: Response) {
          edgeStore.set(req.url, res.clone());
          return Promise.resolve();
        },
      },
    };
    try {
      const edgeCache = new WorkerWeatherCache();
      await edgeCache.setJson('live:edge-sync', { version: 'old' }, 5_000, 1_000, 60_000);
      edgeStore.set(
        'https://weather-station-cache.internal/json/live%3Aedge-sync',
        makeEdgeJson({ version: 'new-from-edge' }, 8000, 13000, 73000),
      );
      const hitFromEdge = await edgeCache.getJson<{ version: string }>(
        'live:edge-sync',
        9_000,
        true,
      );
      expect(hitFromEdge?.stale).toBe(false);
      expect(hitFromEdge?.value.version).toBe('new-from-edge');

      await edgeCache.setJson(
        'live:edge-sync2',
        { version: 'stale-mem-newer' },
        5_000,
        3_000,
        60_000,
      );
      edgeStore.set(
        'https://weather-station-cache.internal/json/live%3Aedge-sync2',
        makeEdgeJson({ version: 'stale-edge-older' }, 1000, 4000, 64000),
      );
      const newerMemHit = await edgeCache.getJson<{ version: string }>(
        'live:edge-sync2',
        9_000,
        true,
      );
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

  test('shares allowlisted weather snapshots via KV within free-tier write limits', async () => {
    clearWorkerMemoryCache();
    clearApiCooldowns();

    const store = new Map<string, { value: string; expirationTtl?: number }>();
    const kvGets: string[] = [];
    const kvPuts: Array<{ key: string; expirationTtl?: number }> = [];
    let failKvPuts = false;

    const mockKv: KvCacheNamespace = {
      get<T = unknown>(key: string) {
        kvGets.push(key);
        const entry = store.get(key);
        return Promise.resolve(entry ? (JSON.parse(entry.value) as T) : null);
      },
      put(key: string, value: string, options?: { expirationTtl?: number }) {
        kvPuts.push({ key, expirationTtl: options?.expirationTtl });
        if (failKvPuts) {
          return Promise.reject(new Error('KV put() daily limit exceeded'));
        }
        store.set(key, { value, expirationTtl: options?.expirationTtl });
        return Promise.resolve();
      },
    };

    const origFetch = globalThis.fetch;
    setRetryBaseDelayMs(0);
    await withMutedConsole(async () => {
      try {
        let upstreamCalls = 0;
        globalThis.fetch = ((input: RequestInfo | URL) => {
          upstreamCalls += 1;
          const urlObj = new URL(requestUrl(input));
          if (urlObj.hostname === 'api.weather.gov') {
            return Promise.resolve(Response.json({ features: [] }));
          }
          const count = Math.max(
            1,
            (urlObj.searchParams.get('latitude') ?? '').split(',').filter(Boolean).length,
          );
          if (urlObj.hostname === 'air-quality-api.open-meteo.com') {
            const aq = Array.from({ length: count }, () => ({
              current: { us_aqi: 32, uv_index: 4 },
            }));
            return Promise.resolve(Response.json(count === 1 ? aq[0] : aq));
          }
          const payload = Array.from({ length: count }, () => ({
            latitude: 34.05,
            longitude: -118.24,
            timezone: 'UTC',
            current: { time: '2026-12-01T18:00', temperature_2m: 68 },
            hourly: { time: ['2026-12-01T18:00'], temperature_2m: [68] },
            daily: { time: ['2026-12-01'], temperature_2m_max: [72], temperature_2m_min: [54] },
          }));
          return Promise.resolve(Response.json(count === 1 ? payload[0] : payload));
        }) as unknown as typeof fetch;

        const waitUntilOps: Promise<unknown>[] = [];
        const ctx = { waitUntil: (p: Promise<unknown>) => waitUntilOps.push(p) };
        const env = { WEATHER_CACHE: mockKv };

        const liveRes = await workerApp.fetch(
          new Request('http://localhost/api/states?mode=live'),
          env,
          ctx,
        );
        expect(liveRes.status).toBe(200);
        await Promise.allSettled(waitUntilOps);
        waitUntilOps.length = 0;

        expect(kvPuts.some((p) => p.key === 'json:live:states' && p.expirationTtl === 87_300)).toBe(
          true,
        );
        const callsAfterLive = upstreamCalls;

        clearWorkerMemoryCache();
        const coldLiveRes = await workerApp.fetch(
          new Request('http://localhost/api/states?mode=live'),
          env,
          ctx,
        );
        expect(coldLiveRes.status).toBe(200);
        const coldLiveJson = (await coldLiveRes.json()) as WeatherDatasetResponse;
        expect(coldLiveJson.cached).toBe(true);
        expect(coldLiveJson.stale).toBeUndefined();
        expect(upstreamCalls).toBe(callsAfterLive);

        expect(
          (
            await workerApp.fetch(
              new Request('http://localhost/api/forecast/states', { method: 'POST' }),
              env,
              ctx,
            )
          ).status,
        ).toBe(405);
        const fcRes = await workerApp.fetch(
          new Request('http://localhost/api/forecast/states'),
          env,
          ctx,
        );
        expect(fcRes.status).toBe(200);
        expect(fcRes.headers.get('Cache-Control')).toBe('public, max-age=180');
        const fcJson = (await fcRes.json()) as StatesForecastResponse;
        expect(fcJson.cached).toBe(false);
        expect(fcJson.dates).toEqual(['2026-12-01']);
        expect(Object.keys(fcJson.states)).toHaveLength(50);
        await Promise.allSettled(waitUntilOps);
        waitUntilOps.length = 0;
        expect(
          kvPuts.some((p) => p.key === 'json:live:forecast:states' && p.expirationTtl === 87_300),
        ).toBe(true);

        const fcHead = await workerApp.fetch(
          new Request('http://localhost/api/forecast/states', { method: 'HEAD' }),
          env,
          ctx,
        );
        expect(fcHead.status).toBe(200);
        expect(await fcHead.text()).toBe('');

        const callsAfterForecast = upstreamCalls;
        clearWorkerMemoryCache();
        const coldFcRes = await workerApp.fetch(
          new Request('http://localhost/api/forecast/states'),
          env,
          ctx,
        );
        expect(coldFcRes.status).toBe(200);
        const coldFcJson = (await coldFcRes.json()) as StatesForecastResponse;
        expect(coldFcJson.cached).toBe(true);
        expect(Object.keys(coldFcJson.states)).toHaveLength(50);
        expect(upstreamCalls).toBe(callsAfterForecast);

        const presetRes = await workerApp.fetch(
          new Request('http://localhost/api/states?mode=historical&preset=jan-2024-arctic'),
          env,
          ctx,
        );
        expect(presetRes.status).toBe(200);
        await Promise.allSettled(waitUntilOps);
        waitUntilOps.length = 0;
        expect(
          kvPuts.some(
            (p) =>
              p.key === 'json:hist:states:2024-01-13:2024-01-16' && p.expirationTtl === 604_800,
          ),
        ).toBe(true);

        const callsAfterPreset = upstreamCalls;
        clearWorkerMemoryCache();
        const coldPresetRes = await workerApp.fetch(
          new Request('http://localhost/api/states?mode=historical&preset=jan-2024-arctic'),
          env,
          ctx,
        );
        expect(coldPresetRes.status).toBe(200);
        expect(((await coldPresetRes.json()) as WeatherDatasetResponse).cached).toBe(true);
        expect(upstreamCalls).toBe(callsAfterPreset);

        const getsBeforeBypass = kvGets.length;
        const putsBeforeBypass = kvPuts.length;
        expect(
          (
            await workerApp.fetch(
              new Request('http://localhost/api/state/CA?mode=live&alerts=0'),
              env,
              ctx,
            )
          ).status,
        ).toBe(200);
        expect(
          (
            await workerApp.fetch(
              new Request('http://localhost/api/state/CA/cities?mode=live'),
              env,
              ctx,
            )
          ).status,
        ).toBe(200);
        expect(
          (
            await workerApp.fetch(
              new Request(
                'http://localhost/api/states?mode=historical&startDate=2024-02-01&endDate=2024-02-02',
              ),
              env,
              ctx,
            )
          ).status,
        ).toBe(200);
        expect(
          (await workerApp.fetch(new Request('http://localhost/api/alerts'), env, ctx)).status,
        ).toBe(200);
        expect(
          (
            await workerApp.fetch(
              new Request('http://localhost/api/radar/frames?mode=live'),
              env,
              ctx,
            )
          ).status,
        ).toBe(200);
        await Promise.allSettled(waitUntilOps);
        waitUntilOps.length = 0;
        expect(kvGets.length).toBe(getsBeforeBypass);
        expect(kvPuts.length).toBe(putsBeforeBypass);

        const seedDataset = seedHistorical as unknown as WeatherDatasetResponse;
        const now = Date.now();
        store.set('json:live:states', {
          value: JSON.stringify({
            v: {
              ...seedDataset,
              mode: 'live',
              source: 'open-meteo-forecast',
              fetchedAt: 'kv-stale-t',
            },
            c: now - 1_200_000,
            e: now - 300_000,
            s: now + 5 * 60 * 60_000,
          }),
          expirationTtl: 22_500,
        });
        clearWorkerMemoryCache();
        clearApiCooldowns();
        globalThis.fetch = (() =>
          Promise.reject(new Error('upstream down'))) as unknown as typeof fetch;

        const coldStaleRes = await workerApp.fetch(
          new Request('http://localhost/api/states?mode=live'),
          env,
          ctx,
        );
        expect(coldStaleRes.status).toBe(200);
        expect(coldStaleRes.headers.get('Cache-Control')).toBe('no-store');
        const coldStaleJson = (await coldStaleRes.json()) as WeatherDatasetResponse;
        expect(coldStaleJson.fetchedAt).toBe('kv-stale-t');
        expect(coldStaleJson.stale).toBe(true);
        expect(coldStaleJson.warnings).toContain('stale-cache');

        store.set('json:live:forecast:states', {
          value: JSON.stringify({
            v: { ...coldFcJson, cached: false, fetchedAt: 'kv-forecast-stale-t' },
            c: now - 1_200_000,
            e: now - 300_000,
            s: now + 5 * 60 * 60_000,
          }),
          expirationTtl: 22_500,
        });
        clearWorkerMemoryCache();
        const coldForecastStaleRes = await workerApp.fetch(
          new Request('http://localhost/api/forecast/states'),
          env,
          ctx,
        );
        expect(coldForecastStaleRes.status).toBe(200);
        expect(coldForecastStaleRes.headers.get('Cache-Control')).toBe('no-store');
        const coldForecastStaleJson = (await coldForecastStaleRes.json()) as StatesForecastResponse;
        expect(coldForecastStaleJson.fetchedAt).toBe('kv-forecast-stale-t');
        expect(coldForecastStaleJson.stale).toBe(true);
        expect(coldForecastStaleJson.warnings).toContain('stale-cache');

        clearWorkerMemoryCache();
        const kvCache = new WorkerWeatherCache(undefined, mockKv);
        const putsBeforeThrottle = kvPuts.length;
        await kvCache.setJson('live:states', { v: 1 }, 120_000, 1_000_000, 60_000, {
          persistKv: true,
          minWriteIntervalMs: 300_000,
          degraded: true,
        });
        await kvCache.setJson('live:states', { v: 2 }, 120_000, 1_120_000, 60_000, {
          persistKv: true,
          minWriteIntervalMs: 300_000,
          degraded: true,
        });
        expect(kvPuts.length).toBe(putsBeforeThrottle + 1);
        expect((await kvCache.getJson<{ v: number }>('live:states', 1_125_000))?.value.v).toBe(2);

        await kvCache.setJson('live:states', { v: 3 }, 900_000, 1_130_000, 60_000, {
          persistKv: true,
          minWriteIntervalMs: 300_000,
          degraded: false,
        });
        expect(kvPuts.length).toBe(putsBeforeThrottle + 2);

        // Stale L1 entry throttles repeated KV reads within 60s
        await kvCache.setJson('live:kv-throttle', { v: 'stale' }, 5_000, 3_000_000, 600_000);
        const getsBeforeThrottle = kvGets.length;
        expect(
          (
            await kvCache.getJson<{ v: string }>('live:kv-throttle', 3_010_000, true, {
              useKv: true,
            })
          )?.stale,
        ).toBe(true);
        expect(kvGets.length).toBe(getsBeforeThrottle + 1);
        expect(
          (
            await kvCache.getJson<{ v: string }>('live:kv-throttle', 3_030_000, true, {
              useKv: true,
            })
          )?.stale,
        ).toBe(true);
        expect(kvGets.length).toBe(getsBeforeThrottle + 1);
        expect(
          (
            await kvCache.getJson<{ v: string }>('live:kv-throttle', 3_075_000, true, {
              useKv: true,
            })
          )?.stale,
        ).toBe(true);
        expect(kvGets.length).toBe(getsBeforeThrottle + 2);

        failKvPuts = true;
        await kvCache.setJson('live:states', { v: 4 }, 900_000, 2_000_000, 60_000, {
          persistKv: true,
          minWriteIntervalMs: 300_000,
        });
        const putsAfterError = kvPuts.length;
        failKvPuts = false;
        await kvCache.setJson('live:states', { v: 5 }, 900_000, 2_010_000, 60_000, {
          persistKv: true,
          minWriteIntervalMs: 0,
        });
        expect(kvPuts.length).toBe(putsAfterError);
        await kvCache.setJson('live:states', { v: 6 }, 900_000, 2_000_000 + 16 * 60_000, 60_000, {
          persistKv: true,
          minWriteIntervalMs: 0,
        });
        expect(kvPuts.length).toBe(putsAfterError + 1);

        const brokenGetCache = new WorkerWeatherCache(undefined, {
          get() {
            return Promise.reject(new Error('KV read error'));
          },
          put() {
            return Promise.resolve();
          },
        });
        clearWorkerMemoryCache();
        expect(
          await brokenGetCache.getJson('live:states', Date.now(), true, { useKv: true }),
        ).toBeNull();
      } finally {
        clearWorkerMemoryCache();
        clearApiCooldowns();
        globalThis.fetch = origFetch;
        setRetryBaseDelayMs(250);
      }
    });
  });

  test('enforces static asset guards, radar WMS contracts, archive routing, and cache edge cases', async () => {
    clearWorkerMemoryCache();
    clearApiCooldowns();

    expect(
      await handleApiRequest(new Request('http://localhost/index.html'), new WorkerWeatherCache()),
    ).toBeNull();

    expect((await serveBuiltAsset('/%E0%A4%A', 'GET')).status).toBe(400);
    expect((await serveBuiltAsset('/bad%00path', 'GET')).status).toBe(400);
    expect((await serveBuiltAsset('/bad%5Cpath', 'GET')).status).toBe(400);
    expect((await serveBuiltAsset('/.env', 'GET')).status).toBe(404);
    expect((await serveBuiltAsset('/_HEADERS', 'GET')).status).toBe(404);
    expect((await serveBuiltAsset('/_headers', 'GET')).status).toBe(404);

    const cache = new WorkerWeatherCache();
    expect(
      (
        await handleApiRequest(
          new Request(
            'http://localhost/api/radar/image?mode=historical&region=conus&ts=2023-07-16T21:01:00Z',
          ),
          cache,
        )
      )?.status,
    ).toBe(400);
    expect(
      (
        await handleApiRequest(
          new Request(
            'http://localhost/api/radar/image?mode=historical&region=conus&ts=2024-02-31T00:00:00Z',
          ),
          cache,
        )
      )?.status,
    ).toBe(400);

    const origFetch = globalThis.fetch;
    setRetryBaseDelayMs(0);
    await withMutedConsole(async () => {
      try {
        const fetchedUrls: URL[] = [];
        const samplePng = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01]);
        globalThis.fetch = ((input: RequestInfo | URL) => {
          const u = new URL(requestUrl(input));
          fetchedUrls.push(u);
          if (u.hostname === 'mesonet.agron.iastate.edu') {
            return Promise.resolve(
              new Response(samplePng, { status: 200, headers: { 'Content-Type': 'image/png' } }),
            );
          }
          if (u.hostname === 'opengeo.ncep.noaa.gov') {
            return Promise.resolve(
              new Response('<ServiceException/>', {
                status: 200,
                headers: { 'Content-Type': 'text/xml' },
              }),
            );
          }
          if (u.hostname === 'air-quality-api.open-meteo.com') {
            return Promise.resolve(Response.json({ error: true }));
          }
          const count = Math.max(
            1,
            (u.searchParams.get('latitude') ?? '').split(',').filter(Boolean).length,
          );
          const payload = Array.from({ length: count }, () => ({
            latitude: 34.05,
            longitude: -118.24,
            timezone: 'UTC',
            hourly: { time: ['2020-01-15T12:00'], temperature_2m: [50] },
            daily: { time: ['2020-01-15'], temperature_2m_max: [55], temperature_2m_min: [42] },
          }));
          return Promise.resolve(Response.json(count === 1 ? payload[0] : payload));
        }) as unknown as typeof fetch;

        const histRadarRes = await handleApiRequest(
          new Request(
            'http://localhost/api/radar/image?mode=historical&region=conus&ts=2023-07-16T21:00:00Z',
          ),
          cache,
        );
        expect(histRadarRes?.status).toBe(200);
        expect(histRadarRes?.headers.get('Cache-Control')).toBe('public, max-age=86400');
        expect(fetchedUrls[0]?.searchParams.get('BBOX')).toBe('-126,24,-66,50');

        const liveTs = new Date(Math.floor(Date.now() / 60_000) * 60_000 - 180_000).toISOString();
        const xmlRadarRes = await handleApiRequest(
          new Request(
            `http://localhost/api/radar/image?mode=live&region=conus&ts=${encodeURIComponent(liveTs)}`,
          ),
          cache,
        );
        expect(xmlRadarRes?.status).toBe(404);
        expect(fetchedUrls[1]?.searchParams.get('bbox')).toBe('24,-126,50,-66');

        fetchedUrls.length = 0;
        const archRes = await handleApiRequest(
          new Request(
            'http://localhost/api/states?mode=historical&startDate=2020-01-15&endDate=2020-01-15',
          ),
          cache,
        );
        expect(archRes?.status).toBe(200);
        expect(archRes?.headers.get('Cache-Control')).toBe('public, max-age=86400');
        expect(fetchedUrls.some((u) => u.hostname === 'archive-api.open-meteo.com')).toBe(true);
        expect(fetchedUrls.some((u) => u.hostname === 'air-quality-api.open-meteo.com')).toBe(
          false,
        );
        expect(((await archRes?.json()) as WeatherDatasetResponse).warnings).toBeUndefined();

        // Exhausted 429 with short Retry-After propagates Retry-After header on 503
        clearWorkerMemoryCache();
        clearApiCooldowns();
        globalThis.fetch = (() =>
          Promise.resolve(
            new Response('slow down', { status: 429, headers: { 'Retry-After': '0.05' } }),
          )) as unknown as typeof fetch;
        const retry503 = await handleApiRequest(new Request('http://localhost/api/alerts'), cache);
        expect(retry503?.status).toBe(503);
        expect(retry503?.headers.get('Retry-After')).toBe('1');
      } finally {
        clearWorkerMemoryCache();
        clearApiCooldowns();
        globalThis.fetch = origFetch;
        setRetryBaseDelayMs(250);
      }
    });

    // WorkerWeatherCache: >16MB blob rejected & removes existing memory entry
    clearWorkerMemoryCache();
    const memOnlyCache = new WorkerWeatherCache();
    await memOnlyCache.setBlob('small', new Uint8Array([1, 2, 3]), 'image/png', 60_000, 1_000);
    await memOnlyCache.setBlob(
      'small',
      new Uint8Array(16 * 1024 * 1024 + 1),
      'image/png',
      60_000,
      2_000,
    );
    expect(await memOnlyCache.getBlob('small', 2_000)).toBeNull();

    // Corrupt KV envelope falls back cleanly; expired edge body is cancelled
    clearWorkerMemoryCache();
    const edgeStore = new Map<string, Response>();
    let canceledExpiredEdgeBody = false;
    const origCaches = (globalThis as unknown as { caches?: unknown }).caches;
    const expiredEdgeRes = new Response(
      new ReadableStream({
        cancel() {
          canceledExpiredEdgeBody = true;
        },
      }),
      {
        headers: {
          'Content-Type': 'application/json',
          'X-Cache-Created-At': '100',
          'X-Cache-Expires-At': '200',
          'X-Cache-Stale-Until': '300',
        },
      },
    );
    (globalThis as unknown as { caches?: unknown }).caches = {
      default: {
        match(req: Request) {
          if (req.url.endsWith('/expired-edge')) {
            return Promise.resolve(expiredEdgeRes);
          }
          return Promise.resolve(edgeStore.get(req.url)?.clone() ?? undefined);
        },
        put(req: Request, res: Response) {
          edgeStore.set(req.url, res.clone());
          return Promise.resolve();
        },
      },
    };
    try {
      const cacheWithKv = new WorkerWeatherCache(undefined, {
        get<T = unknown>() {
          return Promise.resolve({ v: null, c: 1, e: null, s: null } as T);
        },
        put() {
          return Promise.resolve();
        },
      });
      expect(await cacheWithKv.getJson('corrupt-kv', 2_000, true, { useKv: true })).toBeNull();
      expect(await cacheWithKv.getJson('expired-edge', 5_000, false)).toBeNull();
      expect(canceledExpiredEdgeBody).toBe(true);
    } finally {
      clearWorkerMemoryCache();
      if (origCaches === undefined) {
        delete (globalThis as unknown as { caches?: unknown }).caches;
      } else {
        (globalThis as unknown as { caches?: unknown }).caches = origCaches;
      }
    }
  });

  test('streams seedHistorical from ASSETS, enforces seed schema, and canonicalizes preset keys', async () => {
    clearWorkerMemoryCache();
    clearApiCooldowns();
    const seedDataset = seedHistorical as unknown as WeatherDatasetResponse;
    const states = Object.values(seedDataset.states);
    expect(states).toHaveLength(50);
    for (const snap of states) {
      expect(Number.isFinite(snap.current.precipitationTotalMm)).toBe(true);
      expect('pm25' in snap.current).toBe(false);
    }

    const requestedAssets: string[] = [];
    const res = await workerApp.fetch(
      new Request(
        `https://weather.example/api/states?mode=historical&startDate=${DEFAULT_HISTORICAL_PRESET.startDate}&endDate=${DEFAULT_HISTORICAL_PRESET.endDate}`,
      ),
      {
        ASSETS: {
          fetch(input) {
            const url = requestUrl(input);
            requestedAssets.push(url);
            return Promise.resolve(new Response(JSON.stringify(seedHistorical), { status: 200 }));
          },
        },
      },
    );
    expect(res.status).toBe(200);
    expect(requestedAssets).toEqual([`https://assets.local${SEED_ASSET_PATH}`]);
    const body = (await res.json()) as WeatherDatasetResponse;
    expect(body.presetId).toBe(DEFAULT_HISTORICAL_PRESET.id);
    expect(Object.keys(body.states)).toHaveLength(50);

    const bakedCache = new WorkerWeatherCache();
    await bakedCache.setJson('baked:key', { ok: true, cached: true }, 60_000, 60_000, 1_000, {
      cachedBaked: true,
    });
    const bakedHit = await bakedCache.getJsonRaw('baked:key', 2_000, false);
    expect(bakedHit?.rawJson).toBe('{"ok":true,"cached":true}');
    expect(bakedHit?.cachedBaked).toBe(true);

    // Memory JSON byte cap evicts oversized entries while preserving smaller recent ones
    clearWorkerMemoryCache();
    await bakedCache.setJson('big:1', { blob: 'x'.repeat(5_000_000) }, 60_000, 60_000, 1_000);
    await bakedCache.setJson('big:2', { blob: 'y'.repeat(5_000_000) }, 60_000, 60_000, 1_000);
    expect(await bakedCache.getJsonRaw('big:1', 2_000, false)).toBeNull();
    expect(await bakedCache.getJsonRaw('big:2', 2_000, false)).not.toBeNull();
    clearWorkerMemoryCache();
  });

  test('surfaces upstream radar 503 errors and enters source cooldown', async () => {
    clearWorkerMemoryCache();
    clearApiCooldowns();
    let calls = 0;
    await withMutedConsole(() =>
      withMockFetch(
        () => {
          calls++;
          return Promise.resolve(new Response('service unavailable', { status: 503 }));
        },
        async () => {
          const cache = new WorkerWeatherCache();
          const first = await handleApiRequest(
            new Request(
              'http://localhost/api/radar/image?mode=historical&region=conus&ts=2023-07-16T21:00:00Z',
            ),
            cache,
          );
          expect(first?.status).toBe(502);
          const callsAfterFirst = calls;
          const second = await handleApiRequest(
            new Request(
              'http://localhost/api/radar/image?mode=historical&region=conus&ts=2023-07-16T21:05:00Z',
            ),
            cache,
          );
          expect(second?.status).toBe(502);
          expect(calls).toBe(callsAfterFirst);
        },
      ),
    );
    clearApiCooldowns();
  });
});
