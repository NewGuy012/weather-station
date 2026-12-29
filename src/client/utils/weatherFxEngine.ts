import { clamp } from '../../shared/units';
import type { StatePhenomenon, WeatherPhenomenon } from '../../shared/weatherPhenomena';
import { getStatePath2DMap, getUsStateGeometries } from './mapGeometry';
import {
  DARK_FX_PALETTE,
  LIGHT_FX_PALETTE,
  type LightningSegment,
  drawCloudCluster,
  drawCycloneVortex,
  drawDiamondGlint,
  drawFogRibbon,
  drawHailStone,
  drawHazeWisp,
  drawHeatShimmerLine,
  drawLightningBolt,
  drawSnowflake,
  drawSplashRipple,
  drawUvCorona,
  generateLightningSegments,
  lightningFlickerAlpha,
} from './weatherCanvasPainters';

export const FX_CANVAS_SCALE = 2;

export const CLOUD_ORIGIN_PHENOMENA = new Set<WeatherPhenomenon>([
  'rain',
  'drizzle',
  'thunderstorm',
  'hail',
  'freezing-rain',
]);

const CLOUD_PHENOMENA = new Set<WeatherPhenomenon>([
  ...CLOUD_ORIGIN_PHENOMENA,
  'snow',
  'blizzard',
  'cloudy',
]);

// [min, max, base, gain] scaled by sqrt(zone area)
const PARTICLE_PROFILES: Partial<
  Record<WeatherPhenomenon, readonly [number, number, number, number]>
> = {
  thunderstorm: [4, 24, 8, 8],
  hail: [4, 24, 8, 8],
  blizzard: [4, 24, 8, 8],
  rain: [3, 20, 6, 7],
  snow: [3, 20, 6, 7],
  'freezing-rain': [3, 20, 6, 7],
  drizzle: [3, 16, 5, 5],
  cyclone: [3, 16, 5, 5],
  heat: [3, 12, 4, 4],
  frost: [3, 12, 4, 4],
  aqi: [3, 12, 4, 4],
  humidity: [3, 12, 4, 4],
};

export interface StateRegionGeom {
  code: string;
  path: Path2D | null;
  minX: number;
  minY: number;
  width: number;
  height: number;
  span: number;
  centroid: [number, number];
  anchors: [number, number][];
  cloudAnchors: [number, number][];
}

export interface FxParticle {
  x: number;
  y: number;
  life: number;
  speed: number;
  size: number;
  phase: number;
  crystal: boolean;
}

interface FxSplash {
  x: number;
  y: number;
  progress: number;
  radius: number;
}

interface FxLightning {
  cooldown: number;
  strikeElapsed: number;
  strikeDuration: number;
  segments: LightningSegment[];
}

export interface ZoneRuntime {
  phenomenon: WeatherPhenomenon | null;
  alpha: number;
  particles: FxParticle[];
  splashes: FxSplash[];
  lightning: FxLightning;
}

export interface ActiveRenderZone {
  key: string;
  clipPath: Path2D | null;
  minX: number;
  minY: number;
  width: number;
  height: number;
  span: number;
  centroid: [number, number];
  anchors: [number, number][];
  cloudAnchors: [number, number][];
  statePhenomenon: StatePhenomenon;
  dimFactor: number;
  isCityCell: boolean;
}

let cachedRegionsByCode: Record<string, StateRegionGeom> | null = null;

