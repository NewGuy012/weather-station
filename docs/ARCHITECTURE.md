# Architecture Overview

**US Weather Station** is a full-stack TypeScript weather atlas covering all 50 US states and their top 10 cities with zero API keys. It pairs a **React 19 + Tailwind CSS v4 + `d3-geo`** frontend with a **Cloudflare Workers** edge API (also run locally via **Bun**), backed by free public weather, alert, and Doppler radar feeds.

## System Overview

In production, Cloudflare serves the static client from `dist/client/` and routes `/api/*` requests to the Worker (`run_worker_first` in `wrangler.json`). Locally, `Bun.serve` (`src/server/dev.ts`) hosts the frontend with HMR and forwards `/api/*` to the same Worker entrypoint (`src/worker/index.ts`), so development and production share one API path.

```mermaid
flowchart LR
  Browser["Browser SPA (React + d3-geo)"] -->|"Static assets"| Assets["Static Client (dist/client/)"]
  Browser -->|"/api/*"| Worker["Worker API (index.ts, api.ts)"]
  Worker <--> Cache["3-Tier Cache (Memory, Edge, KV)"]
  Worker -->|"Default archive"| Seed["ASSETS (/data/seed-historical.json)"]
  Worker -->|"Weather & AQI"| OpenMeteo["Open-Meteo"]
  Worker -->|"Active alerts"| NWS["NOAA / NWS"]
  Worker -->|"Radar tiles"| Radar["NOAA MRMS & IEM NEXRAD"]
```

## Codebase Layers

| Layer      | Path          | Responsibility                                                                             |
| :--------- | :------------ | :----------------------------------------------------------------------------------------- |
| **Client** | `src/client/` | React 19 UI, Albers USA map, canvas overlays, URL/preference sync, exporters               |
| **Worker** | `src/worker/` | Cloudflare `fetch()` entrypoint and 3-tier cache adapter (Isolate, Edge, KV)               |
| **Server** | `src/server/` | Web-standard API router (`api.ts`), upstream clients (`providers/`), Bun dev/build scripts |
| **Shared** | `src/shared/` | Pure TS types, state/top-city tables, 1991–2020 climate normals, phenomena, presets, units |
| **Tests**  | `tests/`      | Bun test suites (`api`, `backend`, `client`, `exportAndSearch`)                            |

> **Runtime boundary:** Shared TypeScript flags live in `tsconfig.base.json`. `src/server/api.ts` and `src/server/providers/` target `tsconfig.worker.json` using standard Web APIs so they run identically in Cloudflare Workers and Bun. Bun-only APIs (`Bun.serve`, `Bun.build`, filesystem writes) stay isolated in `src/server/dev.ts` and `src/server/scripts/`.

## API, Caching & Resilience

To absorb public rate limits and Worker connection caps without API keys, requests flow through four cache tiers and per-key rate-limit cooldowns (with request-scoped server fetches to stay isolate-safe under Cloudflare Workers, and in-flight deduplication in the browser):

| Tier          | Location                        | Scope & Retention                                                                                                                                                                      |
| :------------ | :------------------------------ | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Browser**   | `src/client/utils/apiClient.ts` | Up to 30 in-memory entries + in-flight deduplication (`30s` timeout, generation-guarded); honors `Cache-Control` `max-age` & warning caps (immutable archives stay cached per session) |
| **L1 Memory** | `src/worker/cache.ts`           | 32 JSON entries (up to 16 MB UTF-16 estimate) and up to 16 MB of radar PNG blobs per Worker isolate (single-stringify `rawJson` shared across L1/Edge/KV)                              |
| **L2 Edge**   | `caches.default`                | Regional POP cache; keeps live weather through expiry + 24h grace (7d for historical)                                                                                                  |
| **L3 KV**     | `WEATHER_CACHE` binding         | Durable storage across cold starts for `live:states`, `live:forecast:states`, and presets                                                                                              |

### Endpoints (`src/server/api.ts`)

