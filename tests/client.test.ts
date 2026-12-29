import { describe, expect, test } from 'bun:test';
import { type ComponentProps, createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { App, getColdLoadRetryDelayMs, shouldApplySilentRefresh } from '../src/client/App';
import { expectRejection, requestUrl } from './helpers';
import {
  ApiRequestError,
  MAX_STALE_AUTO_RETRIES,
  STALE_RETRY_DELAYS_MS,
  clearApiClientCache,
  fetchCachedApiJson,
  getStaleRetryDelayMs,
  parseCacheControlMaxAgeMs,
  resolveClientTtl,
} from '../src/client/utils/apiClient';
import { AboutModal } from '../src/client/components/AboutModal';
import { AlertsFeedPopover } from '../src/client/components/AlertsFeedPopover';
import { BroadcastDock } from '../src/client/components/BroadcastDock';
import { DrawerWeatherBackdrop } from '../src/client/components/DrawerWeatherBackdrop';
import { ExtremesBar } from '../src/client/components/ExtremesBar';
import { HourlyChart } from '../src/client/components/HourlyChart';
import { MapCanvas } from '../src/client/components/MapCanvas';
import { MetricToolbar } from '../src/client/components/MetricToolbar';
import { StateDrawer } from '../src/client/components/StateDrawer';
import { HoverTooltip } from '../src/client/components/StateTooltip';
import { SettingsMenu, TopBar } from '../src/client/components/TopBar';
import { WeatherEffectsOverlay } from '../src/client/components/WeatherEffectsOverlay';
import { WeatherIcon } from '../src/client/components/WeatherIcon';
import {
  countAlertsBySeverity,
  getUniqueSortedAlerts,
  isHighSeverityAlert,
} from '../src/client/utils/alerts';
import { clampDrawerOffset, getBaseRectFromRendered } from '../src/client/utils/drawerDrag';
import { computePngMapLayout } from '../src/client/utils/exporters';
import {
  MAP_HEIGHT,
  MAP_WIDTH,
  getUsStateGeometries,
  projectAlertFeaturePath,
  projectStateCity,
} from '../src/client/utils/mapGeometry';
import {
  DEFAULT_ZOOM,
  INITIAL_MAP_VIEW,
  KEYBOARD_PAN_FAST_STEP_PX,
  MAX_ZOOM,
  MIN_ZOOM,
  clampPan,
  clampZoom,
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
  zoomViewState,
} from '../src/client/utils/mapViewport';
import {
  COLORMAPS,
  formatMetricMapValue,
  getMetricUnitLabel,
  getNextColormapId,
  interpolateColor,
  resolveMetricStops,
  resolveStateSlice,
  stopsToCssGradient,
} from '../src/client/utils/scales';
import {
  findMatchingHourlyIndex,
  findNearestTimelineIndex,
  formatHourShort,
  formatRelativeAge,
  formatRelativeHoursOffset,
  formatTimeOnlyLabel,
  formatTimestampLabel,
} from '../src/client/utils/time';
import {
  type ShareableViewState,
  parseUrlState,
  serializeUrlState,
} from '../src/client/utils/urlState';
import { DARK_FX_PALETTE, drawLightningBolt } from '../src/client/utils/weatherCanvasPainters';
import seedHistorical from '../src/server/data/seedHistorical.json';
import { DEFAULT_HISTORICAL_PRESET } from '../src/shared/presets';
import { STATE_BY_CODE, US_STATES } from '../src/shared/states';
import { TOP_CITIES_BY_STATE } from '../src/shared/topCities';
import type {
  HourlyPoint,
  MetricLayer,
  StateCitiesWeatherResponse,
  StateDetailResponse,
  WeatherAlert,
  WeatherDatasetResponse,
} from '../src/shared/types';
import {
  type PhenomenonTelemetry,
  buildCityShowcasePhenomena,
  buildShowcasePhenomena,
  classifyWeatherPhenomenon,
  hasActiveMapFx,
} from '../src/shared/weatherPhenomena';

const STAGE = { width: 1000, height: 625 };
const dataset = seedHistorical as unknown as WeatherDatasetResponse;

const BASE_TOPBAR_PROPS: ComponentProps<typeof TopBar> = {
  mode: 'live',
  onModeChange: () => {},
  unit: 'F',
  onUnitChange: () => {},
  theme: 'dark',
  onThemeToggle: () => {},
  startDate: '2026-11-30',
  endDate: '2026-12-02',
  onSelectPreset: () => {},
  onSelectCustomDates: () => {},
  statesMeta: US_STATES,
  onSelectState: () => {},
  onRefresh: () => {},
  onOpenExport: () => {},
  onOpenTempConditions: () => {},
  isLoading: false,
  sourceLabel: 'Live Open-Meteo • Fresh',
};

const BASE_DOCK_PROPS: ComponentProps<typeof BroadcastDock> = {
  mode: 'live',
  timelineHours: ['2026-12-02T18:00Z', '2026-12-03T00:00Z', '2026-12-03T06:00Z'],
  timelineIndex: 0,
  onTimelineChange: () => {},
  isTimelinePlaying: false,
  onToggleTimelinePlay: () => {},
  timelineSpeed: 1,
  onCycleTimelineSpeed: () => {},
  showRadar: false,
  radarFrames: [],
  radarFrameIndex: 0,
  onRadarFrameChange: () => {},
  isRadarPlaying: false,
  onToggleRadarPlay: () => {},
  radarOpacity: 0.75,
  onRadarOpacityChange: () => {},
  radarLoading: false,
  showWeatherFx: true,
  timeZoneMode: 'utc',
};

const BASE_URL_STATE: ShareableViewState = {
  mode: 'live',
  startDate: DEFAULT_HISTORICAL_PRESET.startDate,
  endDate: DEFAULT_HISTORICAL_PRESET.endDate,
  presetId: DEFAULT_HISTORICAL_PRESET.id,
  selectedCode: null,
  selectedCity: '',
  detailedStateMode: false,
  metric: 'temperature',
  precipView: 'rate',
  showRadar: false,
  showWind: false,
  showWeatherFx: true,
  showAlertPolygons: true,
  timelineIndex: 0,
  liveForecastActive: false,
};

function makeHourly(overrides: Partial<HourlyPoint> = {}): HourlyPoint {
  return {
    time: '2026-11-19T12:00',
    temperatureF: 64,
    apparentTemperatureF: 63,
    dewPointF: 52,
    humidity: 60,
    precipitationMm: 0,
    precipitationProb: 0,
    windSpeedMph: 6,
    windGustMph: 11,
    windDirectionDeg: 250,
    pressureHpa: 1015,
    cloudCoverPct: 30,
    uvIndex: 3,
    weatherCode: 0,
    ...overrides,
  };
}

function makeDetail(overrides: Partial<StateDetailResponse> = {}): StateDetailResponse {
  return {
    mode: 'live',
    code: 'CA',
    name: 'California',
    city: 'San Jose',
    lat: 37.34,
    lon: -121.89,
    elevationM: 87,
    timezone: 'America/Los_Angeles',
    fetchedAt: dataset.fetchedAt,
    cached: true,
    startDate: '2026-11-15',
    endDate: '2026-11-19',
    current: dataset.states.CA!.current,
    hourly: [makeHourly()],
    daily: [],
    alerts: [],
    ...overrides,
  };
}

const SAMPLE_ALERTS: WeatherAlert[] = [
  {
    id: 'alert-minor',
    event: 'Wind Advisory',
    severity: 'Minor',
    urgency: 'Expected',
    headline: 'Gusty winds expected',
    description: 'Winds 25 to 35 mph.',
    instruction: null,
    effective: '2026-12-02T12:00:00Z',
    expires: '2026-12-03T00:00:00Z',
    areaDesc: 'Northern Plains',
    states: ['ND'],
  },
  {
    id: 'alert-extreme',
    event: 'Tornado Warning',
    severity: 'Extreme',
    urgency: 'Immediate',
    headline: 'Tornado Warning for TX/OK border',
    description: 'Large and dangerous tornado spotted on radar.',
    instruction: 'Take shelter immediately.',
    effective: '2026-12-02T18:00:00Z',
    expires: '2026-12-02T19:00:00Z',
    areaDesc: 'Cooke, TX; Love, OK',
    states: ['TX', 'OK'],
  },
  {
    id: 'alert-severe',
    event: 'Severe Thunderstorm Warning',
    severity: 'Severe',
    urgency: 'Immediate',
    headline: 'Severe Thunderstorm Warning',
    description: '60 mph wind gusts and quarter size hail.',
    instruction: 'Move indoors.',
    effective: '2026-12-02T17:30:00Z',
    expires: '2026-12-02T18:30:00Z',
    areaDesc: 'Dallas County',
    states: ['TX'],
  },
];

describe('Viewport, Geometry, URL State & Client Helpers', () => {
  test('clamps zoom/pan, focuses states, handles shortcuts, drag bounds, and alert polygon rewinding', () => {
    expect(clampZoom(0.2)).toBe(MIN_ZOOM);
    expect(clampZoom(20)).toBe(MAX_ZOOM);
    expect(clampZoom(Number.NaN)).toBe(DEFAULT_ZOOM);
    expect(clampPan({ x: 5000, y: -5000 }, 1, STAGE)).toEqual({ x: 550, y: -343.75 });
    expect(isViewModified(INITIAL_MAP_VIEW)).toBe(false);
    expect(isViewModified(panByOffset(INITIAL_MAP_VIEW, 140, -60, STAGE))).toBe(true);
    expect(getWheelZoomFactor(-100, 0, false)).toBeGreaterThan(1.1);
    expect(zoomViewState(INITIAL_MAP_VIEW, 2, STAGE, { focalOffset: { x: 150, y: -100 } })).toEqual(
      {
        zoom: 2,
        pan: { x: -150, y: 100 },
      },
    );

    const pannedAt1x = { zoom: 1, pan: { x: -200, y: 50 } };
    const zoomedIn = zoomViewState(pannedAt1x, 2, STAGE, { preservePanAtMinZoom: true });
    expect(zoomViewState(zoomedIn, 1, STAGE, { preservePanAtMinZoom: true })).toEqual(pannedAt1x);
    expect(zoomViewState(zoomedIn, 1, STAGE, { preservePanAtMinZoom: false })).toEqual(
      INITIAL_MAP_VIEW,
    );

    const geometries = getUsStateGeometries();
    expect(geometries).toHaveLength(50);
    const caGeo = geometries.find((g) => g.meta.code === 'CA')!;
    const caFocus = computeStateFocusView({
      bounds: caGeo.bounds,
      mapWidth: MAP_WIDTH,
      mapHeight: MAP_HEIGHT,
      stageSize: STAGE,
      viewportSize: { width: 1280, height: 700 },
      rightInsetPx: 436,
      fillRatio: 0.56,
      maxZoom: 3.6,
    });
    expect(caFocus.zoom).toBeGreaterThanOrEqual(1.6);
    const caCx = ((caGeo.bounds[0][0] + caGeo.bounds[1][0]) / 2 / MAP_WIDTH - 0.5) * STAGE.width;
    expect(
      Math.abs(1280 / 2 + caFocus.pan.x + caFocus.zoom * caCx - (1280 - 436) / 2),
    ).toBeLessThan(1);

    const riGeo = geometries.find((g) => g.meta.code === 'RI')!;
    expect(
      computeStateFocusView({
        bounds: riGeo.bounds,
        mapWidth: MAP_WIDTH,
        mapHeight: MAP_HEIGHT,
        stageSize: STAGE,
        viewportSize: { width: 1280, height: 700 },
        rightInsetPx: 436,
        fillRatio: 0.56,
        maxZoom: 3.6,
      }).zoom,
    ).toBe(3.6);

    expect(isEditableTarget({ tagName: 'INPUT' } as unknown as EventTarget)).toBe(true);
    expect(isInteractiveTarget({ tagName: 'BUTTON' } as unknown as EventTarget)).toBe(true);
    expect(isSpaceKey({ key: ' ', code: 'Space' })).toBe(true);
    expect(getArrowPanDelta({ key: 'ArrowUp', shiftKey: true })).toEqual({
      x: 0,
      y: KEYBOARD_PAN_FAST_STEP_PX,
    });
    expect(getZoomShortcutAction({ key: '0' })).toBe('reset');
    expect(getZoomShortcutAction({ key: '=', metaKey: true })).toBeNull();

    const pngLayout = computePngMapLayout();
    expect(pngLayout.viewBox).toBe(`0 0 ${MAP_WIDTH} ${MAP_HEIGHT}`);
    expect(pngLayout.canvasX).toBeCloseTo(pngLayout.svgX, 6);
    expect(pngLayout.canvasW).toBeCloseTo(MAP_WIDTH * pngLayout.scale, 6);
    expect(pngLayout.canvasH).toBeCloseTo(MAP_HEIGHT * pngLayout.scale, 6);

    const offsets = layoutCityMarkerOffsets([
      { id: 'Los Angeles', screenX: 200, screenY: 300, boxWidth: 100, boxHeight: 20 },
      { id: 'Long Beach', screenX: 204, screenY: 305, boxWidth: 100, boxHeight: 20 },
    ]);
    expect(offsets['Los Angeles']).not.toEqual(offsets['Long Beach']);

    const baseRect = getBaseRectFromRendered(
      { left: 648, top: 140, width: 420, height: 600 },
      { x: -200, y: 60 },
    );
    expect(baseRect).toEqual({ left: 848, top: 80, width: 420, height: 600 });
    expect(
      clampDrawerOffset({ x: -1200, y: -300 }, baseRect, { width: 1280, height: 800 }),
    ).toEqual({ x: -840, y: -72 });
    expect(clampDrawerOffset({ x: 300, y: 400 }, baseRect, { width: 1280, height: 800 })).toEqual({
      x: 4,
      y: 112,
    });

    const laPoint = projectStateCity('CA', 'Los Angeles')!;
    expect(projectStateCity('CA', '')).toEqual(laPoint);
    expect(projectStateCity('CA', 'Unknown City')).toEqual(laPoint);
    expect(projectStateCity('ZZ', 'Nowhere')).toBeNull();

    const ccwPath = projectAlertFeaturePath({
      type: 'Feature',
      geometry: {
        type: 'Polygon',
        coordinates: [
          [
            [-119, 34],
            [-118, 34],
            [-118, 35],
            [-119, 35],
            [-119, 34],
          ],
        ],
      },
      properties: { id: 'ccw' },
    });
    const cwPath = projectAlertFeaturePath({
      type: 'Feature',
      geometry: {
        type: 'Polygon',
        coordinates: [
          [
            [-119, 34],
            [-119, 35],
            [-118, 35],
            [-118, 34],
            [-119, 34],
          ],
        ],
      },
      properties: { id: 'cw' },
    });
    expect(ccwPath).toBeTruthy();
    expect(ccwPath).toBe(cwPath);
    expect(ccwPath).not.toContain('-94.4,0.36');

    const rfcHolePath = projectAlertFeaturePath({
      type: 'Feature',
      geometry: {
        type: 'Polygon',
        coordinates: [
          [
            [-119, 34],
            [-117, 34],
            [-117, 36],
            [-119, 36],
            [-119, 34],
          ],
          [
            [-118.5, 34.5],
            [-118.5, 35.5],
            [-117.5, 35.5],
            [-117.5, 34.5],
            [-118.5, 34.5],
          ],
        ],
      },
      properties: { id: 'hole' },
    });
    expect(rfcHolePath?.match(/Z/g)).toHaveLength(2);
    expect(
      projectAlertFeaturePath({
        type: 'Feature',
        geometry: { type: 'Point', coordinates: [-119, 34] },
        properties: {},
      }),
    ).toBeNull();

    let deeplyNested: { type: string; coordinates?: unknown; geometries?: unknown } = {
      type: 'Polygon',
      coordinates: [
        [
          [-119, 34],
          [-118, 34],
          [-118, 35],
          [-119, 35],
          [-119, 34],
        ],
      ],
    };
    for (let i = 0; i < 6; i++)
      deeplyNested = { type: 'GeometryCollection', geometries: [deeplyNested] };
    expect(
      projectAlertFeaturePath({ type: 'Feature', geometry: deeplyNested, properties: {} }),
    ).toBeNull();
  });

  test('round-trips shareable URL state and rejects invalid or prototype-polluting query params', () => {
    expect(serializeUrlState(BASE_URL_STATE)).toBe('');
    expect(parseUrlState('')).toEqual({});

    const liveQuery = serializeUrlState({
      ...BASE_URL_STATE,
      selectedCode: 'ca',
      selectedCity: 'San Francisco',
      detailedStateMode: true,
      metric: 'precipitation',
      precipView: 'chance',
      showRadar: true,
      showWind: true,
      showWeatherFx: false,
      showAlertPolygons: false,
      timelineIndex: 18,
      liveForecastActive: true,
    });
    expect(parseUrlState(liveQuery)).toEqual({
      selectedCode: 'CA',
      selectedCity: 'San Francisco',
      detailedStateMode: true,
      metric: 'precipitation',
      precipView: 'chance',
      showRadar: true,
      showWind: true,
      showWeatherFx: false,
      showAlertPolygons: false,
      timelineIndex: 18,
    });

    expect(serializeUrlState({ ...BASE_URL_STATE, metric: 'temperatureAnomaly' })).toBe(
      '?metric=temperatureAnomaly',
    );
    expect(
      serializeUrlState({ ...BASE_URL_STATE, selectedCode: 'CA', selectedCity: 'Los Angeles' }),
    ).toBe('?state=CA');

    const presetQuery = serializeUrlState({
      ...BASE_URL_STATE,
      mode: 'historical',
      presetId: 'feb-2021-freeze',
      startDate: '2021-02-14',
      endDate: '2021-02-17',
      showWeatherFx: false,
      timelineIndex: 14,
    });
    expect(presetQuery).toBe('?mode=historical&preset=feb-2021-freeze');
    expect(parseUrlState(presetQuery)).toEqual({
      mode: 'historical',
      presetId: 'feb-2021-freeze',
      startDate: '2021-02-14',
      endDate: '2021-02-17',
    });

    const customHistQuery = serializeUrlState({
      ...BASE_URL_STATE,
      mode: 'historical',
      presetId: undefined,
      startDate: '2022-07-10',
      endDate: '2022-07-12',
      showWeatherFx: true,
      timelineIndex: 9,
    });
    expect(customHistQuery).toBe('?mode=historical&start=2022-07-10&end=2022-07-12&fx=1&t=9');
    expect(parseUrlState(customHistQuery)).toEqual({
      mode: 'historical',
      startDate: '2022-07-10',
      endDate: '2022-07-12',
      showWeatherFx: true,
      timelineIndex: 9,
    });

    expect(parseUrlState('?state=__proto__&city=Hack&detail=1')).toEqual({});
    expect(parseUrlState('?state=toString&metric=constructor')).toEqual({});
    expect(parseUrlState('?state=ca&city=san+diego')).toEqual({
      selectedCode: 'CA',
      selectedCity: 'San Diego',
    });
    expect(parseUrlState('?mode=historical&start=1930-01-01&end=1930-01-02')).toEqual({
      mode: 'historical',
    });
    expect(parseUrlState('?mode=historical&start=2022-05-10&end=2022-05-01')).toEqual({
      mode: 'historical',
    });
    expect(parseUrlState('?mode=historical&start=2022-05-01&end=2022-05-20')).toEqual({
      mode: 'historical',
    });
    expect(parseUrlState('?mode=historical&start=2022-05-01')).toEqual({
      mode: 'historical',
      startDate: '2022-05-01',
      endDate: '2022-05-01',
    });
    expect(parseUrlState('?mode=historical&metric=precipitation&precip=chance')).toEqual({
      mode: 'historical',
      metric: 'precipitation',
    });
    expect(parseUrlState('?t=-5')).toEqual({});
    expect(parseUrlState('?t=999999')).toEqual({});
  });

  test('resolves scales, colormaps, forecast/timezone helpers, alerts sorting, and client fetch cache TTLs', async () => {
    expect(resolveMetricStops('temperature', 'viridis', false)[0]?.rgb).toEqual([68, 1, 84]);
    expect(resolveMetricStops('temperature', 'viridis', true)[0]?.rgb).toEqual([253, 231, 37]);
    expect(
      interpolateColor(0, resolveMetricStops('precipitation', 'default', true), true, true),
    ).toBe('rgb(24, 34, 52)');
    expect(resolveMetricStops('precipitation', 'default', false, 'F', 'rate')[4]?.label).toBe(
      '0.39+',
    );
    expect(resolveMetricStops('precipitation', 'default', false, 'F', 'total')[4]?.label).toBe(
      '2+',
    );
    expect(resolveMetricStops('precipitation', 'default', false, 'F', 'chance')[2]?.label).toBe(
      '50%',
    );
    expect(resolveMetricStops('temperatureAnomaly', 'default', false, 'F')[0]?.label).toBe('-30°');
    expect(resolveMetricStops('temperatureAnomaly', 'default', false, 'C')[6]?.label).toBe('+17°+');
    expect(getMetricUnitLabel('temperatureAnomaly', 'C')).toBe('Δ°C');
    expect(formatMetricMapValue('temperatureAnomaly', -18, 'C')).toBe('-10°');
    expect(formatMetricMapValue('precipitation', 0.1, 'F', 'rate')).toBe('<0.01');
    expect(formatMetricMapValue('temperature', Number.NaN, 'F')).toBe('—');
    expect(getNextColormapId(COLORMAPS[COLORMAPS.length - 1]!.id)).toBe('default');

    expect(formatTimestampLabel('2026-11-30T20:06:25.123Z', 'utc')).toBe('Nov 30, 20:06 UTC');
    expect(formatTimestampLabel('2026-11-30T20:06:25.123Z', 'local', 'America/Los_Angeles')).toBe(
      'Nov 30, 12:06 PM PST',
    );
    expect(formatTimestampLabel('2026-11-30T20:06:25.123Z', 'local', 'Invalid/Zone')).toContain(
      'Nov 30',
    );
    expect(formatTimeOnlyLabel('2026-11-30T20:05:00Z', 'utc')).toBe('20:05 UTC');
    expect(formatHourShort('2026-11-30T00:00Z')).toBe('12a');
    expect(formatHourShort('2026-11-30T15:00Z')).toBe('3p');
    expect(formatHourShort('')).toBe('');
    expect(formatHourShort('2026-11-15')).toBe('');
    expect(formatHourShort('2026-11-15T99:00')).toBe('99:00');
    expect(formatRelativeAge('2026-11-30T20:00:00Z', Date.parse('2026-11-30T20:08:00Z'))).toBe(
      '8m ago',
    );

    const timeline = [
      '2026-12-02T18:00Z',
      '2026-12-02T20:00Z',
      '2026-12-02T22:00Z',
      '2026-12-03T06:00Z',
    ];
    expect(findNearestTimelineIndex(timeline, '2026-12-02T20:40:00Z')).toBe(1);
    expect(findNearestTimelineIndex(timeline, '2026-12-02T21:15:00Z')).toBe(2);
    expect(formatRelativeHoursOffset('2026-12-02T20:00Z', '2026-12-02T20:20:00Z')).toBe('Now');
    expect(formatRelativeHoursOffset('2026-12-03T02:00Z', '2026-12-02T20:00:00Z')).toBe('+6h');
    expect(formatRelativeHoursOffset('2026-12-02T16:00Z', '2026-12-02T20:00:00Z')).toBe('-4h');

    const dayHourly = Array.from({ length: 24 }, (_, h) =>
      makeHourly({ time: `2026-12-02T${String(h).padStart(2, '0')}:00`, temperatureF: 50 + h }),
    );
    expect(findMatchingHourlyIndex(dayHourly, '2026-12-03T06:00Z', 'America/Los_Angeles')).toBe(22);
    expect(findMatchingHourlyIndex(dayHourly, '2026-12-03T02:00Z', 'America/New_York')).toBe(21);
    expect(findMatchingHourlyIndex(dayHourly, '2026-12-03T04:00Z', 'Pacific/Honolulu')).toBe(18);
    expect(
      findMatchingHourlyIndex(dayHourly, '2026-12-02T04:00Z', 'America/Los_Angeles'),
    ).toBeNull();

    const uniqueAlerts = getUniqueSortedAlerts({
      ND: [SAMPLE_ALERTS[0]!],
      TX: [SAMPLE_ALERTS[2]!, SAMPLE_ALERTS[1]!],
      OK: [SAMPLE_ALERTS[1]!],
    });
    expect(uniqueAlerts.map((a) => a.id)).toEqual(['alert-extreme', 'alert-severe', 'alert-minor']);
    expect(countAlertsBySeverity(uniqueAlerts)).toEqual({ total: 3, severeOrExtreme: 2 });
    expect(isHighSeverityAlert(SAMPLE_ALERTS[1]!)).toBe(true);
    expect(isHighSeverityAlert(SAMPLE_ALERTS[0]!)).toBe(false);

    const caSlice = resolveStateSlice(dataset.states.CA!, 38, true, {
      stateCode: 'CA',
      timestamp: dataset.timelineHours[38],
      includeAnomaly: true,
    });
    expect(caSlice.precipitationTotalMm).toBeGreaterThan(15);
    expect(caSlice.tempAnomalyF).not.toBeNull();

    expect(parseCacheControlMaxAgeMs('public, max-age=180')).toBe(180_000);
    expect(parseCacheControlMaxAgeMs('no-store')).toBe(0);
    expect(resolveClientTtl(180_000, { stale: true }, 'no-store')).toBe(0);
    expect(resolveClientTtl(null, { mode: 'historical' }, 'public, max-age=86400')).toBeNull();
    expect(resolveClientTtl(null, { mode: 'historical' }, 'public, max-age=180')).toBe(180_000);
    expect(resolveClientTtl(null, { warnings: ['partial-data'] }, 'public, max-age=180')).toBe(
      60_000,
    );
    expect(
      resolveClientTtl(
        120_000,
        { fallback: true, warnings: ['radar-fallback'] },
        'public, max-age=120',
      ),
    ).toBe(30_000);
    expect(resolveClientTtl(180_000, { warnings: ['aq-unavailable'] }, 'public, max-age=180')).toBe(
      60_000,
    );
    expect(resolveClientTtl(180_000, { ok: true }, 'public, max-age=45')).toBe(45_000);
    expect(getStaleRetryDelayMs(-1)).toBe(STALE_RETRY_DELAYS_MS[0]);
    expect(getStaleRetryDelayMs(1)).toBe(60_000);
    expect(getStaleRetryDelayMs(MAX_STALE_AUTO_RETRIES)).toBe(120_000);
    expect(interpolateColor(50, [], false)).toBe('rgb(226, 232, 240)');
    expect(clampPan({ x: Number.NaN, y: -0.01 }, Number.NaN, { width: 1000, height: 625 })).toEqual(
      { x: 0, y: 0 },
    );
    expect(Object.is(clampPan({ x: -0.01, y: 0 }, 1, { width: 1000, height: 625 }).x, -0)).toBe(
      false,
    );
    expect(
      serializeUrlState({
        mode: 'live',
        startDate: '2026-11-15',
        endDate: '2026-11-19',
        selectedCode: null,
        selectedCity: '',
        detailedStateMode: false,
        metric: 'temperature',
        precipView: 'rate',
        showRadar: false,
        showWind: false,
        showWeatherFx: true,
        showAlertPolygons: true,
        timelineIndex: Number.NaN,
        liveForecastActive: true,
      }),
    ).not.toContain('NaN');
    const nyFallBack = [
      { time: '2026-11-01T00:00' },
      { time: '2026-11-01T01:00' },
      { time: '2026-11-01T01:00' },
      { time: '2026-11-01T02:00' },
    ];
    expect(findMatchingHourlyIndex(nyFallBack, '2026-11-01T05:00Z', 'America/New_York')).toBe(1);
    expect(findMatchingHourlyIndex(nyFallBack, '2026-11-01T06:00Z', 'America/New_York')).toBe(2);
    expect(getColdLoadRetryDelayMs(new ApiRequestError('rate limited', 503, 30_000))).toBeNull();
    expect(getColdLoadRetryDelayMs(new ApiRequestError('rate limited', 503, 3_000))).toBe(3_000);
    expect(getColdLoadRetryDelayMs(new ApiRequestError('timeout', 504))).toBe(1_500);
    expect(getColdLoadRetryDelayMs(new ApiRequestError('bad', 400))).toBeNull();

    const freshSnap = {
      ...dataset,
      fetchedAt: '2026-12-01T18:00:00Z',
      stale: undefined,
      warnings: undefined,
    };
    const staleSameTime: WeatherDatasetResponse = {
      ...freshSnap,
      stale: true,
      warnings: ['stale-cache'],
    };
    const staleNewerTime: WeatherDatasetResponse = {
      ...staleSameTime,
      fetchedAt: '2026-12-01T18:15:00Z',
    };
    expect(shouldApplySilentRefresh(freshSnap, staleSameTime)).toBe(true);
    expect(shouldApplySilentRefresh(staleSameTime, staleSameTime)).toBe(false);
    expect(shouldApplySilentRefresh(staleSameTime, staleNewerTime)).toBe(true);
    expect(shouldApplySilentRefresh(staleSameTime, freshSnap)).toBe(true);

    const origFetch = globalThis.fetch;
    const calls: Array<{ url: string; cache?: RequestCache }> = [];
    let replyMode: 'fresh' | 'stale' | 'bad-json' | 'rate-limit' = 'fresh';
    globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: requestUrl(input), cache: init?.cache });
      if (replyMode === 'bad-json')
        return Promise.resolve(new Response('<html>502</html>', { status: 200 }));
      if (replyMode === 'rate-limit') {
        return Promise.resolve(
          Response.json(
            { error: 'rate limited' },
            { status: 503, headers: { 'Retry-After': '12' } },
          ),
        );
      }
      if (replyMode === 'stale') {
        return Promise.resolve(
          Response.json(
            { ok: true, stale: true, warnings: ['stale-cache'] },
            { headers: { 'Cache-Control': 'no-store' } },
          ),
        );
      }
      return Promise.resolve(
        Response.json(
          { ok: true, seq: calls.length },
          { headers: { 'Cache-Control': 'public, max-age=120' } },
        ),
      );
    }) as unknown as typeof fetch;

    try {
      const testUrl = '/api/test-client-cache';
      expect((await fetchCachedApiJson<{ seq: number }>(testUrl, { ttlMs: 180_000 })).seq).toBe(1);
      expect((await fetchCachedApiJson<{ seq: number }>(testUrl, { ttlMs: 180_000 })).seq).toBe(1);
      expect(calls).toHaveLength(1);

      replyMode = 'stale';
      expect(
        (
          await fetchCachedApiJson<{ stale?: boolean }>(testUrl, {
            ttlMs: 180_000,
            forceRefresh: true,
          })
        ).stale,
      ).toBe(true);
      expect(calls[1]).toEqual({ url: `${testUrl}?refresh=1`, cache: 'no-store' });

      replyMode = 'fresh';
      expect((await fetchCachedApiJson<{ seq: number }>(testUrl, { ttlMs: 180_000 })).seq).toBe(3);

      replyMode = 'bad-json';
      expect(
        String(await expectRejection(fetchCachedApiJson('/api/test-bad-json', { ttlMs: 60_000 }))),
      ).toMatch(/Invalid JSON/);

      replyMode = 'rate-limit';
      expect(
        await expectRejection(fetchCachedApiJson('/api/test-rate-limit', { ttlMs: 60_000 })),
      ).toMatchObject({
        name: 'ApiRequestError',
        status: 503,
        retryAfterMs: 12_000,
      });

      // Concurrent uncached callers share one in-flight fetch; aborting one rejects only that caller
      replyMode = 'fresh';
      const callsBeforeCoalesce = calls.length;
      const ac = new AbortController();
      let resolveFetch!: (res: Response) => void;
      globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
        calls.push({ url: requestUrl(input), cache: init?.cache });
        return new Promise<Response>((r) => {
          resolveFetch = r;
        });
      }) as unknown as typeof fetch;

      const p1 = fetchCachedApiJson<{ ok: boolean }>('/api/test-coalesce', {
        ttlMs: 60_000,
        signal: ac.signal,
      });
      const p2 = fetchCachedApiJson<{ ok: boolean }>('/api/test-coalesce', { ttlMs: 60_000 });
      expect(calls.length - callsBeforeCoalesce).toBe(1);
      ac.abort();
      await expectRejection(p1);
      resolveFetch(Response.json({ ok: true }));
      expect((await p2).ok).toBe(true);

      const preAborted = new AbortController();
      preAborted.abort();
      const abortCallsBefore = calls.length;
      expect(
        await expectRejection(
          fetchCachedApiJson<{ ok: boolean }>('/api/test-preabort', { signal: preAborted.signal }),
        ),
      ).toMatchObject({ name: 'AbortError' });
      expect(calls.length).toBe(abortCallsBefore);

      // Slower non-refresh fetch resolving after forceRefresh must not overwrite newer cached data
      let resolveSlow!: (res: Response) => void;
      globalThis.fetch = ((input: RequestInfo | URL) => {
        if (requestUrl(input).includes('refresh=1')) {
          return Promise.resolve(
            Response.json({ v: 'fresh' }, { headers: { 'Cache-Control': 'public, max-age=120' } }),
          );
        }
        return new Promise<Response>((r) => {
          resolveSlow = r;
        });
      }) as unknown as typeof fetch;
      const slowOld = fetchCachedApiJson<{ v: string }>('/api/test-race', { ttlMs: 60_000 });
      expect(
        (
          await fetchCachedApiJson<{ v: string }>('/api/test-race', {
            ttlMs: 60_000,
            forceRefresh: true,
          })
        ).v,
      ).toBe('fresh');
      resolveSlow(
        Response.json({ v: 'stale-old' }, { headers: { 'Cache-Control': 'public, max-age=120' } }),
      );
      await slowOld;
      expect((await fetchCachedApiJson<{ v: string }>('/api/test-race', { ttlMs: 60_000 })).v).toBe(
        'fresh',
      );
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});

