import { computeTempAnomalyF } from '../../shared/climateNormals';
import type {
  ColormapId,
  MetricLayer,
  PrecipView,
  StateCurrentMetrics,
  StateWeatherSnapshot,
  TempUnit,
  WeatherMode,
} from '../../shared/types';
import {
  clamp,
  convertTemp,
  convertWind,
  formatPrecipDisplay,
  formatPrecipProb,
  formatTemp,
  formatTempDelta,
  formatUv,
  parseIsoMs,
  toNullProto,
} from '../../shared/units';

type Rgb = readonly [number, number, number];
type RawStop = readonly [value: number, rgb: Rgb];

interface ColorStop {
  value: number;
  rgb: Rgb;
  label: string;
}

interface ColormapOption {
  id: ColormapId;
  label: string;
  description: string;
  palette?: Rgb[];
}

export interface ResolvedStateSlice {
  temperatureF: number;
  apparentTemperatureF: number;
  tempAnomalyF: number | null;
  precipitationMm: number;
  precipitationProb: number | null;
  precipitationTotalMm: number;
  windSpeedMph: number;
  windDirectionDeg: number;
  humidity: number;
  weatherCode: number;
}

interface SliceContext {
  stateCode?: string;
  timestamp?: string;
  lon?: number;
}

interface ScaleSpec {
  id: MetricLayer;
  label: string;
  unitLabel: (unit: TempUnit) => string;
  stops: RawStop[];
  formatMapValue: (val: number | null, unit: TempUnit) => string;
  formatStopLabel: (val: number, unit: TempUnit, suffix: string) => string;
  extract: (slice: ResolvedStateSlice, current: StateCurrentMetrics) => number | null;
}

const TEMP_STOPS: RawStop[] = [
  [0, [30, 58, 138]],
  [20, [37, 99, 235]],
  [35, [56, 189, 248]],
  [50, [45, 212, 191]],
  [65, [163, 230, 53]],
  [78, [250, 204, 21]],
  [90, [249, 115, 22]],
  [105, [220, 38, 38]],
];

const TEMP_ANOMALY_STOPS: RawStop[] = [
  [-30, [30, 64, 175]],
  [-18, [59, 130, 246]],
  [-8, [147, 197, 253]],
  [0, [226, 232, 240]],
  [8, [252, 165, 165]],
  [18, [239, 68, 68]],
  [30, [153, 27, 27]],
];

const PRECIP_PALETTE: Rgb[] = [
  [226, 232, 240],
  [125, 211, 252],
  [56, 189, 248],
  [37, 99, 235],
  [109, 40, 217],
];

const withPrecipPalette = (values: number[]): RawStop[] =>
  values.map((v, i) => [v, PRECIP_PALETTE[i]!]);

const PRECIP_RATE_STOPS = withPrecipPalette([0, 0.5, 2, 5, 10]);
const PRECIP_TOTAL_STOPS = withPrecipPalette([0, 2.5, 10, 25, 50]);
const PRECIP_CHANCE_STOPS = withPrecipPalette([0, 20, 50, 75, 100]);

const WIND_STOPS: RawStop[] = [
  [0, [226, 232, 240]],
  [8, [94, 234, 212]],
  [16, [56, 189, 248]],
  [25, [245, 158, 11]],
  [38, [225, 29, 72]],
];
const HUMIDITY_STOPS: RawStop[] = [
  [15, [253, 230, 138]],
  [40, [167, 243, 208]],
  [65, [56, 189, 248]],
  [90, [59, 130, 246]],
];
const UV_STOPS: RawStop[] = [
  [0, [134, 239, 172]],
  [3, [253, 224, 71]],
  [6, [251, 146, 60]],
  [8, [239, 68, 68]],
  [11, [147, 51, 234]],
];
const AQI_STOPS: RawStop[] = [
  [0, [52, 211, 153]],
  [50, [163, 230, 53]],
  [100, [251, 191, 36]],
  [150, [249, 115, 22]],
  [200, [220, 38, 38]],
];

const fmtNull = (val: number | null, fn: (n: number) => string): string =>
  val === null || !Number.isFinite(val) ? '—' : fn(val);

