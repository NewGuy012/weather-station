import { describe, expect, test } from 'bun:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { AlertsFeedPopover } from '../src/client/components/AlertsFeedPopover';
import { BroadcastDock } from '../src/client/components/BroadcastDock';
import { MapCanvas } from '../src/client/components/MapCanvas';
import { MetricToolbar } from '../src/client/components/MetricToolbar';
import { PrintSheet } from '../src/client/components/PrintSheet';
import { StateDrawer } from '../src/client/components/StateDrawer';
import { HoverTooltip } from '../src/client/components/StateTooltip';
import {
  countAlertsBySeverity,
  getUniqueSortedAlerts,
  isHighSeverityAlert,
} from '../src/client/utils/alerts';
import { DEFAULT_EXPORT_FILTER } from '../src/client/utils/exporters';
import { resolveStateSlice } from '../src/client/utils/scales';
import {
  findMatchingHourlyIndex,
  findNearestTimelineIndex,
  formatRelativeHoursOffset,
} from '../src/client/utils/time';
import seedHistorical from '../src/server/data/seedHistorical.json';
import { STATE_BY_CODE } from '../src/shared/states';
import type {
  HourlyPoint,
  StateDetailResponse,
  WeatherAlert,
  WeatherDatasetResponse,
} from '../src/shared/types';

function makeHourly(time: string, tempF: number): HourlyPoint {
  return {
    time,
    temperatureF: tempF,
    apparentTemperatureF: tempF,
    dewPointF: 45,
    humidity: 60,
    precipitationMm: 0,
    precipitationProb: 20,
    windSpeedMph: 8,
    windGustMph: 14,
    windDirectionDeg: 240,
    pressureHpa: 1014,
    cloudCoverPct: 25,
    uvIndex: 2,
    weatherCode: 0,
  };
}

