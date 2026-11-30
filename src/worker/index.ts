import { handleApiRequest } from '../server/api';
import { type WaitUntilContext, WorkerWeatherCache } from './cache';

export default {
  async fetch(request: Request, _env?: unknown, ctx?: WaitUntilContext): Promise<Response> {
    const cache = new WorkerWeatherCache(ctx);
    const response = await handleApiRequest(request, cache);
    return (
      response ??
      Response.json(
        { error: 'Unknown endpoint' },
        {
          status: 404,
          headers: {
            'X-Content-Type-Options': 'nosniff',
            'Cache-Control': 'no-store',
          },
        },
      )
    );
  },
};
