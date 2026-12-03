import { describe, expect, test } from 'bun:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ExtremesBar } from '../src/client/components/ExtremesBar';
import { MapCanvas } from '../src/client/components/MapCanvas';
import { MetricToolbar } from '../src/client/components/MetricToolbar';
import { StateDrawer } from '../src/client/components/StateDrawer';
import { HoverTooltip } from '../src/client/components/StateTooltip';
import {
  extractMetricValue,
  formatMetricMapValue,
  getMetricUnitLabel,
  resolveMetricStops,
  resolveStateSlice,
} from '../src/client/utils/scales';
import seedHistorical from '../src/server/data/seedHistorical.json';
import {
  CLIMATE_NORMALS_PERIOD,
  computeTempAnomalyF,
  getExpectedNormalTempF,
} from '../src/shared/climateNormals';
import normalsJson from '../src/shared/climateNormals.json';
import { STATE_BY_CODE, US_STATES } from '../src/shared/states';
import type { WeatherDatasetResponse } from '../src/shared/types';
import { convertTempDelta, formatTempDelta } from '../src/shared/units';

describe('1991–2020 Climate Normals & Anomaly Layer', () => {
  test('contains valid 12-month [high, low] normals for all 50 US states', () => {
    expect(CLIMATE_NORMALS_PERIOD).toBe('1991-2020');
    const statesMap = normalsJson.states as unknown as Record<string, [number, number][]>;
    expect(Object.keys(statesMap)).toHaveLength(50);

    for (const st of US_STATES) {
      const pairs = statesMap[st.code];
      expect(pairs).toBeDefined();
      expect(pairs).toHaveLength(12);
      for (const [hi, lo] of pairs!) {
        expect(hi).toBeGreaterThan(lo);
        expect(hi).toBeLessThan(125);
        expect(lo).toBeGreaterThan(-30);
      }
    }
  });

  test('interpolates smoothly across months/years and applies diurnal solar cycle', () => {
    const decEnd = getExpectedNormalTempF('TX', '2024-12-31T23:00:00Z');
    const janStart = getExpectedNormalTempF('TX', '2025-01-01T00:00:00Z');
    expect(decEnd).not.toBeNull();
    expect(janStart).not.toBeNull();
    expect(Math.abs(decEnd!.dailyMeanF - janStart!.dailyMeanF)).toBeLessThan(0.2);

    // Mid-July in Phoenix: afternoon (15:00 local) should be near dailyHighF, 03:00 local near dailyLowF
    const phoenixAfternoon = getExpectedNormalTempF('AZ', '2023-07-16T15:00', -112.07);
    const phoenixPredawn = getExpectedNormalTempF('AZ', '2023-07-16T03:00', -112.07);
    expect(phoenixAfternoon).not.toBeNull();
    expect(phoenixPredawn).not.toBeNull();
    expect(Math.abs(phoenixAfternoon!.normalF - phoenixAfternoon!.dailyHighF)).toBeLessThan(0.2);
    expect(Math.abs(phoenixPredawn!.normalF - phoenixPredawn!.dailyLowF)).toBeLessThan(0.2);

    // UTC timestamp aligns by longitude (~UTC-8 for LA: 23:00Z ~ 15:00 solar)
    const laUtcAfternoon = getExpectedNormalTempF('CA', '2023-07-16T23:00Z');
    const laUtcNight = getExpectedNormalTempF('CA', '2023-07-16T11:00Z');
    expect(laUtcAfternoon!.normalF).toBeGreaterThan(laUtcNight!.normalF + 12);

    // Prototype & invalid calendar date safety
    expect(getExpectedNormalTempF('__proto__', '2024-07-15T12:00Z')).toBeNull();
    expect(getExpectedNormalTempF('CA', '2024-02-31T12:00')).toBeNull();
    expect(computeTempAnomalyF(95, 'toString', '2024-07-15T12:00Z')).toBeNull();
  });

  test('converts and formats temperature deltas and anomaly scales accurately', () => {
    expect(convertTempDelta(18, 'C')).toBe(10);
    expect(convertTempDelta(-9, 'C')).toBe(-5);
    expect(convertTempDelta(-0.2, 'C')).toBe(0);
    expect(Object.is(convertTempDelta(-0.2, 'C'), -0)).toBe(false);

    expect(formatTempDelta(18, 'F', true)).toBe('+18°F');
    expect(formatTempDelta(18, 'C', true)).toBe('+10°C');
    expect(formatTempDelta(-9, 'C')).toBe('-5°');
    expect(formatTempDelta(-0.2, 'C')).toBe('0°');

    expect(getMetricUnitLabel('temperatureAnomaly', 'F')).toBe('Δ°F');
    expect(getMetricUnitLabel('temperatureAnomaly', 'C')).toBe('Δ°C');

    const stopsF = resolveMetricStops('temperatureAnomaly', 'default', false, 'F');
    expect(stopsF[0]?.label).toBe('-30°');
    expect(stopsF[Math.floor(stopsF.length / 2)]?.label).toBe('0°');
    expect(stopsF[stopsF.length - 1]?.label).toBe('+30°+');

    const stopsC = resolveMetricStops('temperatureAnomaly', 'default', false, 'C');
    expect(stopsC[0]?.label).toBe('-17°');
    expect(stopsC[stopsC.length - 1]?.label).toBe('+17°+');

    expect(formatMetricMapValue('temperatureAnomaly', 14.4, 'F')).toBe('+14°');
    expect(formatMetricMapValue('temperatureAnomaly', -18, 'C')).toBe('-10°');
    expect(formatMetricMapValue('temperatureAnomaly', null, 'F')).toBe('—');
  });

  test('renders anomaly layer across ExtremesBar, MetricToolbar, MapCanvas, HoverTooltip, and StateDrawer', () => {
    const dataset = seedHistorical as unknown as WeatherDatasetResponse;
    const txSnap = dataset.states.TX!;
    const slice = resolveStateSlice(txSnap, 30, true, {
      stateCode: 'TX',
      timestamp: dataset.timelineHours[30],
    });
    expect(slice.tempAnomalyF).not.toBeNull();
    expect(extractMetricValue('temperatureAnomaly', slice, txSnap.current)).toBe(slice.tempAnomalyF);

    const extremesHtml = renderToStaticMarkup(
      createElement(ExtremesBar, {
        states: dataset.states,
        unit: 'F',
        timelineIndex: 30,
        useTimeline: true,
        referenceTimestamp: dataset.timelineHours[30],
        onSelectState: () => {},
        mode: 'historical',
        metric: 'temperatureAnomaly',
      }),
    );
    expect(extremesHtml).toContain('Above');
    expect(extremesHtml).toContain('Below');

    const toolbarHtml = renderToStaticMarkup(
      createElement(MetricToolbar, {
        metric: 'temperatureAnomaly',
        onMetricChange: () => {},
        unit: 'F',
        mode: 'live',
        showRadar: false,
        onToggleRadar: () => {},
        showWind: false,
        onToggleWind: () => {},
        showAlertPolygons: true,
        onToggleAlertPolygons: () => {},
        alertsCount: 0,
      }),
    );
    expect(toolbarHtml).toContain('Temp vs Normal');
    expect(toolbarHtml).toContain('Δ°F');

    const tooltipHtml = renderToStaticMarkup(
      createElement(HoverTooltip, {
        snapshot: txSnap,
        slice: { ...slice, tempAnomalyF: -14.2 },
        unit: 'F',
        metric: 'temperatureAnomaly',
        x: 200,
        y: 200,
      }),
    );
    expect(tooltipHtml).toContain('Vs 1991–2020 normal');
    expect(tooltipHtml).toContain('-14°F');

    const drawerHtml = renderToStaticMarkup(
      createElement(StateDrawer, {
        meta: STATE_BY_CODE.TX!,
        snapshot: txSnap,
        detail: null,
        isLoading: false,
        mode: 'historical',
        unit: 'F',
        metric: 'temperatureAnomaly',
        timelineIndex: 30,
        timelineTotal: dataset.timelineHours.length,
        useTimeline: true,
        activeTimelineIso: dataset.timelineHours[30],
        selectedCity: 'Austin',
        onSelectCity: () => {},
        onPrintState: () => {},
        onClose: () => {},
      }),
    );
    expect(drawerHtml).toContain('vs normal');

    const mapHtml = renderToStaticMarkup(
      createElement(MapCanvas, {
        states: dataset.states,
        metric: 'temperatureAnomaly',
        unit: 'F',
        isDark: true,
        timelineIndex: 30,
        useTimeline: true,
        referenceTimestamp: dataset.timelineHours[30],
        selectedCode: null,
        onSelectState: () => {},
      }),
    );
    expect(mapHtml).toContain('TX');
  });
});
