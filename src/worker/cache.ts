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

interface MemoryEntry<T> {
  value: T;
  contentType?: string;
  createdAt: number;
  expiresAt: number | null;
  staleUntil: number | null;
}

const MAX_MEMORY_ENTRIES = 32;
const MAX_BLOB_MEMORY_BYTES = 16 * 1024 * 1024;
const HISTORICAL_EDGE_TTL_SECONDS = 7 * 24 * 60 * 60;
const KV_MIN_TTL_SECONDS = 60;
const KV_READ_CACHE_TTL_SECONDS = 60;
const KV_READ_CACHE_TTL_MS = KV_READ_CACHE_TTL_SECONDS * 1000;
const KV_ERROR_BACKOFF_MS = 15 * 60_000;
const KV_KEY_PREFIX = 'json:';
const JSON_CONTENT_TYPE = 'application/json; charset=utf-8';

interface KvWriteRecord {
  writtenAt: number;
  degraded: boolean;
}

interface KvEnvelope<T> {
  v: T;
  c: number;
  e: number | null;
  s: number | null;
}

export interface KvCacheNamespace {
  get<T = unknown>(key: string, options: { type: 'json'; cacheTtl?: number }): Promise<T | null>;
  put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void>;
}

interface KvJsonGetOptions {
  useKv?: boolean;
}

interface KvJsonSetOptions {
  persistKv?: boolean;
  minWriteIntervalMs?: number;
  degraded?: boolean;
}

const memoryJsonCache = new Map<string, MemoryEntry<unknown>>();
const memoryBlobCache = new Map<string, MemoryEntry<Uint8Array>>();
const kvWriteHistory = new Map<string, KvWriteRecord>();
const kvReadCheckedAt = new Map<string, number>();
let memoryBlobBytes = 0;
let kvWriteBackoffUntil = 0;

const setBoundedJson = (key: string, entry: MemoryEntry<unknown>) =>
  setBoundedLru(memoryJsonCache, key, entry, MAX_MEMORY_ENTRIES);

function setBoundedBlob(key: string, entry: MemoryEntry<Uint8Array>): void {
  const existing = memoryBlobCache.get(key);
  if (entry.value.byteLength > MAX_BLOB_MEMORY_BYTES) {
    if (existing) {
      memoryBlobCache.delete(key);
      memoryBlobBytes = Math.max(0, memoryBlobBytes - existing.value.byteLength);
    }
    return;
  }
  setBoundedLru(memoryBlobCache, key, entry, MAX_MEMORY_ENTRIES, (old) => {
    memoryBlobBytes = Math.max(0, memoryBlobBytes - old.value.byteLength);
  });
  memoryBlobBytes += entry.value.byteLength;
  while (memoryBlobBytes > MAX_BLOB_MEMORY_BYTES) {
    const oldest = memoryBlobCache.entries().next().value;
    if (!oldest) break;
    memoryBlobCache.delete(oldest[0]);
    memoryBlobBytes = Math.max(0, memoryBlobBytes - oldest[1].value.byteLength);
  }
}

function getDefaultEdgeCache(): Cache | null {
  if (typeof caches === 'undefined') return null;
  return (caches as unknown as { default?: Cache }).default ?? null;
}

function makeCacheRequest(kind: 'json' | 'blob', key: string): Request {
  return new Request(`https://weather-station-cache.internal/${kind}/${encodeURIComponent(key)}`, {
    method: 'GET',
  });
}

function parseNumHeader(res: Response, name: string): number | null {
  const raw = res.headers.get(name);
  if (!raw) return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}

export function clearWorkerMemoryCache(): void {
  memoryJsonCache.clear();
  memoryBlobCache.clear();
  kvWriteHistory.clear();
  kvReadCheckedAt.clear();
  memoryBlobBytes = 0;
  kvWriteBackoffUntil = 0;
}

function logKvWarn(event: 'kv_read_error' | 'kv_write_error', key: string, err: unknown): void {
  console.warn(
    JSON.stringify({
      level: 'warn',
      event,
      key,
      reason: err instanceof Error ? err.message : String(err),
    }),
  );
}