| Endpoint                      | Purpose                                                                                            | Cache Policy                                   |
| :---------------------------- | :------------------------------------------------------------------------------------------------- | :--------------------------------------------- |
| `GET /api/health`             | Health probe                                                                                       | `no-store`                                     |
| `GET /api/states`             | 50-state snapshot & timeline (`Now → +72h` or archive; default preset reads `seedHistorical.json`) | Live: 15m (+24h grace, KV); Archive: immutable |
| `GET /api/forecast/states`    | 50-state 5-day daily summaries for Temperature Conditions                                          | Live: 15m (+24h grace, KV)                     |
| `GET /api/state/:code`        | Hourly + daily forecast/archive (+ parallel NWS alerts merge) for one state/city                   | Live: 15m; Archive: immutable                  |
| `GET /api/state/:code/cities` | Snapshot + timeline for the top 10 cities in `:code`                                               | Live: 15m; Archive: immutable                  |
| `GET /api/alerts`             | Active US NWS alerts by state + sanitized GeoJSON polygons                                         | 5m TTL, no stale grace                         |
| `GET /api/radar/frames`       | Up to 12 recent MRMS timestamps (with 5-min stepped fallback)                                      | 3m TTL (30s on fallback)                       |
| `GET /api/radar/image`        | Proxied transparent PNG radar tiles (`conus`, `alaska`, `hawaii`); surfaces `429`/`5xx` cooldowns  | Live: 15m; Historical: immutable               |

**Key safeguards:**

- **Chunked waves:** `openMeteo.ts` fetches 50 states in chunks of 17 (max 2 concurrent per wave), includes `past_days=1` on live batches for local-day rollover accuracy, bounds detail/NWS retries (`12s`/`10s`), and backfills partial failures from cache (`partial-data` warning).
- **Graceful fallback:** On upstream failure or HTTP `429`, the router enforces bounded cooldowns, classifies rate limits (`503` + `Retry-After`) and timeouts (`504`), fast-fails optional AQ (`4s` live batch timeout, skipped on later waves after failure), and serves stale cache within the 24h grace window when available.
- **Hardened I/O & headers:** Upstream fetches refuse redirects (`redirect: 'manual'`), cap response bytes, and sanitize NWS GeoJSON depth (`MAX_GEO_DEPTH = 4`). Responses enforce strict CSP, `nosniff`, `X-Frame-Options: DENY`, and HSTS (`dist/client/_headers` emitted at build time).

## Frontend & Map Rendering

`src/client/App.tsx` coordinates application state via `useWeatherDataset` and `useRadarController`—`live` vs `historical` mode, active metric, selected state/city, Top 10 zoom mode, timeline index, and filter rules—syncing view parameters to the URL (`urlState.ts`, debounced and deferred during active playback) and preferences (`theme`, `unit`, `colormap`, `reverseColormap`, `timeZoneMode`) to `localStorage`. Secondary modals (`ExportModal`, `TempConditionsModal`, `AboutModal`) are code-split via `React.lazy` + Bun `splitting: true`, and `PrintSheet` mounts only during export preview or `beforeprint` (`flushSync`). In `live` mode, it pauses playback intervals in hidden tabs, refreshes visible tabs every 15 minutes, refreshes stale or >15m-aged tabs on visibility resume or reconnect, and retries `stale-cache` responses with backoff (`30s → 60s → 120s`).

### Map Layer Stack (`MapCanvas.tsx`)

The map renders in a pan/zoom `1040×610` `geoAlbersUsa` viewport (`useMapViewport.ts`, positive-X shifted via `translate([548, 305])` so western Alaska stays strictly `>= 0` across SVG and Canvas layers; wheel zoom, Space/drag pan, two-finger pinch-zoom, keyboard-focusable state paths and city pins) as a three-layer sandwich:

```mermaid
flowchart TB
  L1["1. Base Vector SVG — data-map-layer='base': 50 state paths, AK/HI insets & alert polygons"]
  L2["2. HTML5 Canvas Overlays — data-map-layer='overlay': Doppler radar, Weather FX & Wind"]
  L3["3. Top Vector SVG — data-map-layer='labels': State codes, metric pills, badges & city pins"]
  L1 --> L2 --> L3
```

