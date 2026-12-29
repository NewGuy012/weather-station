import { handleApiRequest, jsonError } from '../server/api';
import { type KvCacheNamespace, type WaitUntilContext, WorkerWeatherCache } from './cache';

export const SEED_ASSET_PATH = '/data/seed-historical.json';

export interface AssetsFetcher {
  fetch(input: RequestInfo | URL): Promise<Response>;
}

export interface WorkerEnv {
  WEATHER_CACHE?: KvCacheNamespace;
  ASSETS?: AssetsFetcher;
}

export default {
  async fetch(request: Request, env?: WorkerEnv, ctx?: WaitUntilContext): Promise<Response> {
    const cache = new WorkerWeatherCache(ctx, env?.WEATHER_CACHE);
    const loadSeed = env?.ASSETS
      ? async (): Promise<BodyInit | null> => {
          const res = await env.ASSETS!.fetch(
            new Request(`https://assets.local${SEED_ASSET_PATH}`),
          );
          if (!res.ok) {
            await res.body?.cancel().catch(() => {});
            return null;
          }
          return res.body;
        }
      : undefined;
    return (
      (await handleApiRequest(request, cache, { loadSeed })) ?? jsonError(404, 'Unknown endpoint')
    );
  },
};