const fmtPrecipMm = (v: number | null, u: TempUnit): string =>
  fmtNull(v, (n) => formatPrecipDisplay(n, u));

const PRECIP_SCALES: Record<PrecipView, ScaleSpec> = {
  rate: {
    id: 'precipitation',
    label: 'Precipitation',
    unitLabel: (u) => (u === 'C' ? 'mm/h' : 'in/h'),
    stops: PRECIP_RATE_STOPS,
    formatMapValue: fmtPrecipMm,
    formatStopLabel: (v, u, s) =>
      v <= 0 ? '0' : u === 'C' ? `${v}${s}` : `${(v / 25.4).toFixed(2).replace(/0$/, '')}${s}`,
    extract: (s) => s.precipitationMm,
  },
  total: {
    id: 'precipitation',
    label: 'Precipitation',
    unitLabel: (u) => (u === 'C' ? 'mm' : 'in'),
    stops: PRECIP_TOTAL_STOPS,
    formatMapValue: fmtPrecipMm,
    formatStopLabel: (v, u, s) =>
      v <= 0 ? '0' : u === 'C' ? `${v}${s}` : `${(v / 25.4).toFixed(1).replace(/\.0$/, '')}${s}`,
    extract: (s) => s.precipitationTotalMm,
  },
  chance: {
    id: 'precipitation',
    label: 'Precip Chance',
    unitLabel: () => '%',
    stops: PRECIP_CHANCE_STOPS,
    formatMapValue: (v) => formatPrecipProb(v) ?? '—',
    formatStopLabel: (v) => `${Math.round(v)}%`,
    extract: (s, c) => s.precipitationProb ?? c.precipitationProbMax ?? null,
  },
};

const TEMP_SCALE_BASE = {
  unitLabel: (u: TempUnit) => `°${u}`,
  stops: TEMP_STOPS,
  formatMapValue: (v: number | null, u: TempUnit) => fmtNull(v, (n) => formatTemp(n, u)),
  formatStopLabel: (v: number, u: TempUnit, s: string) => `${convertTemp(v, u)}°${s}`,
};

const METRIC_SCALES: Record<MetricLayer, ScaleSpec> = {
  temperature: {
    ...TEMP_SCALE_BASE,
    id: 'temperature',
    label: 'Temperature',
    extract: (s) => s.temperatureF,
  },
  apparentTemperature: {
    ...TEMP_SCALE_BASE,
    id: 'apparentTemperature',
    label: 'Feels Like',
    extract: (s) => s.apparentTemperatureF,
  },
  temperatureAnomaly: {
    id: 'temperatureAnomaly',
    label: 'Temp vs Normal',
    unitLabel: (u) => `Δ°${u}`,
    stops: TEMP_ANOMALY_STOPS,
    formatMapValue: (v, u) => fmtNull(v, (n) => formatTempDelta(n, u)),
    formatStopLabel: (v, u, s) => `${formatTempDelta(v, u)}${s}`,
    extract: (s) => s.tempAnomalyF,
  },
  precipitation: PRECIP_SCALES.rate,
  windSpeed: {
    id: 'windSpeed',
    label: 'Wind Speed',
    unitLabel: (u) => (u === 'C' ? 'km/h' : 'mph'),
    stops: WIND_STOPS,
    formatMapValue: (v, u) => fmtNull(v, (n) => `${convertWind(n, u)}`),
    formatStopLabel: (v, u, s) => `${convertWind(v, u)}${s}`,
    extract: (s) => s.windSpeedMph,
  },
  humidity: {
    id: 'humidity',
    label: 'Relative Humidity',
    unitLabel: () => '%',
    stops: HUMIDITY_STOPS,
    formatMapValue: (v) => formatPrecipProb(v) ?? '—',
    formatStopLabel: (v, _u, s) => `${Math.round(v)}%${s}`,
    extract: (s) => s.humidity,
  },
  aqi: {
    id: 'aqi',
    label: 'US Air Quality (AQI)',
    unitLabel: () => 'US AQI',
    stops: AQI_STOPS,
    formatMapValue: (v) => fmtNull(v, (n) => `${Math.round(n)}`),
    formatStopLabel: (v, _u, s) => `${v}${s}`,
    extract: (_s, c) => c.usAqi,
  },
  uvIndex: {
    id: 'uvIndex',
    label: 'UV Index',
    unitLabel: () => 'UV',
    stops: UV_STOPS,
    formatMapValue: (v) => fmtNull(v, formatUv),
    formatStopLabel: (v, _u, s) => `${v}${s}`,
    extract: (_s, c) => c.uvIndex,
  },
};

