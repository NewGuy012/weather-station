import { describe, expect, test } from 'bun:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  App,
  INITIAL_MODE_WEATHER_FX_STATE,
  modeWeatherFxReducer,
} from '../src/client/App';
import { BroadcastDock } from '../src/client/components/BroadcastDock';
import { DrawerWeatherBackdrop } from '../src/client/components/DrawerWeatherBackdrop';
import { MapCanvas } from '../src/client/components/MapCanvas';
import { WeatherEffectsOverlay } from '../src/client/components/WeatherEffectsOverlay';
import { WeatherIcon } from '../src/client/components/WeatherIcon';
import seedHistorical from '../src/server/data/seedHistorical.json';
import type { MetricLayer, WeatherAlert, WeatherDatasetResponse } from '../src/shared/types';
import {
  type PhenomenonTelemetry,
  buildCityShowcasePhenomena,
  buildShowcasePhenomena,
  classifyWeatherPhenomenon,
  hasActiveMapFx,
} from '../src/shared/weatherPhenomena';

function classify(
  overrides: Partial<PhenomenonTelemetry>,
  alerts?: WeatherAlert[],
  metric?: MetricLayer,
) {
  return classifyWeatherPhenomenon(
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
}

function makeAlert(event: string, severity: WeatherAlert['severity'] = 'Severe'): WeatherAlert {
  return {
    id: `alert-${event}`,
    event,
    severity,
    urgency: 'Immediate',
    headline: event,
    description: event,
    instruction: null,
    effective: '2026-11-25T00:00:00Z',
    expires: '2026-11-25T06:00:00Z',
    areaDesc: 'Test County',
    states: ['TX'],
  };
}

describe('Weather Phenomena Classifier', () => {
  test('classifies WMO codes, ERA5 upgrades, prioritized alerts, and metric-contextual FX', () => {
    const cases: Array<[string, ReturnType<typeof classify>]> = [
      ['rain', classify({ weatherCode: 63, precipitationMm: 2.5 })],
      ['drizzle', classify({ weatherCode: 51, precipitationMm: 0.2 })],
      ['fog', classify({ weatherCode: 45 })],
      ['thunderstorm', classify({ weatherCode: 95, precipitationMm: 4, temperatureF: 74 })],
      ['hail', classify({ weatherCode: 99, precipitationMm: 8, temperatureF: 70 })],
      ['blizzard', classify({ weatherCode: 73, precipitationMm: 1.5, temperatureF: 18, windSpeedMph: 28 })],
      ['snow', classify({ weatherCode: 73, precipitationMm: 1.5, temperatureF: 24, windSpeedMph: 9 })],
      ['freezing-rain', classify({ weatherCode: 61, precipitationMm: 1.2, temperatureF: 29, windSpeedMph: 14 })],
      ['thunderstorm', classify({ weatherCode: 65, precipitationMm: 7.2, temperatureF: 76, windSpeedMph: 18 })],
      ['cyclone', classify({ weatherCode: 65, precipitationMm: 9, temperatureF: 55, windSpeedMph: 45 })],
      ['cyclone', classify({ weatherCode: 3 }, [makeAlert('Dense Fog Advisory', 'Minor'), makeAlert('Tornado Warning', 'Extreme')])],
      ['hail', classify({ weatherCode: 63, precipitationMm: 3 }, [makeAlert('Severe Thunderstorm Warning (Large Hail)')])],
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
  });

  test('builds regional and city FX showcase sets', () => {
    const dataset = seedHistorical as unknown as WeatherDatasetResponse;
    const showcase = buildShowcasePhenomena(dataset.states);
    expect(Object.keys(showcase)).toHaveLength(50);

    const activeTypes = new Set(Object.values(showcase).map((s) => s.phenomenon));
    for (const p of ['rain', 'fog', 'blizzard', 'hail', 'thunderstorm', 'cyclone', 'heat', 'frost', 'uv', 'aqi'] as const) {
      expect(activeTypes.has(p)).toBe(true);
    }

    const cityShowcase = buildCityShowcasePhenomena([
      { rank: 1, name: 'Los Angeles' },
      { rank: 2, name: 'San Diego' },
    ]);
    expect(Object.keys(cityShowcase)).toEqual(['Los Angeles', 'San Diego']);
  });
});

describe('Weather FX Rendering Smoke Tests', () => {
  test('renders WeatherIcon glyphs, DrawerWeatherBackdrop, overlay canvas, and FX controls', () => {
    const rainSvg = renderToStaticMarkup(createElement(WeatherIcon, { code: 63, animated: true }));
    expect(rainSvg).toContain('ws-anim-rain');
    const staticHailSvg = renderToStaticMarkup(createElement(WeatherIcon, { code: 99 }));
    expect(staticHailSvg).not.toContain('ws-anim-');

    const backdropHtml = renderToStaticMarkup(
      createElement(DrawerWeatherBackdrop, { phenomenon: 'thunderstorm' }),
    );
    expect(backdropHtml).toContain('ws-anim-sheet-flash');

    const dataset = seedHistorical as unknown as WeatherDatasetResponse;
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

    const visibleOverlayHtml = renderToStaticMarkup(
      createElement(WeatherEffectsOverlay, {
        visible: true,
        states: dataset.states,
        metric: 'precipitation',
        timelineIndex: 30,
        useTimeline: true,
        isDark: true,
        showcase: true,
      }),
    );
    expect(visibleOverlayHtml).toContain('width="1950"');

    const dockHtml = renderToStaticMarkup(
      createElement(BroadcastDock, {
        mode: 'historical',
        timelineHours: ['2026-11-15T00:00Z'],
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
        fxShowcase: true,
        onToggleFxShowcase: () => {},
      }),
    );
    expect(dockHtml).toContain('FX Showcase');

    const liveDockHtml = renderToStaticMarkup(
      createElement(BroadcastDock, {
        mode: 'live',
        timelineHours: ['2026-11-30T00:00Z', '2026-11-30T01:00Z'],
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
        fxShowcase: false,
        onToggleFxShowcase: () => {},
        activeFxCount: 14,
      }),
    );
    expect(liveDockHtml).toContain('aria-expanded="false"');
    expect(liveDockHtml).toContain('14 FX');
    expect(liveDockHtml).toContain('48h Forecast');
    expect(liveDockHtml).not.toContain('type="range"');

    const expandedLiveDockHtml = renderToStaticMarkup(
      createElement(BroadcastDock, {
        mode: 'live',
        timelineHours: ['2026-11-30T00:00Z', '2026-11-30T02:00Z'],
        timelineIndex: 0,
        onTimelineChange: () => {},
        isTimelinePlaying: false,
        onToggleTimelinePlay: () => {},
        timelineSpeed: 1,
        onCycleTimelineSpeed: () => {},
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
        radarFrameIndex: 0,
        onRadarFrameChange: () => {},
        isRadarPlaying: false,
        onToggleRadarPlay: () => {},
        radarOpacity: 0.75,
        onRadarOpacityChange: () => {},
        radarLoading: false,
        showWeatherFx: true,
        expanded: true,
        liveTimestamp: '2026-11-30T20:06:25.123Z',
        timeZoneMode: 'utc',
        onReturnToLive: () => {},
      }),
    );
    expect(expandedLiveDockHtml).toContain('Live Observations');
    expect(expandedLiveDockHtml).toContain('Nov 30, 20:06 UTC');
    expect(expandedLiveDockHtml).toContain('20:05 UTC');
    expect(expandedLiveDockHtml).not.toContain('Nov 30, 00:00 UTC');

    const scrubbedLiveDockHtml = renderToStaticMarkup(
      createElement(BroadcastDock, {
        mode: 'live',
        timelineHours: ['2026-11-30T00:00Z', '2026-11-30T02:00Z'],
        timelineIndex: 1,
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
        expanded: true,
        liveTimestamp: '2026-11-30T20:06:25.123Z',
        timeZoneMode: 'utc',
        onReturnToLive: () => {},
      }),
    );
    expect(scrubbedLiveDockHtml).toContain('48h Forecast Sweep');
    expect(scrubbedLiveDockHtml).toContain('Nov 30, 02:00 UTC');
    expect(scrubbedLiveDockHtml).toContain('Return to current live observations');

    const mapBadgesHtml = renderToStaticMarkup(
      createElement(MapCanvas, {
        states: dataset.states,
        metric: 'precipitation',
        unit: 'F',
        isDark: false,
        timelineIndex: 30,
        useTimeline: true,
        selectedCode: null,
        onSelectState: () => {},
        showWeatherFx: true,
        fxShowcase: true,
      }),
    );
    expect(mapBadgesHtml).toContain('ws-anim-vortex');
  });

  test('defaults to live mode with Weather FX on, dock collapsed, and Live before Historical', () => {
    expect(INITIAL_MODE_WEATHER_FX_STATE).toEqual({
      mode: 'live',
      showWeatherFx: true,
      dockExpanded: false,
    });

    const appHtml = renderToStaticMarkup(createElement(App));
    expect(appHtml).toMatch(/aria-pressed="true"[^>]*title="Toggle animated Weather FX on map \(A\)"/);
    expect(appHtml.indexOf('aria-label="Live mode"')).toBeLessThan(
      appHtml.indexOf('aria-label="Historical mode"'),
    );
    expect(appHtml).toContain('aria-label="Settings"');

    let state = INITIAL_MODE_WEATHER_FX_STATE;
    // Manual toggles in live mode
    state = modeWeatherFxReducer(state, { type: 'toggleWeatherFx' });
    expect(state).toEqual({ mode: 'live', showWeatherFx: false, dockExpanded: false });
    state = modeWeatherFxReducer(state, { type: 'toggleDockExpanded' });
    expect(state).toEqual({ mode: 'live', showWeatherFx: false, dockExpanded: true });

    // Re-selecting the active mode preserves manual toggle state
    expect(modeWeatherFxReducer(state, { type: 'setMode', mode: 'live' })).toBe(state);

    // Switching to historical mode disables Weather FX and expands BroadcastDock by default
    state = modeWeatherFxReducer(state, { type: 'setMode', mode: 'historical' });
    expect(state).toEqual({ mode: 'historical', showWeatherFx: false, dockExpanded: true });

    // Manual toggle in historical mode is preserved when loading another historical window
    state = modeWeatherFxReducer(state, { type: 'toggleWeatherFx' });
    expect(state).toEqual({ mode: 'historical', showWeatherFx: true, dockExpanded: true });
    expect(modeWeatherFxReducer(state, { type: 'setMode', mode: 'historical' })).toBe(state);

    // Switching back to live mode enables Weather FX and collapses BroadcastDock by default
    state = modeWeatherFxReducer(state, { type: 'setMode', mode: 'live' });
    expect(state).toEqual({ mode: 'live', showWeatherFx: true, dockExpanded: false });

    // Enabling radar can explicitly expand the dock
    state = modeWeatherFxReducer(state, { type: 'setDockExpanded', expanded: true });
    expect(state).toEqual({ mode: 'live', showWeatherFx: true, dockExpanded: true });
  });
});
