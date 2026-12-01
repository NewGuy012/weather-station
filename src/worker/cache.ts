import { setBoundedLru, touchLru } from '../shared/lru';

interface CacheHit<T> {
  value: T;
  createdAt: number;
  expiresAt: number | null;
  staleUntil: number | null;
  stale?: boolean;
}

interface BlobCacheHit {
  data: Uint8Array;
  contentType: string;
  createdAt: number;
}

interface CacheStats {
  jsonCount: number;
  blobCount: number;
  backend?: string;
}

export interface WeatherCacheStore {
  getJson<T>(key: string, now?: number, includeStale?: boolean): Promise<CacheHit<T> | null>;
  setJson<T>(
    key: string,
    value: T,
    ttlMs: number | null,
    now?: number,
    staleGraceMs?: number,
  ): Promise<void>;
  getBlob(key: string, now?: number): Promise<BlobCacheHit | null>;
  setBlob(
    key: string,
    data: Uint8Array,
    contentType: string,
    ttlMs: number | null,
    now?: number,
  ): Promise<void>;
  scheduleBackground?(promise: Promise<unknown>): void;
  stats(): CacheStats;
}

interface MemoryEntry<T> {
  value: T;
  contentType: string;
  createdAt: number;
  expiresAt: number | null;
  staleUntil: number | null;
}

const MAX_MEMORY_ENTRIES = 32;
const MAX_BLOB_MEMORY_BYTES = 16 * 1024 * 1024;
const HISTORICAL_EDGE_TTL_SECONDS = 7 * 24 * 60 * 60;
const MIN_STALE_EDGE_GRACE_SECONDS = 60 * 60;

const memoryJsonCache = new Map<string, MemoryEntry<unknown>>();
const memoryBlobCache = new Map<string, MemoryEntry<Uint8Array>>();
let memoryBlobBytes = 0;

function setBoundedBlob(key: string, entry: MemoryEntry<Uint8Array>): void {
  if (entry.value.byteLength > MAX_BLOB_MEMORY_BYTES) return;
  setBoundedLru(memoryBlobCache, key, entry, MAX_MEMORY_ENTRIES, (old) => {
    memoryBlobBytes -= old.value.byteLength;
  });
  memoryBlobBytes += entry.value.byteLength;
  while (memoryBlobBytes > MAX_BLOB_MEMORY_BYTES) {
    const oldest = memoryBlobCache.entries().next().value;
    if (!oldest) break;
    memoryBlobCache.delete(oldest[0]);
    memoryBlobBytes -= oldest[1].value.byteLength;
  }
}

function getDefaultEdgeCache(): Cache | null {
  if (typeof caches === 'undefined') return null;
  return (caches as unknown as { default?: Cache }).default ?? null;
}

function makeCacheRequest(kind: 'json' | 'blob', key: string): Request {
  return new Request(
    `https://weather-station-cache.internal/${kind}/${encodeURIComponent(key)}`,
    { method: 'GET' },
  );
}

export function clearWorkerMemoryCache(): void {
  memoryJsonCache.clear();
  memoryBlobCache.clear();
  memoryBlobBytes = 0;
}

export interface WaitUntilContext {
  waitUntil(promise: Promise<unknown>): void;
}

export class WorkerWeatherCache implements WeatherCacheStore {
  constructor(private readonly ctx?: WaitUntilContext) {}

  private async getEntry<T>(
    kind: 'json' | 'blob',
    map: Map<string, MemoryEntry<T>>,
    storeMemory: (key: string, entry: MemoryEntry<T>) => void,
    onDeleteMemory: ((entry: MemoryEntry<T>) => void) | undefined,
    key: string,
    decode: (res: Response) => Promise<T>,
    now: number,
    includeStale = false,
  ): Promise<{ entry: MemoryEntry<T>; stale: boolean } | null> {
    const memHit = map.get(key);
    if (memHit) {
      const expired = memHit.expiresAt !== null && memHit.expiresAt <= now;
      if (!expired) {
        touchLru(map, key, memHit);
        return { entry: memHit, stale: false };
      }
      const beyondStale = memHit.staleUntil !== null && memHit.staleUntil <= now;
      if (includeStale && !beyondStale) {
        return { entry: memHit, stale: true };
      }
      map.delete(key);
      onDeleteMemory?.(memHit);
    }

    const edgeCache = getDefaultEdgeCache();
    if (!edgeCache) return null;

    try {
      const res = await edgeCache.match(makeCacheRequest(kind, key));
      if (!res) return null;

      const createdAt = Number(res.headers.get('X-Cache-Created-At') ?? now);
      const rawExpires = res.headers.get('X-Cache-Expires-At');
      const parsedExpires = rawExpires ? Number(rawExpires) : null;
      const expiresAt =
        parsedExpires !== null && Number.isFinite(parsedExpires) ? parsedExpires : null;
      const rawStaleUntil = res.headers.get('X-Cache-Stale-Until');
      const parsedStaleUntil = rawStaleUntil ? Number(rawStaleUntil) : null;
      const staleUntil =
        expiresAt === null
          ? null
          : parsedStaleUntil !== null && Number.isFinite(parsedStaleUntil)
            ? parsedStaleUntil
            : expiresAt;
      const expired = expiresAt !== null && expiresAt <= now;
      const beyondStale = staleUntil !== null && staleUntil <= now;

      if (expired && (!includeStale || beyondStale)) return null;

      const entry: MemoryEntry<T> = {
        value: await decode(res),
        contentType: res.headers.get('Content-Type') ?? 'application/octet-stream',
        createdAt: Number.isFinite(createdAt) ? createdAt : now,
        expiresAt,
        staleUntil,
      };
      storeMemory(key, entry);
      return { entry, stale: expired };
    } catch {
      return null;
    }
  }

