# Architecture Overview

**US Weather Station** is a full-stack TypeScript weather atlas covering all 50 US states (and the top 10 most populated cities in each state) with zero API keys required. It pairs a **React 19 + Tailwind CSS v4 + `d3-geo`** frontend with a **Cloudflare Workers** edge API (using **Bun** for local development, client bundling, and testing) backed by free public weather, alert, and Doppler radar feeds.

---

## 1. System Topology

In production, Cloudflare serves the pre-built static client from `dist/client/` and routes `/api/*` requests directly to the Cloudflare Worker (`run_worker_first: ["/api/*"]` in `wrangler.json`). Locally, `Bun.serve` (`src/server/dev.ts`) hosts the frontend with HMR and delegates `/api/*` requests to the exact same Worker entrypoint (`src/worker/index.ts`), ensuring dev and production share one API code path.

```mermaid
flowchart LR
  subgraph Browser["Browser (React 19 SPA)"]
    UI["App State & UI Panels"]
    Map["MapCanvas (SVG + Canvas Stack)"]
    ClientCache["apiClient.ts (In-Memory LRU)"]
  end

  subgraph Edge["Cloudflare Workers / Local Bun Dev"]
    Static["Static Assets (dist/client/)"]
    Worker["Worker Entrypoint (src/worker/index.ts)"]
    Router["API Router & Coalescer (src/server/api.ts)"]
    Cache["WorkerWeatherCache (L1 Memory → L2 Edge → L3 KV)"]
    Seed["seedHistorical.json (Default Archive Snapshot)"]
  end

  subgraph Upstreams["Zero-Key Public Data Feeds"]
    OpenMeteo["Open-Meteo (Forecast, ERA5 Archive, Air Quality)"]
    NWS["NOAA / NWS API (Active Alerts & GeoJSON)"]
    RadarWMS["NOAA MRMS & IEM NEXRAD (WMS Radar PNGs)"]
  end

  UI --> ClientCache
  UI --> Map
  Browser -->|"HTML / JS / CSS"| Static
  ClientCache -->|"/api/*"| Worker
  Worker --> Router
  Router <--> Cache
  Router -->|"Default historical preset"| Seed
  Router -->|"Chunked state batches"| OpenMeteo
  Router -->|"Active US alerts"| NWS
  Router -->|"Capabilities & PNG tiles"| RadarWMS
```

---

## 2. Repository Layout

The codebase is organized into four `src/` layers plus a shared `tests/` suite, coordinated via TypeScript project references (`tsconfig.json`):

```text
weather-station/
├── index.html                  # SPA entry HTML loaded by Bun bundler & dev server
├── wrangler.json               # Cloudflare Workers config (KV binding + static assets)
├── package.json                # Scripts (dev, build, check, deploy, test, seed, normals)
├── src/
│   ├── client/                 # React SPA (compiled via tsconfig.app.json)
│   │   ├── App.tsx             # Top-level state orchestration, polling, URL sync
│   │   ├── components/         # Map, canvas overlays, toolbar, drawer, modals, print sheet
│   │   ├── data/               # Vendored 50-state TopoJSON (usStates.json)
│   │   ├── styles/             # Tailwind CSS v4 entry (app.css) & @media print rules
│   │   └── utils/              # API client cache, d3-geo projection, scales, exporters, URL state
│   ├── server/                 # API & provider logic + Bun dev/build scripts
│   │   ├── api.ts              # Worker-safe API router, caching policies, security headers
│   │   ├── providers/          # Upstream clients (openMeteo.ts, nws.ts, radar.ts, http.ts)
│   │   ├── data/               # seedHistorical.json (default 5-day 50-state baseline)
│   │   ├── dev.ts              # Bun.serve local dev/preview server (tsconfig.bun.json)
│   │   └── scripts/            # buildClient.ts, generateSeed.ts, generateNormals.ts
│   ├── worker/                 # Cloudflare Worker runtime adapter (tsconfig.worker.json)
│   │   ├── index.ts            # Worker fetch() entrypoint
│   │   └── cache.ts            # 3-tier cache adapter (Isolate LRU, Edge Cache, Workers KV)
│   └── shared/                 # Pure TypeScript modules shared by client, server, and worker
│       ├── types.ts            # Canonical API responses, weather metrics, alert & radar types
│       ├── states.ts           # 50 states metadata, regions, primary cities, label offsets
│       ├── topCities.ts        # Top 10 most populated cities per state
│       ├── climateNormals.ts   # 1991-2020 NOAA NCEI normals + diurnal anomaly model
│       ├── weatherPhenomena.ts # Classifies telemetry + alerts into 17 map phenomena
│       ├── wmoCodes.ts         # WMO weather code lookup table
│       ├── presets.ts          # Curated historical events & archive date validation (1940+)
│       ├── radar.ts            # Radar bounding boxes & stepped timestamp frame builder
│       ├── units.ts            # Unit conversion/formatting, alert sorting, stale checks
│       └── lru.ts              # Bounded Map-based LRU helper
└── tests/                      # Bun test suites (api, backend, client, exportAndSearch)
```