export function getFxRegionsMap(): Record<string, StateRegionGeom> {
  if (cachedRegionsByCode) return cachedRegionsByCode;

  const geometries = getUsStateGeometries();
  const pathMap = getStatePath2DMap();
  let probeCtx: CanvasRenderingContext2D | null = null;
  if (typeof document !== 'undefined') {
    const probeCanvas = document.createElement('canvas');
    probeCanvas.width = 1;
    probeCanvas.height = 1;
    probeCtx = probeCanvas.getContext('2d');
  }

  const regions: StateRegionGeom[] = geometries.map((g) => {
    const path = pathMap.get(g.meta.code) ?? null;
    const [[minX, minY], [maxX, maxY]] = g.bounds;
    const width = Math.max(10, maxX - minX);
    const height = Math.max(10, maxY - minY);
    const span = clamp(Math.min(width, height), 14, Number.POSITIVE_INFINITY);

    const anchors: [number, number][] = [];
    const cloudAnchors: [number, number][] = [];

    if (probeCtx && path) {
      if (probeCtx.isPointInPath(path, g.centroid[0], g.centroid[1])) {
        anchors.push([g.centroid[0], g.centroid[1]]);
      }

      // Stratified interior sampling keeps particles inside state borders
      const cols = 6;
      const rows = 5;
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          const u = (c + 0.35 + ((r * 7 + c * 3) % 5) * 0.08) / cols;
          const v = (r + 0.35 + ((c * 5 + r * 2) % 5) * 0.08) / rows;
          const px = minX + u * width;
          const py = minY + v * height;
          if (probeCtx.isPointInPath(path, px, py)) {
            anchors.push([px, py]);
            if (v <= 0.56) cloudAnchors.push([px, py]);
          }
        }
      }
    }

    if (anchors.length === 0) anchors.push([g.centroid[0], g.centroid[1]]);
    if (cloudAnchors.length === 0) {
      cloudAnchors.push(
        anchors.reduce((best, cur) => (cur[1] < best[1] ? cur : best), anchors[0]!),
      );
    }

    return {
      code: g.meta.code,
      path,
      minX,
      minY,
      width,
      height,
      span,
      centroid: g.centroid,
      anchors,
      cloudAnchors,
    };
  });

  const byCode = Object.fromEntries(regions.map((r) => [r.code, r]));
  if (typeof Path2D !== 'undefined') cachedRegionsByCode = byCode;
  return byCode;
}

function resetParticleInPlace(p: FxParticle, zone: ActiveRenderZone, randomLife: boolean): void {
  const pool = CLOUD_ORIGIN_PHENOMENA.has(zone.statePhenomenon.phenomenon)
    ? zone.cloudAnchors
    : zone.anchors;
  const anchor = pool[Math.floor(Math.random() * pool.length)] ?? zone.centroid;
  const spreadX = Math.min(24, zone.width * 0.28);
  const spreadY = Math.min(14, zone.height * 0.22);
  p.x = anchor[0] + (Math.random() - 0.5) * spreadX;
  p.y = anchor[1] + (Math.random() - 0.5) * spreadY;
  p.life = randomLife ? Math.random() : 0;
  p.speed = 0.78 + Math.random() * 0.48;
  p.size = 0.8 + Math.random() * 0.65;
  p.phase = Math.random() * Math.PI * 2;
  p.crystal = Math.random() < 0.48;
}

function createParticle(zone: ActiveRenderZone, randomLife: boolean): FxParticle {
  const p: FxParticle = { x: 0, y: 0, life: 0, speed: 1, size: 1, phase: 0, crystal: false };
  resetParticleInPlace(p, zone, randomLife);
  return p;
}

function targetParticleCount(zone: ActiveRenderZone): number {
  const { phenomenon, strength } = zone.statePhenomenon;
  if (phenomenon === 'fog') return clamp(Math.round(2 + strength * 2.2), 2, 6);
  const profile = PARTICLE_PROFILES[phenomenon];
  if (!profile) return 0;
  const [min, max, base, gain] = profile;
  const areaScale = clamp(Math.sqrt(zone.width * zone.height) / 55, 0.45, 1.6);
  return clamp(Math.round((base + strength * gain) * areaScale), min, max);
}

function initLightning(zone: ActiveRenderZone, reducedMotion: boolean): FxLightning {
  return {
    cooldown: reducedMotion ? 0 : 0.25 + Math.random() * 2.2,
    strikeElapsed: reducedMotion ? 0.06 : -1,
    strikeDuration: 0.42,
    segments: reducedMotion
      ? generateLightningSegments(
          zone.cloudAnchors[0]![0],
          zone.cloudAnchors[0]![1],
          clamp(zone.height * 0.48, 18, 48),
          4,
        )
      : [],
  };
}

