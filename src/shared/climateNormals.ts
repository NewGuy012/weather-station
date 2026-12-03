import normalsData from './climateNormals.json';
import { STATE_BY_CODE } from './states';
import { toNullProto } from './units';

type MonthlyNormalPair = readonly [avgHighF: number, avgLowF: number];

const NORMALS_BY_STATE: Record<string, readonly MonthlyNormalPair[]> = toNullProto(
  normalsData.states as unknown as Record<string, MonthlyNormalPair[]>,
);

export const CLIMATE_NORMALS_PERIOD = normalsData.period;

interface ParsedDateParts {
  year: number;
  month0: number;
  day: number;
  hour: number | null;
  minute: number;
  isUtc: boolean;
}

function daysInMonth(year: number, month0: number): number {
  return new Date(Date.UTC(year, month0 + 1, 0)).getUTCDate();
}

function monthMidDay(year: number, month0: number): number {
  return daysInMonth(year, month0) / 2 + 0.5;
}

function round1(val: number): number {
  return Math.round(val * 10) / 10;
}

function parseTimestampParts(isoTimestamp: string): ParsedDateParts | null {
  const trimmed = isoTimestamp.trim();
  const match = trimmed.match(
    /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::\d{2})?(?:\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/,
  );
  if (!match) return null;

  const hasZone = Boolean(match[6]);
  if (hasZone) {
    const normalized = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}Z$/.test(trimmed)
      ? `${trimmed.slice(0, -1)}:00Z`
      : trimmed;
    const ms = Date.parse(normalized);
    if (!Number.isFinite(ms)) return null;
    const d = new Date(ms);
    return {
      year: d.getUTCFullYear(),
      month0: d.getUTCMonth(),
      day: d.getUTCDate(),
      hour: d.getUTCHours(),
      minute: d.getUTCMinutes(),
      isUtc: true,
    };
  }

  const year = Number(match[1]);
  const month0 = Number(match[2]) - 1;
  const day = Number(match[3]);
  const hour = match[4] !== undefined ? Number(match[4]) : null;
  const minute = match[5] !== undefined ? Number(match[5]) : 0;
  if (month0 < 0 || month0 > 11 || day < 1 || day > 31) return null;
  if (hour !== null && (hour < 0 || hour > 23 || minute < 0 || minute > 59)) return null;

  return { year, month0, day, hour, minute, isUtc: false };
}

function getInterpolatedMonthlyPair(
  pairs: readonly MonthlyNormalPair[],
  parts: ParsedDateParts,
): { dailyHighF: number; dailyLowF: number; dailyMeanF: number } | null {
  if (pairs.length < 12) return null;

  const fracHour = parts.hour !== null ? (parts.hour + parts.minute / 60) / 24 : 0.5;
  const dayFloat = parts.day + fracHour;
  const curMid = monthMidDay(parts.year, parts.month0);

  let mA: number;
  let mB: number;
  let t: number;

  if (dayFloat >= curMid) {
    mA = parts.month0;
    mB = (parts.month0 + 1) % 12;
    const nextYear = parts.month0 === 11 ? parts.year + 1 : parts.year;
    const span = daysInMonth(parts.year, mA) - curMid + monthMidDay(nextYear, mB);
    t = (dayFloat - curMid) / span;
  } else {
    mA = (parts.month0 + 11) % 12;
    mB = parts.month0;
    const prevYear = parts.month0 === 0 ? parts.year - 1 : parts.year;
    const prevDays = daysInMonth(prevYear, mA);
    const prevMid = monthMidDay(prevYear, mA);
    const span = prevDays - prevMid + curMid;
    t = (prevDays - prevMid + dayFloat) / span;
  }

  const pairA = pairs[mA];
  const pairB = pairs[mB];
  if (!pairA || !pairB) return null;

  const clampedT = Math.max(0, Math.min(1, t));
  const dailyHighF = pairA[0] + (pairB[0] - pairA[0]) * clampedT;
  const dailyLowF = pairA[1] + (pairB[1] - pairA[1]) * clampedT;
  return {
    dailyHighF,
    dailyLowF,
    dailyMeanF: (dailyHighF + dailyLowF) / 2,
  };
}

/** Smoothly interpolate 1991–2020 monthly high/low climate normals for a state and date. */
export function getMonthlyNormals(
  stateCode: string,
  isoTimestamp: string,
): { dailyHighF: number; dailyLowF: number; dailyMeanF: number } | null {
  const upper = stateCode.trim().toUpperCase();
  const pairs = NORMALS_BY_STATE[upper];
  if (!pairs) return null;
  const parts = parseTimestampParts(isoTimestamp);
  if (!parts) return null;
  const interp = getInterpolatedMonthlyPair(pairs, parts);
  if (!interp) return null;
  return {
    dailyHighF: round1(interp.dailyHighF),
    dailyLowF: round1(interp.dailyLowF),
    dailyMeanF: round1(interp.dailyMeanF),
  };
}

/**
 * Estimate expected normal temperature (°F) at a state/longitude and timestamp using
 * continuous monthly interpolation + a diurnal cosine cycle (trough ~03:00, peak ~15:00 local).
 */
export function getExpectedNormalTempF(
  stateCode: string,
  isoTimestamp: string,
  lon?: number,
): { normalF: number; dailyHighF: number; dailyLowF: number; dailyMeanF: number } | null {
  const upper = stateCode.trim().toUpperCase();
  const pairs = NORMALS_BY_STATE[upper];
  if (!pairs) return null;
  const parts = parseTimestampParts(isoTimestamp);
  if (!parts) return null;
  const interp = getInterpolatedMonthlyPair(pairs, parts);
  if (!interp) return null;

  const { dailyHighF, dailyLowF, dailyMeanF } = interp;
  if (parts.hour === null) {
    return {
      normalF: round1(dailyMeanF),
      dailyHighF: round1(dailyHighF),
      dailyLowF: round1(dailyLowF),
      dailyMeanF: round1(dailyMeanF),
    };
  }

  let localHour: number;
  if (parts.isUtc) {
    const refLon =
      typeof lon === 'number' && Number.isFinite(lon) ? lon : STATE_BY_CODE[upper]?.lon ?? -95;
    const utcHour = parts.hour + parts.minute / 60;
    localHour = (((utcHour + refLon / 15) % 24) + 24) % 24;
  } else {
    localHour = parts.hour + parts.minute / 60;
  }

  const halfRange = (dailyHighF - dailyLowF) / 2;
  const normalF = dailyMeanF - halfRange * Math.cos(((localHour - 3) / 24) * 2 * Math.PI);
  return {
    normalF: round1(normalF),
    dailyHighF: round1(dailyHighF),
    dailyLowF: round1(dailyLowF),
    dailyMeanF: round1(dailyMeanF),
  };
}

/** Compute temperature anomaly (°F vs 1991–2020 normal) for a state/timestamp. */
export function computeTempAnomalyF(
  temperatureF: number,
  stateCode: string,
  isoTimestamp: string,
  lon?: number,
): number | null {
  if (!Number.isFinite(temperatureF)) return null;
  const expected = getExpectedNormalTempF(stateCode, isoTimestamp, lon);
  if (!expected) return null;
  return round1(temperatureF - expected.normalF);
}