> **Runtime boundary note:** `src/server/api.ts` and `src/server/providers/*` are compiled under `tsconfig.worker.json` using standard Web APIs (`fetch`, `Request`, `Response`, `Headers`) so they run identically inside Cloudflare Workers and Bun. Node/Bun-specific APIs (`Bun.serve`, `Bun.build`, filesystem access) live strictly in `src/server/dev.ts` and `src/server/scripts/*`.

---

## 3. Request Lifecycle & Multi-Tier Caching

Public weather APIs enforce rate limits and Cloudflare Workers limit concurrent outbound sockets. To stay fast and resilient without API keys, requests pass through **four caching layers**, **in-flight coalescing**, and **rate-limit cooldowns**.

```mermaid
sequenceDiagram
  autonumber
  participant UI as "React Client (apiClient.ts)"
  participant L1 as "Worker Memory LRU"
  participant L2 as "Edge Cache / Workers KV"
  participant API as "Router (api.ts)"
  participant Up as "Upstream (Open-Meteo / NWS / WMS)"

  UI->>UI: "Check client LRU & dedupe inFlightRequests"
  UI->>API: "GET /api/states?mode=live"
  API->>L1: "Lookup json key (with stale grace check)"
  alt "Fresh hit in L1 / Edge / KV"
    L1-->>API: "Cached JSON"
    API-->>UI: "200 OK (cached: true, bounded Cache-Control)"
  else "Cache miss or expired"
    API->>API: "Check upstreamCooldowns & coalesce inFlight[key]"
    API->>Up: "Fetch chunked state waves (17 states/req, max 2 concurrent)"
    alt "Upstream succeeds"
      Up-->>API: "Raw payloads"
      API->>L1: "Store JSON + schedule Edge/KV write via ctx.waitUntil"
      API-->>UI: "200 OK (fresh payload)"
    else "Upstream fails or 429 rate-limited"
      Up-->>API: "Error / 429 Retry-After"
      API->>API: "Set upstreamCooldowns entry (429 cooldowns enforce on cold misses too)"
      API-->>UI: "Serve stale cache within 6h grace or 502 (Retry-After on 429 cooldown)"
    end
  end
```

### Cache Tiers & Key Policies

| Tier | Where | Scope & Retention | Purpose |
| :--- | :--- | :--- | :--- |
| **Client LRU** | `src/client/utils/apiClient.ts` | Up to 30 entries in browser memory; respects `Cache-Control` `max-age` | Instant tab/view switching and request deduplication |
| **L1 Isolate Memory** | `src/worker/cache.ts` | 32 JSON entries + up to 16 MB of radar PNG blobs per isolate | Sub-millisecond hits on warm Worker isolates |
| **L2 Cloudflare Edge** | `caches.default` | Retains live JSON through expiry + 6h stale grace; 7 days for historical | Shared regional POP cache across isolates |
| **L3 Workers KV** | `WEATHER_CACHE` binding | Durable across cold starts for `live:states`, `live:forecast:states`, and historical presets (throttled writes) | Survives isolate restarts and protects against upstream outages |

### API Endpoints (`src/server/api.ts`)

