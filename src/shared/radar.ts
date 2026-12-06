import type { DataWarning, RadarFrame, RadarFramesResponse, WeatherMode } from './types';
import { parseIsoMs, toNullProto } from './units';

export type RadarRegion = 'conus' | 'alaska' | 'hawaii';

export const RADAR_BBOX_4326: Record<
  RadarRegion,
  { minLon: number; minLat: number; maxLon: number; maxLat: number; width: number; height: number }
> = toNullProto({
  conus: { minLon: -126, minLat: 24, maxLon: -66, maxLat: 50, width: 900, height: 450 },
  alaska: { minLon: -172, minLat: 50, maxLon: -129, maxLat: 72, width: 420, height: 240 },
  hawaii: { minLon: -161, minLat: 18, maxLon: -154, maxLat: 23, width: 320, height: 220 },
});

export function formatUtcIsoSeconds(ms: number): string {
  return new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

export function formatRadarFrameLabel(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return (
    d.toLocaleTimeString('en-US', {
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
      timeZone: 'UTC',
    }) + ' UTC'
  );
}

export function buildSteppedRadarFrames(opts: {
  mode: WeatherMode;
  source: RadarFrame['source'];
  endMs: number;
  stepMs: number;
  count: number;
  idPrefix: string;
  hasAlaska: boolean;
  hasHawaii: boolean;
  fallback?: boolean;
  warnings?: DataWarning[];
}): RadarFramesResponse {
  const frames: RadarFrame[] = [];
  for (let i = opts.count - 1; i >= 0; i--) {
    const ts = formatUtcIsoSeconds(opts.endMs - i * opts.stepMs);
    frames.push({
      id: `${opts.idPrefix}-${ts}`,
      timestamp: ts,
      label: formatRadarFrameLabel(ts),
      source: opts.source,
      hasAlaska: opts.hasAlaska,
      hasHawaii: opts.hasHawaii,
    });
  }
  return {
    mode: opts.mode,
    source: opts.source,
    ...(opts.fallback ? { fallback: true } : {}),
    ...(opts.warnings?.length ? { warnings: opts.warnings } : {}),
    frames,
  };
}

export function buildHistoricalRadarFrames(anchorIso: string, count = 12): RadarFramesResponse {
  const parsed = parseIsoMs(anchorIso.endsWith('Z') ? anchorIso : `${anchorIso}Z`);
  const anchorMs =
    parsed === null ? Date.now() - 5 * 86_400_000 : Math.floor(parsed / 300_000) * 300_000;

  // 15-min steps spanning 3h leading up to anchor time for clear front motion
  return buildSteppedRadarFrames({
    mode: 'historical',
    source: 'iem-historical',
    endMs: anchorMs,
    stepMs: 15 * 60_000,
    count,
    idPrefix: 'hist',
    hasAlaska: false,
    hasHawaii: false,
  });
}
