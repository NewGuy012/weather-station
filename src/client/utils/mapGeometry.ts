import { type GeoPermissibleObjects, geoAlbersUsa, geoArea, geoPath } from 'd3-geo';
import usAtlasStates from 'us-atlas/states-10m.json';
import { STATE_BY_FIPS, US_STATES } from '../../shared/states';
import { findStateCity } from '../../shared/topCities';
import type { GeoJsonFeature, StateMeta } from '../../shared/types';

export const MAP_WIDTH = 975;
export const MAP_HEIGHT = 610;

export const usProjection = geoAlbersUsa().scale(1280).translate([488, 305]);
export const usPathGen = geoPath(usProjection);

interface StateFeature {
  type: 'Feature';
  id?: string | number;
  properties: Record<string, unknown>;
  geometry: {
    type: 'Polygon' | 'MultiPolygon';
    coordinates: number[][][] | number[][][][];
  };
}

interface TopoStatesJson {
  transform: { scale: [number, number]; translate: [number, number] };
  arcs: number[][][];
  objects: {
    states: {
      geometries: Array<{
        id?: string;
        type: 'Polygon' | 'MultiPolygon';
        properties?: Record<string, unknown>;
        arcs: number[][] | number[][][];
      }>;
    };
  };
}

function decodeUsStateFeatures(): StateFeature[] {
  const { transform, arcs, objects } = usAtlasStates as unknown as TopoStatesJson;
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

  return objects.states.geometries
    .filter((geom) => Boolean(STATE_BY_FIPS[String(geom.id ?? '').padStart(2, '0')]))
    .map((geom) => ({
      type: 'Feature',
      id: geom.id,
      properties: geom.properties ?? {},
      geometry:
        geom.type === 'Polygon'
          ? { type: 'Polygon', coordinates: (geom.arcs as number[][]).map(decodeRing) }
          : {
              type: 'MultiPolygon',
              coordinates: (geom.arcs as number[][][]).map((poly) => poly.map(decodeRing)),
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
        : cityProj ?? [MAP_WIDTH / 2, MAP_HEIGHT / 2];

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

/** Project a named city (falling back to the state's primary city) into map SVG coordinates. */
export function projectStateCity(
  code: string,
  cityName?: string | null,
): [number, number] | null {
  const city = findStateCity(code, cityName) ?? findStateCity(code);
  if (!city) return null;
  const proj = usProjection([city.lon, city.lat]);
  return proj ? [proj[0], proj[1]] : null;
}

export function getUsClipPath(): Path2D {
  if (cachedUsClipPath) return cachedUsClipPath;
  const combined = new Path2D();
  for (const g of getUsStateGeometries()) {
    combined.addPath(new Path2D(g.pathD));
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
  return geoArea({ type: 'Polygon', coordinates: rings } as GeoPermissibleObjects);
}

/**
 * Rewind GeoJSON polygon rings from RFC 7946 CCW convention to d3-geo's
 * clockwise spherical exterior convention so polygons don't invert to 4π sr
 * and draw albersUsa's three clipExtent bounding boxes.
 */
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

function normalizeGeoGeometryForD3(geom: unknown): GeoPermissibleObjects | null {
  if (!geom || typeof geom !== 'object') return null;
  const g = geom as { type?: unknown; coordinates?: unknown; geometries?: unknown };

  if (g.type === 'Polygon') {
    const rings = rewindPolygonRingsForD3(g.coordinates);
    return rings ? ({ type: 'Polygon', coordinates: rings } as GeoPermissibleObjects) : null;
  }

  if (g.type === 'MultiPolygon') {
    if (!Array.isArray(g.coordinates)) return null;
    const polys = g.coordinates
      .map(rewindPolygonRingsForD3)
      .filter((poly): poly is LonLat[][] => poly !== null);
    return polys.length > 0
      ? ({ type: 'MultiPolygon', coordinates: polys } as GeoPermissibleObjects)
      : null;
  }

  if (g.type === 'GeometryCollection') {
    if (!Array.isArray(g.geometries)) return null;
    const geoms = g.geometries
      .map(normalizeGeoGeometryForD3)
      .filter((sub): sub is GeoPermissibleObjects => sub !== null);
    return geoms.length > 0
      ? ({ type: 'GeometryCollection', geometries: geoms } as GeoPermissibleObjects)
      : null;
  }

  return geom as GeoPermissibleObjects;
}

/** Project a GeoJSON alert feature into an SVG path string with d3-geo winding normalization. */
export function projectAlertFeaturePath(feature: GeoJsonFeature): string | null {
  const normalized = normalizeGeoGeometryForD3(feature.geometry);
  if (!normalized) return null;
  const d = usPathGen(normalized);
  return d && d.length > 0 ? d : null;
}