describe('Live 72-Hour Forecast Sweep', () => {
  test('locates nearest frame, formats hour offsets, and maps UTC frames across US timezones', () => {
    const timeline = [
      '2026-12-02T18:00Z',
      '2026-12-02T20:00Z',
      '2026-12-02T22:00Z',
      '2026-12-03T06:00Z',
    ];
    expect(findNearestTimelineIndex(timeline, '2026-12-02T20:40:00Z')).toBe(1);
    expect(findNearestTimelineIndex(timeline, '2026-12-02T21:15:00Z')).toBe(2);
    expect(findNearestTimelineIndex([], '2026-12-02T21:15:00Z')).toBe(0);

    expect(formatRelativeHoursOffset('2026-12-02T20:00Z', '2026-12-02T20:20:00Z')).toBe('Now');
    expect(formatRelativeHoursOffset('2026-12-03T02:00Z', '2026-12-02T20:00:00Z')).toBe('+6h');
    expect(formatRelativeHoursOffset('2026-12-02T16:00Z', '2026-12-02T20:00:00Z')).toBe('-4h');
    expect(formatRelativeHoursOffset(undefined, '2026-12-02T20:00:00Z')).toBeNull();

    // Detail hourly points in America/Los_Angeles (UTC-8 in Dec): 2026-12-03T06:00Z == 2026-12-02T22:00 PST
    const laHourly = Array.from({ length: 24 }, (_, h) =>
      makeHourly(`2026-12-02T${String(h).padStart(2, '0')}:00`, 50 + h),
    );
    expect(findMatchingHourlyIndex(laHourly, '2026-12-03T06:00Z', 'America/Los_Angeles')).toBe(22);
    // Out-of-window UTC time returns null rather than misaligning
    expect(findMatchingHourlyIndex(laHourly, '2026-12-02T04:00Z', 'America/Los_Angeles')).toBeNull();
    // Eastern timezone (UTC-5 in Dec): 2026-12-03T02:00Z == 2026-12-02T21:00 EST
    expect(findMatchingHourlyIndex(laHourly, '2026-12-03T02:00Z', 'America/New_York')).toBe(21);
    // Pacific/Honolulu (UTC-10): 2026-12-03T04:00Z == 2026-12-02T18:00 HST
    expect(findMatchingHourlyIndex(laHourly, '2026-12-03T04:00Z', 'Pacific/Honolulu')).toBe(18);
  });

  test('renders Live Forecast Sweep dock, StateDrawer forecast badge, and PrintSheet label', () => {
    const base = seedHistorical as unknown as WeatherDatasetResponse;
    const liveDataset: WeatherDatasetResponse = {
      ...base,
      mode: 'live',
      source: 'open-meteo-forecast',
      fetchedAt: '2026-12-02T18:00:00Z',
      timelineHours: ['2026-12-02T18:00Z', '2026-12-03T00:00Z', '2026-12-03T06:00Z'],
    };

    const dockPreviewHtml = renderToStaticMarkup(
      createElement(BroadcastDock, {
        mode: 'live',
        timelineHours: liveDataset.timelineHours,
        timelineIndex: 2,
        onTimelineChange: () => {},
        isTimelinePlaying: false,
        onToggleTimelinePlay: () => {},
        timelineSpeed: 1,
        onCycleTimelineSpeed: () => {},
        isForecastPreview: true,
        liveReferenceTime: liveDataset.fetchedAt,
        onResetToLiveNow: () => {},
        showRadar: true,
        radarFrames: [],
        radarFrameIndex: 0,
        onRadarFrameChange: () => {},
        isRadarPlaying: false,
        onToggleRadarPlay: () => {},
        radarOpacity: 0.75,
        onRadarOpacityChange: () => {},
        radarLoading: false,
        expanded: true,
        timeZoneMode: 'utc',
      }),
    );
    expect(dockPreviewHtml).toContain('Forecast Sweep');
    expect(dockPreviewHtml).toContain('+12h');
    expect(dockPreviewHtml).toContain('>Now</button>');
    expect(dockPreviewHtml).toContain('NOAA MRMS Radar');

    const collapsedPreview = renderToStaticMarkup(
      createElement(BroadcastDock, {
        mode: 'live',
        timelineHours: liveDataset.timelineHours,
        timelineIndex: 1,
        onTimelineChange: () => {},
        isTimelinePlaying: false,
        onToggleTimelinePlay: () => {},
        timelineSpeed: 1,
        onCycleTimelineSpeed: () => {},
        isForecastPreview: true,
        liveReferenceTime: liveDataset.fetchedAt,
        showRadar: false,
        radarFrames: [],
        radarFrameIndex: 0,
        onRadarFrameChange: () => {},
        isRadarPlaying: false,
        onToggleRadarPlay: () => {},
        radarOpacity: 0.75,
        onRadarOpacityChange: () => {},
        radarLoading: false,
        expanded: false,
        timeZoneMode: 'utc',
      }),
    );
    expect(collapsedPreview).toContain('+6h');

    const detail: StateDetailResponse = {
      mode: 'live',
      code: 'CA',
      name: 'California',
      city: 'Los Angeles',
      lat: 34.05,
      lon: -118.24,
      elevationM: 89,
      timezone: 'America/Los_Angeles',
      fetchedAt: liveDataset.fetchedAt,
      cached: false,
      startDate: '2026-12-02',
      endDate: '2026-12-04',
      current: liveDataset.states.CA!.current,
      hourly: [
        makeHourly('2026-12-02T10:00', 61),
        makeHourly('2026-12-02T16:00', 74),
        makeHourly('2026-12-02T22:00', 55),
      ],
      daily: [],
      alerts: [],
    };

    const drawerHtml = renderToStaticMarkup(
      createElement(StateDrawer, {
        meta: STATE_BY_CODE.CA!,
        snapshot: liveDataset.states.CA!,
        detail,
        isLoading: false,
        mode: 'live',
        unit: 'F',
        timelineIndex: 2,
        timelineTotal: 3,
        useTimeline: true,
        activeTimelineIso: '2026-12-03T06:00Z',
        selectedCity: 'Los Angeles',
        onSelectCity: () => {},
        onPrintState: () => {},
        onClose: () => {},
      }),
    );
    expect(drawerHtml).toContain('Forecast');
    expect(drawerHtml).toContain('55°F');

    const printForecastHtml = renderToStaticMarkup(
      createElement(PrintSheet, {
        scope: 'national',
        filter: DEFAULT_EXPORT_FILTER,
        dataset: liveDataset,
        detail: null,
        unit: 'F',
        timelineIndex: 2,
        useTimeline: true,
        timeZoneMode: 'utc',
      }),
    );
    expect(printForecastHtml).toContain('Live Forecast Preview');
  });
});