function evaluateCacheFreshness(
  createdAt: number,
  expiresAt: number | null,
  staleUntil: number | null,
  now: number,
  includeStale: boolean,
  fallbackCreatedAt?: number,
): { expired: boolean } | null {
  const expired = expiresAt !== null && expiresAt <= now;
  const beyondStale = staleUntil !== null && staleUntil <= now;
  if (expired && (!includeStale || beyondStale)) return null;
  if (expired && fallbackCreatedAt !== undefined && fallbackCreatedAt >= createdAt) return null;
  return { expired };
}

function isValidKvEnvelope<T>(raw: unknown): raw is KvEnvelope<T> {
  if (!raw || typeof raw !== 'object') return false;
  const candidate = raw as Partial<KvEnvelope<T>>;
  return (
    candidate.v !== undefined &&
    candidate.v !== null &&
    typeof candidate.c === 'number' &&
    Number.isFinite(candidate.c) &&
    (candidate.e === null || (typeof candidate.e === 'number' && Number.isFinite(candidate.e))) &&
    (candidate.s === null || (typeof candidate.s === 'number' && Number.isFinite(candidate.s)))
  );
}

function toCacheHit<T>(entry: MemoryEntry<T>, stale: boolean): CacheHit<T> {
  return {
    value: entry.value,
    createdAt: entry.createdAt,
    expiresAt: entry.expiresAt,
    staleUntil: entry.staleUntil,
    stale,
  };
}

function resolveCacheWindow(
  ttlMs: number | null,
  now: number,
  staleGraceMs?: number,
): { expiresAt: number | null; staleUntil: number | null; retentionSeconds: number } {
  if (ttlMs === null) {
    return { expiresAt: null, staleUntil: null, retentionSeconds: HISTORICAL_EDGE_TTL_SECONDS };
  }
  const resolvedGraceMs = Math.max(0, staleGraceMs ?? 0);
  const expiresAt = now + ttlMs;
  return {
    expiresAt,
    staleUntil: expiresAt + resolvedGraceMs,
    retentionSeconds: Math.max(1, Math.ceil((ttlMs + resolvedGraceMs) / 1000)),
  };
}

export interface WaitUntilContext {
  waitUntil(promise: Promise<unknown>): void;
}

export class WorkerWeatherCache {
  constructor(
    private readonly ctx?: WaitUntilContext,
    private readonly kv?: KvCacheNamespace,
  ) {}

  private async scheduleBackground(op: Promise<unknown>): Promise<void> {
    if (this.ctx) {
      this.ctx.waitUntil(op);
    } else {
      await op;
    }
  }

  private async putEdgeEntry(opts: {
    kind: 'json' | 'blob';
    key: string;
    contentType: string;
    body: BodyInit;
    maxAgeSeconds: number;
    createdAt: number;
    expiresAt: number | null;
    staleUntil: number | null;
  }): Promise<void> {
    const edgeCache = getDefaultEdgeCache();
    if (!edgeCache) return;

    const headers = new Headers({
      'Content-Type': opts.contentType,
      'Cache-Control': `public, max-age=${Math.max(1, opts.maxAgeSeconds)}`,
      'X-Cache-Created-At': String(opts.createdAt),
    });
    if (opts.expiresAt !== null) {
      headers.set('X-Cache-Expires-At', String(opts.expiresAt));
    }
    if (opts.staleUntil !== null) {
      headers.set('X-Cache-Stale-Until', String(opts.staleUntil));
    }

    const putOp = edgeCache
      .put(makeCacheRequest(opts.kind, opts.key), new Response(opts.body, { headers }))
      .catch(() => {});
    await this.scheduleBackground(putOp);
  }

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
    let staleMemHit: MemoryEntry<T> | null = null;
    if (memHit) {
      const expired = memHit.expiresAt !== null && memHit.expiresAt <= now;
      if (!expired) {
        touchLru(map, key, memHit);
        return { entry: memHit, stale: false };
      }
      const beyondStale = memHit.staleUntil !== null && memHit.staleUntil <= now;
      if (beyondStale) {
        map.delete(key);
        onDeleteMemory?.(memHit);
      } else if (includeStale) {
        staleMemHit = memHit;
      }
    }

    const edgeCache = getDefaultEdgeCache();
    if (!edgeCache) {
      return staleMemHit ? { entry: staleMemHit, stale: true } : null;
    }

