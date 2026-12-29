import {
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  useId,
  useMemo,
  useState,
} from 'react';
import type { HourlyPoint, TempUnit } from '../../shared/types';
import {
  MM_PER_INCH,
  TRACE_PRECIP_MM,
  clamp,
  fToC,
  formatPrecip,
  formatPrecipProb,
  formatPrecipRate,
  formatTemp,
} from '../../shared/units';
import { getWmoInfo } from '../../shared/wmoCodes';
import { formatHourShort, formatMonthDayHour, parseIsoHour } from '../utils/time';
import { CloudRain } from './Icons';

const MAX_CHART_POINTS = 36;

interface HourlyChartProps {
  hourly: HourlyPoint[];
  unit: TempUnit;
  activeIndex?: number | null;
  emphasizePrecip?: boolean;
}

interface TempScale {
  min: number;
  max: number;
  gridTicks: number[];
  labelTicks: number[];
}

interface PrecipScale {
  maxMm: number;
  ticks: { valueMm: number; label: string }[];
}

interface CoordPoint {
  x: number;
  tempY: number;
  precipH: number;
  point: HourlyPoint;
}

const CHART_WIDTH = 360;
const PLOT_LEFT = 36;
const PLOT_RIGHT = 350;
const DATA_LEFT = 42;
const DATA_RIGHT = 344;
const DATA_W = DATA_RIGHT - DATA_LEFT;
const PAD_TOP = 8;
const PAD_BOTTOM = 20;
const TEMP_PLOT_H = 60;
const PRECIP_PLOT_H = 50;

const TEMP_STEPS = [1, 2, 5, 10, 20, 25, 50];
const PRECIP_IN_TOPS = [0.04, 0.1, 0.2, 0.3, 0.4, 0.5, 0.8, 1.0, 1.5, 2.0, 3.0, 4.0, 5.0];
const PRECIP_MM_TOPS = [1, 2, 4, 6, 8, 10, 12, 16, 20, 30, 40, 50, 80, 100];

function computeNiceTempScale(values: number[]): TempScale {
  const rawMin = Math.min(...values);
  const rawMax = Math.max(...values);

  for (const step of TEMP_STEPS) {
    let low = Math.floor(rawMin / step) * step;
    let high = Math.ceil(rawMax / step) * step;
    let intervals = Math.round((high - low) / step);

    if (intervals === 0) {
      low -= step;
      high += step;
      intervals = 2;
    } else if (intervals === 1) {
      if (rawMin - low <= high - rawMax) {
        low -= step;
      } else {
        high += step;
      }
      intervals = 2;
    }

    if (intervals >= 2 && intervals <= 4) {
      const gridTicks: number[] = [];
      for (let i = 0; i <= intervals; i++) {
        gridTicks.push(low + i * step);
      }
      const labelTicks = intervals === 4 ? [low, low + step * 2, high] : gridTicks;
      return { min: low, max: high, gridTicks, labelTicks };
    }
  }

  const fallbackStep = Math.max(10, Math.ceil((rawMax - rawMin) / 3));
  const low = Math.floor(rawMin);
  const high = low + fallbackStep * 3;
  const ticks = [low, low + fallbackStep, low + fallbackStep * 2, high];
  return { min: low, max: high, gridTicks: ticks, labelTicks: ticks };
}

function formatPrecipTick(val: number, unit: TempUnit): string {
  if (val === 0) return '0';
  if (unit === 'C') {
    return Number.isInteger(val) ? `${val}` : val.toFixed(1);
  }
  if (val >= 1) {
    return Number.isInteger(val) ? `${val}.0` : val.toFixed(2).replace(/0$/, '');
  }
  return val.toFixed(2);
}

