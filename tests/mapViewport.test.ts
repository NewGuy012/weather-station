import { describe, expect, test } from 'bun:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ExtremesBar } from '../src/client/components/ExtremesBar';
import { HourlyChart } from '../src/client/components/HourlyChart';
import { MapCanvas } from '../src/client/components/MapCanvas';
import { MetricToolbar } from '../src/client/components/MetricToolbar';
import { AlertsSection, StateDrawer } from '../src/client/components/StateDrawer';
import { HoverTooltip } from '../src/client/components/StateTooltip';
import { TopBar } from '../src/client/components/TopBar';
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
    const txGeo = geometries.find((g) => g.meta.code === 'TX')!;
    const txFocus = computeStateFocusView({
      bounds: txGeo.bounds,
      mapWidth: MAP_WIDTH,
      mapHeight: MAP_HEIGHT,
      stageSize: STAGE,
      viewportSize: { width: 1280, height: 700 },
      rightInsetPx: 436,
    });
    expect(txFocus.zoom).toBeGreaterThanOrEqual(1.6);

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
    const riFocus = computeStateFocusView({
      bounds: riGeo.bounds,
      mapWidth: MAP_WIDTH,
      mapHeight: MAP_HEIGHT,
      stageSize: STAGE,
      viewportSize: { width: 1280, height: 700 },
      rightInsetPx: 436,
      fillRatio: 0.56,
      maxZoom: 3.6,
    });
    expect(riFocus.zoom).toBe(3.6);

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
  });
});

