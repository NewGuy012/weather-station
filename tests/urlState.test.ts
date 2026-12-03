import { describe, expect, test } from 'bun:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { TopBar } from '../src/client/components/TopBar';
import {
  type ShareableViewState,
  parseUrlState,
  serializeUrlState,
} from '../src/client/utils/urlState';
import { DEFAULT_HISTORICAL_PRESET } from '../src/shared/presets';
import { US_STATES } from '../src/shared/states';

const BASE_STATE: ShareableViewState = {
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

describe('Shareable URL State', () => {
  test('omits defaults for clean root URL and round-trips live & historical views', () => {
    expect(serializeUrlState(BASE_STATE)).toBe('');
    expect(parseUrlState('')).toEqual({});

    const liveForecastQuery = serializeUrlState({
      ...BASE_STATE,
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
    expect(liveForecastQuery).toContain('state=CA');
    expect(liveForecastQuery).toContain('city=San+Francisco');
    expect(liveForecastQuery).toContain('detail=1');
    expect(liveForecastQuery).toContain('metric=precipitation');
    expect(liveForecastQuery).toContain('precip=chance');
    expect(liveForecastQuery).toContain('radar=1');
    expect(liveForecastQuery).toContain('wind=1');
    expect(liveForecastQuery).toContain('fx=0');
    expect(liveForecastQuery).toContain('alerts=0');
    expect(liveForecastQuery).toContain('t=18');

    const parsedLive = parseUrlState(liveForecastQuery);
    expect(parsedLive).toEqual({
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

    const anomalyQuery = serializeUrlState({
      ...BASE_STATE,
      metric: 'temperatureAnomaly',
    });
    expect(anomalyQuery).toBe('?metric=temperatureAnomaly');
    expect(parseUrlState(anomalyQuery)).toEqual({ metric: 'temperatureAnomaly' });

    // Primary city is omitted to keep URLs concise
    expect(
      serializeUrlState({
        ...BASE_STATE,
        selectedCode: 'CA',
        selectedCity: 'Los Angeles',
      }),
    ).toBe('?state=CA');

    const presetQuery = serializeUrlState({
      ...BASE_STATE,
      mode: 'historical',
      presetId: 'feb-2021-freeze',
      startDate: '2021-02-14',
      endDate: '2021-02-17',
      showWeatherFx: false,
      timelineIndex: 14, // matches preset defaultFrameIndex -> omitted
    });
    expect(presetQuery).toBe('?mode=historical&preset=feb-2021-freeze');
    expect(parseUrlState(presetQuery)).toEqual({
      mode: 'historical',
      presetId: 'feb-2021-freeze',
      startDate: '2021-02-14',
      endDate: '2021-02-17',
    });

    const customHistQuery = serializeUrlState({
      ...BASE_STATE,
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
  });

  test('rejects invalid, oversized, out-of-range, and prototype-polluting query params', () => {
    expect(parseUrlState('?state=__proto__&city=Hack&detail=1')).toEqual({});
    expect(parseUrlState('?state=toString&metric=constructor')).toEqual({});
    expect(parseUrlState('?state=CA&city=Atlantis')).toEqual({ selectedCode: 'CA' });
    expect(parseUrlState('?state=ca&city=san+diego')).toEqual({
      selectedCode: 'CA',
      selectedCity: 'San Diego',
    });

    // Historical validation mirrors backend bounds (1940..present, start<=end, <=10 days)
    expect(parseUrlState('?mode=historical&preset=unknown')).toEqual({ mode: 'historical' });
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
    expect(parseUrlState('?t=1.5')).toEqual({});
    expect(parseUrlState('?t=999999')).toEqual({});
  });

  test('renders Copy Link control in TopBar', () => {
    const html = renderToStaticMarkup(
      createElement(TopBar, {
        mode: 'live',
        onModeChange: () => {},
        unit: 'F',
        onUnitChange: () => {},
        theme: 'dark',
        onThemeToggle: () => {},
        startDate: '2026-11-15',
        endDate: '2026-11-19',
        onSelectPreset: () => {},
        onSelectCustomDates: () => {},
        statesMeta: US_STATES,
        onSelectState: () => {},
        onRefresh: () => {},
        onOpenExport: () => {},
        isLoading: false,
        sourceLabel: 'Live Open-Meteo • Fresh',
      }),
    );
    expect(html).toContain('aria-label="Copy shareable link"');
  });
});