    try {
      const res = await edgeCache.match(makeCacheRequest(kind, key));
      if (!res) {
        return staleMemHit ? { entry: staleMemHit, stale: true } : null;
      }

      const createdAt = parseNumHeader(res, 'X-Cache-Created-At') ?? now;
      const expiresAt = parseNumHeader(res, 'X-Cache-Expires-At');
      const staleUntil =
        expiresAt === null ? null : (parseNumHeader(res, 'X-Cache-Stale-Until') ?? expiresAt);
      const status = evaluateCacheFreshness(
        createdAt,
        expiresAt,
        staleUntil,
        now,
        includeStale,
        staleMemHit?.createdAt,
      );
      if (!status) {
        await res.body?.cancel().catch(() => {});
        return staleMemHit ? { entry: staleMemHit, stale: true } : null;
      }

      const entry: MemoryEntry<T> = {
        value: await decode(res),
        ...(kind === 'blob'
          ? { contentType: res.headers.get('Content-Type') ?? 'application/octet-stream' }
          : {}),
        createdAt,
        expiresAt,
        staleUntil,
      };
      storeMemory(key, entry);
      return { entry, stale: status.expired };
    } catch {
      return staleMemHit ? { entry: staleMemHit, stale: true } : null;
    }
  }

  private async setEntry<T>(
    kind: 'json' | 'blob',
    storeMemory: (key: string, entry: MemoryEntry<T>) => void,
    key: string,
    value: T,
    contentType: string,
    body: BodyInit | (() => BodyInit),
    ttlMs: number | null,
    now: number,
    staleGraceMs?: number,
  ): Promise<void> {
    const { expiresAt, staleUntil, retentionSeconds } = resolveCacheWindow(
      ttlMs,
      now,
      kind === 'json' ? staleGraceMs : 0,
    );
    storeMemory(key, {
      value,
      ...(kind === 'blob' ? { contentType } : {}),
      createdAt: now,
      expiresAt,
      staleUntil,
    });

    const edgeCache = getDefaultEdgeCache();
    if (!edgeCache) return;

    // Retain expired JSON at the edge within the configured stale grace window
    await this.putEdgeEntry({
      kind,
      key,
      contentType,
      body: typeof body === 'function' ? body() : body,
      maxAgeSeconds: retentionSeconds,
      createdAt: now,
      expiresAt,
      staleUntil,
    });
  }

  private async readFromKv<T>(
    key: string,
    now: number,
    includeStale: boolean,
    fallbackStaleHit: { entry: MemoryEntry<T>; stale: boolean } | null,
  ): Promise<{ entry: MemoryEntry<T>; stale: boolean } | null> {
    if (!this.kv) return fallbackStaleHit;

    try {
      const raw = await this.kv.get<KvEnvelope<T>>(`${KV_KEY_PREFIX}${key}`, {
        type: 'json',
        cacheTtl: KV_READ_CACHE_TTL_SECONDS,
      });
      if (!isValidKvEnvelope<T>(raw)) return fallbackStaleHit;

      const staleUntil = raw.e === null ? null : (raw.s ?? raw.e);
      const status = evaluateCacheFreshness(
        raw.c,
        raw.e,
        staleUntil,
        now,
        includeStale,
        fallbackStaleHit?.entry.createdAt,
      );
      if (!status) return fallbackStaleHit;

      const entry: MemoryEntry<T> = {
        value: raw.v,
        createdAt: raw.c,
        expiresAt: raw.e,
        staleUntil,
      };
      setBoundedJson(key, entry);

      if (!status.expired) {
        const edgeMaxAge =
          raw.e === null
            ? HISTORICAL_EDGE_TTL_SECONDS
            : Math.max(1, Math.ceil(((staleUntil ?? raw.e) - now) / 1000));
        await this.putEdgeEntry({
          kind: 'json',
          key,
          contentType: JSON_CONTENT_TYPE,
          body: JSON.stringify(raw.v),
          maxAgeSeconds: edgeMaxAge,
          createdAt: raw.c,
          expiresAt: raw.e,
          staleUntil,
        });
      }

      return { entry, stale: status.expired };
    } catch (err) {
      logKvWarn('kv_read_error', key, err);
      return fallbackStaleHit;
    }
  }

  private async persistToKv<T>(
    key: string,
    value: T,
    ttlMs: number | null,
    now: number,
    staleGraceMs: number | undefined,
    opts: KvJsonSetOptions,
  ): Promise<void> {
    if (!this.kv || !opts.persistKv) return;
    if (now < kvWriteBackoffUntil) return;

    const prevWrite = kvWriteHistory.get(key);
    const minInterval = Math.max(0, opts.minWriteIntervalMs ?? 0);
    const degraded = Boolean(opts.degraded);
    const recoveringFromDegraded = Boolean(prevWrite?.degraded && !degraded);
    if (
      prevWrite &&
      minInterval > 0 &&
      now - prevWrite.writtenAt < minInterval &&
      !recoveringFromDegraded
    ) {
      return;
    }

    const { expiresAt, staleUntil, retentionSeconds } = resolveCacheWindow(
      ttlMs,
      now,
      staleGraceMs,
    );
    const expirationTtl = Math.max(KV_MIN_TTL_SECONDS, retentionSeconds);

    setBoundedLru(kvWriteHistory, key, { writtenAt: now, degraded }, MAX_MEMORY_ENTRIES);
    const envelope: KvEnvelope<T> = { v: value, c: now, e: expiresAt, s: staleUntil };
    const kvPutOp = this.kv
      .put(`${KV_KEY_PREFIX}${key}`, JSON.stringify(envelope), { expirationTtl })
      .catch((err) => {
        if (kvWriteHistory.get(key)?.writtenAt === now) {
          kvWriteHistory.delete(key);
        }
        kvWriteBackoffUntil = now + KV_ERROR_BACKOFF_MS;
        logKvWarn('kv_write_error', key, err);
      });
    await this.scheduleBackground(kvPutOp);
  }

  async getJson<T>(
    key: string,
    now = Date.now(),
    includeStale = false,
    opts?: KvJsonGetOptions,
  ): Promise<CacheHit<T> | null> {
    const hit = await this.getEntry<T>(
      'json',
      memoryJsonCache as Map<string, MemoryEntry<T>>,
      setBoundedJson,
      undefined,
      key,
      (r) => r.json() as Promise<T>,
      now,
      includeStale,
    );
    if (hit && !hit.stale) {
      return toCacheHit(hit.entry, false);
    }

    if (this.kv && opts?.useKv) {
      const lastChecked = hit ? kvReadCheckedAt.get(key) : undefined;
      if (lastChecked === undefined || now - lastChecked >= KV_READ_CACHE_TTL_MS) {
        setBoundedLru(kvReadCheckedAt, key, now, MAX_MEMORY_ENTRIES);
        const kvHit = await this.readFromKv<T>(key, now, includeStale, hit);
        if (kvHit) return toCacheHit(kvHit.entry, kvHit.stale);
      }
    }

    return hit ? toCacheHit(hit.entry, hit.stale) : null;
  }

  async setJson<T>(
    key: string,
    value: T,
    ttlMs: number | null,
    now = Date.now(),
    staleGraceMs?: number,
    opts?: KvJsonSetOptions,
  ): Promise<void> {
    kvReadCheckedAt.delete(key);
    await this.setEntry(
      'json',
      setBoundedJson,
      key,
      value,
      JSON_CONTENT_TYPE,
      () => JSON.stringify(value),
      ttlMs,
      now,
      staleGraceMs,
    );
    if (opts?.persistKv) {
      await this.persistToKv(key, value, ttlMs, now, staleGraceMs, opts);
    }
  }

  async getBlob(key: string, now = Date.now()): Promise<BlobCacheHit | null> {
    const hit = await this.getEntry(
      'blob',
      memoryBlobCache,
      setBoundedBlob,
      (e) => {
        memoryBlobBytes = Math.max(0, memoryBlobBytes - e.value.byteLength);
      },
      key,
      async (r) => new Uint8Array(await r.arrayBuffer()),
      now,
    );
    if (!hit) return null;
    return {
      data: hit.entry.value,
      contentType: hit.entry.contentType ?? 'application/octet-stream',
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
    if (data.byteLength > MAX_BLOB_MEMORY_BYTES) {
      const existing = memoryBlobCache.get(key);
      if (existing) {
        memoryBlobCache.delete(key);
        memoryBlobBytes = Math.max(0, memoryBlobBytes - existing.value.byteLength);
      }
      return;
    }
    const copy = new Uint8Array(data);
    await this.setEntry('blob', setBoundedBlob, key, copy, contentType, copy, ttlMs, now);
  }
}