function syncZoneRuntime(
  runtimeMap: Map<string, ZoneRuntime>,
  zone: ActiveRenderZone,
  reducedMotion: boolean,
): ZoneRuntime {
  let rt = runtimeMap.get(zone.key);
  const targetCount = targetParticleCount(zone);
  if (!rt) {
    rt = {
      phenomenon: zone.statePhenomenon.phenomenon,
      alpha: reducedMotion ? 1 : 0.05,
      particles: Array.from({ length: targetCount }, () => createParticle(zone, true)),
      splashes: [],
      lightning: initLightning(zone, reducedMotion),
    };
    runtimeMap.set(zone.key, rt);
    return rt;
  }
  if (rt.phenomenon !== zone.statePhenomenon.phenomenon) {
    rt.phenomenon = zone.statePhenomenon.phenomenon;
    rt.splashes = [];
    rt.lightning = initLightning(zone, reducedMotion);
  }
  while (rt.particles.length < targetCount) rt.particles.push(createParticle(zone, true));
  if (rt.particles.length > targetCount) rt.particles.length = targetCount;
  return rt;
}

interface CloudSlot {
  x: number;
  y: number;
  width: number;
}

const cloudScratch: CloudSlot[] = [
  { x: 0, y: 0, width: 0 },
  { x: 0, y: 0, width: 0 },
  { x: 0, y: 0, width: 0 },
];

function fillCloudScratch(
  zone: ActiveRenderZone,
  count: number,
  timeSec: number,
  windAngleRad: number,
  windSpeedMph: number,
  scale: number,
): number {
  const anchors = zone.cloudAnchors;
  const step = Math.max(1, Math.floor(anchors.length / count));
  const cloudW =
    (zone.isCityCell ? clamp(zone.span * 0.65, 16, 28) : clamp(zone.span * 0.48, 14, 38)) * scale;
  const driftDir = -Math.sin(windAngleRad) || 1;
  const driftRate = 0.25 + Math.min(0.4, windSpeedMph * 0.012);
  const driftRange = Math.min(12, zone.width * 0.14) * scale;
  const clamped = Math.min(count, cloudScratch.length);

  for (let i = 0; i < clamped; i++) {
    const pt = anchors[(i * step) % anchors.length]!;
    const phase = i * 2.1 + pt[0] * 0.05;
    const slot = cloudScratch[i]!;
    slot.x = pt[0] + Math.sin(timeSec * driftRate + phase) * driftRange * driftDir;
    slot.y = pt[1] + Math.cos(timeSec * 0.5 + phase) * 1.4 * scale;
    slot.width = cloudW * (i === 0 ? 1.05 : 0.88);
  }
  return clamped;
}

interface RenderEnv {
  ctx: CanvasRenderingContext2D;
  zone: ActiveRenderZone;
  rt: ZoneRuntime;
  dt: number;
  timeSec: number;
  reducedMotion: boolean;
  zoomScale: number;
  zoneFallH: number;
  windX: number;
  windY: number;
  windSpeedMph: number;
  strength: number;
  palette: typeof LIGHT_FX_PALETTE;
}

function advanceParticle(env: RenderEnv, p: FxParticle, rate: number): boolean {
  if (env.reducedMotion) return true;
  p.life += env.dt * rate * p.speed;
  if (p.life >= 1) return false;
  return true;
}

function renderPrecipitation(env: RenderEnv, isDrizzle: boolean): void {
  const {
    ctx,
    zone,
    rt,
    dt,
    reducedMotion,
    zoomScale,
    zoneFallH,
    windX,
    windSpeedMph,
    strength,
    palette,
  } = env;
  const tilt = clamp(windSpeedMph * 0.75, 3, 24) * windX;
  const fallH = isDrizzle ? zoneFallH * 0.72 : zoneFallH;
  const streakLen = (isDrizzle ? 4.5 : 8.5) * zoomScale;
  const dx = (tilt / Math.max(1, fallH)) * streakLen;

  // Batch all streaks in a single path per zone
  ctx.strokeStyle = isDrizzle ? palette.drizzleStroke : palette.rainStroke;
  ctx.lineWidth = (isDrizzle ? 0.85 : 1.25) * zoomScale;
  ctx.lineCap = 'round';
  ctx.beginPath();
  for (let i = 0; i < rt.particles.length; i++) {
    const p = rt.particles[i]!;
    if (!advanceParticle(env, p, isDrizzle ? 0.95 : 1.55)) {
      if (!isDrizzle && rt.splashes.length < 24 && Math.random() < 0.55) {
        rt.splashes.push({
          x: p.x + tilt * p.life * 0.9 * zoomScale,
          y: p.y + fallH * 0.92,
          progress: 0,
          radius: (2.2 + strength * 1.5) * zoomScale,
        });
      }
      resetParticleInPlace(p, zone, false);
      continue;
    }
    const sx = p.x + tilt * p.life * zoomScale;
    const sy = p.y + fallH * p.life;
    ctx.moveTo(sx, sy);
    ctx.lineTo(sx + dx, sy + streakLen);
  }
  ctx.stroke();

  for (let s = rt.splashes.length - 1; s >= 0; s--) {
    const sp = rt.splashes[s]!;
    if (!reducedMotion) {
      sp.progress += dt * 2.4;
      if (sp.progress >= 1) {
        rt.splashes.splice(s, 1);
        continue;
      }
    }
    drawSplashRipple(ctx, sp.x, sp.y, sp.progress, sp.radius, palette.rainSplash);
  }
}

