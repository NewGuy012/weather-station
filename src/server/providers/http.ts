export async function readBoundedBytes(res: Response, maxBytes: number): Promise<Uint8Array> {
  const declaredLen = Number(res.headers.get('content-length'));
  if (Number.isFinite(declaredLen) && declaredLen > maxBytes) {
    throw new Error(`Upstream payload exceeds ${maxBytes} bytes`);
  }

  if (!res.body) {
    const buf = new Uint8Array(await res.arrayBuffer());
    if (buf.byteLength > maxBytes) {
      throw new Error(`Upstream payload exceeds ${maxBytes} bytes`);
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
        throw new Error(`Upstream payload exceeds ${maxBytes} bytes`);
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

/**
 * Fetch an upstream URL with a timeout while refusing HTTP redirects.
 * Uses `redirect: 'manual'` because Cloudflare Workers rejects `redirect: 'error'`.
 */
export async function fetchNoRedirect(
  url: string,
  opts: { timeoutMs: number; headers?: HeadersInit; label: string },
): Promise<Response> {
  const res = await fetch(url, {
    headers: opts.headers,
    redirect: 'manual',
    signal: AbortSignal.timeout(opts.timeoutMs),
  });
  if (isRedirectResponse(res)) {
    await res.body?.cancel().catch(() => {});
    throw new Error(`${opts.label} unexpected redirect (${res.status || 'opaque'})`);
  }
  return res;
}

export async function fetchBoundedText(
  url: string,
  opts: { timeoutMs: number; maxBytes: number; headers?: HeadersInit; label: string },
): Promise<string> {
  const res = await fetchNoRedirect(url, opts);
  if (!res.ok) {
    await res.body?.cancel().catch(() => {});
    throw new Error(`${opts.label} HTTP ${res.status}`);
  }
  return new TextDecoder().decode(await readBoundedBytes(res, opts.maxBytes));
}

export async function fetchBoundedJson<T>(
  url: string,
  opts: { timeoutMs: number; maxBytes: number; headers?: HeadersInit; label: string },
): Promise<T> {
  return JSON.parse(await fetchBoundedText(url, opts)) as T;
}