function computeNicePrecipScale(maxMm: number, unit: TempUnit): PrecipScale {
  const factor = unit === 'C' ? 1 : MM_PER_INCH;
  const tops = unit === 'C' ? PRECIP_MM_TOPS : PRECIP_IN_TOPS;
  const fallbackStep = unit === 'C' ? 20 : 2;
  const maxUnit = maxMm / factor;
  const topUnit =
    tops.find((c) => c >= maxUnit) ?? Math.ceil(maxUnit / fallbackStep) * fallbackStep;
  const midUnit = topUnit / 2;
  return {
    maxMm: topUnit * factor,
    ticks: [
      { valueMm: 0, label: '0' },
      { valueMm: midUnit * factor, label: formatPrecipTick(midUnit, unit) },
      { valueMm: topUnit * factor, label: formatPrecipTick(topUnit, unit) },
    ],
  };
}

function computeTimeTickIndices(points: HourlyPoint[]): number[] {
  const n = points.length;
  if (n <= 1) return [0];
  if (n <= 4) return [0, n - 1];

  const minGapPx = 36;
  const xFor = (i: number) => DATA_LEFT + (i / (n - 1)) * DATA_W;

  let candidates: number[] = [];
  if (n >= 12) {
    for (let i = 0; i < n; i++) {
      const hour = parseIsoHour(points[i]!.time);
      if (hour !== null && hour % 6 === 0) {
        candidates.push(i);
      }
    }
  }

  if (candidates.length < 3) {
    const step = Math.max(2, Math.ceil((n - 1) / 5));
    candidates = [];
    for (let i = 0; i < n; i += step) {
      candidates.push(i);
    }
  }

  const picked: number[] = [];
  for (const idx of candidates) {
    if (picked.length === 0 || xFor(idx) - xFor(picked[picked.length - 1]!) >= minGapPx) {
      picked.push(idx);
    }
  }

  if (picked.length === 0) {
    picked.push(0);
  }
  const last = n - 1;
  if (
    picked[picked.length - 1] !== last &&
    xFor(last) - xFor(picked[picked.length - 1]!) >= minGapPx
  ) {
    picked.push(last);
  }

  return picked;
}

function precipBarClass(point: HourlyPoint, isHovered: boolean): string {
  const cat = getWmoInfo(point.weatherCode).category;
  if (cat === 'snow' || cat === 'freezing-rain') {
    return isHovered
      ? 'fill-cyan-500 dark:fill-cyan-300'
      : 'fill-cyan-400/85 dark:fill-cyan-300/80';
  }
  if (cat === 'thunderstorm' || point.precipitationMm >= 4) {
    return isHovered
      ? 'fill-indigo-600 dark:fill-indigo-300'
      : 'fill-indigo-500/85 dark:fill-indigo-400/85';
  }
  if (point.precipitationMm >= 1.5) {
    return isHovered
      ? 'fill-blue-600 dark:fill-blue-300'
      : 'fill-blue-500/85 dark:fill-blue-400/85';
  }
  return isHovered ? 'fill-sky-500 dark:fill-sky-300' : 'fill-sky-400/85 dark:fill-sky-400/75';
}

function PlotHorizontalGrid({
  rows,
}: {
  rows: Array<{ key: string | number; y: number; isBase: boolean; label: string | null }>;
}) {
  return (
    <>
      {rows.map((row) => (
        <g key={row.key}>
          <line
            x1={PLOT_LEFT}
            y1={row.y}
            x2={PLOT_RIGHT}
            y2={row.y}
            className={
              row.isBase
                ? 'stroke-slate-300/85 dark:stroke-slate-700/75'
                : 'stroke-slate-200/80 dark:stroke-slate-700/45'
            }
            strokeDasharray={row.isBase ? undefined : '2 3'}
            strokeWidth={row.isBase ? 1 : 0.8}
          />
          {row.label !== null && (
            <text
              x={PLOT_LEFT - 6}
              y={row.y + 3}
              textAnchor="end"
              className="fill-slate-400 text-[9.5px] tabular-nums"
            >
              {row.label}
            </text>
          )}
        </g>
      ))}
    </>
  );
}

