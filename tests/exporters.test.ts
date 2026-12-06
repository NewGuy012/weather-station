import { describe, expect, test } from 'bun:test';
import { type ComponentProps, createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ExportModal } from '../src/client/components/ExportModal';
import { PrintSheet } from '../src/client/components/PrintSheet';
import {
  DEFAULT_EXPORT_FILTER,
  type ExportFilterConfig,
  buildFilteredDatasetPayload,
  buildStateDetailCsv,
  buildStatesCsv,
  convertExportFilterUnit,
  getStatesTempRange,
  resolveExportContext,
  resolveExportSelection,
} from '../src/client/utils/exporters';
import {
  type TempConditionCombinator,
  type TempConditionOperator,
  createTempCondition,
} from '../src/client/utils/tempConditions';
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
  test('converts filter units, resolves selections/combinators, and bounds filenames', () => {
    const converted = convertExportFilterUnit(
      {
        mode: 'temperature',
        selectedCodes: [],
        tempCombinator: 'and',
        tempConditions: [createTempCondition('gt', '68'), createTempCondition('eq', ''), createTempCondition('lt', 'bad')],
      },
      'F',
      'C',
    );
    expect(converted.tempCombinator).toBe('and');
    expect(converted.tempConditions.map((c) => c.value)).toEqual(['20', '', 'bad']);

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

    const pivotF = convertTemp(resolveStateSlice(dataset.states.CA!, 30, true).temperatureF, 'F');
    const gtSel = selectTemp([['gt', String(pivotF)]]);
    const eqSel = selectTemp([['eq', String(pivotF)]]);
    const ltSel = selectTemp([['lt', String(pivotF)]]);
    expect(gtSel.states.length + eqSel.states.length + ltSel.states.length).toBe(50);

    const orSel = selectTemp([['gt', String(pivotF)], ['lt', String(pivotF)]], 'or');
    expect(orSel.states).toHaveLength(gtSel.states.length + ltSel.states.length);
    expect(orSel.filterSummary).toBe(`Temp > ${pivotF}°F OR < ${pivotF}°F`);
    expect(orSel.filenameBase).toBe(`us-states-temp-gt-${pivotF}-or-lt-${pivotF}f`);

    expect(selectTemp([['gte', String(rangeF.min)], ['lte', String(rangeF.max)]], 'and').states).toHaveLength(50);
    const impossibleSel = selectTemp([['gt', '80'], ['lt', '40']], 'and');
    expect(impossibleSel.states).toHaveLength(0);
    expect(impossibleSel.emptyReason).toContain('greater than 80°F and less than 40°F');

    expect(selectTemp([['lt', '-99']], 'or', 'F', 0, false).filenameBase).toBe('us-states-temp-lt-neg99f');
    expect(selectTemp([['lt', '1e25']]).filenameBase).not.toContain('+');
    expect(selectTemp([['gt', '10'], ['gt', '20'], ['gt', '30'], ['gt', '40']], 'and').filenameBase).toBe(
      'us-states-temp-4-conds-and-f',
    );

    const fallbackCtx = resolveExportContext(dataset, 'state', DEFAULT_EXPORT_FILTER, null, [], 'F', 30, true);
    expect(fallbackCtx.activeScope).toBe('national');
    expect(fallbackCtx.filenames.png).toBe('us-weather-station.png');
  });

  test('builds sanitized CSVs and filtered JSON payloads consistently', () => {
    const allCsv = buildStatesCsv(dataset, 'F', 30, true).split('\n');
    expect(allCsv).toHaveLength(51);
    expect(allCsv[0]).toContain('Precip Total (in),Precip Chance (%)');
    expect(allCsv[1]).toContain('AL,Alabama,Birmingham');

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

    const filter: ExportFilterConfig = {
      mode: 'temperature',
      selectedCodes: [],
      tempCombinator: 'and',
      tempConditions: [createTempCondition('gt', '50'), createTempCondition('lt', '75')],
    };
    const tempSel = resolveExportSelection(dataset, 'custom', filter, 'F', 30, true);
    expect(buildStatesCsv(dataset, 'F', 30, true, tempSel.states).split('\n')).toHaveLength(tempSel.states.length + 1);

    const tempPayload = buildFilteredDatasetPayload(dataset, tempSel, filter, 'F');
    expect(Object.keys(tempPayload.states)).toHaveLength(tempSel.states.length);
    expect(tempPayload.exportFilter?.temperatureFilter?.conditions).toEqual([
      { operator: 'gt', value: 50, unit: 'F' },
      { operator: 'lt', value: 75, unit: 'F' },
    ]);
    expect(
      buildFilteredDatasetPayload(dataset, resolveExportSelection(dataset, 'national', filter, 'F', 30, true), filter, 'F'),
    ).toBe(dataset);
  });

  test('renders ExportModal formats/filters and PrintSheet layouts', () => {
    for (const [format, expected] of [
      ['pdf', 'Ink-friendly white paper layout enabled for print'],
      ['csv', 'us-50-states-weather.csv'],
      ['json', 'us-50-states-weather.json'],
      ['png', 'us-weather-station.png'],
    ] as const) {
      const html = renderToStaticMarkup(createElement(ExportModal, baseModalProps({ format })));
      expect(html).toContain('role="dialog"');
      expect(html).toMatch(/>Export<\/span><\/button>/);
      expect(html).toContain(expected);
    }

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
            tempConditions: [createTempCondition('eq', String(pivotF)), createTempCondition('gt', '999')],
          },
        }),
      ),
    );
    expect(tempHtml).toContain(`Temp = ${pivotF}°F OR &gt; 999°F`);
    expect(tempHtml).toContain('California (CA)');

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
    expect(customPrintHtml).toContain('California (CA)');
    expect(customPrintHtml).not.toContain('Alabama (AL)');

    const livePrintHtml = renderToStaticMarkup(
      createElement(PrintSheet, {
        scope: 'national',
        filter: DEFAULT_EXPORT_FILTER,
        dataset: { ...dataset, mode: 'live', source: 'open-meteo-forecast' },
        detail: null,
        unit: 'F',
        timelineIndex: 2,
        useTimeline: true,
        timeZoneMode: 'utc',
      }),
    );
    expect(livePrintHtml).toContain('Live Forecast Preview');
  });
});
