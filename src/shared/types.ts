export type WeatherMode = 'historical' | 'live';

export type MetricLayer =
  | 'temperature'
  | 'apparentTemperature'
  | 'temperatureAnomaly'
  | 'precipitation'
  | 'windSpeed'
  | 'humidity'
  | 'uvIndex'
  | 'aqi';

export type PrecipView = 'rate' | 'total' | 'chance';

export type TempUnit = 'F' | 'C';

export type ThemeMode = 'light' | 'dark';

export type TimeZoneMode = 'local' | 'utc';

export type ColormapId =
  | 'default'
  | 'viridis'
  | 'plasma'
  | 'inferno'
  | 'cividis'
  | 'coolwarm'
  | 'turbo';

export type USRegion =
  | 'Northeast'
  | 'Southeast'
  | 'Midwest'
  | 'Southwest'
  | 'West'
  | 'Pacific';

export interface CityLocation {
  name: string;
  lat: number;
  lon: number;
}

export interface TopCityMeta extends CityLocation {
  rank: number;
  population: number;
}

export interface StateMeta {
  code: string;
  fips: string;
  name: string;
  region: USRegion;
  lat: number;
  lon: number;
  primaryCity: string;
  cities: CityLocation[];
  /** Optional SVG offset for dense Northeast labels (also renders leader line & pill) */
  labelOffset?: [number, number];
}

export interface StateCurrentMetrics {
  temperatureF: number;
  apparentTemperatureF: number;
  humidity: number;
  dewPointF: number;
  precipitationMm: number;
  precipitationProb: number | null;
  /** Daily (live) or multi-day window (historical) precipitation accumulation in mm */
  precipitationTotalMm?: number;
  /** Daily maximum precipitation probability (live mode) */
  precipitationProbMax?: number | null;
  windSpeedMph: number;
  windGustMph: number | null;
  windDirectionDeg: number;
  pressureHpa: number | null;
  cloudCoverPct: number | null;
  weatherCode: number;
  uvIndex: number | null;
  usAqi: number | null;
  tempHighF: number;
  tempLowF: number;
  sunrise?: string;
  sunset?: string;
}

export interface TimelinePoint {
  time: string;
  temperatureF: number;
  apparentTemperatureF: number;
  precipitationMm: number;
  precipitationProb?: number | null;
  windSpeedMph: number;
  windDirectionDeg: number;
  humidity: number;
  weatherCode: number;
}

export interface HourlyPoint extends TimelinePoint {
  dewPointF: number;
  precipitationProb: number | null;
  pressureHpa: number | null;
  cloudCoverPct: number | null;
  windGustMph: number | null;
  uvIndex: number | null;
}

export interface DailyPoint {
  date: string;
  tempMaxF: number;
  tempMinF: number;
  precipitationSumMm: number;
  precipitationProbMax: number | null;
  windSpeedMaxMph: number;
  uvIndexMax: number | null;
  weatherCode: number;
  sunrise?: string;
  sunset?: string;
}

export interface StateWeatherSnapshot {
  code: string;
  name: string;
  city: string;
  lat: number;
  lon: number;
  timezone: string;
  current: StateCurrentMetrics;
  timeline: TimelinePoint[];
}

export interface ForecastDaySummary {
  /** Local calendar date in YYYY-MM-DD */
  date: string;
  tempMaxF: number;
  tempMinF: number;
  tempMeanF: number;
  apparentTempMaxF: number;
  apparentTempMinF: number;
  weatherCode: number;
  precipitationSumMm: number;
  precipitationProbMax: number | null;
  windSpeedMaxMph: number;
  windDirectionDominantDeg: number;
  humidityMean: number | null;
  uvIndexMax: number | null;
}

export interface StateForecastSnapshot {
  code: string;
  name: string;
  city: string;
  lat: number;
  lon: number;
  timezone: string;
  days: ForecastDaySummary[];
}

export interface StatesForecastResponse {
  source: 'open-meteo-forecast';
  cached: boolean;
  stale?: boolean;
  warnings?: DataWarning[];
  fetchedAt: string;
  /** Canonical sorted YYYY-MM-DD dates shared across fetched states */
  dates: string[];
  states: Record<string, StateForecastSnapshot>;
}

export type DataWarning =
  | 'stale-cache'
  | 'partial-data'
  | 'aq-unavailable'
  | 'alerts-unavailable'
  | 'radar-fallback';

interface WeatherResponseBase {
  mode: WeatherMode;
  cached: boolean;
  stale?: boolean;
  warnings?: DataWarning[];
  fetchedAt: string;
  startDate: string;
  endDate: string;
}

export interface WeatherDatasetResponse extends WeatherResponseBase {
  source: 'seed-archive' | 'open-meteo-archive' | 'open-meteo-forecast';
  presetId?: string;
  presetLabel?: string;
  timelineHours: string[];
  states: Record<string, StateWeatherSnapshot>;
}

export interface WeatherAlert {
  id: string;
  event: string;
  severity: 'Extreme' | 'Severe' | 'Moderate' | 'Minor' | 'Unknown';
  urgency: string;
  headline: string;
  description: string;
  instruction: string | null;
  effective: string;
  expires: string;
  areaDesc: string;
  states: string[];
}

export interface GeoJsonFeature {
  type: 'Feature';
  geometry: {
    type: string;
    coordinates?: unknown;
    geometries?: unknown;
  };
  properties: Record<string, string>;
}

export interface GeoJsonFeatureCollection {
  type: 'FeatureCollection';
  features: GeoJsonFeature[];
}

export interface AlertsResponse {
  fetchedAt: string;
  cached: boolean;
  totalActive: number;
  byState: Record<string, WeatherAlert[]>;
  featuresGeoJson: GeoJsonFeatureCollection;
}

export interface StateDetailResponse extends WeatherResponseBase {
  code: string;
  name: string;
  city: string;
  lat: number;
  lon: number;
  elevationM: number;
  timezone: string;
  current: StateCurrentMetrics;
  hourly: HourlyPoint[];
  daily: DailyPoint[];
  alerts: WeatherAlert[];
}

export interface CityWeatherSnapshot extends TopCityMeta {
  timezone: string;
  current: StateCurrentMetrics;
  timeline: TimelinePoint[];
}

export interface StateCitiesWeatherResponse extends WeatherResponseBase {
  code: string;
  name: string;
  timelineHours: string[];
  cities: CityWeatherSnapshot[];
}

export interface RadarFrame {
  id: string;
  timestamp: string;
  label: string;
  source: 'noaa-mrms' | 'iem-historical';
  hasAlaska: boolean;
  hasHawaii: boolean;
}

export interface RadarFramesResponse {
  mode: WeatherMode;
  source: 'noaa-mrms' | 'iem-historical';
  fallback?: boolean;
  warnings?: DataWarning[];
  frames: RadarFrame[];
}

export interface HistoricalPreset {
  id: string;
  label: string;
  subtitle: string;
  startDate: string;
  endDate: string;
  defaultFrameIndex?: number;
}