function PlotGuides({
  coords,
  tickIndices,
  plotBottom,
  timelineX,
  hoverX,
}: {
  coords: CoordPoint[];
  tickIndices: number[];
  plotBottom: number;
  timelineX: number | null;
  hoverX: number | null;
}) {
  return (
    <>
      {tickIndices.map((idx) => {
        const c = coords[idx];
        if (!c) return null;
        return (
          <line
            key={`vg-${idx}`}
            x1={c.x}
            y1={PAD_TOP}
            x2={c.x}
            y2={plotBottom}
            className="stroke-slate-200/60 dark:stroke-slate-700/35"
            strokeWidth={0.75}
          />
        );
      })}

      {timelineX !== null && (
        <line
          x1={timelineX}
          y1={PAD_TOP - 2}
          x2={timelineX}
          y2={plotBottom}
          className="stroke-amber-500/80 dark:stroke-amber-400/80"
          strokeDasharray="2 2"
          strokeWidth={1.2}
        />
      )}

      {hoverX !== null && (
        <line
          x1={hoverX}
          y1={PAD_TOP - 2}
          x2={hoverX}
          y2={plotBottom}
          className="stroke-slate-400/75 dark:stroke-slate-400/60"
          strokeDasharray="2 2"
          strokeWidth={1}
        />
      )}
    </>
  );
}

function PlotTimeLabels({
  coords,
  tickIndices,
  svgHeight,
}: {
  coords: CoordPoint[];
  tickIndices: number[];
  svgHeight: number;
}) {
  return (
    <>
      {tickIndices.map((idx) => {
        const c = coords[idx];
        if (!c) return null;
        const isMidnight = parseIsoHour(c.point.time) === 0;
        return (
          <text
            key={`lbl-${idx}`}
            x={c.x}
            y={svgHeight - 4}
            textAnchor="middle"
            className={
              isMidnight
                ? 'fill-slate-600 text-[9.5px] font-medium tabular-nums dark:fill-slate-300'
                : 'fill-slate-400 text-[9.5px] tabular-nums'
            }
          >
            {formatHourShort(c.point.time)}
          </text>
        );
      })}
    </>
  );
}