| Endpoint | Description | Primary Cache Policy |
| :--- | :--- | :--- |
| `GET /api/health` | Simple health probe | `no-store` |
| `GET /api/states?mode=live\|historical` | 50-state snapshot + timeline (`Now → +72h` or archive window). Default historical preset serves bundled `seedHistorical.json` directly. | Live: 15m TTL (+6h stale grace, KV-backed); Archive (`<= today - 5d`): immutable |
| `GET /api/forecast/states` | 50-state daily forecast summaries (`past_days=1`, `forecast_days=5`) powering Temperature Conditions (Forecast source) | 15m TTL (+6h stale grace, KV-backed) |
| `GET /api/state/:code` | Detailed hourly + daily forecast/archive (+ optional NWS alerts) for a state/city | 15m live / immutable archive |
| `GET /api/state/:code/cities` | Current snapshot + timeline for the top 10 most populated cities in `:code` | 15m live / immutable archive |
| `GET /api/alerts` | Active US NWS alerts grouped by state + sanitized GeoJSON alert polygons | 5m TTL, no stale grace |
| `GET /api/radar/frames?mode=live` | Parses NOAA MRMS WMS `GetCapabilities` into up to 12 recent radar timestamps (with 5-min stepped fallback) | 3m TTL (30s if fallback) |
| `GET /api/radar/image?mode=...&region=...&ts=...` | Proxies and caches transparent PNG radar tiles (`conus`, `alaska`, `hawaii` in live; `conus` in historical) | Live: 15m; Historical: immutable |

### Upstream Resilience & Security (`src/server/providers/`)

- **Chunked Waves (`openMeteo.ts`):** Open-Meteo queries batch all 50 states into 3 chunks of 17 locations (`STATE_BATCH_CHUNK_SIZE = 17`), executed in waves of at most 2 chunks (`STATE_BATCH_CONCURRENCY = 2`, i.e., <=4 outbound requests per wave) to respect Worker simultaneous-connection limits. Missing states in a partial failure are backfilled from the prior cached snapshot and flagged with `partial-data`.
- **Bounded HTTP & No Redirects (`http.ts`):** Upstream fetches use `redirect: 'manual'`, explicit `AbortSignal.timeout`, bounded byte streaming (`readBoundedBytes`), and exponential backoff respecting `Retry-After` / `X-RateLimit-Reset` headers.
- **Sanitized NWS Polygons (`nws.ts` & `mapGeometry.ts`):** Alert strings are clipped to safe lengths and geometries are depth-bounded (`MAX_GEO_DEPTH = 4`). On the client, RFC 7946 counter-clockwise GeoJSON rings are rewound to clockwise exterior rings so `d3-geo` does not invert polygons across the entire globe.
- **Strict Headers (`api.ts` & `buildClient.ts`):** Every API and static asset response sets `nosniff`, `X-Frame-Options: DENY`, `Cross-Origin-Resource-Policy: same-origin`, HSTS on HTTPS, and strict Content Security Policy headers (emitted into `dist/client/_headers` at build time).

---

## 4. Frontend Architecture (`src/client/`)

### Central State & Lifecycle (`src/client/App.tsx`)

`App.tsx` acts as the single state coordinator:
- **View & Filter State:** Active mode (`live` vs `historical`), metric layer (8 metrics including `temperatureAnomaly` vs 1991–2020 normals), precipitation sub-view (`rate` / `total` / `chance`), selected state/city, Top 10 city zoom mode (`detailedStateMode`), timeline scrubber index, and shared Temperature Conditions / Export filter rules.
- **URL Permalinks (`urlState.ts`) & Preferences:** View state (mode, state, metric, overlays, timeline frame) syncs bidirectionally with URL query parameters via `window.history.replaceState`. User preferences (`ws-theme`, `ws-colormap`, `ws-colormap-reverse`, `ws-timezone`) persist in `localStorage`.
- **Background Auto-Refresh:** In `live` mode, `App.tsx` refreshes visible tabs every 15 minutes, refreshes stale tabs upon browser `online` / `visibilitychange` events, and runs exponential retry backoff (`30s -> 60s -> 120s`) whenever the server returns a `stale-cache` warning.

