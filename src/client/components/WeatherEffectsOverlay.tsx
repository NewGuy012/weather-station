import { useEffect, useMemo, useRef } from 'react';
import type {
  MetricLayer,
  StateCitiesWeatherResponse,
  StateWeatherSnapshot,
  WeatherAlert,
} from '../../shared/types';
import { clamp } from '../../shared/units';
import {
  type StatePhenomenon,
  buildCityShowcasePhenomena,
  classifySnapshotPhenomenon,
  classifyStatesPhenomena,
  hasActiveMapFx,
} from '../../shared/weatherPhenomena';
import { startCanvasLoop } from '../utils/canvasLoop';
import { MAP_HEIGHT, MAP_WIDTH, usProjection } from '../utils/mapGeometry';
import { resolveStateSlice } from '../utils/scales';
import {
  type ActiveRenderZone,
  FX_CANVAS_SCALE,
  type ZoneRuntime,
  getFxRegionsMap,
  renderWeatherFxFrame,
} from '../utils/weatherFxEngine';

const EMPTY_ALERTS: Record<string, WeatherAlert[]> = {};

interface WeatherEffectsOverlayProps {
  visible: boolean;
  states: Record<string, StateWeatherSnapshot>;
  metric: MetricLayer;
  timelineIndex: number;
  useTimeline: boolean;
  isDark: boolean;
  showcase: boolean;
  statePhenomena?: Record<string, StatePhenomenon>;
  alertsByState?: Record<string, WeatherAlert[]>;
  detailedStateMode?: boolean;
  selectedCode?: string | null;
  stateCitiesWeather?: StateCitiesWeatherResponse | null;
  zoom?: number;
  zoomRef?: { current: number };
}

export function WeatherEffectsOverlay({
  visible,
  states,
  metric,
  timelineIndex,
  useTimeline,
  isDark,
  showcase,
  statePhenomena,
  alertsByState = EMPTY_ALERTS,
  detailedStateMode = false,
  selectedCode = null,
  stateCitiesWeather = null,
  zoom = 1,
  zoomRef,
}: WeatherEffectsOverlayProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  const activeZones = useMemo<ActiveRenderZone[]>(() => {
    if (!visible) return [];
    const regionsByCode = getFxRegionsMap();
    const zones: ActiveRenderZone[] = [];
    const resolvedStates =
      statePhenomena ??
      classifyStatesPhenomena(states, timelineIndex, useTimeline, alertsByState, metric, showcase);

    for (const [code, region] of Object.entries(regionsByCode)) {
      const snap = states[code];
      if (!snap) continue;

      const isSelected = Boolean(detailedStateMode && selectedCode === code);
      const dimFactor = detailedStateMode && selectedCode && !isSelected ? 0.2 : 1;

      if (isSelected && stateCitiesWeather && stateCitiesWeather.code === code) {
        const cityShowcase = showcase
          ? buildCityShowcasePhenomena(stateCitiesWeather.cities)
          : null;
        // Scale city effect cells proportionally to the selected state's size
        const cellRadius = clamp(Math.min(region.width, region.height) * 0.22, 12, 28);
        for (const city of stateCitiesWeather.cities) {
          const proj = usProjection([city.lon, city.lat]);
          if (!proj) continue;

          const slice = resolveStateSlice(city, timelineIndex, useTimeline);
          const statePhenom = cityShowcase
            ? cityShowcase[city.name]!
            : classifySnapshotPhenomenon(slice, city.current, alertsByState[code], metric);

          if (!hasActiveMapFx(statePhenom.phenomenon, metric)) continue;

          const [cx, cy] = proj;
          const off = cellRadius * 0.3;
          zones.push({
            key: `city:${code}:${city.name}`,
            clipPath: region.path,
            minX: cx - cellRadius,
            minY: cy - cellRadius,
            width: cellRadius * 2,
            height: cellRadius * 2,
            span: cellRadius * 1.4,
            centroid: [cx, cy],
            anchors: [
              [cx, cy],
              [cx - off, cy + off * 0.5],
              [cx + off, cy + off * 0.6],
            ],
            cloudAnchors: [
              [cx, cy - off],
              [cx - off * 0.9, cy - off * 0.75],
              [cx + off * 0.9, cy - off * 0.75],
            ],
            statePhenomenon: statePhenom,
            dimFactor: 1,
            isCityCell: true,
          });
        }
        continue;
      }

      const statePhenom = resolvedStates[code];
      if (!statePhenom || !hasActiveMapFx(statePhenom.phenomenon, metric)) continue;

      zones.push({
        key: `state:${code}`,
        clipPath: region.path,
        minX: region.minX,
        minY: region.minY,
        width: region.width,
        height: region.height,
        span: region.span,
        centroid: region.centroid,
        anchors: region.anchors,
        cloudAnchors: region.cloudAnchors,
        statePhenomenon: statePhenom,
        dimFactor,
        isCityCell: false,
      });
    }

    return zones;
  }, [
    visible,
    states,
    statePhenomena,
    metric,
    timelineIndex,
    useTimeline,
    showcase,
    alertsByState,
    detailedStateMode,
    selectedCode,
    stateCitiesWeather,
  ]);

  const configRef = useRef({ activeZones, isDark, zoom, zoomRef });
  configRef.current = { activeZones, isDark, zoom, zoomRef };

  const runtimeMapRef = useRef<Map<string, ZoneRuntime>>(new Map());
  const drawStaticRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    if (!visible) return;
    const activeKeys = new Set(activeZones.map((z) => z.key));
    for (const key of runtimeMapRef.current.keys()) {
      if (!activeKeys.has(key)) runtimeMapRef.current.delete(key);
    }
  }, [visible, activeZones]);

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    const clearOverlay = () => {
      if (!ctx) return;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, MAP_WIDTH * FX_CANVAS_SCALE, MAP_HEIGHT * FX_CANVAS_SCALE);
    };
    if (!visible || !canvas || !ctx) {
      runtimeMapRef.current.clear();
      drawStaticRef.current = null;
      clearOverlay();
      return;
    }

    const draw = (now: number, dt: number, reducedMotion: boolean) => {
      const { activeZones: zones, isDark: dark, zoom: propZoom, zoomRef: zRef } = configRef.current;
      renderWeatherFxFrame(ctx, zones, runtimeMapRef.current, {
        now,
        dt,
        isDark: dark,
        mapZoom: zRef ? zRef.current : propZoom,
        reducedMotion,
        width: MAP_WIDTH,
        height: MAP_HEIGHT,
      });
    };

    return startCanvasLoop(
      (now, dt) => draw(now, dt, false),
      () => {
        drawStaticRef.current = null;
        clearOverlay();
      },
      () => {
        drawStaticRef.current = () => draw(performance.now(), 0.016, true);
        drawStaticRef.current();
      },
    );
  }, [visible]);

  useEffect(() => {
    if (visible && drawStaticRef.current) {
      drawStaticRef.current();
    }
  }, [visible, activeZones, isDark, zoom]);

  if (!visible) return null;

  return (
    <canvas
      ref={canvasRef}
      width={MAP_WIDTH * FX_CANVAS_SCALE}
      height={MAP_HEIGHT * FX_CANVAS_SCALE}
      aria-hidden="true"
      data-map-layer="overlay"
      className="pointer-events-none absolute inset-0 h-full w-full"
    />
  );
}
