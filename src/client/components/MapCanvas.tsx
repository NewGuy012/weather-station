import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { STATE_BY_CODE } from '../../shared/states';
import { TOP_CITIES_BY_STATE } from '../../shared/topCities';
import type {
  CityWeatherSnapshot,
  ColormapId,
  GeoJsonFeatureCollection,
  MetricLayer,
  PrecipView,
  StateCitiesWeatherResponse,
  StateWeatherSnapshot,
  TempUnit,
  TopCityMeta,
  WeatherAlert,
} from '../../shared/types';
import { TRACE_PRECIP_MM, clamp, toNullProto } from '../../shared/units';
import {
  MAP_HEIGHT,
  MAP_INSETS,
  MAP_WIDTH,
  getUsStateGeometries,
  projectAlertFeaturePath,
  projectStateCity,
  usProjection,
} from '../utils/mapGeometry';
import {
  DEFAULT_ZOOM,
  INITIAL_MAP_VIEW,
  type MapViewState,
  type PlacedRect,
  type StageSize,
  ZOOM_BUTTON_STEP,
  clampPan,
  computeStateFocusView,
  getArrowPanDelta,
  getWheelZoomFactor,
  getZoomShortcutAction,
  isEditableTarget,
  isInteractiveTarget,
  isSpaceKey,
  isViewModified,
  layoutCityMarkerOffsets,
  panByOffset,
  rectOverlapArea,
  zoomViewState,
} from '../utils/mapViewport';
import {
  type ResolvedStateSlice,
  extractMetricValue,
  formatMetricMapValue,
  interpolateColor,
  isColorLight,
  resolveMetricStops,
  resolveStateSlice,
} from '../utils/scales';
import { RotateCcw } from './Icons';
import { HoverTooltip } from './StateTooltip';
import { WeatherGlyph } from './WeatherIcon';
import { usePointerDrag } from '../utils/usePointerDrag';
import {
  type StatePhenomenon,
  type WeatherPhenomenon,
  classifyStatesPhenomena,
  hasActiveMapFx,
} from '../../shared/weatherPhenomena';

const EMPTY_ALERTS: Record<string, WeatherAlert[]> = {};
const ZOOMED_CITY_LABEL_MIN_ZOOM = 1.65;

const ALERT_SEVERITY_STYLE: Record<string, { fill: string; stroke: string; pulse?: boolean }> =
  toNullProto({
    Extreme: { fill: 'rgba(225, 29, 72, 0.34)', stroke: '#e11d48', pulse: true },
    Severe: { fill: 'rgba(249, 115, 22, 0.28)', stroke: '#f97316', pulse: true },
  });
const DEFAULT_ALERT_STYLE: { fill: string; stroke: string; pulse?: boolean } = {
  fill: 'rgba(234, 179, 8, 0.22)',
  stroke: '#eab308',
};

function isDryPrecipValue(
  metric: MetricLayer,
  rawMetric: number | null,
  precipView: PrecipView,
): boolean {
  return (
    metric === 'precipitation' &&
    (rawMetric === null || rawMetric < (precipView === 'chance' ? 5 : TRACE_PRECIP_MM))
  );
}

interface MapCanvasProps {
  states: Record<string, StateWeatherSnapshot>;
  metric: MetricLayer;
  precipView?: PrecipView;
  colormap?: ColormapId;
  reverseColormap?: boolean;
  unit: TempUnit;
  isDark: boolean;
  timelineIndex: number;
  useTimeline: boolean;
  referenceTimestamp?: string;
  selectedCode: string | null;
  onSelectState: (code: string | null) => void;
  alertsByState?: Record<string, WeatherAlert[]>;
  alertPolygons?: GeoJsonFeatureCollection | null;
  showAlertPolygons?: boolean;
  onSelectAlertPolygon?: (stateCode: string, alertId: string) => void;
  shortcutsEnabled?: boolean;
  detailedStateMode?: boolean;
  stateCitiesWeather?: StateCitiesWeatherResponse | null;
  citiesLoading?: boolean;
  selectedCity?: string;
  onSelectCity?: (cityName: string) => void;
  overlays?: ReactNode;
  showWeatherFx?: boolean;
  statePhenomena?: Record<string, StatePhenomenon>;
  onZoomChange?: (zoom: number) => void;
  initialView?: MapViewState;
  offsetForTopBanner?: boolean;
  mapContainerRef?: React.RefObject<HTMLDivElement | null>;
}

