import { setBoundedLru, touchLru } from '../shared/lru';

interface CacheMeta {
  createdAt: number;
  expiresAt: number | null;
  staleUntil: number | null;
  stale?: boolean;
  degraded?: boolean;
  cachedBaked?: boolean;
}

interface CacheHit<T> extends CacheMeta {
  value: T;
  rawJson?: string;
}

interface RawCacheHit extends CacheMeta {
  rawJson: string;
}

interface BlobCacheHit {
  data: Uint8Array;
  contentType: string;
  createdAt: number;
}

interface MemoryEntry<T> {
  value: T;
  rawJson?: string;
  byteLength: number;
  contentType?: string;
  degraded?: boolean;
  cachedBaked?: boolean;
  createdAt: number;
  expiresAt: number | null;
  staleUntil: number | null;
}

const MAX_MEMORY_ENTRIES = 32;
// 16 MB UTF-16 JSON + 16 MB blobs stays well within Cloudflare Workers' 128 MB free-tier isolate limit
const MAX_JSON_MEMORY_BYTES = 16 * 1024 * 1024;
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
  d?: 1;
  b?: 1;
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
  cachedBaked?: boolean;
  rawJson?: string;
}

const memoryJsonCache = new Map<string, MemoryEntry<unknown>>();
const memoryBlobCache = new Map<string, MemoryEntry<Uint8Array>>();
const kvWriteHistory = new Map<string, KvWriteRecord>();
const kvReadCheckedAt = new Map<string, number>();
let memoryJsonBytes = 0;
let memoryBlobBytes = 0;
let kvWriteBackoffUntil = 0;

function setBoundedSized<T>(
  map: Map<string, MemoryEntry<T>>,
  key: string,
  entry: MemoryEntry<T>,
  maxBytes: number,
  getBytes: () => number,
  setBytes: (next: number) => void,
): void {
  const existing = map.get(key);
  if (entry.byteLength > maxBytes) {
    if (existing) {
      map.delete(key);
      setBytes(Math.max(0, getBytes() - existing.byteLength));
    }
    return;
  }
  setBoundedLru(map, key, entry, MAX_MEMORY_ENTRIES, (old) => {
    setBytes(Math.max(0, getBytes() - old.byteLength));
  });
  let total = getBytes() + entry.byteLength;
  while (total > maxBytes) {
    const oldest = map.entries().next().value;
    if (!oldest) break;
    map.delete(oldest[0]);
    total = Math.max(0, total - oldest[1].byteLength);
  }
  setBytes(total);
}

const setBoundedJson = (key: string, entry: MemoryEntry<unknown>) =>
  setBoundedSized(
    memoryJsonCache,
    key,
    entry,
    MAX_JSON_MEMORY_BYTES,
    () => memoryJsonBytes,
    (n) => {
      memoryJsonBytes = n;
    },
  );

const setBoundedBlob = (key: string, entry: MemoryEntry<Uint8Array>) =>
  setBoundedSized(
    memoryBlobCache,
    key,
    entry,
    MAX_BLOB_MEMORY_BYTES,
    () => memoryBlobBytes,
    (n) => {
      memoryBlobBytes = n;
    },
  );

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
  memoryJsonBytes = 0;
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

function ensureParsedValue<T>(entry: MemoryEntry<unknown>): T {
  if (entry.value === undefined && entry.rawJson !== undefined) {
    entry.value = JSON.parse(entry.rawJson);
  }
  return entry.value as T;
}

function ensureRawJson(entry: MemoryEntry<unknown>): string {
  if (entry.rawJson === undefined) {
    entry.rawJson = JSON.stringify(entry.value);
  }
  return entry.rawJson;
}

function toCacheHit<T>(entry: MemoryEntry<unknown>, stale: boolean): CacheHit<T> {
  return {
    value: ensureParsedValue<T>(entry),
    rawJson: entry.rawJson,
    createdAt: entry.createdAt,
    expiresAt: entry.expiresAt,
    staleUntil: entry.staleUntil,
    stale,
    degraded: entry.degraded,
    cachedBaked: entry.cachedBaked,
  };
}