const PHENOMENON_RENDERERS: Partial<Record<WeatherPhenomenon, (env: RenderEnv) => void>> = {
  rain: (env) => renderPrecipitation(env, false),
  thunderstorm: (env) => renderPrecipitation(env, false),
  drizzle: (env) => renderPrecipitation(env, true),
  hail(env) {
    const { ctx, zone, rt, zoomScale, zoneFallH, windX, windSpeedMph, palette } = env;
    const tilt = clamp(windSpeedMph * 0.55, 4, 18) * windX;
    const impactThreshold = 0.72;
    const streakLen = 6 * zoomScale;
    const sdx = (tilt / Math.max(1, zoneFallH)) * streakLen;

    ctx.strokeStyle = palette.rainStroke;
    ctx.lineWidth = 1.05 * zoomScale;
    ctx.lineCap = 'round';
    ctx.beginPath();
    for (let i = 0; i < rt.particles.length; i++) {
      const p = rt.particles[i]!;
      if (!advanceParticle(env, p, 1.75)) {
        resetParticleInPlace(p, zone, false);
        continue;
      }
      if (p.life < impactThreshold && i % 3 === 0) {
        const sx = p.x + tilt * p.life * zoomScale;
        const sy = p.y + zoneFallH * p.life;
        ctx.moveTo(sx, sy);
        ctx.lineTo(sx + sdx, sy + streakLen);
      }
    }
    ctx.stroke();

    for (let i = 0; i < rt.particles.length; i++) {
      const p = rt.particles[i]!;
      if (p.life < impactThreshold) {
        if (i % 3 === 0) continue;
        drawHailStone(
          ctx,
          p.x + tilt * p.life * zoomScale,
          p.y + zoneFallH * p.life,
          (1.7 + p.size * 0.75) * zoomScale,
          0,
          palette,
        );
      } else {
        const bounceU = (p.life - impactThreshold) / (1 - impactThreshold);
        const bx =
          p.x +
          tilt * impactThreshold * zoomScale +
          (windX * 4 + (p.phase > Math.PI ? 2.5 : -2.5)) * bounceU * zoomScale;
        const by =
          zoneFallH * impactThreshold + p.y - Math.sin(bounceU * Math.PI) * 5.8 * zoomScale;
        drawHailStone(ctx, bx, by, (1.6 + p.size * 0.7) * zoomScale, bounceU, palette);
      }
    }
  },
  snow(env) {
    const { ctx, zone, rt, timeSec, zoomScale, zoneFallH, windX, windSpeedMph, palette } = env;
    const fallH = zoneFallH * 0.9;
    for (let i = 0; i < rt.particles.length; i++) {
      const p = rt.particles[i]!;
      if (!advanceParticle(env, p, 0.42)) {
        resetParticleInPlace(p, zone, false);
        continue;
      }
      const sway = Math.sin(timeSec * 1.9 + p.phase) * 5.5 * zoomScale;
      drawSnowflake(
        ctx,
        p.x + sway + windX * windSpeedMph * 0.35 * p.life * zoomScale,
        p.y + fallH * p.life,
        (p.crystal ? 2.6 : 1.55) * p.size * zoomScale,
        timeSec * 0.9 + p.phase,
        p.crystal,
        palette,
      );
    }
  },
  blizzard(env) {
    const { ctx, zone, rt, zoomScale, zoneFallH, windX, windSpeedMph, palette } = env;
    const driftX = (windX || 0.8) * Math.max(24, windSpeedMph * 1.05);
    const fallH = zoneFallH * 0.68;
    const sdx = (driftX / 3) * 0.32 * zoomScale;
    const sdy = 2.8 * zoomScale;

    ctx.strokeStyle = palette.blizzardStreak;
    ctx.lineWidth = 1.4 * zoomScale;
    ctx.lineCap = 'round';
    ctx.beginPath();
    for (let i = 0; i < rt.particles.length; i++) {
      const p = rt.particles[i]!;
      if (!advanceParticle(env, p, 1.65)) {
        resetParticleInPlace(p, zone, false);
        continue;
      }
      if (!p.crystal) continue;
      const cx = p.x + driftX * p.life * zoomScale;
      const cy = p.y + fallH * p.life + Math.sin(p.life * 6 + p.phase) * 2 * zoomScale;
      ctx.moveTo(cx, cy);
      ctx.lineTo(cx + sdx, cy + sdy);
    }
    ctx.stroke();

    for (let i = 0; i < rt.particles.length; i++) {
      const p = rt.particles[i]!;
      if (p.crystal) continue;
      const cx = p.x + driftX * p.life * zoomScale;
      const cy = p.y + fallH * p.life + Math.sin(p.life * 6 + p.phase) * 2 * zoomScale;
      drawSnowflake(ctx, cx, cy, 1.8 * p.size * zoomScale, p.phase, false, palette);
    }
  },
  'freezing-rain'(env) {
    const { ctx, zone, rt, timeSec, zoomScale, zoneFallH, windX, windSpeedMph, palette } = env;
    const tilt = clamp(windSpeedMph * 0.65, 4, 20) * windX;
    const fallH = zoneFallH * 0.92;
    const streakLen = 7 * zoomScale;
    const sdx = (tilt / Math.max(1, fallH)) * streakLen;

    ctx.strokeStyle = palette.freezingStroke;
    ctx.lineWidth = 1.25 * zoomScale;
    ctx.lineCap = 'round';
    ctx.beginPath();
    for (let i = 0; i < rt.particles.length; i++) {
      const p = rt.particles[i]!;
      if (!advanceParticle(env, p, 1.35)) {
        resetParticleInPlace(p, zone, false);
        continue;
      }
      if (i % 3 === 0) continue;
      const sx = p.x + tilt * p.life * zoomScale;
      const sy = p.y + fallH * p.life;
      ctx.moveTo(sx, sy);
      ctx.lineTo(sx + sdx, sy + streakLen);
    }
    ctx.stroke();

    for (let i = 0; i < rt.particles.length; i += 3) {
      const p = rt.particles[i]!;
      const twinkle = Math.pow(Math.max(0, Math.sin(timeSec * 3.1 + p.phase)), 2.5);
      drawDiamondGlint(
        ctx,
        p.x,
        p.y + 10 * zoomScale,
        3.4 * p.size * zoomScale,
        twinkle,
        palette.iceGlint,
      );
    }
  },
  fog(env) {
    const { ctx, zone, rt, timeSec, zoomScale, palette } = env;
    for (const p of rt.particles) {
      const drift =
        Math.sin(timeSec * 0.45 + p.phase) * Math.min(14, zone.width * 0.16) * zoomScale;
      const ribW = clamp(zone.width * 0.56, 18, 54) * p.size * zoomScale;
      const ribH = clamp(zone.height * 0.14, 5.5, 11) * zoomScale;
      const alpha = 0.55 + 0.35 * Math.cos(timeSec * 0.6 + p.phase);
      drawFogRibbon(ctx, p.x + drift, p.y, ribW, ribH, alpha, palette);
    }
  },
  cyclone(env) {
    const { ctx, zone, rt, dt, timeSec, reducedMotion, zoomScale, strength, palette } = env;
    const vortexR = clamp(zone.span * 0.48, 16, 44) * zoomScale;
    ctx.strokeStyle = palette.rainStroke;
    ctx.lineWidth = 1.2 * zoomScale;
    ctx.lineCap = 'round';
    ctx.beginPath();
    for (let i = 0; i < rt.particles.length; i++) {
      const p = rt.particles[i]!;
      if (!reducedMotion) p.life = (p.life + dt * 1.45 * p.speed) % 1;
      const theta = p.phase - timeSec * (2.6 + strength) - p.life * Math.PI * 1.4;
      const r = vortexR * (0.28 + ((i % 5) / 5) * 0.68);
      const sx = zone.centroid[0] + Math.cos(theta) * r;
      const sy = zone.centroid[1] + Math.sin(theta) * r;
      ctx.moveTo(sx, sy);
      ctx.lineTo(sx + Math.sin(theta) * 5.5 * zoomScale, sy - Math.cos(theta) * 5.5 * zoomScale);
    }
    ctx.stroke();
  },
  heat(env) {
    const { ctx, zone, rt, timeSec, zoomScale, strength, palette } = env;
    for (let i = 0; i < rt.particles.length; i++) {
      const p = rt.particles[i]!;
      if (!advanceParticle(env, p, 0.55)) {
        resetParticleInPlace(p, zone, false);
        continue;
      }
      drawHeatShimmerLine(
        ctx,
        p.x,
        p.y + (8 - p.life * 16) * zoomScale,
        14 * p.size * zoomScale,
        2.2 * zoomScale,
        timeSec * 4.2 + p.phase,
        Math.sin(p.life * Math.PI) * (0.55 + strength * 0.35),
        palette,
      );
    }
  },
  frost(env) {
    const { ctx, rt, timeSec, zoomScale, strength, palette } = env;
    for (const p of rt.particles) {
      const twinkle = Math.pow(Math.max(0, Math.sin(timeSec * 2.2 + p.phase)), 2);
      drawDiamondGlint(
        ctx,
        p.x,
        p.y,
        (2.8 + p.size * 1.4) * zoomScale,
        twinkle * (0.65 + strength * 0.35),
        palette.frostGlint,
      );
    }
  },
  aqi(env) {
    renderHaze(env, env.palette.aqiFill, env.windY * 6);
  },
  humidity(env) {
    renderHaze(env, env.palette.humidityFill, -10);
  },
};

