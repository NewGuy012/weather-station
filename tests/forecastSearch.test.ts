import { describe, expect, test } from 'bun:test';
import { type ComponentProps, createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ExportModal } from '../src/client/components/ExportModal';
import { ForecastSearchModal } from '../src/client/components/ForecastSearchModal';
import { PrintSheet } from '../src/client/components/PrintSheet';
import {
  type ExportFilterConfig,
  buildFilteredDatasetPayload,
  buildForecastStatesCsv,
  convertExportFilterUnit,
  createTempCondition,
  resolveExportContext,
  resolveForecastExportDetails,
} from '../src/client/utils/exporters';
import type { ForecastSearchConfig } from '../src/client/utils/forecastSearch';
import {
  DEFAULT_FORECAST_SEARCH_CONFIG,
  convertForecastSearchUnit,
  createForecastCondition,
  evaluateForecastSearch,
  getForecastSearchExamples,
  getForecastTempRange,
  resolveForecastDaySlots,
} from '../src/client/utils/forecastSearch';
import seedHistorical from '../src/server/data/seedHistorical.json';
import type {
  ForecastDaySummary,
  StateForecastSnapshot,
  StatesForecastResponse,
  WeatherDatasetResponse,
} from '../src/shared/types';

function makeDay(
  date: string,
  tempMaxF: number,
  tempMinF: number,
  tempMeanF = Math.round((tempMaxF + tempMinF) / 2),
  overrides: Partial<ForecastDaySummary> = {},
): ForecastDaySummary {
  return {
    date,
    tempMaxF,
    tempMinF,
    tempMeanF,
    apparentTempMaxF: tempMaxF + 1,
    apparentTempMinF: tempMinF - 1,
    weatherCode: 0,
    precipitationSumMm: 0,
    precipitationProbMax: 10,
    windSpeedMaxMph: 9,
    windDirectionDominantDeg: 180,
    humidityMean: 52,
    uvIndexMax: 5,
    ...overrides,
  };
}

function makeState(
  code: string,
  name: string,
  city: string,
  temps: Array<[date: string, max: number, min: number, mean?: number]>,
): StateForecastSnapshot {
  return {
    code,
    name,
    city,
    lat: 35,
    lon: -100,
    timezone: 'America/Chicago',
    days: temps.map(([date, max, min, mean]) => makeDay(date, max, min, mean)),
  };
}

const SAMPLE_DATES = [
  '2026-12-04',
  '2026-12-05',
  '2026-12-06',
  '2026-12-07',
  '2026-12-08',
  '2026-12-09',
];

const SAMPLE_FORECAST: StatesForecastResponse = {
  source: 'open-meteo-forecast',
  cached: false,
  fetchedAt: '2026-12-05T18:00:00Z',
  dates: SAMPLE_DATES,
  states: {
    TX: makeState('TX', 'Texas', 'Austin', [
      ['2026-12-04', 72, 50, 61],
      ['2026-12-05', 75, 52, 64],
      ['2026-12-06', 58, 42, 50],
      ['2026-12-07', 82, 58, 70],
      ['2026-12-08', 88, 62, 75],
      ['2026-12-09', 84, 60, 72],
    ]),
    AZ: makeState('AZ', 'Arizona', 'Phoenix', [
      ['2026-12-04', 78, 52, 65],
      ['2026-12-05', 80, 54, 67],
      ['2026-12-06', 84, 57, 71],
      ['2026-12-07', 86, 58, 72],
      ['2026-12-08', 91, 61, 76],
      ['2026-12-09', 89, 60, 74],
    ]),
    FL: makeState('FL', 'Florida', 'Miami', [
      ['2026-12-04', 80, 66, 73],
      ['2026-12-05', 82, 68, 75],
      ['2026-12-06', 83, 69, 76],
      ['2026-12-07', 84, 69, 77],
      ['2026-12-08', 85, 70, 78],
      ['2026-12-09', 86, 71, 79],
    ]),
    MN: makeState('MN', 'Minnesota', 'Minneapolis', [
      ['2026-12-04', 28, 12, 20],
      ['2026-12-05', 30, 14, 22],
      ['2026-12-06', 34, 18, 26],
      ['2026-12-07', 31, 15, 23],
      ['2026-12-08', 36, 20, 28],
      ['2026-12-09', 38, 22, 30],
    ]),
  },
};

const LOCAL_DEC_5 = new Date(2026, 11, 5, 20, 0, 0);

