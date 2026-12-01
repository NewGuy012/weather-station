import { lstat } from 'node:fs/promises';
import path from 'node:path';
import homepage from '../../index.html';
import { ASSET_SECURITY_HEADERS } from './api';
import worker from '../worker/index';

const isProd = process.env.NODE_ENV === 'production';
const rawPort = process.env.PORT !== undefined ? Number(process.env.PORT) : 3000;
const port = Number.isInteger(rawPort) && rawPort > 0 && rawPort <= 65535 ? rawPort : 3000;
const hostname = process.env.HOST || '127.0.0.1';
const distClientDir = path.resolve(process.cwd(), 'dist/client');

async function serveBuiltAsset(pathname: string, method: string): Promise<Response> {
  let decoded = '/';
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return new Response('Bad Request', { status: 400 });
  }
  if (decoded.includes('\0')) {
    return new Response('Bad Request', { status: 400 });
  }
  if (decoded.split('/').some((seg) => seg.startsWith('.') || seg === '_headers')) {
    return new Response('Not Found', { status: 404 });
  }

  const candidate = path.resolve(distClientDir, `.${decoded === '/' ? '/index.html' : decoded}`);
  if (candidate.startsWith(`${distClientDir}${path.sep}`)) {
    const info = await lstat(candidate).catch(() => null);
    if (info && !info.isSymbolicLink() && info.isFile()) {
      return new Response(method === 'HEAD' ? null : Bun.file(candidate), {
        headers: ASSET_SECURITY_HEADERS,
      });
    }
  }

  const spaEntry = path.join(distClientDir, 'index.html');
  if (await Bun.file(spaEntry).exists()) {
    return new Response(method === 'HEAD' ? null : Bun.file(spaEntry), {
      headers: ASSET_SECURITY_HEADERS,
    });
  }
  return new Response('Missing dist/client build. Run `bun run build` first.', { status: 500 });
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
      return new Response('Method Not Allowed', { status: 405, headers: { Allow: 'GET, HEAD' } });
    }
    if (isProd) {
      return serveBuiltAsset(pathname, req.method);
    }
    return new Response('Not Found', { status: 404 });
  },
  development: !isProd && {
    hmr: true,
    console: true,
  },
});

console.log(`US Weather Station (${isProd ? 'preview' : 'dev'}) running at ${server.url}`);