- **Doppler Radar (`DopplerRadarOverlay.tsx`):** Builds a one-time inverse-projection lookup table to reproject equirectangular (`EPSG:4326`) radar PNGs onto Albers USA in real time, caching up to 24 `ImageBitmap` frames and closing bitmaps when hidden to free VRAM.
- **Weather FX (`WeatherEffectsOverlay.tsx` + `weatherFxEngine.ts`):** Classifies telemetry, WMO codes, and NWS alerts into 17 map phenomena (`rain`, `thunderstorm`, `blizzard`, `heat`, etc.) and renders batched, Path2D-clipped canvas effects (`prefers-reduced-motion` aware).
- **Wind Streamlines (`WindOverlay.tsx`):** Advects 260 particles over a precomputed `68×40` `Float32Array` inverse-distance-weighted wind grid.

### UI Modules

| Area                  | Primary Files                                                   | Responsibility                                                                                                                                                |
| :-------------------- | :-------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Header & Settings** | `TopBar.tsx`, `AboutModal.tsx`, `ModalShell.tsx`                | Live/Historical toggle, presets & dates (`1940-01-01` to +2d, ≤11 calendar days), state/city search, units/theme/colormaps, shared focus-trapped dialog shell |
| **Controls & Alerts** | `MetricToolbar.tsx`, `ExtremesBar.tsx`, `AlertsFeedPopover.tsx` | Metric & overlay toggles, colormap legend, national extremes bar, NWS alerts feed                                                                             |
| **State Inspector**   | `StateDrawer.tsx`, `HourlyChart.tsx`                            | Draggable state/city drawer, anomaly vs normal, hourly chart, 3-day outlook, Top 10 toggle                                                                    |
| **Timeline Dock**     | `BroadcastDock.tsx`                                             | Forecast/archive timeline playback, radar loop controls, opacity & FX showcase                                                                                |
| **Search & Export**   | `TempConditionsModal.tsx`, `ExportModal.tsx`, `PrintSheet.tsx`  | Multi-rule (`OR`/`AND`) snapshot/forecast search (`tempSearch.ts`), CSV/JSON/PNG (`1950×1330`) & Letter PDF export                                            |

## Development & Quick Reference

```bash
bun install        # Install dependencies (Bun >=1.5)
bun run dev        # Start dev server with HMR at http://127.0.0.1:3000
bun test           # Run all 4 test suites (api, backend, client, exportAndSearch)
bun check          # Typecheck client, Worker, and Bun scripts
bun run verify     # Build (including _headers), type-aware lint, tests + wrangler deploy --dry-run
bun run deploy     # Deploy static assets and Worker to Cloudflare
```

_(Other scripts in `package.json`: `build`, `typecheck`, `preview`, `seed`, and `normals`. Built-in Bun tools `bun lint` and scoped `bun fmt` via `[fmt]` in `bunfig.toml` work directly.)_

### Where to Edit

| Task                                             | Starting File(s)                                                                                                     |
| :----------------------------------------------- | :------------------------------------------------------------------------------------------------------------------- |
| Add a metric or colormap                         | `src/shared/types.ts`, `src/client/utils/scales.ts`, `src/server/providers/openMeteo.ts`                             |
| Add or modify an API route                       | `src/server/api.ts`, `src/worker/cache.ts`, `src/client/utils/apiClient.ts`                                          |
| Adjust map projection, labels, or alert geometry | `src/client/components/MapCanvas.tsx`, `src/client/utils/mapGeometry.ts`, `src/shared/states.ts`                     |
| Customize Weather FX animations                  | `src/shared/weatherPhenomena.ts`, `src/client/utils/weatherFxEngine.ts`, `src/client/utils/weatherCanvasPainters.ts` |
| Add historical presets or update date bounds     | `src/shared/presets.ts` (run `bun run seed` if changing the default preset)                                          |
| Modify search filters or export/print output     | `src/client/utils/tempSearch.ts`, `src/client/utils/forecastSearch.ts`, `src/client/utils/exporters.ts`              |