### Map Rendering Stack (`MapCanvas.tsx` + Overlays)

The interactive US map renders inside a pan/zoom stage (`975×610` `geoAlbersUsa` projection from `d3-geo` and vendored `src/client/data/usStates.json`) as a **three-layer sandwich**:

```mermaid
flowchart TB
  Stage["Pan & Zoom Stage (975x610 Albers USA Viewport)"]

  subgraph L1["Layer 1: Base Vector SVG (Interactive)"]
    Inset["Alaska & Hawaii Inset Frames"]
    States["50 State Choropleth Paths (Click & Hover Targets)"]
    Alerts["NWS Alert Polygons (Severity Styled & Pulsing)"]
  end

  subgraph L2["Layer 2: HTML5 Canvas Overlays (Animation & Raster)"]
    Radar["DopplerRadarOverlay (650x407 LUT Reprojection from EPSG:4326 → Albers)"]
    FX["WeatherEffectsOverlay (17 Classified Phenomena via weatherCanvasPainters.ts)"]
    Wind["WindOverlay (260 IDW-Interpolated Wind Streamline Particles)"]
  end

  subgraph L3["Layer 3: Top Vector SVG (pointer-events-none Labels)"]
    Labels["State Codes, Values & Northeast Leader Pills"]
    Badges["Weather Glyphs, Precip Dots & Alert Badges"]
    Cities["Top 10 City Markers (in detailedStateMode)"]
  end

  Stage --> L1
  L1 --> L2
  L2 --> L3
```

Key visual design choices:
- **Fast Radar Reprojection (`DopplerRadarOverlay.tsx`):** NOAA MRMS and IEM NEXRAD serve equirectangular (`EPSG:4326`) PNGs. On first enable, the overlay precomputes a `650×407` inverse-projection lookup table (`getRadarLut`) mapping Albers pixels to `(region, srcIndex)`, allowing subsequent radar frames to reproject onto CONUS, Alaska, and Hawaii via direct pixel lookup into per-frame `ImageData` buffers (`createImageBitmap`) and cache up to 24 `ImageBitmap` frames.
- **Procedural Weather FX (`weatherPhenomena.ts` + `WeatherEffectsOverlay.tsx`):** Telemetry, WMO weather codes, and active NWS alerts are classified into 17 phenomena (`rain`, `thunderstorm`, `blizzard`, `hail`, `cyclone`, `fog`, `heat`, `frost`, `aqi`, etc.). Each phenomenon drives clipped particle/cloud/lightning painters in `weatherCanvasPainters.ts` inside a visibility-aware `requestAnimationFrame` loop (`canvasLoop.ts`, respecting `prefers-reduced-motion`).
- **Wind Streamlines (`WindOverlay.tsx`):** Advects 260 particles across state centroids using inverse-distance weighting (IDW) of each state's wind speed and direction.

### UI Shell & Major Workflows

