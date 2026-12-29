import {
  type ReactNode,
  type RefObject,
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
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
  type StatePhenomenon,
  type WeatherPhenomenon,
  classifyStatesPhenomena,
  hasActiveMapFx,
} from '../../shared/weatherPhenomena';
import {
  MAP_HEIGHT,
  MAP_INSETS,
  MAP_WIDTH,
  getUsStateGeometries,
  projectAlertFeaturePath,
  projectStateCity,
  usProjection,
} from '../utils/mapGeometry';

type ProjectedStateGeometry = ReturnType<typeof getUsStateGeometries>[number];
import {
  INITIAL_MAP_VIEW,
  type MapViewState,
  type PlacedRect,
  computeStateFocusView,
  isViewModified,
  layoutCityMarkerOffsets,
  rectOverlapArea,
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
import { useMapViewport } from '../utils/useMapViewport';
import { RotateCcw } from './Icons';
import { HoverTooltip } from './StateTooltip';
import { WeatherGlyph } from './WeatherIcon';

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

function resolvePolygonStateCode(
  polyStates: readonly string[],
  clientX: number,
  clientY: number,
): string | null {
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
}

interface StateVisual {
  slice: ResolvedStateSlice;
  displayVal: string;
  fill: string;
  lightFill: boolean;
  phenomenon: WeatherPhenomenon;
  isDryPrecip: boolean;
  hasPrecipDot: boolean;
}

interface AlertPathItem {
  id: string;
  d: string;
  severity: string;
  event: string;
  states: string[];
}

interface CityMarkerItem {
  rank: number;
  name: string;
  px: number;
  py: number;
  displayVal: string;
  fill: string;
  isDryPrecip: boolean;
  boxWidth: number;
  boxHeight: number;
  offset: { ox: number; oy: number };
}

interface PinItem {
  px: number;
  py: number;
  oy: number;
  ox?: number;
  boxW: number;
  boxH: number;
  dotR: number;
  dotFill: string;
  label?: string;
  fontSize?: number;
  fontWeight?: number;
  rx?: number;
  pillFill?: string;
  pillStroke?: string;
  pillStrokeWidth?: number;
  textFill?: string;
  tabular?: boolean;
  leader?: boolean;
  opacity?: number;
  pillOpacity?: number;
  className?: string;
  onClick?: (e: React.MouseEvent<SVGGElement>) => void;
  onKeyDown?: (e: React.KeyboardEvent<SVGGElement>) => void;
  ariaLabel?: string;
}

function MapPin({
  px,
  py,
  ox = 0,
  oy,
  boxW,
  boxH,
  dotR,
  dotFill,
  label,
  fontSize = 8.5,
  fontWeight = 500,
  rx = 4,
  pillFill,
  pillStroke,
  pillStrokeWidth = 0.8,
  textFill,
  tabular = false,
  leader = false,
  opacity = 1,
  pillOpacity = 1,
  className = 'pointer-events-none',
  invScale,
  onClick,
  onKeyDown,
  ariaLabel,
}: PinItem & { invScale: number }) {
  const interactive = Boolean(onClick);
  return (
    <g
      transform={`translate(${px}, ${py}) scale(${invScale})`}
      opacity={opacity}
      className={className}
      role={interactive ? 'button' : undefined}
      tabIndex={interactive ? 0 : undefined}
      aria-label={ariaLabel}
      onClick={onClick}
      onKeyDown={onKeyDown}
    >
      {leader && (
        <line
          x1={0}
          y1={0}
          x2={ox}
          y2={oy}
          stroke={pillStroke ?? 'rgba(148,163,184,0.55)'}
          strokeWidth={1}
        />
      )}
      <circle cx={0} cy={0} r={dotR} fill={dotFill} stroke="#ffffff" strokeWidth={1.3} />
      {label && (
        <g transform={`translate(${ox}, ${oy})`} opacity={pillOpacity}>
          <rect
            x={-boxW / 2}
            y={-boxH / 2}
            width={boxW}
            height={boxH}
            rx={rx}
            fill={pillFill}
            stroke={pillStroke}
            strokeWidth={pillStrokeWidth}
          />
          <text
            textAnchor="middle"
            y={fontSize >= 9.5 ? 3.4 : 3}
            fontSize={fontSize}
            fontWeight={fontWeight}
            style={tabular ? { fontVariantNumeric: 'tabular-nums' } : undefined}
            fill={textFill}
          >
            {label}
          </text>
        </g>
      )}
    </g>
  );
}

const MapBaseLayer = memo(function MapBaseLayer({
  geometries,
  states,
  stateVisuals,
  alertsByState,
  alertPaths,
  isDark,
  zoom,
  selectedCode,
  hoveredCode,
  hoveredAlertId,
  detailedStateMode,
  showWeatherFx,
  isPanning,
  isDragging,
  spaceHeld,
  onStateHover,
  onStateLeave,
  onStateClick,
  onAlertHover,
  onAlertLeave,
  onAlertClick,
}: {
  geometries: readonly ProjectedStateGeometry[];
  states: Record<string, StateWeatherSnapshot>;
  stateVisuals: Record<string, StateVisual>;
  alertsByState: Record<string, WeatherAlert[]>;
  alertPaths: readonly AlertPathItem[];
  isDark: boolean;
  zoom: number;
  selectedCode: string | null;
  hoveredCode: string | null;
  hoveredAlertId: string | null;
  detailedStateMode: boolean;
  showWeatherFx: boolean;
  isPanning: boolean;
  isDragging: boolean;
  spaceHeld: boolean;
  onStateHover: (code: string, x: number, y: number) => void;
  onStateLeave: (code: string) => void;
  onStateClick: (code: string) => void;
  onAlertHover: (poly: AlertPathItem, x: number, y: number) => void;
  onAlertLeave: (polyId: string) => void;
  onAlertClick: (poly: AlertPathItem, x: number, y: number) => void;
}) {
  const strokeDiv = Math.sqrt(Math.max(1, zoom));
  return (
    <svg
      data-map-layer="base"
      viewBox={`0 0 ${MAP_WIDTH} ${MAP_HEIGHT}`}
      className="h-full w-full overflow-visible"
      role="group"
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
          const code = item.meta.code;
          const hasState = Boolean(states[code]);
          const visual = stateVisuals[code];
          const fill = visual?.fill ?? (isDark ? 'rgb(30, 41, 59)' : 'rgb(226, 232, 240)');
          const isSelected = selectedCode === code;
          const isHovered = hoveredCode === code;
          const alertCount = alertsByState[code]?.length ?? 0;

          return (
            <path
              key={code}
              data-state-code={code}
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
              strokeWidth={(isSelected ? 2.2 : isHovered && hasState ? 1.6 : 0.9) / strokeDiv}
              tabIndex={hasState ? 0 : undefined}
              role={hasState ? 'button' : undefined}
              aria-label={
                hasState
                  ? `${item.meta.name}, ${visual?.displayVal ?? ''}${
                      alertCount > 0
                        ? `, ${alertCount} active ${alertCount === 1 ? 'alert' : 'alerts'}`
                        : ''
                    }`
                  : undefined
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
              onMouseEnter={(e) => hasState && onStateHover(code, e.clientX, e.clientY)}
              onMouseMove={(e) => hasState && onStateHover(code, e.clientX, e.clientY)}
              onMouseLeave={() => onStateLeave(code)}
              onClick={(e) => {
                e.stopPropagation();
                if (hasState) onStateClick(code);
              }}
              onKeyDown={(e) => {
                if (!hasState || (e.key !== 'Enter' && e.key !== ' ')) return;
                e.preventDefault();
                e.stopPropagation();
                onStateClick(code);
              }}
            />
          );
        })}
      </g>

      {alertPaths.length > 0 && (
        <g className={isPanning ? 'pointer-events-none' : 'pointer-events-auto'}>
          {alertPaths.map((poly) => {
            const style = ALERT_SEVERITY_STYLE[poly.severity] ?? DEFAULT_ALERT_STYLE;
            const isHoveredAlert = hoveredAlertId === poly.id;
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
                strokeWidth={(isHoveredAlert ? 1.8 : 0.8) / strokeDiv}
                onMouseEnter={(e) => onAlertHover(poly, e.clientX, e.clientY)}
                onMouseMove={(e) => onAlertHover(poly, e.clientX, e.clientY)}
                onMouseLeave={() => onAlertLeave(poly.id)}
                onClick={(e) => {
                  e.stopPropagation();
                  onAlertClick(poly, e.clientX, e.clientY);
                }}
              />
            );
          })}
        </g>
      )}
    </svg>
  );
});

