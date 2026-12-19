import {
  type Dispatch,
  type SetStateAction,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { DEFAULT_HISTORICAL_PRESET, HISTORICAL_PRESETS } from '../shared/presets';
import { buildHistoricalRadarFrames } from '../shared/radar';
import { STATE_BY_CODE, US_STATES } from '../shared/states';
import type {
  AlertsResponse,
  ColormapId,
  HistoricalPreset,
  MetricLayer,
  PrecipView,
  RadarFrame,
  RadarFramesResponse,
  StateCitiesWeatherResponse,
  StateDetailResponse,
  StateWeatherSnapshot,
  StatesForecastResponse,
  TempUnit,
  ThemeMode,
  TimeZoneMode,
  WeatherAlert,
  WeatherDatasetResponse,
  WeatherMode,
} from '../shared/types';
import { clamp, isStaleResponse, parseIsoMs } from '../shared/units';
import { classifyStatesPhenomena, hasActiveMapFx } from '../shared/weatherPhenomena';
import {
  ALERTS_CLIENT_TTL_MS,
  ApiRequestError,
  LIVE_CLIENT_TTL_MS,
  MAX_STALE_AUTO_RETRIES,
  RADAR_FRAMES_CLIENT_TTL_MS,
  fetchCachedApiJson,
  getStaleRetryDelayMs,
  isAbortError,
  useWeatherEndpoint,
} from './utils/apiClient';
import {
  DEFAULT_EXPORT_FILTER,
  type ExportFilterConfig,
  type ExportFormat,
  type ExportScope,
  type TempFilterSource,
  convertExportFilterUnit,
  evaluateSnapshotTempConditions,
  resolveActiveTimestamp,
  resolveFilteredMapView,
  resolveForecastExportDetails,
} from './utils/exporters';
import { createTempCondition, parseTempThreshold } from './utils/tempConditions';
import type { ForecastDayOffset } from './utils/forecastSearch';
import { isEditableTarget } from './utils/mapViewport';
import { COLORMAP_BY_ID, getNextColormapId } from './utils/scales';
import { findNearestTimelineIndex } from './utils/time';
import { type ParsedUrlState, parseUrlState, serializeUrlState } from './utils/urlState';
import { AboutModal } from './components/AboutModal';
import { BroadcastDock } from './components/BroadcastDock';
import { CircularProgress } from './components/CircularProgress';
import { DopplerRadarOverlay } from './components/DopplerRadarOverlay';
import { ExportModal } from './components/ExportModal';
import { ExtremesBar } from './components/ExtremesBar';
import { MapCanvas } from './components/MapCanvas';
import { MapTempConditionsBar } from './components/MapTempConditionsBar';
import { MetricToolbar } from './components/MetricToolbar';
import { PrintSheet } from './components/PrintSheet';
import { StateDrawer } from './components/StateDrawer';
import { TempConditionsModal } from './components/TempConditionsModal';
import { TopBar } from './components/TopBar';
import { WeatherEffectsOverlay } from './components/WeatherEffectsOverlay';
import { WindOverlay } from './components/WindOverlay';

const serializeBool = (v: boolean) => (v ? '1' : '0');

function useStoredState<T>(
  key: string,
  parse: (saved: string | null) => T,
  serialize: (val: T) => string = String,
): [T, Dispatch<SetStateAction<T>>] {
  const [value, setValue] = useState<T>(() => {
    try {
      return parse(typeof window !== 'undefined' ? window.localStorage.getItem(key) : null);
    } catch {
      return parse(null);
    }
  });

  useEffect(() => {
    try {
      window.localStorage.setItem(key, serialize(value));
    } catch {
      // Ignore storage failures in restricted browsing contexts
    }
  }, [key, value, serialize]);

  return [value, setValue];
}

const EMPTY_STATES: Record<string, StateWeatherSnapshot> = {};
const EMPTY_ALERTS: WeatherAlert[] = [];

const LIVE_BACKGROUND_REFRESH_MS = 15 * 60_000;
const MIN_VISIBILITY_RETRY_GAP_MS = 10_000;
const COLD_RETRY_DELAY_MS = 1_500;
const MAX_COLD_RETRY_AFTER_MS = 5_000;

export function getColdLoadRetryDelayMs(err: unknown): number | null {
  if (isAbortError(err)) return null;
  if (err instanceof ApiRequestError) {
    if (err.status >= 400 && err.status < 500) return null;
    if (err.status === 503 && (err.retryAfterMs ?? 0) > MAX_COLD_RETRY_AFTER_MS) return null;
    if (err.retryAfterMs !== undefined) return Math.min(MAX_COLD_RETRY_AFTER_MS, err.retryAfterMs);
  }
  return COLD_RETRY_DELAY_MS;
}

function waitWithAbort(ms: number, signal: AbortSignal): Promise<boolean> {
  if (signal.aborted) return Promise.resolve(false);
  return new Promise((resolve) => {
    const id = window.setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve(true);
    }, ms);
    const onAbort = () => {
      window.clearTimeout(id);
      resolve(false);
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

export function shouldApplySilentRefresh(
  prev: WeatherDatasetResponse | null,
  next: WeatherDatasetResponse,
): boolean {
  return !isStaleResponse(next) || !isStaleResponse(prev) || next.fetchedAt !== prev?.fetchedAt;
}

export function App() {
  const [initialUrl] = useState<ParsedUrlState>(() =>
    typeof window !== 'undefined' ? parseUrlState(window.location.search) : {},
  );
  const initMode: WeatherMode = initialUrl.mode ?? 'live';
  const initPresetId =
    initMode === 'historical'
      ? (initialUrl.presetId ?? (initialUrl.startDate ? undefined : DEFAULT_HISTORICAL_PRESET.id))
      : DEFAULT_HISTORICAL_PRESET.id;

  const [theme, setTheme] = useStoredState<ThemeMode>('ws-theme', (saved) => {
    if (saved === 'dark' || saved === 'light') return saved;
    return typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-color-scheme: dark)').matches
      ? 'dark'
      : 'light';
  });
  const [colormap, setColormap] = useStoredState<ColormapId>('ws-colormap', (saved) =>
    saved && COLORMAP_BY_ID[saved as ColormapId] ? (saved as ColormapId) : 'default',
  );
  const [reverseColormap, setReverseColormap] = useStoredState<boolean>(
    'ws-colormap-reverse',
    (saved) => saved === '1',
    serializeBool,
  );
  const [timeZoneMode, setTimeZoneMode] = useStoredState<TimeZoneMode>('ws-timezone', (saved) =>
    saved === 'utc' || saved === 'local' ? saved : 'local',
  );

  const [mode, setMode] = useState<WeatherMode>(initMode);
  const [showWeatherFx, setShowWeatherFx] = useState(
    () => initialUrl.showWeatherFx ?? initMode === 'live',
  );
  const [dockExpanded, setDockExpanded] = useState(
    () =>
      initMode === 'historical' || (initMode === 'live' && initialUrl.timelineIndex !== undefined),
  );
  const [unit, setUnit] = useStoredState<TempUnit>('ws-unit', (saved) =>
    saved === 'C' || saved === 'F' ? saved : 'F',
  );
  const [metric, setMetric] = useState<MetricLayer>(() => initialUrl.metric ?? 'temperature');
  const [precipView, setPrecipView] = useState<PrecipView>(() => initialUrl.precipView ?? 'rate');

  const [startDate, setStartDate] = useState(
    () => initialUrl.startDate ?? DEFAULT_HISTORICAL_PRESET.startDate,
  );
  const [endDate, setEndDate] = useState(
    () => initialUrl.endDate ?? DEFAULT_HISTORICAL_PRESET.endDate,
  );
  const [activePresetId, setActivePresetId] = useState<string | undefined>(initPresetId);

  const [dataset, setDataset] = useState<WeatherDatasetResponse | null>(null);
  const [alertsData, setAlertsData] = useState<AlertsResponse | null>(null);
  const [alertsUnavailable, setAlertsUnavailable] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [selectedCode, setSelectedCode] = useState<string | null>(
    () => initialUrl.selectedCode ?? null,
  );
  const [selectedCity, setSelectedCity] = useState(
    () =>
      initialUrl.selectedCity ??
      (initialUrl.selectedCode ? (STATE_BY_CODE[initialUrl.selectedCode]?.primaryCity ?? '') : ''),
  );
  const [detailedStateMode, setDetailedStateMode] = useState(
    () => initialUrl.detailedStateMode ?? false,
  );
  const [focusedAlertId, setFocusedAlertId] = useState<string | null>(null);
  const [refreshTick, setRefreshTick] = useState(0);
  const [staleRetryAttempt, setStaleRetryAttempt] = useState(0);
  const [tabVisible, setTabVisible] = useState(() =>
    typeof document === 'undefined' ? true : !document.hidden,
  );

  const [timelineIndex, setTimelineIndex] = useState(() => initialUrl.timelineIndex ?? 0);
  const [liveForecastActive, setLiveForecastActive] = useState(
    () => initMode === 'live' && initialUrl.timelineIndex !== undefined,
  );
  const [isTimelinePlaying, setIsTimelinePlaying] = useState(false);
  const [timelineSpeed, setTimelineSpeed] = useState(1);

  const [showRadar, setShowRadar] = useState(() => initialUrl.showRadar ?? false);
  const [radarFrames, setRadarFrames] = useState<RadarFrame[]>([]);
  const [radarFrameIndex, setRadarFrameIndex] = useState(0);
  const [isRadarPlaying, setIsRadarPlaying] = useState(true);
  const [radarOpacity, setRadarOpacity] = useState(0.75);
  const [radarFramesLoading, setRadarFramesLoading] = useState(false);
  const [radarImageLoading, setRadarImageLoading] = useState(false);
  const [radarFallback, setRadarFallback] = useState(false);
  const [radarUnavailable, setRadarUnavailable] = useState(false);
  const [radarRetryTick, setRadarRetryTick] = useState(0);

  const [showWind, setShowWind] = useState(() => initialUrl.showWind ?? false);
  const [fxShowcase, setFxShowcase] = useState(false);
  const [mapZoom, setMapZoom] = useState(1);
  const [showAlertPolygons, setShowAlertPolygons] = useState(
    () => initialUrl.showAlertPolygons ?? true,
  );
  const [exportOpen, setExportOpen] = useState(false);
  const [exportScope, setExportScope] = useState<ExportScope>('national');
  const [exportFormat, setExportFormat] = useState<ExportFormat>('pdf');
  const [exportFilter, setExportFilter] = useState<ExportFilterConfig>(DEFAULT_EXPORT_FILTER);
  const [tempMapFilterEnabled, setTempMapFilterEnabled] = useState(false);
  const [tempConditionsOpen, setTempConditionsOpen] = useState(false);
  const [aboutOpen, setAboutOpen] = useState(false);
  const [aboutPrimaryCitiesOpen, setAboutPrimaryCitiesOpen] = useState(false);
  const [forecastRefreshTick, setForecastRefreshTick] = useState(0);
  const mapContainerRef = useRef<HTMLDivElement | null>(null);
  const datasetAbortRef = useRef<AbortController | null>(null);
  const datasetRef = useRef<WeatherDatasetResponse | null>(null);
  datasetRef.current = dataset;
  const isLoadingRef = useRef(isLoading);
  isLoadingRef.current = isLoading;
  const liveForecastActiveRef = useRef(liveForecastActive);
  liveForecastActiveRef.current = liveForecastActive;
  const stateDetailRef = useRef<StateDetailResponse | null>(null);
  const lastAutoAttemptMsRef = useRef(0);
  const resumeRefreshNeededRef = useRef(false);
  const pendingUrlTimelineRef = useRef<number | null>(initialUrl.timelineIndex ?? null);
  const initialLoadOptsRef = useRef({
    targetMode: initMode,
    start: initialUrl.startDate ?? DEFAULT_HISTORICAL_PRESET.startDate,
    end: initialUrl.endDate ?? DEFAULT_HISTORICAL_PRESET.endDate,
    presetId: initPresetId,
    defaultFrame: initPresetId
      ? HISTORICAL_PRESETS.find((p) => p.id === initPresetId)?.defaultFrameIndex
      : undefined,
  });

  const selectedMeta = selectedCode ? (STATE_BY_CODE[selectedCode] ?? null) : null;

  useEffect(() => {
    document.documentElement.classList.toggle('dark', theme === 'dark');
  }, [theme]);

  useEffect(() => {
    if (exportOpen || tempConditionsOpen || aboutOpen) return;
    const handleGlobalShortcuts = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || e.repeat || isEditableTarget(e.target)) return;
      const key = e.key.toLowerCase();
      if (key === 'c') {
        e.preventDefault();
        if (e.shiftKey) setReverseColormap((r) => !r);
        else setColormap((c) => getNextColormapId(c));
      } else if (key === 'p' && !e.shiftKey) {
        e.preventDefault();
        setMetric((m) => (m === 'precipitation' ? 'temperature' : 'precipitation'));
      } else if (key === 'd' && !e.shiftKey) {
        e.preventDefault();
        setDetailedStateMode((v) => !v);
      } else if (key === 'a' && !e.shiftKey) {
        e.preventDefault();
        setShowWeatherFx((v) => !v);
      }
    };
    window.addEventListener('keydown', handleGlobalShortcuts);
    return () => window.removeEventListener('keydown', handleGlobalShortcuts);
  }, [exportOpen, tempConditionsOpen, aboutOpen, setColormap, setReverseColormap]);

  const forecastUrl =
    tempConditionsOpen ||
    tempMapFilterEnabled ||
    (exportOpen && exportScope === 'custom' && exportFilter.mode === 'temperature')
      ? '/api/forecast/states'
      : null;
  const {
    data: forecastData,
    loading: forecastLoading,
    error: forecastError,
  } = useWeatherEndpoint<StatesForecastResponse>(forecastUrl, {
    ttlMs: LIVE_CLIENT_TTL_MS,
    refreshTick: forecastRefreshTick,
    fallbackError: 'Unable to load 50-state forecast',
    keepPrevious: () => true,
    clearOnNull: false,
  });

  const loadDataset = useCallback(
    async (opts: {
      targetMode: WeatherMode;
      start?: string;
      end?: string;
      presetId?: string;
      refresh?: boolean;
      defaultFrame?: number;
      silent?: boolean;
    }) => {
      if (opts.silent && isLoadingRef.current) return;
      datasetAbortRef.current?.abort();
      const controller = new AbortController();
      datasetAbortRef.current = controller;

      if (!opts.silent) {
        setIsLoading(true);
        setErrorMsg(null);
        setIsTimelinePlaying(false);
      }
      try {
        const params = new URLSearchParams({ mode: opts.targetMode });
        if (opts.targetMode === 'historical') {
          if (opts.presetId) params.set('preset', opts.presetId);
          if (opts.start) params.set('startDate', opts.start);
          if (opts.end) params.set('endDate', opts.end);
        }
        const ttlMs = opts.targetMode === 'live' ? LIVE_CLIENT_TTL_MS : null;
        const alertsPromise =
          opts.targetMode === 'live'
            ? fetchCachedApiJson<AlertsResponse>('/api/alerts', {
                signal: controller.signal,
                ttlMs: ALERTS_CLIENT_TTL_MS,
                forceRefresh: opts.refresh,
              })
                .then((res) => {
                  if (controller.signal.aborted) return;
                  setAlertsData(res);
                  setAlertsUnavailable(false);
                })
                .catch((err) => {
                  if (isAbortError(err) || controller.signal.aborted) return;
                  setAlertsData(null);
                  setAlertsUnavailable(true);
                })
            : null;

        const datasetUrl = `/api/states?${params.toString()}`;
        let json: WeatherDatasetResponse;
        try {
          json = await fetchCachedApiJson<WeatherDatasetResponse>(datasetUrl, {
            signal: controller.signal,
            ttlMs,
            forceRefresh: opts.refresh,
          });
        } catch (err) {
          const retryDelayMs =
            opts.targetMode === 'live' && !opts.silent && !opts.refresh && !datasetRef.current
              ? getColdLoadRetryDelayMs(err)
              : null;
          if (retryDelayMs === null || !(await waitWithAbort(retryDelayMs, controller.signal))) {
            throw err;
          }
          json = await fetchCachedApiJson<WeatherDatasetResponse>(datasetUrl, {
            signal: controller.signal,
            ttlMs,
          });
        }
        if (controller.signal.aborted) return;

        const prevDataset = datasetRef.current;
        const nextIsStale = isStaleResponse(json);
        const shouldApplyDataset = !opts.silent || shouldApplySilentRefresh(prevDataset, json);
        setErrorMsg(null);
        if (shouldApplyDataset) {
          setDataset(json);
        }

        const pendingTimeline = pendingUrlTimelineRef.current;
        pendingUrlTimelineRef.current = null;

        if (!shouldApplyDataset) {
          await alertsPromise;
        } else if (pendingTimeline !== null) {
          const clampedIdx = clamp(pendingTimeline, 0, Math.max(0, json.timelineHours.length - 1));
          setTimelineIndex(clampedIdx);
          if (opts.targetMode === 'live') {
            setLiveForecastActive(true);
            await alertsPromise;
          } else {
            setLiveForecastActive(false);
          }
        } else if (opts.targetMode === 'historical') {
          const fallbackIdx =
            opts.defaultFrame ??
            Math.min(Math.floor(json.timelineHours.length / 2), json.timelineHours.length - 1);
          setLiveForecastActive(false);
          setTimelineIndex(Math.max(0, fallbackIdx));
        } else if (opts.silent && liveForecastActiveRef.current) {
          setTimelineIndex((idx) => clamp(idx, 0, Math.max(0, json.timelineHours.length - 1)));
          await alertsPromise;
        } else {
          setLiveForecastActive(false);
          setTimelineIndex(findNearestTimelineIndex(json.timelineHours, json.fetchedAt));
          await alertsPromise;
        }

        if (
          opts.silent &&
          !nextIsStale &&
          stateDetailRef.current &&
          (isStaleResponse(prevDataset) || isStaleResponse(stateDetailRef.current))
        ) {
          setRefreshTick((t) => t + 1);
        }
      } catch (err) {
        if (!controller.signal.aborted && !isAbortError(err) && !opts.silent) {
          pendingUrlTimelineRef.current = null;
          const msg = err instanceof Error ? err.message : 'Unable to load weather dataset';
          setErrorMsg(
            opts.targetMode === 'live' && datasetRef.current?.mode === 'live'
              ? `Live refresh failed (${msg}) — showing last loaded snapshot.`
              : msg,
          );
        }
      } finally {
        if (!controller.signal.aborted && !opts.silent) {
          setIsLoading(false);
        }
      }
    },
    [],
  );

  useEffect(() => {
    void loadDataset(initialLoadOptsRef.current);
    return () => datasetAbortRef.current?.abort();
  }, [loadDataset]);

  const liveNowIndex = useMemo(
    () =>
      dataset?.mode === 'live'
        ? findNearestTimelineIndex(dataset.timelineHours, dataset.fetchedAt)
        : 0,
    [dataset],
  );

  useEffect(() => {
    if (!tabVisible || !isTimelinePlaying || !dataset?.timelineHours.length) return;
    const total = dataset.timelineHours.length;
    const loopStart = mode === 'live' ? clamp(liveNowIndex, 0, total - 1) : 0;
    const id = window.setInterval(
      () => {
        setTimelineIndex((prev) => {
          const next = prev + 1;
          return next >= total ? loopStart : next;
        });
      },
      Math.round(520 / timelineSpeed),
    );
    return () => window.clearInterval(id);
  }, [tabVisible, mode, isTimelinePlaying, dataset, timelineSpeed, liveNowIndex]);

  // Bucket historical radar anchor to 6h intervals to avoid refetching on every 1h frame step
  const radarAnchor = useMemo(() => {
    if (mode === 'live') return 'live';
    const ts = dataset?.timelineHours[timelineIndex];
    if (!ts) return `${startDate}T18:00:00Z`;
    const bucketHour = Math.floor(Number(ts.slice(11, 13)) / 6) * 6;
    return `${ts.slice(0, 11)}${String(bucketHour).padStart(2, '0')}:00:00Z`;
  }, [mode, dataset, timelineIndex, startDate]);

  const handledRadarRetryRef = useRef(radarRetryTick);

  useEffect(() => {
    const forceRefresh = radarRetryTick !== handledRadarRetryRef.current;

    if (!showRadar) {
      handledRadarRetryRef.current = radarRetryTick;
      setRadarFramesLoading(false);
      setRadarUnavailable(false);
      return;
    }
    if (mode === 'historical') {
      handledRadarRetryRef.current = radarRetryTick;
      setRadarFramesLoading(false);
      setRadarFallback(false);
      setRadarUnavailable(false);
      const { frames } = buildHistoricalRadarFrames(radarAnchor, 12);
      setRadarFrames(frames);
      setRadarFrameIndex(Math.max(0, frames.length - 1));
      return;
    }

    const controller = new AbortController();
    setRadarFrames((prev) => (prev.some((f) => f.source !== 'noaa-mrms') ? [] : prev));
    setRadarFramesLoading(true);
    setRadarUnavailable(false);
    setRadarFallback(false);
    fetchCachedApiJson<RadarFramesResponse>('/api/radar/frames?mode=live', {
      signal: controller.signal,
      ttlMs: RADAR_FRAMES_CLIENT_TTL_MS,
      forceRefresh,
    })
      .then((res) => {
        if (controller.signal.aborted) return;
        const isFallback = Boolean(res.fallback || res.warnings?.includes('radar-fallback'));
        setRadarFallback(isFallback);
        setRadarFrames(res.frames);
        setRadarFrameIndex(Math.max(0, res.frames.length - 1));
        if (res.frames.length === 0) setRadarUnavailable(true);
      })
      .catch((err) => {
        if (!isAbortError(err) && !controller.signal.aborted) {
          setRadarFrames([]);
          setRadarFallback(false);
          setRadarUnavailable(true);
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          handledRadarRetryRef.current = radarRetryTick;
          setRadarFramesLoading(false);
        }
      });

    return () => controller.abort();
  }, [showRadar, mode, radarAnchor, radarRetryTick]);

  useEffect(() => {
    if (
      !tabVisible ||
      !showRadar ||
      !isRadarPlaying ||
      radarFramesLoading ||
      radarUnavailable ||
      radarImageLoading ||
      radarFrames.length < 2
    ) {
      return;
    }
    const id = window.setInterval(() => {
      setRadarFrameIndex((prev) => (prev + 1) % radarFrames.length);
    }, 700);
    return () => window.clearInterval(id);
  }, [
    tabVisible,
    showRadar,
    isRadarPlaying,
    radarFramesLoading,
    radarUnavailable,
    radarImageLoading,
    radarFrames.length,
  ]);

  const handleUnitChange = useCallback(
    (nextUnit: TempUnit) => {
      if (nextUnit === unit) return;
      setUnit(nextUnit);
      setExportFilter((prev) => convertExportFilterUnit(prev, unit, nextUnit));
    },
    [unit, setUnit],
  );

  const handleSelectState = useCallback((code: string | null, city?: string) => {
    setFocusedAlertId(null);
    setSelectedCode(code);
    setSelectedCity(code ? (city ?? STATE_BY_CODE[code]?.primaryCity ?? '') : '');
  }, []);

  const detailUrl = useMemo(() => {
    if (!selectedCode) return null;
    const params = new URLSearchParams({ mode });
    if (selectedCity) params.set('city', selectedCity);
    if (mode === 'live') {
      params.set('alerts', '0');
    } else {
      params.set('startDate', startDate);
      params.set('endDate', endDate);
    }
    return `/api/state/${selectedCode}?${params.toString()}`;
  }, [selectedCode, selectedCity, mode, startDate, endDate]);

  const citiesUrl = useMemo(() => {
    if (!detailedStateMode || !selectedCode) return null;
    const params = new URLSearchParams({ mode });
    if (mode === 'historical') {
      if (activePresetId) params.set('preset', activePresetId);
      params.set('startDate', startDate);
      params.set('endDate', endDate);
    }
    return `/api/state/${selectedCode}/cities?${params.toString()}`;
  }, [detailedStateMode, selectedCode, mode, startDate, endDate, activePresetId]);

  const endpointTtlMs = mode === 'live' ? LIVE_CLIENT_TTL_MS : null;
  const {
    data: stateDetail,
    loading: detailLoading,
    error: detailError,
  } = useWeatherEndpoint<StateDetailResponse>(detailUrl, {
    ttlMs: endpointTtlMs,
    refreshTick,
    fallbackError: 'Unable to load state weather details',
    keepPrevious: (prev) => prev.code === selectedCode,
  });
  stateDetailRef.current = stateDetail;

  const {
    data: stateCitiesWeather,
    loading: citiesLoading,
    error: citiesError,
  } = useWeatherEndpoint<StateCitiesWeatherResponse>(citiesUrl, {
    ttlMs: endpointTtlMs,
    refreshTick,
    fallbackError: 'Unable to load top 10 cities weather',
    keepPrevious: (prev) => prev.code === selectedCode,
  });

  const enterHistorical = (start: string, end: string, preset?: HistoricalPreset) => {
    pendingUrlTimelineRef.current = null;
    if (mode !== 'historical') {
      setMode('historical');
      setShowWeatherFx(false);
      setDockExpanded(true);
    }
    if (tempMapFilterEnabled && exportFilter.tempSource === 'forecast') {
      setTempMapFilterEnabled(false);
    }
    setLiveForecastActive(false);
    setPrecipView((v) => (v === 'chance' ? 'rate' : v));
    setActivePresetId(preset?.id);
    setStartDate(start);
    setEndDate(end);
    void loadDataset({
      targetMode: 'historical',
      start,
      end,
      presetId: preset?.id,
      defaultFrame: preset?.defaultFrameIndex,
    });
  };

  const handleModeChange = (nextMode: WeatherMode) => {
    if (nextMode === mode) return;
    pendingUrlTimelineRef.current = null;
    if (nextMode === 'live') {
      setMode('live');
      setLiveForecastActive(false);
      setShowWeatherFx(true);
      setDockExpanded(false);
      void loadDataset({ targetMode: 'live' });
    } else {
      enterHistorical(
        startDate,
        endDate,
        HISTORICAL_PRESETS.find((p) => p.id === activePresetId),
      );
    }
  };

  const handleSelectTempConditionsState = (code: string, source: TempFilterSource) => {
    setTempConditionsOpen(false);
    if (source === 'forecast' && mode !== 'live') {
      handleModeChange('live');
    }
    handleSelectState(code);
  };

  const handleClearTempMapFilter = useCallback(() => {
    setTempMapFilterEnabled(false);
    setExportFilter((prev) => ({
      ...prev,
      mode: 'temperature',
      tempSource: 'snapshot',
      selectedCodes: [],
      tempConditions: [createTempCondition('gt', '')],
    }));
  }, []);

  const reconcileTempMapFilter = () => {
    const hasThreshold = exportFilter.tempConditions.some(
      (c) => parseTempThreshold(c.value) !== null,
    );
    if (tempMapFilterEnabled && !hasThreshold) {
      handleClearTempMapFilter();
    } else if (tempMapFilterEnabled && exportFilter.tempSource === 'forecast' && mode !== 'live') {
      handleModeChange('live');
    }
  };

  const handleCloseTempConditions = () => {
    setTempConditionsOpen(false);
    reconcileTempMapFilter();
  };

  const handleCloseExport = () => {
    setExportOpen(false);
    reconcileTempMapFilter();
  };

  const handleOpenTempConditionsFromExport = () => {
    setExportOpen(false);
    setTempConditionsOpen(true);
  };

  const handleToggleTempMapFilter = () => {
    if (tempMapFilterEnabled) {
      handleClearTempMapFilter();
      return;
    }
    const hasThreshold = exportFilter.tempConditions.some(
      (c) => parseTempThreshold(c.value) !== null,
    );
    if (hasThreshold) {
      setMetric('temperature');
      setTempMapFilterEnabled(true);
      setExportFilter((prev) => ({ ...prev, mode: 'temperature' }));
      if (exportFilter.tempSource === 'forecast' && mode !== 'live') {
        handleModeChange('live');
      }
    } else {
      setTempConditionsOpen(true);
    }
  };

  const handleResetToLiveNow = useCallback(() => {
    setIsTimelinePlaying(false);
    setLiveForecastActive(false);
    setTimelineIndex(liveNowIndex);
  }, [liveNowIndex]);

  const handleSelectAlertTarget = useCallback(
    (stateCode: string, alertId: string) => {
      const upper = stateCode.trim().toUpperCase();
      const meta = STATE_BY_CODE[upper];
      if (!meta) return;
      handleResetToLiveNow();
      setShowAlertPolygons(true);
      setSelectedCode(upper);
      setSelectedCity(meta.primaryCity);
      setFocusedAlertId(alertId);
    },
    [handleResetToLiveNow],
  );

  const handleSelectPreset = (presetId: string) => {
    const preset = HISTORICAL_PRESETS.find((p) => p.id === presetId);
    if (preset) enterHistorical(preset.startDate, preset.endDate, preset);
  };

  const isForecastPreview = mode === 'live' && liveForecastActive;
  const useTimeline = mode === 'historical' || isForecastPreview;
  const activeReferenceTimestamp = dataset
    ? resolveActiveTimestamp(dataset, timelineIndex, useTimeline)
    : undefined;

  const buildTempConditionsFilter = (
    previewOffset?: ForecastDayOffset,
  ): ExportFilterConfig | null => {
    if (exportFilter.tempSource === 'forecast') {
      if (!forecastData) return null;
      const details = resolveForecastExportDetails(
        { ...exportFilter, mode: 'temperature' },
        forecastData,
        unit,
        timeZoneMode,
        new Date(),
      );
      if (!details) return null;
      return {
        ...exportFilter,
        mode: 'temperature',
        tempSource: 'forecast',
        selectedCodes: details.rows.map((m) => m.state.code),
        forecastPreviewOffset: previewOffset ?? details.previewSlot?.offset ?? 3,
      };
    }

    if (!dataset) return null;
    const snapshotEval = evaluateSnapshotTempConditions(
      dataset,
      exportFilter,
      unit,
      timelineIndex,
      useTimeline,
    );
    return {
      ...exportFilter,
      mode: 'temperature',
      tempSource: 'snapshot',
      selectedCodes: snapshotEval.matches.map((s) => s.code),
    };
  };

  const handleExportFromTempConditions = (previewOffset?: ForecastDayOffset) => {
    const nextFilter = buildTempConditionsFilter(previewOffset);
    if (!nextFilter) return;
    setExportFilter(nextFilter);
    setExportScope('custom');
    setTempConditionsOpen(false);
    setExportOpen(true);
  };

  const handleViewTempConditionsOnMap = (previewOffset?: ForecastDayOffset) => {
    const nextFilter = buildTempConditionsFilter(previewOffset);
    if (!nextFilter) return;
    setExportFilter(nextFilter);
    setMetric('temperature');
    setTempMapFilterEnabled(true);
    setTempConditionsOpen(false);
    handleSelectState(null);
    if (nextFilter.tempSource === 'forecast' && mode !== 'live') {
      handleModeChange('live');
    }
  };

  const filteredMapView = useMemo(
    () =>
      tempMapFilterEnabled && dataset
        ? resolveFilteredMapView(
            dataset,
            exportFilter,
            unit,
            timelineIndex,
            useTimeline,
            forecastData,
            timeZoneMode,
          )
        : null,
    [
      tempMapFilterEnabled,
      dataset,
      exportFilter,
      unit,
      timelineIndex,
      useTimeline,
      forecastData,
      timeZoneMode,
    ],
  );
  const useUnfilteredForExport =
    exportOpen &&
    tempMapFilterEnabled &&
    (exportScope !== 'custom' || exportFilter.mode === 'states');
  const isMapForecastView = Boolean(!useUnfilteredForExport && filteredMapView?.forecastDetails);
  const mapDisplayStates =
    !useUnfilteredForExport && filteredMapView
      ? filteredMapView.states
      : (dataset?.states ?? EMPTY_STATES);
  const mapUseTimeline = isMapForecastView ? false : useTimeline;
  const mapReferenceTimestamp = isMapForecastView
    ? (filteredMapView?.forecastDetails?.previewSlot?.date ?? activeReferenceTimestamp)
    : activeReferenceTimestamp;
  const activeAlertsByState =
    mode === 'live' && !isForecastPreview && !isMapForecastView ? alertsData?.byState : undefined;
  const activeDetail = stateDetail?.code === selectedCode ? stateDetail : null;
  const activeCitiesWeather =
    detailedStateMode && selectedCode && stateCitiesWeather?.code === selectedCode
      ? stateCitiesWeather
      : null;
  const selectedAlerts =
    mode === 'live' && selectedCode
      ? (alertsData?.byState[selectedCode] ?? EMPTY_ALERTS)
      : EMPTY_ALERTS;

  const statePhenomena = useMemo(
    () =>
      dataset
        ? classifyStatesPhenomena(
            mapDisplayStates,
            timelineIndex,
            mapUseTimeline,
            activeAlertsByState,
            metric,
            showWeatherFx && fxShowcase,
          )
        : {},
    [
      dataset,
      mapDisplayStates,
      timelineIndex,
      mapUseTimeline,
      activeAlertsByState,
      metric,
      showWeatherFx,
      fxShowcase,
    ],
  );

  const activeFxCount = useMemo(() => {
    if (!showWeatherFx || !dataset || fxShowcase) return 0;
    let count = 0;
    for (const p of Object.values(statePhenomena)) {
      if (hasActiveMapFx(p.phenomenon, metric)) count++;
    }
    return count;
  }, [showWeatherFx, dataset, fxShowcase, statePhenomena, metric]);

  const datasetMode = dataset?.mode;
  useEffect(() => {
    if (
      typeof window === 'undefined' ||
      isTimelinePlaying ||
      pendingUrlTimelineRef.current !== null ||
      datasetMode !== mode
    ) {
      return;
    }
    const nextSearch = serializeUrlState({
      mode,
      startDate,
      endDate,
      presetId: activePresetId,
      selectedCode,
      selectedCity,
      detailedStateMode,
      metric,
      precipView,
      showRadar,
      showWind,
      showWeatherFx,
      showAlertPolygons,
      timelineIndex,
      liveForecastActive,
    });
    if (window.location.search !== nextSearch) {
      const nextUrl = `${window.location.pathname}${nextSearch}${window.location.hash}`;
      try {
        window.history.replaceState(null, '', nextUrl);
      } catch {
        // Ignore browser history rate-limit or sandbox errors
      }
    }
  }, [
    isTimelinePlaying,
    datasetMode,
    mode,
    startDate,
    endDate,
    activePresetId,
    selectedCode,
    selectedCity,
    detailedStateMode,
    metric,
    precipView,
    showRadar,
    showWind,
    showWeatherFx,
    showAlertPolygons,
    timelineIndex,
    liveForecastActive,
  ]);

  const datasetMatch = dataset && dataset.mode === mode ? dataset : null;
  const liveDataset = dataset && dataset.mode === 'live' ? dataset : null;
  const activeLiveTimestamp = liveDataset?.fetchedAt;
  const isStale = isStaleResponse(datasetMatch);
  const isPartialData = Boolean(datasetMatch?.warnings?.includes('partial-data'));

  useEffect(() => {
    if (typeof document === 'undefined') return;
    const handleVisibility = () => {
      const visible = !document.hidden;
      if (visible) resumeRefreshNeededRef.current = true;
      setTabVisible(visible);
    };
    document.addEventListener('visibilitychange', handleVisibility);
    return () => document.removeEventListener('visibilitychange', handleVisibility);
  }, []);

  useEffect(() => {
    if (mode !== 'live' || !isStale) {
      setStaleRetryAttempt(0);
    }
  }, [mode, isStale]);

  useEffect(() => {
    if (typeof window === 'undefined' || mode !== 'live' || !liveDataset) return;

    let cancelled = false;

    const triggerSilentRefresh = (resetBackoff = false): Promise<void> => {
      if (isLoadingRef.current || (typeof document !== 'undefined' && document.hidden)) {
        return Promise.resolve();
      }
      lastAutoAttemptMsRef.current = Date.now();
      if (resetBackoff) {
        setStaleRetryAttempt(0);
      } else if (isStale) {
        setStaleRetryAttempt((n) => n + 1);
      }
      return loadDataset({ targetMode: 'live', silent: true });
    };

    const getLiveAgeMs = () => {
      const ms = parseIsoMs(liveDataset.fetchedAt);
      return ms !== null ? Math.max(0, Date.now() - ms) : 0;
    };

    const onOnline = () => {
      if (!isStale && getLiveAgeMs() < LIVE_BACKGROUND_REFRESH_MS) return;
      if (Date.now() - lastAutoAttemptMsRef.current < MIN_VISIBILITY_RETRY_GAP_MS) return;
      void triggerSilentRefresh(isStale);
    };
    window.addEventListener('online', onOnline);

    if (!tabVisible) {
      return () => {
        cancelled = true;
        window.removeEventListener('online', onOnline);
      };
    }

    const liveAgeMs = getLiveAgeMs();

    let nextAttempt = staleRetryAttempt;
    if (resumeRefreshNeededRef.current) {
      resumeRefreshNeededRef.current = false;
      const gapOk = Date.now() - lastAutoAttemptMsRef.current >= MIN_VISIBILITY_RETRY_GAP_MS;
      if (gapOk && (isStale || liveAgeMs >= LIVE_BACKGROUND_REFRESH_MS)) {
        nextAttempt = isStale ? 1 : staleRetryAttempt;
        void triggerSilentRefresh(isStale);
      }
    }

    let timerId: number | undefined;
    const scheduleHealthyPoll = (delayMs: number) => {
      if (cancelled) return;
      timerId = window.setTimeout(() => {
        void (async () => {
          const prevSnapshot = datasetRef.current;
          await triggerSilentRefresh(false);
          // Re-arm polling if silent failure or concurrent load left dataset state unchanged
          if (!cancelled && datasetRef.current === prevSnapshot) {
            scheduleHealthyPoll(LIVE_BACKGROUND_REFRESH_MS);
          }
        })();
      }, delayMs);
    };

    if (isStale) {
      if (nextAttempt < MAX_STALE_AUTO_RETRIES) {
        timerId = window.setTimeout(
          () => void triggerSilentRefresh(false),
          getStaleRetryDelayMs(nextAttempt),
        );
      }
    } else {
      const remainingMs =
        liveAgeMs < 24 * 60 * 60_000
          ? Math.max(60_000, LIVE_BACKGROUND_REFRESH_MS - liveAgeMs)
          : LIVE_BACKGROUND_REFRESH_MS;
      scheduleHealthyPoll(remainingMs);
    }

    return () => {
      cancelled = true;
      window.removeEventListener('online', onOnline);
      if (timerId !== undefined) window.clearTimeout(timerId);
    };
  }, [mode, liveDataset, isStale, staleRetryAttempt, tabVisible, loadDataset]);

  const handleRefresh = useCallback(() => {
    pendingUrlTimelineRef.current = null;
    setStaleRetryAttempt(0);
    setRefreshTick((t) => t + 1);
    if (forecastUrl !== null) {
      setForecastRefreshTick((t) => t + 1);
    }
    void loadDataset({
      targetMode: mode,
      start: startDate,
      end: endDate,
      presetId: activePresetId,
      refresh: true,
    });
  }, [mode, startDate, endDate, activePresetId, forecastUrl, loadDataset]);
  const aqUnavailable = Boolean(
    datasetMatch?.warnings?.includes('aq-unavailable') ||
    activeDetail?.warnings?.includes('aq-unavailable'),
  );
  const liveAlertsUnavailable = mode === 'live' && alertsUnavailable;

  const sourceLabel = datasetMatch
    ? mode === 'historical'
      ? (datasetMatch.presetLabel ?? 'Historical Archive')
      : isStale
        ? 'Live Open-Meteo • Stale'
        : isPartialData
          ? 'Live Open-Meteo • Partial'
          : datasetMatch.cached
            ? 'Live Open-Meteo • Cached'
            : 'Live Open-Meteo • Fresh'
    : isLoading
      ? mode === 'live'
        ? 'Loading live 50-state weather...'
        : 'Loading 50-state archive...'
      : mode === 'live'
        ? 'Live weather unavailable'
        : 'Historical archive unavailable';
  const selectedSnapshot = selectedCode ? dataset?.states[selectedCode] : undefined;

  return (
    <div className="relative h-full w-full overflow-hidden bg-[var(--bg-canvas)] text-[var(--text-primary)] print:h-auto print:overflow-visible print:bg-white print:text-slate-900">
      <TopBar
        mode={mode}
        onModeChange={handleModeChange}
        unit={unit}
        onUnitChange={handleUnitChange}
        theme={theme}
        onThemeToggle={() => setTheme((t) => (t === 'light' ? 'dark' : 'light'))}
        metric={metric}
        precipView={precipView}
        colormap={colormap}
        onColormapChange={setColormap}
        reverseColormap={reverseColormap}
        onToggleReverseColormap={() => setReverseColormap((r) => !r)}
        startDate={startDate}
        endDate={endDate}
        activePresetId={activePresetId}
        onSelectPreset={handleSelectPreset}
        onSelectCustomDates={(s, e) => enterHistorical(s, e)}
        statesMeta={US_STATES}
        onSelectState={handleSelectState}
        onRefresh={handleRefresh}
        onOpenExport={() => {
          if (tempMapFilterEnabled) {
            setExportScope('custom');
            setExportFilter((prev) => ({
              ...prev,
              mode: 'temperature',
              selectedCodes: Object.keys(mapDisplayStates),
            }));
          } else {
            setExportScope('national');
          }
          setExportOpen(true);
        }}
        exportOpen={exportOpen}
        onOpenTempConditions={() => setTempConditionsOpen(true)}
        tempConditionsOpen={tempConditionsOpen}
        onOpenAbout={() => {
          setAboutPrimaryCitiesOpen(false);
          setAboutOpen(true);
        }}
        aboutOpen={aboutOpen}
        isLoading={isLoading}
        sourceLabel={sourceLabel}
        liveTimestamp={activeLiveTimestamp}
        isCached={liveDataset?.cached ?? false}
        isStale={isStale}
        isPartialData={isPartialData}
        alertsUnavailable={liveAlertsUnavailable}
        timeZoneMode={timeZoneMode}
        onTimeZoneModeChange={setTimeZoneMode}
      />

      {dataset && filteredMapView && (
        <MapTempConditionsBar
          open={tempMapFilterEnabled}
          modalOpen={tempConditionsOpen}
          onOpenModal={() => setTempConditionsOpen(true)}
          filter={exportFilter}
          onUpdateFilter={(next) => setExportFilter({ ...next, mode: 'temperature' })}
          onClear={handleClearTempMapFilter}
          matchedCount={filteredMapView.matchedCount}
          filterSummary={filteredMapView.filterSummary}
          emptyReason={filteredMapView.emptyReason}
          forecast={forecastData}
          forecastDetails={filteredMapView.forecastDetails}
        />
      )}

      {dataset && (
        <ExtremesBar
          states={mapDisplayStates}
          unit={unit}
          timelineIndex={timelineIndex}
          useTimeline={mapUseTimeline}
          referenceTimestamp={mapReferenceTimestamp}
          onSelectState={handleSelectState}
          mode={mode}
          metric={metric}
          precipView={precipView}
          offsetForFilterBanner={tempMapFilterEnabled}
        />
      )}

      {errorMsg && (
        <div className="print:hidden fixed top-20 left-1/2 z-40 flex -translate-x-1/2 items-center gap-2.5 rounded-xl border border-rose-300 bg-rose-50 px-4 py-2 text-xs font-medium text-rose-700 shadow-md dark:border-rose-500/40 dark:bg-rose-950/90 dark:text-rose-200">
          <span>{errorMsg}</span>
          {mode === 'live' && (
            <div className="flex shrink-0 items-center gap-1.5">
              <button
                type="button"
                onClick={handleRefresh}
                disabled={isLoading}
                className="rounded-lg border border-rose-300 bg-white px-2.5 py-1 text-[11px] font-semibold text-rose-700 transition hover:bg-rose-100 disabled:opacity-50 dark:border-rose-400/40 dark:bg-rose-900/60 dark:text-rose-100 dark:hover:bg-rose-900"
              >
                Retry
              </button>
              <button
                type="button"
                onClick={() => handleModeChange('historical')}
                className="rounded-lg bg-rose-600 px-2.5 py-1 text-[11px] font-semibold text-white transition hover:bg-rose-500 dark:bg-rose-500 dark:text-slate-950"
              >
                Switch to Historical Archive
              </button>
            </div>
          )}
        </div>
      )}

      <main className="print:hidden h-full w-full pt-16 pb-24">
        {dataset ? (
          <MapCanvas
            states={mapDisplayStates}
            metric={metric}
            precipView={precipView}
            colormap={colormap}
            reverseColormap={reverseColormap}
            unit={unit}
            isDark={theme === 'dark'}
            timelineIndex={timelineIndex}
            useTimeline={mapUseTimeline}
            referenceTimestamp={mapReferenceTimestamp}
            selectedCode={selectedCode}
            onSelectState={handleSelectState}
            alertsByState={activeAlertsByState}
            alertPolygons={mode === 'live' ? alertsData?.featuresGeoJson : null}
            showAlertPolygons={
              mode === 'live' && !isForecastPreview && !isMapForecastView && showAlertPolygons
            }
            onSelectAlertPolygon={handleSelectAlertTarget}
            shortcutsEnabled={!exportOpen && !tempConditionsOpen && !aboutOpen}
            detailedStateMode={detailedStateMode}
            stateCitiesWeather={activeCitiesWeather}
            citiesLoading={citiesLoading}
            selectedCity={selectedCity || selectedMeta?.primaryCity || ''}
            onSelectCity={setSelectedCity}
            onZoomChange={setMapZoom}
            offsetForTopBanner={tempMapFilterEnabled || Boolean(errorMsg)}
            showWeatherFx={showWeatherFx}
            statePhenomena={statePhenomena}
            mapContainerRef={mapContainerRef}
            overlays={
              <>
                <DopplerRadarOverlay
                  visible={showRadar}
                  mode={mode}
                  frames={radarFrames}
                  activeFrameIndex={radarFrameIndex}
                  isPlaying={isRadarPlaying}
                  opacity={radarOpacity}
                  fallback={radarFallback}
                  retryTick={radarRetryTick}
                  onLoadingChange={setRadarImageLoading}
                  onUnavailableChange={setRadarUnavailable}
                />
                <WeatherEffectsOverlay
                  visible={showWeatherFx}
                  states={mapDisplayStates}
                  metric={metric}
                  timelineIndex={timelineIndex}
                  useTimeline={mapUseTimeline}
                  isDark={theme === 'dark'}
                  showcase={fxShowcase}
                  statePhenomena={statePhenomena}
                  alertsByState={activeAlertsByState}
                  detailedStateMode={detailedStateMode}
                  selectedCode={selectedCode}
                  stateCitiesWeather={activeCitiesWeather}
                  zoom={mapZoom}
                />
                <WindOverlay
                  visible={showWind}
                  states={mapDisplayStates}
                  timelineIndex={timelineIndex}
                  useTimeline={mapUseTimeline}
                  isDark={theme === 'dark'}
                />
              </>
            }
          />
        ) : isLoading ? (
          <div
            role="status"
            className="flex h-full flex-col items-center justify-center gap-3.5 px-4 text-center"
          >
            <CircularProgress label={sourceLabel} />
            <div className="flex flex-col items-center gap-1">
              <span className="text-sm font-medium text-slate-600 dark:text-slate-300">
                Loading 50-state weather map...
              </span>
              <span className="text-xs text-slate-400 dark:text-slate-500">
                {mode === 'live'
                  ? 'Fetching live weather data & NWS alerts'
                  : 'Fetching historical archive data'}
              </span>
            </div>
          </div>
        ) : (
          <div className="flex h-full flex-col items-center justify-center gap-3 text-sm text-slate-500 dark:text-slate-400">
            <span>Unable to load 50-state weather map.</span>
            <button
              type="button"
              onClick={() =>
                void loadDataset({
                  targetMode: mode,
                  start: startDate,
                  end: endDate,
                  presetId: activePresetId,
                  defaultFrame: activePresetId
                    ? HISTORICAL_PRESETS.find((p) => p.id === activePresetId)?.defaultFrameIndex
                    : undefined,
                })
              }
              className="rounded-xl bg-slate-900 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-slate-800 dark:bg-sky-500 dark:text-slate-950"
            >
              Retry
            </button>
          </div>
        )}
      </main>

      {dataset && selectedCode && selectedMeta && selectedSnapshot && (
        <StateDrawer
          meta={selectedMeta}
          snapshot={selectedSnapshot}
          detail={activeDetail}
          detailError={detailError}
          alerts={selectedAlerts}
          alertsUnavailable={liveAlertsUnavailable}
          aqUnavailable={aqUnavailable}
          isStale={isStale}
          isLoading={detailLoading}
          mode={mode}
          unit={unit}
          metric={metric}
          precipView={precipView}
          timelineIndex={timelineIndex}
          timelineTotal={dataset.timelineHours.length}
          useTimeline={useTimeline}
          activeTimelineIso={useTimeline ? dataset.timelineHours[timelineIndex] : undefined}
          referenceTimestamp={activeReferenceTimestamp}
          selectedCity={selectedCity || selectedMeta.primaryCity}
          onSelectCity={setSelectedCity}
          onPrintState={() => {
            setExportScope('state');
            setExportFormat('pdf');
            setExportOpen(true);
          }}
          onClose={() => handleSelectState(null)}
          detailedStateMode={detailedStateMode}
          onToggleDetailedStateMode={() => setDetailedStateMode((v) => !v)}
          citiesWeather={activeCitiesWeather}
          citiesLoading={citiesLoading}
          citiesError={citiesError}
          focusedAlertId={focusedAlertId}
        />
      )}

      <MetricToolbar
        metric={metric}
        onMetricChange={setMetric}
        precipView={precipView}
        onPrecipViewChange={setPrecipView}
        colormap={colormap}
        reverseColormap={reverseColormap}
        onCycleColormap={() => setColormap((c) => getNextColormapId(c))}
        unit={unit}
        mode={mode}
        showRadar={showRadar}
        onToggleRadar={() => {
          const next = !showRadar;
          setShowRadar(next);
          if (next) setDockExpanded(true);
        }}
        showWind={showWind}
        onToggleWind={() => setShowWind((v) => !v)}
        showWeatherFx={showWeatherFx}
        onToggleWeatherFx={() => setShowWeatherFx((v) => !v)}
        fxShowcase={fxShowcase}
        showAlertPolygons={showAlertPolygons}
        onToggleAlertPolygons={() => setShowAlertPolygons((v) => !v)}
        alertsCount={alertsData?.totalActive ?? 0}
        alertsUnavailable={liveAlertsUnavailable}
        alertsByState={alertsData?.byState}
        onSelectAlert={(alert) => {
          const target = alert.states.find((code) => Boolean(STATE_BY_CODE[code]));
          if (target) handleSelectAlertTarget(target, alert.id);
        }}
        tempFilterActive={tempMapFilterEnabled}
        onToggleTempFilter={handleToggleTempMapFilter}
        tempFilterCount={filteredMapView?.matchedCount ?? Object.keys(mapDisplayStates).length}
        tempFilterOpen={tempConditionsOpen}
        onToggleTempFilterEditor={() => setTempConditionsOpen((v) => !v)}
        onOpenPrimaryCities={() => {
          setAboutPrimaryCitiesOpen(true);
          setAboutOpen(true);
        }}
      />

      {dataset && (
        <BroadcastDock
          mode={mode}
          timelineHours={dataset.timelineHours}
          timelineIndex={timelineIndex}
          onTimelineChange={(idx) => {
            setIsTimelinePlaying(false);
            if (mode === 'live') setLiveForecastActive(true);
            setTimelineIndex(idx);
          }}
          isTimelinePlaying={isTimelinePlaying}
          onToggleTimelinePlay={() => {
            if (!isTimelinePlaying && mode === 'live') {
              setLiveForecastActive(true);
            }
            setIsTimelinePlaying((p) => !p);
          }}
          timelineSpeed={timelineSpeed}
          onCycleTimelineSpeed={() => setTimelineSpeed((s) => (s === 1 ? 2 : s === 2 ? 4 : 1))}
          isForecastPreview={isForecastPreview}
          liveReferenceTime={activeLiveTimestamp}
          onResetToLiveNow={handleResetToLiveNow}
          showRadar={showRadar}
          radarFrames={radarFrames}
          radarFrameIndex={radarFrameIndex}
          onRadarFrameChange={(idx) => {
            setIsRadarPlaying(false);
            setRadarFrameIndex(idx);
          }}
          isRadarPlaying={isRadarPlaying}
          onToggleRadarPlay={() => setIsRadarPlaying((p) => !p)}
          radarOpacity={radarOpacity}
          onRadarOpacityChange={setRadarOpacity}
          radarLoading={radarFramesLoading || radarImageLoading}
          radarFallback={radarFallback}
          radarUnavailable={radarUnavailable}
          onRetryRadar={() => setRadarRetryTick((t) => t + 1)}
          showWeatherFx={showWeatherFx}
          fxShowcase={fxShowcase}
          onToggleFxShowcase={() => setFxShowcase((v) => !v)}
          activeFxCount={activeFxCount}
          expanded={dockExpanded}
          onToggleExpanded={() => setDockExpanded((v) => !v)}
          timeZoneMode={timeZoneMode}
        />
      )}

      <ExportModal
        open={exportOpen}
        onClose={handleCloseExport}
        scope={exportScope}
        onScopeChange={setExportScope}
        format={exportFormat}
        onFormatChange={setExportFormat}
        filter={exportFilter}
        onFilterChange={setExportFilter}
        dataset={dataset}
        forecast={forecastData}
        forecastLoading={forecastLoading}
        detail={activeDetail}
        alerts={selectedAlerts}
        unit={unit}
        timelineIndex={timelineIndex}
        useTimeline={useTimeline}
        isDark={theme === 'dark'}
        timeZoneMode={timeZoneMode}
        mapContainerRef={mapContainerRef}
        onOpenTempConditions={handleOpenTempConditionsFromExport}
      />

      <TempConditionsModal
        open={tempConditionsOpen}
        onClose={handleCloseTempConditions}
        filter={exportFilter}
        onFilterChange={setExportFilter}
        dataset={dataset}
        datasetLoading={isLoading}
        timelineIndex={timelineIndex}
        useTimeline={useTimeline}
        forecast={forecastData}
        forecastLoading={forecastLoading}
        forecastError={forecastError}
        onRefreshForecast={() => setForecastRefreshTick((t) => t + 1)}
        unit={unit}
        timeZoneMode={timeZoneMode}
        mapFilterActive={tempMapFilterEnabled}
        onClearMapFilter={() => {
          setTempConditionsOpen(false);
          handleClearTempMapFilter();
        }}
        onSelectState={handleSelectTempConditionsState}
        onViewOnMap={handleViewTempConditionsOnMap}
        onExport={handleExportFromTempConditions}
      />

      <AboutModal
        open={aboutOpen}
        onClose={() => setAboutOpen(false)}
        initialPrimaryCitiesOpen={aboutPrimaryCitiesOpen}
        onSelectState={handleSelectState}
      />

      <PrintSheet
        scope={exportScope}
        filter={exportFilter}
        dataset={dataset}
        forecast={forecastData}
        detail={activeDetail}
        alerts={selectedAlerts}
        unit={unit}
        timelineIndex={timelineIndex}
        useTimeline={useTimeline}
        timeZoneMode={timeZoneMode}
      />
    </div>
  );
}