- **`TopBar.tsx`:** Mode toggle (`Live` / `Historical`), preset & custom date picker (back to `1940-01-01`), state quick-search, **Temperature Conditions** trigger, **Export** trigger, **About** modal, and **Settings** (theme, `°F`/`°C`, local/UTC, 7 colormaps + reverse).
- **`MetricToolbar.tsx` & `AlertsFeedPopover.tsx`:** Floating left rail for metric selection, colormap legend, overlay toggles (Radar, Wind, Weather FX, Alert Polygons, Temperature Conditions Map Filter), the `"All 50"` primary-cities sampling note, and active NWS alert feed.
- **`ExtremesBar.tsx` & `MapTempConditionsBar.tsx`:** Top summary pills highlighting national/filtered extremes (hottest, coldest, wettest, windiest) and the slim active Temperature Conditions map filter pill bar.
- **`StateDrawer.tsx`:** Draggable slide-over inspector showing current telemetry, `Temp vs Normal` anomaly, precipitation summary, city switcher, Top 10 cities toggle (`D`), SVG `HourlyChart.tsx`, 3-day outlook, NWS alert details, and `DrawerWeatherBackdrop.tsx`.
- **`BroadcastDock.tsx`:** Bottom timeline scrubber (`Now → +72h` live forecast or historical playback with `1x`/`2x`/`4x` speed) plus Doppler radar loop playback, opacity slider, and Weather FX showcase mode.
- **`TempConditionsModal.tsx` (`tempConditions.ts`, `forecastSearch.ts`):** Unified **Temperature Conditions** modal querying all 50 states across **Snapshot** and **Forecast** (`Today` through `+3d` High/Low/Average) with `OR`/`AND` condition rules (`TempFilterPanel.tsx`), example presets, sortable results table, **Export**, and **View in Map**.
- **`ExportModal.tsx` & `PrintSheet.tsx` (`exporters.ts`):** Exports **All 50 States**, **Select States**, **Temperature Conditions** (Snapshot or Forecast), or **Selected State** as **CSV**, **JSON**, high-res **PNG** (`1950×1330` composite of Layer 1 SVG + all `<canvas>` overlays + Layer 3 SVG with full Alaska inset bleed), or portrait Letter **PDF** via `@media print` (`src/client/styles/print.css`).

---

## 5. Build, Testing & Onboarding Guide

### Common Commands

```bash
bun install                      # Install dependencies (Bun >=1.4)
bun run dev                      # Start Bun dev server with HMR at http://127.0.0.1:3000
bun test                         # Run all 4 test suites (unit, Worker cache, API, UI/export)
bun run typecheck                # Typecheck client, Worker, and Bun tooling (tsc -b)
bun run build                    # Typecheck + bundle client & generate dist/client/_headers
bun run preview                  # Serve the production dist/client build locally via Bun
bun run check                    # Full build + wrangler deploy --dry-run
bun run deploy                   # Deploy static assets + Worker to Cloudflare Workers
bun run seed                     # Regenerate src/server/data/seedHistorical.json
bun run normals                  # Regenerate src/shared/climateNormals.json from NOAA NCEI
```

### Test Suite (`tests/`)

| File | Coverage |
| :--- | :--- |
| `tests/api.test.ts` | API routing, HTTP methods, security/CSP headers, HSTS, L1/Edge/KV caching, coalescing, stale fallback & rate-limit cooldowns |
| `tests/backend.test.ts` | Open-Meteo batch assembly, NWS alert parsing & GeoJSON sanitization, radar capabilities/PNG validation, climate normals, units |
| `tests/client.test.ts` | SSR smoke renders (`App`, `MapCanvas`, `StateDrawer`, etc.), URL state round-trips, `apiClient` TTL/dedupe, map viewport & geometry math |
| `tests/exportAndSearch.test.ts` | Temperature Conditions (Snapshot & Forecast) evaluator, filtered map/bar, CSV/JSON/filtered dataset builders, `ExportModal` & `PrintSheet` |

### Quick "Where Do I Edit?" Cheat Sheet

| Goal | Starting File(s) |
| :--- | :--- |
| Add a new weather metric or colormap | `src/shared/types.ts`, `src/client/utils/scales.ts`, `src/server/providers/openMeteo.ts` |
| Add or change an API endpoint | `src/server/api.ts`, `src/worker/cache.ts`, `src/client/utils/apiClient.ts` |
| Adjust map projection, labels, or alert polygons | `src/client/components/MapCanvas.tsx`, `src/client/utils/mapGeometry.ts`, `src/shared/states.ts` |
| Customize Weather FX animations or classification | `src/shared/weatherPhenomena.ts`, `src/client/utils/weatherCanvasPainters.ts`, `src/client/components/WeatherEffectsOverlay.tsx` |
| Add historical presets or update archive rules | `src/shared/presets.ts` (and `bun run seed` if changing the default baseline) |
| Update URL share parameters | `src/client/utils/urlState.ts`, `src/client/App.tsx` |
| Modify Temperature Conditions or Export/Print outputs | `src/client/components/TempConditionsModal.tsx`, `src/client/utils/forecastSearch.ts`, `src/client/utils/exporters.ts`, `src/client/components/PrintSheet.tsx` |
