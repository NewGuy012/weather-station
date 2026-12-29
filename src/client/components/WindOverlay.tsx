import { useEffect, useMemo, useRef } from 'react';
import type { StateWeatherSnapshot } from '../../shared/types';
import { clamp } from '../../shared/units';
import { startCanvasLoop } from '../utils/canvasLoop';
import { MAP_HEIGHT, MAP_WIDTH, getUsClipPath, getUsStateGeometries } from '../utils/mapGeometry';
import { resolveStateSlice } from '../utils/scales';

interface WindOverlayProps {
  visible: boolean;
  states: Record<string, StateWeatherSnapshot>;
  timelineIndex: number;
  useTimeline: boolean;
  isDark: boolean;
}

interface VectorStation {
  x: number;
  y: number;
  vx: number;
  vy: number;
}

interface Particle {
  x: number;
  y: number;
  age: number;
  maxAge: number;
}

const CANVAS_SCALE = 2;
const GRID_COLS = 68;
const GRID_ROWS = 40;
const PARTICLE_COUNT = 260;

function buildWindFieldGrid(stations: readonly VectorStation[]): Float32Array {
  const grid = new Float32Array(GRID_COLS * GRID_ROWS * 2);
  if (stations.length === 0) return grid;
  const cellW = MAP_WIDTH / (GRID_COLS - 1);
  const cellH = MAP_HEIGHT / (GRID_ROWS - 1);
  for (let row = 0; row < GRID_ROWS; row++) {
    const y = row * cellH;
    for (let col = 0; col < GRID_COLS; col++) {
      const x = col * cellW;
      let wSum = 0;
      let vxSum = 0;
      let vySum = 0;
      for (let i = 0; i < stations.length; i++) {
        const st = stations[i]!;
        const dx = x - st.x;
        const dy = y - st.y;
        const w = 1 / (dx * dx + dy * dy + 220);
        wSum += w;
        vxSum += st.vx * w;
        vySum += st.vy * w;
      }
      const idx = (row * GRID_COLS + col) * 2;
      grid[idx] = wSum > 0 ? vxSum / wSum : 0;
      grid[idx + 1] = wSum > 0 ? vySum / wSum : 0;
    }
  }
  return grid;
}