export const METRIC_LIST: ReadonlyArray<{ id: MetricLayer; label: string }> = Object.values(
  METRIC_SCALES,
).map(({ id, label }) => ({ id, label }));

export const COLORMAPS: ColormapOption[] = [
  { id: 'default', label: 'Classic', description: 'Metric-tailored scale' },
  {
    id: 'viridis',
    label: 'Viridis',
    description: 'Perceptual • Colorblind-safe',
    palette: [
      [68, 1, 84],
      [72, 40, 120],
      [62, 74, 137],
      [49, 104, 142],
      [38, 130, 142],
      [53, 183, 121],
      [144, 215, 67],
      [253, 231, 37],
    ],
  },
  {
    id: 'plasma',
    label: 'Plasma',
    description: 'High-contrast sequential',
    palette: [
      [13, 8, 135],
      [84, 2, 163],
      [139, 10, 165],
      [185, 50, 137],
      [219, 92, 104],
      [244, 136, 73],
      [254, 188, 43],
      [240, 249, 33],
    ],
  },
  {
    id: 'inferno',
    label: 'Inferno',
    description: 'Dark-to-warm luminance',
    palette: [
      [12, 8, 38],
      [66, 10, 104],
      [128, 31, 108],
      [187, 55, 84],
      [233, 98, 44],
      [251, 155, 6],
      [247, 211, 64],
      [252, 255, 164],
    ],
  },
  {
    id: 'cividis',
    label: 'Cividis',
    description: 'Deuteranopia-safe scale',
    palette: [
      [0, 32, 76],
      [42, 63, 108],
      [87, 92, 109],
      [124, 123, 120],
      [166, 156, 117],
      [211, 192, 103],
      [253, 231, 55],
    ],
  },
  {
    id: 'coolwarm',
    label: 'Cool–Warm',
    description: 'Diverging blue-to-red',
    palette: [
      [59, 76, 192],
      [98, 130, 234],
      [141, 176, 254],
      [221, 221, 221],
      [244, 154, 123],
      [221, 95, 75],
      [180, 4, 38],
    ],
  },
  {
    id: 'turbo',
    label: 'Turbo',
    description: 'Vivid full spectrum',
    palette: [
      [48, 18, 59],
      [65, 69, 171],
      [40, 188, 235],
      [72, 240, 127],
      [164, 252, 60],
      [250, 186, 57],
      [234, 79, 13],
      [122, 4, 3],
    ],
  },
];

export const COLORMAP_BY_ID: Record<ColormapId, ColormapOption> = toNullProto(
  Object.fromEntries(COLORMAPS.map((c) => [c.id, c])) as Record<ColormapId, ColormapOption>,
);

export function getNextColormapId(current: ColormapId): ColormapId {
  const idx = COLORMAPS.findIndex((c) => c.id === current);
  return COLORMAPS[(idx + 1) % COLORMAPS.length]?.id ?? 'default';
}

function inferTimelineStrideHours(timeline: ReadonlyArray<{ time: string }>): number {
  if (timeline.length < 2) return 1;
  const t0 = parseIsoMs(timeline[0]?.time);
  const t1 = parseIsoMs(timeline[1]?.time);
  if (t0 === null || t1 === null || t1 <= t0) return 1;
  return clamp(Math.round((t1 - t0) / 3_600_000), 1, 6);
}

function estimateTimelinePrecipTotalMm(
  snap: Pick<StateWeatherSnapshot, 'current' | 'timeline'>,
): number {
  const tl = snap.timeline;
  if (!tl.length) return Math.max(0, snap.current.precipitationMm);
  const strideHours = inferTimelineStrideHours(tl);
  const sum = tl.reduce((acc, pt) => acc + Math.max(0, pt.precipitationMm) * strideHours, 0);
  return Number(sum.toFixed(2));
}

