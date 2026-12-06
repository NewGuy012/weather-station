import { type Dispatch, type SetStateAction, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { setBoundedLru, touchLru } from '../shared/lru';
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
  StatesForecastResponse,
  TempUnit,
  ThemeMode,
  TimeZoneMode,
  WeatherDatasetResponse,
  WeatherMode,
} from '../shared/types';
import { clamp, isStaleResponse } from '../shared/units';
import { classifyStatesPhenomena, hasActiveMapFx } from '../shared/weatherPhenomena';
import {
  DEFAULT_EXPORT_FILTER,
  type ExportFilterConfig,
  type ExportFormat,
  type ExportScope,
  convertExportFilterUnit,
  createTempCondition,
  getStatesTempRange,
  parseTempThreshold,
  resolveActiveTimestamp,
  resolveFilteredMapView,
  toForecastSearchConfig,
} from './utils/exporters';
import {
  DEFAULT_FORECAST_SEARCH_CONFIG,
  type ForecastDayOffset,
  type ForecastSearchConfig,
  convertForecastSearchUnit,
  evaluateForecastSearch,
} from './utils/forecastSearch';
import { isEditableTarget } from './utils/mapViewport';
import { COLORMAP_BY_ID, getNextColormapId } from './utils/scales';
import { findNearestTimelineIndex } from './utils/time';
import { type ParsedUrlState, parseUrlState, serializeUrlState } from './utils/urlState';
import { BroadcastDock } from './components/BroadcastDock';
import { CircularProgress } from './components/CircularProgress';
import { DopplerRadarOverlay } from './components/DopplerRadarOverlay';
import { ExportModal } from './components/ExportModal';
import { ExtremesBar } from './components/ExtremesBar';
import { ForecastSearchModal } from './components/ForecastSearchModal';
import { MapCanvas } from './components/MapCanvas';
import { MapTempConditionsBar } from './components/MapTempConditionsBar';
import { MetricToolbar } from './components/MetricToolbar';
import { PrintSheet } from './components/PrintSheet';
import { StateDrawer } from './components/StateDrawer';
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

function isAbortError(err: unknown): boolean {
  return err instanceof DOMException && err.name === 'AbortError';
}

const LIVE_CLIENT_TTL_MS = 3 * 60_000;
const ALERTS_CLIENT_TTL_MS = 2 * 60_000;
const RADAR_FRAMES_CLIENT_TTL_MS = 2 * 60_000;
const RADAR_FALLBACK_CLIENT_TTL_MS = 30_000;
const DEGRADED_CLIENT_TTL_MS = 60_000;
const MAX_CLIENT_CACHE_ENTRIES = 30;
export const STALE_RETRY_DELAYS_MS = [30_000, 60_000, 120_000] as const;
export const MAX_STALE_AUTO_RETRIES = 6;
const LIVE_BACKGROUND_REFRESH_MS = 15 * 60_000;
const MIN_VISIBILITY_RETRY_GAP_MS = 10_000;

export function getStaleRetryDelayMs(attempt: number): number {
  const idx = clamp(Math.floor(attempt), 0, STALE_RETRY_DELAYS_MS.length - 1);
  return STALE_RETRY_DELAYS_MS[idx]!;
}
const apiClientCache = new Map<string, { data: unknown; fetchedAt: number; ttlMs: number | null }>();

function getCachedApiEntry<T>(url: string): T | null {
  const hit = apiClientCache.get(url);
  if (!hit) return null;
  if (hit.ttlMs !== null && Date.now() - hit.fetchedAt >= hit.ttlMs) {
    apiClientCache.delete(url);
    return null;
  }
  touchLru(apiClientCache, url, hit);
  return hit.data as T;
}

export function parseCacheControlMaxAgeMs(header: string | null | undefined): number | null {
  if (!header) return null;
  const lower = header.toLowerCase();
  if (/\bno-store\b/.test(lower)) return 0;
  const match = lower.match(/\bmax-age\s*=\s*(\d+)\b/);
  return match ? Number(match[1]) * 1000 : null;
}

