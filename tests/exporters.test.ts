import { describe, expect, test } from 'bun:test';
import { type ComponentProps, createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ExportModal } from '../src/client/components/ExportModal';
import { PrintSheet } from '../src/client/components/PrintSheet';
import {
  DEFAULT_EXPORT_FILTER,
  type ExportFilterConfig,
  buildFilteredDatasetPayload,
  buildStatesCsv,
  convertExportFilterUnit,
  convertTempThresholdInput,
  createTempCondition,
  getActiveTempConditions,
  getStatesTempRange,
  matchesTempCondition,
  matchesTempConditions,
  parseTempThreshold,
  resolveExportSelection,
} from '../src/client/utils/exporters';
import { resolveStateSlice } from '../src/client/utils/scales';
import seedHistorical from '../src/server/data/seedHistorical.json';
import type { WeatherDatasetResponse } from '../src/shared/types';
import { cToF, convertTemp } from '../src/shared/units';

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

describe('Export Filtering & Unit Helpers', () => {
  test('parses and converts temperature thresholds across F and C', () => {
    expect(cToF(0)).toBe(32);
    expect(cToF(20)).toBe(68);
    expect(cToF(-40)).toBe(-40);

    expect(parseTempThreshold('')).toBeNull();
    expect(parseTempThreshold('   ')).toBeNull();
    expect(parseTempThreshold('abc')).toBeNull();
    expect(parseTempThreshold('0')).toBe(0);
    expect(parseTempThreshold(' -12 ')).toBe(-12);
    expect(parseTempThreshold('68.5')).toBe(68.5);

    expect(convertTempThresholdInput('68', 'F', 'C')).toBe('20');
    expect(convertTempThresholdInput('20', 'C', 'F')).toBe('68');
    expect(convertTempThresholdInput('70', 'F', 'F')).toBe('70');
    expect(convertTempThresholdInput('', 'F', 'C')).toBe('');
    expect(convertTempThresholdInput('invalid', 'F', 'C')).toBe('invalid');
  });

  test('matches temperature conditions against displayed rounded values', () => {
    // 61.8°F displays as 62°F
    expect(matchesTempCondition(61.8, 'F', 'eq', 62)).toBe(true);
    expect(matchesTempCondition(61.8, 'F', 'gt', 62)).toBe(false);
    expect(matchesTempCondition(61.8, 'F', 'gte', 62)).toBe(true);
    expect(matchesTempCondition(61.8, 'F', 'gte', 63)).toBe(false);
    expect(matchesTempCondition(61.8, 'F', 'lt', 62)).toBe(false);
    expect(matchesTempCondition(61.8, 'F', 'lte', 62)).toBe(true);
    expect(matchesTempCondition(61.8, 'F', 'lte', 61)).toBe(false);
    expect(matchesTempCondition(61.8, 'F', 'gt', 61)).toBe(true);
    expect(matchesTempCondition(61.8, 'F', 'lt', 63)).toBe(true);

    // 68°F displays as 20°C
    expect(matchesTempCondition(68, 'C', 'eq', 20)).toBe(true);
    expect(matchesTempCondition(68, 'C', 'gt', 19)).toBe(true);
    expect(matchesTempCondition(68, 'C', 'gte', 20)).toBe(true);
    expect(matchesTempCondition(68, 'C', 'lt', 21)).toBe(true);
    expect(matchesTempCondition(68, 'C', 'lte', 20)).toBe(true);

    // Sub-zero temperatures
    expect(matchesTempCondition(-4.6, 'F', 'eq', -5)).toBe(true);
    expect(matchesTempCondition(-4.6, 'F', 'lt', -4)).toBe(true);

    // Default combinator is OR and unit conversion applies across all conditions
    expect(DEFAULT_EXPORT_FILTER.tempCombinator).toBe('or');
    const converted = convertExportFilterUnit(
      {
        mode: 'temperature',
        selectedCodes: [],
        tempCombinator: 'and',
        tempConditions: [
          { id: 'c1', operator: 'gt', value: '32' },
          { id: 'c2', operator: 'lt', value: '68' },
          { id: 'c3', operator: 'eq', value: '' },
        ],
      },
      'F',
      'C',
    );
    expect(converted.tempCombinator).toBe('and');
    expect(converted.tempConditions.map((c) => c.value)).toEqual(['0', '20', '']);

    // Multi-condition boolean combinators (OR vs AND) & blank-row skipping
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
    expect(matchesTempConditions(35, 'F', active, 'or')).toBe(true);
    expect(matchesTempConditions(55, 'F', active, 'or')).toBe(false);
    expect(matchesTempConditions(75, 'F', active, 'and')).toBe(false);

    const rangeConds = getActiveTempConditions([
      { id: '1', operator: 'gt', value: '50' },
      { id: '2', operator: 'lt', value: '70' },
    ]);
    expect(matchesTempConditions(60, 'F', rangeConds, 'and')).toBe(true);
    expect(matchesTempConditions(45, 'F', rangeConds, 'and')).toBe(false);
    expect(matchesTempConditions(75, 'F', rangeConds, 'and')).toBe(false);
    expect(matchesTempConditions(60, 'F', [], 'or')).toBe(false);
  });

  test('computes temperature range and resolves national, state-toggle, and temperature selections', () => {
    const rangeF = getStatesTempRange(dataset.states, 'F', 30, true);
    const rangeC = getStatesTempRange(dataset.states, 'C', 30, true);
    expect(rangeF).not.toBeNull();
    expect(rangeC).not.toBeNull();
    expect(rangeF!.min).toBeLessThan(rangeF!.max);
    expect(rangeC!.min).toBeLessThan(rangeC!.max);

    // National scope returns all 50 unfiltered states
    const national = resolveExportSelection(dataset, 'national', DEFAULT_EXPORT_FILTER, 'F', 30, true);
    expect(national.states).toHaveLength(50);
    expect(national.isFiltered).toBe(false);
    expect(national.filenameBase).toBe('us-50-states-weather');
    expect(national.emptyReason).toBeNull();

    // Custom empty state selection
    const emptyStates = resolveExportSelection(
      dataset,
      'custom',
      { ...DEFAULT_EXPORT_FILTER, mode: 'states', selectedCodes: [] },
      'F',
      30,
      true,
    );
    expect(emptyStates.states).toHaveLength(0);
    expect(emptyStates.isFiltered).toBe(true);
    expect(emptyStates.emptyReason).toContain('Select one or more states');

    // Custom single state selection
    const singleState = resolveExportSelection(
      dataset,
      'custom',
      { ...DEFAULT_EXPORT_FILTER, mode: 'states', selectedCodes: ['CA'] },
      'F',
      30,
      true,
    );
    expect(singleState.states.map((s) => s.code)).toEqual(['CA']);
    expect(singleState.filterSummary).toBe('California (CA)');
    expect(singleState.filenameBase).toBe('us-states-selected-1');

    // Custom multi-state selection sorted alphabetically by state name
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

    // Custom temperature: blank input
    const blankTemp = resolveExportSelection(
      dataset,
      'custom',
      {
        ...DEFAULT_EXPORT_FILTER,
        mode: 'temperature',
        tempConditions: [createTempCondition('gt', '   ')],
      },
      'C',
      30,
      true,
    );
    expect(blankTemp.states).toHaveLength(0);
    expect(blankTemp.emptyReason).toContain('°C');

    // Partition check: lt + eq + gt at a single threshold equals all 50 states
    const pivotF = convertTemp(resolveStateSlice(dataset.states.CA!, 30, true).temperatureF, 'F');
    const gtSel = resolveExportSelection(
      dataset,
      'custom',
      {
        ...DEFAULT_EXPORT_FILTER,
        mode: 'temperature',
        tempConditions: [createTempCondition('gt', String(pivotF))],
      },
      'F',
      30,
      true,
    );
    const eqSel = resolveExportSelection(
      dataset,
      'custom',
      {
        ...DEFAULT_EXPORT_FILTER,
        mode: 'temperature',
        tempConditions: [createTempCondition('eq', String(pivotF))],
      },
      'F',
      30,
      true,
    );
    const ltSel = resolveExportSelection(
      dataset,
      'custom',
      {
        ...DEFAULT_EXPORT_FILTER,
        mode: 'temperature',
        tempConditions: [createTempCondition('lt', String(pivotF))],
      },
      'F',
      30,
      true,
    );
    expect(gtSel.states.length + eqSel.states.length + ltSel.states.length).toBe(50);
    expect(eqSel.states.some((s) => s.code === 'CA')).toBe(true);
    for (const s of gtSel.states) {
      expect(convertTemp(resolveStateSlice(s, 30, true).temperatureF, 'F')).toBeGreaterThan(pivotF);
    }
    for (const s of eqSel.states) {
      expect(convertTemp(resolveStateSlice(s, 30, true).temperatureF, 'F')).toBe(pivotF);
    }
    for (const s of ltSel.states) {
      expect(convertTemp(resolveStateSlice(s, 30, true).temperatureF, 'F')).toBeLessThan(pivotF);
    }
    expect(gtSel.filterSummary).toBe(`Temp > ${pivotF}°F`);
    expect(eqSel.filterSummary).toBe(`Temp = ${pivotF}°F`);
    expect(ltSel.filterSummary).toBe(`Temp < ${pivotF}°F`);

    // Multi-condition OR combines disjoint gt + lt sets
    const orSel = resolveExportSelection(
      dataset,
      'custom',
      {
        ...DEFAULT_EXPORT_FILTER,
        mode: 'temperature',
        tempCombinator: 'or',
        tempConditions: [
          createTempCondition('gt', String(pivotF)),
          createTempCondition('lt', String(pivotF)),
        ],
      },
      'F',
      30,
      true,
    );
    expect(orSel.states).toHaveLength(gtSel.states.length + ltSel.states.length);
    expect(orSel.filterSummary).toBe(`Temp > ${pivotF}°F OR < ${pivotF}°F`);
    expect(orSel.filenameBase).toBe(`us-states-temp-gt-${pivotF}-or-lt-${pivotF}f`);

    // Multi-condition AND filters an inclusive closed interval using gte & lte
    const lowBound = rangeF!.min;
    const highBound = rangeF!.max;
    const inclusiveRangeSel = resolveExportSelection(
      dataset,
      'custom',
      {
        ...DEFAULT_EXPORT_FILTER,
        mode: 'temperature',
        tempCombinator: 'and',
        tempConditions: [
          createTempCondition('gte', String(lowBound)),
          createTempCondition('lte', String(highBound)),
        ],
      },
      'F',
      30,
      true,
    );
    expect(inclusiveRangeSel.states).toHaveLength(50);
    expect(inclusiveRangeSel.filterSummary).toBe(`Temp ≥ ${lowBound}°F AND ≤ ${highBound}°F`);
    expect(inclusiveRangeSel.filenameBase).toBe(`us-states-temp-gte-${lowBound}-and-lte-${highBound}f`);

    // Multi-condition AND filters a strict open interval
    const andRangeSel = resolveExportSelection(
      dataset,
      'custom',
      {
        ...DEFAULT_EXPORT_FILTER,
        mode: 'temperature',
        tempCombinator: 'and',
        tempConditions: [
          createTempCondition('gt', String(lowBound)),
          createTempCondition('lt', String(highBound)),
        ],
      },
      'F',
      30,
      true,
    );
    expect(andRangeSel.states.length).toBeGreaterThan(0);
    expect(andRangeSel.states.length).toBeLessThan(50);
    for (const s of andRangeSel.states) {
      const t = convertTemp(resolveStateSlice(s, 30, true).temperatureF, 'F');
      expect(t).toBeGreaterThan(lowBound);
      expect(t).toBeLessThan(highBound);
    }
    expect(andRangeSel.filterSummary).toBe(`Temp > ${lowBound}°F AND < ${highBound}°F`);
    expect(andRangeSel.filenameBase).toBe(`us-states-temp-gt-${lowBound}-and-lt-${highBound}f`);

    // Contradictory AND conditions produce zero matches with descriptive emptyReason
    const impossibleAndSel = resolveExportSelection(
      dataset,
      'custom',
      {
        ...DEFAULT_EXPORT_FILTER,
        mode: 'temperature',
        tempCombinator: 'and',
        tempConditions: [
          createTempCondition('gt', '80'),
          createTempCondition('lt', '40'),
        ],
      },
      'F',
      30,
      true,
    );
    expect(impossibleAndSel.states).toHaveLength(0);
    expect(impossibleAndSel.emptyReason).toContain('greater than 80°F and less than 40°F');

    // Zero-match extreme & negative slug formatting
    const noMatch = resolveExportSelection(
      dataset,
      'custom',
      {
        ...DEFAULT_EXPORT_FILTER,
        mode: 'temperature',
        tempConditions: [createTempCondition('lt', '-99')],
      },
      'F',
      0,
      false,
    );
    expect(noMatch.states).toHaveLength(0);
    expect(noMatch.filenameBase).toBe('us-states-temp-lt-neg99f');
    expect(noMatch.emptyReason).toContain('less than -99°F');
  });

  test('builds filtered CSV and JSON payloads consistently', () => {
    const filter: ExportFilterConfig = {
      mode: 'states',
      selectedCodes: ['CA', 'WA'],
      tempCombinator: 'or',
      tempConditions: [createTempCondition('gt', '')],
    };
    const selection = resolveExportSelection(dataset, 'custom', filter, 'F', 30, true);

    const csvLines = buildStatesCsv(dataset, 'F', 30, true, selection.states).split('\n');
    expect(csvLines).toHaveLength(3);
    expect(csvLines[1]).toContain('CA,California,Los Angeles');
    expect(csvLines[2]).toContain('WA,Washington,Seattle');

    const jsonPayload = buildFilteredDatasetPayload(dataset, selection, filter, 'F');
    expect(Object.keys(jsonPayload.states)).toEqual(['CA', 'WA']);
    expect(jsonPayload.exportFilter).toEqual({
      mode: 'states',
      summary: '2 selected states',
      matchedCount: 2,
      totalStates: 50,
      selectedCodes: ['CA', 'WA'],
    });

    const national = resolveExportSelection(dataset, 'national', filter, 'F', 30, true);
    expect(buildFilteredDatasetPayload(dataset, national, filter, 'F')).toBe(dataset);

    const tempFilter: ExportFilterConfig = {
      mode: 'temperature',
      selectedCodes: [],
      tempCombinator: 'and',
      tempConditions: [
        createTempCondition('gt', '50'),
        createTempCondition('lt', '75'),
      ],
    };
    const tempSel = resolveExportSelection(dataset, 'custom', tempFilter, 'F', 30, true);
    const tempPayload = buildFilteredDatasetPayload(dataset, tempSel, tempFilter, 'F');
    expect(Object.keys(tempPayload.states)).toHaveLength(tempSel.states.length);
    expect(tempPayload.exportFilter?.temperatureFilter).toEqual({
      combinator: 'and',
      conditions: [
        { operator: 'gt', value: 50, unit: 'F' },
        { operator: 'lt', value: 75, unit: 'F' },
      ],
    });
  });
});