describe('Forecast Search Engine', () => {
  test('resolves local day slots cleanly across timezones and fallbacks', () => {
    const dec5Slots = resolveForecastDaySlots(SAMPLE_FORECAST, LOCAL_DEC_5);
    expect(dec5Slots.map((s) => [s.offset, s.date, s.shortLabel])).toEqual([
      [0, '2026-12-05', 'Today'],
      [1, '2026-12-06', '+1d'],
      [2, '2026-12-07', '+2d'],
      [3, '2026-12-08', '+3d'],
    ]);
    expect(dec5Slots[3]?.label).toContain('+3 Days');

    // Midnight rollover (viewer already on Dec 6 while past_days=1..forecast_days=5 still includes Dec 6..9)
    const dec6Slots = resolveForecastDaySlots(SAMPLE_FORECAST, new Date(2026, 11, 6, 1, 0, 0));
    expect(dec6Slots.map((s) => s.date)).toEqual([
      '2026-12-06',
      '2026-12-07',
      '2026-12-08',
      '2026-12-09',
    ]);

    // Clock far outside forecast range falls back to fetchedAt window
    const outOfRangeSlots = resolveForecastDaySlots(SAMPLE_FORECAST, new Date(2027, 4, 1));
    expect(outOfRangeSlots.map((s) => s.date)).toEqual([
      '2026-12-05',
      '2026-12-06',
      '2026-12-07',
      '2026-12-08',
    ]);

    // Short fixture skips yesterday fallback cleanly
    const shortSlots = resolveForecastDaySlots(
      { dates: ['2026-12-05', '2026-12-06'], fetchedAt: '2026-12-05T12:00:00Z' },
      new Date(2027, 0, 1),
    );
    expect(shortSlots.map((s) => s.date)).toEqual(['2026-12-05', '2026-12-06']);
  });

  test('converts unit thresholds and computes forecast temperature ranges', () => {
    const converted = convertForecastSearchUnit(
      {
        combinator: 'and',
        conditions: [
          createForecastCondition({ dayOffset: 3, tempMetric: 'max', operator: 'gt', value: '86' }),
          createForecastCondition({ dayOffset: 1, tempMetric: 'min', operator: 'lte', value: '' }),
          createForecastCondition({ dayOffset: 2, tempMetric: 'mean', operator: 'eq', value: 'abc' }),
        ],
      },
      'F',
      'C',
    );
    expect(converted.conditions.map((c) => c.value)).toEqual(['30', '', 'abc']);

    expect(getForecastTempRange(SAMPLE_FORECAST, '2026-12-08', 'max', 'F')).toEqual({
      min: 36,
      max: 91,
    });
    expect(getForecastTempRange(SAMPLE_FORECAST, '2026-12-08', 'min', 'C')).toEqual({
      min: -7,
      max: 21,
    });
  });

  test('evaluates single-day, cross-day, AND/OR, operators, metrics, and empty states', () => {
    // Primary prompt example: > 85F forecasted 3 days in the future (2026-12-08)
    const gt85In3d = evaluateForecastSearch(
      SAMPLE_FORECAST,
      {
        combinator: 'and',
        conditions: [createForecastCondition({ dayOffset: 3, tempMetric: 'max', operator: 'gt', value: '85' })],
      },
      'F',
      LOCAL_DEC_5,
    );
    expect(gt85In3d.matches.map((m) => m.state.code)).toEqual(['AZ', 'TX']);
    expect(gt85In3d.filterSummary).toBe('+3d High > 85°F');
    expect(gt85In3d.referencedOffsets).toEqual([3]);

    // >= 85F includes Florida (85F)
    const gte85In3d = evaluateForecastSearch(
      SAMPLE_FORECAST,
      {
        combinator: 'and',
        conditions: [createForecastCondition({ dayOffset: 3, tempMetric: 'max', operator: 'gte', value: '85' })],
      },
      'F',
      LOCAL_DEC_5,
    );
    expect(gte85In3d.matches.map((m) => m.state.code)).toEqual(['AZ', 'FL', 'TX']);

    // = 76F on +3d Daily Mean matches AZ (76F)
    const eqMean = evaluateForecastSearch(
      SAMPLE_FORECAST,
      {
        combinator: 'and',
        conditions: [createForecastCondition({ dayOffset: 3, tempMetric: 'mean', operator: 'eq', value: '76' })],
      },
      'F',
      LOCAL_DEC_5,
    );
    expect(eqMean.matches.map((m) => m.state.code)).toEqual(['AZ']);

    // Cross-day AND: +1d High < 60F AND +3d High > 70F -> Texas (58 -> 88), excludes MN (34 -> 36) and AZ/FL (84/83 -> 91/85)
    const warming = evaluateForecastSearch(
      SAMPLE_FORECAST,
      {
        combinator: 'and',
        conditions: [
          createForecastCondition({ dayOffset: 1, tempMetric: 'max', operator: 'lt', value: '60' }),
          createForecastCondition({ dayOffset: 3, tempMetric: 'max', operator: 'gt', value: '70' }),
        ],
      },
      'F',
      LOCAL_DEC_5,
    );
    expect(warming.matches.map((m) => m.state.code)).toEqual(['TX']);
    expect(warming.referencedOffsets).toEqual([1, 3]);
    expect(warming.filterSummary).toBe('+1d High < 60°F AND +3d High > 70°F');

    // Cross-day OR: +2d High > 85F OR +3d Low <= 20F -> AZ (86) and MN (20)
    const orQuery: ForecastSearchConfig = {
      combinator: 'or',
      conditions: [
        createForecastCondition({ dayOffset: 2, tempMetric: 'max', operator: 'gt', value: '85' }),
        createForecastCondition({ dayOffset: 3, tempMetric: 'min', operator: 'lte', value: '20' }),
      ],
    };
    const orRes = evaluateForecastSearch(SAMPLE_FORECAST, orQuery, 'F', LOCAL_DEC_5);
    expect(orRes.matches.map((m) => m.state.code)).toEqual(['AZ', 'MN']);
    expect(orRes.matches[0]?.checks.map((c) => c.matched)).toEqual([true, false]);
    expect(orRes.matches[1]?.checks.map((c) => c.matched)).toEqual([false, true]);

    // Metric °C evaluation: +3d High > 30°C (86°F -> 30°C, 88°F -> 31°C, 91°F -> 33°C)
    const metricRes = evaluateForecastSearch(
      SAMPLE_FORECAST,
      {
        combinator: 'and',
        conditions: [createForecastCondition({ dayOffset: 3, tempMetric: 'max', operator: 'gt', value: '30' })],
      },
      'C',
      LOCAL_DEC_5,
    );
    expect(metricRes.matches.map((m) => m.state.code)).toEqual(['AZ', 'TX']);

    // Blank / invalid / zero matches
    const blank = evaluateForecastSearch(SAMPLE_FORECAST, DEFAULT_FORECAST_SEARCH_CONFIG, 'F', LOCAL_DEC_5);
    expect(blank.activeConditionCount).toBe(0);
    expect(blank.hasAnyInput).toBe(false);
    expect(blank.matches).toHaveLength(0);
    expect(blank.emptyReason).toContain('°F');

    const impossible = evaluateForecastSearch(
      SAMPLE_FORECAST,
      {
        combinator: 'and',
        conditions: [createForecastCondition({ dayOffset: 3, tempMetric: 'max', operator: 'gt', value: '120' })],
      },
      'F',
      LOCAL_DEC_5,
    );
    expect(impossible.matches).toHaveLength(0);
    expect(impossible.emptyReason).toContain('greater than 120°F');

    // Examples adapt to active unit
    expect(getForecastSearchExamples('F')[0]?.conditions[0]?.value).toBe('85');
    expect(getForecastSearchExamples('C')[0]?.conditions[0]?.value).toBe('29');
  });

  test('renders ForecastSearchModal loading, error, examples, zero-match, single-day, and cross-day views', () => {
    const baseProps = (
      overrides: Partial<ComponentProps<typeof ForecastSearchModal>> = {},
    ): ComponentProps<typeof ForecastSearchModal> => ({
      open: true,
      onClose: () => {},
      config: DEFAULT_FORECAST_SEARCH_CONFIG,
      onConfigChange: () => {},
      forecast: SAMPLE_FORECAST,
      isLoading: false,
      error: null,
      onRefresh: () => {},
      unit: 'F',
      timeZoneMode: 'utc',
      referenceNow: LOCAL_DEC_5,
      onSelectState: () => {},
      onExport: () => {},
      ...overrides,
    });

    expect(renderToStaticMarkup(createElement(ForecastSearchModal, baseProps({ open: false })))).toBe('');

    const loadingHtml = renderToStaticMarkup(
      createElement(ForecastSearchModal, baseProps({ forecast: null, isLoading: true })),
    );
    expect(loadingHtml).toContain('role="dialog"');
    expect(loadingHtml).toContain('Swimming Creatures Mode');
    expect(loadingHtml).toContain('Loading 50-state future forecast...');

    const errorHtml = renderToStaticMarkup(
      createElement(ForecastSearchModal, baseProps({ forecast: null, error: 'Upstream timeout' })),
    );
    expect(errorHtml).toContain('Upstream timeout');
    expect(errorHtml).toContain('Retry Forecast Load');

    const emptyHtml = renderToStaticMarkup(createElement(ForecastSearchModal, baseProps()));
    expect(emptyHtml).toContain('Hot in 3 days (&gt; 85°F)');
    expect(emptyHtml).toContain('36°F – 91°F');

    const zeroMatchHtml = renderToStaticMarkup(
      createElement(
        ForecastSearchModal,
        baseProps({
          config: {
            combinator: 'and',
            conditions: [createForecastCondition({ dayOffset: 3, tempMetric: 'max', operator: 'gt', value: '120' })],
          },
        }),
      ),
    );
    expect(zeroMatchHtml).toContain('No states match');
    expect(zeroMatchHtml).toMatch(/disabled=""[^>]*>.*Export \/ Print<\/span><\/button>/);

    const singleDayHtml = renderToStaticMarkup(
      createElement(
        ForecastSearchModal,
        baseProps({
          config: {
            combinator: 'and',
            conditions: [createForecastCondition({ dayOffset: 3, tempMetric: 'max', operator: 'gt', value: '85' })],
          },
        }),
      ),
    );
    expect(singleDayHtml).toContain('+3d High &gt; 85°F');
    expect(singleDayHtml).toContain('Arizona');
    expect(singleDayHtml).toContain('Texas');
    expect(singleDayHtml).not.toContain('Minnesota');
    expect(singleDayHtml).toContain('91°F');
    expect(singleDayHtml).toContain('88°F');
    expect(singleDayHtml).toContain('Export / Print');
    expect(singleDayHtml).not.toMatch(/disabled=""[^>]*>.*Export \/ Print<\/span><\/button>/);

    const crossDayHtml = renderToStaticMarkup(
      createElement(
        ForecastSearchModal,
        baseProps({
          config: {
            combinator: 'and',
            conditions: [
              createForecastCondition({ dayOffset: 1, tempMetric: 'max', operator: 'lt', value: '60' }),
              createForecastCondition({ dayOffset: 3, tempMetric: 'max', operator: 'gt', value: '70' }),
            ],
          },
        }),
      ),
    );
    expect(crossDayHtml).toContain('Details day:');
    expect(crossDayHtml).toContain('+1d Hi 58°');
    expect(crossDayHtml).toContain('+3d Hi 88°');
    expect(crossDayHtml).toContain('Texas');
    expect(crossDayHtml).not.toContain('Arizona');
  });

  test('exports selected forecast states and unified temperature conditions via ExportModal and PrintSheet', () => {
    const seedDataset = seedHistorical as unknown as WeatherDatasetResponse;
    const filter: ExportFilterConfig = {
      mode: 'temperature',
      tempSource: 'forecast',
      selectedCodes: ['TX'],
      tempCombinator: 'and',
      tempConditions: [
        { ...createTempCondition('lt', '60'), dayOffset: 1, tempMetric: 'max' },
        { ...createTempCondition('gt', '70'), dayOffset: 3, tempMetric: 'max' },
      ],
      forecastPreviewOffset: 3,
    };

    const converted = convertExportFilterUnit(filter, 'F', 'C');
    expect(converted.tempConditions.map((c) => c.value)).toEqual(['16', '21']);
    expect(converted.tempConditions.map((c) => [c.dayOffset, c.tempMetric])).toEqual([
      [1, 'max'],
      [3, 'max'],
    ]);

    const details = resolveForecastExportDetails(
      filter,
      SAMPLE_FORECAST,
      'F',
      'utc',
      LOCAL_DEC_5,
    )!;
    expect(details.rows.map((r) => r.state.code)).toEqual(['TX']);
    expect(details.previewSlot?.date).toBe('2026-12-08');

    const ctx = resolveExportContext(
      seedDataset,
      'custom',
      filter,
      null,
      [],
      'F',
      30,
      true,
      SAMPLE_FORECAST,
      'utc',
      LOCAL_DEC_5,
    );
    expect(ctx.reportTitle).toBe('United States Custom Forecast Report');
    expect(ctx.previewTitle).toBe('Custom Forecast Briefing Preview (1 State)');
    expect(ctx.selection.filterSummary).toBe('+1d High < 60°F AND +3d High > 70°F');
    expect(ctx.filenames.csv).toBe('us-states-forecast-d1-max-lt-60-and-d3-max-gt-70f.csv');

    const csvLines = buildForecastStatesCsv(details, 'F').split('\n');
    expect(csvLines).toHaveLength(2);
    expect(csvLines[0]).toContain('High (F),Low (F),Average (F)');
    expect(csvLines[1]).toContain('TX,Texas,Austin,88,62,75');
    expect(csvLines[1]).toContain('2026-12-08');

    const jsonPayload = buildFilteredDatasetPayload(
      seedDataset,
      ctx.selection,
      filter,
      'F',
      SAMPLE_FORECAST,
      'utc',
      LOCAL_DEC_5,
    ) as {
      forecastDate?: string | null;
      states: Record<string, StateForecastSnapshot>;
      exportFilter?: {
        mode: string;
        tempSource?: string;
        summary: string | null;
        selectedCodes?: string[];
        temperatureFilter?: {
          combinator: string;
          conditions: Array<{ dayOffset?: number; date?: string; tempMetric?: string; operator: string; value: number; unit: string }>;
        };
      };
    };
    expect(jsonPayload.forecastDate).toBe('2026-12-08');
    expect(Object.keys(jsonPayload.states)).toEqual(['TX']);
    expect(jsonPayload.exportFilter?.mode).toBe('temperature');
    expect(jsonPayload.exportFilter?.tempSource).toBe('forecast');
    expect(jsonPayload.exportFilter?.selectedCodes).toEqual(['TX']);
    expect(jsonPayload.exportFilter?.temperatureFilter).toEqual({
      combinator: 'and',
      conditions: [
        { dayOffset: 1, date: '2026-12-06', tempMetric: 'max', operator: 'lt', value: 60, unit: 'F' },
        { dayOffset: 3, date: '2026-12-08', tempMetric: 'max', operator: 'gt', value: 70, unit: 'F' },
      ],
    });

    const exportHtml = renderToStaticMarkup(
      createElement(ExportModal, {
        open: true,
        onClose: () => {},
        scope: 'custom',
        onScopeChange: () => {},
        format: 'pdf',
        onFormatChange: () => {},
        filter,
        onFilterChange: () => {},
        dataset: seedDataset,
        forecast: SAMPLE_FORECAST,
        detail: null,
        unit: 'F',
        timelineIndex: 30,
        useTimeline: true,
        isDark: true,
        timeZoneMode: 'utc',
        referenceNow: LOCAL_DEC_5,
        mapContainerRef: { current: null },
        onEditForecastSearch: () => {},
      }),
    );
    expect(exportHtml).toContain('Temperature Conditions');
    expect(exportHtml).not.toContain('<span>Swimming Creatures</span>');
    expect(exportHtml).toContain('aria-label="Temperature condition data source"');
    expect(exportHtml).toContain('aria-label="Temperature condition 1 forecast day"');
    expect(exportHtml).toContain('aria-label="Temperature condition 1 metric"');
    expect(exportHtml).toContain('+1d High &lt; 60°F AND +3d High &gt; 70°F');
    expect(exportHtml).toContain('Edit in Swimming Creatures Mode');
    expect(exportHtml).toContain('Texas (TX)');
    expect(exportHtml).toContain('88°F');

    const printHtml = renderToStaticMarkup(
      createElement(PrintSheet, {
        scope: 'custom',
        filter,
        dataset: seedDataset,
        forecast: SAMPLE_FORECAST,
        detail: null,
        unit: 'F',
        timelineIndex: 30,
        useTimeline: true,
        timeZoneMode: 'utc',
        referenceNow: LOCAL_DEC_5,
      }),
    );
    expect(printHtml).toContain('United States Custom Forecast Report');
    expect(printHtml).toContain('Swimming Creatures Forecast');
    expect(printHtml).toContain('+1d High &lt; 60°F AND +3d High &gt; 70°F');
    expect(printHtml).toContain('1 of 4 state included');
    expect(printHtml).toContain('Texas (TX)');
    expect(printHtml).toContain('88°F / 62°');
    expect(printHtml).not.toContain('Arizona (AZ)');
  });
});
