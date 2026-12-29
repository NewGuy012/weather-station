import { useEffect, useRef } from 'react';
import { setBoundedLru, touchLru } from '../../shared/lru';
import { RADAR_BBOX_4326, type RadarRegion } from '../../shared/radar';
import type { RadarFrame, WeatherMode } from '../../shared/types';
import { clamp } from '../../shared/units';
import {
  MAP_HEIGHT,
  MAP_INSETS,
  MAP_WIDTH,
  getUsClipPath,
  usProjection,
} from '../utils/mapGeometry';

// Work at ~694x407 (~282k pixels) for <40ms one-time LUT build & <2ms frame reprojection
const WORK_W = Math.round((MAP_WIDTH / 975) * 650);
const WORK_H = 407;
const MAX_FRAME_CACHE = 24;

interface RadarLut {
  regions: Uint8Array; // 0 = none, 1 = conus, 2 = alaska, 3 = hawaii
  srcIndex: Int32Array;
}

let cachedLut: RadarLut | null = null;

function inBox(lon: number, lat: number, region: RadarRegion): boolean {
  const b = RADAR_BBOX_4326[region];
  return lon >= b.minLon && lon <= b.maxLon && lat >= b.minLat && lat <= b.maxLat;
}

function getRadarLut(): RadarLut {
  if (cachedLut) return cachedLut;

  const total = WORK_W * WORK_H;
  const regions = new Uint8Array(total);
  const srcIndex = new Int32Array(total);
  const scaleX = MAP_WIDTH / WORK_W;
  const scaleY = MAP_HEIGHT / WORK_H;

  for (let y = 0; y < WORK_H; y++) {
    const svgY = (y + 0.5) * scaleY;
    for (let x = 0; x < WORK_W; x++) {
      const svgX = (x + 0.5) * scaleX;
      const lonLat = usProjection.invert?.([svgX, svgY]);
      if (!lonLat) continue;

      const [lon, lat] = lonLat;
      if (!Number.isFinite(lon) || !Number.isFinite(lat)) continue;

      const ak = MAP_INSETS.alaska;
      const hi = MAP_INSETS.hawaii;
      const inAkInset = svgX >= ak.x && svgX <= ak.x + ak.width && svgY >= ak.y;
      const inHiInset = svgX >= hi.x && svgX <= hi.x + hi.width && svgY >= hi.y;

      let regionCode = 0;
      let region: RadarRegion = 'conus';
      if (!inAkInset && !inHiInset && inBox(lon, lat, 'conus')) {
        regionCode = 1;
      } else if (inAkInset && inBox(lon, lat, 'alaska')) {
        regionCode = 2;
        region = 'alaska';
      } else if (inHiInset && inBox(lon, lat, 'hawaii')) {
        regionCode = 3;
        region = 'hawaii';
      }

      if (regionCode === 0) continue;

      const box = RADAR_BBOX_4326[region];
      const u = (lon - box.minLon) / (box.maxLon - box.minLon);
      const v = (box.maxLat - lat) / (box.maxLat - box.minLat);
      const sx = clamp(Math.floor(u * box.width), 0, box.width - 1);
      const sy = clamp(Math.floor(v * box.height), 0, box.height - 1);

      const idx = y * WORK_W + x;
      regions[idx] = regionCode;
      srcIndex[idx] = sy * box.width + sx;
    }
  }

  cachedLut = { regions, srcIndex };
  return cachedLut;
}

type WorkCanvas = {
  canvas: OffscreenCanvas | HTMLCanvasElement;
  ctx: OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D | null;
};

const scratchPool: Record<RadarRegion, WorkCanvas | null> = {
  conus: null,
  alaska: null,
  hawaii: null,
};

function createWorkCanvas(w: number, h: number): WorkCanvas {
  if (typeof OffscreenCanvas !== 'undefined') {
    const canvas = new OffscreenCanvas(w, h);
    return { canvas, ctx: canvas.getContext('2d', { willReadFrequently: true }) };
  }
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  return { canvas, ctx: canvas.getContext('2d', { willReadFrequently: true }) };
}

function getScratchCanvas(region: RadarRegion, w: number, h: number): WorkCanvas {
  let entry = scratchPool[region];
  if (!entry) {
    entry = createWorkCanvas(w, h);
    scratchPool[region] = entry;
  } else if (entry.canvas.width !== w || entry.canvas.height !== h) {
    entry.canvas.width = w;
    entry.canvas.height = h;
  }
  return entry;
}

