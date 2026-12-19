import { useEffect, useMemo, useRef } from 'react';
import type { StateWeatherSnapshot } from '../../shared/types';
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

export function WindOverlay({
  visible,
  states,
  timelineIndex,
  useTimeline,
  isDark,
}: WindOverlayProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const geometries = useMemo(() => getUsStateGeometries(), []);

  const stations = useMemo<VectorStation[]>(() => {
    return geometries
      .map((g) => {
        const snap = states[g.meta.code];
        if (!snap) return null;
        const slice = resolveStateSlice(snap, timelineIndex, useTimeline);
        const rad = (slice.windDirectionDeg * Math.PI) / 180;
        const speed = Math.max(1, slice.windSpeedMph);
        // Meteorological wind direction is FROM deg -> blow vector is (-sin, cos)
        return {
          x: g.centroid[0],
          y: g.centroid[1],
          vx: -Math.sin(rad) * speed,
          vy: Math.cos(rad) * speed,
        };
      })
      .filter((s): s is VectorStation => s !== null);
  }, [geometries, states, timelineIndex, useTimeline]);

  const stationsRef = useRef(stations);
  stationsRef.current = stations;
  const isDarkRef = useRef(isDark);
  isDarkRef.current = isDark;

  useEffect(() => {
    if (!visible) return;
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;

    const clipPath = getUsClipPath();
    const spawn = (): Particle => ({
      x: Math.random() * MAP_WIDTH,
      y: Math.random() * MAP_HEIGHT,
      age: Math.floor(Math.random() * 60),
      maxAge: 55 + Math.floor(Math.random() * 55),
    });
    const particles: Particle[] = Array.from({ length: 260 }, spawn);

    const sampleWind = (x: number, y: number): { vx: number; vy: number } => {
      const list = stationsRef.current;
      let wSum = 0;
      let vxSum = 0;
      let vySum = 0;
      for (let i = 0; i < list.length; i++) {
        const st = list[i]!;
        const dx = x - st.x;
        const dy = y - st.y;
        const w = 1 / (dx * dx + dy * dy + 220);
        wSum += w;
        vxSum += st.vx * w;
        vySum += st.vy * w;
      }
      return wSum === 0 ? { vx: 0, vy: 0 } : { vx: vxSum / wSum, vy: vySum / wSum };
    };

    ctx.clearRect(0, 0, MAP_WIDTH, MAP_HEIGHT);

    const strokeParticles = (stepScale: number, ageStep: number) => {
      ctx.save();
      ctx.clip(clipPath);
      ctx.lineWidth = 1.35;
      ctx.lineCap = 'round';
      ctx.strokeStyle = isDarkRef.current ? 'rgba(226, 232, 240, 0.55)' : 'rgba(15, 23, 42, 0.42)';

      ctx.beginPath();
      for (let i = 0; i < particles.length; i++) {
        const p = particles[i]!;
        p.age += ageStep;
        if (p.age >= p.maxAge) {
          particles[i] = spawn();
          continue;
        }
        const { vx, vy } = sampleWind(p.x, p.y);
        const nx = p.x + vx * stepScale;
        const ny = p.y + vy * stepScale;
        if (nx < 0 || nx > MAP_WIDTH || ny < 0 || ny > MAP_HEIGHT) {
          particles[i] = spawn();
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
      ctx.clearRect(0, 0, MAP_WIDTH, MAP_HEIGHT);
      for (let step = 0; step < 10; step++) {
        strokeParticles(0.45, 0);
      }
    };

    return startCanvasLoop(
      (_now, dt) => {
        const frames = dt * 60;
        // Fade trails via destination-out to keep background transparent
        ctx.save();
        ctx.globalCompositeOperation = 'destination-out';
        ctx.fillStyle = `rgba(0, 0, 0, ${1 - Math.pow(0.92, frames)})`;
        ctx.fillRect(0, 0, MAP_WIDTH, MAP_HEIGHT);
        ctx.restore();

        strokeParticles(5.72 * dt, frames);
      },
      () => ctx.clearRect(0, 0, MAP_WIDTH, MAP_HEIGHT),
      drawStaticStreamlines,
    );
  }, [visible]);

  if (!visible) return null;

  return (
    <canvas
      ref={canvasRef}
      width={MAP_WIDTH}
      height={MAP_HEIGHT}
      className="pointer-events-none absolute inset-0 h-full w-full"
    />
  );
}
