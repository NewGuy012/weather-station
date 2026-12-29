import { useCallback, useEffect, useRef, useState } from 'react';
import type { AlertsResponse, WeatherDatasetResponse, WeatherMode } from '../../shared/types';
import { clamp, isStaleResponse, parseIsoMs } from '../../shared/units';
import {
  ApiRequestError,
  MAX_STALE_AUTO_RETRIES,
  fetchCachedApiJson,
  getStaleRetryDelayMs,
  isAbortError,
} from './apiClient';
import { findNearestTimelineIndex } from './time';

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

export interface LoadDatasetOptions {
  targetMode: WeatherMode;
  start?: string;
  end?: string;
  presetId?: string;
  refresh?: boolean;
  defaultFrame?: number;
  silent?: boolean;
}

export function useWeatherDataset(params: {
  mode: WeatherMode;
  initialLoadOpts: LoadDatasetOptions;
  pendingUrlTimelineRef: { current: number | null };
  liveForecastActiveRef: { current: boolean };
  onApplyTimeline: (idx: number | 'clamp', liveForecast: boolean, maxIdx: number) => void;
  onBeginForegroundLoad: () => void;
  onRecoveredFromStale: () => void;
}) {
  const {
    mode,
    initialLoadOpts,
    pendingUrlTimelineRef,
    liveForecastActiveRef,
    onApplyTimeline,
    onBeginForegroundLoad,
    onRecoveredFromStale,
  } = params;

  const [dataset, setDataset] = useState<WeatherDatasetResponse | null>(null);
  const [alertsData, setAlertsData] = useState<AlertsResponse | null>(null);
  const [alertsUnavailable, setAlertsUnavailable] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [tabVisible, setTabVisible] = useState(() =>
    typeof document === 'undefined' ? true : !document.hidden,
  );

  const datasetAbortRef = useRef<AbortController | null>(null);
  const datasetRef = useRef<WeatherDatasetResponse | null>(null);
  datasetRef.current = dataset;
  const isLoadingRef = useRef(isLoading);
  isLoadingRef.current = isLoading;
  const silentInFlightRef = useRef(false);
  const staleRetryAttemptRef = useRef(0);
  const lastAutoAttemptMsRef = useRef(0);
  const resumeRefreshNeededRef = useRef(false);
  const initialLoadOptsRef = useRef(initialLoadOpts);
  const callbacksRef = useRef({
    onApplyTimeline,
    onBeginForegroundLoad,
    onRecoveredFromStale,
  });
  callbacksRef.current = {
    onApplyTimeline,
    onBeginForegroundLoad,
    onRecoveredFromStale,
  };

  const resetStaleRetry = useCallback(() => {
    staleRetryAttemptRef.current = 0;
  }, []);

  const dismissError = useCallback(() => {
    setErrorMsg(null);
  }, []);

  const loadDataset = useCallback(
    async (opts: LoadDatasetOptions) => {
      // Coalesce overlapping silent refreshes instead of aborting an in-flight poll/resume fetch
      if (opts.silent && (isLoadingRef.current || silentInFlightRef.current)) return;
      if (opts.silent) {
        silentInFlightRef.current = true;
      } else {
        silentInFlightRef.current = false;
        datasetAbortRef.current?.abort();
      }
      const controller = new AbortController();
      datasetAbortRef.current = controller;

      if (!opts.silent) {
        setIsLoading(true);
        setErrorMsg(null);
        callbacksRef.current.onBeginForegroundLoad();
      }
      try {
        const query = new URLSearchParams({ mode: opts.targetMode });
        if (opts.targetMode === 'historical') {
          if (opts.presetId) query.set('preset', opts.presetId);
          if (opts.start) query.set('startDate', opts.start);
          if (opts.end) query.set('endDate', opts.end);
        }
        const alertsPromise =
          opts.targetMode === 'live'
            ? fetchCachedApiJson<AlertsResponse>('/api/alerts', {
                signal: controller.signal,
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

        const datasetUrl = `/api/states?${query.toString()}`;
        let json: WeatherDatasetResponse;
        try {
          json = await fetchCachedApiJson<WeatherDatasetResponse>(datasetUrl, {
            signal: controller.signal,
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
          });
        }
        if (controller.signal.aborted) return;

        const prevDataset = datasetRef.current;
        const nextIsStale = isStaleResponse(json);
        const shouldApply = !opts.silent || shouldApplySilentRefresh(prevDataset, json);
        setErrorMsg(null);
        if (shouldApply) {
          setDataset(json);
        }
        if (!nextIsStale) {
          staleRetryAttemptRef.current = 0;
        }

        const pendingTimeline = pendingUrlTimelineRef.current;
        pendingUrlTimelineRef.current = null;

        const maxIdx = Math.max(0, json.timelineHours.length - 1);
        if (!shouldApply) {
          await alertsPromise;
        } else if (pendingTimeline !== null) {
          const clampedIdx = clamp(pendingTimeline, 0, maxIdx);
          callbacksRef.current.onApplyTimeline(clampedIdx, opts.targetMode === 'live', maxIdx);
          if (opts.targetMode === 'live') await alertsPromise;
        } else if (opts.targetMode === 'historical') {
          const fallbackIdx =
            opts.defaultFrame ??
            Math.min(Math.floor(json.timelineHours.length / 2), json.timelineHours.length - 1);
          callbacksRef.current.onApplyTimeline(Math.max(0, fallbackIdx), false, maxIdx);
        } else if (opts.silent && liveForecastActiveRef.current) {
          callbacksRef.current.onApplyTimeline('clamp', true, maxIdx);
          await alertsPromise;
        } else {
          callbacksRef.current.onApplyTimeline(
            findNearestTimelineIndex(json.timelineHours, json.fetchedAt),
            false,
            maxIdx,
          );
          await alertsPromise;
        }

        if (opts.silent && !nextIsStale && isStaleResponse(prevDataset)) {
          callbacksRef.current.onRecoveredFromStale();
        }
      } catch (err) {
        if (!controller.signal.aborted && !isAbortError(err) && !opts.silent) {
          pendingUrlTimelineRef.current = null;
          const msg = err instanceof Error ? err.message : 'Unable to load weather dataset';
          setErrorMsg(
            datasetRef.current?.mode === opts.targetMode
              ? `${opts.targetMode === 'live' ? 'Live' : 'Archive'} refresh failed (${msg}) — showing last loaded snapshot.`
              : msg,
          );
        }
      } finally {
        if (opts.silent) silentInFlightRef.current = false;
        if (!controller.signal.aborted && !opts.silent) {
          setIsLoading(false);
        }
      }
    },
    [pendingUrlTimelineRef, liveForecastActiveRef],
  );

  useEffect(() => {
    void loadDataset(initialLoadOptsRef.current);
    return () => datasetAbortRef.current?.abort();
  }, [loadDataset]);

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

  const liveDataset = dataset && dataset.mode === 'live' ? dataset : null;
  const datasetMatch = dataset && dataset.mode === mode ? dataset : null;
  const isStale = isStaleResponse(datasetMatch);

  useEffect(() => {
    if (mode !== 'live' || !isStale) {
      staleRetryAttemptRef.current = 0;
    }
  }, [mode, isStale]);

  useEffect(() => {
    if (typeof window === 'undefined' || mode !== 'live' || !liveDataset) return;

    let cancelled = false;
    let timerId: number | undefined;

    const getLiveAgeMs = () => {
      const ms = parseIsoMs(datasetRef.current?.fetchedAt ?? liveDataset.fetchedAt);
      return ms !== null ? Math.max(0, Date.now() - ms) : 0;
    };

    const scheduleNext = (delayMs?: number) => {
      if (cancelled || (typeof document !== 'undefined' && document.hidden)) return;
      if (timerId !== undefined) window.clearTimeout(timerId);
      const current = datasetRef.current;
      const currentStale = current?.mode === 'live' && isStaleResponse(current);
      if (currentStale) {
        if (staleRetryAttemptRef.current >= MAX_STALE_AUTO_RETRIES) return;
        const wait = delayMs ?? getStaleRetryDelayMs(staleRetryAttemptRef.current);
        timerId = window.setTimeout(() => {
          void runSilentRefresh(false);
        }, wait);
        return;
      }
      const age = getLiveAgeMs();
      const wait =
        delayMs ??
        (age < 24 * 60 * 60_000
          ? Math.max(60_000, LIVE_BACKGROUND_REFRESH_MS - age)
          : LIVE_BACKGROUND_REFRESH_MS);
      timerId = window.setTimeout(() => {
        void runSilentRefresh(false);
      }, wait);
    };

    const runSilentRefresh = async (resetBackoff: boolean): Promise<void> => {
      if (
        cancelled ||
        isLoadingRef.current ||
        silentInFlightRef.current ||
        (typeof document !== 'undefined' && document.hidden)
      ) {
        scheduleNext();
        return;
      }
      lastAutoAttemptMsRef.current = Date.now();
      if (resetBackoff) {
        staleRetryAttemptRef.current = 0;
      } else if (datasetRef.current?.mode === 'live' && isStaleResponse(datasetRef.current)) {
        staleRetryAttemptRef.current += 1;
      }
      await loadDataset({ targetMode: 'live', silent: true });
      scheduleNext();
    };

    const onOnline = () => {
      const staleNow = datasetRef.current?.mode === 'live' && isStaleResponse(datasetRef.current);
      if (!staleNow && getLiveAgeMs() < LIVE_BACKGROUND_REFRESH_MS) return;
      if (Date.now() - lastAutoAttemptMsRef.current < MIN_VISIBILITY_RETRY_GAP_MS) return;
      void runSilentRefresh(staleNow);
    };
    window.addEventListener('online', onOnline);

    if (!tabVisible) {
      return () => {
        cancelled = true;
        window.removeEventListener('online', onOnline);
      };
    }

    if (resumeRefreshNeededRef.current) {
      resumeRefreshNeededRef.current = false;
      const gapOk = Date.now() - lastAutoAttemptMsRef.current >= MIN_VISIBILITY_RETRY_GAP_MS;
      if (gapOk && (isStale || getLiveAgeMs() >= LIVE_BACKGROUND_REFRESH_MS)) {
        void runSilentRefresh(isStale);
      } else {
        scheduleNext();
      }
    } else {
      scheduleNext();
    }

    return () => {
      cancelled = true;
      window.removeEventListener('online', onOnline);
      if (timerId !== undefined) window.clearTimeout(timerId);
    };
  }, [mode, liveDataset, isStale, tabVisible, loadDataset]);

  return {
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
  };
}
