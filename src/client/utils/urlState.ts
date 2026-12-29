import {
  DEFAULT_HISTORICAL_PRESET,
  PRESET_BY_ID,
  findHistoricalPresetByRange,
  isValidArchiveDate,
  validateArchiveDateRange,
} from '../../shared/presets';
import { STATE_BY_CODE, findStateCity } from '../../shared/states';
import type { MetricLayer, PrecipView, WeatherMode } from '../../shared/types';
import { METRIC_LIST } from './scales';

const VALID_METRICS = new Set<MetricLayer>(METRIC_LIST.map((m) => m.id));
const VALID_PRECIP_VIEWS = new Set<PrecipView>(['rate', 'total', 'chance']);
const MAX_TIMELINE_INDEX = 500;

export interface ParsedUrlState {
  mode?: WeatherMode;
  presetId?: string;
  startDate?: string;
  endDate?: string;
  selectedCode?: string;
  selectedCity?: string;
  detailedStateMode?: boolean;
  metric?: MetricLayer;
  precipView?: PrecipView;
  showRadar?: boolean;
  showWind?: boolean;
  showWeatherFx?: boolean;
  showAlertPolygons?: boolean;
  timelineIndex?: number;
}

export interface ShareableViewState {
  mode: WeatherMode;
  startDate: string;
  endDate: string;
  presetId?: string;
  selectedCode: string | null;
  selectedCity: string;
  detailedStateMode: boolean;
  metric: MetricLayer;
  precipView: PrecipView;
  showRadar: boolean;
  showWind: boolean;
  showWeatherFx: boolean;
  showAlertPolygons: boolean;
  timelineIndex: number;
  liveForecastActive: boolean;
}

function parseBoolParam(val: string | null): boolean | undefined {
  if (val === '1' || val === 'true') return true;
  if (val === '0' || val === 'false') return false;
  return undefined;
}

export function parseUrlState(search: string): ParsedUrlState {
  const params = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search);
  const out: ParsedUrlState = {};

  const rawMode = params.get('mode');
  if (rawMode === 'live' || rawMode === 'historical') {
    out.mode = rawMode;
  }

  const presetParam = params.get('preset');
  const startParam = params.get('start');
  const matchedInitPreset = presetParam ? PRESET_BY_ID[presetParam] : undefined;
  const hasValidHistoricalLink = Boolean(matchedInitPreset || isValidArchiveDate(startParam));
  if (!out.mode && hasValidHistoricalLink) {
    out.mode = 'historical';
  }

  if (out.mode === 'historical') {
    if (matchedInitPreset) {
      out.presetId = matchedInitPreset.id;
      out.startDate = matchedInitPreset.startDate;
      out.endDate = matchedInitPreset.endDate;
    } else {
      const endParam = params.get('end');
      if (isValidArchiveDate(startParam)) {
        const resolvedEnd = isValidArchiveDate(endParam) ? endParam : startParam;
        if (!validateArchiveDateRange(startParam, resolvedEnd)) {
          out.startDate = startParam;
          out.endDate = resolvedEnd;
        }
      }
    }
  }

  const rawState = params.get('state')?.trim().toUpperCase() ?? '';
  const stateMeta = rawState ? STATE_BY_CODE[rawState] : undefined;
  if (stateMeta) {
    out.selectedCode = stateMeta.code;
    const rawCity = params.get('city');
    if (rawCity) {
      const city = findStateCity(stateMeta.code, rawCity);
      if (city) out.selectedCity = city.name;
    }
    const detailParam = parseBoolParam(params.get('detail'));
    if (detailParam !== undefined) out.detailedStateMode = detailParam;
  }

  const rawMetric = params.get('metric') as MetricLayer | null;
  if (rawMetric && VALID_METRICS.has(rawMetric)) {
    out.metric = rawMetric;
    if (rawMetric === 'precipitation') {
      const rawPrecip = params.get('precip') as PrecipView | null;
      if (
        rawPrecip &&
        VALID_PRECIP_VIEWS.has(rawPrecip) &&
        !(out.mode === 'historical' && rawPrecip === 'chance')
      ) {
        out.precipView = rawPrecip;
      }
    }
  }

  const radar = parseBoolParam(params.get('radar'));
  if (radar !== undefined) out.showRadar = radar;

  const wind = parseBoolParam(params.get('wind'));
  if (wind !== undefined) out.showWind = wind;

  const fx = parseBoolParam(params.get('fx'));
  if (fx !== undefined) out.showWeatherFx = fx;

  const alerts = parseBoolParam(params.get('alerts'));
  if (alerts !== undefined) out.showAlertPolygons = alerts;

  const rawFrame = params.get('t');
  if (rawFrame !== null && /^\d+$/.test(rawFrame)) {
    const idx = Number(rawFrame);
    if (Number.isSafeInteger(idx) && idx >= 0 && idx <= MAX_TIMELINE_INDEX) {
      out.timelineIndex = idx;
    }
  }

  return out;
}

/** Serialize view state into a compact query string ("" for default Live view). */
export function serializeUrlState(state: ShareableViewState): string {
  const params = new URLSearchParams();
  const candidatePreset =
    state.mode === 'historical' && state.presetId ? PRESET_BY_ID[state.presetId] : undefined;
  const matchedPreset =
    state.mode === 'historical'
      ? candidatePreset &&
        candidatePreset.startDate === state.startDate &&
        candidatePreset.endDate === state.endDate
        ? candidatePreset
        : findHistoricalPresetByRange(state.startDate, state.endDate)
      : undefined;

  if (state.mode === 'historical') {
    params.set('mode', 'historical');
    if (matchedPreset) {
      if (matchedPreset.id !== DEFAULT_HISTORICAL_PRESET.id) {
        params.set('preset', matchedPreset.id);
      }
    } else {
      params.set('start', state.startDate);
      if (state.endDate !== state.startDate) {
        params.set('end', state.endDate);
      }
    }
  }

  const normalizedCode = state.selectedCode?.trim().toUpperCase();
  const meta = normalizedCode ? STATE_BY_CODE[normalizedCode] : undefined;
  if (meta) {
    params.set('state', meta.code);
    if (state.selectedCity) {
      const city = findStateCity(meta.code, state.selectedCity);
      if (city && city.name.toLowerCase() !== meta.primaryCity.toLowerCase()) {
        params.set('city', city.name);
      }
    }
    if (state.detailedStateMode) {
      params.set('detail', '1');
    }
  }

  if (state.metric !== 'temperature') {
    params.set('metric', state.metric);
    if (
      state.metric === 'precipitation' &&
      state.precipView !== 'rate' &&
      !(state.mode === 'historical' && state.precipView === 'chance')
    ) {
      params.set('precip', state.precipView);
    }
  }

  if (state.showRadar) params.set('radar', '1');
  if (state.showWind) params.set('wind', '1');

  const defaultFx = state.mode === 'live';
  if (state.showWeatherFx !== defaultFx) {
    params.set('fx', state.showWeatherFx ? '1' : '0');
  }

  if (state.mode === 'live' && !state.showAlertPolygons) {
    params.set('alerts', '0');
  }

  const shouldIncludeFrame =
    state.mode === 'live'
      ? state.liveForecastActive
      : matchedPreset?.defaultFrameIndex === undefined ||
        state.timelineIndex !== matchedPreset.defaultFrameIndex;
  if (shouldIncludeFrame && Number.isFinite(state.timelineIndex)) {
    params.set('t', String(Math.max(0, Math.round(state.timelineIndex))));
  }

  const query = params.toString();
  return query ? `?${query}` : '';
}
