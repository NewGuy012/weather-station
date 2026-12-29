import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { ASSET_SECURITY_HEADERS, clearApiCooldowns, handleApiRequest } from '../src/server/api';
import seedHistorical from '../src/server/data/seedHistorical.json';
import { serveBuiltAsset } from '../src/server/dev';
import { setRetryBaseDelayMs } from '../src/server/providers/http';
import { DEFAULT_HISTORICAL_PRESET } from '../src/shared/presets';
import type {
  AlertsResponse,
  RadarFramesResponse,
  StateCitiesWeatherResponse,
  StateDetailResponse,
  StatesForecastResponse,
  WeatherDatasetResponse,
} from '../src/shared/types';
import {
  type KvCacheNamespace,
  WorkerWeatherCache,
  clearWorkerMemoryCache,
} from '../src/worker/cache';
import workerApp, { SEED_ASSET_PATH } from '../src/worker/index';
import {
  makeStateDetail,
  requestUrl,
  seedDataset,
  withMockEdgeCache,
  withMockFetch,
  withMutedConsole,
} from './helpers';

const SAMPLE_PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]);
const STALE_STATES: WeatherDatasetResponse = {
  ...seedDataset,
  mode: 'live',
  source: 'open-meteo-forecast',
  cached: false,
  fetchedAt: 'stale-states-t',
};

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

function makeBatchOpenMeteoResponse(reqUrl: URL, temp = 67): Response {
  if (reqUrl.hostname === 'air-quality-api.open-meteo.com') {
    return Response.json({ error: true, reason: 'skip aq' }, { status: 400 });
  }
  const count = (reqUrl.searchParams.get('latitude') ?? '').split(',').filter(Boolean).length;
  return Response.json(
    Array.from({ length: count }, () => ({
      latitude: 34.05,
      longitude: -118.24,
      current: { time: '2026-12-01T18:00', temperature_2m: temp },
      hourly: { time: ['2026-12-01T18:00'], temperature_2m: [temp] },
      daily: {
        time: ['2026-12-01'],
        temperature_2m_max: [temp + 3],
        temperature_2m_min: [temp - 12],
      },
    })),
  );
}

beforeEach(() => {
  clearWorkerMemoryCache();
  clearApiCooldowns();
  setRetryBaseDelayMs(0);
});

afterEach(() => {
  clearWorkerMemoryCache();
  clearApiCooldowns();
  setRetryBaseDelayMs(250);
});

