import {
  ChevronDown,
  ChevronUp,
  CloudRain,
  Pause,
  Play,
  Radar,
  RefreshCw,
  SkipBack,
  SkipForward,
  Sparkles,
} from './Icons';
import type { RadarFrame, TimeZoneMode, WeatherMode } from '../../shared/types';
import {
  formatRelativeHoursOffset,
  formatTimeOnlyLabel,
  formatTimestampLabel,
} from '../utils/time';

interface BroadcastDockProps {
  mode: WeatherMode;
  timelineHours: string[];
  timelineIndex: number;
  onTimelineChange: (idx: number) => void;
  isTimelinePlaying: boolean;
  onToggleTimelinePlay: () => void;
  timelineSpeed: number;
  onCycleTimelineSpeed: () => void;
  isForecastPreview?: boolean;
  liveReferenceTime?: string;
  onResetToLiveNow?: () => void;
  showRadar: boolean;
  radarFrames: RadarFrame[];
  radarFrameIndex: number;
  onRadarFrameChange: (idx: number) => void;
  isRadarPlaying: boolean;
  onToggleRadarPlay: () => void;
  radarOpacity: number;
  onRadarOpacityChange: (op: number) => void;
  radarLoading: boolean;
  radarFallback?: boolean;
  radarUnavailable?: boolean;
  onRetryRadar?: () => void;
  showWeatherFx?: boolean;
  fxShowcase?: boolean;
  onToggleFxShowcase?: () => void;
  activeFxCount?: number;
  expanded?: boolean;
  onToggleExpanded?: () => void;
  timeZoneMode?: TimeZoneMode;
}

