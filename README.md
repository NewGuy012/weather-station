<div align="center">

# US Weather Station

Interactive 50-state US weather atlas with live forecasts, archives back to 1940, animated Doppler radar, and printable briefings — zero API keys required.

**Try it live:** **[https://weather-station.juyoung-m-yoo.workers.dev/](https://weather-station.juyoung-m-yoo.workers.dev/)**

<p align="center">
  <a href="https://bun.sh/"><img src="https://img.shields.io/badge/Bun-%3E%3D1.5-FBF0DF?logo=bun&logoColor=white" alt="Bun >=1.5" /></a>
  <a href="https://www.typescriptlang.org/"><img src="https://img.shields.io/badge/TypeScript-3178C6?logo=typescript&logoColor=white" alt="TypeScript" /></a>
  <a href="https://react.dev/"><img src="https://img.shields.io/badge/React-%3E%3D19.1-61DAFB?logo=react&logoColor=white" alt="React >=19.1" /></a>
  <a href="https://d3js.org/d3-geo"><img src="https://img.shields.io/badge/d3--geo-%3E%3D3.1-F9A03C?logo=d3&logoColor=white" alt="d3-geo >=3.1" /></a>
  <a href="https://tailwindcss.com/"><img src="https://img.shields.io/badge/Tailwind_CSS-%3E%3D4.1-06B6D4?logo=tailwindcss&logoColor=white" alt="Tailwind CSS >=4.1" /></a>
  <a href="https://workers.cloudflare.com/"><img src="https://img.shields.io/badge/Cloudflare_Workers-Edge-F38020?logo=cloudflareworkers&logoColor=white" alt="Cloudflare Workers Edge" /></a>
</p>

[![US Weather Station — 50-State Weather Map with Live Weather FX (Dark Mode)](docs/screenshot.png)](https://weather-station.juyoung-m-yoo.workers.dev/)

</div>

## Features

- 🗺️ **50-State Weather Layers** — Map temperature, feels-like, **Temp vs Normal**, precipitation (rate, total, chance), wind, humidity, AQI, and UV.
- 📅 **Live & Historical Modes** — View live observations, active NWS alerts, and a 72h forecast sweep, or explore historical archives back to 1940.
- 📡 **Radar, Wind & Weather FX** — Overlay animated Doppler radar, wind flow lines, and procedural weather effects with timeline playback.
- 📍 **State & City Drilldown** — Click any state for hourly charts and daily forecasts, or toggle **Top 10** to view its 10 largest cities.
- 🌡️ **Temperature Conditions** — Filter all 50 states with `OR`/`AND` rules across current snapshots or multi-day forecast highs, lows, and averages.
- 📤 **Exports & Customization** — Export PDF briefings, map PNGs, CSV, or JSON, and switch units (`°F`/`°C`), light/dark themes, and colormaps.

<details>
<summary>Keyboard shortcuts</summary>

| Key                                           | Action                                   |
| :-------------------------------------------- | :--------------------------------------- |
| `/` or `⌘K` / `Ctrl+K`                        | Search states and cities                 |
| `P`                                           | Toggle Precipitation / Temperature layer |
| `D`                                           | Toggle Top 10 Cities view                |
| `A`                                           | Toggle Weather FX                        |
| `C` / `Shift+C`                               | Cycle colormap / reverse color scale     |
| `+` / `-` / `0`                               | Zoom in / zoom out / reset map           |
| Drag, middle-drag, or `Space` + move / arrows | Pan map                                  |

</details>

[![Detailed State Mode — California Top 10 Populated Cities with Weather FX (Dark Mode)](docs/screenshot-detailed.png)](https://weather-station.juyoung-m-yoo.workers.dev/)

## Quickstart

Requires [Bun](https://bun.sh/) (`>=1.5`):

```bash
bun install
bun run dev        # Local dev server with HMR (http://127.0.0.1:3000)
```

<details>
<summary>Other commands (test, check, lint, fmt, build, deploy)</summary>

```bash
bun test                         # Run unit, Worker, and API tests
bun check                        # Typecheck client, server, and Worker
bun lint                         # Lint JS/TS (add --type-aware for type-aware rules)
bun fmt --check                  # Check formatting (drop --check to format)
bun run verify                   # Build, lint, test, and dry-run Cloudflare deploy
bun run build && bun run deploy  # Build and deploy to Cloudflare Workers
bun run preview                  # Preview the production bundle locally
bun run seed                     # Regenerate default historical snapshot
bun run normals                  # Regenerate 1991–2020 NOAA NCEI normals
```

</details>

## Tech & Data Sources

| Area                | Built With                                                                                           |
| :------------------ | :--------------------------------------------------------------------------------------------------- |
| **Frontend**        | React 19, TypeScript, Tailwind CSS v4, `d3-geo` + vendored US Census TopoJSON                        |
| **Edge & Tooling**  | Cloudflare Workers, Edge Cache + Workers KV, Bun (dev server, bundler, tests)                        |
| **Weather & Radar** | Open-Meteo (Forecast, ERA5, Air Quality), NOAA/NWS Alerts, NOAA NCEI Normals, NOAA MRMS & IEM NEXRAD |

## Project Structure

```text
src/
├── client/   # React UI, interactive map, radar/wind/FX overlays, export views
├── worker/   # Cloudflare Worker entrypoint & 3-tier cache adapter
├── server/   # API router, Open-Meteo/NWS/radar providers, Bun dev/build scripts
└── shared/   # Types, state/city tables, climate normals, radar, presets, units
tests/        # Unit, Worker, and API test suites
```

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for system topology, caching tiers, API routes, and map rendering.