export function resolveStateSlice(
  snap: Pick<StateWeatherSnapshot, 'current' | 'timeline'> & {
    code?: string;
    lon?: number;
  },
  timelineIndex: number,
  useTimeline: boolean,
  context?: SliceContext,
): ResolvedStateSlice {
  const t = useTimeline ? snap.timeline[timelineIndex] : undefined;
  const temperatureF = t?.temperatureF ?? snap.current.temperatureF;
  const precipitationProb = useTimeline
    ? t?.precipitationProb !== undefined
      ? t.precipitationProb
      : timelineIndex === 0
        ? snap.current.precipitationProb
        : null
    : snap.current.precipitationProb;
  const precipitationTotalMm =
    snap.current.precipitationTotalMm !== undefined
      ? Math.max(0, snap.current.precipitationTotalMm)
      : estimateTimelinePrecipTotalMm(snap);
  const refCode = context?.stateCode ?? snap.code;
  const refTimestamp = (useTimeline ? t?.time : undefined) ?? context?.timestamp;
  const refLon = context?.lon ?? snap.lon;
  const tempAnomalyF =
    refCode && refTimestamp
      ? computeTempAnomalyF(temperatureF, refCode, refTimestamp, refLon)
      : null;

  return {
    temperatureF,
    apparentTemperatureF: t?.apparentTemperatureF ?? snap.current.apparentTemperatureF,
    tempAnomalyF,
    precipitationMm: t?.precipitationMm ?? snap.current.precipitationMm,
    precipitationProb,
    precipitationTotalMm,
    windSpeedMph: t?.windSpeedMph ?? snap.current.windSpeedMph,
    windDirectionDeg: t?.windDirectionDeg ?? snap.current.windDirectionDeg,
    humidity: t?.humidity ?? snap.current.humidity,
    weatherCode: t?.weatherCode ?? snap.current.weatherCode,
  };
}

function getScaleSpec(metric: MetricLayer, precipView: PrecipView = 'rate'): ScaleSpec {
  return metric === 'precipitation' ? PRECIP_SCALES[precipView] : METRIC_SCALES[metric];
}

export function extractMetricValue(
  metric: MetricLayer,
  slice: ResolvedStateSlice,
  current: StateCurrentMetrics,
  precipView: PrecipView = 'rate',
): number | null {
  return getScaleSpec(metric, precipView).extract(slice, current);
}

export function formatMetricMapValue(
  metric: MetricLayer,
  val: number | null,
  unit: TempUnit,
  precipView: PrecipView = 'rate',
): string {
  return getScaleSpec(metric, precipView).formatMapValue(val, unit);
}

export function getMetricUnitLabel(
  metric: MetricLayer,
  unit: TempUnit,
  precipView: PrecipView = 'rate',
): string {
  return getScaleSpec(metric, precipView).unitLabel(unit);
}

export function getMetricDisplayLabel(
  metric: MetricLayer,
  precipView: PrecipView = 'rate',
  mode: WeatherMode = 'live',
): string {
  if (metric === 'precipitation' && precipView === 'total') {
    return mode === 'historical' ? 'Window Precip' : 'Today Precip';
  }
  return getScaleSpec(metric, precipView).label;
}

function samplePalette<T>(
  items: readonly T[],
  normalizedPos: number,
): { a: T; b: T; frac: number } {
  const t = clamp(normalizedPos, 0, 1);
  const scaled = t * (items.length - 1);
  const lo = Math.floor(scaled);
  const hi = Math.min(items.length - 1, Math.ceil(scaled));
  return { a: items[lo]!, b: items[hi]!, frac: scaled - lo };
}

function lerpRgb(a: Rgb, b: Rgb, t: number): Rgb {
  return [
    Math.round(a[0] + (b[0] - a[0]) * t),
    Math.round(a[1] + (b[1] - a[1]) * t),
    Math.round(a[2] + (b[2] - a[2]) * t),
  ];
}

