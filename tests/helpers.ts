import { expect } from 'bun:test';

export function requestUrl(input: RequestInfo | URL): string {
  return typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
}

export async function expectRejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (err) {
    return err;
  }
  expect.unreachable('Expected promise to reject');
}

export async function withMutedConsole<T>(
  fn: () => Promise<T>,
  includeError = true,
): Promise<T> {
  const origWarn = console.warn;
  const origError = console.error;
  console.warn = () => {};
  if (includeError) console.error = () => {};
  try {
    return await fn();
  } finally {
    console.warn = origWarn;
    console.error = origError;
  }
}

export async function withMockFetch<T>(
  mock: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>,
  fn: () => Promise<T>,
): Promise<T> {
  const origFetch = globalThis.fetch;
  globalThis.fetch = mock as unknown as typeof fetch;
  try {
    return await fn();
  } finally {
    globalThis.fetch = origFetch;
  }
}