describe('API Router & Security', () => {
  test('serves health, HEAD requests, baseline seed, and conditional HSTS', async () => {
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

  test('enforces HTTP methods, input validation, prototype safety, and live city cache hits', async () => {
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
  });

  test('falls back to stale cache on failure/429, honors cooldowns, and caps remaining TTL', async () => {
    const cache = new WorkerWeatherCache();
    await cache.setJson(
      'live:states',
      STALE_STATES,
      900_000,
      Date.now() - 1_200_000,
      6 * 60 * 60_000,
    );
    await cache.setJson(
      'live:alerts',
      makeAlerts('stale-t', 1, { CA: [] }),
      300_000,
      Date.now() - 600_000,
      0,
    );

    let fetchHandler: (input: RequestInfo | URL) => Promise<Response> = () =>
      Promise.reject(new Error('network down'));

    await withMutedConsole(() =>
      withMockFetch(
        (input) => fetchHandler(input),
        async () => {
          const staleWeatherRes = await handleApiRequest(
            new Request('http://localhost/api/states?mode=live'),
            cache,
          );
          expect(staleWeatherRes?.status).toBe(200);
          expect(staleWeatherRes?.headers.get('Cache-Control')).toBe('no-store');
          const staleWeatherBody = (await staleWeatherRes?.json()) as WeatherDatasetResponse;
          expect(staleWeatherBody.fetchedAt).toBe('stale-states-t');
          expect(staleWeatherBody.cached).toBe(true);
          expect(staleWeatherBody.stale).toBe(true);
          expect(staleWeatherBody.warnings).toContain('stale-cache');

          let upstreamCalls = 0;
          fetchHandler = (input) => {
            upstreamCalls += 1;
            return Promise.resolve(makeBatchOpenMeteoResponse(new URL(requestUrl(input))));
          };

          const cooledStaleRes = await handleApiRequest(
            new Request('http://localhost/api/states?mode=live'),
            cache,
          );
          expect(cooledStaleRes?.status).toBe(200);
          expect(cooledStaleRes?.headers.get('Cache-Control')).toBe('no-store');
          expect(((await cooledStaleRes?.json()) as WeatherDatasetResponse).stale).toBe(true);
          expect(upstreamCalls).toBe(0);

          const syncRefreshedRes = await handleApiRequest(
            new Request('http://localhost/api/states?mode=live&refresh=1'),
            cache,
          );
          expect(syncRefreshedRes?.status).toBe(200);
          expect(syncRefreshedRes?.headers.get('Cache-Control')).toBe('public, max-age=60');
          const syncRefreshedBody = (await syncRefreshedRes?.json()) as WeatherDatasetResponse;
          expect(syncRefreshedBody.fetchedAt).not.toBe('stale-states-t');
          expect(syncRefreshedBody.cached).toBe(false);
          expect(syncRefreshedBody.stale).toBeUndefined();
          expect(syncRefreshedBody.warnings).toContain('aq-unavailable');
          expect(upstreamCalls).toBeGreaterThan(0);

          await cache.setJson(
            'live:states',
            STALE_STATES,
            900_000,
            Date.now() - 1_200_000,
            6 * 60 * 60_000,
          );
          let rateCalls = 0;
          const resetSec = Math.floor(Date.now() / 1000) + 45;
          fetchHandler = () => {
            rateCalls += 1;
            return Promise.resolve(
              new Response('too many', {
                status: 429,
                headers: { 'X-RateLimit-Reset': String(resetSec) },
              }),
            );
          };
          const rateStaleRes = await handleApiRequest(
            new Request('http://localhost/api/states?mode=live'),
            cache,
          );
          expect(rateStaleRes?.status).toBe(200);
          expect(((await rateStaleRes?.json()) as WeatherDatasetResponse).stale).toBe(true);
          const callsAfterInitial429 = rateCalls;
          expect(callsAfterInitial429).toBeGreaterThan(0);

          const blockedManualRes = await handleApiRequest(
            new Request('http://localhost/api/states?mode=live&refresh=1'),
            cache,
          );
          expect(blockedManualRes?.status).toBe(200);
          expect(((await blockedManualRes?.json()) as WeatherDatasetResponse).stale).toBe(true);
          expect(rateCalls).toBe(callsAfterInitial429);
          clearApiCooldowns();

          await cache.setJson('live:states', STALE_STATES, 45_000, Date.now(), 6 * 60 * 60_000);
          const shortRemainingRes = await handleApiRequest(
            new Request('http://localhost/api/states?mode=live'),
            cache,
          );
          const shortMaxAge = Number(
            shortRemainingRes?.headers.get('Cache-Control')?.match(/max-age=(\d+)/)?.[1] ?? NaN,
          );
          expect(shortMaxAge).toBeGreaterThan(0);
          expect(shortMaxAge).toBeLessThanOrEqual(45);

          fetchHandler = () => Promise.reject(new Error('network down'));
          await cache.setJson(
            'live:states',
            STALE_STATES,
            900_000,
            Date.now() - 7 * 60 * 60_000,
            6 * 60 * 60_000,
          );
          expect(
            (await handleApiRequest(new Request('http://localhost/api/states?mode=live'), cache))
              ?.status,
          ).toBe(502);
          expect(
            (await handleApiRequest(new Request('http://localhost/api/alerts'), cache))?.status,
          ).toBe(502);

          await cache.setJson('live:alerts', makeAlerts('fresh-t'), 300_000, Date.now(), 0);
          expect(
            (
              await handleApiRequest(new Request('http://localhost/api/alerts'), cache)
            )?.headers.get('Cache-Control'),
          ).toBe('public, max-age=120');

          await cache.setJson('live:alerts', makeAlerts('expiring-t'), 35_000, Date.now(), 0);
          const expiringAlertsRes = await handleApiRequest(
            new Request('http://localhost/api/alerts'),
            cache,
          );
          const alertsMaxAge = Number(
            expiringAlertsRes?.headers.get('Cache-Control')?.match(/max-age=(\d+)/)?.[1] ?? NaN,
          );
          expect(alertsMaxAge).toBeGreaterThan(0);
          expect(alertsMaxAge).toBeLessThanOrEqual(35);

          await cache.setJson(
            'live:alerts',
            makeAlerts('stale-t'),
            300_000,
            Date.now() - 600_000,
            0,
          );
          await cache.setJson(
            'live:detail:CA:Los Angeles',
            makeStateDetail({
              city: 'Los Angeles',
              lat: 34.05,
              lon: -118.24,
              fetchedAt: new Date().toISOString(),
              cached: false,
              hourly: [],
            }),
            900_000,
          );
          const detailRes = await handleApiRequest(
            new Request('http://localhost/api/state/CA?mode=live'),
            cache,
          );
          expect(detailRes?.status).toBe(200);
          expect(detailRes?.headers.get('Cache-Control')).toBe('public, max-age=60');
          expect(((await detailRes?.json()) as StateDetailResponse).warnings).toContain(
            'alerts-unavailable',
          );
        },
      ),
    );
  });

  test('handles live radar frame fallback, rounding, and PNG image caching', async () => {
    const cache = new WorkerWeatherCache();
    let fetchHandler: (input: RequestInfo | URL) => Promise<Response> = () =>
      Promise.reject(new Error('network down'));

    await withMutedConsole(() =>
      withMockFetch(
        (input) => fetchHandler(input),
        async () => {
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
          fetchHandler = (input) => {
            if (requestUrl(input).includes('request=GetMap')) {
              return Promise.resolve(
                new Response(SAMPLE_PNG, { status: 200, headers: { 'Content-Type': 'image/png' } }),
              );
            }
            radarCalls += 1;
            return Promise.resolve(
              new Response(`<Dimension name="time">${driftedIso}</Dimension>`, { status: 200 }),
            );
          };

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
        },
      ),
    );
  });

  test('rejects oversized, redirect, or error upstream payloads without poisoning cache', async () => {
    const cache = new WorkerWeatherCache();
    const redirectModes: Array<RequestRedirect | undefined> = [];
    let fetchHandler: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response> = (
      _input,
      init,
    ) => {
      redirectModes.push(init?.redirect);
      return Promise.resolve(Response.json({ error: true, reason: 'rate limit' }));
    };

    await withMutedConsole(() =>
      withMockFetch(
        (input, init) => fetchHandler(input, init),
        async () => {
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
          expect(((await cooled503Res?.json()) as { error: string }).error).toContain(
            'rate-limited',
          );
          expect(Number(cooled503Res?.headers.get('Retry-After'))).toBeGreaterThan(0);
          expect(redirectModes.length).toBe(callsBeforeCooldownCheck);
          clearApiCooldowns();

          fetchHandler = () => Promise.reject(new DOMException('timed out', 'TimeoutError'));
          const timeoutRes = await handleApiRequest(
            new Request('http://localhost/api/states?mode=live'),
            cache,
          );
          expect(timeoutRes?.status).toBe(504);
          expect(((await timeoutRes?.json()) as { error: string }).error).toContain('timed out');

          fetchHandler = (_input, init) => {
            expect(init?.redirect).toBe('manual');
            return Promise.resolve(
              new Response(null, { status: 302, headers: { Location: 'https://example.com/' } }),
            );
          };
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
          fetchHandler = (_input, init) => {
            expect(init?.redirect).toBe('manual');
            return Promise.resolve(
              new Response(bigStream, { status: 200, headers: { 'Content-Type': 'image/png' } }),
            );
          };
          const overRes = await handleApiRequest(
            new Request(
              `http://localhost/api/radar/image?mode=live&region=conus&ts=${encodeURIComponent(liveTs)}`,
            ),
            cache,
          );
          expect(overRes?.status).toBe(404);
          expect(await cache.getBlob(`radar:live:conus:${liveTs}`)).toBeNull();

          let histRadarCalls = 0;
          fetchHandler = () => {
            histRadarCalls += 1;
            return Promise.reject(new Error('should not fetch'));
          };
          const histAkRes = await handleApiRequest(
            new Request(
              'http://localhost/api/radar/image?mode=historical&region=alaska&ts=2023-07-16T21:00:00Z',
            ),
            cache,
          );
          expect(histAkRes?.status).toBe(404);
          expect(histRadarCalls).toBe(0);
        },
      ),
    );
  });

  test('does not share in-flight promises across requests so stalled requests cannot poison retries', async () => {
    const cache = new WorkerWeatherCache();
    const releaseStalled: Array<() => void> = [];
    let markFirstStarted!: () => void;
    const firstStarted = new Promise<void>((resolve) => {
      markFirstStarted = resolve;
    });
    let attempt = 0;

    await withMutedConsole(() =>
      withMockFetch(
        (input) => {
          if (attempt === 0) {
            markFirstStarted();
            return new Promise<Response>((resolve) => {
              releaseStalled.push(() => resolve(new Response('aborted', { status: 400 })));
            });
          }
          return Promise.resolve(makeBatchOpenMeteoResponse(new URL(requestUrl(input))));
        },
        async () => {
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
          }
        },
      ),
    );
  });
});

describe('Cloudflare Worker Entrypoint & Cache', () => {
  test('enforces TTLs, 16MB blob cap, edge sync, and Worker routing', async () => {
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
    await withMockEdgeCache(async (edgeStore) => {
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
    });
  });

  test('shares allowlisted weather snapshots via KV and serves cold stale fallback', async () => {
    const store = new Map<string, { value: string; expirationTtl?: number }>();
    const kvGets: string[] = [];
    const kvPuts: Array<{ key: string; expirationTtl?: number }> = [];
    const mockKv: KvCacheNamespace = {
      get<T = unknown>(key: string) {
        kvGets.push(key);
        const entry = store.get(key);
        return Promise.resolve(entry ? (JSON.parse(entry.value) as T) : null);
      },
      put(key: string, value: string, options?: { expirationTtl?: number }) {
        kvPuts.push({ key, expirationTtl: options?.expirationTtl });
        store.set(key, { value, expirationTtl: options?.expirationTtl });
        return Promise.resolve();
      },
    };

    let upstreamCalls = 0;
    let fetchHandler: (input: RequestInfo | URL) => Promise<Response> = (input) => {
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
        const aq = Array.from({ length: count }, () => ({ current: { us_aqi: 32, uv_index: 4 } }));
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
    };

    await withMutedConsole(() =>
      withMockFetch(
        (input) => fetchHandler(input),
        async () => {
          const waitUntilOps: Promise<unknown>[] = [];
          const ctx = { waitUntil: (p: Promise<unknown>) => waitUntilOps.push(p) };
          const env = { WEATHER_CACHE: mockKv };
          const flush = async () => {
            await Promise.allSettled(waitUntilOps);
            waitUntilOps.length = 0;
          };

          expect(
            (await workerApp.fetch(new Request('http://localhost/api/states?mode=live'), env, ctx))
              .status,
          ).toBe(200);
          await flush();
          expect(
            kvPuts.some((p) => p.key === 'json:live:states' && p.expirationTtl === 87_300),
          ).toBe(true);
          const callsAfterLive = upstreamCalls;

          clearWorkerMemoryCache();
          const coldLiveJson = (await (
            await workerApp.fetch(new Request('http://localhost/api/states?mode=live'), env, ctx)
          ).json()) as WeatherDatasetResponse;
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
          await flush();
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
          const coldFcJson = (await (
            await workerApp.fetch(new Request('http://localhost/api/forecast/states'), env, ctx)
          ).json()) as StatesForecastResponse;
          expect(coldFcJson.cached).toBe(true);
          expect(Object.keys(coldFcJson.states)).toHaveLength(50);
          expect(upstreamCalls).toBe(callsAfterForecast);

          expect(
            (
              await workerApp.fetch(
                new Request('http://localhost/api/states?mode=historical&preset=jan-2024-arctic'),
                env,
                ctx,
              )
            ).status,
          ).toBe(200);
          await flush();
          expect(
            kvPuts.some(
              (p) =>
                p.key === 'json:hist:states:2024-01-13:2024-01-16' && p.expirationTtl === 604_800,
            ),
          ).toBe(true);

          const callsAfterPreset = upstreamCalls;
          clearWorkerMemoryCache();
          const coldPresetJson = (await (
            await workerApp.fetch(
              new Request('http://localhost/api/states?mode=historical&preset=jan-2024-arctic'),
              env,
              ctx,
            )
          ).json()) as WeatherDatasetResponse;
          expect(coldPresetJson.cached).toBe(true);
          expect(upstreamCalls).toBe(callsAfterPreset);

          const getsBeforeBypass = kvGets.length;
          const putsBeforeBypass = kvPuts.length;
          for (const url of [
            'http://localhost/api/state/CA?mode=live&alerts=0',
            'http://localhost/api/state/CA/cities?mode=live',
            'http://localhost/api/states?mode=historical&startDate=2024-02-01&endDate=2024-02-02',
            'http://localhost/api/alerts',
            'http://localhost/api/radar/frames?mode=live',
          ]) {
            expect((await workerApp.fetch(new Request(url), env, ctx)).status).toBe(200);
          }
          await flush();
          expect(kvGets.length).toBe(getsBeforeBypass);
          expect(kvPuts.length).toBe(putsBeforeBypass);

          const now = Date.now();
          store.set('json:live:states', {
            value: JSON.stringify({
              v: { ...STALE_STATES, fetchedAt: 'kv-stale-t' },
              c: now - 1_200_000,
              e: now - 300_000,
              s: now + 5 * 60 * 60_000,
            }),
            expirationTtl: 22_500,
          });
          clearWorkerMemoryCache();
          clearApiCooldowns();
          fetchHandler = () => Promise.reject(new Error('upstream down'));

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
          const coldForecastStaleJson =
            (await coldForecastStaleRes.json()) as StatesForecastResponse;
          expect(coldForecastStaleJson.fetchedAt).toBe('kv-forecast-stale-t');
          expect(coldForecastStaleJson.stale).toBe(true);
          expect(coldForecastStaleJson.warnings).toContain('stale-cache');
        },
      ),
    );
  });

  test('throttles KV reads/writes and backs off on KV errors', async () => {
    const kvGets: string[] = [];
    const kvPuts: string[] = [];
    let failKvPuts = false;
    const mockKv: KvCacheNamespace = {
      get<T = unknown>(key: string) {
        kvGets.push(key);
        return Promise.resolve(null as T);
      },
      put(key: string) {
        kvPuts.push(key);
        return failKvPuts
          ? Promise.reject(new Error('KV put() daily limit exceeded'))
          : Promise.resolve();
      },
    };

    await withMutedConsole(async () => {
      const kvCache = new WorkerWeatherCache(undefined, mockKv);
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
      expect(kvPuts).toHaveLength(1);
      expect((await kvCache.getJson<{ v: number }>('live:states', 1_125_000))?.value.v).toBe(2);

      await kvCache.setJson('live:states', { v: 3 }, 900_000, 1_130_000, 60_000, {
        persistKv: true,
        minWriteIntervalMs: 300_000,
        degraded: false,
      });
      expect(kvPuts).toHaveLength(2);

      // Stale L1 entry throttles repeated KV reads within 60s
      await kvCache.setJson('live:kv-throttle', { v: 'stale' }, 5_000, 3_000_000, 600_000);
      expect(
        (await kvCache.getJson('live:kv-throttle', 3_010_000, true, { useKv: true }))?.stale,
      ).toBe(true);
      expect(kvGets).toHaveLength(1);
      expect(
        (await kvCache.getJson('live:kv-throttle', 3_030_000, true, { useKv: true }))?.stale,
      ).toBe(true);
      expect(kvGets).toHaveLength(1);
      expect(
        (await kvCache.getJson('live:kv-throttle', 3_075_000, true, { useKv: true }))?.stale,
      ).toBe(true);
      expect(kvGets).toHaveLength(2);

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
      expect(kvPuts).toHaveLength(putsAfterError);
      await kvCache.setJson('live:states', { v: 6 }, 900_000, 2_000_000 + 16 * 60_000, 60_000, {
        persistKv: true,
        minWriteIntervalMs: 0,
      });
      expect(kvPuts).toHaveLength(putsAfterError + 1);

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
    });
  });

  test('enforces static asset guards, radar WMS contracts, and archive routing', async () => {
    expect(
      await handleApiRequest(new Request('http://localhost/index.html'), new WorkerWeatherCache()),
    ).toBeNull();

    for (const [path, status] of [
      ['/%E0%A4%A', 400],
      ['/bad%00path', 400],
      ['/bad%5Cpath', 400],
      ['/.env', 404],
      ['/_HEADERS', 404],
      ['/_headers', 404],
    ] as const) {
      expect((await serveBuiltAsset(path, 'GET')).status).toBe(status);
    }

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

    const fetchedUrls: URL[] = [];
    let fetchHandler: (input: RequestInfo | URL) => Promise<Response> = (input) => {
      const u = new URL(requestUrl(input));
      fetchedUrls.push(u);
      if (u.hostname === 'mesonet.agron.iastate.edu') {
        return Promise.resolve(
          new Response(SAMPLE_PNG, { status: 200, headers: { 'Content-Type': 'image/png' } }),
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
      return Promise.resolve(makeBatchOpenMeteoResponse(u, 50));
    };

    await withMutedConsole(() =>
      withMockFetch(
        (input) => fetchHandler(input),
        async () => {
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

          clearWorkerMemoryCache();
          clearApiCooldowns();
          fetchHandler = () =>
            Promise.resolve(
              new Response('slow down', { status: 429, headers: { 'Retry-After': '0.05' } }),
            );
          const retry503 = await handleApiRequest(
            new Request('http://localhost/api/alerts'),
            cache,
          );
          expect(retry503?.status).toBe(503);
          expect(retry503?.headers.get('Retry-After')).toBe('1');
        },
      ),
    );
  });

  test('rejects oversized blobs, corrupt KV envelopes, and cancels expired edge bodies', async () => {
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

    clearWorkerMemoryCache();
    let canceledExpiredEdgeBody = false;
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
    await withMockEdgeCache(
      async () => {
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
      },
      (req, store) =>
        req.url.endsWith('/expired-edge') ? expiredEdgeRes : store.get(req.url)?.clone(),
    );
  });

  test('streams seedHistorical from ASSETS, enforces seed schema, and canonicalizes preset keys', async () => {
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
            requestedAssets.push(requestUrl(input));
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
  });

  test('surfaces upstream radar 503 errors and enters source cooldown', async () => {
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
  });
});