export function WindOverlay({
  visible,
  states,
  timelineIndex,
  useTimeline,
  isDark,
}: WindOverlayProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const geometries = useMemo(() => getUsStateGeometries(), []);

  const windGrid = useMemo<Float32Array>(() => {
    const stations: VectorStation[] = [];
    for (const g of geometries) {
      const snap = states[g.meta.code];
      if (!snap) continue;
      const slice = resolveStateSlice(snap, timelineIndex, useTimeline);
      const rad = (slice.windDirectionDeg * Math.PI) / 180;
      const speed = Math.max(1, slice.windSpeedMph);
      // Meteorological wind direction is FROM deg -> blow vector is (-sin, cos)
      stations.push({
        x: g.centroid[0],
        y: g.centroid[1],
        vx: -Math.sin(rad) * speed,
        vy: Math.cos(rad) * speed,
      });
    }
    return buildWindFieldGrid(stations);
  }, [geometries, states, timelineIndex, useTimeline]);

  const spawnBoxes = useMemo(() => geometries.map((g) => g.bounds), [geometries]);

  const windGridRef = useRef(windGrid);
  windGridRef.current = windGrid;
  const isDarkRef = useRef(isDark);
  isDarkRef.current = isDark;
  const drawStaticRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    if (!visible) {
      drawStaticRef.current = null;
      return;
    }
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;

    const clipPath = getUsClipPath();
    const resetParticle = (p: Particle, randomAge = false) => {
      const box = spawnBoxes[Math.floor(Math.random() * spawnBoxes.length)];
      if (box) {
        p.x = box[0][0] + Math.random() * (box[1][0] - box[0][0]);
        p.y = box[0][1] + Math.random() * (box[1][1] - box[0][1]);
      } else {
        p.x = Math.random() * MAP_WIDTH;
        p.y = Math.random() * MAP_HEIGHT;
      }
      p.age = randomAge ? Math.floor(Math.random() * 60) : 0;
      p.maxAge = 55 + Math.floor(Math.random() * 55);
    };

    const particles: Particle[] = Array.from({ length: PARTICLE_COUNT }, () => {
      const p: Particle = { x: 0, y: 0, age: 0, maxAge: 80 };
      resetParticle(p, true);
      return p;
    });

    const sampleWind = (x: number, y: number): [number, number] => {
      const grid = windGridRef.current;
      const gx = clamp(Math.round((x / MAP_WIDTH) * (GRID_COLS - 1)), 0, GRID_COLS - 1);
      const gy = clamp(Math.round((y / MAP_HEIGHT) * (GRID_ROWS - 1)), 0, GRID_ROWS - 1);
      const idx = (gy * GRID_COLS + gx) * 2;
      return [grid[idx] ?? 0, grid[idx + 1] ?? 0];
    };

    const clearCanvas = () => {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, MAP_WIDTH * CANVAS_SCALE, MAP_HEIGHT * CANVAS_SCALE);
    };

    clearCanvas();

    const strokeParticles = (stepScale: number, ageStep: number) => {
      ctx.save();
      ctx.setTransform(CANVAS_SCALE, 0, 0, CANVAS_SCALE, 0, 0);
      ctx.clip(clipPath);
      ctx.lineWidth = 1.25;
      ctx.lineCap = 'round';
      ctx.strokeStyle = isDarkRef.current ? 'rgba(226, 232, 240, 0.55)' : 'rgba(15, 23, 42, 0.42)';

      ctx.beginPath();
      for (let i = 0; i < particles.length; i++) {
        const p = particles[i]!;
        p.age += ageStep;
        if (p.age >= p.maxAge) {
          resetParticle(p);
          continue;
        }
        const [vx, vy] = sampleWind(p.x, p.y);
        const nx = p.x + vx * stepScale;
        const ny = p.y + vy * stepScale;
        if (nx < 0 || nx > MAP_WIDTH || ny < 0 || ny > MAP_HEIGHT) {
          resetParticle(p);
          continue;
        }
        ctx.moveTo(p.x, p.y);
        ctx.lineTo(nx, ny);
        p.x = nx;
        p.y = ny;
      }
      ctx.stroke();
      ctx.restore();
    };

    const drawStaticStreamlines = () => {
      clearCanvas();
      for (let step = 0; step < 10; step++) {
        strokeParticles(0.45, 0);
      }
    };
    drawStaticRef.current = drawStaticStreamlines;

    return startCanvasLoop(
      (_now, dt) => {
        const frames = dt * 60;
        // Fade trails via destination-out to keep background transparent
        ctx.save();
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.globalCompositeOperation = 'destination-out';
        ctx.fillStyle = `rgba(0, 0, 0, ${1 - Math.pow(0.92, frames)})`;
        ctx.fillRect(0, 0, MAP_WIDTH * CANVAS_SCALE, MAP_HEIGHT * CANVAS_SCALE);
        ctx.restore();

        strokeParticles(5.72 * dt, frames);
      },
      clearCanvas,
      drawStaticStreamlines,
    );
  }, [visible, spawnBoxes]);

  useEffect(() => {
    if (!visible || !drawStaticRef.current) return;
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
      drawStaticRef.current();
    }
  }, [visible, windGrid, isDark]);

  if (!visible) return null;

  return (
    <canvas
      ref={canvasRef}
      width={MAP_WIDTH * CANVAS_SCALE}
      height={MAP_HEIGHT * CANVAS_SCALE}
      aria-hidden="true"
      data-map-layer="overlay"
      className="pointer-events-none absolute inset-0 h-full w-full"
    />
  );
}
