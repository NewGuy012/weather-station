import { clamp } from '../../shared/units';

const DEFAULT_RETRIES = 2;
const MAX_RETRY_AFTER_MS = 2000;
let defaultRetryBaseMs = 250;

export function setRetryBaseDelayMs(ms: number): void {
  defaultRetryBaseMs = Math.max(0, ms);
}

class NonRetryableError extends Error {}

export class RateLimitError extends NonRetryableError {
  constructor(
    message: string,
    readonly retryAfterMs?: number,
  ) {
    super(message);
    this.name = 'RateLimitError';
  }
}

class RetryableHttpError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly retryAfterMs?: number,
  ) {
    super(message);
  }
}

function findInErrorChain<T>(err: unknown, match: (cur: unknown) => T | undefined): T | undefined {
  for (let cur: unknown = err, depth = 0; cur && depth < 4; depth += 1) {
    const found = match(cur);
    if (found !== undefined) return found;
    cur = cur instanceof Error ? cur.cause : null;
  }
  return undefined;
}

export function isRateLimitError(err: unknown): boolean {
  return Boolean(
    findInErrorChain(err, (cur) =>
      cur instanceof RateLimitError || (cur instanceof RetryableHttpError && cur.status === 429)
        ? true
        : undefined,
    ),
  );
}

export function isTimeoutError(err: unknown): boolean {
  return Boolean(
    findInErrorChain(err, (cur) => {
      const name =
        cur && typeof cur === 'object' && 'name' in cur
          ? (cur as { name?: unknown }).name
          : undefined;
      return name === 'TimeoutError' || name === 'AbortError' ? true : undefined;
    }),
  );
}

export function getUpstreamRetryDelayMs(err: unknown): number | undefined {
  return findInErrorChain(err, (cur) =>
    (cur instanceof RateLimitError || (cur instanceof RetryableHttpError && cur.status === 429)) &&
    cur.retryAfterMs !== undefined
      ? cur.retryAfterMs
      : undefined,
  );
}

interface FetchRetryOptions {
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
  console.warn(
    JSON.stringify({ level: 'warn', event: 'upstream_warning', label, reason, ...detail }),
  );
}

async function consumeBoundedBody(
  res: Response,
  maxBytes: number,
  onChunk: (chunk: Uint8Array) => void,
): Promise<number> {
  const declaredLen = Number(res.headers.get('content-length'));
  if (Number.isFinite(declaredLen) && declaredLen > maxBytes) {
    await res.body?.cancel().catch(() => {});
    throw new NonRetryableError(`Upstream payload exceeds ${maxBytes} bytes`);
  }

  if (!res.body) {
    const buf = new Uint8Array(await res.arrayBuffer());
    if (buf.byteLength > maxBytes) {
      throw new NonRetryableError(`Upstream payload exceeds ${maxBytes} bytes`);
    }
    if (buf.byteLength > 0) onChunk(buf);
    return buf.byteLength;
  }

  const reader = res.body.getReader();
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
      onChunk(value);
    }
  } finally {
    reader.releaseLock();
  }
  return total;
}

export async function readBoundedBytes(res: Response, maxBytes: number): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  const total = await consumeBoundedBody(res, maxBytes, (chunk) => chunks.push(chunk));
  if (chunks.length === 1) return chunks[0]!;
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

function parseDelayHeaderMs(
  headerValue: string | null,
  mode: 'retry-after' | 'reset',
  now = Date.now(),
): number | undefined {
  const trimmed = headerValue?.trim();
  if (!trimmed) return undefined;
  if (/^\d+(\.\d+)?$/.test(trimmed)) {
    const val = Number(trimmed);
    if (!Number.isFinite(val)) return undefined;
    // Values >= 1e9 are Unix epoch seconds (e.g. Open-Meteo X-RateLimit-Reset)
    const rawMs = mode === 'reset' && val >= 1_000_000_000 ? val * 1000 - now : val * 1000;
    return Math.max(0, Math.round(rawMs));
  }
  if (mode === 'retry-after') {
    const timestamp = Date.parse(trimmed);
    if (Number.isFinite(timestamp)) return Math.max(0, timestamp - now);
  }
  return undefined;
}

