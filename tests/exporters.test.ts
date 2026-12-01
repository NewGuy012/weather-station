import { describe, expect, test } from 'bun:test';
import { type ComponentProps, createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ExportModal } from '../src/client/components/ExportModal';
import { PrintSheet } from '../src/client/components/PrintSheet';
import {
  DEFAULT_EXPORT_FILTER,
  type ExportFilterConfig,
  type TempConditionCombinator,
  type TempConditionOperator,
  buildFilteredDatasetPayload,
  buildStateDetailCsv,
  buildStatesCsv,
  convertExportFilterUnit,
  convertTempThresholdInput,
  createTempCondition,
  getActiveTempConditions,
  getStatesTempRange,
  matchesTempCondition,
  matchesTempConditions,
  parseTempThreshold,
  resolveExportContext,
  resolveExportSelection,
} from '../src/client/utils/exporters';
import { resolveStateSlice } from '../src/client/utils/scales';
import seedHistorical from '../src/server/data/seedHistorical.json';
import type { StateDetailResponse, TempUnit, WeatherDatasetResponse } from '../src/shared/types';
import { convertTemp } from '../src/shared/units';

const dataset = seedHistorical as unknown as WeatherDatasetResponse;
const nullMapRef = { current: null };

function baseModalProps(
  overrides: Partial<ComponentProps<typeof ExportModal>> = {},
): ComponentProps<typeof ExportModal> {
  return {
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
    mapContainerRef: nullMapRef,
    ...overrides,
  };
}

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