  private async setEntry<T>(
    kind: 'json' | 'blob',
    storeMemory: (key: string, entry: MemoryEntry<T>) => void,
    key: string,
    value: T,
    contentType: string,
    body: BodyInit,
    ttlMs: number | null,
    now: number,
    staleGraceMs?: number,
  ): Promise<void> {
    const expiresAt = ttlMs === null ? null : now + ttlMs;
    const resolvedGraceMs =
      ttlMs === null
        ? null
        : kind === 'json'
          ? staleGraceMs !== undefined
            ? Math.max(0, staleGraceMs)
            : Math.max(MIN_STALE_EDGE_GRACE_SECONDS * 1000, ttlMs * 3)
          : 0;
    const staleUntil =
      expiresAt === null || resolvedGraceMs === null ? null : expiresAt + resolvedGraceMs;
    storeMemory(key, { value, contentType, createdAt: now, expiresAt, staleUntil });

    const edgeCache = getDefaultEdgeCache();
    if (!edgeCache) return;

    const ttlSeconds =
      ttlMs === null ? HISTORICAL_EDGE_TTL_SECONDS : Math.max(1, Math.floor(ttlMs / 1000));
    // Retain expired JSON at the edge within the configured stale grace window
    const maxAge =
      kind === 'json' && ttlMs !== null && resolvedGraceMs !== null
        ? Math.max(1, Math.ceil((ttlMs + resolvedGraceMs) / 1000))
        : ttlSeconds;
    const headers = new Headers({
      'Content-Type': contentType,
      'Cache-Control': `public, max-age=${maxAge}`,
      'X-Cache-Created-At': String(now),
    });
    if (expiresAt !== null) {
      headers.set('X-Cache-Expires-At', String(expiresAt));
    }
    if (staleUntil !== null) {
      headers.set('X-Cache-Stale-Until', String(staleUntil));
    }

    const putOp = edgeCache
      .put(makeCacheRequest(kind, key), new Response(body, { headers }))
      .catch(() => {});

    if (this.ctx) {
      this.ctx.waitUntil(putOp);
    } else {
      await putOp;
    }
  }

  scheduleBackground(promise: Promise<unknown>): void {
    const safe = promise.catch(() => {});
    if (this.ctx) {
      this.ctx.waitUntil(safe);
    }
  }

  async getJson<T>(key: string, now = Date.now(), includeStale = false): Promise<CacheHit<T> | null> {
    const hit = await this.getEntry(
      'json',
      memoryJsonCache,
      (k, e) => setBoundedLru(memoryJsonCache, k, e, MAX_MEMORY_ENTRIES),
      undefined,
      key,
      (r) => r.json(),
      now,
      includeStale,
    );
    if (!hit) return null;
    return {
      value: hit.entry.value as T,
      createdAt: hit.entry.createdAt,
      expiresAt: hit.entry.expiresAt,
      staleUntil: hit.entry.staleUntil,
      stale: hit.stale,
    };
  }

  async setJson<T>(
    key: string,
    value: T,
    ttlMs: number | null,
    now = Date.now(),
    staleGraceMs?: number,
  ): Promise<void> {
    await this.setEntry(
      'json',
      (k, e) => setBoundedLru(memoryJsonCache, k, e, MAX_MEMORY_ENTRIES),
      key,
      value,
      'application/json; charset=utf-8',
      JSON.stringify(value),
      ttlMs,
      now,
      staleGraceMs,
    );
  }

  async getBlob(key: string, now = Date.now()): Promise<BlobCacheHit | null> {
    const hit = await this.getEntry(
      'blob',
      memoryBlobCache,
      setBoundedBlob,
      (e) => {
        memoryBlobBytes -= e.value.byteLength;
      },
      key,
      async (r) => new Uint8Array(await r.arrayBuffer()),
      now,
    );
    if (!hit) return null;
    return {
      data: hit.entry.value,
      contentType: hit.entry.contentType,
      createdAt: hit.entry.createdAt,
    };
  }

  async setBlob(
    key: string,
    data: Uint8Array,
    contentType: string,
    ttlMs: number | null,
    now = Date.now(),
  ): Promise<void> {
    const copy = new Uint8Array(data);
    await this.setEntry('blob', setBoundedBlob, key, copy, contentType, copy, ttlMs, now);
  }

  stats(): CacheStats {
    return {
      jsonCount: memoryJsonCache.size,
      blobCount: memoryBlobCache.size,
      backend: 'cloudflare-workers',
    };
  }
}