async function loadImagePixels(
  region: RadarRegion,
  url: string,
  w: number,
  h: number,
  signal?: AbortSignal,
): Promise<Uint32Array | null> {
  try {
    const res = await fetch(url, { signal });
    if (!res.ok) return null;
    const blob = await res.blob();
    const bitmap = await createImageBitmap(blob);
    try {
      const { ctx } = getScratchCanvas(region, w, h);
      if (!ctx) return null;
      ctx.clearRect(0, 0, w, h);
      ctx.drawImage(bitmap, 0, 0, w, h);
      return new Uint32Array(ctx.getImageData(0, 0, w, h).data.buffer);
    } finally {
      bitmap.close();
    }
  } catch {
    return null;
  }
}

interface DopplerRadarOverlayProps {
  visible: boolean;
  mode: WeatherMode;
  frames: RadarFrame[];
  activeFrameIndex: number;
  isPlaying?: boolean;
  opacity: number;
  fallback?: boolean;
  retryTick?: number;
  onLoadingChange?: (loading: boolean) => void;
  onUnavailableChange?: (unavailable: boolean) => void;
}

export function DopplerRadarOverlay({
  visible,
  mode,
  frames,
  activeFrameIndex,
  isPlaying = false,
  opacity,
  fallback = false,
  retryTick = 0,
  onLoadingChange,
  onUnavailableChange,
}: DopplerRadarOverlayProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const frameCacheRef = useRef<Map<string, ImageBitmap>>(new Map());
  const inFlightRef = useRef<Map<string, Promise<ImageBitmap | null>>>(new Map());
  const fetchControllerRef = useRef<AbortController | null>(null);
  const activeKeyRef = useRef<string | null>(null);
  const loadingImageRef = useRef(false);
  const hasConfirmedFrameRef = useRef(false);
  const framesRef = useRef(frames);
  framesRef.current = frames;
  const fallbackRef = useRef(fallback);
  fallbackRef.current = fallback;
  const onLoadingChangeRef = useRef(onLoadingChange);
  onLoadingChangeRef.current = onLoadingChange;
  const onUnavailableChangeRef = useRef(onUnavailableChange);
  onUnavailableChangeRef.current = onUnavailableChange;

  const framesKey = frames.map((f) => f.timestamp).join('|');

  const setImageLoading = (loading: boolean) => {
    if (loadingImageRef.current === loading) return;
    loadingImageRef.current = loading;
    onLoadingChangeRef.current?.(loading);
  };

  useEffect(() => {
    const cache = frameCacheRef.current;
    return () => {
      for (const bmp of cache.values()) bmp.close();
      cache.clear();
    };
  }, []);

  // Scope network abort lifecycle to visibility/mode/frameset changes rather than per-frame ticks
  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (canvas && ctx) {
      ctx.clearRect(0, 0, MAP_WIDTH, MAP_HEIGHT);
    }
    hasConfirmedFrameRef.current = false;
    onUnavailableChangeRef.current?.(false);

    if (!visible || framesRef.current.length === 0) {
      fetchControllerRef.current = null;
      activeKeyRef.current = null;
      if (!visible) {
        setImageLoading(false);
        // Release GPU-backed ImageBitmaps while hidden (~25 MB VRAM saved)
        for (const bmp of frameCacheRef.current.values()) bmp.close();
        frameCacheRef.current.clear();
      }
      return;
    }

    const controller = new AbortController();
    const inFlight = inFlightRef.current;
    fetchControllerRef.current = controller;

    return () => {
      controller.abort();
      if (fetchControllerRef.current === controller) {
        fetchControllerRef.current = null;
      }
      inFlight.clear();
      activeKeyRef.current = null;
      setImageLoading(false);
    };
  }, [visible, mode, framesKey, retryTick]);

  useEffect(() => {
    const currentFrames = framesRef.current;
    const controller = fetchControllerRef.current;
    if (!visible || !controller || controller.signal.aborted || currentFrames.length === 0) return;

    const lut = getRadarLut();

    const cacheBitmap = (key: string, bmp: ImageBitmap) => {
      setBoundedLru(frameCacheRef.current, key, bmp, MAX_FRAME_CACHE, (old) => old.close());
    };

    const loadRegion = (region: RadarRegion, ts: string) => {
      const { width, height } = RADAR_BBOX_4326[region];
      return loadImagePixels(
        region,
        `/api/radar/image?mode=${mode}&region=${region}&ts=${encodeURIComponent(ts)}`,
        width,
        height,
        controller.signal,
      );
    };

    const buildCompositeForFrame = (frame: RadarFrame): Promise<ImageBitmap | null> => {
      const cacheKey = `${mode}:${frame.timestamp}`;
      const existing = frameCacheRef.current.get(cacheKey);
      if (existing) return Promise.resolve(existing);
      const pending = inFlightRef.current.get(cacheKey);
      if (pending) return pending;

      const run = async (): Promise<ImageBitmap | null> => {
        const loadExtras = () =>
          Promise.all([
            frame.hasAlaska ? loadRegion('alaska', frame.timestamp) : Promise.resolve(null),
            frame.hasHawaii ? loadRegion('hawaii', frame.timestamp) : Promise.resolve(null),
          ]);

        let conusPx: Uint32Array | null;
        let akPx: Uint32Array | null;
        let hiPx: Uint32Array | null;

        // When WMS GetCapabilities failed (fallback timestamps), probe CONUS before fanning out
        if (fallbackRef.current && !hasConfirmedFrameRef.current) {
          conusPx = await loadRegion('conus', frame.timestamp);
          if (controller.signal.aborted || !conusPx) return null;
          [akPx, hiPx] = await loadExtras();
        } else {
          [conusPx, [akPx, hiPx]] = await Promise.all([
            loadRegion('conus', frame.timestamp),
            loadExtras(),
          ]);
        }
        if (controller.signal.aborted || (!conusPx && !akPx && !hiPx)) return null;

        const outImg = new ImageData(WORK_W, WORK_H);
        const dst32 = new Uint32Array(outImg.data.buffer);
        const total = WORK_W * WORK_H;

        for (let i = 0; i < total; i++) {
          const rCode = lut.regions[i];
          if (rCode === 0) continue;
          const sIdx = lut.srcIndex[i]!;
          let px = 0;
          if (rCode === 1 && conusPx) px = conusPx[sIdx] ?? 0;
          else if (rCode === 2 && akPx) px = akPx[sIdx] ?? 0;
          else if (rCode === 3 && hiPx) px = hiPx[sIdx] ?? 0;
          if (px !== 0) dst32[i] = px;
        }

        const bitmap = await createImageBitmap(outImg);
        if (controller.signal.aborted) {
          bitmap.close();
          return null;
        }
        cacheBitmap(cacheKey, bitmap);
        return bitmap;
      };

      const task = run().finally(() => {
        if (inFlightRef.current.get(cacheKey) === task) {
          inFlightRef.current.delete(cacheKey);
        }
      });

      inFlightRef.current.set(cacheKey, task);
      return task;
    };

    const drawBitmap = (bmp: ImageBitmap) => {
      const canvas = canvasRef.current;
      const ctx = canvas?.getContext('2d');
      if (!canvas || !ctx) return;

      ctx.save();
      ctx.clearRect(0, 0, MAP_WIDTH, MAP_HEIGHT);
      ctx.clip(getUsClipPath());
      ctx.imageSmoothingEnabled = true;
      ctx.drawImage(bmp, 0, 0, MAP_WIDTH, MAP_HEIGHT);
      ctx.restore();
    };

    const frame = currentFrames[activeFrameIndex] ?? currentFrames[0];
    if (!frame) return;

    const cacheKey = `${mode}:${frame.timestamp}`;
    activeKeyRef.current = cacheKey;

    const cachedBmp = frameCacheRef.current.get(cacheKey);
    if (cachedBmp) {
      touchLru(frameCacheRef.current, cacheKey, cachedBmp);
      hasConfirmedFrameRef.current = true;
      onUnavailableChangeRef.current?.(false);
      setImageLoading(false);
      drawBitmap(cachedBmp);
    } else {
      setImageLoading(true);
      void buildCompositeForFrame(frame)
        .then((bmp) => {
          if (controller.signal.aborted || activeKeyRef.current !== cacheKey) return;
          setImageLoading(false);
          if (bmp) {
            hasConfirmedFrameRef.current = true;
            onUnavailableChangeRef.current?.(false);
            drawBitmap(bmp);
          } else if (fallbackRef.current || !hasConfirmedFrameRef.current) {
            onUnavailableChangeRef.current?.(true);
          }
        })
        .catch(() => {
          if (!controller.signal.aborted && activeKeyRef.current === cacheKey) {
            setImageLoading(false);
            if (fallbackRef.current || !hasConfirmedFrameRef.current) {
              onUnavailableChangeRef.current?.(true);
            }
          }
        });
    }

    // Only look ahead 1 frame when playing and after probe confirmation
    if (
      isPlaying &&
      currentFrames.length > 1 &&
      (!fallbackRef.current || hasConfirmedFrameRef.current)
    ) {
      const nextFrame = currentFrames[(activeFrameIndex + 1) % currentFrames.length];
      if (nextFrame && !frameCacheRef.current.has(`${mode}:${nextFrame.timestamp}`)) {
        void buildCompositeForFrame(nextFrame).catch(() => {});
      }
    }
  }, [visible, mode, framesKey, activeFrameIndex, isPlaying, retryTick]);

  if (!visible) return null;

  return (
    <canvas
      ref={canvasRef}
      width={MAP_WIDTH}
      height={MAP_HEIGHT}
      aria-hidden="true"
      data-map-layer="overlay"
      style={{ opacity }}
      className="pointer-events-none absolute inset-0 h-full w-full transition-opacity duration-200"
    />
  );
}
