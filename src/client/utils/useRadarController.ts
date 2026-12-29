import { useEffect, useMemo, useState } from 'react';
import { buildHistoricalRadarFrames } from '../../shared/radar';
import type {
  RadarFrame,
  RadarFramesResponse,
  WeatherDatasetResponse,
  WeatherMode,
} from '../../shared/types';
import { useWeatherEndpoint } from './apiClient';

const EMPTY_RADAR_FRAMES: RadarFrame[] = [];

export function useRadarController(params: {
  initialShowRadar: boolean;
  mode: WeatherMode;
  dataset: WeatherDatasetResponse | null;
  timelineIndex: number;
  startDate: string;
  tabVisible: boolean;
}) {
  const { initialShowRadar, mode, dataset, timelineIndex, startDate, tabVisible } = params;

  const [showRadar, setShowRadar] = useState(initialShowRadar);
  const [radarFrameIndex, setRadarFrameIndex] = useState(0);
  const [isRadarPlaying, setIsRadarPlaying] = useState(true);
  const [radarOpacity, setRadarOpacity] = useState(0.75);
  const [radarImageLoading, setRadarImageLoading] = useState(false);
  const [radarUnavailable, setRadarUnavailable] = useState(false);
  const [radarRetryTick, setRadarRetryTick] = useState(0);

  // Bucket historical radar anchor to 6h intervals to avoid refetching on every 1h frame step
  const radarAnchor = useMemo(() => {
    if (mode === 'live') return 'live';
    const ts = dataset?.timelineHours[timelineIndex];
    if (!ts) return `${startDate}T18:00:00Z`;
    const bucketHour = Math.floor(Number(ts.slice(11, 13)) / 6) * 6;
    return `${ts.slice(0, 11)}${String(bucketHour).padStart(2, '0')}:00:00Z`;
  }, [mode, dataset, timelineIndex, startDate]);

  const liveFramesUrl = showRadar && mode === 'live' ? '/api/radar/frames?mode=live' : null;
  const {
    data: liveFramesData,
    loading: radarFramesLoading,
    error: liveFramesError,
  } = useWeatherEndpoint<RadarFramesResponse>(liveFramesUrl, {
    refreshTick: radarRetryTick,
    fallbackError: 'Unable to load radar frames',
    keepPrevious: (prev) => prev.source === 'noaa-mrms',
  });

  const historicalFrames = useMemo(
    () =>
      showRadar && mode === 'historical' ? buildHistoricalRadarFrames(radarAnchor, 12).frames : [],
    [showRadar, mode, radarAnchor],
  );

  const radarFrames = useMemo(
    () =>
      mode === 'historical' ? historicalFrames : (liveFramesData?.frames ?? EMPTY_RADAR_FRAMES),
    [mode, historicalFrames, liveFramesData],
  );
  const radarFallback =
    mode === 'live' &&
    Boolean(liveFramesData?.fallback || liveFramesData?.warnings?.includes('radar-fallback'));
  const framesUnavailable =
    showRadar &&
    mode === 'live' &&
    !radarFramesLoading &&
    (Boolean(liveFramesError) || (liveFramesData !== null && liveFramesData.frames.length === 0));
  const combinedUnavailable = showRadar && (framesUnavailable || radarUnavailable);

  useEffect(() => {
    if (radarFrames.length > 0) {
      setRadarFrameIndex(radarFrames.length - 1);
    } else {
      setRadarFrameIndex(0);
    }
  }, [radarFrames]);

  useEffect(() => {
    if (!showRadar) setRadarUnavailable(false);
  }, [showRadar]);

  useEffect(() => {
    if (
      !tabVisible ||
      !showRadar ||
      !isRadarPlaying ||
      radarFramesLoading ||
      combinedUnavailable ||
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
    combinedUnavailable,
    radarImageLoading,
    radarFrames.length,
  ]);

  return {
    showRadar,
    setShowRadar,
    radarFrames,
    radarFrameIndex,
    setRadarFrameIndex,
    isRadarPlaying,
    setIsRadarPlaying,
    radarOpacity,
    setRadarOpacity,
    radarLoading: radarFramesLoading || radarImageLoading,
    radarFallback,
    radarUnavailable: combinedUnavailable,
    radarRetryTick,
    retryRadar: () => setRadarRetryTick((t) => t + 1),
    setRadarImageLoading,
    setRadarUnavailable,
  };
}
