import { STATE_BY_CODE } from '../../shared/states';
import type { AlertsResponse, GeoJsonFeature, WeatherAlert } from '../../shared/types';
import { toNullProto } from '../../shared/units';
import { fetchBoundedJson } from './http';

const NWS_ALERTS_URL = 'https://api.weather.gov/alerts/active?status=actual';
const USER_AGENT = 'USWeatherStation/1.0 (https://github.com/weather-station)';
const MAX_NWS_BYTES = 10 * 1024 * 1024;

interface NwsFeature {
  id?: string;
  type: 'Feature';
  geometry: {
    type: string;
    coordinates: unknown;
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

function clipText(val: string, maxLen: number): string {
  return val.length > maxLen ? val.slice(0, maxLen) : val;
}

function isValidAlertGeometry(
  geom: NwsFeature['geometry'],
): geom is NonNullable<NwsFeature['geometry']> & { geometries?: unknown } {
  if (!geom || typeof geom !== 'object' || !ALLOWED_GEOM_TYPES.has(geom.type)) return false;
  if (geom.type === 'GeometryCollection') {
    const geoms = (geom as { geometries?: unknown }).geometries;
    return Array.isArray(geoms);
  }
  return Array.isArray(geom.coordinates);
}

export function parseNwsAlerts(raw: NwsResponse): AlertsResponse {
  const byState: Record<string, WeatherAlert[]> = toNullProto({});
  const polygonFeatures: GeoJsonFeature[] = [];
  const seenAlertIds = new Set<string>();
  const features = Array.isArray(raw?.features) ? raw.features : [];

  for (const feat of features) {
    const props = feat.properties;
    if (!props || !props.event) continue;

    const states = extractAlertStates(props.geocode?.UGC);
    if (states.length === 0) continue;

    const id = clipText(props.id ?? feat.id ?? `${props.event}-${props.effective ?? ''}`, 256);
    if (seenAlertIds.has(id)) continue;
    seenAlertIds.add(id);

    const event = clipText(props.event, 160);
    const alert: WeatherAlert = {
      id,
      event,
      severity: normalizeSeverity(props.severity),
      urgency: clipText(props.urgency ?? 'Unknown', 64),
      headline: clipText(props.headline ?? event, 400),
      description: clipText(props.description ?? '', 4000),
      instruction: props.instruction ? clipText(props.instruction, 2000) : null,
      effective: clipText(props.effective ?? '', 64),
      expires: clipText(props.expires ?? '', 64),
      areaDesc: clipText(props.areaDesc ?? '', 500),
      states,
    };

    for (const st of states) {
      const list = byState[st] ?? [];
      list.push(alert);
      byState[st] = list;
    }

    if (isValidAlertGeometry(feat.geometry)) {
      polygonFeatures.push({
        type: 'Feature',
        geometry: feat.geometry,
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

  const severityRank: Record<WeatherAlert['severity'], number> = {
    Extreme: 0,
    Severe: 1,
    Moderate: 2,
    Minor: 3,
    Unknown: 4,
  };

  for (const code of Object.keys(byState)) {
    byState[code]!.sort((a, b) => severityRank[a.severity] - severityRank[b.severity]);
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
    timeoutMs: 15_000,
    maxBytes: MAX_NWS_BYTES,
    headers: {
      'User-Agent': USER_AGENT,
      Accept: 'application/geo+json',
    },
    label: 'NWS API',
  });
  return parseNwsAlerts(json);
}
