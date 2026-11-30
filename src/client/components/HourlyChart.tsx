import { useState } from 'react';
import type { HourlyPoint, TempUnit } from '../../shared/types';
import {
  fToC,
  formatPrecipCompact,
  formatPrecipProb,
  formatPrecipRate,
  formatTemp,
} from '../../shared/units';
import { getWmoInfo } from '../../shared/wmoCodes';
import { formatHourShort } from '../utils/time';
import { CloudRain } from './Icons';

interface HourlyChartProps {
  hourly: HourlyPoint[];
  unit: TempUnit;
  maxPoints?: number;
  activeIndex?: number | null;
  emphasizePrecip?: boolean;
}

function precipBarClass(point: HourlyPoint, isHovered: boolean): string {
  const cat = getWmoInfo(point.weatherCode).category;
  if (cat === 'snow' || cat === 'freezing-rain') {
    return isHovered
      ? 'fill-cyan-500 dark:fill-cyan-300'
      : 'fill-cyan-400/80 dark:fill-cyan-300/75';
  }
  if (cat === 'thunderstorm' || point.precipitationMm >= 4) {
    return isHovered
      ? 'fill-indigo-600 dark:fill-indigo-300'
      : 'fill-indigo-500/85 dark:fill-indigo-400/85';
  }
  if (point.precipitationMm >= 1.5) {
    return isHovered
      ? 'fill-blue-600 dark:fill-blue-300'
      : 'fill-blue-500/85 dark:fill-blue-400/80';
  }
  return isHovered ? 'fill-sky-500 dark:fill-sky-300' : 'fill-sky-400/80 dark:fill-sky-400/70';
}

