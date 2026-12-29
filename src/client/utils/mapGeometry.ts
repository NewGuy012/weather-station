import { type GeoPermissibleObjects, geoAlbersUsa, geoArea, geoPath } from 'd3-geo';
import usStates from '../data/usStates.json';
import { STATE_BY_FIPS, US_STATES, findStateCity } from '../../shared/states';
import type { GeoJsonFeature, StateMeta } from '../../shared/types';

export const MAP_WIDTH = 1040;
export const MAP_HEIGHT = 610;

// Shift translate X right by +60 so western Alaska stays strictly >= 0 across SVG & all Canvas overlays
export const usProjection = geoAlbersUsa().scale(1280).translate([548, 305]);
const usPathGen = geoPath(usProjection);

export const MAP_INSETS = {
  alaska: { x: 5, y: 454, width: 267, height: 152 },
  hawaii: { x: 276, y: 517, width: 125, height: 89 },
} as const;

interface StateFeature {
  type: 'Feature';
  id?: string | number;
  properties: Record<string, unknown>;
  geometry: {
    type: 'Polygon' | 'MultiPolygon';
    coordinates: number[][][] | number[][][][];
  };
}

interface CompactUsStatesTopo {
  transform: { scale: [number, number]; translate: [number, number] };
  arcs: number[][][];
  states: Array<{
    id: string;
    t: 0 | 1;
    a: number[][] | number[][][];
  }>;
}

function decodeUsStateFeatures(): StateFeature[] {
  const { transform, arcs, states } = usStates as unknown as CompactUsStatesTopo;
  const [kx, ky] = transform.scale;
  const [dx, dy] = transform.translate;

  const decodedArcs = arcs.map((arc) => {
    let x = 0;
    let y = 0;
    return arc.map(([ax = 0, ay = 0]) => {
      x += ax;
      y += ay;
      return [x * kx + dx, y * ky + dy];
    });
  });

  const decodeRing = (arcRefs: number[]): number[][] => {
    const pts: number[][] = [];
    for (const ref of arcRefs) {
      if (pts.length) pts.pop();
      const seg = decodedArcs[ref < 0 ? ~ref : ref] ?? [];
      if (ref < 0) {
        for (let i = seg.length - 1; i >= 0; i--) pts.push(seg[i]!);
      } else {
        for (let i = 0; i < seg.length; i++) pts.push(seg[i]!);
      }
    }
    while (pts.length > 0 && pts.length < 4) pts.push(pts[0]!);
    return pts;
  };

  return states.map((geom) => ({
    type: 'Feature',
    id: geom.id,
    properties: {},
    geometry:
      geom.t === 0
        ? { type: 'Polygon', coordinates: (geom.a as number[][]).map(decodeRing) }
        : {
            type: 'MultiPolygon',
            coordinates: (geom.a as number[][][]).map((poly) => poly.map(decodeRing)),
          },
  }));
}

interface StateGeometryItem {
  meta: StateMeta;
  pathD: string;
  bounds: [[number, number], [number, number]];
  centroid: [number, number];
  cityPoint: [number, number];
  labelPoint: [number, number];
}

let cachedFeatures: StateFeature[] | null = null;
let cachedGeometries: StateGeometryItem[] | null = null;
let cachedUsClipPath: Path2D | null = null;
let cachedStatePath2DMap: Map<string, Path2D> | null = null;

export function getUsStateFeatures(): StateFeature[] {
  if (!cachedFeatures) cachedFeatures = decodeUsStateFeatures();
  return cachedFeatures;
}

const CENTROID_NUDGES: Record<string, [number, number]> = {
  MI: [14, 16],
  FL: [14, 4],
  LA: [-8, 0],
  ID: [0, 14],
  HI: [4, -2],
  AK: [0, -6],
};

function buildGeometries(): void {
  if (cachedGeometries) return;

  const items: StateGeometryItem[] = [];
  for (const geoFeature of getUsStateFeatures()) {
    const fips = String(geoFeature.id ?? '').padStart(2, '0');
    const meta = STATE_BY_FIPS[fips];
    if (!meta) continue;

    const geoObj = geoFeature as unknown as GeoPermissibleObjects;
    const pathD = usPathGen(geoObj) ?? '';
    if (!pathD) continue;

    const rawBounds = usPathGen.bounds(geoObj);
    const rawCentroid = usPathGen.centroid(geoObj);
    const cityProj = usProjection([meta.lon, meta.lat]);
    const centroid: [number, number] =
      Number.isFinite(rawCentroid[0]) && Number.isFinite(rawCentroid[1])
        ? [rawCentroid[0], rawCentroid[1]]
        : (cityProj ?? [MAP_WIDTH / 2, MAP_HEIGHT / 2]);

    const cityPoint: [number, number] = cityProj ?? centroid;
    const [nx, ny] = CENTROID_NUDGES[meta.code] ?? [0, 0];
    const baseX = centroid[0] + nx;
    const baseY = centroid[1] + ny;
    const dx = meta.labelOffset?.[0] ?? 0;
    const dy = meta.labelOffset?.[1] ?? 0;

    const bounds: [[number, number], [number, number]] =
      Number.isFinite(rawBounds[0][0]) &&
      Number.isFinite(rawBounds[0][1]) &&
      Number.isFinite(rawBounds[1][0]) &&
      Number.isFinite(rawBounds[1][1])
        ? [
            [rawBounds[0][0], rawBounds[0][1]],
            [rawBounds[1][0], rawBounds[1][1]],
          ]
        : [
            [baseX - 24, baseY - 24],
            [baseX + 24, baseY + 24],
          ];

    items.push({
      meta,
      pathD,
      bounds,
      centroid: [baseX, baseY],
      cityPoint,
      labelPoint: [baseX + dx, baseY + dy],
    });
  }

  const order = new Map(US_STATES.map((s, i) => [s.code, i]));
  items.sort((a, b) => (order.get(a.meta.code) ?? 99) - (order.get(b.meta.code) ?? 99));

  cachedGeometries = items;
}