export function resolveClientTtl(
  ttlMs: number | null,
  data: unknown,
  cacheControlHeader?: string | null,
): number | null {
  const serverMaxAgeMs = parseCacheControlMaxAgeMs(cacheControlHeader);
  if (serverMaxAgeMs === 0) return 0;

  const d =
    data && typeof data === 'object'
      ? (data as { stale?: boolean; fallback?: boolean; warnings?: unknown[] })
      : null;
  if (isStaleResponse(d)) return 0;
  if (ttlMs === null) return null;

  const warnings = Array.isArray(d?.warnings) ? d.warnings : [];
  let resolved = ttlMs;
  if (d?.fallback || warnings.includes('radar-fallback')) {
    resolved = Math.min(resolved, RADAR_FALLBACK_CLIENT_TTL_MS);
  } else if (warnings.length > 0) {
    resolved = Math.min(resolved, DEGRADED_CLIENT_TTL_MS);
  }
  return serverMaxAgeMs !== null ? Math.min(resolved, serverMaxAgeMs) : resolved;
}

export async function fetchCachedApiJson<T>(
  url: string,
  opts: { signal?: AbortSignal; ttlMs?: number | null; forceRefresh?: boolean } = {},
): Promise<T> {
  const { signal, ttlMs = null, forceRefresh = false } = opts;
  const hit = !forceRefresh ? getCachedApiEntry<T>(url) : null;
  if (hit) return hit;

  const reqUrl = forceRefresh ? `${url}${url.includes('?') ? '&' : '?'}refresh=1` : url;
  const res = await fetch(reqUrl, {
    signal,
    ...(forceRefresh ? { cache: 'no-store' as RequestCache } : {}),
  });
  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(err.error ?? `Request failed (${res.status})`);
  }
  let data: T;
  try {
    data = (await res.json()) as T;
  } catch {
    throw new Error('Invalid JSON response from server');
  }
  const resolvedTtl = resolveClientTtl(ttlMs, data, res.headers.get('Cache-Control'));
  if (resolvedTtl === 0) {
    apiClientCache.delete(url);
  } else {
    setBoundedLru(
      apiClientCache,
      url,
      { data, fetchedAt: Date.now(), ttlMs: resolvedTtl },
      MAX_CLIENT_CACHE_ENTRIES,
    );
  }
  return data;
}

function useWeatherEndpoint<T extends { code: string }>(
  url: string | null,
  selectedCode: string | null,
  mode: WeatherMode,
  refreshTick: number,
  fallbackError: string,
): { data: T | null; loading: boolean; error: string | null } {
  const [data, setData] = useState<T | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const prevTickRef = useRef(refreshTick);

  useEffect(() => {
    const forceRefresh = refreshTick !== prevTickRef.current;
    prevTickRef.current = refreshTick;

    if (!url) {
      setData(null);
      setLoading(false);
      setError(null);
      return;
    }

    const cached = !forceRefresh ? getCachedApiEntry<T>(url) : null;
    if (cached) {
      setData(cached);
      setLoading(false);
      setError(null);
      return;
    }

    const controller = new AbortController();
    setData((prev) => (prev?.code === selectedCode ? prev : null));
    setLoading(true);
    setError(null);

    fetchCachedApiJson<T>(url, {
      signal: controller.signal,
      ttlMs: mode === 'live' ? LIVE_CLIENT_TTL_MS : null,
      forceRefresh,
    })
      .then((res) => {
        if (!controller.signal.aborted) setData(res);
      })
      .catch((err) => {
        if (isAbortError(err) || controller.signal.aborted) return;
        setData(null);
        setError(err instanceof Error ? err.message : fallbackError);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });

    return () => controller.abort();
  }, [url, selectedCode, mode, refreshTick, fallbackError]);

  return { data, loading, error };
}

function readInitialUrlState(): ParsedUrlState {
  return typeof window !== 'undefined' ? parseUrlState(window.location.search) : {};
}