export function BroadcastDock({
  mode,
  timelineHours,
  timelineIndex,
  onTimelineChange,
  isTimelinePlaying,
  onToggleTimelinePlay,
  timelineSpeed,
  onCycleTimelineSpeed,
  isForecastPreview = false,
  liveReferenceTime,
  onResetToLiveNow,
  showRadar,
  radarFrames,
  radarFrameIndex,
  onRadarFrameChange,
  isRadarPlaying,
  onToggleRadarPlay,
  radarOpacity,
  onRadarOpacityChange,
  radarLoading,
  radarFallback = false,
  radarUnavailable = false,
  onRetryRadar,
  showWeatherFx = false,
  fxShowcase = false,
  onToggleFxShowcase,
  activeFxCount = 0,
  expanded,
  onToggleExpanded,
  timeZoneMode = 'local',
}: BroadcastDockProps) {
  const isExpanded = expanded ?? mode === 'historical';
  const handleToggleExpanded = () => onToggleExpanded?.();

  const hasTimeline = timelineHours.length > 1;
  const isLive = mode === 'live';
  const isLivePreview = isLive && isForecastPreview;
  const activeTimelineIso = timelineHours[timelineIndex];
  const liveOffsetLabel = isLive
    ? formatRelativeHoursOffset(activeTimelineIso, liveReferenceTime)
    : null;
  const activeRadarFrame = radarFrames[radarFrameIndex];
  const radarLabel = activeRadarFrame
    ? activeRadarFrame.timestamp
      ? formatTimeOnlyLabel(activeRadarFrame.timestamp, timeZoneMode)
      : activeRadarFrame.label
    : 'Syncing...';

  if (!hasTimeline && !showRadar && !showWeatherFx) return null;

  if (!isExpanded) {
    const showScrubbedTime = isLive
      ? isLivePreview || isTimelinePlaying
      : isTimelinePlaying || timelineIndex > 0;
    const collapsedTimelineLabel = isLive
      ? showScrubbedTime
        ? `${liveOffsetLabel && liveOffsetLabel !== 'Now' ? `${liveOffsetLabel} · ` : ''}${formatTimestampLabel(activeTimelineIso, timeZoneMode)}`
        : '72h Forecast'
      : showScrubbedTime
        ? formatTimestampLabel(activeTimelineIso, timeZoneMode)
        : 'Archive Sweep';

    return (
      <div className="print:hidden pointer-events-none fixed inset-x-0 bottom-3 z-20 flex justify-center px-3">
        <button
          type="button"
          onClick={handleToggleExpanded}
          aria-expanded={false}
          aria-label={
            hasTimeline
              ? isLive
                ? 'Expand 72-hour forecast, radar, and Weather FX controls'
                : 'Expand archive playback, radar, and Weather FX controls'
              : 'Expand radar and Weather FX controls'
          }
          title={
            hasTimeline
              ? isLive
                ? 'Expand 72-hour forecast & Weather FX dock'
                : 'Expand playback & Weather FX dock'
              : 'Expand radar & Weather FX dock'
          }
          className="pointer-events-auto flex items-center gap-2 rounded-full border border-slate-200/80 bg-white/90 px-3.5 py-1.5 text-xs font-medium text-slate-700 shadow-lg backdrop-blur-md transition hover:bg-white dark:border-slate-700/60 dark:bg-slate-900/90 dark:text-slate-200 dark:hover:bg-slate-800"
        >
          {showWeatherFx && (
            <span className="flex items-center gap-1">
              <CloudRain size={13} className="text-indigo-500 dark:text-indigo-400" />
              {fxShowcase ? (
                <span className="rounded-full bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800 dark:bg-amber-500/20 dark:text-amber-300">
                  FX Showcase
                </span>
              ) : (
                <span className="tabular-nums text-[11px] font-semibold text-slate-800 dark:text-slate-100">
                  {activeFxCount > 0 ? `${activeFxCount} FX` : 'Weather FX'}
                </span>
              )}
            </span>
          )}

          {showRadar && (
            <>
              {showWeatherFx && (
                <span aria-hidden="true" className="text-slate-300 dark:text-slate-600">
                  •
                </span>
              )}
              <span className="flex items-center gap-1 text-sky-600 dark:text-sky-400">
                <Radar size={12} />
                <span className="text-[11px] font-semibold">Radar</span>
              </span>
            </>
          )}

          {hasTimeline && (
            <>
              {(showWeatherFx || showRadar) && (
                <span aria-hidden="true" className="text-slate-300 dark:text-slate-600">
                  •
                </span>
              )}
              <span
                className={`tabular-nums text-[11px] ${
                  isLivePreview
                    ? 'font-semibold text-sky-600 dark:text-sky-400'
                    : 'text-slate-500 dark:text-slate-400'
                }`}
              >
                {collapsedTimelineLabel}
              </span>
            </>
          )}

          <ChevronUp size={13} className="text-slate-400" />
        </button>
      </div>
    );
  }

  const topSection = showWeatherFx ? 'fx' : showRadar ? 'radar' : 'timeline';
  const timelineLabel = formatTimestampLabel(activeTimelineIso, timeZoneMode);
  const collapseBtn = (
    <button
      type="button"
      onClick={handleToggleExpanded}
      aria-expanded={true}
      aria-label="Collapse playback dock"
      title="Collapse dock"
      className="rounded-lg p-1 text-slate-400 transition hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200"
    >
      <ChevronDown size={14} />
    </button>
  );

  return (
    <div className="print:hidden pointer-events-none fixed inset-x-0 bottom-3 z-20 flex justify-center px-3">
      <div className="ws-glass pointer-events-auto flex w-full max-w-[540px] flex-col gap-2 px-3.5 py-2.5 shadow-lg">
        {showWeatherFx && (
          <div
            className={`flex flex-wrap items-center justify-between gap-2 text-xs ${
              showRadar || hasTimeline ? 'border-b border-slate-100 pb-2 dark:border-slate-800' : ''
            }`}
          >
            <div className="flex items-center gap-1.5">
              <CloudRain size={13} className="text-indigo-500 dark:text-indigo-400" />
              <span className="font-semibold text-slate-800 dark:text-slate-100">Weather FX</span>
              {fxShowcase ? (
                <span className="rounded-full bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800 dark:bg-amber-500/20 dark:text-amber-300">
                  Preview Showcase
                </span>
              ) : (
                <span className="tabular-nums text-[10px] text-slate-500 dark:text-slate-400">
                  {activeFxCount > 0 ? `${activeFxCount} active` : 'Clear skies'}
                </span>
              )}
            </div>

            <div className="flex items-center gap-1.5">
              {onToggleFxShowcase && (
                <button
                  type="button"
                  onClick={onToggleFxShowcase}
                  aria-pressed={fxShowcase}
                  title="Preview all weather animations across US regions for testing"
                  className={`flex items-center gap-1 rounded-lg px-2 py-1 text-[10px] font-semibold transition ${
                    fxShowcase
                      ? 'bg-amber-500 text-white shadow-xs dark:bg-amber-400 dark:text-slate-950'
                      : 'border border-slate-200 bg-white text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700'
                  }`}
                >
                  <Sparkles size={11} />
                  <span>FX Showcase</span>
                </button>
              )}
              {topSection === 'fx' && collapseBtn}
            </div>
          </div>
        )}

        {showRadar && (
          <div
            className={`flex flex-col gap-1.5 ${
              hasTimeline ? 'border-b border-slate-100 pb-2 dark:border-slate-800' : ''
            }`}
          >
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex min-w-0 items-center gap-1.5">
                <button
                  type="button"
                  disabled={radarUnavailable}
                  onClick={onToggleRadarPlay}
                  aria-label={isRadarPlaying ? 'Pause radar' : 'Play radar'}
                  className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-sky-600 text-white hover:bg-sky-500 disabled:cursor-not-allowed disabled:opacity-45 dark:bg-sky-500 dark:text-slate-950"
                >
                  {isRadarPlaying ? <Pause size={13} /> : <Play size={13} />}
                </button>
                <div className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5">
                  <Radar
                    size={13}
                    className={`shrink-0 ${radarUnavailable ? 'text-amber-500' : 'text-sky-500'}`}
                  />
                  <span className="whitespace-nowrap font-semibold text-slate-800 dark:text-slate-100">
                    {mode === 'live' ? 'NOAA MRMS Radar' : 'NEXRAD Archive'}
                  </span>
                  {isLivePreview && (
                    <span
                      title="Radar remains live at current time while previewing forecast hours"
                      className="rounded bg-slate-100 px-1 py-0.5 text-[9.5px] font-medium text-slate-500 dark:bg-slate-800 dark:text-slate-400"
                    >
                      Now
                    </span>
                  )}
                  {radarLoading && !radarUnavailable && (
                    <span className="whitespace-nowrap text-[10px] text-sky-600 dark:text-sky-400">
                      Loading...
                    </span>
                  )}
                  {radarFallback && !radarUnavailable && !radarLoading && (
                    <span
                      title="NOAA GetCapabilities timed out; probing estimated 5-minute frames"
                      className="whitespace-nowrap text-[10px] text-amber-600 dark:text-amber-400"
                    >
                      Est. frames
                    </span>
                  )}
                  {radarUnavailable && (
                    <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-[10px] font-medium text-amber-600 dark:text-amber-400">
                      <span>Radar unavailable</span>
                      {onRetryRadar && (
                        <button
                          type="button"
                          onClick={onRetryRadar}
                          className="inline-flex shrink-0 items-center gap-0.5 rounded border border-amber-300 bg-amber-50 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800 hover:bg-amber-100 dark:border-amber-500/40 dark:bg-amber-950/50 dark:text-amber-200 dark:hover:bg-amber-900/50"
                        >
                          <RefreshCw size={10} />
                          <span>Retry</span>
                        </button>
                      )}
                    </span>
                  )}
                </div>
              </div>

              {(!radarUnavailable || !showWeatherFx) && (
                <div className="flex shrink-0 items-center gap-2">
                  {!radarUnavailable && (
                    <>
                      <span className="tabular-nums text-[11px] font-medium text-slate-500 dark:text-slate-400">
                        {radarLabel}
                      </span>
                      <label className="flex items-center gap-1 text-[10px] text-slate-400">
                        <span>Opacity</span>
                        <input
                          type="range"
                          min={0.25}
                          max={0.95}
                          step={0.05}
                          value={radarOpacity}
                          onChange={(e) => onRadarOpacityChange(Number(e.target.value))}
                          className="w-14 accent-sky-500"
                        />
                      </label>
                    </>
                  )}
                  {topSection === 'radar' && collapseBtn}
                </div>
              )}
            </div>

            {radarFrames.length > 1 && (
              <div className="flex items-center gap-2">
                <input
                  type="range"
                  aria-label="Radar frame timeline"
                  aria-valuetext={radarLabel}
                  min={0}
                  max={radarFrames.length - 1}
                  value={Math.min(radarFrameIndex, radarFrames.length - 1)}
                  onChange={(e) => onRadarFrameChange(Number(e.target.value))}
                  className="h-1.5 flex-1 cursor-pointer accent-sky-500"
                />
                <div className="hidden items-center gap-1 text-[9px] text-slate-400 sm:flex">
                  <span>Lt</span>
                  <div
                    className="h-1.5 w-16 rounded-full"
                    style={{
                      background:
                        'linear-gradient(to right, #38bdf8, #22c55e, #facc15, #f97316, #ef4444, #a855f7)',
                    }}
                  />
                  <span>Hvy</span>
                </div>
              </div>
            )}
          </div>
        )}

        {hasTimeline && (
          <div className="flex flex-col gap-1.5">
            <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 text-[11px]">
              <div className="flex min-w-0 items-center gap-1.5 whitespace-nowrap">
                <span className="font-medium text-slate-600 dark:text-slate-300">
                  {isLive ? 'Forecast Sweep' : 'Archive Sweep'}
                </span>
                {isLive &&
                  onResetToLiveNow &&
                  (isLivePreview ? (
                    <button
                      type="button"
                      onClick={onResetToLiveNow}
                      title="Snap back to live current observations"
                      className="shrink-0 rounded-md bg-sky-600 px-1.5 py-0.5 text-[10px] font-semibold text-white transition hover:bg-sky-500 dark:bg-sky-500 dark:text-slate-950 dark:hover:bg-sky-400"
                    >
                      Now
                    </button>
                  ) : (
                    <span className="inline-flex shrink-0 items-center gap-1 rounded-md bg-emerald-500/10 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300">
                      <span
                        aria-hidden="true"
                        className="h-1.5 w-1.5 rounded-full bg-emerald-500"
                      />
                      <span>Live Now</span>
                    </span>
                  ))}
              </div>

              <div className="flex shrink-0 items-center gap-1.5 whitespace-nowrap">
                <span className="flex items-center gap-1.5 tabular-nums font-semibold text-slate-900 dark:text-white">
                  {isLivePreview && liveOffsetLabel && liveOffsetLabel !== 'Now' && (
                    <span className="rounded bg-sky-500/12 px-1 py-0.5 text-[10px] font-semibold text-sky-700 dark:bg-sky-400/15 dark:text-sky-300">
                      {liveOffsetLabel}
                    </span>
                  )}
                  <span>{timelineLabel}</span>
                </span>
                {topSection === 'timeline' && collapseBtn}
              </div>
            </div>

            <div className="flex items-center gap-2">
              <div className="flex shrink-0 items-center gap-1">
                <button
                  type="button"
                  onClick={() => onTimelineChange(Math.max(0, timelineIndex - 1))}
                  aria-label="Previous time step"
                  className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800"
                >
                  <SkipBack size={13} />
                </button>
                <button
                  type="button"
                  onClick={onToggleTimelinePlay}
                  aria-label={
                    isTimelinePlaying ? 'Pause weather animation' : 'Play weather animation'
                  }
                  className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-slate-900 text-white hover:bg-slate-800 dark:bg-slate-100 dark:text-slate-900"
                >
                  {isTimelinePlaying ? <Pause size={13} /> : <Play size={13} />}
                </button>
                <button
                  type="button"
                  onClick={() =>
                    onTimelineChange(Math.min(timelineHours.length - 1, timelineIndex + 1))
                  }
                  aria-label="Next time step"
                  className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800"
                >
                  <SkipForward size={13} />
                </button>
              </div>

              <input
                type="range"
                aria-label={isLive ? 'Forecast timeline' : 'Historical archive timeline'}
                aria-valuetext={timelineLabel}
                min={0}
                max={timelineHours.length - 1}
                value={Math.min(timelineIndex, timelineHours.length - 1)}
                onChange={(e) => onTimelineChange(Number(e.target.value))}
                className="h-1.5 min-w-0 flex-1 cursor-pointer accent-slate-900 dark:accent-sky-400"
              />

              <button
                type="button"
                onClick={onCycleTimelineSpeed}
                aria-label={`Animation playback speed: ${timelineSpeed}x`}
                title="Animation playback speed"
                className="shrink-0 rounded-lg border border-slate-200 px-2 py-1 tabular-nums text-[11px] font-semibold text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
              >
                {timelineSpeed}x
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
