import { describe, expect, test } from 'bun:test';
import { type ComponentProps, createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ExportModal } from '../src/client/components/ExportModal';
import { MapCanvas } from '../src/client/components/MapCanvas';
import { MapTempConditionsBar } from '../src/client/components/MapTempConditionsBar';
import { MetricToolbar } from '../src/client/components/MetricToolbar';
import { PrintSheet } from '../src/client/components/PrintSheet';
import { TempConditionsModal } from '../src/client/components/TempConditionsModal';
import {
  DEFAULT_EXPORT_FILTER,
  type ExportFilterConfig,
  buildFilteredDatasetPayload,
  buildForecastStatesCsv,
  buildStateDetailCsv,
  buildStateDetailJson,
  buildStatesCsv,
  convertExportFilterUnit,
  evaluateSnapshotTempConditions,
  getStatesTempRange,
  resolveExportContext,
  resolveExportSelection,
  resolveFilteredMapView,
  resolveForecastExportDetails,
} from '../src/client/utils/exporters';
import {
  type ForecastSearchConfig,
  createForecastCondition,
  evaluateForecastSearch,
  getForecastTempRange,
  resolveForecastDaySlots,
} from '../src/client/utils/forecastSearch';
import { resolveStateSlice } from '../src/client/utils/scales';
import { toForecastMapSnapshot } from '../src/client/utils/tempSearch';
import {
  type TempConditionCombinator,
  type TempConditionOperator,
  createTempCondition,
} from '../src/client/utils/tempConditions';
import seedHistorical from '../src/server/data/seedHistorical.json';
import type {
  ForecastDaySummary,
  StateDetailResponse,
  StateForecastSnapshot,
  StatesForecastResponse,
  TempUnit,
  WeatherDatasetResponse,
} from '../src/shared/types';
import { convertTemp } from '../src/shared/units';

const dataset = seedHistorical as unknown as WeatherDatasetResponse;
const nullMapRef = { current: null };
const LOCAL_DEC_5 = new Date(2026, 11, 5, 20, 0, 0);

function makeDay(
  date: string,
  tempMaxF: number,
  tempMinF: number,
  tempMeanF = Math.round((tempMaxF + tempMinF) / 2),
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
  };
}

function makeStateForecast(
  code: string,
  name: string,
  city: string,
  temps: Array<[string, number, number, number?]>,
): StateForecastSnapshot {
  return {
    code,
    name,
    city,
    lat: 35,
    lon: -100,
    timezone: 'America/Chicago',
    days: temps.map(([d, hi, lo, avg]) => makeDay(d, hi, lo, avg)),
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
    TX: makeStateForecast('TX', 'Texas', 'Austin', [
      ['2026-12-04', 72, 50, 61],
      ['2026-12-05', 75, 52, 64],
      ['2026-12-06', 58, 42, 50],
      ['2026-12-07', 82, 58, 70],
      ['2026-12-08', 88, 62, 75],
      ['2026-12-09', 84, 60, 72],
    ]),
    AZ: makeStateForecast('AZ', 'Arizona', 'Phoenix', [
      ['2026-12-04', 78, 52, 65],
      ['2026-12-05', 80, 54, 67],
      ['2026-12-06', 84, 57, 71],
      ['2026-12-07', 86, 58, 72],
      ['2026-12-08', 91, 61, 76],
      ['2026-12-09', 89, 60, 74],
    ]),
    FL: makeStateForecast('FL', 'Florida', 'Miami', [
      ['2026-12-04', 80, 66, 73],
      ['2026-12-05', 82, 68, 75],
      ['2026-12-06', 83, 69, 76],
      ['2026-12-07', 84, 69, 77],
      ['2026-12-08', 85, 70, 78],
      ['2026-12-09', 86, 71, 79],
    ]),
    MN: makeStateForecast('MN', 'Minnesota', 'Minneapolis', [
      ['2026-12-04', 28, 12, 20],
      ['2026-12-05', 30, 14, 22],
      ['2026-12-06', 34, 18, 26],
      ['2026-12-07', 31, 15, 23],
      ['2026-12-08', 36, 20, 28],
      ['2026-12-09', 38, 22, 30],
    ]),
  },
};