export function App() {
  const [initialUrl] = useState(readInitialUrlState);
  const initMode: WeatherMode = initialUrl.mode ?? 'live';
  const initPresetId =
    initMode === 'historical'
      ? initialUrl.presetId ?? (initialUrl.startDate ? undefined : DEFAULT_HISTORICAL_PRESET.id)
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
    () => initMode === 'historical' || (initMode === 'live' && initialUrl.timelineIndex !== undefined),
  );
  const [unit, setUnit] = useState<TempUnit>('F');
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
      (initialUrl.selectedCode ? STATE_BY_CODE[initialUrl.selectedCode]?.primaryCity ?? '' : ''),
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
  const [mapViewModified, setMapViewModified] = useState(false);
  const [mapResetTick, setMapResetTick] = useState(0);
  const [showAlertPolygons, setShowAlertPolygons] = useState(
    () => initialUrl.showAlertPolygons ?? true,
  );
  const [exportOpen, setExportOpen] = useState(false);
  const [exportScope, setExportScope] = useState<ExportScope>('national');
  const [exportFormat, setExportFormat] = useState<ExportFormat>('pdf');
  const [exportFilter, setExportFilter] = useState<ExportFilterConfig>(DEFAULT_EXPORT_FILTER);
  const [tempMapFilterEnabled, setTempMapFilterEnabled] = useState(false);
  const [tempMapEditorOpen, setTempMapEditorOpen] = useState(false);
  const [forecastSearchOpen, setForecastSearchOpen] = useState(false);
  const [forecastSearchConfig, setForecastSearchConfig] = useState<ForecastSearchConfig>(
    DEFAULT_FORECAST_SEARCH_CONFIG,
  );
  const [forecastData, setForecastData] = useState<StatesForecastResponse | null>(null);
  const [forecastLoading, setForecastLoading] = useState(false);
  const [forecastError, setForecastError] = useState<string | null>(null);
  const [forecastRefreshTick, setForecastRefreshTick] = useState(0);
  const prevForecastRefreshRef = useRef(forecastRefreshTick);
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
    if (exportOpen || forecastSearchOpen) return;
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
  }, [exportOpen, forecastSearchOpen, setColormap, setReverseColormap]);

  useEffect(() => {
    const forceRefresh = forecastRefreshTick !== prevForecastRefreshRef.current;
    prevForecastRefreshRef.current = forecastRefreshTick;

    if (!forecastSearchOpen && !tempMapFilterEnabled) return;

    const cached = !forceRefresh
      ? getCachedApiEntry<StatesForecastResponse>('/api/forecast/states')
      : null;
    if (cached) {
      setForecastData(cached);
      setForecastLoading(false);
      setForecastError(null);
      return;
    }

    const controller = new AbortController();
    setForecastLoading(true);
    setForecastError(null);

    fetchCachedApiJson<StatesForecastResponse>('/api/forecast/states', {
      signal: controller.signal,
      ttlMs: LIVE_CLIENT_TTL_MS,
      forceRefresh,
    })
      .then((res) => {
        if (!controller.signal.aborted) setForecastData(res);
      })
      .catch((err) => {
        if (isAbortError(err) || controller.signal.aborted) return;
        setForecastError(err instanceof Error ? err.message : 'Unable to load 50-state forecast');
      })
      .finally(() => {
        if (!controller.signal.aborted) setForecastLoading(false);
      });

    return () => controller.abort();
  }, [forecastSearchOpen, tempMapFilterEnabled, forecastRefreshTick]);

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

        const json = await fetchCachedApiJson<WeatherDatasetResponse>(
          `/api/states?${params.toString()}`,
          { signal: controller.signal, ttlMs, forceRefresh: opts.refresh },
        );
        if (controller.signal.aborted) return;

        const prevDataset = datasetRef.current;
        const nextIsStale = isStaleResponse(json);
        setErrorMsg(null);
        if (!opts.silent || !nextIsStale || json.fetchedAt !== prevDataset?.fetchedAt) {
          setDataset(json);
        }

        const pendingTimeline = pendingUrlTimelineRef.current;
        pendingUrlTimelineRef.current = null;

        if (pendingTimeline !== null) {
          const clampedIdx = clamp(
            pendingTimeline,
            0,
            Math.max(0, json.timelineHours.length - 1),
          );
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
    if (!isTimelinePlaying || !dataset?.timelineHours.length) return;
    const total = dataset.timelineHours.length;
    const loopStart = mode === 'live' ? clamp(liveNowIndex, 0, total - 1) : 0;
    const id = window.setInterval(() => {
      setTimelineIndex((prev) => {
        const next = prev + 1;
        return next >= total ? loopStart : next;
      });
    }, Math.round(520 / timelineSpeed));
    return () => window.clearInterval(id);
  }, [mode, isTimelinePlaying, dataset, timelineSpeed, liveNowIndex]);

  // Bucket historical radar anchor to 6h intervals to avoid refetching on every 1h frame step
  const radarAnchor = useMemo(() => {
    if (mode === 'live') return 'live';
    const ts = dataset?.timelineHours[timelineIndex];
    if (!ts) return `${startDate}T18:00:00Z`;
    const bucketHour = Math.floor(Number(ts.slice(11, 13)) / 6) * 6;
    return `${ts.slice(0, 11)}${String(bucketHour).padStart(2, '0')}:00:00Z`;
  }, [mode, dataset, timelineIndex, startDate]);

  const prevRadarRetryRef = useRef(radarRetryTick);

  useEffect(() => {
    const forceRefresh = radarRetryTick !== prevRadarRetryRef.current;
    prevRadarRetryRef.current = radarRetryTick;

    if (!showRadar) {
      setRadarFramesLoading(false);
      setRadarUnavailable(false);
      return;
    }
    if (mode === 'historical') {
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
        if (!controller.signal.aborted) setRadarFramesLoading(false);
      });

    return () => controller.abort();
  }, [showRadar, mode, radarAnchor, radarRetryTick]);

  useEffect(() => {
    if (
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
      setForecastSearchConfig((prev) => convertForecastSearchUnit(prev, unit, nextUnit));
    },
    [unit],
  );

  const handleSelectState = useCallback((code: string | null) => {
    setFocusedAlertId(null);
    setSelectedCode(code);
    setSelectedCity(code ? (STATE_BY_CODE[code]?.primaryCity ?? '') : '');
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

  const { data: stateDetail, loading: detailLoading } = useWeatherEndpoint<StateDetailResponse>(
    detailUrl,
    selectedCode,
    mode,
    refreshTick,
    'Unable to load state weather details',
  );
  stateDetailRef.current = stateDetail;

  const {
    data: stateCitiesWeather,
    loading: citiesLoading,
    error: citiesError,
  } = useWeatherEndpoint<StateCitiesWeatherResponse>(
    citiesUrl,
    selectedCode,
    mode,
    refreshTick,
    'Unable to load top 10 cities weather',
  );

  const enterHistorical = (start: string, end: string, preset?: HistoricalPreset) => {
    pendingUrlTimelineRef.current = null;
    if (mode !== 'historical') {
      setMode('historical');
      setShowWeatherFx(false);
      setDockExpanded(true);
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

  const handleSelectForecastSearchState = (code: string) => {
    setForecastSearchOpen(false);
    if (mode !== 'live') {
      handleModeChange('live');
    }
    handleSelectState(code);
  };

  const buildForecastExportFilter = (previewOffset: ForecastDayOffset): ExportFilterConfig | null => {
    if (!forecastData) return null;
    const evaluation = evaluateForecastSearch(
      forecastData,
      forecastSearchConfig,
      unit,
      new Date(),
      timeZoneMode,
    );
    const matchedCodes = evaluation.matches.map((m) => m.state.code);
    const mappedTempConditions = forecastSearchConfig.conditions
      .filter((c) => c.value.trim().length > 0)
      .map((c) => ({
        ...createTempCondition(c.operator, c.value),
        dayOffset: c.dayOffset,
        tempMetric: c.tempMetric,
      }));

    return {
      mode: 'temperature',
      tempSource: 'forecast',
      selectedCodes: matchedCodes,
      tempCombinator: forecastSearchConfig.combinator,
      tempConditions:
        mappedTempConditions.length > 0
          ? mappedTempConditions
          : [{ ...createTempCondition('gt', ''), dayOffset: previewOffset, tempMetric: 'max' }],
      forecastPreviewOffset: previewOffset,
    };
  };

  const handleExportFromForecastSearch = (previewOffset: ForecastDayOffset) => {
    const nextFilter = buildForecastExportFilter(previewOffset);
    if (!nextFilter) return;
    setTempMapEditorOpen(false);
    setExportFilter(nextFilter);
    setExportScope('custom');
    setForecastSearchOpen(false);
    setExportOpen(true);
  };

  const handleViewForecastSearchOnMap = (previewOffset: ForecastDayOffset) => {
    const nextFilter = buildForecastExportFilter(previewOffset);
    if (!nextFilter) return;
    setExportFilter(nextFilter);
    setMetric('temperature');
    setTempMapFilterEnabled(true);
    setTempMapEditorOpen(false);
    setForecastSearchOpen(false);
    handleSelectState(null);
    if (mode !== 'live') {
      handleModeChange('live');
    }
  };

  const handleClearTempMapFilter = useCallback(() => {
    setTempMapFilterEnabled(false);
    setTempMapEditorOpen(false);
    setExportFilter((prev) => ({
      ...prev,
      mode: 'temperature',
      tempSource: 'snapshot',
      tempConditions: [createTempCondition('gt', '')],
    }));
  }, []);

  const handleToggleTempMapFilter = useCallback(() => {
    if (tempMapFilterEnabled) {
      handleClearTempMapFilter();
      return;
    }
    setMetric('temperature');
    setTempMapFilterEnabled(true);
    setExportFilter((prev) => ({ ...prev, mode: 'temperature' }));
    const hasThreshold = exportFilter.tempConditions.some(
      (c) => parseTempThreshold(c.value) !== null,
    );
    setTempMapEditorOpen(!hasThreshold);
  }, [tempMapFilterEnabled, exportFilter.tempConditions, handleClearTempMapFilter]);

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
  const isMapForecastView = Boolean(filteredMapView?.forecastDetails);
  const mapDisplayStates = filteredMapView ? filteredMapView.states : (dataset?.states ?? {});
  const mapUseTimeline = isMapForecastView ? false : useTimeline;
  const mapTempRange = useMemo(
    () => (dataset ? getStatesTempRange(dataset.states, unit, timelineIndex, useTimeline) : null),
    [dataset, unit, timelineIndex, useTimeline],
  );
  const activeAlertsByState =
    mode === 'live' && !isForecastPreview && !isMapForecastView ? alertsData?.byState : undefined;
  const activeDetail = stateDetail?.code === selectedCode ? stateDetail : null;
  const activeCitiesWeather =
    detailedStateMode && selectedCode && stateCitiesWeather?.code === selectedCode
      ? stateCitiesWeather
      : null;
  const selectedAlerts = mode === 'live' && selectedCode ? alertsData?.byState[selectedCode] ?? [] : [];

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
    if (typeof window === 'undefined' || pendingUrlTimelineRef.current !== null || datasetMode !== mode) {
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
      window.history.replaceState(null, '', nextUrl);
    }
  }, [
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

    const triggerSilentRefresh = (resetBackoff = false) => {
      if (isLoadingRef.current || (typeof document !== 'undefined' && document.hidden)) return;
      lastAutoAttemptMsRef.current = Date.now();
      if (resetBackoff) {
        setStaleRetryAttempt(0);
      } else if (isStale) {
        setStaleRetryAttempt((n) => n + 1);
      }
      void loadDataset({ targetMode: 'live', silent: true });
    };

    const onOnline = () => {
      if (!isStale) return;
      if (Date.now() - lastAutoAttemptMsRef.current < MIN_VISIBILITY_RETRY_GAP_MS) return;
      triggerSilentRefresh(true);
    };
    window.addEventListener('online', onOnline);

    if (!tabVisible) {
      return () => window.removeEventListener('online', onOnline);
    }

    const liveAgeMs = (() => {
      const ms = Date.parse(liveDataset.fetchedAt);
      return Number.isFinite(ms) ? Math.max(0, Date.now() - ms) : 0;
    })();

    let nextAttempt = staleRetryAttempt;
    if (resumeRefreshNeededRef.current) {
      resumeRefreshNeededRef.current = false;
      const gapOk = Date.now() - lastAutoAttemptMsRef.current >= MIN_VISIBILITY_RETRY_GAP_MS;
      if (gapOk && (isStale || liveAgeMs >= LIVE_BACKGROUND_REFRESH_MS)) {
        nextAttempt = isStale ? 1 : staleRetryAttempt;
        triggerSilentRefresh(isStale);
      }
    }

    let timerId: number | undefined;
    if (isStale) {
      if (nextAttempt < MAX_STALE_AUTO_RETRIES) {
        timerId = window.setTimeout(
          () => triggerSilentRefresh(false),
          getStaleRetryDelayMs(nextAttempt),
        );
      }
    } else {
      const remainingMs =
        liveAgeMs < 24 * 60 * 60_000
          ? Math.max(60_000, LIVE_BACKGROUND_REFRESH_MS - liveAgeMs)
          : LIVE_BACKGROUND_REFRESH_MS;
      timerId = window.setTimeout(() => triggerSilentRefresh(false), remainingMs);
    }

    return () => {
      window.removeEventListener('online', onOnline);
      if (timerId !== undefined) window.clearTimeout(timerId);
    };
  }, [mode, liveDataset, isStale, staleRetryAttempt, tabVisible, loadDataset]);

  const handleRefresh = useCallback(() => {
    pendingUrlTimelineRef.current = null;
    setStaleRetryAttempt(0);
    setRefreshTick((t) => t + 1);
    void loadDataset({
      targetMode: mode,
      start: startDate,
      end: endDate,
      presetId: activePresetId,
      refresh: true,
    });
  }, [mode, startDate, endDate, activePresetId, loadDataset]);
  const aqUnavailable = Boolean(
    datasetMatch?.warnings?.includes('aq-unavailable') ||
      activeDetail?.warnings?.includes('aq-unavailable'),
  );
  const liveAlertsUnavailable = mode === 'live' && alertsUnavailable;

  const sourceLabel = datasetMatch
    ? mode === 'historical'
      ? datasetMatch.presetLabel ?? 'Historical Archive'
      : isStale
        ? 'Live Open-Meteo • Stale'
        : isPartialData
          ? 'Live Open-Meteo • Partial'
          : datasetMatch.cached
            ? 'Live Open-Meteo • Cached'
            : 'Live Open-Meteo • Fresh'
    : mode === 'live'
      ? 'Loading live 50-state weather...'
      : 'Loading 50-state archive...';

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
        onResetView={() => setMapResetTick((t) => t + 1)}
        canResetView={mapViewModified}
        onOpenExport={() => {
          setTempMapEditorOpen(false);
          if (tempMapFilterEnabled) {
            setExportScope('custom');
            setExportFilter((prev) => ({
              ...prev,
              mode: 'temperature',
              selectedCodes: Object.keys(mapDisplayStates),
            }));
          } else {
            setExportFilter((prev) =>
              prev.tempSource === 'forecast' ? { ...prev, tempSource: 'snapshot' } : prev,
            );
            setExportScope('national');
          }
          setExportOpen(true);
        }}
        onOpenForecastSearch={() => {
          setTempMapEditorOpen(false);
          setForecastSearchOpen(true);
        }}
        forecastSearchOpen={forecastSearchOpen}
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
          editorOpen={tempMapEditorOpen}
          onToggleEditor={() => setTempMapEditorOpen((v) => !v)}
          onCloseEditor={() => setTempMapEditorOpen(false)}
          filter={exportFilter}
          onUpdateFilter={(next) => setExportFilter({ ...next, mode: 'temperature' })}
          onClear={handleClearTempMapFilter}
          onEditForecastSearch={() => {
            if (exportFilter.tempSource === 'forecast') {
              setForecastSearchConfig(toForecastSearchConfig(exportFilter));
            }
            setTempMapEditorOpen(false);
            setForecastSearchOpen(true);
          }}
          matchedCount={filteredMapView.matchedCount}
          totalCount={filteredMapView.totalCount}
          filterSummary={filteredMapView.filterSummary}
          emptyReason={filteredMapView.emptyReason}
          unit={unit}
          tempRange={mapTempRange}
          forecast={forecastData}
          forecastLoading={forecastLoading}
          forecastDetails={filteredMapView.forecastDetails}
          timeZoneMode={timeZoneMode}
        />
      )}

      {dataset && (
        <ExtremesBar
          states={mapDisplayStates}
          unit={unit}
          timelineIndex={timelineIndex}
          useTimeline={mapUseTimeline}
          referenceTimestamp={activeReferenceTimestamp}
          onSelectState={handleSelectState}
          mode={mode}
          metric={metric}
          precipView={precipView}
          offsetForFilterBanner={tempMapFilterEnabled}
        />
      )}

      {errorMsg && (
        <div className="no-print fixed top-20 left-1/2 z-40 flex -translate-x-1/2 items-center gap-2.5 rounded-xl border border-rose-300 bg-rose-50 px-4 py-2 text-xs font-medium text-rose-700 shadow-md dark:border-rose-500/40 dark:bg-rose-950/90 dark:text-rose-200">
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

      <main className="no-print h-full w-full pt-16 pb-24">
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
            referenceTimestamp={activeReferenceTimestamp}
            selectedCode={selectedCode}
            onSelectState={handleSelectState}
            alertsByState={activeAlertsByState}
            alertPolygons={mode === 'live' ? alertsData?.featuresGeoJson : null}
            showAlertPolygons={
              mode === 'live' && !isForecastPreview && !isMapForecastView && showAlertPolygons
            }
            onSelectAlertPolygon={handleSelectAlertTarget}
            shortcutsEnabled={!exportOpen && !forecastSearchOpen}
            detailedStateMode={detailedStateMode}
            stateCitiesWeather={activeCitiesWeather}
            citiesLoading={citiesLoading}
            selectedCity={selectedCity || selectedMeta?.primaryCity || ''}
            onSelectCity={setSelectedCity}
            onZoomChange={setMapZoom}
            onViewModifiedChange={setMapViewModified}
            resetSignal={mapResetTick}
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
                })
              }
              className="rounded-xl bg-slate-900 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-slate-800 dark:bg-sky-500 dark:text-slate-950"
            >
              Retry
            </button>
          </div>
        )}
      </main>

      {selectedCode && selectedMeta && dataset?.states[selectedCode] && (
        <StateDrawer
          meta={selectedMeta}
          snapshot={dataset.states[selectedCode]!}
          detail={activeDetail}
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
        tempFilterOpen={tempMapEditorOpen}
        onToggleTempFilterEditor={() => setTempMapEditorOpen((v) => !v)}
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
          onCycleTimelineSpeed={() =>
            setTimelineSpeed((s) => (s === 1 ? 2 : s === 2 ? 4 : 1))
          }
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
        onClose={() => setExportOpen(false)}
        scope={exportScope}
        onScopeChange={setExportScope}
        format={exportFormat}
        onFormatChange={setExportFormat}
        filter={exportFilter}
        onFilterChange={setExportFilter}
        dataset={dataset}
        forecast={forecastData}
        detail={activeDetail}
        alerts={selectedAlerts}
        unit={unit}
        timelineIndex={timelineIndex}
        useTimeline={useTimeline}
        isDark={theme === 'dark'}
        timeZoneMode={timeZoneMode}
        mapContainerRef={mapContainerRef}
        onEditForecastSearch={() => {
          if (exportFilter.tempSource === 'forecast') {
            setForecastSearchConfig(toForecastSearchConfig(exportFilter));
          }
          setExportOpen(false);
          setForecastSearchOpen(true);
        }}
      />

      <ForecastSearchModal
        open={forecastSearchOpen}
        onClose={() => setForecastSearchOpen(false)}
        config={forecastSearchConfig}
        onConfigChange={setForecastSearchConfig}
        forecast={forecastData}
        isLoading={forecastLoading}
        error={forecastError}
        onRefresh={() => setForecastRefreshTick((t) => t + 1)}
        unit={unit}
        timeZoneMode={timeZoneMode}
        onSelectState={handleSelectForecastSearchState}
        onViewOnMap={handleViewForecastSearchOnMap}
        onExport={handleExportFromForecastSearch}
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