export function HourlyChart({
  hourly,
  unit,
  maxPoints = 36,
  activeIndex = null,
  emphasizePrecip = false,
}: HourlyChartProps) {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  if (hourly.length < 2) {
    return (
      <div className="rounded-xl border border-slate-200/70 p-4 text-center text-xs text-slate-400 dark:border-slate-800">
        Hourly curve unavailable
      </div>
    );
  }

  let startIdx = 0;
  if (hourly.length > maxPoints && activeIndex !== null && activeIndex >= 0) {
    const clampedTarget = Math.min(hourly.length - 1, Math.max(0, activeIndex));
    startIdx = Math.max(
      0,
      Math.min(hourly.length - maxPoints, clampedTarget - Math.floor(maxPoints / 2)),
    );
  }
  const points = hourly.slice(startIdx, startIdx + maxPoints);
  const localActiveIdx =
    activeIndex !== null && activeIndex >= startIdx && activeIndex < startIdx + points.length
      ? activeIndex - startIdx
      : null;

  const width = 360;
  const padX = 8;
  const padTop = 8;
  const tempPlotH = 46;
  const bandGap = 10;
  const precipPlotH = 28;
  const padBottom = 15;
  const plotW = width - padX * 2;

  const temps = points.map((p) => (unit === 'C' ? fToC(p.temperatureF) : p.temperatureF));
  const minT = Math.min(...temps);
  const maxT = Math.max(...temps);
  const rangeT = Math.max(4, maxT - minT);

  const totalPrecipMm = points.reduce((sum, p) => sum + Math.max(0, p.precipitationMm), 0);
  const maxPrecipMm = Math.max(0, ...points.map((p) => Math.max(0, p.precipitationMm)));
  const hasProbData = points.some((p) => p.precipitationProb !== null);
  const maxProb = hasProbData
    ? Math.max(0, ...points.map((p) => Math.max(0, p.precipitationProb ?? 0)))
    : 0;
  const showPrecipBand = maxPrecipMm >= 0.05 || maxProb >= 15 || emphasizePrecip;

  const tempBaselineY = padTop + tempPlotH;
  const precipTopY = tempBaselineY + bandGap;
  const precipBaselineY = precipTopY + precipPlotH;
  const svgHeight = showPrecipBand ? precipBaselineY + padBottom : tempBaselineY + padBottom;
  const precipScaleMax = Math.max(2, maxPrecipMm);
  const barWidth = Math.max(3, Math.min(6.5, (plotW / points.length) * 0.65));
  const tickStep = Math.max(5, Math.ceil((points.length - 1) / 4));

  const coords = points.map((p, i) => {
    const x = padX + (i / (points.length - 1)) * plotW;
    const tVal = temps[i] ?? 0;
    const y = tempBaselineY - ((tVal - minT) / rangeT) * tempPlotH;
    const rawPrecipH =
      p.precipitationMm >= 0.05
        ? Math.max(2.5, (p.precipitationMm / precipScaleMax) * (precipPlotH - 3))
        : 0;
    const probY =
      p.precipitationProb !== null
        ? precipBaselineY - (Math.max(0, Math.min(100, p.precipitationProb)) / 100) * (precipPlotH - 3)
        : null;
    return { x, y, precipH: rawPrecipH, probY, point: p };
  });

  const linePath = coords
    .map((c, idx) => `${idx === 0 ? 'M' : 'L'} ${c.x.toFixed(1)} ${c.y.toFixed(1)}`)
    .join(' ');
  const areaPath = `${linePath} L ${coords[coords.length - 1]!.x.toFixed(1)} ${tempBaselineY.toFixed(
    1,
  )} L ${coords[0]!.x.toFixed(1)} ${tempBaselineY.toFixed(1)} Z`;

  const probPath =
    showPrecipBand && hasProbData && maxProb > 0
      ? coords
          .reduce<string[]>((acc, c) => {
            if (c.probY === null) return acc;
            acc.push(`${acc.length === 0 ? 'M' : 'L'} ${c.x.toFixed(1)} ${c.probY.toFixed(1)}`);
            return acc;
          }, [])
          .join(' ')
      : '';

  const active = hoverIdx !== null ? coords[hoverIdx] : null;
  const timelineCoord = localActiveIdx !== null ? coords[localActiveIdx] : null;
  const activeProbLabel = active ? formatPrecipProb(active.point.precipitationProb) : null;

  return (
    <div className="rounded-xl border border-slate-200/60 bg-slate-50/50 px-3 py-2.5 dark:border-slate-800/70 dark:bg-slate-800/30">
      <div className="mb-1.5 flex flex-wrap items-center justify-between gap-1 text-[11px]">
        <span className="font-medium text-slate-500 dark:text-slate-400">
          Hourly ({points.length}h)
        </span>
        {active ? (
          <span className="flex items-center gap-1.5 tabular-nums font-medium">
            <span className="text-sky-600 dark:text-sky-400">
              {active.point.time.slice(5, 10)} {formatHourShort(active.point.time)} ·{' '}
              {formatTemp(active.point.temperatureF, unit, true)}
            </span>
            {(active.point.precipitationMm >= 0.05 || activeProbLabel) && (
              <span className="text-blue-600 dark:text-sky-300">
                {active.point.precipitationMm >= 0.05
                  ? formatPrecipRate(active.point.precipitationMm, unit)
                  : ''}
                {active.point.precipitationMm >= 0.05 && activeProbLabel ? ' · ' : ''}
                {activeProbLabel ?? ''}
              </span>
            )}
          </span>
        ) : (
          <span className="flex items-center gap-1.5 tabular-nums text-slate-400">
            <span>
              {Math.round(minT)}°–{Math.round(maxT)}°{unit}
            </span>
            {(totalPrecipMm >= 0.05 || maxProb >= 15) && (
              <span className="font-medium text-blue-600/90 dark:text-sky-400/90">
                ·{' '}
                {totalPrecipMm >= 0.05
                  ? formatPrecipCompact(totalPrecipMm, unit)
                  : `${Math.round(maxProb)}% peak`}
              </span>
            )}
          </span>
        )}
      </div>

      <svg
        viewBox={`0 0 ${width} ${svgHeight}`}
        className="w-full overflow-visible select-none"
        onMouseLeave={() => setHoverIdx(null)}
      >
        <defs>
          <linearGradient id="tempAreaGrad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#0ea5e9" stopOpacity="0.22" />
            <stop offset="100%" stopColor="#0ea5e9" stopOpacity="0.0" />
          </linearGradient>
        </defs>

        <line
          x1={padX}
          y1={tempBaselineY}
          x2={width - padX}
          y2={tempBaselineY}
          className="stroke-slate-200/70 dark:stroke-slate-700/55"
          strokeWidth={1}
        />

        <path d={areaPath} fill="url(#tempAreaGrad)" />
        <path
          d={linePath}
          fill="none"
          stroke="#0284c7"
          className="dark:stroke-sky-400"
          strokeWidth={1.85}
          strokeLinecap="round"
          strokeLinejoin="round"
        />

        {showPrecipBand && (
          <g>
            <line
              x1={padX}
              y1={precipBaselineY}
              x2={width - padX}
              y2={precipBaselineY}
              className="stroke-slate-200/70 dark:stroke-slate-700/55"
              strokeWidth={1}
            />

            {coords.map((c, idx) =>
              c.precipH > 0 ? (
                <rect
                  key={`pr-${idx}`}
                  x={c.x - barWidth / 2}
                  y={precipBaselineY - c.precipH}
                  width={barWidth}
                  height={c.precipH}
                  rx={1.5}
                  className={precipBarClass(c.point, hoverIdx === idx)}
                />
              ) : null,
            )}

            {probPath && (
              <path
                d={probPath}
                fill="none"
                stroke="#38bdf8"
                strokeOpacity={0.45}
                strokeWidth={1.2}
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            )}
          </g>
        )}

        {timelineCoord && (
          <line
            x1={timelineCoord.x}
            y1={padTop - 2}
            x2={timelineCoord.x}
            y2={showPrecipBand ? precipBaselineY : tempBaselineY}
            className="stroke-amber-500/75 dark:stroke-amber-400/75"
            strokeDasharray="2 2"
            strokeWidth={1.2}
          />
        )}

        {coords.map((c, idx) => {
          const isEdge = idx === coords.length - 1;
          const isTick = idx % tickStep === 0 && coords.length - 1 - idx >= 3;
          if (!isEdge && !isTick) {
            return null;
          }
          return (
            <text
              key={`lbl-${idx}`}
              x={c.x}
              y={svgHeight - 2}
              textAnchor="middle"
              className="fill-slate-400 text-[9px] tabular-nums"
            >
              {formatHourShort(c.point.time)}
            </text>
          );
        })}

        {active && (
          <g>
            <line
              x1={active.x}
              y1={padTop - 4}
              x2={active.x}
              y2={showPrecipBand ? precipBaselineY : tempBaselineY}
              className="stroke-slate-400/70"
              strokeDasharray="2 2"
              strokeWidth={1}
            />
            <circle
              cx={active.x}
              cy={active.y}
              r={3.5}
              fill="#0284c7"
              stroke="#ffffff"
              strokeWidth={1.5}
            />
            {showPrecipBand && active.probY !== null && probPath && (
              <circle
                cx={active.x}
                cy={active.probY}
                r={2.5}
                fill="#38bdf8"
                stroke="#ffffff"
                strokeWidth={1.2}
              />
            )}
          </g>
        )}

        {coords.map((c, idx) => {
          const stepW = plotW / coords.length;
          return (
            <rect
              key={`hit-${idx}`}
              x={c.x - stepW / 2}
              y={0}
              width={stepW}
              height={svgHeight}
              fill="transparent"
              onMouseEnter={() => setHoverIdx(idx)}
            />
          );
        })}
      </svg>

      {!showPrecipBand && (
        <div className="mt-1 flex items-center gap-1.5 text-[10px] text-slate-400">
          <CloudRain size={11} className="shrink-0" />
          <span>No measurable precipitation</span>
        </div>
      )}
    </div>
  );
}