export function HourlyChart({
  hourly,
  unit,
  activeIndex = null,
  emphasizePrecip = false,
}: HourlyChartProps) {
  const maxPoints = MAX_CHART_POINTS;
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const gradId = useId();

  const tempPlotBottom = PAD_TOP + TEMP_PLOT_H;
  const tempSvgHeight = tempPlotBottom + PAD_BOTTOM;
  const precipPlotBottom = PAD_TOP + PRECIP_PLOT_H;
  const precipSvgHeight = precipPlotBottom + PAD_BOTTOM;

  const chart = useMemo(() => {
    if (hourly.length < 2) return null;
    let startIdx = 0;
    if (hourly.length > maxPoints && activeIndex !== null && activeIndex >= 0) {
      const clampedTarget = clamp(activeIndex, 0, hourly.length - 1);
      startIdx = clamp(clampedTarget - Math.floor(maxPoints / 2), 0, hourly.length - maxPoints);
    }
    const points = hourly.slice(startIdx, startIdx + maxPoints);
    const localActiveIdx =
      activeIndex !== null && activeIndex >= startIdx && activeIndex < startIdx + points.length
        ? activeIndex - startIdx
        : null;

    const temps = points.map((p) => (unit === 'C' ? fToC(p.temperatureF) : p.temperatureF));
    const minT = Math.min(...temps);
    const maxT = Math.max(...temps);
    const tempScale = computeNiceTempScale(temps);
    const tempSpan = Math.max(1, tempScale.max - tempScale.min);

    const totalPrecipMm = points.reduce((sum, p) => sum + Math.max(0, p.precipitationMm), 0);
    const maxPrecipMm = Math.max(0, ...points.map((p) => Math.max(0, p.precipitationMm)));
    const maxProb = Math.max(0, ...points.map((p) => Math.max(0, p.precipitationProb ?? 0)));
    const hasMeasurablePrecip = maxPrecipMm >= TRACE_PRECIP_MM;
    const precipScale = computeNicePrecipScale(maxPrecipMm, unit);

    const slotW = points.length > 1 ? DATA_W / (points.length - 1) : DATA_W;
    const barWidth = clamp(slotW * 0.68, 3, 8);
    const tickIndices = computeTimeTickIndices(points);

    const coords: CoordPoint[] = points.map((p, i) => {
      const x = DATA_LEFT + (i / (points.length - 1)) * DATA_W;
      const tVal = temps[i] ?? tempScale.min;
      const tempY = tempPlotBottom - ((tVal - tempScale.min) / tempSpan) * TEMP_PLOT_H;
      const precipH =
        p.precipitationMm >= TRACE_PRECIP_MM
          ? Math.min(
              PRECIP_PLOT_H,
              Math.max(2.5, (p.precipitationMm / precipScale.maxMm) * PRECIP_PLOT_H),
            )
          : 0;
      return { x, tempY, precipH, point: p };
    });

    const linePath = coords
      .map((c, idx) => `${idx === 0 ? 'M' : 'L'} ${c.x.toFixed(1)} ${c.tempY.toFixed(1)}`)
      .join(' ');
    const areaPath = `${linePath} L ${coords[coords.length - 1]!.x.toFixed(1)} ${tempPlotBottom.toFixed(
      1,
    )} L ${coords[0]!.x.toFixed(1)} ${tempPlotBottom.toFixed(1)} Z`;

    const roundedMinT = Math.round(minT);
    const roundedMaxT = Math.round(maxT);
    const tempRangeLabel =
      roundedMinT === roundedMaxT
        ? `${roundedMinT}°${unit}`
        : `${roundedMinT}°–${roundedMaxT}°${unit}`;

    return {
      points,
      localActiveIdx,
      tempScale,
      tempSpan,
      totalPrecipMm,
      maxProb,
      hasMeasurablePrecip,
      precipScale,
      barWidth,
      tickIndices,
      coords,
      linePath,
      areaPath,
      tempRangeLabel,
    };
  }, [hourly, maxPoints, activeIndex, unit, tempPlotBottom]);

  if (!chart) {
    return (
      <div className="rounded-xl border border-slate-200/70 p-4 text-center text-xs text-slate-400 dark:border-slate-800">
        Hourly curve unavailable
      </div>
    );
  }

  const {
    points,
    localActiveIdx,
    tempScale,
    tempSpan,
    totalPrecipMm,
    maxProb,
    hasMeasurablePrecip,
    precipScale,
    barWidth,
    tickIndices,
    coords,
    linePath,
    areaPath,
    tempRangeLabel,
  } = chart;

  const active = hoverIdx !== null ? (coords[hoverIdx] ?? null) : null;
  const timelineCoord = localActiveIdx !== null ? (coords[localActiveIdx] ?? null) : null;
  const activeProbLabel = active ? formatPrecipProb(active.point.precipitationProb) : null;
  const scrubValue = hoverIdx ?? localActiveIdx ?? 0;
  const scrubPoint = coords[scrubValue]?.point;

  const handlePointerScrub = (e: ReactPointerEvent<SVGSVGElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    if (rect.width <= 0) return;
    const svgX = ((e.clientX - rect.left) / rect.width) * CHART_WIDTH;
    const ratio = clamp((svgX - DATA_LEFT) / DATA_W, 0, 1);
    setHoverIdx(Math.round(ratio * (points.length - 1)));
  };

  const handleKeyScrub = (e: ReactKeyboardEvent<SVGSVGElement>) => {
    const base = hoverIdx ?? localActiveIdx ?? 0;
    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      setHoverIdx(clamp(base - 1, 0, points.length - 1));
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      setHoverIdx(clamp(base + 1, 0, points.length - 1));
    } else if (e.key === 'Home') {
      e.preventDefault();
      setHoverIdx(0);
    } else if (e.key === 'End') {
      e.preventDefault();
      setHoverIdx(points.length - 1);
    } else if (e.key === 'Escape' && hoverIdx !== null) {
      e.preventDefault();
      e.stopPropagation();
      setHoverIdx(null);
    }
  };

  const precipCardClass = emphasizePrecip
    ? 'rounded-xl border border-sky-300/75 bg-sky-50/40 px-3 py-2.5 dark:border-sky-700/60 dark:bg-sky-950/20'
    : 'ws-card px-3 py-2.5';

  return (
    <div className="space-y-2.5">
      <div className="ws-card px-3 py-2.5">
        <div className="mb-1 flex items-center justify-between gap-2 whitespace-nowrap text-[11px]">
          <span className="min-w-0 truncate font-medium text-slate-600 dark:text-slate-300">
            Hourly Temp <span className="font-normal text-slate-400">({points.length}h)</span>
          </span>
          {active ? (
            <span className="shrink-0 tabular-nums font-medium text-sky-600 dark:text-sky-400">
              {formatMonthDayHour(active.point.time)} ·{' '}
              {formatTemp(active.point.temperatureF, unit, true)}
            </span>
          ) : (
            <span className="shrink-0 tabular-nums font-medium text-slate-500 dark:text-slate-300">
              {tempRangeLabel}
            </span>
          )}
        </div>

        <svg
          role="slider"
          tabIndex={0}
          aria-label="Hourly temperature chart"
          aria-valuemin={0}
          aria-valuemax={points.length - 1}
          aria-valuenow={scrubValue}
          aria-valuetext={
            scrubPoint
              ? `${formatMonthDayHour(scrubPoint.time)}, ${formatTemp(scrubPoint.temperatureF, unit, true)}`
              : undefined
          }
          viewBox={`0 0 ${CHART_WIDTH} ${tempSvgHeight}`}
          className="w-full touch-pan-y overflow-visible rounded focus:outline-none focus-visible:ring-1 focus-visible:ring-sky-500 select-none"
          onPointerMove={handlePointerScrub}
          onPointerDown={handlePointerScrub}
          onPointerLeave={() => setHoverIdx(null)}
          onKeyDown={handleKeyScrub}
        >
          <defs>
            <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#0ea5e9" stopOpacity="0.24" />
              <stop offset="100%" stopColor="#0ea5e9" stopOpacity="0.0" />
            </linearGradient>
          </defs>

          <PlotHorizontalGrid
            rows={tempScale.gridTicks.map((tick) => ({
              key: `tg-${tick}`,
              y: tempPlotBottom - ((tick - tempScale.min) / tempSpan) * TEMP_PLOT_H,
              isBase: tick === tempScale.min,
              label: tempScale.labelTicks.includes(tick) ? `${Math.round(tick)}°` : null,
            }))}
          />

          <PlotGuides
            coords={coords}
            tickIndices={tickIndices}
            plotBottom={tempPlotBottom}
            timelineX={timelineCoord?.x ?? null}
            hoverX={active?.x ?? null}
          />

          <path d={areaPath} fill={`url(#${gradId})`} />
          <path
            d={linePath}
            fill="none"
            stroke="#0284c7"
            className="dark:stroke-sky-400"
            strokeWidth={2}
            strokeLinecap="round"
            strokeLinejoin="round"
          />

          {timelineCoord && !active && (
            <circle
              cx={timelineCoord.x}
              cy={timelineCoord.tempY}
              r={2.8}
              fill="#f59e0b"
              stroke="#ffffff"
              strokeWidth={1.2}
            />
          )}

          {active && (
            <circle
              cx={active.x}
              cy={active.tempY}
              r={3.5}
              className="fill-sky-600 dark:fill-sky-400"
              stroke="#ffffff"
              strokeWidth={1.5}
            />
          )}

          <PlotTimeLabels coords={coords} tickIndices={tickIndices} svgHeight={tempSvgHeight} />
        </svg>
      </div>

      <div className={precipCardClass}>
        <div className="mb-1 flex items-center justify-between gap-2 whitespace-nowrap text-[11px]">
          <span className="min-w-0 truncate font-medium text-slate-600 dark:text-slate-300">
            Hourly Precipitation{' '}
            <span className="font-normal text-slate-400">
              ({hasMeasurablePrecip ? (unit === 'C' ? 'mm/h' : 'in/h') : `${points.length}h`})
            </span>
          </span>
          {hasMeasurablePrecip ? (
            active ? (
              <span className="shrink-0 tabular-nums font-medium text-blue-600 dark:text-sky-300">
                {formatMonthDayHour(active.point.time)} ·{' '}
                {formatPrecipRate(active.point.precipitationMm, unit)}
                {activeProbLabel ? ` · ${activeProbLabel}` : ''}
              </span>
            ) : (
              <span className="shrink-0 tabular-nums font-medium text-blue-600/90 dark:text-sky-400/90">
                {formatPrecip(totalPrecipMm, unit)} total
              </span>
            )
          ) : (
            <span className="shrink-0 tabular-nums text-slate-400">{formatPrecip(0, unit)}</span>
          )}
        </div>

        {hasMeasurablePrecip ? (
          <svg
            role="slider"
            tabIndex={0}
            aria-label="Hourly precipitation chart"
            aria-valuemin={0}
            aria-valuemax={points.length - 1}
            aria-valuenow={scrubValue}
            aria-valuetext={
              scrubPoint
                ? `${formatMonthDayHour(scrubPoint.time)}, ${formatPrecipRate(scrubPoint.precipitationMm, unit)}`
                : undefined
            }
            viewBox={`0 0 ${CHART_WIDTH} ${precipSvgHeight}`}
            className="w-full touch-pan-y overflow-visible rounded focus:outline-none focus-visible:ring-1 focus-visible:ring-sky-500 select-none"
            onPointerMove={handlePointerScrub}
            onPointerDown={handlePointerScrub}
            onPointerLeave={() => setHoverIdx(null)}
            onKeyDown={handleKeyScrub}
          >
            <PlotHorizontalGrid
              rows={precipScale.ticks.map((tick) => ({
                key: `pg-${tick.label}`,
                y: precipPlotBottom - (tick.valueMm / precipScale.maxMm) * PRECIP_PLOT_H,
                isBase: tick.valueMm === 0,
                label: tick.label,
              }))}
            />

            <PlotGuides
              coords={coords}
              tickIndices={tickIndices}
              plotBottom={precipPlotBottom}
              timelineX={timelineCoord?.x ?? null}
              hoverX={active?.x ?? null}
            />

            {coords.map((c, idx) =>
              c.precipH > 0 ? (
                <rect
                  key={`pr-${idx}`}
                  x={c.x - barWidth / 2}
                  y={precipPlotBottom - c.precipH}
                  width={barWidth}
                  height={c.precipH}
                  rx={1.5}
                  className={precipBarClass(c.point, hoverIdx === idx)}
                />
              ) : null,
            )}

            <PlotTimeLabels coords={coords} tickIndices={tickIndices} svgHeight={precipSvgHeight} />
          </svg>
        ) : (
          <div className="mt-1 flex items-center justify-between gap-2 text-[11px] text-slate-400">
            <span className="flex items-center gap-1.5">
              <CloudRain size={12} className="shrink-0" />
              <span>No measurable precipitation</span>
            </span>
            {maxProb >= 15 && (
              <span className="tabular-nums text-blue-600/80 dark:text-sky-400/80">
                Peak {Math.round(maxProb)}% chance
              </span>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
