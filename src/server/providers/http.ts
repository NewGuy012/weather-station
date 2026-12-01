const DEFAULT_RETRIES = 2;
const DEFAULT_RETRY_BASE_MS = 250;
const MAX_RETRY_AFTER_MS = 2000;

class NonRetryableError extends Error {}

class RetryableHttpError extends Error {
  constructor(
    message: string,
    readonly retryAfterMs?: number,
  ) {
    super(message);
  }
}

export interface FetchRetryOptions {
  timeoutMs: number;
  headers?: HeadersInit;
  label: string;
  retries?: number;
  retryBaseDelayMs?: number;
}

export function logUpstreamWarning(
  label: string,
  reason: string,
  detail?: Record<string, unknown>,
): void {
  console.warn(JSON.stringify({ level: 'warn', event: 'upstream_warning', label, reason, ...detail }));
}

export async function readBoundedBytes(res: Response, maxBytes: number): Promise<Uint8Array> {
  const declaredLen = Number(res.headers.get('content-length'));
  if (Number.isFinite(declaredLen) && declaredLen > maxBytes) {
    throw new NonRetryableError(`Upstream payload exceeds ${maxBytes} bytes`);
  }

  if (!res.body) {
    const buf = new Uint8Array(await res.arrayBuffer());
    if (buf.byteLength > maxBytes) {
      throw new NonRetryableError(`Upstream payload exceeds ${maxBytes} bytes`);
    }
    return buf;
  }

  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new NonRetryableError(`Upstream payload exceeds ${maxBytes} bytes`);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

function isRedirectResponse(res: Response): boolean {
  return res.type === 'opaqueredirect' || (res.status >= 300 && res.status < 400);
}

function isRetryableStatus(status: number): boolean {
  return status === 429 || (status >= 500 && status <= 504);
}

function parseRetryAfterMs(headerValue: string | null): number | undefined {
  if (!headerValue) return undefined;
  const trimmed = headerValue.trim();
  if (!trimmed) return undefined;
  if (/^\d+(\.\d+)?$/.test(trimmed)) {
    return Math.min(MAX_RETRY_AFTER_MS, Math.max(0, Math.round(Number(trimmed) * 1000)));
  }
  const timestamp = Date.parse(trimmed);
  if (Number.isFinite(timestamp)) {
    return Math.min(MAX_RETRY_AFTER_MS, Math.max(0, timestamp - Date.now()));
  }
  return undefined;
}

async function delayMs(ms: number): Promise<void> {
  if (ms <= 0) return;
  await new Promise((resolve) => setTimeout(resolve, ms));
}

async function retryWithBackoff<T>(
  opts: Pick<FetchRetryOptions, 'label' | 'retries' | 'retryBaseDelayMs'>,
  fn: (attempt: number, maxRetries: number) => Promise<T>,
): Promise<T> {
  const maxRetries = Math.max(0, opts.retries ?? DEFAULT_RETRIES);
  const baseMs = Math.max(0, opts.retryBaseDelayMs ?? DEFAULT_RETRY_BASE_MS);

  for (let attempt = 0; ; attempt += 1) {
    try {
      return await fn(attempt, maxRetries);
    } catch (err) {
      if (err instanceof NonRetryableError || attempt >= maxRetries) {
        throw err;
      }
      const retryAfterMs = err instanceof RetryableHttpError ? err.retryAfterMs : undefined;
      const jitter = baseMs > 0 ? Math.floor(Math.random() * Math.min(100, baseMs)) : 0;
      const computedDelay =
        retryAfterMs !== undefined
          ? retryAfterMs
          : baseMs > 0
            ? Math.min(MAX_RETRY_AFTER_MS, baseMs * 2 ** attempt + jitter)
            : 0;
      logUpstreamWarning(opts.label, err instanceof Error ? err.message : String(err), {
        attempt: attempt + 1,
        maxRetries,
        delayMs: computedDelay,
      });
      await delayMs(computedDelay);
    }
  }
}

async function fetchOnceNoRedirect(url: string, opts: FetchRetryOptions): Promise<Response> {
  const res = await fetch(url, {
    headers: opts.headers,
    redirect: 'manual',
    signal: AbortSignal.timeout(opts.timeoutMs),
  });
  if (isRedirectResponse(res)) {
    await res.body?.cancel().catch(() => {});
    throw new NonRetryableError(`${opts.label} unexpected redirect (${res.status || 'opaque'})`);
  }
  return res;
}

/**
 * Fetch an upstream URL with a timeout and bounded retries while refusing HTTP redirects.
 * Uses `redirect: 'manual'` because Cloudflare Workers rejects `redirect: 'error'`.
 */
export async function fetchNoRedirect(url: string, opts: FetchRetryOptions): Promise<Response> {
  return retryWithBackoff(opts, async (attempt, maxRetries) => {
    const res = await fetchOnceNoRedirect(url, opts);
    if (!res.ok && isRetryableStatus(res.status) && attempt < maxRetries) {
      const retryAfterMs = parseRetryAfterMs(res.headers.get('retry-after'));
      await res.body?.cancel().catch(() => {});
      throw new RetryableHttpError(`${opts.label} HTTP ${res.status}`, retryAfterMs);
    }
    return res;
  });
}

export async function fetchBoundedText(
  url: string,
  opts: FetchRetryOptions & { maxBytes: number },
): Promise<string> {
  return retryWithBackoff(opts, async () => {
    const res = await fetchOnceNoRedirect(url, opts);
    if (!res.ok) {
      const retryAfterMs = parseRetryAfterMs(res.headers.get('retry-after'));
      await res.body?.cancel().catch(() => {});
      if (isRetryableStatus(res.status)) {
        throw new RetryableHttpError(`${opts.label} HTTP ${res.status}`, retryAfterMs);
      }
      throw new NonRetryableError(`${opts.label} HTTP ${res.status}`);
    }
    return new TextDecoder().decode(await readBoundedBytes(res, opts.maxBytes));
  });
}

export async function fetchBoundedJson<T>(
  url: string,
  opts: FetchRetryOptions & { maxBytes: number },
): Promise<T> {
  return JSON.parse(await fetchBoundedText(url, opts)) as T;
}