export function MapCanvas({
  states,
  metric,
  precipView = 'rate',
  colormap = 'default',
  reverseColormap = false,
  unit,
  isDark,
  timelineIndex,
  useTimeline,
  referenceTimestamp,
  selectedCode,
  onSelectState,
  alertsByState = EMPTY_ALERTS,
  alertPolygons,
  showAlertPolygons = false,
  onSelectAlertPolygon,
  shortcutsEnabled = true,
  detailedStateMode = false,
  stateCitiesWeather = null,
  citiesLoading = false,
  selectedCity = '',
  onSelectCity,
  overlays,
  showWeatherFx = false,
  statePhenomena,
  onZoomChange,
  initialView = INITIAL_MAP_VIEW,
  offsetForTopBanner = false,
  mapContainerRef,
}: MapCanvasProps) {
  const geometries = useMemo(() => getUsStateGeometries(), []);
  const calmZero = metric === 'precipitation' || metric === 'windSpeed';
  const activeStops = useMemo(
    () => resolveMetricStops(metric, colormap, reverseColormap, unit, precipView),
    [metric, colormap, reverseColormap, unit, precipView],
  );
  const stateVisuals = useMemo(() => {
    const resolvedPhenomena =
      statePhenomena ??
      classifyStatesPhenomena(states, timelineIndex, useTimeline, alertsByState, metric, false);
    const byCode: Record<
      string,
      {
        slice: ResolvedStateSlice;
        displayVal: string;
        fill: string;
        lightFill: boolean;
        phenomenon: WeatherPhenomenon;
        isDryPrecip: boolean;
        hasPrecipDot: boolean;
      }
    > = {};
    for (const item of geometries) {
      const snap = states[item.meta.code];
      if (!snap) continue;
      const slice = resolveStateSlice(snap, timelineIndex, useTimeline, {
        stateCode: item.meta.code,
        timestamp: referenceTimestamp,
      });
      const rawMetric = extractMetricValue(metric, slice, snap.current, precipView);
      const fill = interpolateColor(rawMetric, activeStops, isDark, calmZero);
      byCode[item.meta.code] = {
        slice,
        displayVal: formatMetricMapValue(metric, rawMetric, unit, precipView),
        fill,
        lightFill: isColorLight(fill),
        phenomenon: resolvedPhenomena[item.meta.code]?.phenomenon ?? 'clear',
        isDryPrecip: isDryPrecipValue(metric, rawMetric, precipView),
        hasPrecipDot: !showWeatherFx && metric !== 'precipitation' && slice.precipitationMm >= 0.25,
      };
    }
    return byCode;
  }, [
    geometries,
    states,
    statePhenomena,
    timelineIndex,
    useTimeline,
    activeStops,
    unit,
    isDark,
    calmZero,
    showWeatherFx,
    alertsByState,
    metric,
    precipView,
    referenceTimestamp,
  ]);

  const [hovered, setHovered] = useState<{ code: string; x: number; y: number } | null>(null);
  const [hoveredAlert, setHoveredAlert] = useState<{
    id: string;
    event: string;
    severity: string;
  } | null>(null);
  const [view, setView] = useState<MapViewState>(initialView);
  const [spaceHeld, setSpaceHeld] = useState(false);
  const [isDragging, setIsDragging] = useState(false);

  const viewportRef = useRef<HTMLDivElement | null>(null);
  const stageElRef = useRef<HTMLDivElement | null>(null);
  const spacePanAnchorRef = useRef<{ x: number; y: number } | null>(null);
  const suppressClickRef = useRef(false);
  const suppressClickTimerRef = useRef<number | null>(null);
  const spaceHeldRef = useRef(spaceHeld);
  spaceHeldRef.current = spaceHeld;
  const viewRef = useRef(view);
  viewRef.current = view;

  const setStageRef = useCallback(
    (node: HTMLDivElement | null) => {
      stageElRef.current = node;
      if (mapContainerRef) {
        mapContainerRef.current = node;
      }
    },
    [mapContainerRef],
  );

  const getStageSize = useCallback((): StageSize => {
    const el = stageElRef.current;
    return {
      width: el?.clientWidth || 1000,
      height: el?.clientHeight || 625,
    };
  }, []);

  const alertPaths = useMemo(() => {
    if (!showAlertPolygons || !alertPolygons?.features?.length) return [];
    const out: Array<{ id: string; d: string; severity: string; event: string; states: string[] }> =
      [];
    for (let idx = 0; idx < alertPolygons.features.length; idx++) {
      const feat = alertPolygons.features[idx]!;
      const d = projectAlertFeaturePath(feat);
      if (!d) continue;
      out.push({
        id: feat.properties?.id ?? `poly-${idx}`,
        d,
        severity: feat.properties?.severity ?? 'Moderate',
        event: feat.properties?.event ?? 'Weather Alert',
        states: (feat.properties?.states ?? '')
          .split(',')
          .map((s) => s.trim().toUpperCase())
          .filter((s) => Boolean(STATE_BY_CODE[s])),
      });
    }
    return out;
  }, [alertPolygons, showAlertPolygons]);

  useEffect(() => {
    const vp = viewportRef.current;
    if (!vp) return;

    const onWheel = (e: WheelEvent) => {
      if (e.deltaY === 0) return;
      e.preventDefault();
      const factor = getWheelZoomFactor(e.deltaY, e.deltaMode, e.ctrlKey);
      if (factor === 1) return;

      const vpRect = vp.getBoundingClientRect();
      const focalOffset = {
        x: e.clientX - (vpRect.left + vpRect.width / 2),
        y: e.clientY - (vpRect.top + vpRect.height / 2),
      };
      const stageSize = getStageSize();
      setView((prev) =>
        zoomViewState(prev, prev.zoom * factor, stageSize, {
          focalOffset,
          preservePanAtMinZoom: spaceHeldRef.current || prev.zoom <= DEFAULT_ZOOM,
        }),
      );
    };

    vp.addEventListener('wheel', onWheel, { passive: false });
    return () => vp.removeEventListener('wheel', onWheel);
  }, [getStageSize]);

  const zoomByStep = useCallback(
    (delta: number) => {
      const stageSize = getStageSize();
      setView((prev) =>
        zoomViewState(prev, prev.zoom + delta, stageSize, {
          preservePanAtMinZoom: spaceHeldRef.current || prev.zoom <= DEFAULT_ZOOM,
        }),
      );
    },
    [getStageSize],
  );

  const { active: dragActive, start: startPanDrag } = usePointerDrag<{
    origX: number;
    origY: number;
    startedInPanMode: boolean;
  }>(
    (dx, dy, session) => {
      if (session.moved) {
        suppressClickRef.current = true;
        setIsDragging(true);
        setHovered(null);
      }
      if (session.moved || session.meta.startedInPanMode) {
        const stageSize = getStageSize();
        setView((prev) => ({
          zoom: prev.zoom,
          pan: clampPan(
            { x: session.meta.origX + dx, y: session.meta.origY + dy },
            prev.zoom,
            stageSize,
          ),
        }));
      }
    },
    (session, canceled) => {
      const shouldSuppress = Boolean(
        !canceled && session && (session.moved || session.meta.startedInPanMode),
      );
      setIsDragging(false);
      if (canceled) {
        suppressClickRef.current = false;
      } else if (shouldSuppress) {
        if (suppressClickTimerRef.current !== null) {
          window.clearTimeout(suppressClickTimerRef.current);
        }
        suppressClickTimerRef.current = window.setTimeout(() => {
          suppressClickTimerRef.current = null;
          suppressClickRef.current = false;
        }, 0);
      }
    },
  );
  const dragActiveRef = useRef(dragActive);
  dragActiveRef.current = dragActive;

  useEffect(
    () => () => {
      if (suppressClickTimerRef.current !== null) {
        window.clearTimeout(suppressClickTimerRef.current);
      }
    },
    [],
  );

  const handlePointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      const isMiddleButton = e.button === 1;
      if (!isMiddleButton && e.button !== 0) return;
      if (isInteractiveTarget(e.target)) return;

      if (suppressClickTimerRef.current !== null) {
        window.clearTimeout(suppressClickTimerRef.current);
        suppressClickTimerRef.current = null;
      }
      const startedInPanMode = spaceHeldRef.current || isMiddleButton;
      if (startedInPanMode) {
        e.preventDefault();
        setIsDragging(true);
        setHovered(null);
      }
      suppressClickRef.current = startedInPanMode;
      startPanDrag(e.pointerId, e.clientX, e.clientY, {
        origX: viewRef.current.pan.x,
        origY: viewRef.current.pan.y,
        startedInPanMode,
      });
    },
    [startPanDrag],
  );

  useEffect(() => {
    if (!spaceHeld) {
      spacePanAnchorRef.current = null;
      return;
    }

    const handleSpaceMove = (e: PointerEvent) => {
      if (dragActiveRef.current) {
        spacePanAnchorRef.current = null;
        return;
      }
      const anchor = spacePanAnchorRef.current;
      if (!anchor) {
        spacePanAnchorRef.current = { x: e.clientX, y: e.clientY };
        setHovered(null);
        return;
      }
      const dx = e.clientX - anchor.x;
      const dy = e.clientY - anchor.y;
      if (dx === 0 && dy === 0) return;
      spacePanAnchorRef.current = { x: e.clientX, y: e.clientY };
      setView((prev) => panByOffset(prev, dx, dy, getStageSize()));
    };

    window.addEventListener('pointermove', handleSpaceMove);
    return () => {
      window.removeEventListener('pointermove', handleSpaceMove);
      spacePanAnchorRef.current = null;
    };
  }, [spaceHeld, getStageSize]);

  useEffect(() => {
    if (!shortcutsEnabled) {
      setSpaceHeld(false);
      return;
    }

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;

      if (isSpaceKey(e)) {
        if (isInteractiveTarget(e.target)) return;
        e.preventDefault();
        if (!e.repeat) setSpaceHeld(true);
        return;
      }

      if (isEditableTarget(e.target)) return;

      const zoomAction = getZoomShortcutAction(e);
      if (zoomAction) {
        e.preventDefault();
        if (zoomAction === 'in') {
          zoomByStep(ZOOM_BUTTON_STEP);
        } else if (zoomAction === 'out') {
          zoomByStep(-ZOOM_BUTTON_STEP);
        } else {
          setView(INITIAL_MAP_VIEW);
        }
        return;
      }

      if (spaceHeldRef.current) {
        const delta = getArrowPanDelta(e);
        if (delta) {
          e.preventDefault();
          setView((prev) => panByOffset(prev, delta.x, delta.y, getStageSize()));
        }
      }
    };

    const handleKeyUp = (e: KeyboardEvent) => {
      if (isSpaceKey(e)) {
        setSpaceHeld(false);
      }
    };

    const handleBlur = () => {
      setSpaceHeld(false);
    };

    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('keyup', handleKeyUp);
    window.addEventListener('blur', handleBlur);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('keyup', handleKeyUp);
      window.removeEventListener('blur', handleBlur);
    };
  }, [shortcutsEnabled, getStageSize, zoomByStep]);

  const viewModified = isViewModified(view);

  useEffect(() => {
    onZoomChange?.(view.zoom);
  }, [view.zoom, onZoomChange]);

  const selectedGeo = useMemo(
    () => (selectedCode ? (geometries.find((g) => g.meta.code === selectedCode) ?? null) : null),
    [geometries, selectedCode],
  );

  const selectedCityPoint = useMemo<[number, number] | null>(() => {
    if (!selectedGeo) return null;
    return projectStateCity(selectedGeo.meta.code, selectedCity) ?? selectedGeo.cityPoint;
  }, [selectedGeo, selectedCity]);

  const wasFocusedRef = useRef(false);
  useEffect(() => {
    if (selectedGeo) {
      const stageSize = getStageSize();
      const vpEl = viewportRef.current;
      const viewportSize = {
        width: vpEl?.clientWidth || stageSize.width,
        height: vpEl?.clientHeight || stageSize.height,
      };
      const rightInsetPx = viewportSize.width >= 640 ? 436 : 0;
      wasFocusedRef.current = true;
      setView(
        computeStateFocusView({
          bounds: selectedGeo.bounds,
          mapWidth: MAP_WIDTH,
          mapHeight: MAP_HEIGHT,
          stageSize,
          viewportSize,
          rightInsetPx,
          ...(detailedStateMode ? {} : { fillRatio: 0.56, maxZoom: 3.6 }),
        }),
      );
      return;
    }

    if (wasFocusedRef.current) {
      wasFocusedRef.current = false;
      setView(INITIAL_MAP_VIEW);
    }
  }, [detailedStateMode, selectedGeo, getStageSize]);

  const cityMarkers = useMemo(() => {
    if (!detailedStateMode || !selectedCode) return [];

    const sourceCities: Array<CityWeatherSnapshot | TopCityMeta> =
      stateCitiesWeather && stateCitiesWeather.code === selectedCode
        ? stateCitiesWeather.cities
        : (TOP_CITIES_BY_STATE[selectedCode] ?? []);

    const projected = sourceCities.flatMap((c) => {
      const proj = usProjection([c.lon, c.lat]);
      if (!proj) return [];
      const base = { rank: c.rank, name: c.name, px: proj[0], py: proj[1] };
      if ('current' in c) {
        const slice = resolveStateSlice(c, timelineIndex, useTimeline, {
          stateCode: selectedCode,
          timestamp: referenceTimestamp,
        });
        const rawMetric = extractMetricValue(metric, slice, c.current, precipView);
        const displayVal = formatMetricMapValue(metric, rawMetric, unit, precipView);
        return [
          {
            ...base,
            displayVal,
            fill: interpolateColor(rawMetric, activeStops, isDark, calmZero),
            isDryPrecip: isDryPrecipValue(metric, rawMetric, precipView),
            boxWidth: clamp(`${c.name} ${displayVal}`.length * 5.6 + 22, 76, 138),
            boxHeight: 20,
          },
        ];
      }
      return [
        {
          ...base,
          displayVal: '…',
          fill: isDark ? '#38bdf8' : '#0284c7',
          isDryPrecip: false,
          boxWidth: clamp(c.name.length * 5.6 + 18, 66, 120),
          boxHeight: 18,
        },
      ];
    });
    const offsets = layoutCityMarkerOffsets(
      projected.map((item) => ({
        id: item.name,
        screenX: item.px * view.zoom,
        screenY: item.py * view.zoom,
        boxWidth: item.boxWidth,
        boxHeight: item.boxHeight,
      })),
    );

    return projected.map((item) => ({
      ...item,
      offset: offsets[item.name] ?? { ox: 0, oy: -18 },
    }));
  }, [
    detailedStateMode,
    selectedCode,
    stateCitiesWeather,
    timelineIndex,
    useTimeline,
    metric,
    precipView,
    activeStops,
    calmZero,
    unit,
    isDark,
    view.zoom,
    referenceTimestamp,
  ]);

  const normalizedSelectedCity = selectedCity.trim().toLowerCase();
  const hasActiveCityMarker =
    normalizedSelectedCity.length > 0 &&
    cityMarkers.some((city) => city.name.toLowerCase() === normalizedSelectedCity);
  const markerInvScale = 1 / Math.max(0.8, view.zoom);
  const selectedPin = useMemo(() => {
    if (
      detailedStateMode ||
      !selectedGeo ||
      !stateVisuals[selectedGeo.meta.code] ||
      !selectedCityPoint
    ) {
      return null;
    }
    const cityName = selectedCity.trim() || selectedGeo.meta.primaryCity;
    const isPrimary = cityName.toLowerCase() === selectedGeo.meta.primaryCity.toLowerCase();
    const label = isPrimary ? `${cityName} · Primary` : cityName;
    const boxW = clamp(label.length * 5.5 + 16, 68, 184);
    const boxH = 18;
    const oy = selectedCityPoint[1] < selectedGeo.labelPoint[1] ? -(boxH / 2 + 8) : boxH / 2 + 8;
    return {
      px: selectedCityPoint[0],
      py: selectedCityPoint[1],
      oy,
      boxW,
      boxH,
      label,
    };
  }, [detailedStateMode, selectedGeo, stateVisuals, selectedCityPoint, selectedCity]);

  const zoomedPrimaryPins = useMemo(() => {
    if (view.zoom < ZOOMED_CITY_LABEL_MIN_ZOOM) return [];

    const z = view.zoom;
    const placed: PlacedRect[] = [];
    for (const item of geometries) {
      if (!stateVisuals[item.meta.code]) continue;
      if (detailedStateMode && item.meta.code === selectedCode) continue;
      const [lx, ly] = item.labelPoint;
      const halfW = (item.meta.labelOffset ? 22 : 18) * z;
      const halfH = (item.meta.labelOffset ? 9 : 12) * z;
      placed.push({
        left: lx * z - halfW,
        top: ly * z - halfH,
        right: lx * z + halfW,
        bottom: ly * z + halfH,
      });
    }
    if (selectedPin) {
      const sx = selectedPin.px * z;
      const sy = selectedPin.py * z + selectedPin.oy;
      placed.push({
        left: sx - selectedPin.boxW / 2,
        top: sy - selectedPin.boxH / 2,
        right: sx + selectedPin.boxW / 2,
        bottom: sy + selectedPin.boxH / 2,
      });
    }
    for (const city of cityMarkers) {
      const sx = city.px * z + city.offset.ox;
      const sy = city.py * z + city.offset.oy;
      placed.push({
        left: sx - city.boxWidth / 2,
        top: sy - city.boxHeight / 2,
        right: sx + city.boxWidth / 2,
        bottom: sy + city.boxHeight / 2,
      });
    }

    const pins: Array<{
      code: string;
      city: string;
      px: number;
      py: number;
      oy: number;
      boxW: number;
      boxH: number;
      showLabel: boolean;
      isDryPrecip: boolean;
    }> = [];

    for (const item of geometries) {
      const visual = stateVisuals[item.meta.code];
      if (!visual || item.meta.code === selectedCode) continue;

      const [px, py] = item.cityPoint;
      const boxW = clamp(item.meta.primaryCity.length * 5.1 + 12, 46, 118);
      const boxH = 15;
      const preferredDir = py < item.labelPoint[1] ? -1 : 1;
      let chosenOy = preferredDir * (boxH / 2 + 6);
      let showLabel = false;

      for (const dir of [preferredDir, -preferredDir]) {
        const oy = dir * (boxH / 2 + 6);
        const sx = px * z;
        const sy = py * z + oy;
        const rect: PlacedRect = {
          left: sx - boxW / 2 - 2,
          top: sy - boxH / 2 - 2,
          right: sx + boxW / 2 + 2,
          bottom: sy + boxH / 2 + 2,
        };
        if (!placed.some((prev) => rectOverlapArea(rect, prev) > 0)) {
          placed.push(rect);
          chosenOy = oy;
          showLabel = true;
          break;
        }
      }

      pins.push({
        code: item.meta.code,
        city: item.meta.primaryCity,
        px,
        py,
        oy: chosenOy,
        boxW,
        boxH,
        showLabel,
        isDryPrecip: visual.isDryPrecip,
      });
    }

    return pins;
  }, [
    view.zoom,
    geometries,
    stateVisuals,
    detailedStateMode,
    selectedCode,
    selectedPin,
    cityMarkers,
  ]);
  const hoveredSnap = hovered ? states[hovered.code] : undefined;
  const hoveredVisual = hovered ? stateVisuals[hovered.code] : undefined;
  const isPanning = isDragging || spaceHeld;
  const showCitiesLoading = detailedStateMode && Boolean(selectedCode) && citiesLoading;
  const handleStateHover = (code: string, e: React.MouseEvent<SVGPathElement>) => {
    if (isPanning) return;
    setHoveredAlert(null);
    setHovered({ code, x: e.clientX, y: e.clientY });
  };

  const resolvePolygonStateCode = (
    polyStates: readonly string[],
    clientX: number,
    clientY: number,
  ): string | null => {
    if (polyStates.length === 1) return polyStates[0]!;
    if (typeof document !== 'undefined' && typeof document.elementsFromPoint === 'function') {
      let anyHit: string | null = null;
      for (const el of document.elementsFromPoint(clientX, clientY)) {
        if (el.tagName.toLowerCase() !== 'path') continue;
        const code = el.getAttribute('data-state-code');
        if (!code || !STATE_BY_CODE[code]) continue;
        if (polyStates.includes(code)) return code;
        if (!anyHit) anyHit = code;
      }
      if (anyHit && polyStates.length === 0) return anyHit;
    }
    return polyStates[0] ?? null;
  };

  return (
    <div
      ref={viewportRef}
      className="relative h-full w-full touch-none overflow-hidden select-none lg:px-6"
      style={{
        cursor: isDragging ? 'grabbing' : spaceHeld ? 'grab' : 'default',
      }}
      onPointerDown={handlePointerDown}
      onMouseLeave={() => {
        setHovered(null);
        setHoveredAlert(null);
      }}
      onClick={() => {
        if (suppressClickRef.current || spaceHeld) return;
        if (selectedCode) {
          onSelectState(null);
        }
      }}
    >
      <div
        className="flex h-full w-full items-center justify-center"
        style={{ containerType: 'size' }}
      >
        <div
          ref={setStageRef}
          className={`relative w-full ${
            isPanning ? 'transition-none' : 'transition-transform duration-300 ease-out'
          }`}
          style={{
            width: `min(100cqw, calc(100cqh * ${MAP_WIDTH} / ${MAP_HEIGHT}))`,
            aspectRatio: `${MAP_WIDTH} / ${MAP_HEIGHT}`,
            transform: `translate(${view.pan.x}px, ${view.pan.y}px) scale(${view.zoom})`,
          }}
        >
          <svg
            viewBox={`0 0 ${MAP_WIDTH} ${MAP_HEIGHT}`}
            className="h-full w-full overflow-visible"
            role="img"
            aria-label="Interactive United States 50-state weather map"
          >
            <g
              stroke={isDark ? 'rgba(51,65,85,0.7)' : 'rgba(203,213,225,0.7)'}
              fill="none"
              strokeDasharray="3 3"
              strokeWidth={0.9}
            >
              <rect
                x={MAP_INSETS.alaska.x}
                y={MAP_INSETS.alaska.y}
                width={MAP_INSETS.alaska.width}
                height={MAP_INSETS.alaska.height}
                rx={10}
              />
              <rect
                x={MAP_INSETS.hawaii.x}
                y={MAP_INSETS.hawaii.y}
                width={MAP_INSETS.hawaii.width}
                height={MAP_INSETS.hawaii.height}
                rx={10}
              />
            </g>
            {[
              { x: MAP_INSETS.alaska.x + 10, y: MAP_INSETS.alaska.y + 16, name: 'Alaska' },
              { x: MAP_INSETS.hawaii.x + 10, y: MAP_INSETS.hawaii.y + 79, name: 'Hawaii' },
            ].map((inset) => (
              <text
                key={inset.name}
                x={inset.x}
                y={inset.y}
                fill={isDark ? '#64748b' : '#94a3b8'}
                fontSize={9}
                fontWeight={500}
                letterSpacing="0.05em"
                style={{ textTransform: 'uppercase' }}
              >
                {inset.name}
              </text>
            ))}

            <g>
              {geometries.map((item) => {
                const hasState = Boolean(states[item.meta.code]);
                const fill =
                  stateVisuals[item.meta.code]?.fill ??
                  (isDark ? 'rgb(30, 41, 59)' : 'rgb(226, 232, 240)');
                const isSelected = selectedCode === item.meta.code;
                const isHovered = hovered?.code === item.meta.code;

                return (
                  <path
                    key={item.meta.code}
                    data-state-code={item.meta.code}
                    d={item.pathD}
                    fill={fill}
                    fillOpacity={detailedStateMode && selectedCode && !isSelected ? 0.35 : 1}
                    stroke={
                      isSelected
                        ? isDark
                          ? '#38bdf8'
                          : '#0284c7'
                        : isHovered && hasState
                          ? isDark
                            ? '#f8fafc'
                            : '#0f172a'
                          : isDark
                            ? '#0f172a'
                            : '#ffffff'
                    }
                    strokeWidth={
                      (isSelected ? 2.2 : isHovered && hasState ? 1.6 : 0.9) /
                      Math.sqrt(Math.max(1, view.zoom))
                    }
                    className={`${
                      isDragging
                        ? 'cursor-grabbing'
                        : spaceHeld
                          ? 'cursor-grab'
                          : hasState
                            ? 'cursor-pointer'
                            : 'cursor-default'
                    } transition-[fill,fill-opacity,stroke-width] duration-300`}
                    onMouseEnter={(e) => hasState && handleStateHover(item.meta.code, e)}
                    onMouseMove={(e) => hasState && handleStateHover(item.meta.code, e)}
                    onMouseLeave={() =>
                      setHovered((prev) => (prev?.code === item.meta.code ? null : prev))
                    }
                    onClick={(e) => {
                      e.stopPropagation();
                      if (suppressClickRef.current || spaceHeld || !hasState) return;
                      onSelectState(item.meta.code);
                    }}
                  />
                );
              })}
            </g>

            {alertPaths.length > 0 && (
              <g className={isPanning ? 'pointer-events-none' : 'pointer-events-auto'}>
                {alertPaths.map((poly) => {
                  const style = ALERT_SEVERITY_STYLE[poly.severity] ?? DEFAULT_ALERT_STYLE;
                  const isHoveredAlert = hoveredAlert?.id === poly.id;
                  const hoverPoly = (e: React.MouseEvent<SVGPathElement>) => {
                    if (isPanning) return;
                    setHoveredAlert({ id: poly.id, event: poly.event, severity: poly.severity });
                    const code = resolvePolygonStateCode(poly.states, e.clientX, e.clientY);
                    if (code) setHovered({ code, x: e.clientX, y: e.clientY });
                  };
                  return (
                    <path
                      key={poly.id}
                      d={poly.d}
                      className={`${showWeatherFx && style.pulse ? 'ws-alert-pulse ' : ''}${
                        isPanning ? '' : 'cursor-pointer'
                      }`}
                      fill={style.fill}
                      fillOpacity={isHoveredAlert ? 0.95 : undefined}
                      stroke={style.stroke}
                      strokeWidth={(isHoveredAlert ? 1.8 : 0.8) / Math.sqrt(Math.max(1, view.zoom))}
                      onMouseEnter={hoverPoly}
                      onMouseMove={hoverPoly}
                      onMouseLeave={() => {
                        setHoveredAlert((prev) => (prev?.id === poly.id ? null : prev));
                        setHovered(null);
                      }}
                      onClick={(e) => {
                        e.stopPropagation();
                        if (suppressClickRef.current || spaceHeld) return;
                        const code = resolvePolygonStateCode(poly.states, e.clientX, e.clientY);
                        if (!code) return;
                        if (onSelectAlertPolygon) onSelectAlertPolygon(code, poly.id);
                        else onSelectState(code);
                      }}
                    />
                  );
                })}
              </g>
            )}
          </svg>

          {overlays}

          {/* Rendered above canvas overlays so state labels stay legible over radar */}
          <svg
            viewBox={`0 0 ${MAP_WIDTH} ${MAP_HEIGHT}`}
            className="pointer-events-none absolute inset-0 h-full w-full overflow-visible"
          >
            {geometries.map((item) => {
              if (detailedStateMode && item.meta.code === selectedCode) return null;
              const visual = stateVisuals[item.meta.code];
              if (!visual) return null;

              const { displayVal, lightFill, phenomenon, isDryPrecip, hasPrecipDot } = visual;
              const isCompact = Boolean(item.meta.labelOffset);
              const hasAlerts = (alertsByState[item.meta.code]?.length ?? 0) > 0;
              const isSelected = selectedCode === item.meta.code;
              const showBadge =
                showWeatherFx && phenomenon !== 'cloudy' && hasActiveMapFx(phenomenon, metric);

              const [cx, cy] = item.centroid;
              const [lx, ly] = item.labelPoint;

              return (
                <g
                  key={`label-${item.meta.code}`}
                  data-state-code={item.meta.code}
                  opacity={isDryPrecip ? 0.45 : 1}
                >
                  {item.meta.labelOffset && (
                    <line
                      x1={cx}
                      y1={cy}
                      x2={lx}
                      y2={ly}
                      stroke={isDark ? 'rgba(226,232,240,0.45)' : 'rgba(51,65,85,0.45)'}
                      strokeWidth={0.8}
                    />
                  )}

                  {isCompact ? (
                    <g transform={`translate(${lx}, ${ly})`}>
                      <rect
                        x={-22}
                        y={-8.5}
                        width={44}
                        height={17}
                        rx={4.5}
                        fill={
                          isSelected
                            ? '#0284c7'
                            : isDark
                              ? 'rgba(15, 23, 42, 0.88)'
                              : 'rgba(255, 255, 255, 0.9)'
                        }
                        stroke={isDark ? 'rgba(148,163,184,0.35)' : 'rgba(148,163,184,0.5)'}
                        strokeWidth={0.7}
                      />
                      <text
                        textAnchor="middle"
                        y={3.2}
                        fontSize={8.5}
                        fontWeight={600}
                        style={{ fontVariantNumeric: 'tabular-nums' }}
                        fill={isSelected ? '#ffffff' : isDark ? '#f1f5f9' : '#0f172a'}
                      >
                        {item.meta.code} {displayVal}
                      </text>
                      {hasPrecipDot && (
                        <circle
                          cx={-19}
                          cy={-5.5}
                          r={2.3}
                          fill="#38bdf8"
                          stroke="#ffffff"
                          strokeWidth={0.8}
                        />
                      )}
                      {hasAlerts && (
                        <circle
                          cx={19.5}
                          cy={showBadge ? 6.5 : -6.5}
                          r={2.5}
                          fill="#ef4444"
                          stroke="#ffffff"
                          strokeWidth={0.8}
                        />
                      )}
                      {showBadge && (
                        <g transform="translate(23, -6) scale(0.46)">
                          <WeatherGlyph phenomenon={phenomenon} animated />
                        </g>
                      )}
                    </g>
                  ) : (
                    <g transform={`translate(${lx}, ${ly})`}>
                      {showBadge && (
                        <g transform="translate(-6, -21.5) scale(0.5)">
                          <WeatherGlyph phenomenon={phenomenon} animated />
                        </g>
                      )}
                      <text
                        textAnchor="middle"
                        y={-2}
                        fontSize={9}
                        fontWeight={600}
                        letterSpacing="0.025em"
                        fill={lightFill ? 'rgba(15,23,42,0.78)' : 'rgba(255,255,255,0.88)'}
                        style={{
                          paintOrder: 'stroke',
                          stroke: lightFill ? 'rgba(255,255,255,0.45)' : 'rgba(15,23,42,0.45)',
                          strokeWidth: '2px',
                        }}
                      >
                        {item.meta.code}
                      </text>
                      <text
                        textAnchor="middle"
                        y={10}
                        fontSize={11}
                        fontWeight={700}
                        fill={lightFill ? '#0f172a' : '#ffffff'}
                        style={{
                          fontVariantNumeric: 'tabular-nums',
                          paintOrder: 'stroke',
                          stroke: lightFill ? 'rgba(255,255,255,0.55)' : 'rgba(15,23,42,0.55)',
                          strokeWidth: '2.4px',
                        }}
                      >
                        {displayVal}
                      </text>
                      {hasPrecipDot && (
                        <circle
                          cx={-14}
                          cy={-5}
                          r={2.8}
                          fill="#38bdf8"
                          stroke="#ffffff"
                          strokeWidth={0.9}
                        />
                      )}
                      {hasAlerts && (
                        <circle
                          cx={14}
                          cy={-5}
                          r={3.2}
                          fill="#ef4444"
                          stroke="#ffffff"
                          strokeWidth={1}
                        />
                      )}
                    </g>
                  )}
                </g>
              );
            })}

            {zoomedPrimaryPins.map((pin) => (
              <g
                key={`zoom-city-${pin.code}`}
                transform={`translate(${pin.px}, ${pin.py}) scale(${markerInvScale})`}
                opacity={pin.isDryPrecip ? 0.55 : 0.92}
                className="pointer-events-none"
              >
                <circle
                  cx={0}
                  cy={0}
                  r={2.5}
                  fill={isDark ? '#e2e8f0' : '#334155'}
                  stroke={isDark ? '#0f172a' : '#ffffff'}
                  strokeWidth={1.1}
                />
                {pin.showLabel && (
                  <g transform={`translate(0, ${pin.oy})`}>
                    <rect
                      x={-pin.boxW / 2}
                      y={-pin.boxH / 2}
                      width={pin.boxW}
                      height={pin.boxH}
                      rx={4}
                      fill={isDark ? 'rgba(15, 23, 42, 0.84)' : 'rgba(255, 255, 255, 0.9)'}
                      stroke={isDark ? 'rgba(148,163,184,0.35)' : 'rgba(148,163,184,0.5)'}
                      strokeWidth={0.7}
                    />
                    <text
                      textAnchor="middle"
                      y={3}
                      fontSize={8.5}
                      fontWeight={500}
                      fill={isDark ? '#cbd5e1' : '#334155'}
                    >
                      {pin.city}
                    </text>
                  </g>
                )}
              </g>
            ))}

            {selectedPin && (
              <g
                transform={`translate(${selectedPin.px}, ${selectedPin.py}) scale(${markerInvScale})`}
                className="pointer-events-none"
              >
                <circle cx={0} cy={0} r={4} fill="#0284c7" stroke="#ffffff" strokeWidth={1.5} />
                <g transform={`translate(0, ${selectedPin.oy})`}>
                  <rect
                    x={-selectedPin.boxW / 2}
                    y={-selectedPin.boxH / 2}
                    width={selectedPin.boxW}
                    height={selectedPin.boxH}
                    rx={5}
                    fill="#0284c7"
                    stroke="#38bdf8"
                    strokeWidth={1.1}
                  />
                  <text textAnchor="middle" y={3.2} fontSize={9.5} fontWeight={600} fill="#ffffff">
                    {selectedPin.label}
                  </text>
                </g>
              </g>
            )}

            {cityMarkers.map((city) => {
              const isActiveCity =
                normalizedSelectedCity.length > 0 &&
                city.name.toLowerCase() === normalizedSelectedCity;
              const { ox, oy } = city.offset;
              const showLeader = Math.hypot(ox, oy) > 14;
              const halfW = city.boxWidth / 2;
              const halfH = city.boxHeight / 2;

              return (
                <g
                  key={`top-city-${city.rank}-${city.name}`}
                  transform={`translate(${city.px}, ${city.py}) scale(${markerInvScale})`}
                  className={
                    spaceHeld ? 'pointer-events-none' : 'pointer-events-auto cursor-pointer'
                  }
                  onClick={(e) => {
                    e.stopPropagation();
                    if (suppressClickRef.current || spaceHeld) return;
                    onSelectCity?.(city.name);
                  }}
                >
                  {showLeader && (
                    <line
                      x1={0}
                      y1={0}
                      x2={ox}
                      y2={oy}
                      stroke={isDark ? 'rgba(148,163,184,0.65)' : 'rgba(51,65,85,0.55)'}
                      strokeWidth={1}
                    />
                  )}
                  <circle
                    cx={0}
                    cy={0}
                    r={isActiveCity ? 5 : 3.8}
                    fill={isActiveCity ? '#0284c7' : city.fill}
                    stroke="#ffffff"
                    strokeWidth={1.5}
                  />
                  <g
                    transform={`translate(${ox}, ${oy})`}
                    opacity={city.isDryPrecip && !isActiveCity ? 0.6 : 1}
                  >
                    <rect
                      x={-halfW}
                      y={-halfH}
                      width={city.boxWidth}
                      height={city.boxHeight}
                      rx={6}
                      fill={
                        isActiveCity
                          ? '#0284c7'
                          : isDark
                            ? 'rgba(15, 23, 42, 0.92)'
                            : 'rgba(255, 255, 255, 0.94)'
                      }
                      stroke={
                        isActiveCity
                          ? '#38bdf8'
                          : isDark
                            ? 'rgba(148,163,184,0.4)'
                            : 'rgba(148,163,184,0.55)'
                      }
                      strokeWidth={isActiveCity ? 1.2 : 0.8}
                    />
                    <text
                      textAnchor="middle"
                      y={3.5}
                      fontSize={9.5}
                      fontWeight={600}
                      style={{ fontVariantNumeric: 'tabular-nums' }}
                      fill={isActiveCity ? '#ffffff' : isDark ? '#f8fafc' : '#0f172a'}
                    >
                      {city.rank}. {city.name} {city.displayVal}
                    </text>
                  </g>
                </g>
              );
            })}

            {detailedStateMode &&
              selectedGeo &&
              normalizedSelectedCity.length > 0 &&
              selectedCityPoint &&
              !hasActiveCityMarker && (
                <g
                  transform={`translate(${selectedCityPoint[0]}, ${selectedCityPoint[1]}) scale(${markerInvScale})`}
                >
                  <circle cx={0} cy={0} r={5} fill="#0284c7" stroke="#ffffff" strokeWidth={1.5} />
                </g>
              )}
          </svg>
        </div>
      </div>

      {(viewModified || showCitiesLoading) && (
        <div
          className={`pointer-events-none fixed left-1/2 z-20 flex max-w-[calc(100vw-1.5rem)] -translate-x-1/2 flex-col items-center gap-2 ${
            offsetForTopBanner ? 'top-40 md:top-32' : 'top-28 md:top-20'
          }`}
        >
          {viewModified && (
            <button
              type="button"
              onPointerDown={(e) => e.stopPropagation()}
              onMouseEnter={() => {
                setHovered(null);
                setHoveredAlert(null);
              }}
              onClick={(e) => {
                e.stopPropagation();
                setView(INITIAL_MAP_VIEW);
              }}
              aria-label="Reset map view"
              title="Reset map zoom and pan (0)"
              className="pointer-events-auto flex cursor-pointer items-center gap-1.5 rounded-full border border-slate-200/80 bg-white/90 px-3 py-1.5 text-xs font-medium whitespace-nowrap text-sky-700 shadow-md backdrop-blur-md transition hover:bg-white dark:border-slate-700/70 dark:bg-slate-900/90 dark:text-sky-300 dark:hover:bg-slate-800"
            >
              <RotateCcw size={13} className="shrink-0" />
              <span>Reset</span>
            </button>
          )}
          {showCitiesLoading && (
            <div className="rounded-full border border-sky-500/30 bg-white/90 px-3.5 py-1.5 text-center text-xs font-medium text-slate-700 shadow-sm backdrop-blur-md dark:border-sky-400/30 dark:bg-slate-900/90 dark:text-slate-200">
              {`Loading top 10 cities in ${selectedGeo?.meta.name ?? selectedCode}...`}
            </div>
          )}
        </div>
      )}

      {!isPanning && hovered && hoveredSnap && hoveredVisual && hovered.code !== selectedCode && (
        <HoverTooltip
          snapshot={hoveredSnap}
          slice={hoveredVisual.slice}
          unit={unit}
          metric={metric}
          x={hovered.x}
          y={hovered.y}
          alerts={alertsByState[hovered.code]}
          highlightedAlert={hoveredAlert}
          phenomenon={hoveredVisual.phenomenon}
        />
      )}
    </div>
  );
}
