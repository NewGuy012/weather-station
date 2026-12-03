import { describe, expect, test } from 'bun:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { BroadcastDock } from '../src/client/components/BroadcastDock';
import { PrintSheet } from '../src/client/components/PrintSheet';
import { StateDrawer } from '../src/client/components/StateDrawer';
import { DEFAULT_EXPORT_FILTER } from '../src/client/utils/exporters';
import {
  findMatchingHourlyIndex,
  findNearestTimelineIndex,
  formatRelativeHoursOffset,
} from '../src/client/utils/time';
import seedHistorical from '../src/server/data/seedHistorical.json';
import { STATE_BY_CODE } from '../src/shared/states';
import type { HourlyPoint, StateDetailResponse, WeatherDatasetResponse } from '../src/shared/types';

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