describe('Export Filtering, Context & Serialization', () => {
  test('parses, converts, and matches temperature thresholds across units and combinators', () => {
    for (const [raw, expected] of [
      ['', null],
      ['   ', null],
      ['abc', null],
      ['0', 0],
      [' -12 ', -12],
      ['68.5', 68.5],
    ] as const) {
      expect(parseTempThreshold(raw)).toBe(expected);
    }

    expect(convertTempThresholdInput('68', 'F', 'C')).toBe('20');
    expect(convertTempThresholdInput('20', 'C', 'F')).toBe('68');
    expect(convertTempThresholdInput('', 'F', 'C')).toBe('');
    expect(convertTempThresholdInput('invalid', 'F', 'C')).toBe('invalid');

    // Displayed rounded value comparisons (61.8°F -> 62°F, 68°F -> 20°C, -4.6°F -> -5°F)
    for (const [tempF, unit, op, threshold, expected] of [
      [61.8, 'F', 'eq', 62, true],
      [61.8, 'F', 'gt', 62, false],
      [61.8, 'F', 'gte', 62, true],
      [61.8, 'F', 'lt', 62, false],
      [61.8, 'F', 'lte', 62, true],
      [68, 'C', 'eq', 20, true],
      [-4.6, 'F', 'eq', -5, true],
    ] as const) {
      expect(matchesTempCondition(tempF, unit, op, threshold)).toBe(expected);
    }

    expect(DEFAULT_EXPORT_FILTER.tempCombinator).toBe('or');
    const converted = convertExportFilterUnit(
      {
        mode: 'temperature',
        selectedCodes: [],
        tempCombinator: 'and',
        tempConditions: [createTempCondition('gt', '32'), createTempCondition('eq', '')],
      },
      'F',
      'C',
    );
    expect(converted.tempCombinator).toBe('and');
    expect(converted.tempConditions.map((c) => c.value)).toEqual(['0', '']);

    const active = getActiveTempConditions([
      { id: '1', operator: 'gt', value: '70' },
      { id: '2', operator: 'lt', value: '40' },
      { id: '3', operator: 'eq', value: '   ' },
    ]);
    expect(active).toEqual([
      { operator: 'gt', threshold: 70 },
      { operator: 'lt', threshold: 40 },
    ]);
    expect(matchesTempConditions(75, 'F', active, 'or')).toBe(true);
    expect(matchesTempConditions(55, 'F', active, 'or')).toBe(false);
    expect(matchesTempConditions(75, 'F', active, 'and')).toBe(false);
    expect(matchesTempConditions(60, 'F', [], 'or')).toBe(false);
  });

  test('resolves national, state, and temperature selections, context, and bounded filenames', () => {
    const rangeF = getStatesTempRange(dataset.states, 'F', 30, true)!;
    expect(rangeF.min).toBeLessThan(rangeF.max);

    const national = resolveExportSelection(dataset, 'national', DEFAULT_EXPORT_FILTER, 'F', 30, true);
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

    // Partition & multi-condition combinators
    const pivotF = convertTemp(resolveStateSlice(dataset.states.CA!, 30, true).temperatureF, 'F');
    const gtSel = selectTemp([['gt', String(pivotF)]]);
    const eqSel = selectTemp([['eq', String(pivotF)]]);
    const ltSel = selectTemp([['lt', String(pivotF)]]);
    expect(gtSel.states.length + eqSel.states.length + ltSel.states.length).toBe(50);

    const orSel = selectTemp([['gt', String(pivotF)], ['lt', String(pivotF)]], 'or');
    expect(orSel.states).toHaveLength(gtSel.states.length + ltSel.states.length);
    expect(orSel.filterSummary).toBe(`Temp > ${pivotF}°F OR < ${pivotF}°F`);
    expect(orSel.filenameBase).toBe(`us-states-temp-gt-${pivotF}-or-lt-${pivotF}f`);

    const inclusiveSel = selectTemp(
      [['gte', String(rangeF.min)], ['lte', String(rangeF.max)]],
      'and',
    );
    expect(inclusiveSel.states).toHaveLength(50);

    const strictRangeSel = selectTemp(
      [['gt', String(rangeF.min)], ['lt', String(rangeF.max)]],
      'and',
    );
    expect(strictRangeSel.states.length).toBeGreaterThan(0);
    expect(strictRangeSel.states.length).toBeLessThan(50);

    const impossibleSel = selectTemp([['gt', '80'], ['lt', '40']], 'and');
    expect(impossibleSel.states).toHaveLength(0);
    expect(impossibleSel.emptyReason).toContain('greater than 80°F and less than 40°F');

    // Filename sanitization and >3 condition length clamp
    const negSel = selectTemp([['lt', '-99']], 'or', 'F', 0, false);
    expect(negSel.filenameBase).toBe('us-states-temp-lt-neg99f');
    const sciSel = selectTemp([['lt', '1e25']]);
    expect(sciSel.filenameBase).not.toContain('+');
    const manySel = selectTemp([['gt', '10'], ['gt', '20'], ['gt', '30'], ['gt', '40']], 'and');
    expect(manySel.filenameBase).toBe('us-states-temp-4-conds-and-f');

    // Shared ExportContext falls back cleanly when state detail is absent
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
    expect(fallbackCtx.filenames).toEqual({
      csv: 'us-50-states-weather.csv',
      json: 'us-50-states-weather.json',
      png: 'us-weather-station.png',
    });
  });

  test('builds sanitized CSVs and filtered JSON payloads consistently', () => {
    const allCsv = buildStatesCsv(dataset, 'F', 30, true).split('\n');
    expect(allCsv).toHaveLength(51);
    expect(allCsv[0]).toContain('Precip Total (in),Precip Chance (%)');
    expect(allCsv[1]).toContain('AL,Alabama,Birmingham');

    // Formula injection neutralization + non-finite number handling
    const caSnap = dataset.states.CA!;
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
      current: caSnap.current,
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

    // Filtered CSV + JSON payloads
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
    expect(tempPayload.exportFilter?.temperatureFilter).toEqual({
      combinator: 'and',
      conditions: [
        { operator: 'gt', value: 50, unit: 'F' },
        { operator: 'lt', value: 75, unit: 'F' },
      ],
    });

    const national = resolveExportSelection(dataset, 'national', filter, 'F', 30, true);
    expect(buildFilteredDatasetPayload(dataset, national, filter, 'F')).toBe(dataset);
  });
});