function parseUpstreamRetryDelayMs(res: Response, now = Date.now()): number | undefined {
  return (
    parseDelayHeaderMs(res.headers.get('retry-after'), 'retry-after', now) ??
    parseDelayHeaderMs(
      res.headers.get('x-ratelimit-reset') ?? res.headers.get('ratelimit-reset'),
      'reset',
      now,
    )
  );
}

async function delayMs(ms: number): Promise<void> {
  if (ms > 0) await new Promise((resolve) => setTimeout(resolve, ms));
}

async function retryWithBackoff<T>(
  opts: Pick<FetchRetryOptions, 'label' | 'retries' | 'retryBaseDelayMs'>,
  fn: (attempt: number, maxRetries: number) => Promise<T>,
): Promise<T> {
  const maxRetries = Math.max(0, opts.retries ?? DEFAULT_RETRIES);
  const baseMs = Math.max(0, opts.retryBaseDelayMs ?? defaultRetryBaseMs);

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

async function fetchValidatedResponse(
  url: string,
  opts: FetchRetryOptions,
  attempt: number,
  maxRetries: number,
  returnNonOk: boolean,
): Promise<Response> {
  const res = await fetch(url, {
    headers: opts.headers,
    redirect: 'manual',
    signal: AbortSignal.timeout(opts.timeoutMs),
  });
  if (isRedirectResponse(res)) {
    await res.body?.cancel().catch(() => {});
    throw new NonRetryableError(`${opts.label} unexpected redirect (${res.status || 'opaque'})`);
  }
  if (!res.ok) {
    const retryable = isRetryableStatus(res.status);
    const rawDelayMs = parseUpstreamRetryDelayMs(res);
    const longRateLimit =
      res.status === 429 && rawDelayMs !== undefined && rawDelayMs > MAX_RETRY_AFTER_MS;
    if (returnNonOk && (!retryable || longRateLimit || attempt >= maxRetries)) {
      return res;
    }
    await res.body?.cancel().catch(() => {});
    if (longRateLimit) {
      throw new RateLimitError(`${opts.label} HTTP ${res.status}`, rawDelayMs);
    }
    if (retryable) {
      throw new RetryableHttpError(
        `${opts.label} HTTP ${res.status}`,
        res.status,
        rawDelayMs !== undefined ? clamp(rawDelayMs, 0, MAX_RETRY_AFTER_MS) : undefined,
      );
    }
    throw new NonRetryableError(`${opts.label} HTTP ${res.status}`);
  }
  return res;
}

/** Fetch upstream with timeout/retries while refusing redirects (`redirect: 'manual'` for Workers compatibility). */
export async function fetchNoRedirect(url: string, opts: FetchRetryOptions): Promise<Response> {
  return retryWithBackoff(opts, (attempt, maxRetries) =>
    fetchValidatedResponse(url, opts, attempt, maxRetries, true),
  );
}

async function readBoundedText(res: Response, maxBytes: number): Promise<string> {
  const decoder = new TextDecoder();
  let text = '';
  await consumeBoundedBody(res, maxBytes, (chunk) => {
    text += decoder.decode(chunk, { stream: true });
  });
  return text + decoder.decode();
}

export async function fetchBoundedText(
  url: string,
  opts: FetchRetryOptions & { maxBytes: number },
): Promise<string> {
  return retryWithBackoff(opts, async (attempt, maxRetries) => {
    const res = await fetchValidatedResponse(url, opts, attempt, maxRetries, false);
    return readBoundedText(res, opts.maxBytes);
  });
}

export async function fetchBoundedJson<T>(
  url: string,
  opts: FetchRetryOptions & { maxBytes: number },
): Promise<T> {
  const text = await fetchBoundedText(url, opts);
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new NonRetryableError(`${opts.label} invalid JSON`);
  }
}
