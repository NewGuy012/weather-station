import { lstat } from 'node:fs/promises';
import path from 'node:path';
import homepage from '../../index.html';
import { ASSET_SECURITY_HEADERS, BASE_SECURITY_HEADERS } from './api';
import worker from '../worker/index';

const isProd = process.env.NODE_ENV === 'production';
const rawPort = process.env.PORT !== undefined ? Number(process.env.PORT) : 3000;
const port = Number.isInteger(rawPort) && rawPort > 0 && rawPort <= 65535 ? rawPort : 3000;
const hostname = process.env.HOST || '127.0.0.1';
const distClientDir = path.resolve(process.cwd(), 'dist/client');

function textResponse(status: number, body: string, extraHeaders?: HeadersInit): Response {
  return new Response(body, {
    status,
    headers: { ...BASE_SECURITY_HEADERS, ...extraHeaders },
  });
}

function fileAssetResponse(file: ReturnType<typeof Bun.file>, method: string): Response {
  return new Response(method === 'HEAD' ? null : file, {
    headers: {
      ...ASSET_SECURITY_HEADERS,
      ...(method === 'HEAD'
        ? { 'Content-Type': file.type, 'Content-Length': String(file.size) }
        : {}),
    },
  });
}

async function serveBuiltAsset(pathname: string, method: string): Promise<Response> {
  let decoded = '/';
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return textResponse(400, 'Bad Request');
  }
  if (decoded.includes('\0') || decoded.includes('\\')) {
    return textResponse(400, 'Bad Request');
  }
  if (decoded.split('/').some((seg) => seg.startsWith('.') || seg === '_headers')) {
    return textResponse(404, 'Not Found');
  }

  const candidate = path.resolve(distClientDir, `.${decoded === '/' ? '/index.html' : decoded}`);
  if (candidate.startsWith(`${distClientDir}${path.sep}`)) {
    const info = await lstat(candidate).catch(() => null);
    if (info && !info.isSymbolicLink() && info.isFile()) {
      return fileAssetResponse(Bun.file(candidate), method);
    }
  }

  const spaEntry = path.join(distClientDir, 'index.html');
  const spaFile = Bun.file(spaEntry);
  if (await spaFile.exists()) {
    return fileAssetResponse(spaFile, method);
  }
  return textResponse(500, 'Missing dist/client build. Run `bun run build` first.');
}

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
      return worker.fetch(req);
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
