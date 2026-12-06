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

let tempConditionSeq = 1;

export function createTempCondition(
  operator: TempConditionOperator = 'gt',
  value = '',
): TempCondition {
  return { id: `tc-${++tempConditionSeq}`, operator, value };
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