const MapLabelLayer = memo(function MapLabelLayer({
  geometries,
  stateVisuals,
  alertsByState,
  isDark,
  metric,
  selectedCode,
  selectedGeo,
  detailedStateMode,
  showWeatherFx,
  spaceHeld,
  zoom,
  cityMarkers,
  normalizedSelectedCity,
  selectedCityPoint,
  selectedPin,
  zoomedPrimaryPins,
  onSelectCity,
  suppressClickRef,
}: {
  geometries: readonly ProjectedStateGeometry[];
  stateVisuals: Record<string, StateVisual>;
  alertsByState: Record<string, WeatherAlert[]>;
  isDark: boolean;
  metric: MetricLayer;
  selectedCode: string | null;
  selectedGeo: ProjectedStateGeometry | null;
  detailedStateMode: boolean;
  showWeatherFx: boolean;
  spaceHeld: boolean;
  zoom: number;
  cityMarkers: readonly CityMarkerItem[];
  normalizedSelectedCity: string;
  selectedCityPoint: [number, number] | null;
  selectedPin: {
    px: number;
    py: number;
    oy: number;
    boxW: number;
    boxH: number;
    label: string;
  } | null;
  zoomedPrimaryPins: ReadonlyArray<{
    code: string;
    city: string;
    px: number;
    py: number;
    oy: number;
    boxW: number;
    boxH: number;
    showLabel: boolean;
    isDryPrecip: boolean;
  }>;
  onSelectCity?: (cityName: string) => void;
  suppressClickRef: RefObject<boolean>;
}) {
  const markerInvScale = 1 / Math.max(0.8, zoom);
  const hasActiveCityMarker =
    normalizedSelectedCity.length > 0 &&
    cityMarkers.some((city) => city.name.toLowerCase() === normalizedSelectedCity);

  return (
    /* Rendered above canvas overlays so state labels stay legible over radar */
    <svg
      data-map-layer="labels"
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
                  <circle cx={14} cy={-5} r={3.2} fill="#ef4444" stroke="#ffffff" strokeWidth={1} />
                )}
              </g>
            )}
          </g>
        );
      })}

      {zoomedPrimaryPins.map((pin) => (
        <MapPin
          key={`zoom-city-${pin.code}`}
          invScale={markerInvScale}
          px={pin.px}
          py={pin.py}
          oy={pin.oy}
          boxW={pin.boxW}
          boxH={pin.boxH}
          dotR={2.5}
          dotFill={isDark ? '#e2e8f0' : '#334155'}
          label={pin.showLabel ? pin.city : undefined}
          fontSize={8.5}
          fontWeight={500}
          rx={4}
          pillFill={isDark ? 'rgba(15, 23, 42, 0.84)' : 'rgba(255, 255, 255, 0.9)'}
          pillStroke={isDark ? 'rgba(148,163,184,0.35)' : 'rgba(148,163,184,0.5)'}
          pillStrokeWidth={0.7}
          textFill={isDark ? '#cbd5e1' : '#334155'}
          opacity={pin.isDryPrecip ? 0.55 : 0.92}
        />
      ))}

      {selectedPin && (
        <MapPin
          invScale={markerInvScale}
          px={selectedPin.px}
          py={selectedPin.py}
          oy={selectedPin.oy}
          boxW={selectedPin.boxW}
          boxH={selectedPin.boxH}
          dotR={4}
          dotFill="#0284c7"
          label={selectedPin.label}
          fontSize={9.5}
          fontWeight={600}
          rx={5}
          pillFill="#0284c7"
          pillStroke="#38bdf8"
          pillStrokeWidth={1.1}
          textFill="#ffffff"
        />
      )}

      {cityMarkers.map((city) => {
        const isActiveCity =
          normalizedSelectedCity.length > 0 && city.name.toLowerCase() === normalizedSelectedCity;
        const { ox, oy } = city.offset;
        const selectCity = () => {
          if (suppressClickRef.current || spaceHeld) return;
          onSelectCity?.(city.name);
        };
        return (
          <MapPin
            key={`top-city-${city.rank}-${city.name}`}
            invScale={markerInvScale}
            px={city.px}
            py={city.py}
            ox={ox}
            oy={oy}
            boxW={city.boxWidth}
            boxH={city.boxHeight}
            dotR={isActiveCity ? 5 : 3.8}
            dotFill={isActiveCity ? '#0284c7' : city.fill}
            label={`${city.rank}. ${city.name} ${city.displayVal}`}
            fontSize={9.5}
            fontWeight={600}
            rx={6}
            pillFill={
              isActiveCity
                ? '#0284c7'
                : isDark
                  ? 'rgba(15, 23, 42, 0.92)'
                  : 'rgba(255, 255, 255, 0.94)'
            }
            pillStroke={
              isActiveCity ? '#38bdf8' : isDark ? 'rgba(148,163,184,0.4)' : 'rgba(148,163,184,0.55)'
            }
            pillStrokeWidth={isActiveCity ? 1.2 : 0.8}
            textFill={isActiveCity ? '#ffffff' : isDark ? '#f8fafc' : '#0f172a'}
            tabular
            leader={Math.hypot(ox, oy) > 14}
            pillOpacity={city.isDryPrecip && !isActiveCity ? 0.6 : 1}
            className={spaceHeld ? 'pointer-events-none' : 'pointer-events-auto cursor-pointer'}
            ariaLabel={`${city.name}, ${city.displayVal}`}
            onClick={(e) => {
              e.stopPropagation();
              selectCity();
            }}
            onKeyDown={(e) => {
              if (e.key !== 'Enter' && e.key !== ' ') return;
              e.preventDefault();
              e.stopPropagation();
              selectCity();
            }}
          />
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
  );
});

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
    const byCode: Record<string, StateVisual> = {};
    for (const item of geometries) {
      const snap = states[item.meta.code];
      if (!snap) continue;
      const slice = resolveStateSlice(snap, timelineIndex, useTimeline, {
        stateCode: item.meta.code,
        timestamp: referenceTimestamp,
        includeAnomaly: metric === 'temperatureAnomaly',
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

  const clearHover = useCallback(() => {
    setHovered(null);
    setHoveredAlert(null);
  }, []);

  const {
    view,
    setView,
    spaceHeld,
    isDragging,
    isInteracting,
    viewportRef,
    setStageRef,
    getStageSize,
    suppressClickRef,
    resetView,
    handlePointerDown,
  } = useMapViewport({
    initialView,
    shortcutsEnabled,
    mapContainerRef,
    onZoomChange,
    onInteractStart: clearHover,
  });

  const isPanning = isDragging || spaceHeld;
  const isPanningRef = useRef(isPanning);
  isPanningRef.current = isPanning;
  const spaceHeldRef = useRef(spaceHeld);
  spaceHeldRef.current = spaceHeld;

  const alertPaths = useMemo(() => {
    if (!showAlertPolygons || !alertPolygons?.features?.length) return [];
    const out: AlertPathItem[] = [];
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
  }, [detailedStateMode, selectedGeo, getStageSize, viewportRef, setView]);

  const cityMarkerBases = useMemo(() => {
    if (!detailedStateMode || !selectedCode) return [];

    const sourceCities: Array<CityWeatherSnapshot | TopCityMeta> =
      stateCitiesWeather && stateCitiesWeather.code === selectedCode
        ? stateCitiesWeather.cities
        : (TOP_CITIES_BY_STATE[selectedCode] ?? []);

    return sourceCities.flatMap((c) => {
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
        const pillText = `${c.rank}. ${c.name} ${displayVal}`;
        return [
          {
            ...base,
            displayVal,
            fill: interpolateColor(rawMetric, activeStops, isDark, calmZero),
            isDryPrecip: isDryPrecipValue(metric, rawMetric, precipView),
            boxWidth: clamp(pillText.length * 5.6 + 18, 76, 168),
            boxHeight: 20,
          },
        ];
      }
      const pillText = `${c.rank}. ${c.name} …`;
      return [
        {
          ...base,
          displayVal: '…',
          fill: isDark ? '#38bdf8' : '#0284c7',
          isDryPrecip: false,
          boxWidth: clamp(pillText.length * 5.6 + 16, 68, 152),
          boxHeight: 18,
        },
      ];
    });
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
    referenceTimestamp,
  ]);

  const cityMarkers = useMemo<CityMarkerItem[]>(() => {
    if (cityMarkerBases.length === 0) return [];
    const offsets = layoutCityMarkerOffsets(
      cityMarkerBases.map((item) => ({
        id: item.name,
        screenX: item.px * view.zoom,
        screenY: item.py * view.zoom,
        boxWidth: item.boxWidth,
        boxHeight: item.boxHeight,
      })),
    );
    return cityMarkerBases.map((item) => ({
      ...item,
      offset: offsets[item.name] ?? { ox: 0, oy: -18 },
    }));
  }, [cityMarkerBases, view.zoom]);

  const normalizedSelectedCity = selectedCity.trim().toLowerCase();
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
    const z = view.zoom;
    const [lx, ly] = selectedGeo.labelPoint;
    const labelRect: PlacedRect = {
      left: lx * z - (selectedGeo.meta.labelOffset ? 22 : 18) * z,
      top: ly * z - (selectedGeo.meta.labelOffset ? 9 : 12) * z,
      right: lx * z + (selectedGeo.meta.labelOffset ? 22 : 18) * z,
      bottom: ly * z + (selectedGeo.meta.labelOffset ? 9 : 12) * z,
    };
    const preferredDir = selectedCityPoint[1] < ly ? -1 : 1;
    let oy = preferredDir * (boxH / 2 + 8);
    for (const dir of [preferredDir, -preferredDir]) {
      const candidateOy = dir * (boxH / 2 + 8);
      const sx = selectedCityPoint[0] * z;
      const sy = selectedCityPoint[1] * z + candidateOy;
      const rect: PlacedRect = {
        left: sx - boxW / 2,
        top: sy - boxH / 2,
        right: sx + boxW / 2,
        bottom: sy + boxH / 2,
      };
      if (rectOverlapArea(rect, labelRect) === 0) {
        oy = candidateOy;
        break;
      }
    }
    return {
      px: selectedCityPoint[0],
      py: selectedCityPoint[1],
      oy,
      boxW,
      boxH,
      label,
    };
  }, [detailedStateMode, selectedGeo, stateVisuals, selectedCityPoint, selectedCity, view.zoom]);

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

  const handleStateHover = useCallback((code: string, x: number, y: number) => {
    if (isPanningRef.current) return;
    setHoveredAlert(null);
    setHovered({ code, x, y });
  }, []);

  const handleStateLeave = useCallback((code: string) => {
    setHovered((prev) => (prev?.code === code ? null : prev));
  }, []);

  const handleStateClick = useCallback(
    (code: string) => {
      if (suppressClickRef.current || spaceHeldRef.current) return;
      onSelectState(code);
    },
    [suppressClickRef, onSelectState],
  );

  const handleAlertHover = useCallback((poly: AlertPathItem, x: number, y: number) => {
    if (isPanningRef.current) return;
    setHoveredAlert({ id: poly.id, event: poly.event, severity: poly.severity });
    const code = resolvePolygonStateCode(poly.states, x, y);
    if (code) setHovered({ code, x, y });
  }, []);

  const handleAlertLeave = useCallback((polyId: string) => {
    setHoveredAlert((prev) => (prev?.id === polyId ? null : prev));
    setHovered(null);
  }, []);

  const handleAlertClick = useCallback(
    (poly: AlertPathItem, x: number, y: number) => {
      if (suppressClickRef.current || spaceHeldRef.current) return;
      const code = resolvePolygonStateCode(poly.states, x, y);
      if (!code) return;
      if (onSelectAlertPolygon) onSelectAlertPolygon(code, poly.id);
      else onSelectState(code);
    },
    [suppressClickRef, onSelectAlertPolygon, onSelectState],
  );

  const viewModified = isViewModified(view);
  const showCitiesLoading = detailedStateMode && Boolean(selectedCode) && citiesLoading;
  const hoveredSnap = hovered ? states[hovered.code] : undefined;
  const hoveredVisual = hovered ? stateVisuals[hovered.code] : undefined;
  const hoveredSlice =
    !isPanning && hovered && hoveredSnap && hoveredVisual && hovered.code !== selectedCode
      ? hoveredVisual.slice.tempAnomalyF !== null
        ? hoveredVisual.slice
        : resolveStateSlice(hoveredSnap, timelineIndex, useTimeline, {
            stateCode: hovered.code,
            timestamp: referenceTimestamp,
            includeAnomaly: true,
          })
      : null;

  return (
    <div
      ref={viewportRef}
      className="relative h-full w-full touch-none overflow-hidden select-none lg:px-6"
      style={{
        cursor: isDragging ? 'grabbing' : spaceHeld ? 'grab' : 'default',
      }}
      onPointerDown={handlePointerDown}
      onMouseLeave={clearHover}
      onClick={() => {
        if (suppressClickRef.current || spaceHeld) return;
        if (selectedCode) onSelectState(null);
      }}
    >
      <div
        className="flex h-full w-full items-center justify-center"
        style={{ containerType: 'size' }}
      >
        <div
          ref={setStageRef}
          className={`relative w-full ${
            isPanning || isInteracting
              ? 'transition-none'
              : 'transition-transform duration-300 ease-out'
          }`}
          style={{
            width: `min(100cqw, calc(100cqh * ${MAP_WIDTH} / ${MAP_HEIGHT}))`,
            aspectRatio: `${MAP_WIDTH} / ${MAP_HEIGHT}`,
            transform: `translate(${view.pan.x}px, ${view.pan.y}px) scale(${view.zoom})`,
          }}
        >
          <MapBaseLayer
            geometries={geometries}
            states={states}
            stateVisuals={stateVisuals}
            alertsByState={alertsByState}
            alertPaths={alertPaths}
            isDark={isDark}
            zoom={view.zoom}
            selectedCode={selectedCode}
            hoveredCode={hovered?.code ?? null}
            hoveredAlertId={hoveredAlert?.id ?? null}
            detailedStateMode={detailedStateMode}
            showWeatherFx={showWeatherFx}
            isPanning={isPanning}
            isDragging={isDragging}
            spaceHeld={spaceHeld}
            onStateHover={handleStateHover}
            onStateLeave={handleStateLeave}
            onStateClick={handleStateClick}
            onAlertHover={handleAlertHover}
            onAlertLeave={handleAlertLeave}
            onAlertClick={handleAlertClick}
          />

          {overlays}

          <MapLabelLayer
            geometries={geometries}
            stateVisuals={stateVisuals}
            alertsByState={alertsByState}
            isDark={isDark}
            metric={metric}
            selectedCode={selectedCode}
            selectedGeo={selectedGeo}
            detailedStateMode={detailedStateMode}
            showWeatherFx={showWeatherFx}
            spaceHeld={spaceHeld}
            zoom={view.zoom}
            cityMarkers={cityMarkers}
            normalizedSelectedCity={normalizedSelectedCity}
            selectedCityPoint={selectedCityPoint}
            selectedPin={selectedPin}
            zoomedPrimaryPins={zoomedPrimaryPins}
            onSelectCity={onSelectCity}
            suppressClickRef={suppressClickRef}
          />
        </div>
      </div>

      {(viewModified || showCitiesLoading) && (
        <div
          className={`pointer-events-none fixed left-1/2 z-20 flex max-w-[calc(100vw-1.5rem)] -translate-x-1/2 flex-col items-center gap-2 ${
            offsetForTopBanner ? 'top-40 md:top-32' : 'top-[var(--top-bar-offset)]'
          }`}
        >
          {viewModified && (
            <button
              type="button"
              onPointerDown={(e) => e.stopPropagation()}
              onMouseEnter={clearHover}
              onClick={(e) => {
                e.stopPropagation();
                resetView();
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

      {hovered && hoveredSnap && hoveredVisual && hoveredSlice && (
        <HoverTooltip
          snapshot={hoveredSnap}
          slice={hoveredSlice}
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