describe('ExportModal & PrintSheet UI Smoke Tests', () => {
  test('renders format radio group and unified "Export" primary action', () => {
    const pdfHtml = renderToStaticMarkup(createElement(ExportModal, baseModalProps({ format: 'pdf' })));
    expect(pdfHtml).toContain('role="radiogroup"');
    expect(pdfHtml).toContain('name="export-format"');
    expect(pdfHtml).toContain('value="pdf"');
    expect(pdfHtml).toContain('value="csv"');
    expect(pdfHtml).toContain('value="json"');
    expect(pdfHtml).toContain('value="png"');
    expect(pdfHtml).toContain('Export Weather Report');
    expect(pdfHtml).not.toContain('Print &amp; Export Weather Report');
    expect(pdfHtml).not.toContain('Print / Save as PDF');
    expect(pdfHtml).not.toContain('Custom Subset');
    expect(pdfHtml).toContain('All 50 States');
    expect(pdfHtml).toContain('Select States');
    expect(pdfHtml).toContain('Temperature Conditions');
    expect(pdfHtml).toMatch(/>Export<\/span><\/button>/);
    expect(pdfHtml).toContain('Ink-friendly white paper layout enabled for print');

    const csvHtml = renderToStaticMarkup(createElement(ExportModal, baseModalProps({ format: 'csv' })));
    expect(csvHtml).not.toContain('Export CSV');
    expect(csvHtml).toMatch(/>Export<\/span><\/button>/);
    expect(csvHtml).toContain('us-50-states-weather.csv');

    const jsonHtml = renderToStaticMarkup(createElement(ExportModal, baseModalProps({ format: 'json' })));
    expect(jsonHtml).not.toContain('Export JSON');
    expect(jsonHtml).toMatch(/>Export<\/span><\/button>/);
    expect(jsonHtml).toContain('us-50-states-weather.json');

    const pngHtml = renderToStaticMarkup(createElement(ExportModal, baseModalProps({ format: 'png' })));
    expect(pngHtml).not.toContain('Export Map PNG');
    expect(pngHtml).toMatch(/>Export<\/span><\/button>/);
    expect(pngHtml).toContain('1950 × 1330 px');
    expect(pngHtml).toContain('us-weather-station.png');
  });

  test('renders 50-state toggles, multi-condition temperature builder, empty guards, and filtered PrintSheet', () => {
    // Empty custom state selection disables primary export button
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
    expect(emptyCustomHtml).toMatch(/aria-pressed="true"[^>]*>(?:(?!<\/button>).)*Select States/);
    expect(emptyCustomHtml).toMatch(/aria-pressed="false"[^>]*>(?:(?!<\/button>).)*Temperature Conditions/);
    expect(emptyCustomHtml).toMatch(/disabled=""[^>]*>.*Export<\/span><\/button>/);

    // Custom temperature filter defaults to OR and supports multiple conditions
    const pivotF = convertTemp(resolveStateSlice(dataset.states.CA!, 30, true).temperatureF, 'F');
    const tempFilter: ExportFilterConfig = {
      mode: 'temperature',
      selectedCodes: [],
      tempCombinator: 'or',
      tempConditions: [
        createTempCondition('eq', String(pivotF)),
        createTempCondition('gt', '999'),
      ],
    };
    const tempModalHtml = renderToStaticMarkup(
      createElement(
        ExportModal,
        baseModalProps({
          scope: 'custom',
          format: 'json',
          filter: tempFilter,
        }),
      ),
    );
    expect(tempModalHtml).toContain('aria-label="Temperature condition combinator"');
    expect(tempModalHtml).toMatch(/aria-pressed="true"[^>]*>(?:(?!<\/button>).)*Temperature Conditions/);
    expect(tempModalHtml).toMatch(/aria-pressed="false"[^>]*>(?:(?!<\/button>).)*Select States/);
    expect(tempModalHtml).toContain('aria-pressed="true" title="Match any temperature condition (OR)"');
    expect(tempModalHtml).toContain('aria-pressed="false" title="Match all temperature conditions (AND)"');
    expect(tempModalHtml).toContain('any condition');
    expect(tempModalHtml).toContain('Add condition');
    expect(tempModalHtml).toContain('aria-label="Remove temperature condition 1"');
    expect(tempModalHtml).toContain('aria-label="Remove temperature condition 2"');
    expect(tempModalHtml).toContain('Greater than');
    expect(tempModalHtml).toContain('Greater than or equal to');
    expect(tempModalHtml).toContain('Equal to');
    expect(tempModalHtml).toContain('Less than or equal to');
    expect(tempModalHtml).toContain('Less than');
    expect(tempModalHtml).toContain(`Temp = ${pivotF}°F OR &gt; 999°F`);
    expect(tempModalHtml).toContain('California (CA)');
    expect(tempModalHtml).not.toContain('matched in state list');

    // AND combinator displays active AND state
    const andModalHtml = renderToStaticMarkup(
      createElement(
        ExportModal,
        baseModalProps({
          scope: 'custom',
          format: 'pdf',
          filter: { ...tempFilter, tempCombinator: 'and' },
        }),
      ),
    );
    expect(andModalHtml).toContain('aria-pressed="true" title="Match all temperature conditions (AND)"');
    expect(andModalHtml).toContain('all conditions');
    expect(andModalHtml).toContain(`No states have a temperature equal to ${pivotF}°F and greater than 999°F`);

    // PNG format with custom subset highlights selected states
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
    expect(pngCustomHtml).toContain('CA, OR, WA');
    expect(pngCustomHtml).toContain('us-states-selected-3.png');
    expect(pngCustomHtml).toContain('flex min-w-0 flex-1 items-center');
    expect(pngCustomHtml).toContain('ml-auto flex shrink-0 items-center gap-2');

    // PrintSheet renders filtered report header and exact subset rows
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
    expect(customPrintHtml).toContain('New York (NY)');
    expect(customPrintHtml).not.toContain('Alabama (AL)');

    const emptyPrintHtml = renderToStaticMarkup(
      createElement(PrintSheet, {
        scope: 'custom',
        filter: {
          ...DEFAULT_EXPORT_FILTER,
          mode: 'temperature',
          tempCombinator: 'and',
          tempConditions: [
            createTempCondition('gt', '200'),
            createTempCondition('lt', '100'),
          ],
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