const CROSS_DAY_FILTER: ExportFilterConfig = {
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

const baseExportModalProps = (
  overrides: Partial<ComponentProps<typeof ExportModal>> = {},
): ComponentProps<typeof ExportModal> => ({
  open: true,
  onClose: () => {},
  scope: 'national',
  onScopeChange: () => {},
  format: 'pdf',
  onFormatChange: () => {},
  filter: DEFAULT_EXPORT_FILTER,
  onFilterChange: () => {},
  dataset,
  detail: null,
  unit: 'F',
  timelineIndex: 30,
  useTimeline: true,
  isDark: true,
  timeZoneMode: 'utc',
  referenceNow: LOCAL_DEC_5,
  mapContainerRef: nullMapRef,
  ...overrides,
});

const baseTempConditionsModalProps = (
  overrides: Partial<ComponentProps<typeof TempConditionsModal>> = {},
): ComponentProps<typeof TempConditionsModal> => ({
  open: true,
  onClose: () => {},
  filter: {
    ...DEFAULT_EXPORT_FILTER,
    mode: 'temperature',
    tempSource: 'forecast',
    tempConditions: [{ ...createTempCondition('gt', ''), dayOffset: 3, tempMetric: 'max' }],
  },
  onFilterChange: () => {},
  dataset,
  datasetLoading: false,
  timelineIndex: 30,
  useTimeline: true,
  forecast: SAMPLE_FORECAST,
  forecastLoading: false,
  forecastError: null,
  onRefreshForecast: () => {},
  unit: 'F',
  timeZoneMode: 'utc',
  referenceNow: LOCAL_DEC_5,
  onSelectState: () => {},
  onExport: () => {},
  ...overrides,
});

const basePrintProps = (
  overrides: Partial<ComponentProps<typeof PrintSheet>> = {},
): ComponentProps<typeof PrintSheet> => ({
  scope: 'national',
  filter: DEFAULT_EXPORT_FILTER,
  dataset,
  detail: null,
  unit: 'F',
  timelineIndex: 30,
  useTimeline: true,
  timeZoneMode: 'utc',
  referenceNow: LOCAL_DEC_5,
  ...overrides,
});

function selectTemp(
  pairs: Array<[TempConditionOperator, string]>,
  combinator: TempConditionCombinator = 'or',
  unit: TempUnit = 'F',
  timelineIndex = 30,
  useTimeline = true,
) {
  return resolveExportSelection(
    dataset,
    'custom',
    {
      ...DEFAULT_EXPORT_FILTER,
      mode: 'temperature',
      tempCombinator: combinator,
      tempConditions: pairs.map(([op, value]) => createTempCondition(op, value)),
    },
    unit,
    timelineIndex,
    useTimeline,
  );
}

describe('Export Filtering, Serialization & Print', () => {
  test('converts filter units, resolves selections/combinators, and bounds filenames', () => {
    const converted = convertExportFilterUnit(
      {
        mode: 'temperature',
        selectedCodes: [],
        tempCombinator: 'and',
        tempConditions: [
          createTempCondition('gt', '68'),
          createTempCondition('eq', ''),
          createTempCondition('lt', 'bad'),
        ],
      },
      'F',
      'C',
    );
    expect(converted.tempCombinator).toBe('and');
    expect(converted.tempConditions.map((c) => c.value)).toEqual(['20', '', 'bad']);

    const rangeF = getStatesTempRange(dataset.states, 'F', 30, true)!;
    expect(rangeF.min).toBeLessThan(rangeF.max);

    const national = resolveExportSelection(
      dataset,
      'national',
      DEFAULT_EXPORT_FILTER,
      'F',
      30,
      true,
    );
    expect(national.states).toHaveLength(50);
    expect(national.isFiltered).toBe(false);
    expect(national.filenameBase).toBe('us-50-states-weather');

    const emptyStates = resolveExportSelection(
      dataset,
      'custom',
      { ...DEFAULT_EXPORT_FILTER, mode: 'states', selectedCodes: [] },
      'F',
      30,
      true,
    );
    expect(emptyStates.states).toHaveLength(0);
    expect(emptyStates.emptyReason).toContain('Select one or more states');

    const multiStates = resolveExportSelection(
      dataset,
      'custom',
      { ...DEFAULT_EXPORT_FILTER, mode: 'states', selectedCodes: ['WY', 'CA', 'NY'] },
      'F',
      30,
      true,
    );
    expect(multiStates.states.map((s) => s.code)).toEqual(['CA', 'NY', 'WY']);
    expect(multiStates.filterSummary).toBe('3 selected states');
    expect(multiStates.filenameBase).toBe('us-states-selected-3');

    const blankTemp = selectTemp([['gt', '   ']], 'or', 'C');
    expect(blankTemp.states).toHaveLength(0);
    expect(blankTemp.emptyReason).toContain('°C');

    const pivotF = convertTemp(resolveStateSlice(dataset.states.CA!, 30, true).temperatureF, 'F');
    const gtSel = selectTemp([['gt', String(pivotF)]]);
    const eqSel = selectTemp([['eq', String(pivotF)]]);
    const ltSel = selectTemp([['lt', String(pivotF)]]);
    expect(gtSel.states.length + eqSel.states.length + ltSel.states.length).toBe(50);

    const orSel = selectTemp(
      [
        ['gt', String(pivotF)],
        ['lt', String(pivotF)],
      ],
      'or',
    );
    expect(orSel.states).toHaveLength(gtSel.states.length + ltSel.states.length);
    expect(orSel.filterSummary).toBe(`Temp > ${pivotF}°F OR < ${pivotF}°F`);
    expect(orSel.filenameBase).toBe(`us-states-temp-gt-${pivotF}-or-lt-${pivotF}f`);

    expect(
      selectTemp(
        [
          ['gte', String(rangeF.min)],
          ['lte', String(rangeF.max)],
        ],
        'and',
      ).states,
    ).toHaveLength(50);
    const impossibleSel = selectTemp(
      [
        ['gt', '80'],
        ['lt', '40'],
      ],
      'and',
    );
    expect(impossibleSel.states).toHaveLength(0);
    expect(impossibleSel.emptyReason).toContain('greater than 80°F and less than 40°F');

    expect(selectTemp([['lt', '-99']], 'or', 'F', 0, false).filenameBase).toBe(
      'us-states-temp-lt-neg99f',
    );
    expect(selectTemp([['lt', '1e25']]).filenameBase).not.toContain('+');
    expect(
      selectTemp(
        [
          ['gt', '10'],
          ['gt', '20'],
          ['gt', '30'],
          ['gt', '40'],
        ],
        'and',
      ).filenameBase,
    ).toBe('us-states-temp-4-conds-and-f');

    const fallbackCtx = resolveExportContext(
      dataset,
      'state',
      DEFAULT_EXPORT_FILTER,
      null,
      [],
      'F',
      30,
      true,
    );
    expect(fallbackCtx.activeScope).toBe('national');
    expect(fallbackCtx.filenames.png).toBe('us-weather-station.png');
  });

  test('builds sanitized CSVs and filtered JSON payloads consistently', () => {
    const allCsv = buildStatesCsv(dataset, 'F', 30, true).split('\n');
    expect(allCsv).toHaveLength(51);
    expect(allCsv[0]).toContain('Precip Total (in),Precip Chance (%)');
    expect(allCsv[1]).toContain('AL,Alabama,Birmingham');

    const mockDetail: StateDetailResponse = {
      mode: 'historical',
      code: 'CA',
      name: 'California',
      city: ' =CMD()',
      lat: 34.05,
      lon: -118.24,
      elevationM: 87,
      timezone: 'UTC',
      cached: true,
      fetchedAt: dataset.fetchedAt,
      startDate: dataset.startDate,
      endDate: dataset.endDate,
      current: dataset.states.CA!.current,
      hourly: [
        {
          time: '|calc',
          temperatureF: -5,
          apparentTemperatureF: -9,
          dewPointF: -12,
          precipitationMm: 0,
          precipitationProb: null,
          windSpeedMph: 8,
          windDirectionDeg: 270,
          humidity: Number.NaN,
          weatherCode: 0,
          cloudCoverPct: null,
          windGustMph: null,
          uvIndex: null,
          pressureHpa: Number.POSITIVE_INFINITY,
        },
      ],
      daily: [],
      alerts: [],
    };
    const detailRow = buildStateDetailCsv(mockDetail, 'C').split('\n')[1]!;
    expect(detailRow).toContain("CA,' =CMD(),'|calc,-21,");
    expect(detailRow).not.toContain('NaN');
    expect(detailRow).not.toContain('Infinity');
    const formulaCsv = buildStateDetailCsv(
      {
        ...mockDetail,
        city: '+SUM(1,2)',
        hourly: [
          { ...mockDetail.hourly[0]!, time: '-1+1' },
          { ...mockDetail.hourly[0]!, time: '-12.5' },
          { ...mockDetail.hourly[0]!, time: '@cmd' },
          { ...mockDetail.hourly[0]!, time: '\tlead' },
          { ...mockDetail.hourly[0]!, time: '\rlead, "q"' },
        ],
      },
      'C',
    );
    expect(formulaCsv).toContain("'+SUM(1,2)");
    expect(formulaCsv).toContain("'-1+1");
    expect(formulaCsv).toContain(',-12.5,');
    expect(formulaCsv).toContain("'@cmd");
    expect(formulaCsv).toContain("'\tlead");
    expect(formulaCsv).toContain('"\'\rlead, ""q"""');

    const filter: ExportFilterConfig = {
      mode: 'temperature',
      selectedCodes: [],
      tempCombinator: 'and',
      tempConditions: [createTempCondition('gt', '50'), createTempCondition('lt', '75')],
    };
    const tempSel = resolveExportSelection(dataset, 'custom', filter, 'F', 30, true);
    expect(buildStatesCsv(dataset, 'F', 30, true, tempSel.states).split('\n')).toHaveLength(
      tempSel.states.length + 1,
    );

    const tempPayload = buildFilteredDatasetPayload(dataset, tempSel, filter, 'F');
    expect(Object.keys(tempPayload.states)).toHaveLength(tempSel.states.length);
    expect(tempPayload.exportFilter?.temperatureFilter?.conditions).toEqual([
      { operator: 'gt', value: 50, unit: 'F' },
      { operator: 'lt', value: 75, unit: 'F' },
    ]);
    expect(
      buildFilteredDatasetPayload(
        dataset,
        resolveExportSelection(dataset, 'national', filter, 'F', 30, true),
        filter,
        'F',
      ),
    ).toBe(dataset);
  });

  test('renders ExportModal formats/filters and PrintSheet layouts', () => {
    for (const [format, expected] of [
      ['pdf', 'Ink-friendly white paper layout enabled for print'],
      ['csv', 'us-50-states-weather.csv'],
      ['json', 'us-50-states-weather.json'],
      ['png', 'us-weather-station.png'],
    ] as const) {
      const html = renderToStaticMarkup(
        createElement(ExportModal, baseExportModalProps({ format })),
      );
      expect(html).toContain('role="dialog"');
      expect(html).toMatch(/>Export<\/span><\/button>/);
      expect(html).toContain(expected);
    }

    const emptyCustomHtml = renderToStaticMarkup(
      createElement(
        ExportModal,
        baseExportModalProps({
          scope: 'custom',
          format: 'csv',
          filter: { ...DEFAULT_EXPORT_FILTER, mode: 'states', selectedCodes: [] },
        }),
      ),
    );
    expect(emptyCustomHtml.match(/role="switch"/g)).toHaveLength(50);
    expect(emptyCustomHtml).toMatch(/disabled=""[^>]*>.*Export<\/span><\/button>/);

    const pivotF = convertTemp(resolveStateSlice(dataset.states.CA!, 30, true).temperatureF, 'F');
    const tempHtml = renderToStaticMarkup(
      createElement(
        ExportModal,
        baseExportModalProps({
          scope: 'custom',
          format: 'json',
          filter: {
            mode: 'temperature',
            selectedCodes: [],
            tempCombinator: 'or',
            tempConditions: [
              createTempCondition('eq', String(pivotF)),
              createTempCondition('gt', '999'),
            ],
          },
        }),
      ),
    );
    expect(tempHtml).toContain(`Temp = ${pivotF}°F OR &gt; 999°F`);
    expect(tempHtml).toContain('California (CA)');

    const customPrintHtml = renderToStaticMarkup(
      createElement(
        PrintSheet,
        basePrintProps({
          scope: 'custom',
          filter: { ...DEFAULT_EXPORT_FILTER, mode: 'states', selectedCodes: ['CA', 'NY'] },
        }),
      ),
    );
    expect(customPrintHtml).toContain('United States Custom Weather Report');
    expect(customPrintHtml).toContain('California (CA)');
    expect(customPrintHtml).not.toContain('Alabama (AL)');

    const livePrintHtml = renderToStaticMarkup(
      createElement(
        PrintSheet,
        basePrintProps({
          dataset: { ...dataset, mode: 'live', source: 'open-meteo-forecast' },
          timelineIndex: 2,
        }),
      ),
    );
    expect(livePrintHtml).toContain('Live Forecast Preview');
  });
});

describe('Forecast Search & Filtered Map View', () => {
  test('resolves local day slots, converts units, and evaluates single-day/cross-day queries', () => {
    const dec5Slots = resolveForecastDaySlots(SAMPLE_FORECAST, LOCAL_DEC_5);
    expect(dec5Slots.map((s) => [s.offset, s.date, s.shortLabel])).toEqual([
      [0, '2026-12-05', 'Today'],
      [1, '2026-12-06', '+1d'],
      [2, '2026-12-07', '+2d'],
      [3, '2026-12-08', '+3d'],
    ]);
    expect(dec5Slots[3]?.label).toContain('+3 Days');

    expect(
      resolveForecastDaySlots(SAMPLE_FORECAST, new Date(2026, 11, 6, 1, 0, 0)).map((s) => s.date),
    ).toEqual(['2026-12-06', '2026-12-07', '2026-12-08', '2026-12-09']);
    expect(
      resolveForecastDaySlots(SAMPLE_FORECAST, new Date(2027, 4, 1)).map((s) => s.date),
    ).toEqual(['2026-12-05', '2026-12-06', '2026-12-07', '2026-12-08']);
    expect(
      resolveForecastDaySlots(
        { dates: ['2026-12-05', '2026-12-06'], fetchedAt: '2026-12-05T12:00:00Z' },
        new Date(2027, 0, 1),
      ).map((s) => s.date),
    ).toEqual(['2026-12-05', '2026-12-06']);

    expect(getForecastTempRange(SAMPLE_FORECAST, '2026-12-08', 'max', 'F')).toEqual({
      min: 36,
      max: 91,
    });
    expect(getForecastTempRange(SAMPLE_FORECAST, '2026-12-08', 'min', 'C')).toEqual({
      min: -7,
      max: 21,
    });

    const evalCfg = (cfg: ForecastSearchConfig, u: TempUnit = 'F') =>
      evaluateForecastSearch(SAMPLE_FORECAST, cfg, u, LOCAL_DEC_5);

    const gt85 = evalCfg({
      combinator: 'and',
      conditions: [
        createForecastCondition({ dayOffset: 3, tempMetric: 'max', operator: 'gt', value: '85' }),
      ],
    });
    expect(gt85.matches.map((m) => m.state.code)).toEqual(['AZ', 'TX']);
    expect(gt85.filterSummary).toBe('+3d High > 85°F');
    expect(gt85.referencedOffsets).toEqual([3]);

    expect(
      evalCfg({
        combinator: 'and',
        conditions: [
          createForecastCondition({
            dayOffset: 3,
            tempMetric: 'max',
            operator: 'gte',
            value: '85',
          }),
        ],
      }).matches.map((m) => m.state.code),
    ).toEqual(['AZ', 'FL', 'TX']);
    expect(
      evalCfg({
        combinator: 'and',
        conditions: [
          createForecastCondition({
            dayOffset: 3,
            tempMetric: 'mean',
            operator: 'eq',
            value: '76',
          }),
        ],
      }).matches.map((m) => m.state.code),
    ).toEqual(['AZ']);

    const warming = evalCfg({
      combinator: 'and',
      conditions: [
        createForecastCondition({ dayOffset: 1, tempMetric: 'max', operator: 'lt', value: '60' }),
        createForecastCondition({ dayOffset: 3, tempMetric: 'max', operator: 'gt', value: '70' }),
      ],
    });
    expect(warming.matches.map((m) => m.state.code)).toEqual(['TX']);
    expect(warming.referencedOffsets).toEqual([1, 3]);
    expect(warming.filterSummary).toBe('+1d High < 60°F AND +3d High > 70°F');

    const orRes = evalCfg({
      combinator: 'or',
      conditions: [
        createForecastCondition({ dayOffset: 2, tempMetric: 'max', operator: 'gt', value: '85' }),
        createForecastCondition({ dayOffset: 3, tempMetric: 'min', operator: 'lte', value: '20' }),
      ],
    });
    expect(orRes.matches.map((m) => m.state.code)).toEqual(['AZ', 'MN']);
    expect(orRes.matches.map((m) => m.checks.map((c) => c.matched))).toEqual([
      [true, false],
      [false, true],
    ]);

    expect(
      evalCfg(
        {
          combinator: 'and',
          conditions: [
            createForecastCondition({
              dayOffset: 3,
              tempMetric: 'max',
              operator: 'gt',
              value: '30',
            }),
          ],
        },
        'C',
      ).matches.map((m) => m.state.code),
    ).toEqual(['AZ', 'TX']);

    const blank = evalCfg({
      combinator: 'or',
      conditions: [createForecastCondition({ value: '' })],
    });
    expect(blank.activeConditionCount).toBe(0);
    expect(blank.emptyReason).toContain('°F');

    const impossible = evalCfg({
      combinator: 'and',
      conditions: [
        createForecastCondition({ dayOffset: 3, tempMetric: 'max', operator: 'gt', value: '120' }),
      ],
    });
    expect(impossible.matches).toHaveLength(0);
    expect(impossible.emptyReason).toContain('greater than 120°F');
    expect(impossible.activeConditions).toHaveLength(1);
    expect(impossible.activeConditions[0]).toMatchObject({
      dayOffset: 3,
      tempMetric: 'max',
      operator: 'gt',
      threshold: 120,
    });

    const snapEval = evaluateSnapshotTempConditions(
      dataset,
      {
        ...DEFAULT_EXPORT_FILTER,
        mode: 'temperature',
        tempCombinator: 'and',
        tempConditions: [createTempCondition('gt', '50')],
      },
      'F',
      30,
      true,
    );
    expect(snapEval.activeConditionCount).toBe(1);
    expect(snapEval.filterSummary).toBe('Temp > 50°F');
  });

  test('renders unified TempConditionsModal states (Snapshot & Forecast), forecast exports, and PrintSheet layouts', () => {
    expect(
      renderToStaticMarkup(
        createElement(TempConditionsModal, baseTempConditionsModalProps({ open: false })),
      ),
    ).toBe('');

    const loadingHtml = renderToStaticMarkup(
      createElement(
        TempConditionsModal,
        baseTempConditionsModalProps({ forecast: null, forecastLoading: true }),
      ),
    );
    expect(loadingHtml).toContain('role="dialog"');
    expect(loadingHtml).toContain('Temperature Conditions');
    expect(loadingHtml).toContain('aria-label="Temperature condition data source"');
    expect(loadingHtml).toContain('Loading 50-state future forecast...');

    const errorHtml = renderToStaticMarkup(
      createElement(
        TempConditionsModal,
        baseTempConditionsModalProps({ forecast: null, forecastError: 'Upstream timeout' }),
      ),
    );
    expect(errorHtml).toContain('Upstream timeout');
    expect(errorHtml).toContain('Retry Forecast Load');

    const emptyForecastHtml = renderToStaticMarkup(
      createElement(TempConditionsModal, baseTempConditionsModalProps()),
    );
    expect(emptyForecastHtml).toContain('Hot in 3 days (&gt; 85°F)');
    expect(emptyForecastHtml).toContain('36°F – 91°F');
    expect(emptyForecastHtml).toContain('aria-label="Quick forecast day selector"');

    const emptySnapshotHtml = renderToStaticMarkup(
      createElement(
        TempConditionsModal,
        baseTempConditionsModalProps({
          filter: { ...DEFAULT_EXPORT_FILTER, mode: 'temperature', tempSource: 'snapshot' },
          onViewOnMap: () => {},
        }),
      ),
    );
    expect(emptySnapshotHtml).toContain('Hot (&gt; 85°F)');
    expect(emptySnapshotHtml).toContain('Snapshot temperature range:');
    expect(emptySnapshotHtml).not.toContain('aria-label="Quick forecast day selector"');

    const pivotF = convertTemp(resolveStateSlice(dataset.states.CA!, 30, true).temperatureF, 'F');
    const matchedSnapshotHtml = renderToStaticMarkup(
      createElement(
        TempConditionsModal,
        baseTempConditionsModalProps({
          filter: {
            mode: 'temperature',
            tempSource: 'snapshot',
            selectedCodes: [],
            tempCombinator: 'or',
            tempConditions: [createTempCondition('eq', String(pivotF))],
          },
          mapFilterActive: true,
          onClearMapFilter: () => {},
          onViewOnMap: () => {},
        }),
      ),
    );
    expect(matchedSnapshotHtml).toContain('California');
    expect(matchedSnapshotHtml).toContain('Clear Map Filter');
    expect(matchedSnapshotHtml).not.toMatch(/disabled=""[^>]*>.*<span>View in Map<\/span>/);
    expect(matchedSnapshotHtml).not.toMatch(
      /<td[^>]*>\s*<div[^>]*>[^<]*<\/div>\s*<div[^>]*>[^<]*<\/div>\s*<\/td>/,
    );

    const zeroHtml = renderToStaticMarkup(
      createElement(
        TempConditionsModal,
        baseTempConditionsModalProps({
          filter: {
            mode: 'temperature',
            tempSource: 'forecast',
            selectedCodes: [],
            tempCombinator: 'and',
            tempConditions: [
              { ...createTempCondition('gt', '120'), dayOffset: 3, tempMetric: 'max' },
            ],
          },
          onViewOnMap: () => {},
        }),
      ),
    );
    expect(zeroHtml).toContain('No states match');
    expect(zeroHtml).toMatch(/disabled=""[^>]*>.*<span>Export<\/span><\/button>/);
    expect(zeroHtml).toMatch(/disabled=""[^>]*>.*<span>View in Map<\/span>/);

    const singleHtml = renderToStaticMarkup(
      createElement(
        TempConditionsModal,
        baseTempConditionsModalProps({
          filter: {
            mode: 'temperature',
            tempSource: 'forecast',
            selectedCodes: [],
            tempCombinator: 'and',
            tempConditions: [
              { ...createTempCondition('gt', '85'), dayOffset: 3, tempMetric: 'max' },
            ],
          },
          onViewOnMap: () => {},
        }),
      ),
    );
    expect(singleHtml).toContain('+3d High &gt; 85°F');
    expect(singleHtml).toContain('Arizona');
    expect(singleHtml).toContain('Texas');
    expect(singleHtml).not.toContain('Minnesota');
    expect(singleHtml).toContain('91°F');
    expect(singleHtml).not.toMatch(/disabled=""[^>]*>.*<span>View in Map<\/span>/);
    expect(singleHtml).toContain('<span>Export</span></button>');
    expect(singleHtml).not.toMatch(/disabled=""[^>]*>.*<span>Export<\/span><\/button>/);
    expect(singleHtml.indexOf('<span>Export</span>')).toBeLessThan(
      singleHtml.indexOf('<span>View in Map</span>'),
    );

    const crossHtml = renderToStaticMarkup(
      createElement(
        TempConditionsModal,
        baseTempConditionsModalProps({
          filter: CROSS_DAY_FILTER,
        }),
      ),
    );
    expect(crossHtml).toContain('Details day:');
    expect(crossHtml).toContain('+1d Hi 58°');
    expect(crossHtml).toContain('+3d Hi 88°');
    expect(crossHtml).toContain('88°F');
    expect(crossHtml).toContain('rotate(315deg)');
    expect(crossHtml).toContain('Texas');
    expect(crossHtml).not.toContain('Arizona');

    const crossDay1Html = renderToStaticMarkup(
      createElement(
        TempConditionsModal,
        baseTempConditionsModalProps({
          filter: { ...CROSS_DAY_FILTER, forecastPreviewOffset: 1 },
        }),
      ),
    );
    expect(crossDay1Html).toContain('58°F');

    const converted = convertExportFilterUnit(CROSS_DAY_FILTER, 'F', 'C');
    expect(converted.tempConditions.map((c) => [c.dayOffset, c.tempMetric, c.value])).toEqual([
      [1, 'max', '16'],
      [3, 'max', '21'],
    ]);

    const details = resolveForecastExportDetails(
      CROSS_DAY_FILTER,
      SAMPLE_FORECAST,
      'F',
      'utc',
      LOCAL_DEC_5,
    )!;
    expect(details.rows.map((r) => r.state.code)).toEqual(['TX']);
    expect(details.previewSlot?.date).toBe('2026-12-08');
    expect(
      resolveForecastExportDetails(
        { ...CROSS_DAY_FILTER, forecastPreviewOffset: 2 },
        SAMPLE_FORECAST,
        'F',
        'utc',
        LOCAL_DEC_5,
      )?.previewSlot?.date,
    ).toBe('2026-12-08');

    const ctx = resolveExportContext(
      dataset,
      'custom',
      CROSS_DAY_FILTER,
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
    expect(ctx.forecastDetails?.previewSlot?.date).toBe('2026-12-08');
    expect(ctx.filenames.csv).toBe('us-states-forecast-d1-max-lt-60-and-d3-max-gt-70f.csv');

    const csvLines = buildForecastStatesCsv(details, 'F').split('\n');
    expect(csvLines).toHaveLength(2);
    expect(csvLines[0]).toContain('High (F),Low (F),Average (F)');
    expect(csvLines[1]).toContain('TX,Texas,Austin,88,62,75');

    const jsonPayload = buildFilteredDatasetPayload(
      dataset,
      ctx.selection,
      CROSS_DAY_FILTER,
      'F',
      SAMPLE_FORECAST,
      'utc',
      LOCAL_DEC_5,
    ) as unknown as {
      forecastDate?: string | null;
      states: Record<string, StateForecastSnapshot>;
      exportFilter?: Record<string, unknown>;
    };
    expect(jsonPayload.forecastDate).toBe('2026-12-08');
    expect(Object.keys(jsonPayload.states)).toEqual(['TX']);
    expect(jsonPayload.exportFilter).toMatchObject({
      mode: 'temperature',
      tempSource: 'forecast',
      selectedCodes: ['TX'],
      temperatureFilter: {
        combinator: 'and',
        conditions: [
          {
            dayOffset: 1,
            date: '2026-12-06',
            tempMetric: 'max',
            operator: 'lt',
            value: 60,
            unit: 'F',
          },
          {
            dayOffset: 3,
            date: '2026-12-08',
            tempMetric: 'max',
            operator: 'gt',
            value: 70,
            unit: 'F',
          },
        ],
      },
    });

    const exportHtml = renderToStaticMarkup(
      createElement(
        ExportModal,
        baseExportModalProps({
          scope: 'custom',
          filter: CROSS_DAY_FILTER,
          forecast: SAMPLE_FORECAST,
          onOpenTempConditions: () => {},
        }),
      ),
    );
    expect(exportHtml).toContain('aria-label="Temperature condition data source"');
    expect(exportHtml).toContain('aria-label="Temperature condition 1 forecast day"');
    expect(exportHtml).toContain('aria-label="Temperature condition 1 metric"');
    expect(exportHtml).toContain('Open in Temperature Conditions');
    expect(exportHtml).toContain('Texas (TX)');
    expect(exportHtml).toContain('88°F');

    const printHtml = renderToStaticMarkup(
      createElement(
        PrintSheet,
        basePrintProps({ scope: 'custom', filter: CROSS_DAY_FILTER, forecast: SAMPLE_FORECAST }),
      ),
    );
    expect(printHtml).toContain('United States Custom Forecast Report');
    expect(printHtml).toContain('50-State Forecast');
    expect(printHtml).toContain('1 of 4 states included');
    expect(printHtml).toContain('Texas (TX)');
    expect(printHtml).toContain('88°F / 62°');
    expect(printHtml).not.toContain('Arizona (AZ)');
  });

  test('resolves filtered US map views, MapTempConditionsBar, and MetricToolbar filter toggle', () => {
    const mapViewDay3 = resolveFilteredMapView(
      dataset,
      CROSS_DAY_FILTER,
      'F',
      30,
      true,
      SAMPLE_FORECAST,
      'utc',
      LOCAL_DEC_5,
    );
    expect(Object.keys(mapViewDay3.states)).toEqual(['TX']);
    expect(mapViewDay3.states.TX?.current.temperatureF).toBe(88);
    expect(mapViewDay3.matchedCount).toBe(1);
    expect(mapViewDay3.totalCount).toBe(4);

    const mapViewDay1 = resolveFilteredMapView(
      dataset,
      { ...CROSS_DAY_FILTER, forecastPreviewOffset: 1 },
      'F',
      30,
      true,
      SAMPLE_FORECAST,
      'utc',
      LOCAL_DEC_5,
    );
    expect(mapViewDay1.states.TX?.current.temperatureF).toBe(58);

    const lowView = resolveFilteredMapView(
      dataset,
      {
        mode: 'temperature',
        tempSource: 'forecast',
        selectedCodes: ['MN'],
        tempCombinator: 'and',
        tempConditions: [{ ...createTempCondition('lte', '20'), dayOffset: 1, tempMetric: 'min' }],
        forecastPreviewOffset: 1,
      },
      'F',
      30,
      true,
      SAMPLE_FORECAST,
      'utc',
      LOCAL_DEC_5,
    );
    expect(Object.keys(lowView.states)).toEqual(['MN']);
    expect(lowView.states.MN?.current.temperatureF).toBe(18);

    const snapshotView = resolveFilteredMapView(
      dataset,
      {
        mode: 'temperature',
        tempSource: 'snapshot',
        selectedCodes: [],
        tempCombinator: 'and',
        tempConditions: [createTempCondition('gt', '75')],
      },
      'F',
      30,
      true,
      SAMPLE_FORECAST,
      'utc',
      LOCAL_DEC_5,
    );
    expect(snapshotView.matchedCount).toBeGreaterThan(0);
    expect(Object.values(snapshotView.states).every((s) => s.timeline[30]!.temperatureF > 75)).toBe(
      true,
    );

    const missingForecastPayload = buildFilteredDatasetPayload(
      dataset,
      {
        states: [],
        isFiltered: true,
        filterSummary: '+3d High > 85°F',
        filenameBase: 'us-states-forecast',
        emptyReason: 'unavailable',
      },
      CROSS_DAY_FILTER,
      'F',
      null,
      'utc',
      LOCAL_DEC_5,
    );
    expect(missingForecastPayload.exportFilter?.tempSource).toBe('forecast');
    expect(missingForecastPayload.states).toEqual({});

    const missingForecastView = resolveFilteredMapView(
      dataset,
      CROSS_DAY_FILTER,
      'F',
      30,
      true,
      null,
      'utc',
      LOCAL_DEC_5,
    );
    expect(missingForecastView.matchedCount).toBe(0);
    expect(missingForecastView.emptyReason).toContain('unavailable');
    expect(
      resolveExportSelection(
        dataset,
        'custom',
        CROSS_DAY_FILTER,
        'F',
        30,
        true,
        null,
        'utc',
        LOCAL_DEC_5,
      ).states,
    ).toEqual([]);

    const filteredMapHtml = renderToStaticMarkup(
      createElement(MapCanvas, {
        states: mapViewDay3.states,
        metric: 'temperature',
        unit: 'F',
        isDark: true,
        timelineIndex: 30,
        useTimeline: false,
        selectedCode: null,
        onSelectState: () => {},
      }),
    );
    expect(filteredMapHtml).toContain('data-state-code="TX"');
    expect(filteredMapHtml).toContain('>88°<');
    expect(filteredMapHtml).not.toContain('>AZ<');
    expect(filteredMapHtml).toMatch(/data-state-code="AZ"[^>]*class="cursor-default/);

    const baseBarProps: ComponentProps<typeof MapTempConditionsBar> = {
      modalOpen: false,
      onOpenModal: () => {},
      filter: CROSS_DAY_FILTER,
      onUpdateFilter: () => {},
      onClear: () => {},
      matchedCount: mapViewDay3.matchedCount,
      filterSummary: mapViewDay3.filterSummary,
      emptyReason: mapViewDay3.emptyReason,
      forecast: SAMPLE_FORECAST,
      forecastDetails: mapViewDay3.forecastDetails,
    };

    const collapsedBarHtml = renderToStaticMarkup(
      createElement(MapTempConditionsBar, baseBarProps),
    );
    expect(collapsedBarHtml).toContain('Temperature Conditions');
    expect(collapsedBarHtml).toContain('aria-label="Clear temperature conditions filter"');
    expect(collapsedBarHtml).toContain('aria-label="Map forecast preview day"');
    expect(collapsedBarHtml).not.toContain('role="dialog"');

    const emptyBarHtml = renderToStaticMarkup(
      createElement(MapTempConditionsBar, {
        ...baseBarProps,
        matchedCount: 0,
        emptyReason: 'No states match.',
      }),
    );
    expect(emptyBarHtml).toContain('No states match.');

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
        showAlertPolygons: false,
        onToggleAlertPolygons: () => {},
        alertsCount: 0,
        tempFilterActive: true,
        onToggleTempFilter: () => {},
        tempFilterCount: 1,
        tempFilterOpen: true,
        onToggleTempFilterEditor: () => {},
      }),
    );
    expect(toolbarHtml).toContain('aria-label="Edit temperature conditions (1 matched)"');
  });

  test('preserves live alerts in state JSON, standardizes CSV headers, and nulls live-only forecast fields', () => {
    const sampleAlert = {
      id: 'nws-ca-1',
      event: 'Heat Advisory',
      severity: 'Moderate' as const,
      urgency: 'Expected' as const,
      headline: 'Hot conditions expected',
      description: 'Stay hydrated.',
      instruction: 'Drink water.',
      effective: '2026-12-06T12:00:00Z',
      expires: '2026-12-07T04:00:00Z',
      areaDesc: 'Los Angeles Basin',
      states: ['CA'],
    };
    const detail: StateDetailResponse = {
      mode: 'live',
      code: 'CA',
      name: 'California',
      city: 'Los Angeles',
      lat: 34.05,
      lon: -118.24,
      elevationM: 89,
      timezone: 'America/Los_Angeles',
      fetchedAt: dataset.fetchedAt,
      cached: false,
      startDate: '2026-12-05',
      endDate: '2026-12-07',
      current: dataset.states.CA!.current,
      hourly: [
        {
          time: '2026-12-06T12:00',
          temperatureF: 68,
          apparentTemperatureF: 67,
          humidity: 55,
          dewPointF: 51,
          precipitationMm: 2.54,
          precipitationProb: 40,
          windSpeedMph: 10,
          windGustMph: 18,
          windDirectionDeg: 270,
          pressureHpa: 1015,
          cloudCoverPct: 30,
          uvIndex: 4,
          weatherCode: 61,
        },
      ],
      daily: [],
      alerts: [],
    };

    const jsonPayload = buildStateDetailJson(detail, [sampleAlert]);
    expect(jsonPayload.alerts).toHaveLength(1);
    expect(jsonPayload.alerts[0]?.id).toBe('nws-ca-1');

    const csvLines = buildStateDetailCsv(detail, 'C').split('\n');
    expect(csvLines[0]).toContain('(C)');
    expect(csvLines[0]).toContain('(mm/h)');
    expect(csvLines[1]).not.toMatch(/\d\s*mm\/h|\d\s*°C/);

    const txForecast = SAMPLE_FORECAST.states.TX!;
    const futureDay = txForecast.days[4]!;
    const futureSnap = toForecastMapSnapshot(txForecast, futureDay, dataset.states.TX, 'max');
    expect(futureSnap.current.usAqi).toBeNull();
    expect(futureSnap.current.pressureHpa).toBeNull();
    expect(futureSnap.current.cloudCoverPct).toBeNull();
    expect(futureSnap.current.windGustMph).toBeNull();
    expect(futureSnap.current.precipitationMm).toBe(0);
  });
});