describe('Colormaps, CSV Exporters & UI Smoke Tests', () => {
  test('resolves colormaps and exports sanitized CSVs', () => {
    const viridis = resolveMetricStops('temperature', 'viridis', false);
    const reversed = resolveMetricStops('temperature', 'viridis', true);
    expect(viridis[0]?.rgb).toEqual([68, 1, 84]);
    expect(reversed[0]?.rgb).toEqual([253, 231, 37]);
    expect(interpolateColor(0, resolveMetricStops('precipitation', 'default', true), true, true)).toBe(
      'rgb(24, 34, 52)',
    );
    const precipRateIn = resolveMetricStops('precipitation', 'default', false, 'F', 'rate');
    expect(precipRateIn[0]?.label).toBe('0');
    expect(precipRateIn[2]?.label).toBe('0.08');
    expect(precipRateIn[4]?.label).toBe('0.39+');
    const precipRateMm = resolveMetricStops('precipitation', 'default', false, 'C', 'rate');
    expect(precipRateMm[4]?.label).toBe('10+');
    const precipTotalIn = resolveMetricStops('precipitation', 'default', false, 'F', 'total');
    expect(precipTotalIn[4]?.label).toBe('2+');
    const precipChance = resolveMetricStops('precipitation', 'default', false, 'F', 'chance');
    expect(precipChance[2]?.label).toBe('50%');
    expect(getMetricUnitLabel('precipitation', 'F', 'total')).toBe('in');
    expect(getMetricUnitLabel('precipitation', 'F', 'chance')).toBe('%');
    expect(formatMetricMapValue('precipitation', 0.1, 'F', 'rate')).toBe('<0.01');
    expect(formatMetricMapValue('precipitation', 65, 'F', 'chance')).toBe('65%');
    expect(getNextColormapId(COLORMAPS[COLORMAPS.length - 1]!.id)).toBe('default');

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
    expect(detailCsv[0]).toContain('Precip,Precip Chance (%),Pressure (hPa)');
    expect(detailCsv[1]).toContain("CA,' =CMD(),'|calc,-21,");
  });

  test('renders core UI views without errors', () => {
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
    expect(extremesHtml).toContain('Wet');
    expect(extremesHtml).toContain('flex-col');
    expect(extremesHtml).toContain('top-28');
    expect(extremesHtml).toContain('left-3');
    expect(extremesHtml).toContain('md:top-20');
    expect(extremesHtml).not.toContain('>•<');

    const topBarHtml = renderToStaticMarkup(
      createElement(TopBar, {
        mode: 'historical',
        onModeChange: () => {},
        unit: 'F',
        onUnitChange: () => {},
        theme: 'dark',
        onThemeToggle: () => {},
        metric: 'temperature',
        colormap: 'viridis',
        onColormapChange: () => {},
        reverseColormap: false,
        onToggleReverseColormap: () => {},
        startDate: '2026-11-15',
        endDate: '2026-11-19',
        activePresetId: 'recent-nov-2026',
        onSelectPreset: () => {},
        onSelectCustomDates: () => {},
        statesMeta: US_STATES,
        onSelectState: () => {},
        onRefresh: () => {},
        onOpenExport: () => {},
        isLoading: false,
        sourceLabel: 'Recent 5-Day US Archive',
      }),
    );
    expect(topBarHtml).toContain('US Weather Station');
    expect(topBarHtml).toMatch(
      /<h1[^>]*class="[^"]*whitespace-nowrap[^"]*"[^>]*>US Weather Station<\/h1>/,
    );
    expect(topBarHtml).not.toMatch(
      /<h1[^>]*class="[^"]*truncate[^"]*"[^>]*>US Weather Station<\/h1>/,
    );
    expect(topBarHtml.indexOf('aria-label="Live mode"')).toBeLessThan(
      topBarHtml.indexOf('aria-label="Historical mode"'),
    );
    expect(topBarHtml).toContain('aria-label="Settings"');
    expect(topBarHtml).not.toContain('National weather extremes');
    expect(topBarHtml).not.toContain('Syncing...');

    expect(formatTimestampLabel('2026-11-30T20:06:25.123Z', 'utc')).toBe('Nov 30, 20:06 UTC');
    expect(formatTimestampLabel('2026-11-30T00:00:00Z', 'utc')).toBe('Nov 30, 00:00 UTC');
    expect(
      formatTimestampLabel('2026-11-30T20:06:25.123Z', 'local', 'America/Los_Angeles'),
    ).toBe('Nov 30, 12:06 PM PST');
    expect(formatTimeOnlyLabel('2026-11-30T20:05:00Z', 'utc')).toBe('20:05 UTC');
    expect(formatTimeOnlyLabel('2026-11-30T20:05:00Z', 'local', 'America/New_York')).toBe(
      '3:05 PM EST',
    );
    expect(formatTimestampLabel(undefined, 'utc')).toBe('—');
    expect(formatRelativeAge('2026-11-30T20:00:00Z', Date.parse('2026-11-30T20:08:00Z'))).toBe(
      '8m ago',
    );
    expect(formatRelativeAge('2026-11-30T20:00:00Z', Date.parse('2026-11-30T20:00:20Z'))).toBe(
      'just now',
    );

    const liveIso = '2026-11-30T20:06:25.123Z';
    const liveTopBarLocalHtml = renderToStaticMarkup(
      createElement(TopBar, {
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
        isLoading: false,
        sourceLabel: 'Live NOAA/Open-Meteo • Cached',
        liveTimestamp: liveIso,
        isCached: true,
        timeZoneMode: 'local',
        onTimeZoneModeChange: () => {},
      }),
    );
    const expectedLocalLabel = formatTimestampLabel(liveIso, 'local');
    expect(liveTopBarLocalHtml).toContain(expectedLocalLabel);
    expect(liveTopBarLocalHtml).toContain('Nov 30, 20:06 UTC');
    expect(liveTopBarLocalHtml).toContain('Cached');
    expect(liveTopBarLocalHtml.indexOf('aria-label="Historical mode"')).toBeLessThan(
      liveTopBarLocalHtml.indexOf(expectedLocalLabel),
    );
    expect(liveTopBarLocalHtml.indexOf(expectedLocalLabel)).toBeLessThan(
      liveTopBarLocalHtml.indexOf('Find state or city...'),
    );

    const liveTopBarForecastUtcHtml = renderToStaticMarkup(
      createElement(TopBar, {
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
        isLoading: false,
        sourceLabel: 'Live NOAA/Open-Meteo • Fresh',
        liveTimestamp: '2026-12-01T14:00:00Z',
        isForecastScrubbed: true,
        timeZoneMode: 'utc',
        onTimeZoneModeChange: () => {},
      }),
    );
    expect(liveTopBarForecastUtcHtml).toContain('Forecast');
    expect(liveTopBarForecastUtcHtml).toContain('Dec 1, 14:00 UTC');

    const liveTopBarSyncingHtml = renderToStaticMarkup(
      createElement(TopBar, {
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
        isLoading: true,
        sourceLabel: 'Loading live 50-state weather...',
      }),
    );
    expect(liveTopBarSyncingHtml).toContain('Syncing...');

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
    expect(toolbarHtml).toContain('aria-haspopup="listbox"');
    expect(toolbarHtml).toContain('Rate');
    expect(toolbarHtml).toContain('Total');
    expect(toolbarHtml).toContain('Chance');
    expect(toolbarHtml).toContain('flex-col gap-1');
    expect(toolbarHtml).not.toContain('Reset map view');

    const mapHtml = renderToStaticMarkup(
      createElement(MapCanvas, {
        states: dataset.states,
        metric: 'temperature',
        colormap: 'plasma',
        unit: 'F',
        isDark: true,
        timelineIndex: 0,
        useTimeline: true,
        selectedCode: 'CA',
        onSelectState: () => {},
        detailedStateMode: true,
        onToggleDetailedStateMode: () => {},
        stateCitiesWeather: caCitiesWeather,
        selectedCity: 'San Jose',
        onSelectCity: () => {},
      }),
    );
    expect(mapHtml).toContain('3. San Jose');

    const selectedMapHtml = renderToStaticMarkup(
      createElement(MapCanvas, {
        states: dataset.states,
        metric: 'precipitation',
        precipView: 'rate',
        unit: 'F',
        isDark: true,
        timelineIndex: 38,
        useTimeline: true,
        selectedCode: 'CA',
        onSelectState: () => {},
        initialView: { zoom: 2.23, pan: { x: 40, y: -20 } },
      }),
    );
    expect(selectedMapHtml).not.toContain('Clear selected state');
    expect(selectedMapHtml).toContain('aria-label="Reset map view"');
    expect(selectedMapHtml).toContain('left-3');
    expect(selectedMapHtml).toContain('>Reset<');
    expect(selectedMapHtml).not.toContain('right-[27.75rem]');
    expect(selectedMapHtml).not.toContain('223%');
    expect(selectedMapHtml).not.toContain('Reset view');
    expect(selectedMapHtml).not.toContain('<kbd');

    const hoverHtml = renderToStaticMarkup(
      createElement(HoverTooltip, {
        snapshot: dataset.states.CA!,
        slice: {
          ...resolveStateSlice(dataset.states.CA!, 38, true),
          precipitationProb: 75,
        },
        unit: 'F',
        x: 200,
        y: 200,
      }),
    );
    expect(hoverHtml).toContain('0.11 in/h • 75%');
    expect(hoverHtml).toContain('Accumulation');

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
          daily: [
            {
              date: '2026-11-19',
              tempMaxF: 64,
              tempMinF: 53,
              precipitationSumMm: 11.4,
              precipitationProbMax: 85,
              windSpeedMaxMph: 16,
              windDirectionDomDeg: 195,
              uvIndexMax: 3,
              weatherCode: 63,
            },
          ],
          alerts: [],
        },
        isLoading: false,
        mode: 'live',
        unit: 'F',
        metric: 'precipitation',
        precipView: 'rate',
        timelineIndex: 0,
        timelineTotal: dataset.timelineHours.length,
        useTimeline: false,
        selectedCity: 'San Jose',
        onSelectCity: () => {},
        compareCodes: ['TX'],
        onToggleCompare: () => {},
        allStates: dataset.states,
        onSelectState: () => {},
        onPrintState: () => {},
        onClose: () => {},
        detailedStateMode: true,
        onToggleDetailedStateMode: () => {},
        citiesWeather: caCitiesWeather,
      }),
    );
    expect(drawerHtml).toContain('California');
    expect(drawerHtml).toContain('Elev 87m • America/Los_Angeles');
    expect(drawerHtml).not.toMatch(/<span[^>]*class="[^"]*truncate[^"]*"[^>]*>Elev 87m/);
    expect(drawerHtml).not.toMatch(/<select[^>]*class="[^"]*truncate[^"]*"/);
    expect(drawerHtml).toContain('Precipitation');
    expect(drawerHtml).toContain('0.11 in/h');
    expect(drawerHtml).toContain('75% chance');
    expect(drawerHtml).toContain('0.45 in');
    expect(drawerHtml).toContain('85%');
    expect(drawerHtml).toContain('Pressure &amp; Clouds');
    expect(drawerHtml).toContain('Cloud cover 77%');
    expect(drawerHtml).toContain('Precip &amp; Prob %');
    expect(drawerHtml).toContain('Compare States (1/3)');
    expect(drawerHtml).toMatch(/value="San Jose"[^>]*selected=""/);
    expect(drawerHtml).not.toContain('>Alerts<');

    const sampleAlerts: WeatherAlert[] = Array.from({ length: 6 }, (_, idx) => ({
      id: `alert-${idx + 1}`,
      event: idx === 5 ? 'High Wind Warning' : `Flood Watch ${idx + 1}`,
      severity: 'Moderate',
      urgency: 'Expected',
      headline: `Alert headline ${idx + 1}`,
      description: `Detailed description ${idx + 1}`,
      instruction: idx === 0 ? 'Move to higher ground' : null,
      effective: '2026-11-30T10:00:00Z',
      expires: '2026-12-01T10:00:00Z',
      areaDesc: `Zone Area ${idx + 1}`,
      states: ['CA'],
    }));

    const drawerWithAlertsHtml = renderToStaticMarkup(
      createElement(StateDrawer, {
        meta: STATE_BY_CODE.CA!,
        snapshot: dataset.states.CA!,
        detail: null,
        alerts: sampleAlerts,
        isLoading: false,
        mode: 'live',
        unit: 'F',
        selectedCity: 'San Jose',
        onSelectCity: () => {},
        compareCodes: [],
        onToggleCompare: () => {},
        allStates: dataset.states,
        onSelectState: () => {},
        onPrintState: () => {},
        onClose: () => {},
      }),
    );
    expect(drawerWithAlertsHtml).toContain('>Alerts<');
    expect(drawerWithAlertsHtml).toContain('6 active');
    expect(drawerWithAlertsHtml).toMatch(/aria-expanded="false"[^>]*title="Expand active alerts"/);
    expect(drawerWithAlertsHtml).not.toContain('Flood Watch 1');
    expect(drawerWithAlertsHtml).not.toContain('Zone Area 1');

    const historicalAlertsHtml = renderToStaticMarkup(
      createElement(StateDrawer, {
        meta: STATE_BY_CODE.CA!,
        snapshot: dataset.states.CA!,
        detail: null,
        alerts: sampleAlerts,
        isLoading: false,
        mode: 'historical',
        unit: 'F',
        selectedCity: 'San Jose',
        onSelectCity: () => {},
        compareCodes: [],
        onToggleCompare: () => {},
        allStates: dataset.states,
        onSelectState: () => {},
        onPrintState: () => {},
        onClose: () => {},
      }),
    );
    expect(historicalAlertsHtml).not.toContain('>Alerts<');

    const expandedAlertsHtml = renderToStaticMarkup(
      createElement(AlertsSection, {
        alerts: sampleAlerts,
        defaultExpanded: true,
      }),
    );
    expect(expandedAlertsHtml).toMatch(/aria-expanded="true"[^>]*title="Collapse active alerts"/);
    expect(expandedAlertsHtml).toContain('Flood Watch 1');
    expect(expandedAlertsHtml).toContain('Zone Area 1');
    expect(expandedAlertsHtml).toContain('High Wind Warning');
    expect(expandedAlertsHtml).toContain('Zone Area 6');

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
    expect(dryChartHtml).toContain('No measurable precipitation');
  });

  test('positions the selected city blue dot at the selected city location', () => {
    const dataset = seedHistorical as unknown as WeatherDatasetResponse;
    const laPoint = projectStateCity('CA', 'Los Angeles')!;
    const sfPoint = projectStateCity('CA', 'San Francisco')!;
    const sjPoint = projectStateCity('CA', 'San Jose')!;
    const flagstaffPoint = projectStateCity('AZ', 'Flagstaff')!;

    expect(laPoint).toBeTruthy();
    expect(sfPoint).toBeTruthy();
    expect(sjPoint).toBeTruthy();
    expect(flagstaffPoint).toBeTruthy();
    expect(sfPoint[0]).not.toBeCloseTo(laPoint[0], 1);
    expect(sfPoint[1]).not.toBeCloseTo(laPoint[1], 1);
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
      }),
    );
    expect(sfSelectedHtml).toContain(
      `<circle cx="${sfPoint[0]}" cy="${sfPoint[1]}" r="4" fill="#0284c7"`,
    );
    expect(sfSelectedHtml).not.toContain(
      `<circle cx="${laPoint[0]}" cy="${laPoint[1]}" r="4" fill="#0284c7"`,
    );

    const sjSelectedHtml = renderToStaticMarkup(
      createElement(MapCanvas, {
        states: dataset.states,
        metric: 'temperature',
        unit: 'F',
        isDark: false,
        timelineIndex: 0,
        useTimeline: false,
        selectedCode: 'CA',
        selectedCity: 'San Jose',
        onSelectState: () => {},
      }),
    );
    expect(sjSelectedHtml).toContain(
      `<circle cx="${sjPoint[0]}" cy="${sjPoint[1]}" r="4" fill="#0284c7"`,
    );

    const azDetailedFlagstaffHtml = renderToStaticMarkup(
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
    expect(azDetailedFlagstaffHtml).toContain(
      `transform="translate(${flagstaffPoint[0]}, ${flagstaffPoint[1]}) scale(`,
    );
    expect(azDetailedFlagstaffHtml).toContain('r="5" fill="#0284c7"');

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
    const caDetailedSjHtml = renderToStaticMarkup(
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
    expect(caDetailedSjHtml.match(/r="5" fill="#0284c7"/g)).toHaveLength(1);
  });
});