describe('Weather Phenomena & FX', () => {
  test('classifies WMO codes, ERA5 upgrades, prioritized alerts, showcase sets, and FX renderers', () => {
    const classify = (
      overrides: Partial<PhenomenonTelemetry>,
      alerts?: WeatherAlert[],
      metric?: MetricLayer,
    ) =>
      classifyWeatherPhenomenon(
        {
          weatherCode: 0,
          precipitationMm: 0,
          temperatureF: 62,
          windSpeedMph: 6,
          windDirectionDeg: 225,
          ...overrides,
        },
        alerts,
        metric,
      );
    const makeAlert = (
      event: string,
      severity: WeatherAlert['severity'] = 'Severe',
    ): WeatherAlert => ({
      ...SAMPLE_ALERTS[1]!,
      id: `alert-${event}`,
      event,
      severity,
      headline: event,
      description: event,
    });

    const cases: Array<[string, ReturnType<typeof classify>]> = [
      ['rain', classify({ weatherCode: 63, precipitationMm: 2.5 })],
      ['drizzle', classify({ weatherCode: 51, precipitationMm: 0.2 })],
      ['fog', classify({ weatherCode: 45 })],
      ['thunderstorm', classify({ weatherCode: 95, precipitationMm: 4, temperatureF: 74 })],
      ['hail', classify({ weatherCode: 99, precipitationMm: 8, temperatureF: 70 })],
      [
        'blizzard',
        classify({ weatherCode: 73, precipitationMm: 1.5, temperatureF: 18, windSpeedMph: 28 }),
      ],
      [
        'snow',
        classify({ weatherCode: 3, precipitationMm: 1.0, temperatureF: 20, windSpeedMph: 8 }),
      ],
      [
        'blizzard',
        classify({ weatherCode: 3, precipitationMm: 1.0, temperatureF: 20, windSpeedMph: 26 }),
      ],
      [
        'freezing-rain',
        classify({ weatherCode: 3, precipitationMm: 0.4, temperatureF: 31, windSpeedMph: 10 }),
      ],
      [
        'snow',
        classify({ weatherCode: 73, precipitationMm: 1.5, temperatureF: 24, windSpeedMph: 9 }),
      ],
      [
        'freezing-rain',
        classify({ weatherCode: 61, precipitationMm: 1.2, temperatureF: 29, windSpeedMph: 14 }),
      ],
      [
        'thunderstorm',
        classify({ weatherCode: 65, precipitationMm: 7.2, temperatureF: 76, windSpeedMph: 18 }),
      ],
      [
        'cyclone',
        classify({ weatherCode: 65, precipitationMm: 9, temperatureF: 55, windSpeedMph: 45 }),
      ],
      [
        'cyclone',
        classify({ weatherCode: 3 }, [
          makeAlert('Dense Fog Advisory', 'Minor'),
          makeAlert('Tornado Warning', 'Extreme'),
        ]),
      ],
      [
        'hail',
        classify({ weatherCode: 63, precipitationMm: 3 }, [
          makeAlert('Severe Thunderstorm Warning (Large Hail)'),
        ]),
      ],
      ['heat', classify({ temperatureF: 103 }, undefined, 'temperature')],
      ['frost', classify({ temperatureF: -4 }, undefined, 'temperature')],
      ['aqi', classify({ usAqi: 165 }, undefined, 'aqi')],
      ['uv', classify({ uvIndex: 10.5 }, undefined, 'uvIndex')],
    ];
    for (const [expected, result] of cases) {
      expect(result.phenomenon).toBe(expected as never);
    }

    expect(hasActiveMapFx('cloudy', 'precipitation')).toBe(false);
    expect(hasActiveMapFx('cloudy', 'temperature')).toBe(true);
    expect(hasActiveMapFx('rain', 'precipitation')).toBe(true);

    const showcase = buildShowcasePhenomena(dataset.states);
    expect(Object.keys(showcase)).toHaveLength(50);
    const activeTypes = new Set(Object.values(showcase).map((s) => s.phenomenon));
    for (const p of [
      'rain',
      'fog',
      'blizzard',
      'hail',
      'thunderstorm',
      'cyclone',
      'heat',
      'frost',
      'uv',
      'aqi',
    ] as const) {
      expect(activeTypes.has(p)).toBe(true);
    }
    expect(
      Object.keys(
        buildCityShowcasePhenomena([
          { rank: 1, name: 'Los Angeles' },
          { rank: 2, name: 'San Diego' },
        ]),
      ),
    ).toEqual(['Los Angeles', 'San Diego']);

    expect(
      renderToStaticMarkup(createElement(WeatherIcon, { code: 63, animated: true })),
    ).toContain('ws-anim-rain');
    expect(renderToStaticMarkup(createElement(WeatherIcon, { code: 99 }))).not.toContain(
      'ws-anim-',
    );
    let alpha = 0.4;
    const alphaWrites: number[] = [];
    const mockCtx = {
      get globalAlpha() {
        return alpha;
      },
      set globalAlpha(v: number) {
        alpha = v;
        alphaWrites.push(v);
      },
      save() {},
      restore() {},
      beginPath() {},
      moveTo() {},
      lineTo() {},
      stroke() {},
    } as unknown as CanvasRenderingContext2D;
    drawLightningBolt(
      mockCtx,
      [{ x1: 0, y1: 0, x2: 1, y2: 2, isBranch: false }],
      1,
      1,
      DARK_FX_PALETTE,
      true,
    );
    expect(alphaWrites.every((a) => a <= 0.4 + 1e-9)).toBe(true);
    expect(
      renderToStaticMarkup(createElement(DrawerWeatherBackdrop, { phenomenon: 'thunderstorm' })),
    ).toContain('ws-anim-sheet-flash');
    expect(
      renderToStaticMarkup(
        createElement(WeatherEffectsOverlay, {
          visible: false,
          states: dataset.states,
          metric: 'precipitation',
          timelineIndex: 30,
          useTimeline: true,
          isDark: false,
          showcase: false,
        }),
      ),
    ).toBe('');
    expect(
      renderToStaticMarkup(
        createElement(WeatherEffectsOverlay, {
          visible: true,
          states: dataset.states,
          metric: 'precipitation',
          timelineIndex: 30,
          useTimeline: true,
          isDark: true,
          showcase: true,
        }),
      ),
    ).toContain(`width="${MAP_WIDTH * 2}"`);
    expect(
      renderToStaticMarkup(
        createElement(MapCanvas, {
          states: dataset.states,
          metric: 'precipitation',
          unit: 'F',
          isDark: false,
          timelineIndex: 30,
          useTimeline: true,
          selectedCode: null,
          detailedStateMode: true,
          onSelectState: () => {},
          showWeatherFx: true,
          statePhenomena: showcase,
        }),
      ),
    ).toContain('ws-anim-vortex');
  });
});

