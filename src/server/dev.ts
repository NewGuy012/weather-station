import { lstat } from 'node:fs/promises';
import path from 'node:path';
import homepage from '../../index.html';
import { API_SECURITY_HEADERS, ASSET_SECURITY_HEADERS } from './api';
import worker, { SEED_ASSET_PATH, type WorkerEnv } from '../worker/index';

const isProd = process.env.NODE_ENV === 'production';
const rawPort = process.env.PORT !== undefined ? Number(process.env.PORT) : 3000;
const port = Number.isInteger(rawPort) && rawPort > 0 && rawPort <= 65535 ? rawPort : 3000;
const hostname = process.env.HOST || '127.0.0.1';
const distClientDir = path.resolve(process.cwd(), 'dist/client');

function textResponse(status: number, body: string, extraHeaders?: HeadersInit): Response {
  return new Response(body, {
    status,
    headers: { ...API_SECURITY_HEADERS, ...extraHeaders },
  });
}

function assetCacheControl(relPath: string): string {
  if (relPath === '/index.html') return 'no-store, max-age=0';
  if (relPath === SEED_ASSET_PATH) return 'public, max-age=86400';
  if (relPath.startsWith('/chunk-') || relPath.startsWith('/favicon-')) {
    return 'public, max-age=31536000, immutable';
  }
  return 'no-cache';
}

function fileAssetResponse(
  file: ReturnType<typeof Bun.file>,
  relPath: string,
  method: string,
): Response {
  return new Response(method === 'HEAD' ? null : file, {
    headers: {
      ...ASSET_SECURITY_HEADERS,
      'Cache-Control': assetCacheControl(relPath),
      ...(method === 'HEAD'
        ? { 'Content-Type': file.type, 'Content-Length': String(file.size) }
        : {}),
    },
  });
}

export async function serveBuiltAsset(pathname: string, method: string): Promise<Response> {
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return textResponse(400, 'Bad Request');
  }
  if (decoded.includes('\0') || decoded.includes('\\')) {
    return textResponse(400, 'Bad Request');
  }
  if (decoded.split('/').some((seg) => seg.startsWith('.') || seg.toLowerCase() === '_headers')) {
    return textResponse(404, 'Not Found');
  }

  const relPath = decoded === '/' ? '/index.html' : decoded;
  const candidate = path.resolve(distClientDir, `.${relPath}`);
  if (candidate.startsWith(`${distClientDir}${path.sep}`)) {
    const info = await lstat(candidate).catch(() => null);
    if (info && !info.isSymbolicLink() && info.isFile()) {
      return fileAssetResponse(Bun.file(candidate), relPath, method);
    }
  }

  if (relPath === '/index.html') {
    return textResponse(500, 'Missing dist/client build. Run `bun run build` first.');
  }
  return textResponse(404, 'Not Found');
}

if (import.meta.main) {
  const seedFilePath = path.resolve(process.cwd(), 'src/server/data/seedHistorical.json');
  const devEnv: WorkerEnv = {
    ASSETS: {
      async fetch(input) {
        const { pathname } = new URL(input instanceof Request ? input.url : String(input));
        if (pathname !== SEED_ASSET_PATH) return new Response(null, { status: 404 });
        const file = Bun.file(seedFilePath);
        if (!(await file.exists())) return new Response(null, { status: 404 });
        return new Response(file, {
          headers: { 'Content-Type': 'application/json; charset=utf-8' },
        });
      },
    },
  };

  const server = Bun.serve({
    hostname,
    port,
    idleTimeout: 35,
    routes: isProd
      ? undefined
      : {
          '/': homepage,
        },
    async fetch(req) {
      const { pathname } = new URL(req.url);
      if (pathname.startsWith('/api/')) {
        return worker.fetch(req, devEnv);
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        return textResponse(405, 'Method Not Allowed', { Allow: 'GET, HEAD' });
      }
      if (isProd) {
        return serveBuiltAsset(pathname, req.method);
      }
      return textResponse(404, 'Not Found');
    },
    development: !isProd && {
      hmr: true,
      console: true,
    },
  });

  console.log(`US Weather Station (${isProd ? 'preview' : 'dev'}) running at ${server.url}`);
}
