import { handleApiRequest, jsonError } from '../server/api';
import { type KvCacheNamespace, type WaitUntilContext, WorkerWeatherCache } from './cache';

export interface WorkerEnv {
  WEATHER_CACHE?: KvCacheNamespace;
}

export default {
  async fetch(request: Request, env?: WorkerEnv, ctx?: WaitUntilContext): Promise<Response> {
    const cache = new WorkerWeatherCache(ctx, env?.WEATHER_CACHE);
    return (await handleApiRequest(request, cache)) ?? jsonError(404, 'Unknown endpoint');
  },
};