export function resolveMetricStops(
  metric: MetricLayer,
  colormap: ColormapId = 'default',
  reverse = false,
  unit: TempUnit = 'F',
  precipView: PrecipView = 'rate',
): ColorStop[] {
  const spec = getScaleSpec(metric, precipView);
  const baseStops: ColorStop[] = spec.stops.map(([value, rgb], idx) => ({
    value,
    rgb,
    label: spec.formatStopLabel(value, unit, idx === spec.stops.length - 1 ? '+' : ''),
  }));
  const option = COLORMAP_BY_ID[colormap] ?? COLORMAPS[0]!;

  if (!option.palette) {
    if (!reverse) return baseStops;
    return baseStops.map((stop, idx) => ({
      ...stop,
      rgb: baseStops[baseStops.length - 1 - idx]!.rgb,
    }));
  }

  const palette = reverse ? [...option.palette].reverse() : option.palette;
  const count = Math.max(baseStops.length, palette.length);
  const midIdx = Math.floor(count / 2);
  const baseMidLabel = baseStops[Math.floor(baseStops.length / 2)]?.label ?? '';

  return Array.from({ length: count }, (_, idx) => {
    const u = count === 1 ? 0 : idx / (count - 1);
    const label =
      idx === 0
        ? baseStops[0]!.label
        : idx === midIdx
          ? baseMidLabel
          : idx === count - 1
            ? baseStops[baseStops.length - 1]!.label
            : '';
    const stopSample = samplePalette(baseStops, u);
    const rgbSample = samplePalette(palette, u);
    return {
      value: stopSample.a.value + (stopSample.b.value - stopSample.a.value) * stopSample.frac,
      rgb: lerpRgb(rgbSample.a, rgbSample.b, rgbSample.frac),
      label,
    };
  });
}

export function stopsToCssGradient(stops: ColorStop[]): string {
  return `linear-gradient(to right, ${stops
    .map((s) => `rgb(${s.rgb[0]}, ${s.rgb[1]}, ${s.rgb[2]})`)
    .join(', ')})`;
}

export function interpolateColor(
  value: number | null,
  stops: ColorStop[],
  isDark: boolean,
  calmZero = false,
): string {
  const neutral = isDark ? 'rgb(30, 41, 59)' : 'rgb(226, 232, 240)';
  if (stops.length === 0 || value === null || !Number.isFinite(value)) return neutral;

  if (value <= (stops[0]?.value ?? 0)) {
    if (calmZero) {
      return isDark ? 'rgb(24, 34, 52)' : 'rgb(235, 240, 247)';
    }
    const [r, g, b] = stops[0]!.rgb;
    return `rgb(${r}, ${g}, ${b})`;
  }

  const last = stops[stops.length - 1]!;
  if (value >= last.value) {
    const [r, g, b] = last.rgb;
    return `rgb(${r}, ${g}, ${b})`;
  }

  for (let i = 0; i < stops.length - 1; i++) {
    const a = stops[i]!;
    const b = stops[i + 1]!;
    if (value >= a.value && value <= b.value) {
      const [r, g, bl] = lerpRgb(a.rgb, b.rgb, (value - a.value) / (b.value - a.value || 1));
      return `rgb(${r}, ${g}, ${bl})`;
    }
  }

  return neutral;
}

export function isColorLight(rgbStr: string): boolean {
  const m = rgbStr.match(/\d+/g);
  if (!m || m.length < 3) return true;
  const lum = (0.299 * Number(m[0]) + 0.587 * Number(m[1]) + 0.114 * Number(m[2])) / 255;
  return lum > 0.57;
}

export function tempAnomalyBadgeClass(anomalyF: number): string {
  if (anomalyF >= 3) return 'bg-rose-500/12 text-rose-700 dark:bg-rose-400/15 dark:text-rose-300';
  if (anomalyF <= -3) return 'bg-sky-500/12 text-sky-700 dark:bg-sky-400/15 dark:text-sky-300';
  return 'bg-slate-500/12 text-slate-600 dark:bg-slate-400/15 dark:text-slate-300';
}