export function getUsStateGeometries(): StateGeometryItem[] {
  buildGeometries();
  return cachedGeometries!;
}

export function projectStateCity(code: string, cityName?: string | null): [number, number] | null {
  const city = findStateCity(code, cityName) ?? findStateCity(code);
  if (!city) return null;
  const proj = usProjection([city.lon, city.lat]);
  return proj ? [proj[0], proj[1]] : null;
}

export function getStatePath2DMap(): Map<string, Path2D> {
  if (cachedStatePath2DMap) return cachedStatePath2DMap;
  const map = new Map<string, Path2D>();
  if (typeof Path2D === 'undefined') return map;
  for (const g of getUsStateGeometries()) {
    map.set(g.meta.code, new Path2D(g.pathD));
  }
  cachedStatePath2DMap = map;
  return map;
}

export function getUsClipPath(): Path2D {
  if (cachedUsClipPath) return cachedUsClipPath;
  const combined = new Path2D();
  for (const p of getStatePath2DMap().values()) {
    combined.addPath(p);
  }
  cachedUsClipPath = combined;
  return combined;
}

type LonLat = [number, number];

const HALF_SPHERE_STERADIANS = 2 * Math.PI;

function sanitizeRing(raw: unknown): LonLat[] | null {
  if (!Array.isArray(raw)) return null;
  const pts: LonLat[] = [];
  for (const pt of raw) {
    if (
      Array.isArray(pt) &&
      pt.length >= 2 &&
      typeof pt[0] === 'number' &&
      typeof pt[1] === 'number' &&
      Number.isFinite(pt[0]) &&
      Number.isFinite(pt[1])
    ) {
      pts.push([pt[0], pt[1]]);
    }
  }
  if (pts.length < 3) return null;
  const first = pts[0]!;
  const last = pts[pts.length - 1]!;
  if (first[0] !== last[0] || first[1] !== last[1]) {
    pts.push([first[0], first[1]]);
  }
  return pts.length >= 4 ? pts : null;
}

function sphericalPolygonArea(rings: LonLat[][]): number {
  return geoArea({ type: 'Polygon', coordinates: rings });
}

/** Rewind RFC 7946 CCW polygon rings to CW exterior so d3-geo doesn't invert them to 4π sr. */
function rewindPolygonRingsForD3(rawRings: unknown): LonLat[][] | null {
  if (!Array.isArray(rawRings) || rawRings.length === 0) return null;
  const rawExt = sanitizeRing(rawRings[0]);
  if (!rawExt) return null;

  const ext =
    sphericalPolygonArea([rawExt]) > HALF_SPHERE_STERADIANS ? [...rawExt].reverse() : rawExt;
  if (sphericalPolygonArea([ext]) > HALF_SPHERE_STERADIANS) return null;

  const rings: LonLat[][] = [ext];
  for (let i = 1; i < rawRings.length; i++) {
    const rawHole = sanitizeRing(rawRings[i]);
    if (!rawHole) continue;
    const isCcw = sphericalPolygonArea([rawHole]) > HALF_SPHERE_STERADIANS;
    const ccwHole = isCcw ? rawHole : [...rawHole].reverse();
    const cwHole = isCcw ? [...rawHole].reverse() : rawHole;
    // Keep ring CCW when it sits inside ext as a hole; otherwise orient CW to avoid sphere inversion
    rings.push(sphericalPolygonArea([ext, ccwHole]) <= HALF_SPHERE_STERADIANS ? ccwHole : cwHole);
  }

  return sphericalPolygonArea(rings) <= HALF_SPHERE_STERADIANS ? rings : null;
}

const MAX_GEO_DEPTH = 4;

function normalizeGeoGeometryForD3(geom: unknown, depth = 0): GeoPermissibleObjects | null {
  if (depth > MAX_GEO_DEPTH || !geom || typeof geom !== 'object') return null;
  const g = geom as { type?: unknown; coordinates?: unknown; geometries?: unknown };

  if (g.type === 'Polygon') {
    const rings = rewindPolygonRingsForD3(g.coordinates);
    return rings ? { type: 'Polygon', coordinates: rings } : null;
  }

  if (g.type === 'MultiPolygon') {
    if (!Array.isArray(g.coordinates)) return null;
    const polys = g.coordinates
      .map(rewindPolygonRingsForD3)
      .filter((poly): poly is LonLat[][] => poly !== null);
    return polys.length > 0 ? { type: 'MultiPolygon', coordinates: polys } : null;
  }

  if (g.type === 'GeometryCollection') {
    if (!Array.isArray(g.geometries)) return null;
    const geoms = g.geometries
      .map((sub) => normalizeGeoGeometryForD3(sub, depth + 1))
      .filter((sub): sub is GeoPermissibleObjects => sub !== null);
    return geoms.length > 0
      ? ({ type: 'GeometryCollection', geometries: geoms } as GeoPermissibleObjects)
      : null;
  }

  return null;
}

export function projectAlertFeaturePath(feature: GeoJsonFeature): string | null {
  const normalized = normalizeGeoGeometryForD3(feature.geometry);
  if (!normalized) return null;
  const d = usPathGen(normalized);
  return d && d.length > 0 ? d : null;
}
