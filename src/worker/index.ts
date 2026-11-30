import { handleApiRequest, jsonError } from '../server/api';
import { type WaitUntilContext, WorkerWeatherCache } from './cache';

export default {
  async fetch(request: Request, _env?: unknown, ctx?: WaitUntilContext): Promise<Response> {
    const cache = new WorkerWeatherCache(ctx);
    return (await handleApiRequest(request, cache)) ?? jsonError(404, 'Unknown endpoint');
  },
};