describe('ExportModal & PrintSheet UI Smoke Tests', () => {
  test('renders dialog, formats, unified Export button, filters, and PrintSheet', () => {
    for (const [format, expectedFragment] of [
      ['pdf', 'Ink-friendly white paper layout enabled for print'],
      ['csv', 'us-50-states-weather.csv'],
      ['json', 'us-50-states-weather.json'],
      ['png', 'us-weather-station.png'],
    ] as const) {
      const html = renderToStaticMarkup(createElement(ExportModal, baseModalProps({ format })));
      expect(html).toContain('role="dialog"');
      expect(html).toContain('Export Weather Report');
      expect(html).not.toContain('Select a State to Enable');
      expect(html).toMatch(/>Export<\/span><\/button>/);
      expect(html).toContain(expectedFragment);
    }

    const caDetail: StateDetailResponse = {
      mode: 'historical',
      code: 'CA',
      name: 'California',
      city: 'Los Angeles',
      lat: 34.05,
      lon: -118.24,
      elevationM: 87,
      timezone: 'UTC',
      cached: true,
      fetchedAt: dataset.fetchedAt,
      startDate: dataset.startDate,
      endDate: dataset.endDate,
      current: dataset.states.CA!.current,
      hourly: [],
      daily: [],
      alerts: [],
    };
    const stateDrawerExportHtml = renderToStaticMarkup(
      createElement(ExportModal, baseModalProps({ scope: 'state', detail: caDetail })),
    );
    expect(stateDrawerExportHtml).toContain('California (CA) — Los Angeles');
    expect(stateDrawerExportHtml).toContain('Switch to All 50 States');
    expect(stateDrawerExportHtml).not.toContain('Select a State to Enable');

    const emptyCustomHtml = renderToStaticMarkup(
      createElement(
        ExportModal,
        baseModalProps({
          scope: 'custom',
          format: 'csv',
          filter: { ...DEFAULT_EXPORT_FILTER, mode: 'states', selectedCodes: [] },
        }),
      ),
    );
    expect(emptyCustomHtml.match(/role="switch"/g)).toHaveLength(50);
    expect(emptyCustomHtml).toContain('Northeast');
    expect(emptyCustomHtml).toContain('Select one or more states above');
    expect(emptyCustomHtml).toMatch(/disabled=""[^>]*>.*Export<\/span><\/button>/);

    const pivotF = convertTemp(resolveStateSlice(dataset.states.CA!, 30, true).temperatureF, 'F');
    const tempHtml = renderToStaticMarkup(
      createElement(
        ExportModal,
        baseModalProps({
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
    expect(tempHtml).toContain('aria-label="Temperature condition combinator"');
    expect(tempHtml).toContain('aria-pressed="true" title="Match any temperature condition (OR)"');
    expect(tempHtml).toContain('<select aria-label="Temperature condition 1 operator"');
    expect(tempHtml).toContain('<select aria-label="Temperature condition 2 operator"');
    expect(tempHtml).toContain('selected=""');
    expect(tempHtml).toContain('Greater than or equal to');
    expect(tempHtml).toContain('Less than or equal to');
    expect(tempHtml).toContain(`Temp = ${pivotF}°F OR &gt; 999°F`);
    expect(tempHtml).toContain('California (CA)');

    const pngCustomHtml = renderToStaticMarkup(
      createElement(
        ExportModal,
        baseModalProps({
          scope: 'custom',
          format: 'png',
          filter: { ...DEFAULT_EXPORT_FILTER, mode: 'states', selectedCodes: ['CA', 'OR', 'WA'] },
        }),
      ),
    );
    expect(pngCustomHtml).toContain('Highlighting 3 of 50 states');
    expect(pngCustomHtml).toContain('us-states-selected-3.png');

    const customPrintHtml = renderToStaticMarkup(
      createElement(PrintSheet, {
        scope: 'custom',
        filter: { ...DEFAULT_EXPORT_FILTER, mode: 'states', selectedCodes: ['CA', 'NY'] },
        dataset,
        detail: null,
        unit: 'F',
        timelineIndex: 30,
        useTimeline: true,
        timeZoneMode: 'utc',
      }),
    );
    expect(customPrintHtml).toContain('United States Custom Weather Report');
    expect(customPrintHtml).toContain('Filter: 2 selected states • 2 of 50 states included');
    expect(customPrintHtml).toContain('California (CA)');
    expect(customPrintHtml).not.toContain('Alabama (AL)');
    expect(customPrintHtml).toContain('Hi/Lo');
    expect(customPrintHtml).toContain('whitespace-nowrap');
    expect(customPrintHtml).toContain('px-1.5');

    const emptyPrintHtml = renderToStaticMarkup(
      createElement(PrintSheet, {
        scope: 'custom',
        filter: {
          mode: 'temperature',
          selectedCodes: [],
          tempCombinator: 'and',
          tempConditions: [createTempCondition('gt', '200'), createTempCondition('lt', '100')],
        },
        dataset,
        detail: null,
        unit: 'F',
        timelineIndex: 30,
        useTimeline: true,
      }),
    );
    expect(emptyPrintHtml).toContain('No states have a temperature greater than 200°F and less than 100°F');
  });
});
