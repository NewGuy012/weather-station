import {
  RADAR_BBOX_4326,
  type RadarRegion,
  buildSteppedRadarFrames,
  formatRadarFrameLabel,
  formatUtcIsoSeconds,
} from '../../shared/radar';
import type { RadarFramesResponse, WeatherMode } from '../../shared/types';
import {
  RateLimitError,
  fetchBoundedText,
  fetchNoRedirect,
  logUpstreamWarning,
  readBoundedBytes,
} from './http';

const NOAA_CAPS_URL =
  'https://opengeo.ncep.noaa.gov/geoserver/conus/conus_bref_qcd/wms?service=WMS&request=GetCapabilities';
const MAX_RADAR_BYTES = 2 * 1024 * 1024;
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

export function isValidPngBytes(bytes: Uint8Array): boolean {
  if (bytes.byteLength < PNG_SIGNATURE.length || bytes.byteLength > MAX_RADAR_BYTES) {
    return false;
  }
  return PNG_SIGNATURE.every((b, idx) => bytes[idx] === b);
}

const ISO_UTC_TS_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{3})?)?Z$/;

export function parseNoaaCapabilitiesTimes(xml: string, maxFrames = 12): string[] {
  if (maxFrames <= 0) return [];
  const match = xml.match(/<Dimension[^>]*name="time"[^>]*>([\s\S]*?)<\/Dimension>/i);
  if (!match?.[1]) return [];
  const normalized: string[] = [];
  const seen = new Set<string>();
  for (const raw of match[1].split(',')) {
    const trimmed = raw.trim();
    if (!ISO_UTC_TS_RE.test(trimmed)) continue;
    const ms = Date.parse(trimmed);
    if (!Number.isFinite(ms)) continue;
    // Snap NOAA MRMS second offsets (nearestValue="1") to whole minutes for bounded cache keys
    const canonical = formatUtcIsoSeconds(Math.round(ms / 60_000) * 60_000);
    if (!seen.has(canonical)) {
      seen.add(canonical);
      normalized.push(canonical);
    }
  }

  if (normalized.length <= maxFrames) return normalized;

  const recent = normalized.slice(-Math.min(normalized.length, 30));
  if (maxFrames === 1) return [recent[recent.length - 1]!];
  const selected: string[] = [];
  const step = Math.max(1, (recent.length - 1) / (maxFrames - 1));
  for (let i = 0; i < maxFrames; i++) {
    const idx = Math.min(recent.length - 1, Math.round(i * step));
    const ts = recent[idx];
    if (ts && selected[selected.length - 1] !== ts) {
      selected.push(ts);
    }
  }
  return selected;
}

export async function fetchLiveRadarFrames(): Promise<RadarFramesResponse> {
  try {
    const xml = await fetchBoundedText(NOAA_CAPS_URL, {
      timeoutMs: 10_000,
      maxBytes: MAX_RADAR_BYTES,
      label: 'NOAA WMS',
      retries: 1,
    });
    const times = parseNoaaCapabilitiesTimes(xml, 12);
    if (times.length > 0) {
      return {
        mode: 'live',
        source: 'noaa-mrms',
        frames: times.map((ts, idx) => ({
          id: `live-${idx}-${ts}`,
          timestamp: ts,
          label: formatRadarFrameLabel(ts),
          source: 'noaa-mrms',
          hasAlaska: true,
          hasHawaii: true,
        })),
      };
    }
  } catch (err) {
    logUpstreamWarning(
      'NOAA WMS',
      err instanceof Error ? err.message : 'Capabilities unavailable; using fallback frames',
    );
  }

  const now = Math.floor(Date.now() / 300_000) * 300_000 - 300_000;
  return buildSteppedRadarFrames({
    mode: 'live',
    source: 'noaa-mrms',
    endMs: now,
    stepMs: 300_000,
    count: 12,
    idPrefix: 'live-fallback',
    hasAlaska: true,
    hasHawaii: true,
    fallback: true,
    warnings: ['radar-fallback'],
  });
}

function buildUpstreamRadarUrl(opts: {
  mode: WeatherMode;
  region: RadarRegion;
  timestamp: string;
}): string | null {
  const box = RADAR_BBOX_4326[opts.region];
  if (opts.mode === 'historical') {
    if (opts.region !== 'conus') return null;
    const params = new URLSearchParams({
      SERVICE: 'WMS',
      VERSION: '1.1.1',
      REQUEST: 'GetMap',
      LAYERS: 'nexrad-n0q-wmst',
      SRS: 'EPSG:4326',
      BBOX: `${box.minLon},${box.minLat},${box.maxLon},${box.maxLat}`,
      WIDTH: String(box.width),
      HEIGHT: String(box.height),
      FORMAT: 'image/png',
      TRANSPARENT: 'TRUE',
      TIME: opts.timestamp,
    });
    return `https://mesonet.agron.iastate.edu/cgi-bin/wms/nexrad/n0q-t.cgi?${params.toString()}`;
  }

  const layerMap: Record<RadarRegion, { workspace: string; layer: string }> = {
    conus: { workspace: 'conus', layer: 'conus_bref_qcd' },
    alaska: { workspace: 'alaska', layer: 'alaska_bref_qcd' },
    hawaii: { workspace: 'hawaii', layer: 'hawaii_bref_qcd' },
  };
  const target = layerMap[opts.region];
  // WMS 1.3.0 with EPSG:4326 uses lat-lon axis ordering
  const params = new URLSearchParams({
    service: 'WMS',
    version: '1.3.0',
    request: 'GetMap',
    layers: target.layer,
    styles: '',
    crs: 'EPSG:4326',
    bbox: `${box.minLat},${box.minLon},${box.maxLat},${box.maxLon}`,
    width: String(box.width),
    height: String(box.height),
    format: 'image/png',
    transparent: 'true',
    time: opts.timestamp,
  });
  return `https://opengeo.ncep.noaa.gov/geoserver/${target.workspace}/${target.layer}/wms?${params.toString()}`;
}

export async function fetchRadarImagePng(opts: {
  mode: WeatherMode;
  region: RadarRegion;
  timestamp: string;
}): Promise<Uint8Array | null> {
  const url = buildUpstreamRadarUrl(opts);
  if (!url) return null;

  const res = await fetchNoRedirect(url, { timeoutMs: 14_000, label: 'Radar WMS', retries: 1 });
  if (!res.ok) {
    await res.body?.cancel().catch(() => {});
    if (res.status === 429) {
      logUpstreamWarning('Radar WMS', `HTTP 429 for ${opts.mode}/${opts.region}`);
      throw new RateLimitError('Radar WMS rate limited');
    }
    if (res.status >= 500) {
      logUpstreamWarning('Radar WMS', `HTTP ${res.status} for ${opts.mode}/${opts.region}`);
      throw new Error(`Radar WMS HTTP ${res.status}`);
    }
    if (res.status !== 404) {
      logUpstreamWarning(
        'Radar WMS',
        `Unexpected HTTP ${res.status} for ${opts.mode}/${opts.region}`,
      );
    }
    return null;
  }
  const ct = (res.headers.get('content-type') ?? '').toLowerCase();
  if (!ct.includes('image/png')) {
    await res.body?.cancel().catch(() => {});
    return null;
  }

  try {
    const bytes = await readBoundedBytes(res, MAX_RADAR_BYTES);
    return isValidPngBytes(bytes) ? bytes : null;
  } catch (err) {
    logUpstreamWarning(
      'Radar WMS',
      err instanceof Error ? err.message : 'Failed reading radar PNG body',
      { mode: opts.mode, region: opts.region },
    );
    return null;
  }
}