describe('Client UI Smoke Tests', () => {
  test('renders TopBar, SettingsMenu, ExtremesBar, MetricToolbar, AlertsFeedPopover, BroadcastDock, and initial loading state', () => {
    const initialAppHtml = renderToStaticMarkup(createElement(App));
    expect(initialAppHtml).toContain('role="status"');
    expect(initialAppHtml).toContain('role="progressbar"');
    expect(initialAppHtml).toContain('aria-label="Loading live 50-state weather..."');
    expect(initialAppHtml).toContain('Loading 50-state weather map...');
    expect(initialAppHtml).toMatch(
      /aria-pressed="true"[^>]*title="Toggle animated Weather FX on map \(A\)"/,
    );
    expect(initialAppHtml).toContain('aria-label="Live mode"');
    expect(initialAppHtml).toContain('aria-label="Settings"');
    expect(initialAppHtml).toContain('aria-label="About"');
    expect(initialAppHtml).not.toContain('id="about-modal-title"');
    expect(initialAppHtml).not.toContain('aria-label="Reset map view"');

    const liveIso = '2026-11-30T20:06:25.123Z';
    const topBarHtml = renderToStaticMarkup(
      createElement(TopBar, {
        ...BASE_TOPBAR_PROPS,
        sourceLabel: 'Live Open-Meteo • Stale',
        liveTimestamp: liveIso,
        isCached: true,
        isStale: true,
        timeZoneMode: 'utc',
        onTimeZoneModeChange: () => {},
        onOpenAbout: () => {},
        aboutOpen: true,
        exportOpen: false,
      }),
    );
    expect(topBarHtml).toContain('Nov 30, 20:06 UTC');
    expect(topBarHtml).toContain('Stale cache');
    expect(topBarHtml).toContain('aria-label="Retry live weather refresh"');
    expect(topBarHtml).toContain('Click to retry');
    expect(topBarHtml).not.toContain('aria-label="Reset map view"');
    expect(topBarHtml).toContain('aria-label="About" aria-expanded="true" aria-haspopup="dialog"');

    expect(
      renderToStaticMarkup(createElement(AboutModal, { open: false, onClose: () => {} })),
    ).toBe('');
    const aboutModalHtml = renderToStaticMarkup(
      createElement(AboutModal, { open: true, onClose: () => {} }),
    );
    expect(aboutModalHtml).toContain('role="dialog"');
    expect(aboutModalHtml).toContain('aria-modal="true"');
    expect(aboutModalHtml).toContain('About US Weather Station');
    expect(aboutModalHtml).toContain('Open-Meteo');
    expect(aboutModalHtml).toContain('NOAA / National Weather Service (NWS)');
    expect(aboutModalHtml).toContain('Primary Cities (50 States)');
    expect(aboutModalHtml).not.toContain('Cheyenne');

    const aboutExpandedHtml = renderToStaticMarkup(
      createElement(AboutModal, {
        open: true,
        onClose: () => {},
        initialPrimaryCitiesOpen: true,
        onSelectState: () => {},
      }),
    );
    expect(aboutExpandedHtml).toContain('Los Angeles');
    expect(aboutExpandedHtml).toContain('Cheyenne');
    expect(aboutExpandedHtml.indexOf('Missouri')).toBeLessThan(
      aboutExpandedHtml.indexOf('Montana'),
    );

    const healthyTopBarHtml = renderToStaticMarkup(
      createElement(TopBar, {
        ...BASE_TOPBAR_PROPS,
        liveTimestamp: liveIso,
      }),
    );
    expect(healthyTopBarHtml).not.toContain('aria-label="Retry live weather refresh"');

    const loadingStaleTopBarHtml = renderToStaticMarkup(
      createElement(TopBar, {
        ...BASE_TOPBAR_PROPS,
        sourceLabel: 'Live Open-Meteo • Stale',
        liveTimestamp: liveIso,
        isStale: true,
        isLoading: true,
      }),
    );
    expect(loadingStaleTopBarHtml).toContain('animate-spin');
    expect(loadingStaleTopBarHtml).toContain('disabled=""');

    const liveSettings = renderToStaticMarkup(
      createElement(SettingsMenu, {
        mode: 'live',
        unit: 'F',
        onUnitChange: () => {},
        theme: 'dark',
        onThemeToggle: () => {},
        timeZoneMode: 'local',
        onTimeZoneModeChange: () => {},
        metric: 'temperature',
        precipView: 'rate',
        colormap: 'default',
        onColormapChange: () => {},
        reverseColormap: false,
        onToggleReverseColormap: () => {},
        isLoading: false,
        onRefresh: () => {},
      }),
    );
    expect(liveSettings).toContain('Refresh Live Data');
    expect(
      renderToStaticMarkup(
        createElement(SettingsMenu, {
          mode: 'historical',
          unit: 'F',
          onUnitChange: () => {},
          theme: 'dark',
          onThemeToggle: () => {},
          timeZoneMode: 'local',
          metric: 'temperature',
          precipView: 'rate',
          colormap: 'default',
          reverseColormap: false,
          isLoading: false,
          onRefresh: () => {},
        }),
      ),
    ).not.toContain('Refresh Live Data');

    const anomalyExtremes = renderToStaticMarkup(
      createElement(ExtremesBar, {
        states: dataset.states,
        unit: 'F',
        timelineIndex: 38,
        useTimeline: true,
        referenceTimestamp: dataset.timelineHours[38],
        onSelectState: () => {},
        mode: 'historical',
        metric: 'temperatureAnomaly',
      }),
    );
    expect(anomalyExtremes).toContain('Above');
    expect(anomalyExtremes).toContain('Below');
    expect(anomalyExtremes).toContain('Wet');

    const byState = {
      ND: [SAMPLE_ALERTS[0]!],
      TX: [SAMPLE_ALERTS[1]!, SAMPLE_ALERTS[2]!],
      OK: [SAMPLE_ALERTS[1]!],
    };
    const toolbarHtml = renderToStaticMarkup(
      createElement(MetricToolbar, {
        metric: 'precipitation',
        onMetricChange: () => {},
        precipView: 'rate',
        onPrecipViewChange: () => {},
        colormap: 'viridis',
        reverseColormap: false,
        onCycleColormap: () => {},
        unit: 'F',
        mode: 'live',
        showRadar: false,
        onToggleRadar: () => {},
        showWind: false,
        onToggleWind: () => {},
        showWeatherFx: true,
        onToggleWeatherFx: () => {},
        showAlertPolygons: true,
        onToggleAlertPolygons: () => {},
        alertsCount: 3,
        alertsByState: byState,
        onSelectAlert: () => {},
        onOpenPrimaryCities: () => {},
      }),
    );
    expect(toolbarHtml).toContain(
      stopsToCssGradient(resolveMetricStops('precipitation', 'viridis', false, 'F', 'rate')),
    );
    expect(toolbarHtml).toContain('Chance');
    expect(toolbarHtml).toContain('aria-label="Browse 3 active alerts"');
    expect(toolbarHtml).toContain('Uses each state&#x27;s primary city');
    expect(toolbarHtml).toContain('All 50');

    const feedHtml = renderToStaticMarkup(
      createElement(AlertsFeedPopover, {
        alerts: getUniqueSortedAlerts(byState),
        onSelectAlert: () => {},
        onClose: () => {},
      }),
    );
    expect(feedHtml).toContain('role="region"');
    expect(feedHtml).toContain('All (3)');
    expect(feedHtml).toContain('Extreme &amp; Severe (2)');
    expect(feedHtml).toContain('Tornado Warning');

    const collapsedDock = renderToStaticMarkup(
      createElement(BroadcastDock, {
        ...BASE_DOCK_PROPS,
        timelineIndex: 1,
        isForecastPreview: true,
        liveReferenceTime: '2026-12-02T18:00:00Z',
        activeFxCount: 14,
        expanded: false,
      }),
    );
    expect(collapsedDock).toContain('aria-expanded="false"');
    expect(collapsedDock).toContain('14 FX');
    expect(collapsedDock).toContain('+6h');

    const expandedLiveDock = renderToStaticMarkup(
      createElement(BroadcastDock, {
        ...BASE_DOCK_PROPS,
        timelineIndex: 2,
        isForecastPreview: true,
        liveReferenceTime: '2026-12-02T18:00:00Z',
        onResetToLiveNow: () => {},
        showRadar: true,
        radarFrames: [
          {
            id: 'r1',
            timestamp: '2026-11-30T20:05:00Z',
            label: '20:05 UTC',
            source: 'noaa-mrms',
            hasAlaska: true,
            hasHawaii: true,
          },
        ],
        expanded: true,
      }),
    );
    expect(expandedLiveDock).toContain('Forecast Sweep');
    expect(expandedLiveDock).toContain('+12h');
    expect(expandedLiveDock).toContain('>Now</button>');
    expect(expandedLiveDock).toContain('NOAA MRMS Radar');
    expect(expandedLiveDock).toContain('20:05 UTC');

    const unavailableRadarDock = renderToStaticMarkup(
      createElement(BroadcastDock, {
        ...BASE_DOCK_PROPS,
        showRadar: true,
        radarUnavailable: true,
        onRetryRadar: () => {},
        expanded: true,
      }),
    );
    expect(unavailableRadarDock).toContain('Radar unavailable');
    expect(unavailableRadarDock).toContain('Retry');
    expect(unavailableRadarDock).not.toContain('Opacity');

    const liveNowDock = renderToStaticMarkup(
      createElement(BroadcastDock, {
        ...BASE_DOCK_PROPS,
        timelineIndex: 0,
        isForecastPreview: false,
        liveReferenceTime: '2026-12-02T18:00:00Z',
        onResetToLiveNow: () => {},
        expanded: true,
      }),
    );
    expect(liveNowDock).toContain('Forecast Sweep');
    expect(liveNowDock).toContain('Live Now');

    expect(
      renderToStaticMarkup(
        createElement(BroadcastDock, {
          ...BASE_DOCK_PROPS,
          timelineHours: [],
          showWeatherFx: false,
        }),
      ),
    ).toBe('');
  });

  test('renders StateDrawer, HourlyChart, HoverTooltip, and MapCanvas states/alerts/cities', () => {
    const caCitiesWeather: StateCitiesWeatherResponse = {
      mode: 'historical',
      code: 'CA',
      name: 'California',
      cached: true,
      fetchedAt: '2026-11-24T12:00:00Z',
      startDate: '2026-11-15',
      endDate: '2026-11-19',
      timelineHours: dataset.timelineHours,
      cities: (TOP_CITIES_BY_STATE.CA ?? []).map((c) => ({
        ...c,
        timezone: 'UTC',
        current: dataset.states.CA!.current,
        timeline: dataset.states.CA!.timeline,
      })),
    };

    const baseDrawerProps: ComponentProps<typeof StateDrawer> = {
      meta: STATE_BY_CODE.CA!,
      snapshot: dataset.states.CA!,
      detail: makeDetail({
        current: {
          ...dataset.states.CA!.current,
          precipitationMm: 2.8,
          precipitationProb: 75,
          precipitationTotalMm: 11.4,
          precipitationProbMax: 85,
          weatherCode: 63,
        },
        hourly: [
          makeHourly({
            time: '2026-12-02T10:00',
            temperatureF: 61,
            precipitationMm: 2.8,
            precipitationProb: 75,
            weatherCode: 63,
          }),
          makeHourly({
            time: '2026-12-02T22:00',
            temperatureF: 55,
            precipitationMm: 1.4,
            precipitationProb: 60,
            weatherCode: 61,
          }),
        ],
        daily: Array.from({ length: 5 }, (_, idx) => ({
          date: `2026-11-${19 + idx}`,
          tempMaxF: 64 + idx,
          tempMinF: 53,
          precipitationSumMm: idx === 0 ? 11.4 : 0,
          precipitationProbMax: idx === 0 ? 85 : 10,
          windSpeedMaxMph: 16,
          uvIndexMax: 3,
          weatherCode: idx === 0 ? 63 : 0,
        })),
      }),
      alerts: SAMPLE_ALERTS.slice(1),
      isLoading: false,
      mode: 'live',
      unit: 'F',
      metric: 'temperatureAnomaly',
      timelineIndex: 1,
      timelineTotal: 2,
      useTimeline: true,
      activeTimelineIso: '2026-12-03T06:00Z',
      selectedCity: 'San Jose',
      onSelectCity: () => {},
      onPrintState: () => {},
      onClose: () => {},
      citiesWeather: caCitiesWeather,
      focusedAlertId: 'alert-extreme',
    };

    const drawerHtml = renderToStaticMarkup(
      createElement(StateDrawer, { ...baseDrawerProps, isStale: true }),
    );
    expect(drawerHtml).toContain('Today 0.45 in · Peak 60%');
    expect(drawerHtml).toContain('3-Day Forecast');
    expect(drawerHtml).toContain('55°F');
    expect(drawerHtml).toContain('Forecast');
    expect(drawerHtml).toContain('vs normal');
    expect(drawerHtml).toContain('Take shelter immediately.');
    expect(drawerHtml).not.toContain('Cached (stale)');
    expect(drawerHtml).not.toContain('Fresno');
    expect(drawerHtml).toContain('Los Angeles (Primary)');
    expect(drawerHtml).toContain('State map samples');

    const primaryDrawerHtml = renderToStaticMarkup(
      createElement(StateDrawer, { ...baseDrawerProps, selectedCity: 'Los Angeles' }),
    );
    expect(primaryDrawerHtml).toContain('Los Angeles (Primary)');
    expect(primaryDrawerHtml).not.toContain('State map samples');

    const liveNowDrawerHtml = renderToStaticMarkup(
      createElement(StateDrawer, {
        ...baseDrawerProps,
        useTimeline: false,
        detail: makeDetail({
          timezone: 'UTC',
          fetchedAt: '2026-12-02T18:00:00Z',
          current: { ...dataset.states.CA!.current, windDirectionDeg: 270 },
          hourly: [
            makeHourly({ time: '2026-12-02T10:00', precipitationProb: 90 }),
            makeHourly({ time: '2026-12-02T18:00', precipitationProb: 35 }),
          ],
        }),
      }),
    );
    expect(liveNowDrawerHtml).toContain('rotate(45deg)');
    expect(liveNowDrawerHtml).toContain('Today 1.21 in · Peak 35%');
    expect(liveNowDrawerHtml).not.toContain('Today 0.84 in · Peak 90%');

    const summerClampDrawerHtml = renderToStaticMarkup(
      createElement(StateDrawer, {
        ...baseDrawerProps,
        mode: 'historical',
        activeTimelineIso: '2023-07-16T21:00:00Z',
        detail: makeDetail({
          timezone: 'America/Los_Angeles',
          hourly: [makeHourly({ time: '2023-07-16T14:00', temperatureF: 98 })],
          daily: [
            {
              date: '2023-07-16',
              tempMaxF: 60,
              tempMinF: 20,
              precipitationSumMm: 0,
              precipitationProbMax: null,
              windSpeedMaxMph: 10,
              uvIndexMax: 9,
              weatherCode: 0,
            },
            {
              date: '2023-07-17',
              tempMaxF: 60,
              tempMinF: 58,
              precipitationSumMm: 0,
              precipitationProbMax: null,
              windSpeedMaxMph: 8,
              uvIndexMax: 9,
              weatherCode: 0,
            },
          ],
        }),
      }),
    );
    expect(summerClampDrawerHtml).toContain('PDT');
    expect(summerClampDrawerHtml).toContain('left:92%;width:8%');

    const detailErrDrawer = renderToStaticMarkup(
      createElement(StateDrawer, {
        ...baseDrawerProps,
        detail: null,
        detailError: 'Upstream Open-Meteo timeout',
        isStale: true,
        detailedStateMode: true,
      }),
    );
    expect(detailErrDrawer).toContain('Cached (stale)');
    expect(detailErrDrawer).toContain('role="alert"');
    expect(detailErrDrawer).toContain('Upstream Open-Meteo timeout');
    expect(detailErrDrawer).toContain('title="State details unavailable"');
    expect(
      renderToStaticMarkup(
        createElement(StateDrawer, { ...baseDrawerProps, detailedStateMode: true }),
      ),
    ).toContain('Fresno');

    const wetHourly = Array.from({ length: 36 }, (_, idx) =>
      makeHourly({
        time: `2026-11-${idx < 24 ? '19' : '20'}T${String(idx % 24).padStart(2, '0')}:00`,
        temperatureF: 61 + (idx % 7),
        precipitationMm: idx === 26 ? 6.1 : 0,
        weatherCode: idx === 26 ? 63 : 3,
      }),
    );
    const wetChartHtml = renderToStaticMarkup(
      createElement(HourlyChart, { hourly: wetHourly, unit: 'F' }),
    );
    expect(wetChartHtml).toContain('61°–67°F');
    expect(wetChartHtml).toContain('aria-label="Hourly precipitation chart"');

    const dryChartHtml = renderToStaticMarkup(
      createElement(HourlyChart, {
        hourly: [
          makeHourly({ precipitationProb: 45 }),
          makeHourly({ time: '2026-11-19T13:00', precipitationProb: 20 }),
        ],
        unit: 'F',
      }),
    );
    expect(dryChartHtml).toContain('Peak 45% chance');
    expect(dryChartHtml).not.toContain('aria-label="Hourly precipitation chart"');

    const tooltipHtml = renderToStaticMarkup(
      createElement(HoverTooltip, {
        snapshot: dataset.states.CA!,
        slice: {
          ...resolveStateSlice(dataset.states.CA!, 38, true),
          precipitationProb: 75,
          tempAnomalyF: -14.2,
        },
        unit: 'F',
        metric: 'temperatureAnomaly',
        x: 200,
        y: 200,
        alerts: [SAMPLE_ALERTS[1]!],
        highlightedAlert: { event: 'Tornado Warning', severity: 'Extreme' },
      }),
    );
    expect(tooltipHtml).toContain('0.11 in/h • 75%');
    expect(tooltipHtml).toContain('-14°F');
    expect(tooltipHtml).toContain('Click alert polygon to inspect');

    const sfPoint = projectStateCity('CA', 'San Francisco')!;
    const alertPoly = {
      type: 'Feature' as const,
      geometry: {
        type: 'Polygon',
        coordinates: [
          [
            [-119, 34],
            [-118, 34],
            [-118, 35],
            [-119, 35],
            [-119, 34],
          ],
        ],
      },
      properties: {
        id: 'alert-extreme',
        event: 'Tornado Warning',
        severity: 'Extreme',
        states: 'CA',
      },
    };
    const mapHtml = renderToStaticMarkup(
      createElement(MapCanvas, {
        states: dataset.states,
        metric: 'temperatureAnomaly',
        unit: 'F',
        isDark: true,
        timelineIndex: 30,
        useTimeline: true,
        referenceTimestamp: dataset.timelineHours[30],
        selectedCode: 'CA',
        selectedCity: 'San Francisco',
        onSelectState: () => {},
        showAlertPolygons: true,
        onSelectAlertPolygon: () => {},
        alertPolygons: { type: 'FeatureCollection', features: [alertPoly] },
      }),
    );
    expect(mapHtml).toContain(`translate(${sfPoint[0]}, ${sfPoint[1]})`);
    expect(mapHtml).toContain('>San Francisco</text>');
    expect(mapHtml).not.toContain('>Phoenix</text>');
    expect(mapHtml).toContain(`d="${projectAlertFeaturePath(alertPoly)}"`);
    expect(mapHtml).toContain('pointer-events-auto');

    const primaryPinMapHtml = renderToStaticMarkup(
      createElement(MapCanvas, {
        states: dataset.states,
        metric: 'temperature',
        unit: 'F',
        isDark: false,
        timelineIndex: 0,
        useTimeline: true,
        selectedCode: 'CA',
        selectedCity: 'Los Angeles',
        onSelectState: () => {},
      }),
    );
    expect(primaryPinMapHtml).toContain('>Los Angeles · Primary</text>');

    const insetRects = Array.from(
      mapHtml.matchAll(
        /<rect x="(-?\d+(?:\.\d+)?)" y="(\d+(?:\.\d+)?)" width="(\d+(?:\.\d+)?)" height="(\d+(?:\.\d+)?)" rx="10"/g,
      ),
      ([, x, y, w, h]) => ({ x0: +x!, y0: +y!, x1: +x! + +w!, y1: +y! + +h! }),
    );
    expect(insetRects).toHaveLength(2);
    const geometries = getUsStateGeometries();
    for (const [idx, code] of (['AK', 'HI'] as const).entries()) {
      const box = insetRects[idx]!;
      const [[gx0, gy0], [gx1, gy1]] = geometries.find((g) => g.meta.code === code)!.bounds;
      expect(box.x0).toBeLessThan(gx0);
      expect(box.y0).toBeLessThan(gy0);
      expect(box.x1).toBeGreaterThan(gx1);
      expect(box.y1).toBeGreaterThan(gy1);
    }
    expect(insetRects[0]!.x1).toBeLessThan(insetRects[1]!.x0);

    const detailedMapHtml = renderToStaticMarkup(
      createElement(MapCanvas, {
        states: dataset.states,
        metric: 'temperature',
        unit: 'F',
        isDark: true,
        timelineIndex: 0,
        useTimeline: true,
        selectedCode: 'CA',
        selectedCity: 'San Jose',
        detailedStateMode: true,
        stateCitiesWeather: caCitiesWeather,
        onSelectState: () => {},
      }),
    );
    expect(detailedMapHtml).toContain('3. San Jose');
    expect(detailedMapHtml).not.toContain('aria-label="Reset map view"');

    const pannedMapHtml = renderToStaticMarkup(
      createElement(MapCanvas, {
        states: dataset.states,
        metric: 'temperature',
        unit: 'F',
        isDark: true,
        timelineIndex: 0,
        useTimeline: true,
        selectedCode: null,
        onSelectState: () => {},
        initialView: { zoom: 1, pan: { x: 45, y: -20 } },
      }),
    );
    expect(pannedMapHtml).toContain('aria-label="Reset map view"');
    expect(pannedMapHtml).toContain('>Reset<');

    const zoomedWithBannerMapHtml = renderToStaticMarkup(
      createElement(MapCanvas, {
        states: dataset.states,
        metric: 'temperature',
        unit: 'F',
        isDark: false,
        timelineIndex: 0,
        useTimeline: true,
        selectedCode: 'CA',
        detailedStateMode: true,
        citiesLoading: true,
        offsetForTopBanner: true,
        onSelectState: () => {},
        initialView: { zoom: 2.2, pan: { x: 0, y: 0 } },
      }),
    );
    expect(zoomedWithBannerMapHtml).toContain('aria-label="Reset map view"');
    expect(zoomedWithBannerMapHtml).toContain('Loading top 10 cities in California...');
    expect(zoomedWithBannerMapHtml).toContain('>Phoenix</text>');
    expect(zoomedWithBannerMapHtml.indexOf('aria-label="Reset map view"')).toBeLessThan(
      zoomedWithBannerMapHtml.indexOf('Loading top 10 cities in California...'),
    );

    // Positive-X geometry bounds, layer markers, keyboard a11y, slider chart, tooltip & icon nesting
    expect(MAP_WIDTH).toBe(1040);
    for (const geo of getUsStateGeometries()) {
      expect(geo.bounds[0][0]).toBeGreaterThanOrEqual(0);
    }
    expect(mapHtml).toContain('data-map-layer="base"');
    expect(mapHtml).toContain('data-map-layer="labels"');
    expect(mapHtml).toContain('role="group"');
    expect(mapHtml).toContain('tabindex="0"');
    expect(wetChartHtml).toContain('role="slider"');
    expect(wetChartHtml).toContain('aria-valuetext=');
    expect(wetChartHtml).not.toContain('fill="transparent"');

    const multiAlertTooltip = renderToStaticMarkup(
      createElement(HoverTooltip, {
        snapshot: dataset.states.CA!,
        slice: {
          ...resolveStateSlice(dataset.states.CA!, 38, true),
          windSpeedMph: 14,
          windDirectionDeg: 270,
        },
        unit: 'F',
        x: 200,
        y: 200,
        alerts: [SAMPLE_ALERTS[1]!, SAMPLE_ALERTS[2]!],
      }),
    );
    expect(multiAlertTooltip).toContain('14 mph');
    expect(multiAlertTooltip).toContain('+1');

    const cloudIconHtml = renderToStaticMarkup(
      createElement(WeatherIcon, { code: 3, phenomenon: 'cloudy', animated: true }),
    );
    const snowIconHtml = renderToStaticMarkup(
      createElement(WeatherIcon, { code: 73, phenomenon: 'snow', animated: true }),
    );
    expect(cloudIconHtml).toMatch(/<g transform="[^"]+"><g class="ws-anim-cloud"/);
    expect(snowIconHtml).toMatch(/<g transform="[^"]+"><g class="ws-anim-snow"/);

    clearApiClientCache();
  });
});
