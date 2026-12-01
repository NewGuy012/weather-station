import { describe, expect, test } from 'bun:test';
import { type ComponentProps, createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ExtremesBar } from '../src/client/components/ExtremesBar';
import {
  fetchCachedApiJson,
  parseCacheControlMaxAgeMs,
  resolveClientTtl,
} from '../src/client/App';
import { HourlyChart } from '../src/client/components/HourlyChart';
import { MapCanvas } from '../src/client/components/MapCanvas';
import { MetricToolbar } from '../src/client/components/MetricToolbar';
import { AlertsSection, StateDrawer } from '../src/client/components/StateDrawer';
import { HoverTooltip } from '../src/client/components/StateTooltip';
import { TopBar } from '../src/client/components/TopBar';
import { clampDrawerOffset, getBaseRectFromRendered } from '../src/client/utils/drawerDrag';
import { buildStateDetailCsv, buildStatesCsv } from '../src/client/utils/exporters';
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
  extractMetricValue,
  formatMetricMapValue,
  getMetricUnitLabel,
  getNextColormapId,
  interpolateColor,
  resolveMetricStops,
  resolveStateSlice,
  stopsToCssGradient,
} from '../src/client/utils/scales';
import {
  formatHourShort,
  formatRelativeAge,
  formatTimeOnlyLabel,
  formatTimestampLabel,
} from '../src/client/utils/time';
import seedHistorical from '../src/server/data/seedHistorical.json';
import { STATE_BY_CODE, US_STATES } from '../src/shared/states';
import { TOP_CITIES_BY_STATE } from '../src/shared/topCities';
import type {
  HourlyPoint,
  StateCitiesWeatherResponse,
  StateDetailResponse,
  WeatherAlert,
  WeatherDatasetResponse,
} from '../src/shared/types';

const STAGE = { width: 1000, height: 625 };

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
  onResetView: () => {},
  canResetView: false,
  onOpenExport: () => {},
  isLoading: false,
  sourceLabel: 'Live Open-Meteo • Fresh',
};

function makeHourlyPoint(overrides: Partial<HourlyPoint> = {}): HourlyPoint {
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

function makeDetail(
  dataset: WeatherDatasetResponse,
  overrides: Partial<StateDetailResponse> = {},
): StateDetailResponse {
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
    hourly: [makeHourlyPoint()],
    daily: [],
    alerts: [],
    ...overrides,
  };
}

describe('Map Viewport & Shortcut Helpers', () => {
  test('clamps zoom/pan, focuses states, and handles shortcuts & label placement', () => {
    expect(clampZoom(0.2)).toBe(MIN_ZOOM);
    expect(clampZoom(20)).toBe(MAX_ZOOM);
    expect(clampZoom(Number.NaN)).toBe(DEFAULT_ZOOM);
    expect(clampPan({ x: 5000, y: -5000 }, 1, STAGE)).toEqual({ x: 550, y: -343.75 });
    expect(isViewModified(INITIAL_MAP_VIEW)).toBe(false);

    const panned = panByOffset(INITIAL_MAP_VIEW, 140, -60, STAGE);
    expect(isViewModified(panned)).toBe(true);
    expect(getWheelZoomFactor(-100, 0, false)).toBeGreaterThan(1.1);
    expect(zoomViewState(INITIAL_MAP_VIEW, 2, STAGE, { focalOffset: { x: 150, y: -100 } })).toEqual({
      zoom: 2,
      pan: { x: -150, y: 100 },
    });

    const pannedAt1x = { zoom: 1, pan: { x: -200, y: 50 } };
    const zoomedIn = zoomViewState(pannedAt1x, 2, STAGE, { preservePanAtMinZoom: true });
    expect(zoomViewState(zoomedIn, 1, STAGE, { preservePanAtMinZoom: true })).toEqual(pannedAt1x);
    expect(zoomViewState(zoomedIn, 1, STAGE, { preservePanAtMinZoom: false })).toEqual(INITIAL_MAP_VIEW);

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
    const caScreenX = 1280 / 2 + caFocus.pan.x + caFocus.zoom * caCx;
    expect(Math.abs(caScreenX - (1280 - 436) / 2)).toBeLessThan(1);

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
    expect(
      clampDrawerOffset({ x: 300, y: 400 }, baseRect, { width: 1280, height: 800 }),
    ).toEqual({ x: 4, y: 112 });
    expect(
      clampDrawerOffset(
        { x: -100, y: 500 },
        { left: 12, top: 112, width: 351, height: 620 },
        { width: 375, height: 600 },
      ),
    ).toEqual({ x: -4, y: -104 });
  });
});

