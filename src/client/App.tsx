import {
  type Dispatch,
  type SetStateAction,
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { flushSync } from 'react-dom';
import { DEFAULT_HISTORICAL_PRESET, PRESET_BY_ID } from '../shared/presets';
import { STATE_BY_CODE, US_STATES } from '../shared/states';
import type {
  ColormapId,
  HistoricalPreset,
  MetricLayer,
  PrecipView,
  StateCitiesWeatherResponse,
  StateDetailResponse,
  StateWeatherSnapshot,
  StatesForecastResponse,
  TempUnit,
  ThemeMode,
  TimeZoneMode,
  WeatherAlert,
  WeatherMode,
} from '../shared/types';
import { clamp } from '../shared/units';
import { classifyStatesPhenomena, hasActiveMapFx } from '../shared/weatherPhenomena';
import { useWeatherEndpoint } from './utils/apiClient';
import type { ExportFormat, ExportScope } from './utils/exporters';
import {
  DEFAULT_EXPORT_FILTER,
  type ExportFilterConfig,
  type TempFilterSource,
  convertExportFilterUnit,
  resolveActiveTimestamp,
  resolveFilteredMapView,
} from './utils/tempSearch';
import type { ForecastDayOffset } from './utils/forecastSearch';
import { isEditableTarget } from './utils/mapViewport';
import { COLORMAP_BY_ID, getNextColormapId } from './utils/scales';
import { createTempCondition, parseTempThreshold } from './utils/tempConditions';
import { findNearestTimelineIndex } from './utils/time';
import { type ParsedUrlState, parseUrlState, serializeUrlState } from './utils/urlState';
import { useRadarController } from './utils/useRadarController';
import {
  getColdLoadRetryDelayMs,
  shouldApplySilentRefresh,
  useWeatherDataset,
} from './utils/useWeatherDataset';
import { BroadcastDock } from './components/BroadcastDock';
import { CircularProgress } from './components/CircularProgress';
import { DopplerRadarOverlay } from './components/DopplerRadarOverlay';
import { ExtremesBar } from './components/ExtremesBar';
import { MapCanvas } from './components/MapCanvas';
import { MapTempConditionsBar } from './components/MapTempConditionsBar';
import { MetricToolbar } from './components/MetricToolbar';
import { PrintSheet } from './components/PrintSheet';
import { StateDrawer } from './components/StateDrawer';
import { TopBar } from './components/TopBar';
import { WeatherEffectsOverlay } from './components/WeatherEffectsOverlay';
import { WindOverlay } from './components/WindOverlay';

const ExportModal = lazy(() =>
  import('./components/ExportModal').then((m) => ({ default: m.ExportModal })),
);
const TempConditionsModal = lazy(() =>
  import('./components/TempConditionsModal').then((m) => ({ default: m.TempConditionsModal })),
);
const AboutModal = lazy(() =>
  import('./components/AboutModal').then((m) => ({ default: m.AboutModal })),
);

export { getColdLoadRetryDelayMs, shouldApplySilentRefresh };

type ActiveModal = null | 'export' | 'tempConditions' | 'about' | 'aboutCities';

const serializeBool = (v: boolean) => (v ? '1' : '0');
const defaultSerialize = String;

function useStoredState<T>(
  key: string,
  parse: (saved: string | null) => T,
  serialize: (val: T) => string = defaultSerialize,
): [T, Dispatch<SetStateAction<T>>] {
  const [value, setValue] = useState<T>(() => {
    try {
      return parse(typeof window !== 'undefined' ? window.localStorage.getItem(key) : null);
    } catch {
      return parse(null);
    }
  });
  const valueRef = useRef(value);
  valueRef.current = value;

  // Persist only on explicit user changes so first-time visitors keep following OS preferences
  const setStoredValue = useCallback<Dispatch<SetStateAction<T>>>(
    (action) => {
      const next =
        typeof action === 'function' ? (action as (p: T) => T)(valueRef.current) : action;
      valueRef.current = next;
      setValue(next);
      try {
        window.localStorage.setItem(key, serialize(next));
      } catch {
        // Ignore storage failures in restricted browsing contexts
      }
    },
    [key, serialize],
  );

  return [value, setStoredValue];
}

const EMPTY_STATES: Record<string, StateWeatherSnapshot> = {};
const EMPTY_ALERTS: WeatherAlert[] = [];
const URL_SYNC_DEBOUNCE_MS = 250;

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
  const [unit, setUnit] = useStoredState<TempUnit>('ws-unit', (saved) =>
    saved === 'C' || saved === 'F' ? saved : 'F',
  );

  const [mode, setMode] = useState<WeatherMode>(initMode);
  const [showWeatherFx, setShowWeatherFx] = useState(
    () => initialUrl.showWeatherFx ?? initMode === 'live',
  );
  const [dockExpanded, setDockExpanded] = useState(
    () =>
      initMode === 'historical' || (initMode === 'live' && initialUrl.timelineIndex !== undefined),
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

  const [timelineIndex, setTimelineIndex] = useState(() => initialUrl.timelineIndex ?? 0);
  const [liveForecastActive, setLiveForecastActive] = useState(
    () => initMode === 'live' && initialUrl.timelineIndex !== undefined,
  );
  const [isTimelinePlaying, setIsTimelinePlaying] = useState(false);
  const [timelineSpeed, setTimelineSpeed] = useState(1);

  const [showWind, setShowWind] = useState(() => initialUrl.showWind ?? false);
  const [fxShowcase, setFxShowcase] = useState(false);
  const [showAlertPolygons, setShowAlertPolygons] = useState(
    () => initialUrl.showAlertPolygons ?? true,
  );
  const [activeModal, setActiveModal] = useState<ActiveModal>(null);
  const [exportScope, setExportScope] = useState<ExportScope>('national');
  const [exportFormat, setExportFormat] = useState<ExportFormat>('pdf');
  const [exportFilter, setExportFilter] = useState<ExportFilterConfig>(DEFAULT_EXPORT_FILTER);
  const [tempMapFilterEnabled, setTempMapFilterEnabled] = useState(false);
  const [forecastRefreshTick, setForecastRefreshTick] = useState(0);
  const [isPrinting, setIsPrinting] = useState(false);

  const exportOpen = activeModal === 'export';
  const tempConditionsOpen = activeModal === 'tempConditions';
  const aboutOpen = activeModal === 'about' || activeModal === 'aboutCities';
  const aboutPrimaryCitiesOpen = activeModal === 'aboutCities';

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onBeforePrint = () => flushSync(() => setIsPrinting(true));
    const onAfterPrint = () => setIsPrinting(false);
    window.addEventListener('beforeprint', onBeforePrint);
    window.addEventListener('afterprint', onAfterPrint);
    return () => {
      window.removeEventListener('beforeprint', onBeforePrint);
      window.removeEventListener('afterprint', onAfterPrint);
    };
  }, []);

  const mapContainerRef = useRef<HTMLDivElement | null>(null);
  const mapZoomRef = useRef(1);
  const handleMapZoomChange = useCallback((z: number) => {
    mapZoomRef.current = z;
  }, []);
  const liveForecastActiveRef = useRef(liveForecastActive);
  liveForecastActiveRef.current = liveForecastActive;
  const stateDetailRef = useRef<StateDetailResponse | null>(null);
  const pendingUrlTimelineRef = useRef<number | null>(initialUrl.timelineIndex ?? null);

  const handleApplyTimeline = useCallback(
    (idx: number | 'clamp', liveForecast: boolean, maxIdx: number) => {
      setLiveForecastActive(liveForecast);
      if (idx === 'clamp') {
        setTimelineIndex((prev) => clamp(prev, 0, maxIdx));
      } else {
        setTimelineIndex(idx);
      }
    },
    [],
  );

  const handleBeginForegroundLoad = useCallback(() => {
    setIsTimelinePlaying(false);
  }, []);

  const handleRecoveredFromStale = useCallback(() => {
    if (stateDetailRef.current) {
      setRefreshTick((t) => t + 1);
    }
  }, []);

  const {
    dataset,
    datasetMatch,
    liveDataset,
    alertsData,
    alertsUnavailable,
    isLoading,
    errorMsg,
    isStale,
    tabVisible,
    loadDataset,
    resetStaleRetry,
    dismissError,
  } = useWeatherDataset({
    mode,
    initialLoadOpts: {
      targetMode: initMode,
      start: initialUrl.startDate ?? DEFAULT_HISTORICAL_PRESET.startDate,
      end: initialUrl.endDate ?? DEFAULT_HISTORICAL_PRESET.endDate,
      presetId: initPresetId,
      defaultFrame: initPresetId ? PRESET_BY_ID[initPresetId]?.defaultFrameIndex : undefined,
    },
    pendingUrlTimelineRef,
    liveForecastActiveRef,
    onApplyTimeline: handleApplyTimeline,
    onBeginForegroundLoad: handleBeginForegroundLoad,
    onRecoveredFromStale: handleRecoveredFromStale,
  });

  const radar = useRadarController({
    initialShowRadar: initialUrl.showRadar ?? false,
    mode,
    dataset: datasetMatch,
    timelineIndex,
    startDate,
    tabVisible,
  });

  const selectedMeta = selectedCode ? (STATE_BY_CODE[selectedCode] ?? null) : null;

  useEffect(() => {
    document.documentElement.classList.toggle('dark', theme === 'dark');
    document.documentElement.classList.toggle('light', theme === 'light');
  }, [theme]);

  useEffect(() => {
    if (activeModal !== null) return;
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
  }, [activeModal, setColormap, setReverseColormap]);

  const needsForecastData =
    exportFilter.tempSource === 'forecast' &&
    (tempMapFilterEnabled ||
      tempConditionsOpen ||
      (exportOpen && exportScope === 'custom' && exportFilter.mode === 'temperature'));
  const forecastUrl = needsForecastData ? '/api/forecast/states' : null;
  const {
    data: forecastData,
    loading: forecastLoading,
    error: forecastError,
  } = useWeatherEndpoint<StatesForecastResponse>(forecastUrl, {
    refreshTick: forecastRefreshTick,
    fallbackError: 'Unable to load 50-state forecast',
    keepPrevious: () => true,
    clearOnNull: false,
  });

  const liveNowIndex = useMemo(
    () =>
      dataset?.mode === 'live'
        ? findNearestTimelineIndex(dataset.timelineHours, dataset.fetchedAt)
        : 0,
    [dataset],
  );

  useEffect(() => {
    if (!tabVisible || !isTimelinePlaying || !datasetMatch?.timelineHours.length) return;
    const total = datasetMatch.timelineHours.length;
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
  }, [tabVisible, mode, isTimelinePlaying, datasetMatch, timelineSpeed, liveNowIndex]);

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

  const {
    data: stateDetail,
    loading: detailLoading,
    error: detailError,
  } = useWeatherEndpoint<StateDetailResponse>(detailUrl, {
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
    refreshTick,
    fallbackError: 'Unable to load top 10 cities weather',
    keepPrevious: (prev) => prev.code === selectedCode,
  });

  const enterHistorical = useCallback(
    (start: string, end: string, preset?: HistoricalPreset) => {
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
    },
    [mode, tempMapFilterEnabled, exportFilter.tempSource, loadDataset],
  );

  const handleModeChange = useCallback(
    (nextMode: WeatherMode) => {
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
          activePresetId ? PRESET_BY_ID[activePresetId] : undefined,
        );
      }
    },
    [mode, startDate, endDate, activePresetId, enterHistorical, loadDataset],
  );

  const handleSelectTempConditionsState = (code: string, source: TempFilterSource) => {
    setActiveModal(null);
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

  const handleCloseModal = () => {
    const closing = activeModal;
    setActiveModal(null);
    if (closing === 'tempConditions' || closing === 'export') {
      reconcileTempMapFilter();
    }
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
      setActiveModal('tempConditions');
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

  const handleSelectPreset = useCallback(
    (presetId: string) => {
      const preset = PRESET_BY_ID[presetId];
      if (preset) enterHistorical(preset.startDate, preset.endDate, preset);
    },
    [enterHistorical],
  );

  const activeDataset = datasetMatch ?? dataset;
  const effectiveMode = activeDataset?.mode ?? mode;
  const isForecastPreview = effectiveMode === 'live' && liveForecastActive;
  const useTimeline = effectiveMode === 'historical' || isForecastPreview;
  const activeReferenceTimestamp = activeDataset
    ? resolveActiveTimestamp(activeDataset, timelineIndex, useTimeline)
    : undefined;

  const buildTempModeFilter = (previewOffset?: ForecastDayOffset): ExportFilterConfig => ({
    ...exportFilter,
    mode: 'temperature',
    ...(exportFilter.tempSource === 'forecast'
      ? { forecastPreviewOffset: previewOffset ?? exportFilter.forecastPreviewOffset ?? 3 }
      : {}),
  });

  const handleExportFromTempConditions = (previewOffset?: ForecastDayOffset) => {
    setExportFilter(buildTempModeFilter(previewOffset));
    setExportScope('custom');
    setActiveModal('export');
  };

  const handleViewTempConditionsOnMap = (previewOffset?: ForecastDayOffset) => {
    const nextFilter = buildTempModeFilter(previewOffset);
    setExportFilter(nextFilter);
    setMetric('temperature');
    setTempMapFilterEnabled(true);
    setActiveModal(null);
    handleSelectState(null);
    if (nextFilter.tempSource === 'forecast' && mode !== 'live') {
      handleModeChange('live');
    }
  };

  const forceForecastMapForExport =
    exportOpen &&
    exportFormat === 'png' &&
    exportScope === 'custom' &&
    exportFilter.mode === 'temperature' &&
    exportFilter.tempSource === 'forecast' &&
    Boolean(forecastData);

  const filteredMapView = useMemo(
    () =>
      (tempMapFilterEnabled || forceForecastMapForExport) && activeDataset
        ? resolveFilteredMapView(
            activeDataset,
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
      forceForecastMapForExport,
      activeDataset,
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
    !forceForecastMapForExport &&
    (exportScope !== 'custom' || exportFilter.mode === 'states');
  const isMapForecastView = Boolean(!useUnfilteredForExport && filteredMapView?.forecastDetails);
  const mapDisplayStates =
    !useUnfilteredForExport && filteredMapView
      ? filteredMapView.states
      : (activeDataset?.states ?? EMPTY_STATES);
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
      activeDataset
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
      activeDataset,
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
    if (!showWeatherFx || !activeDataset || fxShowcase) return 0;
    let count = 0;
    for (const p of Object.values(statePhenomena)) {
      if (hasActiveMapFx(p.phenomenon, metric)) count++;
    }
    return count;
  }, [showWeatherFx, activeDataset, fxShowcase, statePhenomena, metric]);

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
    const timerId = window.setTimeout(() => {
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
        showRadar: radar.showRadar,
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
    }, URL_SYNC_DEBOUNCE_MS);
    return () => window.clearTimeout(timerId);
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
    radar.showRadar,
    showWind,
    showWeatherFx,
    showAlertPolygons,
    timelineIndex,
    liveForecastActive,
  ]);

  const activeLiveTimestamp = liveDataset?.fetchedAt;
  const isPartialData = Boolean(datasetMatch?.warnings?.includes('partial-data'));

  const handleRefresh = useCallback(() => {
    pendingUrlTimelineRef.current = null;
    resetStaleRetry();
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
  }, [mode, startDate, endDate, activePresetId, forecastUrl, loadDataset, resetStaleRetry]);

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
  const selectedSnapshot = selectedCode ? activeDataset?.states[selectedCode] : undefined;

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
            setExportFilter((prev) => ({ ...prev, mode: 'temperature' }));
          } else {
            setExportScope('national');
          }
          setActiveModal('export');
        }}
        exportOpen={exportOpen}
        onOpenTempConditions={() => setActiveModal('tempConditions')}
        tempConditionsOpen={tempConditionsOpen}
        onOpenAbout={() => setActiveModal('about')}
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

      {activeDataset && tempMapFilterEnabled && filteredMapView && (
        <MapTempConditionsBar
          modalOpen={tempConditionsOpen}
          onOpenModal={() => setActiveModal('tempConditions')}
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

      {activeDataset && (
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
        <div
          role="alert"
          className="print:hidden fixed top-20 left-1/2 z-40 flex -translate-x-1/2 items-center gap-2.5 rounded-xl border border-rose-300 bg-rose-50 px-4 py-2 text-xs font-medium text-rose-700 shadow-md dark:border-rose-500/40 dark:bg-rose-950/90 dark:text-rose-200"
        >
          <span>{errorMsg}</span>
          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={handleRefresh}
              disabled={isLoading}
              className="rounded-lg border border-rose-300 bg-white px-2.5 py-1 text-[11px] font-semibold text-rose-700 transition hover:bg-rose-100 disabled:opacity-50 dark:border-rose-400/40 dark:bg-rose-900/60 dark:text-rose-100 dark:hover:bg-rose-900"
            >
              Retry
            </button>
            {mode === 'live' && (
              <button
                type="button"
                onClick={() => handleModeChange('historical')}
                className="rounded-lg bg-rose-600 px-2.5 py-1 text-[11px] font-semibold text-white transition hover:bg-rose-500 dark:bg-rose-500 dark:text-slate-950"
              >
                Switch to Historical Archive
              </button>
            )}
            <button
              type="button"
              onClick={dismissError}
              aria-label="Dismiss error"
              className="rounded-lg px-2 py-1 text-[11px] font-semibold text-rose-700 transition hover:bg-rose-100 dark:text-rose-200 dark:hover:bg-rose-900/60"
            >
              Dismiss
            </button>
          </div>
        </div>
      )}

      <main className="print:hidden h-full w-full pt-16 pb-24">
        {activeDataset ? (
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
            shortcutsEnabled={activeModal === null}
            detailedStateMode={detailedStateMode}
            stateCitiesWeather={activeCitiesWeather}
            citiesLoading={citiesLoading}
            selectedCity={selectedCity || selectedMeta?.primaryCity || ''}
            onSelectCity={setSelectedCity}
            onZoomChange={handleMapZoomChange}
            offsetForTopBanner={tempMapFilterEnabled || Boolean(errorMsg)}
            showWeatherFx={showWeatherFx}
            statePhenomena={statePhenomena}
            mapContainerRef={mapContainerRef}
            overlays={
              <>
                <DopplerRadarOverlay
                  visible={radar.showRadar}
                  mode={mode}
                  frames={radar.radarFrames}
                  activeFrameIndex={radar.radarFrameIndex}
                  isPlaying={radar.isRadarPlaying}
                  opacity={radar.radarOpacity}
                  fallback={radar.radarFallback}
                  retryTick={radar.radarRetryTick}
                  onLoadingChange={radar.setRadarImageLoading}
                  onUnavailableChange={radar.setRadarUnavailable}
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
                  zoomRef={mapZoomRef}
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
              onClick={handleRefresh}
              className="rounded-xl bg-slate-900 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-slate-800 dark:bg-sky-500 dark:text-slate-950"
            >
              Retry
            </button>
          </div>
        )}
      </main>

      {activeDataset && selectedCode && selectedMeta && selectedSnapshot && (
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
          timelineTotal={activeDataset.timelineHours.length}
          useTimeline={useTimeline}
          activeTimelineIso={useTimeline ? activeDataset.timelineHours[timelineIndex] : undefined}
          referenceTimestamp={activeReferenceTimestamp}
          selectedCity={selectedCity || selectedMeta.primaryCity}
          onSelectCity={setSelectedCity}
          onPrintState={() => {
            setExportScope('state');
            setExportFormat('pdf');
            setActiveModal('export');
          }}
          onClose={() => handleSelectState(null)}
          detailedStateMode={detailedStateMode}
          onToggleDetailedStateMode={() => setDetailedStateMode((v) => !v)}
          citiesWeather={activeCitiesWeather}
          citiesLoading={citiesLoading}
          citiesError={citiesError}
          focusedAlertId={focusedAlertId}
          dismissEnabled={activeModal === null}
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
        showRadar={radar.showRadar}
        onToggleRadar={() => {
          const next = !radar.showRadar;
          radar.setShowRadar(next);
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
        onToggleTempFilterEditor={() =>
          setActiveModal((m) => (m === 'tempConditions' ? null : 'tempConditions'))
        }
        onOpenPrimaryCities={() => setActiveModal('aboutCities')}
      />

      {activeDataset && (
        <BroadcastDock
          mode={mode}
          timelineHours={activeDataset.timelineHours}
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
          showRadar={radar.showRadar}
          radarFrames={radar.radarFrames}
          radarFrameIndex={radar.radarFrameIndex}
          onRadarFrameChange={(idx) => {
            radar.setIsRadarPlaying(false);
            radar.setRadarFrameIndex(idx);
          }}
          isRadarPlaying={radar.isRadarPlaying}
          onToggleRadarPlay={() => radar.setIsRadarPlaying((p) => !p)}
          radarOpacity={radar.radarOpacity}
          onRadarOpacityChange={radar.setRadarOpacity}
          radarLoading={radar.radarLoading}
          radarFallback={radar.radarFallback}
          radarUnavailable={radar.radarUnavailable}
          onRetryRadar={radar.retryRadar}
          showWeatherFx={showWeatherFx}
          fxShowcase={fxShowcase}
          onToggleFxShowcase={() => setFxShowcase((v) => !v)}
          activeFxCount={activeFxCount}
          expanded={dockExpanded}
          onToggleExpanded={() => setDockExpanded((v) => !v)}
          timeZoneMode={timeZoneMode}
        />
      )}

      <Suspense fallback={null}>
        {exportOpen && (
          <ExportModal
            open
            onClose={handleCloseModal}
            scope={exportScope}
            onScopeChange={setExportScope}
            format={exportFormat}
            onFormatChange={setExportFormat}
            filter={exportFilter}
            onFilterChange={setExportFilter}
            dataset={activeDataset}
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
            onOpenTempConditions={() => setActiveModal('tempConditions')}
          />
        )}

        {tempConditionsOpen && (
          <TempConditionsModal
            open
            onClose={handleCloseModal}
            filter={exportFilter}
            onFilterChange={setExportFilter}
            dataset={activeDataset}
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
              setActiveModal(null);
              handleClearTempMapFilter();
            }}
            onSelectState={handleSelectTempConditionsState}
            onViewOnMap={handleViewTempConditionsOnMap}
            onExport={handleExportFromTempConditions}
          />
        )}

        {aboutOpen && (
          <AboutModal
            open
            onClose={() => setActiveModal(null)}
            initialPrimaryCitiesOpen={aboutPrimaryCitiesOpen}
            onSelectState={handleSelectState}
          />
        )}
      </Suspense>

      {(exportOpen || isPrinting) && (
        <PrintSheet
          scope={
            exportOpen
              ? exportScope
              : selectedCode && activeDetail
                ? 'state'
                : tempMapFilterEnabled
                  ? 'custom'
                  : 'national'
          }
          filter={
            !exportOpen && tempMapFilterEnabled
              ? { ...exportFilter, mode: 'temperature' }
              : exportFilter
          }
          dataset={activeDataset}
          forecast={forecastData}
          detail={activeDetail}
          alerts={selectedAlerts}
          unit={unit}
          timelineIndex={timelineIndex}
          useTimeline={useTimeline}
          timeZoneMode={timeZoneMode}
        />
      )}
    </div>
  );
}