function renderHaze(env: RenderEnv, fill: string, dyBase: number): void {
  const { ctx, zone, rt, zoomScale, windX } = env;
  for (let i = 0; i < rt.particles.length; i++) {
    const p = rt.particles[i]!;
    if (!advanceParticle(env, p, 0.35)) {
      resetParticleInPlace(p, zone, false);
      continue;
    }
    drawHazeWisp(
      ctx,
      p.x + (windX || 0.6) * p.life * 18 * zoomScale,
      p.y + dyBase * p.life * zoomScale,
      (16 + p.size * 10) * zoomScale,
      (8 + p.size * 4) * zoomScale,
      Math.sin(p.life * Math.PI),
      fill,
    );
  }
}

export function renderWeatherFxFrame(
  ctx: CanvasRenderingContext2D,
  zones: readonly ActiveRenderZone[],
  runtimeMap: Map<string, ZoneRuntime>,
  params: {
    now: number;
    dt: number;
    isDark: boolean;
    mapZoom: number;
    reducedMotion: boolean;
    width: number;
    height: number;
  },
): void {
  const { now, dt, isDark, mapZoom, reducedMotion, width, height } = params;
  const palette = isDark ? DARK_FX_PALETTE : LIGHT_FX_PALETTE;
  const zoomScale = 1 / Math.sqrt(Math.max(1, mapZoom));
  const timeSec = now / 1000;

  ctx.setTransform(FX_CANVAS_SCALE, 0, 0, FX_CANVAS_SCALE, 0, 0);
  ctx.clearRect(0, 0, width, height);

  for (let zIdx = 0; zIdx < zones.length; zIdx++) {
    const zone = zones[zIdx]!;
    const rt = syncZoneRuntime(runtimeMap, zone, reducedMotion);
    rt.alpha = reducedMotion ? 1 : Math.min(1, rt.alpha + dt * 3.0);

    const zoneAlpha = rt.alpha * zone.dimFactor;
    if (zoneAlpha <= 0.02) continue;

    const { phenomenon, strength, windAngleRad, windSpeedMph } = zone.statePhenomenon;
    const windX = -Math.sin(windAngleRad);
    const windY = Math.cos(windAngleRad);
    const hasClouds = CLOUD_PHENOMENA.has(phenomenon);
    const cloudCount = hasClouds
      ? fillCloudScratch(
          zone,
          zone.isCityCell ? 1 : zone.span < 35 ? 1 : zone.span < 72 ? 2 : 3,
          timeSec,
          windAngleRad,
          windSpeedMph,
          zoomScale,
        )
      : 0;
    const zoneFallH = clamp(zone.height * 0.42, 22, 48) * zoomScale;

    ctx.save();
    if (zone.clipPath) ctx.clip(zone.clipPath);
    ctx.globalAlpha = zoneAlpha;

    let flashAlpha = 0;
    if (
      phenomenon === 'thunderstorm' ||
      phenomenon === 'hail' ||
      (phenomenon === 'cyclone' && strength > 0.7)
    ) {
      const lt = rt.lightning;
      if (!reducedMotion) {
        if (lt.strikeElapsed >= 0) {
          lt.strikeElapsed += dt;
          if (lt.strikeElapsed >= lt.strikeDuration) {
            lt.strikeElapsed = -1;
            const baseDelay =
              phenomenon === 'thunderstorm' ? 2.4 : phenomenon === 'hail' ? 3.2 : 4.2;
            lt.cooldown = baseDelay * (0.45 + Math.random() * 0.9);
          }
        } else {
          lt.cooldown -= dt;
          if (lt.cooldown <= 0) {
            const cloudPick =
              cloudCount > 0 ? cloudScratch[Math.floor(Math.random() * cloudCount)] : undefined;
            const originX = cloudPick ? cloudPick.x : zone.centroid[0];
            const originY = cloudPick ? cloudPick.y + cloudPick.width * 0.08 : zone.centroid[1];
            const boltLen = clamp(zone.height * 0.48, 16, 54) * zoomScale;
            lt.segments = generateLightningSegments(
              originX,
              originY,
              boltLen,
              windX * 8 * zoomScale,
            );
            lt.strikeElapsed = 0;
          }
        }
      }
      if (lt.strikeElapsed >= 0) {
        flashAlpha = lightningFlickerAlpha(lt.strikeElapsed / lt.strikeDuration);
        if (flashAlpha > 0.04) {
          ctx.save();
          ctx.globalAlpha *= flashAlpha * (phenomenon === 'thunderstorm' ? 0.85 : 0.6);
          ctx.fillStyle = palette.lightningSheet;
          ctx.fillRect(zone.minX - 6, zone.minY - 6, zone.width + 12, zone.height + 12);
          ctx.restore();
        }
      }
    }

    if (phenomenon === 'heat') {
      ctx.save();
      const pulse = 0.75 + 0.25 * Math.sin(timeSec * 1.8 + zone.centroid[0]);
      ctx.globalAlpha *= (0.55 + strength * 0.45) * pulse;
      ctx.fillStyle = palette.heatGlow;
      ctx.fillRect(zone.minX - 4, zone.minY - 4, zone.width + 8, zone.height + 8);
      ctx.restore();
    } else if (phenomenon === 'cyclone') {
      drawCycloneVortex(
        ctx,
        zone.centroid[0],
        zone.centroid[1],
        clamp(zone.span * 0.56, 18, 52) * zoomScale,
        timeSec,
        strength,
        palette,
      );
    } else if (phenomenon === 'uv') {
      drawUvCorona(
        ctx,
        zone.centroid[0],
        zone.centroid[1],
        clamp(zone.span * 0.34, 12, 30) * zoomScale,
        timeSec,
        strength,
        palette,
      );
    }

    const renderer = PHENOMENON_RENDERERS[phenomenon];
    if (renderer) {
      renderer({
        ctx,
        zone,
        rt,
        dt,
        timeSec,
        reducedMotion,
        zoomScale,
        zoneFallH,
        windX,
        windY,
        windSpeedMph,
        strength,
        palette,
      });
    }

    if (cloudCount > 0) {
      ctx.save();
      if (phenomenon === 'cloudy') ctx.globalAlpha *= 0.36;
      for (let i = 0; i < cloudCount; i++) {
        const cl = cloudScratch[i]!;
        drawCloudCluster(
          ctx,
          cl.x,
          cl.y,
          cl.width,
          phenomenon,
          palette,
          phenomenon === 'cloudy' ? 0 : flashAlpha,
        );
      }
      ctx.restore();
    }

    if (flashAlpha > 0.02 && rt.lightning.segments.length > 0) {
      drawLightningBolt(ctx, rt.lightning.segments, flashAlpha, zoomScale, palette, isDark);
    }

    ctx.restore();
  }
}
