import { STATE_BY_CODE } from '../../shared/states';
import type { AlertsResponse, GeoJsonFeature, WeatherAlert } from '../../shared/types';
import { compareWeatherAlerts, toNullProto } from '../../shared/units';
import { fetchBoundedJson } from './http';

const NWS_ALERTS_URL = 'https://api.weather.gov/alerts/active?status=actual';
const USER_AGENT = 'USWeatherStation/1.0 (https://github.com/weather-station)';
const MAX_NWS_BYTES = 10 * 1024 * 1024;

interface NwsFeature {
  id?: string;
  type: 'Feature';
  geometry: {
    type: string;
    coordinates?: unknown;
    geometries?: unknown;
  } | null;
  properties?: {
    id?: string;
    event?: string;
    severity?: string;
    urgency?: string;
    headline?: string | null;
    description?: string | null;
    instruction?: string | null;
    effective?: string;
    expires?: string;
    areaDesc?: string;
    geocode?: {
      UGC?: string[];
      SAME?: string[];
    };
  };
}

interface NwsResponse {
  features?: NwsFeature[];
}

function normalizeSeverity(sev: string | undefined): WeatherAlert['severity'] {
  switch (sev) {
    case 'Extreme':
    case 'Severe':
    case 'Moderate':
    case 'Minor':
      return sev;
    default:
      return 'Unknown';
  }
}

function extractAlertStates(ugcList: string[] | undefined): string[] {
  if (!Array.isArray(ugcList) || ugcList.length === 0) return [];
  const found = new Set<string>();
  for (const ugc of ugcList) {
    const prefix = String(ugc).slice(0, 2).toUpperCase();
    if (STATE_BY_CODE[prefix]) {
      found.add(prefix);
    }
  }
  return Array.from(found);
}

const ALLOWED_GEOM_TYPES = new Set(['Polygon', 'MultiPolygon', 'GeometryCollection']);
const MAX_GEO_DEPTH = 4;

function clipText(val: unknown, maxLen: number): string {
  if (typeof val !== 'string') return '';
  return val.length > maxLen ? val.slice(0, maxLen) : val;
}

function sanitizeAlertGeometry(geom: unknown, depth = 0): GeoJsonFeature['geometry'] | null {
  if (depth > MAX_GEO_DEPTH || !geom || typeof geom !== 'object') return null;
  const g = geom as { type?: unknown; coordinates?: unknown; geometries?: unknown };
  if (typeof g.type !== 'string' || !ALLOWED_GEOM_TYPES.has(g.type)) return null;
  if (g.type === 'GeometryCollection') {
    if (!Array.isArray(g.geometries)) return null;
    const geometries = g.geometries
      .map((sub) => sanitizeAlertGeometry(sub, depth + 1))
      .filter((sub): sub is GeoJsonFeature['geometry'] => sub !== null);
    return geometries.length > 0 ? { type: 'GeometryCollection', geometries } : null;
  }
  return Array.isArray(g.coordinates) ? { type: g.type, coordinates: g.coordinates } : null;
}

export function parseNwsAlerts(raw: NwsResponse): AlertsResponse {
  const byState: Record<string, WeatherAlert[]> = toNullProto({});
  const polygonFeatures: GeoJsonFeature[] = [];
  const seenAlertIds = new Set<string>();
  const features = Array.isArray(raw?.features) ? raw.features : [];

  for (const feat of features) {
    const props = feat?.properties;
    const event = clipText(props?.event, 160);
    if (!props || !event) continue;

    const states = extractAlertStates(props.geocode?.UGC);
    if (states.length === 0) continue;

    const effective = clipText(props.effective, 64);
    const id = clipText(props.id ?? feat.id ?? `${event}-${effective}`, 256);
    if (!id || seenAlertIds.has(id)) continue;
    seenAlertIds.add(id);

    const instruction = clipText(props.instruction, 2000);
    const alert: WeatherAlert = {
      id,
      event,
      severity: normalizeSeverity(props.severity),
      urgency: clipText(props.urgency, 64) || 'Unknown',
      headline: clipText(props.headline, 400) || event,
      description: clipText(props.description, 800),
      instruction: instruction || null,
      effective,
      expires: clipText(props.expires, 64),
      areaDesc: clipText(props.areaDesc, 500),
      states,
    };

    for (const st of states) {
      const list = byState[st] ?? [];
      list.push(alert);
      byState[st] = list;
    }

    const geometry = sanitizeAlertGeometry(feat.geometry);
    if (geometry) {
      polygonFeatures.push({
        type: 'Feature',
        geometry,
        properties: {
          id,
          event: alert.event,
          severity: alert.severity,
          headline: alert.headline,
          states: alert.states.join(','),
        },
      });
    }
  }

  for (const code of Object.keys(byState)) {
    byState[code]!.sort(compareWeatherAlerts);
  }

  return {
    fetchedAt: new Date().toISOString(),
    cached: false,
    totalActive: seenAlertIds.size,
    byState,
    featuresGeoJson: {
      type: 'FeatureCollection',
      features: polygonFeatures,
    },
  };
}

export async function fetchActiveNwsAlerts(): Promise<AlertsResponse> {
  const json = await fetchBoundedJson<NwsResponse>(NWS_ALERTS_URL, {
    timeoutMs: 10_000,
    retries: 1,
    maxBytes: MAX_NWS_BYTES,
    headers: {
      'User-Agent': USER_AGENT,
      Accept: 'application/geo+json',
    },
    label: 'NWS API',
  });
  return parseNwsAlerts(json);
}