describe('Interactive Alerts Feed & Clickable Polygons', () => {
  const sampleAlerts: WeatherAlert[] = [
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

  test('deduplicates multi-state alerts, sorts by severity, and counts high-severity alerts', () => {
    const byState: Record<string, WeatherAlert[]> = {
      ND: [sampleAlerts[0]!],
      TX: [sampleAlerts[2]!, sampleAlerts[1]!],
      OK: [sampleAlerts[1]!],
    };
    const unique = getUniqueSortedAlerts(byState);
    expect(unique.map((a) => a.id)).toEqual(['alert-extreme', 'alert-severe', 'alert-minor']);
    expect(countAlertsBySeverity(unique)).toEqual({ total: 3, severeOrExtreme: 2 });
    expect(isHighSeverityAlert(sampleAlerts[1]!)).toBe(true);
    expect(isHighSeverityAlert(sampleAlerts[0]!)).toBe(false);
  });

  test('renders AlertsFeedPopover, MetricToolbar feed button, auto-expanded StateDrawer alert, and interactive polygon', () => {
    const dataset = seedHistorical as unknown as WeatherDatasetResponse;
    const byState: Record<string, WeatherAlert[]> = {
      ND: [sampleAlerts[0]!],
      TX: [sampleAlerts[1]!, sampleAlerts[2]!],
      OK: [sampleAlerts[1]!],
    };

    const feedHtml = renderToStaticMarkup(
      createElement(AlertsFeedPopover, {
        alerts: getUniqueSortedAlerts(byState),
        onSelectAlert: () => {},
        onClose: () => {},
      }),
    );
    expect(feedHtml).toContain('Active NWS Alerts');
    expect(feedHtml).toContain('All (3)');
    expect(feedHtml).toContain('Extreme &amp; Severe (2)');
    expect(feedHtml).toContain('Tornado Warning');
    expect(feedHtml).toContain('TX');
    expect(feedHtml).toContain('OK');

    const toolbarHtml = renderToStaticMarkup(
      createElement(MetricToolbar, {
        metric: 'temperature',
        onMetricChange: () => {},
        unit: 'F',
        mode: 'live',
        showRadar: false,
        onToggleRadar: () => {},
        showWind: false,
        onToggleWind: () => {},
        showAlertPolygons: true,
        onToggleAlertPolygons: () => {},
        alertsCount: 3,
        alertsByState: byState,
        onSelectAlert: () => {},
      }),
    );
    expect(toolbarHtml).toContain('aria-label="Browse 3 active alerts"');

    const drawerHtml = renderToStaticMarkup(
      createElement(StateDrawer, {
        meta: STATE_BY_CODE.TX!,
        snapshot: dataset.states.TX!,
        detail: null,
        alerts: byState.TX,
        isLoading: false,
        mode: 'live',
        unit: 'F',
        selectedCity: 'Austin',
        onSelectCity: () => {},
        onPrintState: () => {},
        onClose: () => {},
        focusedAlertId: 'alert-extreme',
      }),
    );
    expect(drawerHtml).toContain('Take shelter immediately.');
    expect(drawerHtml).toContain('Large and dangerous tornado spotted on radar.');

    const tooltipHtml = renderToStaticMarkup(
      createElement(HoverTooltip, {
        snapshot: dataset.states.TX!,
        slice: resolveStateSlice(dataset.states.TX!, 0, false),
        unit: 'F',
        x: 150,
        y: 150,
        alerts: byState.TX,
        highlightedAlert: { event: 'Tornado Warning', severity: 'Extreme' },
      }),
    );
    expect(tooltipHtml).toContain('Tornado Warning');
    expect(tooltipHtml).toContain('Click alert polygon to inspect');

    const mapHtml = renderToStaticMarkup(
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
        onSelectAlertPolygon: () => {},
        alertPolygons: {
          type: 'FeatureCollection',
          features: [
            {
              type: 'Feature',
              geometry: {
                type: 'Polygon',
                coordinates: [[[-98, 30], [-97, 30], [-97, 31], [-98, 31], [-98, 30]]],
              },
              properties: {
                id: 'alert-extreme',
                event: 'Tornado Warning',
                severity: 'Extreme',
                states: 'TX,OK',
              },
            },
          ],
        },
      }),
    );
    expect(mapHtml).toContain('pointer-events-auto');
    expect(mapHtml).toContain('cursor-pointer');
  });
});