describe('Colormaps, Time, Exporters & UI Smoke Tests', () => {
  test('resolves colormaps, formats timestamps, and sanitizes exported CSVs', () => {
    const viridis = resolveMetricStops('temperature', 'viridis', false);
    const reversed = resolveMetricStops('temperature', 'viridis', true);
    expect(viridis[0]?.rgb).toEqual([68, 1, 84]);
    expect(reversed[0]?.rgb).toEqual([253, 231, 37]);
    expect(interpolateColor(0, resolveMetricStops('precipitation', 'default', true), true, true)).toBe(
      'rgb(24, 34, 52)',
    );
    expect(resolveMetricStops('precipitation', 'default', false, 'F', 'rate')[4]?.label).toBe('0.39+');
    expect(resolveMetricStops('precipitation', 'default', false, 'C', 'rate')[4]?.label).toBe('10+');
    expect(resolveMetricStops('precipitation', 'default', false, 'F', 'total')[4]?.label).toBe('2+');
    expect(resolveMetricStops('precipitation', 'default', false, 'F', 'chance')[2]?.label).toBe('50%');
    expect(getMetricUnitLabel('precipitation', 'F', 'total')).toBe('in');
    expect(getMetricUnitLabel('precipitation', 'F', 'chance')).toBe('%');
    expect(formatMetricMapValue('precipitation', 0.1, 'F', 'rate')).toBe('<0.01');
    expect(formatMetricMapValue('precipitation', 65, 'F', 'chance')).toBe('65%');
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
    expect(formatTimestampLabel(undefined, 'utc')).toBe('—');
    expect(formatRelativeAge('2026-11-30T20:00:00Z', Date.parse('2026-11-30T20:08:00Z'))).toBe('8m ago');

    const dataset = seedHistorical as unknown as WeatherDatasetResponse;
    const caSlice = resolveStateSlice(dataset.states.CA!, 38, true);
    expect(caSlice.precipitationTotalMm).toBeGreaterThan(15);
    expect(extractMetricValue('precipitation', caSlice, dataset.states.CA!.current, 'total')).toBe(
      caSlice.precipitationTotalMm,
    );

    const csvLines = buildStatesCsv(dataset, 'F', 30, true).split('\n');
    expect(csvLines).toHaveLength(51);
    expect(csvLines[0]).toContain('Precip Total (in),Precip Chance (%)');
    expect(csvLines[1]).toContain('AL,Alabama,Birmingham');

    const mockDetail = makeDetail(dataset, {
      mode: 'historical',
      city: ' =CMD()',
      hourly: [makeHourlyPoint({ time: '|calc', temperatureF: -5 })],
    });
    const detailCsv = buildStateDetailCsv(mockDetail, 'C').split('\n');
    expect(detailCsv[1]).toContain("CA,' =CMD(),'|calc,-21,");
  });

  test('renders core UI views and positions the active city marker accurately', () => {
    const dataset = seedHistorical as unknown as WeatherDatasetResponse;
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

    const extremesHtml = renderToStaticMarkup(
      createElement(ExtremesBar, {
        states: dataset.states,
        unit: 'F',
        timelineIndex: 38,
        useTimeline: true,
        onSelectState: () => {},
        mode: 'historical',
        metric: 'precipitation',
        precipView: 'rate',
      }),
    );
    expect(extremesHtml).toContain('State Extremes');
    expect(extremesHtml).toContain('Wet');

    const liveIso = '2026-11-30T20:06:25.123Z';
    const topBarLocalHtml = renderToStaticMarkup(
      createElement(TopBar, {
        ...BASE_TOPBAR_PROPS,
        liveTimestamp: liveIso,
        isCached: true,
        timeZoneMode: 'local',
        onTimeZoneModeChange: () => {},
      }),
    );
    expect(topBarLocalHtml).toContain(formatTimestampLabel(liveIso, 'local'));
    expect(topBarLocalHtml).toContain('Nov 30, 20:06 UTC');
    expect(topBarLocalHtml).toContain('Cached');

    const topBarStaleHtml = renderToStaticMarkup(
      createElement(TopBar, {
        ...BASE_TOPBAR_PROPS,
        liveTimestamp: liveIso,
        isCached: true,
        isStale: true,
      }),
    );
    expect(topBarStaleHtml).toContain(
      'Open-Meteo unavailable — serving cached weather within 6h fallback window',
    );
    expect(topBarStaleHtml).toContain('Stale cache');

    const topBarUtcHtml = renderToStaticMarkup(
      createElement(TopBar, {
        ...BASE_TOPBAR_PROPS,
        liveTimestamp: '2026-12-01T14:00:00Z',
        isCached: false,
        timeZoneMode: 'utc',
        onTimeZoneModeChange: () => {},
      }),
    );
    expect(topBarUtcHtml).toContain('Dec 1, 14:00 UTC');
    expect(topBarUtcHtml).toContain('md:min-w-0 md:flex-1 md:basis-0');
    expect(topBarUtcHtml).toContain('md:order-3 md:flex md:flex-1 md:basis-0 md:items-center md:justify-end');
    expect(topBarUtcHtml).not.toContain('Reset View');
    expect(topBarUtcHtml).not.toContain('aria-label="Reset map view"');

    const topBarNoResetHandlerHtml = renderToStaticMarkup(
      createElement(TopBar, {
        ...BASE_TOPBAR_PROPS,
        canResetView: true,
        onResetView: undefined,
      }),
    );
    expect(topBarNoResetHandlerHtml).not.toContain('Reset View');
    expect(topBarNoResetHandlerHtml).not.toContain('aria-label="Reset map view"');

    const topBarSettingsHtml = renderToStaticMarkup(
      createElement(TopBar, {
        ...BASE_TOPBAR_PROPS,
        liveTimestamp: '2026-12-01T14:00:00Z',
        timeZoneMode: 'utc',
        canResetView: true,
        initialSettingsOpen: true,
      }),
    );
    expect(topBarSettingsHtml).toContain('Reset View');
    expect(topBarSettingsHtml).toContain('aria-label="Reset map view"');
    expect(topBarSettingsHtml).not.toMatch(/disabled=""[^>]*aria-label="Reset map view"/);
    expect(topBarSettingsHtml.indexOf('Dec 1, 14:00 UTC')).toBeLessThan(
      topBarSettingsHtml.indexOf('aria-label="Reset map view"'),
    );
    expect(topBarSettingsHtml.indexOf('aria-label="Reset map view"')).toBeLessThan(
      topBarSettingsHtml.indexOf('Find state or city...'),
    );
    expect(topBarSettingsHtml.indexOf('Find state or city...')).toBeLessThan(
      topBarSettingsHtml.indexOf('aria-label="Settings"'),
    );
    expect(topBarSettingsHtml).toContain('Refresh Live Data');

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
        alertsCount: 12,
      }),
    );
    expect(toolbarHtml).toContain(
      stopsToCssGradient(resolveMetricStops('precipitation', 'viridis', false, 'F', 'rate')),
    );
    expect(toolbarHtml).toContain('Map Layers');
    expect(toolbarHtml).toContain('Chance');

    const hoverHtml = renderToStaticMarkup(
      createElement(HoverTooltip, {
        snapshot: dataset.states.CA!,
        slice: { ...resolveStateSlice(dataset.states.CA!, 38, true), precipitationProb: 75 },
        unit: 'F',
        x: 200,
        y: 200,
      }),
    );
    expect(hoverHtml).toContain('0.11 in/h • 75%');
    expect(hoverHtml).toContain('Accumulation');

    const sampleAlerts: WeatherAlert[] = [
      {
        id: 'a1',
        event: 'Flood Watch',
        severity: 'Moderate',
        urgency: 'Expected',
        headline: 'Flood Watch',
        description: 'Heavy rain expected',
        instruction: null,
        effective: '2026-11-30T10:00:00Z',
        expires: '2026-12-01T10:00:00Z',
        areaDesc: 'Bay Area',
        states: ['CA'],
      },
    ];
    const baseDrawerProps = {
      meta: STATE_BY_CODE.CA!,
      snapshot: dataset.states.CA!,
      detail: makeDetail(dataset, {
        current: {
          ...dataset.states.CA!.current,
          precipitationMm: 2.8,
          precipitationProb: 75,
          precipitationTotalMm: 11.4,
          precipitationProbMax: 85,
          weatherCode: 63,
        },
        hourly: [
          makeHourlyPoint({ precipitationMm: 2.8, precipitationProb: 75, weatherCode: 63 }),
          makeHourlyPoint({ time: '2026-11-19T13:00', precipitationMm: 1.4, precipitationProb: 60, weatherCode: 61 }),
        ],
        daily: Array.from({ length: 7 }, (_, idx) => ({
          date: `2026-11-${19 + idx}`,
          tempMaxF: 64 + idx,
          tempMinF: 53,
          precipitationSumMm: idx === 0 ? 11.4 : 0,
          precipitationProbMax: idx === 0 ? 85 : 10,
          windSpeedMaxMph: 16,
          windDirectionDomDeg: 195,
          uvIndexMax: 3,
          weatherCode: idx === 0 ? 63 : 0,
        })),
      }),
      alerts: sampleAlerts,
      isLoading: false,
      mode: 'live' as const,
      unit: 'F' as const,
      metric: 'precipitation' as const,
      selectedCity: 'San Jose',
      onSelectCity: () => {},
      compareCodes: ['TX'],
      onToggleCompare: () => {},
      allStates: dataset.states,
      onSelectState: () => {},
      onPrintState: () => {},
      onClose: () => {},
      citiesWeather: caCitiesWeather,
    };
    const drawerHtml = renderToStaticMarkup(createElement(StateDrawer, baseDrawerProps));
    expect(drawerHtml).toContain('California');
    expect(drawerHtml).toContain('0.11 in/h');
    expect(drawerHtml).toContain('Today 0.45 in · Peak 75%');
    expect(drawerHtml).toContain('5-Day Forecast');
    expect(drawerHtml).toContain('title="Mon, Nov 23"');
    expect(drawerHtml).not.toContain('title="Tue, Nov 24"');
    expect(drawerHtml).toContain('>87m');
    expect(drawerHtml).toMatch(/aria-expanded="false"[^>]*title="Expand active alerts"/);
    expect(
      drawerHtml.match(/aria-expanded="false"[^>]*title="Load top 10 populated cities \(D\)"/g),
    ).toHaveLength(2);
    expect(drawerHtml).toContain('<span>Top 10</span>');
    expect(drawerHtml).not.toContain('Fresno');
    expect(drawerHtml.indexOf('Expand active alerts')).toBeGreaterThan(-1);
    expect(drawerHtml.indexOf('Top 10 Cities')).toBeGreaterThan(
      drawerHtml.indexOf('Expand active alerts'),
    );
    expect(drawerHtml.indexOf('Top 10 Cities')).toBeLessThan(
      drawerHtml.indexOf('Detailed View'),
    );
    expect(drawerHtml).toMatch(/aria-expanded="true"[^>]*title="Collapse detailed view"/);
    expect(drawerHtml.indexOf('Detailed View')).toBeLessThan(
      drawerHtml.indexOf('aria-label="Hourly precipitation chart"'),
    );
    expect(drawerHtml.indexOf('Air &amp; UV')).toBeGreaterThan(
      drawerHtml.indexOf('Detailed View'),
    );
    expect(drawerHtml.indexOf('Air &amp; UV')).toBeLessThan(
      drawerHtml.indexOf('Compare States'),
    );

    const expandedDrawerHtml = renderToStaticMarkup(
      createElement(StateDrawer, { ...baseDrawerProps, detailedStateMode: true }),
    );
    expect(
      expandedDrawerHtml.match(/aria-expanded="true"[^>]*title="Collapse top 10 populated cities \(D\)"/g),
    ).toHaveLength(2);
    expect(expandedDrawerHtml).toContain('Fresno');

    // StateDrawer decouples activeDetail freshness from national /api/states staleness
    const freshDetailWithStaleMapHtml = renderToStaticMarkup(
      createElement(StateDrawer, { ...baseDrawerProps, isStale: true }),
    );
    expect(freshDetailWithStaleMapHtml).not.toContain('Cached (stale)');

    const snapshotFallbackStaleHtml = renderToStaticMarkup(
      createElement(StateDrawer, { ...baseDrawerProps, detail: null, isStale: true }),
    );
    expect(snapshotFallbackStaleHtml).toContain('Cached (stale)');

    const staleDetailHtml = renderToStaticMarkup(
      createElement(StateDrawer, {
        ...baseDrawerProps,
        isStale: false,
        detail: makeDetail(dataset, { stale: true, warnings: ['stale-cache'] }),
      }),
    );
    expect(staleDetailHtml).toContain('Cached (stale)');

    const alertsOpenHtml = renderToStaticMarkup(
      createElement(AlertsSection, {
        defaultOpen: true,
        alerts: [
          { ...sampleAlerts[0]!, id: 'e1', event: 'Flash Flood Warning', severity: 'Extreme', areaDesc: 'Riverside, CA' },
          { ...sampleAlerts[0]!, id: 's1', event: 'High Wind Warning', severity: 'Severe', areaDesc: 'San Bernardino, CA' },
          sampleAlerts[0]!,
        ],
      }),
    );
    expect(alertsOpenHtml).toContain('3 active');
    expect(alertsOpenHtml).toContain('bg-rose-500/8');
    expect(alertsOpenHtml).toContain('bg-orange-500/8');
    expect(alertsOpenHtml).toContain('bg-amber-500/8');
    expect(alertsOpenHtml).not.toContain('border-rose-500/30');
    expect(alertsOpenHtml).toMatch(/<button[^>]*>[\s\S]*Riverside, CA[\s\S]*<\/button>/);

    const wetHourly36 = Array.from({ length: 36 }, (_, idx) => {
      const day = idx < 24 ? '19' : '20';
      const hour = String(idx % 24).padStart(2, '0');
      return makeHourlyPoint({
        time: `2026-11-${day}T${hour}:00`,
        temperatureF: 61 + (idx % 7),
        precipitationMm: idx === 26 || idx === 35 ? 6.1 : idx >= 29 ? 1.8 : 0,
        precipitationProb: idx >= 20 ? 75 : 20,
        weatherCode: idx >= 26 ? 63 : 3,
      });
    });
    const wetChartHtml = renderToStaticMarkup(createElement(HourlyChart, { hourly: wetHourly36, unit: 'F' }));
    expect(wetChartHtml).toContain('61°–67°F');
    expect(wetChartHtml).toContain('0.30');
    const [tempSvgBlock = '', precipSvgBlock = ''] = wetChartHtml.split(
      'aria-label="Hourly precipitation chart"',
    );
    expect(tempSvgBlock).toContain('aria-label="Hourly temperature chart"');
    expect(tempSvgBlock).not.toContain('rx="1.5"');
    expect(precipSvgBlock).toContain('rx="1.5"');
    expect(precipSvgBlock).not.toContain('<path');

    const dryWithChanceHtml = renderToStaticMarkup(
      createElement(HourlyChart, {
        hourly: [
          makeHourlyPoint({ precipitationProb: 45 }),
          makeHourlyPoint({ time: '2026-11-19T13:00', temperatureF: 66, precipitationProb: 20 }),
        ],
        unit: 'F',
      }),
    );
    expect(dryWithChanceHtml).toContain('No measurable precipitation');
    expect(dryWithChanceHtml).toContain('Peak 45% chance');
    expect(dryWithChanceHtml).not.toContain('aria-label="Hourly precipitation chart"');

    const laPoint = projectStateCity('CA', 'Los Angeles')!;
    const sfPoint = projectStateCity('CA', 'San Francisco')!;
    const flagstaffPoint = projectStateCity('AZ', 'Flagstaff')!;
    expect(projectStateCity('CA', '')).toEqual(laPoint);
    expect(projectStateCity('CA', 'Unknown City')).toEqual(laPoint);
    expect(projectStateCity('ZZ', 'Nowhere')).toBeNull();

    const sfSelectedHtml = renderToStaticMarkup(
      createElement(MapCanvas, {
        states: dataset.states,
        metric: 'temperature',
        unit: 'F',
        isDark: true,
        timelineIndex: 0,
        useTimeline: false,
        selectedCode: 'CA',
        selectedCity: 'San Francisco',
        onSelectState: () => {},
        initialView: { zoom: 2.2, pan: { x: 40, y: -20 } },
      }),
    );
    expect(sfSelectedHtml).toContain(`<circle cx="${sfPoint[0]}" cy="${sfPoint[1]}" r="4" fill="#0284c7"`);
    expect(sfSelectedHtml).not.toContain(`<circle cx="${laPoint[0]}" cy="${laPoint[1]}" r="4" fill="#0284c7"`);

    const azDetailedHtml = renderToStaticMarkup(
      createElement(MapCanvas, {
        states: dataset.states,
        metric: 'temperature',
        unit: 'F',
        isDark: true,
        timelineIndex: 0,
        useTimeline: false,
        selectedCode: 'AZ',
        selectedCity: 'Flagstaff',
        detailedStateMode: true,
        onSelectState: () => {},
      }),
    );
    expect(azDetailedHtml).toContain(`transform="translate(${flagstaffPoint[0]}, ${flagstaffPoint[1]}) scale(`);

    const caDetailedHtml = renderToStaticMarkup(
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
    expect(caDetailedHtml).toContain('3. San Jose');
    expect(caDetailedHtml.match(/r="5" fill="#0284c7"/g)).toHaveLength(1);

    const ccwAlertFeature = {
      type: 'Feature' as const,
      geometry: {
        type: 'Polygon',
        coordinates: [[[-119, 34], [-118, 34], [-118, 35], [-119, 35], [-119, 34]]],
      },
      properties: { id: 'ccw-ca', event: 'Wind Advisory', severity: 'Minor' },
    };
    const cwAlertFeature = {
      type: 'Feature' as const,
      geometry: {
        type: 'Polygon',
        coordinates: [[[-119, 34], [-119, 35], [-118, 35], [-118, 34], [-119, 34]]],
      },
      properties: { id: 'cw-ca', event: 'Wind Advisory', severity: 'Minor' },
    };
    const ccwPath = projectAlertFeaturePath(ccwAlertFeature);
    const cwPath = projectAlertFeaturePath(cwAlertFeature);
    expect(ccwPath).toBeTruthy();
    expect(ccwPath).toBe(cwPath);
    expect(ccwPath).not.toContain('-94.4,0.36');
    expect(ccwPath).not.toContain('-56,458.6');
    expect(ccwPath).not.toContain('214.08,517.48');

    const rfcHolePath = projectAlertFeaturePath({
      type: 'Feature',
      geometry: {
        type: 'Polygon',
        coordinates: [
          [[-119, 34], [-117, 34], [-117, 36], [-119, 36], [-119, 34]],
          [[-118.5, 34.5], [-118.5, 35.5], [-117.5, 35.5], [-117.5, 34.5], [-118.5, 34.5]],
        ],
      },
      properties: { id: 'hole-ca', severity: 'Moderate' },
    });
    expect(rfcHolePath).toBeTruthy();
    expect(rfcHolePath?.match(/Z/g)).toHaveLength(2);
    expect(rfcHolePath).not.toContain('-94.4,0.36');

    const multiAlertPath = projectAlertFeaturePath({
      type: 'Feature',
      geometry: {
        type: 'MultiPolygon',
        coordinates: [
          [[[-119, 34], [-118, 34], [-118, 35], [-119, 35], [-119, 34]]],
          [[[-156, 20], [-155, 20], [-155, 21], [-156, 21], [-156, 20]]],
        ],
      },
      properties: { id: 'multi-alert', severity: 'Minor' },
    });
    expect(multiAlertPath).toBeTruthy();
    expect(multiAlertPath?.match(/Z/g)).toHaveLength(2);
    expect(multiAlertPath).not.toContain('-94.4,0.36');
    expect(multiAlertPath).not.toContain('214.08,517.48');

    const alertMapHtml = renderToStaticMarkup(
      createElement(MapCanvas, {
        states: dataset.states,
        metric: 'temperature',
        unit: 'F',
        isDark: true,
        timelineIndex: 0,
        useTimeline: false,
        selectedCode: null,
        onSelectState: () => {},
        showAlertPolygons: true,
        alertPolygons: {
          type: 'FeatureCollection',
          features: [ccwAlertFeature],
        },
      }),
    );
    expect(alertMapHtml).toContain('stroke="#eab308"');
    expect(alertMapHtml).toContain(`d="${cwPath}"`);
    expect(alertMapHtml).not.toContain('-94.4,0.36');
    expect(alertMapHtml).not.toContain('-56,458.6');
    expect(alertMapHtml).not.toContain('214.08,517.48');
  });

  test('aligns client fetch cache TTLs, respects Cache-Control, and skips caching stale responses', async () => {
    expect(parseCacheControlMaxAgeMs('public, max-age=180')).toBe(180_000);
    expect(parseCacheControlMaxAgeMs('no-store')).toBe(0);
    expect(parseCacheControlMaxAgeMs('public, max-age=0')).toBe(0);
    expect(parseCacheControlMaxAgeMs(null)).toBeNull();

    expect(resolveClientTtl(180_000, { stale: true }, 'no-store')).toBe(0);
    expect(resolveClientTtl(180_000, { warnings: ['stale-cache'] }, 'public, max-age=60')).toBe(0);
    expect(resolveClientTtl(null, { stale: true }, 'no-store')).toBe(0);
    expect(resolveClientTtl(null, { mode: 'historical' }, 'public, max-age=86400')).toBeNull();
    expect(resolveClientTtl(120_000, { fallback: true, warnings: ['radar-fallback'] }, 'public, max-age=120')).toBe(
      30_000,
    );
    expect(resolveClientTtl(180_000, { warnings: ['aq-unavailable'] }, 'public, max-age=180')).toBe(
      60_000,
    );
    expect(resolveClientTtl(180_000, { ok: true }, 'public, max-age=45')).toBe(45_000);

    const origFetch = globalThis.fetch;
    const calls: Array<{ url: string; cache?: RequestCache }> = [];
    let mode: 'fresh' | 'stale' = 'fresh';
    globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      calls.push({ url, cache: init?.cache });
      if (mode === 'stale') {
        return Promise.resolve(
          Response.json(
            { ok: true, stale: true, warnings: ['stale-cache'] },
            { headers: { 'Cache-Control': 'no-store' } },
          ),
        );
      }
      return Promise.resolve(
        Response.json({ ok: true, seq: calls.length }, { headers: { 'Cache-Control': 'public, max-age=120' } }),
      );
    }) as unknown as typeof fetch;

    try {
      const testUrl = '/api/test-client-cache-alignment';
      const first = await fetchCachedApiJson<{ seq: number }>(testUrl, { ttlMs: 180_000 });
      expect(first.seq).toBe(1);
      expect(calls).toHaveLength(1);

      // Fresh response is served from client memory cache on immediate repeat
      const second = await fetchCachedApiJson<{ seq: number }>(testUrl, { ttlMs: 180_000 });
      expect(second.seq).toBe(1);
      expect(calls).toHaveLength(1);

      // forceRefresh bypasses both client cache and browser HTTP cache; stale response evicts entry
      mode = 'stale';
      const staleRes = await fetchCachedApiJson<{ stale?: boolean }>(testUrl, {
        ttlMs: 180_000,
        forceRefresh: true,
      });
      expect(staleRes.stale).toBe(true);
      expect(calls[1]).toEqual({ url: `${testUrl}?refresh=1`, cache: 'no-store' });

      // Subsequent normal fetch is NOT served the stale entry from client cache
      mode = 'fresh';
      const afterStale = await fetchCachedApiJson<{ seq: number }>(testUrl, { ttlMs: 180_000 });
      expect(afterStale.seq).toBe(3);
      expect(calls).toHaveLength(3);
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});