function toRawCacheHit(entry: MemoryEntry<unknown>, stale: boolean): RawCacheHit {
  return {
    rawJson: ensureRawJson(entry),
    createdAt: entry.createdAt,
    expiresAt: entry.expiresAt,
    staleUntil: entry.staleUntil,
    stale,
    degraded: entry.degraded,
    cachedBaked: entry.cachedBaked,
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
    degraded?: boolean;
    cachedBaked?: boolean;
  }): Promise<void> {
    const edgeCache = getDefaultEdgeCache();
    if (!edgeCache) return;

    const headers = new Headers({
      'Content-Type': opts.contentType,
      'Cache-Control': `public, max-age=${Math.max(1, opts.maxAgeSeconds)}`,
      'X-Cache-Created-At': String(opts.createdAt),
    });
    if (opts.expiresAt !== null) headers.set('X-Cache-Expires-At', String(opts.expiresAt));
    if (opts.staleUntil !== null) headers.set('X-Cache-Stale-Until', String(opts.staleUntil));
    if (opts.degraded) headers.set('X-Cache-Degraded', '1');
    if (opts.cachedBaked) headers.set('X-Cache-Baked', '1');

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
    decode: (res: Response) => Promise<{
      value: T;
      rawJson?: string;
      byteLength: number;
      degraded?: boolean;
      cachedBaked?: boolean;
    }>,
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

      const decoded = await decode(res);
      const entry: MemoryEntry<T> = {
        value: decoded.value,
        ...(decoded.rawJson !== undefined ? { rawJson: decoded.rawJson } : {}),
        byteLength: decoded.byteLength,
        ...(kind === 'blob'
          ? { contentType: res.headers.get('Content-Type') ?? 'application/octet-stream' }
          : {
              ...(decoded.degraded ? { degraded: true } : {}),
              ...(decoded.cachedBaked ? { cachedBaked: true } : {}),
            }),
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
    body: BodyInit,
    byteLength: number,
    ttlMs: number | null,
    now: number,
    meta?: { staleGraceMs?: number; rawJson?: string; degraded?: boolean; cachedBaked?: boolean },
  ): Promise<void> {
    const { expiresAt, staleUntil, retentionSeconds } = resolveCacheWindow(
      ttlMs,
      now,
      kind === 'json' ? meta?.staleGraceMs : 0,
    );
    storeMemory(key, {
      value,
      ...(meta?.rawJson !== undefined ? { rawJson: meta.rawJson } : {}),
      byteLength,
      ...(kind === 'blob'
        ? { contentType }
        : {
            ...(meta?.degraded ? { degraded: true } : {}),
            ...(meta?.cachedBaked ? { cachedBaked: true } : {}),
          }),
      createdAt: now,
      expiresAt,
      staleUntil,
    });

    const edgeCache = getDefaultEdgeCache();
    if (!edgeCache) return;

    await this.putEdgeEntry({
      kind,
      key,
      contentType,
      body,
      maxAgeSeconds: retentionSeconds,
      createdAt: now,
      expiresAt,
      staleUntil,
      degraded: meta?.degraded,
      cachedBaked: meta?.cachedBaked,
    });
  }

  private async lookupJsonEntry(
    key: string,
    now: number,
    includeStale: boolean,
    opts?: KvJsonGetOptions,
  ): Promise<{ entry: MemoryEntry<unknown>; stale: boolean } | null> {
    const hit = await this.getEntry<unknown>(
      'json',
      memoryJsonCache,
      setBoundedJson,
      (e) => {
        memoryJsonBytes = Math.max(0, memoryJsonBytes - e.byteLength);
      },
      key,
      async (r) => {
        const rawJson = await r.text();
        return {
          value: undefined,
          rawJson,
          byteLength: rawJson.length * 2,
          degraded: r.headers.get('X-Cache-Degraded') === '1',
          cachedBaked: r.headers.get('X-Cache-Baked') === '1',
        };
      },
      now,
      includeStale,
    );
    if (hit && !hit.stale) {
      return hit;
    }

    if (this.kv && opts?.useKv) {
      const lastChecked = hit ? kvReadCheckedAt.get(key) : undefined;
      if (lastChecked === undefined || now - lastChecked >= KV_READ_CACHE_TTL_MS) {
        setBoundedLru(kvReadCheckedAt, key, now, MAX_MEMORY_ENTRIES);
        const kvHit = await this.readFromKv(key, now, includeStale, hit);
        if (kvHit) return kvHit;
      }
    }

    return hit;
  }

  private async readFromKv<T>(
    key: string,
    now: number,
    includeStale: boolean,
    fallbackStaleHit: { entry: MemoryEntry<T>; stale: boolean } | null,
  ): Promise<{ entry: MemoryEntry<unknown>; stale: boolean } | null> {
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

      const rawJson = JSON.stringify(raw.v);
      const entry: MemoryEntry<unknown> = {
        value: raw.v,
        rawJson,
        byteLength: rawJson.length * 2,
        ...(raw.d === 1 ? { degraded: true } : {}),
        ...(raw.b === 1 ? { cachedBaked: true } : {}),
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
          body: rawJson,
          maxAgeSeconds: edgeMaxAge,
          createdAt: raw.c,
          expiresAt: raw.e,
          staleUntil,
          degraded: raw.d === 1,
          cachedBaked: raw.b === 1,
        });
      }

      return { entry, stale: status.expired };
    } catch (err) {
      logKvWarn('kv_read_error', key, err);
      return fallbackStaleHit;
    }
  }

  private async persistToKv(
    key: string,
    rawJson: string,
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
    // Construct the envelope directly from the pre-serialized payload to avoid a second full stringify
    const envelopeJson = `{"v":${rawJson},"c":${now},"e":${expiresAt},"s":${staleUntil}${degraded ? ',"d":1' : ''}${opts.cachedBaked ? ',"b":1' : ''}}`;
    const kvPutOp = this.kv
      .put(`${KV_KEY_PREFIX}${key}`, envelopeJson, { expirationTtl })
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
    const hit = await this.lookupJsonEntry(key, now, includeStale, opts);
    return hit ? toCacheHit<T>(hit.entry, hit.stale) : null;
  }

  async getJsonRaw(
    key: string,
    now = Date.now(),
    includeStale = false,
    opts?: KvJsonGetOptions,
  ): Promise<RawCacheHit | null> {
    const hit = await this.lookupJsonEntry(key, now, includeStale, opts);
    return hit ? toRawCacheHit(hit.entry, hit.stale) : null;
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
    const rawJson = opts?.rawJson ?? JSON.stringify(value);
    await this.setEntry(
      'json',
      setBoundedJson,
      key,
      value,
      JSON_CONTENT_TYPE,
      rawJson,
      rawJson.length * 2,
      ttlMs,
      now,
      {
        staleGraceMs,
        rawJson,
        degraded: opts?.degraded,
        cachedBaked: opts?.cachedBaked,
      },
    );
    if (opts?.persistKv) {
      await this.persistToKv(key, rawJson, ttlMs, now, staleGraceMs, opts);
    }
  }

  async getBlob(key: string, now = Date.now()): Promise<BlobCacheHit | null> {
    const hit = await this.getEntry(
      'blob',
      memoryBlobCache,
      setBoundedBlob,
      (e) => {
        memoryBlobBytes = Math.max(0, memoryBlobBytes - e.byteLength);
      },
      key,
      async (r) => {
        const data = new Uint8Array(await r.arrayBuffer());
        return { value: data, byteLength: data.byteLength };
      },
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
      setBoundedBlob(key, {
        value: data,
        byteLength: data.byteLength,
        contentType,
        createdAt: now,
        expiresAt: null,
        staleUntil: null,
      });
      return;
    }
    await this.setEntry(
      'blob',
      setBoundedBlob,
      key,
      data,
      contentType,
      data as Uint8Array<ArrayBuffer>,
      data.byteLength,
      ttlMs,
      now,
    );
  }
}
