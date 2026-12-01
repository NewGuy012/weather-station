import { describe, expect, test } from 'bun:test';
import { type ComponentProps, createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ExtremesBar } from '../src/client/components/ExtremesBar';
import { HourlyChart } from '../src/client/components/HourlyChart';
import { MapCanvas } from '../src/client/components/MapCanvas';
import { MetricToolbar } from '../src/client/components/MetricToolbar';
import { StateDrawer } from '../src/client/components/StateDrawer';
import { HoverTooltip } from '../src/client/components/StateTooltip';
import { TopBar } from '../src/client/components/TopBar';
import { clampDrawerOffset, getBaseRectFromRendered } from '../src/client/utils/drawerDrag';
import { buildStateDetailCsv, buildStatesCsv } from '../src/client/utils/exporters';
import {
  MAP_HEIGHT,
  MAP_WIDTH,
  getUsStateGeometries,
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
  sourceLabel: 'Live NOAA/Open-Meteo • Fresh',
};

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
      clampDrawerOffset({ x: -100, y: 500 }, { left: 12, top: 112, width: 351, height: 620 }, { width: 375, height: 600 }),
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

    const mockDetail: StateDetailResponse = {
      mode: 'historical',
      code: 'CA',
      name: 'California',
      city: ' =CMD()',
      lat: 34.05,
      lon: -118.24,
      elevationM: 87,
      timezone: 'America/Los_Angeles',
      fetchedAt: '2026-11-18T18:00:00Z',
      cached: true,
      startDate: '2026-11-15',
      endDate: '2026-11-15',
      current: dataset.states.CA!.current,
      hourly: [
        {
          time: '|calc',
          temperatureF: -5,
          apparentTemperatureF: 67,
          dewPointF: 48,
          humidity: 50,
          precipitationMm: 0,
          precipitationProb: null,
          windSpeedMph: 8,
          windGustMph: 12,
          windDirectionDeg: 270,
          pressureHpa: 1015,
          cloudCoverPct: 10,
          uvIndex: 5,
          weatherCode: 0,
        },
      ],
      daily: [],
      alerts: [],
    };
    const detailCsv = buildStateDetailCsv(mockDetail, 'C').split('\n');
    expect(detailCsv[1]).toContain("CA,' =CMD(),'|calc,-21,");
  });

  test('renders core UI views and positions the active city marker accurately', async () => {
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
    expect(extremesHtml).toContain('National weather extremes');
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

    const topBarUtcHtml = renderToStaticMarkup(
      createElement(TopBar, {
        ...BASE_TOPBAR_PROPS,
        liveTimestamp: '2026-12-01T14:00:00Z',
        isCached: false,
        timeZoneMode: 'utc',
        onTimeZoneModeChange: () => {},
      }),
    );
    expect(topBarUtcHtml).toContain('Fresh');
    expect(topBarUtcHtml).toContain('Dec 1, 14:00 UTC');
    expect(topBarUtcHtml).not.toContain('Forecast');
    expect(topBarUtcHtml).not.toContain('aria-label="Refresh live weather data"');
    expect(topBarUtcHtml).toMatch(/disabled=""[^>]*aria-label="Reset map view"/);
    expect(topBarUtcHtml.indexOf('Find state or city...')).toBeLessThan(
      topBarUtcHtml.indexOf('aria-label="Reset map view"'),
    );
    expect(topBarUtcHtml.indexOf('aria-label="Reset map view"')).toBeLessThan(
      topBarUtcHtml.indexOf('aria-label="Settings"'),
    );

    const topBarResetEnabledHtml = renderToStaticMarkup(
      createElement(TopBar, {
        ...BASE_TOPBAR_PROPS,
        canResetView: true,
        initialSettingsOpen: true,
      }),
    );
    expect(topBarResetEnabledHtml).not.toMatch(/disabled=""[^>]*aria-label="Reset map view"/);
    expect(topBarResetEnabledHtml).toContain('aria-label="Refresh live weather data"');
    expect(topBarResetEnabledHtml).toContain('Refresh Live Data');
    expect(topBarResetEnabledHtml).toContain('z-[45]');
    expect(renderToStaticMarkup(createElement(TopBar, { ...BASE_TOPBAR_PROPS, isLoading: true }))).toContain(
      'Syncing...',
    );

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
    expect(toolbarHtml).toContain('Overlays');
    expect(toolbarHtml).toContain('Base Fill');
    expect(toolbarHtml).toContain('aria-label="Map layers"');
    expect(toolbarHtml).toContain('Doppler Radar');
    expect(toolbarHtml).toContain('dark:bg-indigo-500/15');
    expect(toolbarHtml).toContain('dark:bg-rose-500/15');
    expect(toolbarHtml).not.toContain('bg-rose-600');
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
    const drawerHtml = renderToStaticMarkup(
      createElement(StateDrawer, {
        meta: STATE_BY_CODE.CA!,
        snapshot: dataset.states.CA!,
        detail: {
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
          current: {
            ...dataset.states.CA!.current,
            precipitationMm: 2.8,
            precipitationProb: 75,
            precipitationTotalMm: 11.4,
            precipitationProbMax: 85,
            weatherCode: 63,
          },
          hourly: [
            {
              time: '2026-11-19T12:00',
              temperatureF: 58,
              apparentTemperatureF: 56,
              dewPointF: 54,
              humidity: 88,
              precipitationMm: 2.8,
              precipitationProb: 75,
              windSpeedMph: 9,
              windGustMph: 16,
              windDirectionDeg: 190,
              pressureHpa: 1009,
              cloudCoverPct: 92,
              uvIndex: 2,
              weatherCode: 63,
            },
            {
              time: '2026-11-19T13:00',
              temperatureF: 60,
              apparentTemperatureF: 58,
              dewPointF: 55,
              humidity: 85,
              precipitationMm: 1.4,
              precipitationProb: 60,
              windSpeedMph: 8,
              windGustMph: 14,
              windDirectionDeg: 200,
              pressureHpa: 1010,
              cloudCoverPct: 85,
              uvIndex: 3,
              weatherCode: 61,
            },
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
          alerts: [],
        },
        alerts: sampleAlerts,
        isLoading: false,
        mode: 'live',
        unit: 'F',
        metric: 'precipitation',
        selectedCity: 'San Jose',
        onSelectCity: () => {},
        compareCodes: ['TX'],
        onToggleCompare: () => {},
        allStates: dataset.states,
        onSelectState: () => {},
        onPrintState: () => {},
        onClose: () => {},
        citiesWeather: caCitiesWeather,
      }),
    );
    expect(drawerHtml).toContain('California');
    expect(drawerHtml).toContain('0.11 in/h');
    expect(drawerHtml).toContain('0.45 in');
    expect(drawerHtml).toContain('Today 0.45 in · Peak 75%');
    expect(drawerHtml).toContain('Hourly Temp');
    expect(drawerHtml).toContain('Hourly Precipitation');
    expect(drawerHtml).toContain('5-Day Forecast');
    expect(drawerHtml).not.toContain('7-Day Forecast');
    expect(drawerHtml).toContain('title="Mon, Nov 23"');
    expect(drawerHtml).not.toContain('title="Tue, Nov 24"');
    expect(drawerHtml).toContain('1 active');
    expect(drawerHtml).toContain('Drag to move panel');
    expect(drawerHtml).toContain('>87m');
    expect(drawerHtml).not.toContain('Elev 87m • America/Los_Angeles');
    expect(drawerHtml).not.toContain('Chance / total');
    expect(drawerHtml).not.toContain('Precip &amp; Prob %');
    expect(drawerHtml).not.toContain('Pressure');
    expect(drawerHtml).not.toContain('hPa');
    expect(drawerHtml).not.toContain('Clouds ');
    expect(drawerHtml).toMatch(/aria-expanded="false"[^>]*title="Expand active alerts"/);
    expect(drawerHtml).toMatch(/aria-expanded="true"[^>]*title="Collapse top 10 populated cities \(D\)"/);
    expect(drawerHtml).not.toContain('Bay Area');

    const wetHourly36 = Array.from({ length: 36 }, (_, idx) => {
      const day = idx < 24 ? '19' : '20';
      const hour = String(idx % 24).padStart(2, '0');
      return {
        time: `2026-11-${day}T${hour}:00`,
        temperatureF: 61 + (idx % 7),
        apparentTemperatureF: 60 + (idx % 7),
        dewPointF: 55,
        humidity: 80,
        precipitationMm: idx === 26 || idx === 35 ? 6.1 : idx >= 29 ? 1.8 : 0,
        precipitationProb: idx >= 20 ? 75 : 20,
        windSpeedMph: 8,
        windGustMph: 14,
        windDirectionDeg: 180,
        pressureHpa: 1012,
        cloudCoverPct: 85,
        uvIndex: 2,
        weatherCode: idx >= 26 ? 63 : 3,
      };
    });
    const wetChartHtml = renderToStaticMarkup(
      createElement(HourlyChart, {
        hourly: wetHourly36,
        unit: 'F',
      }),
    );
    expect(wetChartHtml).toContain('Hourly Temp');
    expect(wetChartHtml).toContain('Hourly Precipitation');
    expect(wetChartHtml).toContain('(in/h)');
    expect(wetChartHtml).toContain('whitespace-nowrap');
    expect(wetChartHtml).toContain('61°–67°F');
    expect(wetChartHtml).toContain('0.30');
    expect(wetChartHtml).toContain('0.15');
    expect(wetChartHtml).toContain('12a');
    expect(wetChartHtml).toContain('6a');
    expect(wetChartHtml).toContain('12p');
    expect(wetChartHtml).toContain('6p');
    expect(wetChartHtml).toContain('11a');
    const [tempSvgBlock = '', precipSvgBlock = ''] = wetChartHtml.split(
      'aria-label="Hourly precipitation chart"',
    );
    expect(tempSvgBlock).toContain('aria-label="Hourly temperature chart"');
    expect(tempSvgBlock).not.toContain('rx="1.5"');
    expect(precipSvgBlock).toContain('rx="1.5"');
    expect(precipSvgBlock).not.toContain('<path');

    const dryChartHtml = renderToStaticMarkup(
      createElement(HourlyChart, {
        hourly: [
          {
            time: '2026-11-19T12:00',
            temperatureF: 68,
            apparentTemperatureF: 67,
            dewPointF: 44,
            humidity: 40,
            precipitationMm: 0,
            precipitationProb: 0,
            windSpeedMph: 5,
            windGustMph: 9,
            windDirectionDeg: 270,
            pressureHpa: 1018,
            cloudCoverPct: 10,
            uvIndex: 4,
            weatherCode: 0,
          },
          {
            time: '2026-11-19T13:00',
            temperatureF: 71,
            apparentTemperatureF: 70,
            dewPointF: 45,
            humidity: 38,
            precipitationMm: 0,
            precipitationProb: 5,
            windSpeedMph: 6,
            windGustMph: 10,
            windDirectionDeg: 275,
            pressureHpa: 1018,
            cloudCoverPct: 5,
            uvIndex: 5,
            weatherCode: 0,
          },
        ],
        unit: 'F',
      }),
    );
    expect(dryChartHtml).toContain('Hourly Temp');
    expect(dryChartHtml).toContain('Hourly Precipitation');
    expect(dryChartHtml).toContain('No measurable precipitation');

    const dryWithChanceHtml = renderToStaticMarkup(
      createElement(HourlyChart, {
        hourly: [
          {
            time: '2026-11-19T12:00',
            temperatureF: 64,
            apparentTemperatureF: 64,
            dewPointF: 52,
            humidity: 65,
            precipitationMm: 0,
            precipitationProb: 45,
            windSpeedMph: 6,
            windGustMph: 11,
            windDirectionDeg: 250,
            pressureHpa: 1015,
            cloudCoverPct: 60,
            uvIndex: 3,
            weatherCode: 3,
          },
          {
            time: '2026-11-19T13:00',
            temperatureF: 66,
            apparentTemperatureF: 66,
            dewPointF: 53,
            humidity: 62,
            precipitationMm: 0,
            precipitationProb: 20,
            windSpeedMph: 7,
            windGustMph: 12,
            windDirectionDeg: 255,
            pressureHpa: 1015,
            cloudCoverPct: 50,
            uvIndex: 4,
            weatherCode: 2,
          },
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
    expect(sfSelectedHtml).not.toContain('aria-label="Reset map view"');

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
    expect(azDetailedHtml).toContain('r="5" fill="#0284c7"');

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

    const indexHtml = await Bun.file(new URL('../index.html', import.meta.url)).text();
    const faviconSvg = await Bun.file(
      new URL('../src/client/favicon.svg', import.meta.url),
    ).text();
    expect(indexHtml).toContain('<title>US Weather Station</title>');
    expect(indexHtml).toContain('href="/src/client/favicon.svg"');
    expect(faviconSvg).toContain('<svg');
    expect(faviconSvg).toContain('<circle');
  });
});
