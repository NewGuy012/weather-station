import type { TempUnit } from '../../shared/types';
import { cToF, convertTemp, fToC } from '../../shared/units';

export type TempConditionOperator = 'gt' | 'gte' | 'eq' | 'lte' | 'lt';
export type TempConditionCombinator = 'or' | 'and';
export type ForecastTempMetric = 'max' | 'min' | 'mean';
export type ForecastDayOffset = 0 | 1 | 2 | 3;

export interface TempCondition {
  id: string;
  operator: TempConditionOperator;
  value: string;
  dayOffset?: ForecastDayOffset;
  tempMetric?: ForecastTempMetric;
}

export interface ParsedTempCondition {
  operator: TempConditionOperator;
  threshold: number;
}

export interface SnapshotSearchExample {
  id: string;
  title: string;
  subtitle: string;
  combinator: TempConditionCombinator;
  conditions: Array<{ operator: TempConditionOperator; value: string }>;
}

export function getSnapshotSearchExamples(unit: TempUnit): SnapshotSearchExample[] {
  const hot = unit === 'C' ? '29' : '85';
  const freeze = unit === 'C' ? '0' : '32';
  const warm = unit === 'C' ? '27' : '80';
  const chilly = unit === 'C' ? '2' : '35';
  const mildLow = unit === 'C' ? '16' : '60';
  const mildHigh = unit === 'C' ? '24' : '75';
  const u = `°${unit}`;

  return [
    {
      id: 'snap-hot',
      title: `Hot (> ${hot}${u})`,
      subtitle: `Temp > ${hot}${u}`,
      combinator: 'or',
      conditions: [{ operator: 'gt', value: hot }],
    },
    {
      id: 'snap-freeze',
      title: `Freezing (≤ ${freeze}${u})`,
      subtitle: `Temp ≤ ${freeze}${u}`,
      combinator: 'or',
      conditions: [{ operator: 'lte', value: freeze }],
    },
    {
      id: 'snap-extremes',
      title: 'Warm or chilly',
      subtitle: `Temp > ${warm}${u} OR Temp < ${chilly}${u}`,
      combinator: 'or',
      conditions: [
        { operator: 'gt', value: warm },
        { operator: 'lt', value: chilly },
      ],
    },
    {
      id: 'snap-mild',
      title: `Mild (${mildLow}${u} – ${mildHigh}${u})`,
      subtitle: `Temp ≥ ${mildLow}${u} AND Temp ≤ ${mildHigh}${u}`,
      combinator: 'and',
      conditions: [
        { operator: 'gte', value: mildLow },
        { operator: 'lte', value: mildHigh },
      ],
    },
  ];
}

export const TEMP_OPERATORS: readonly TempConditionOperator[] = ['gt', 'gte', 'eq', 'lte', 'lt'];
export const TEMP_COMBINATORS: readonly TempConditionCombinator[] = ['or', 'and'];

export const TEMP_OPERATOR_META: Record<
  TempConditionOperator,
  { symbol: string; label: string; slug: string; match: (a: number, b: number) => boolean }
> = {
  gt: { symbol: '>', label: 'Greater than', slug: 'gt', match: (a, b) => a > b },
  gte: { symbol: '≥', label: 'Greater than or equal to', slug: 'gte', match: (a, b) => a >= b },
  eq: { symbol: '=', label: 'Equal to', slug: 'eq', match: (a, b) => a === b },
  lte: { symbol: '≤', label: 'Less than or equal to', slug: 'lte', match: (a, b) => a <= b },
  lt: { symbol: '<', label: 'Less than', slug: 'lt', match: (a, b) => a < b },
};

let conditionSeq = 1;

export function nextConditionId(prefix = 'tc'): string {
  return `${prefix}-${++conditionSeq}`;
}

export function createTempCondition(
  operator: TempConditionOperator = 'gt',
  value = '',
): TempCondition {
  return { id: nextConditionId('tc'), operator, value };
}

export function convertConditionsUnit<T extends { value: string }>(
  conditions: readonly T[],
  fromUnit: TempUnit,
  toUnit: TempUnit,
): T[] {
  if (fromUnit === toUnit) return [...conditions];
  return conditions.map((cond) => ({
    ...cond,
    value: convertTempThresholdInput(cond.value, fromUnit, toUnit),
  }));
}

export function getCombinatorJoiners(combinator: TempConditionCombinator): {
  symbol: string;
  words: string;
} {
  return combinator === 'and'
    ? { symbol: ' AND ', words: ' and ' }
    : { symbol: ' OR ', words: ' or ' };
}

export function parseTempThreshold(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const val = Number(trimmed);
  return Number.isFinite(val) ? val : null;
}

export function convertTempThresholdInput(
  raw: string,
  fromUnit: TempUnit,
  toUnit: TempUnit,
): string {
  if (fromUnit === toUnit) return raw;
  const parsed = parseTempThreshold(raw);
  if (parsed === null) return raw;
  const converted = toUnit === 'C' ? fToC(parsed) : cToF(parsed);
  return String(Math.round(converted));
}

export function matchesTempCondition(
  temperatureF: number,
  unit: TempUnit,
  operator: TempConditionOperator,
  threshold: number,
): boolean {
  const displayed = convertTemp(temperatureF, unit);
  return TEMP_OPERATOR_META[operator].match(displayed, threshold);
}
