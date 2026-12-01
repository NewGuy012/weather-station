import type {
  StateDetailResponse,
  StateWeatherSnapshot,
  TempUnit,
  WeatherDatasetResponse,
} from '../../shared/types';
import {
  convertTemp,
  convertWind,
  degToCompass,
  formatPrecip,
  formatPrecipValue,
  formatWind,
} from '../../shared/units';
import { getWmoInfo } from '../../shared/wmoCodes';
import { resolveStateSlice } from './scales';

const FORMULA_PREFIX = /^\s*[=+\-@|]|^[\t\r]/;
const NUMERIC_LITERAL = /^-?\d+(?:\.\d+)?$/;

function escapeCsv(val: string | number | null | undefined): string {
  if (val === null || val === undefined) return '';
  let str = String(val);
  // Neutralize spreadsheet formula injection for non-numeric strings
  if (typeof val === 'string' && FORMULA_PREFIX.test(str) && !NUMERIC_LITERAL.test(str)) {
    str = `'${str}`;
  }
  if (str.includes(',') || str.includes('"') || str.includes('\n') || str.includes('\r')) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function getSortedStates(
  states: Record<string, StateWeatherSnapshot>,
): StateWeatherSnapshot[] {
  return Object.values(states).sort((a, b) => a.name.localeCompare(b.name));
}

export function resolveActiveTimestamp(
  dataset: Pick<WeatherDatasetResponse, 'timelineHours' | 'fetchedAt'>,
  timelineIndex: number,
  useTimeline: boolean,
): string {
  return useTimeline ? dataset.timelineHours[timelineIndex] ?? dataset.fetchedAt : dataset.fetchedAt;
}

export function buildStatesCsv(
  dataset: WeatherDatasetResponse,
  unit: TempUnit,
  timelineIndex: number,
  useTimeline: boolean,
): string {
  const header = [
    'Code',
    'State',
    'City',
    `Temp (${unit})`,
    `Feels Like (${unit})`,
    `High (${unit})`,
    `Low (${unit})`,
    'Condition',
    unit === 'C' ? 'Wind (km/h)' : 'Wind (mph)',
    'Wind Direction',
    'Humidity (%)',
    unit === 'C' ? 'Precip (mm)' : 'Precip (in)',
    unit === 'C' ? 'Precip Total (mm)' : 'Precip Total (in)',
    'Precip Chance (%)',
    'US AQI',
    'UV Index',
    'Timestamp',
  ];

  const ts = resolveActiveTimestamp(dataset, timelineIndex, useTimeline);
  const rows = getSortedStates(dataset.states).map((snap) => {
    const slice = resolveStateSlice(snap, timelineIndex, useTimeline);
    return [
      snap.code,
      snap.name,
      snap.city,
      convertTemp(slice.temperatureF, unit),
      convertTemp(slice.apparentTemperatureF, unit),
      convertTemp(snap.current.tempHighF, unit),
      convertTemp(snap.current.tempLowF, unit),
      getWmoInfo(slice.weatherCode).label,
      convertWind(slice.windSpeedMph, unit),
      degToCompass(slice.windDirectionDeg),
      Math.round(slice.humidity),
      formatPrecipValue(slice.precipitationMm, unit),
      formatPrecipValue(slice.precipitationTotalMm, unit),
      slice.precipitationProb !== null ? Math.round(slice.precipitationProb) : '',
      snap.current.usAqi ?? '',
      snap.current.uvIndex ?? '',
      ts,
    ]
      .map(escapeCsv)
      .join(',');
  });

  return [header.map(escapeCsv).join(','), ...rows].join('\n');
}

export function buildStateDetailCsv(detail: StateDetailResponse, unit: TempUnit): string {
  const header = [
    'State',
    'City',
    'Local Time',
    `Temp (${unit})`,
    `Feels Like (${unit})`,
    `Dew Point (${unit})`,
    'Condition',
    'Humidity (%)',
    'Wind',
    'Wind Dir',
    'Precip',
    'Precip Chance (%)',
    'Pressure (hPa)',
  ];

  const rows = detail.hourly.map((h) =>
    [
      detail.code,
      detail.city,
      h.time,
      convertTemp(h.temperatureF, unit),
      convertTemp(h.apparentTemperatureF, unit),
      convertTemp(h.dewPointF, unit),
      getWmoInfo(h.weatherCode).label,
      Math.round(h.humidity),
      formatWind(h.windSpeedMph, unit),
      degToCompass(h.windDirectionDeg),
      formatPrecip(h.precipitationMm, unit),
      h.precipitationProb !== null ? Math.round(h.precipitationProb) : '',
      h.pressureHpa ?? '',
    ]
      .map(escapeCsv)
      .join(','),
  );

  return [header.map(escapeCsv).join(','), ...rows].join('\n');
}

export function triggerDownload(filename: string, content: BlobPart, mimeType: string): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function exportMapAsPng(
  mapStageEl: HTMLDivElement,
  title: string,
  subtitle: string,
  isDark: boolean,
): Promise<void> {
  const outW = 1950;
  const headerH = 110;
  const mapH = 1220;
  const outH = headerH + mapH;

  const canvas = document.createElement('canvas');
  canvas.width = outW;
  canvas.height = outH;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas unavailable');

  ctx.fillStyle = isDark ? '#090e1a' : '#f5f7fa';
  ctx.fillRect(0, 0, outW, outH);

  ctx.fillStyle = isDark ? '#f8fafc' : '#0f172a';
  ctx.font = '600 34px -apple-system, BlinkMacSystemFont, Inter, sans-serif';
  ctx.fillText(title, 54, 56);

  ctx.fillStyle = isDark ? '#94a3b8' : '#475569';
  ctx.font = '400 22px -apple-system, BlinkMacSystemFont, Inter, sans-serif';
  ctx.fillText(subtitle, 54, 90);

  const svgs = Array.from(mapStageEl.querySelectorAll<SVGSVGElement>(':scope > svg'));
  const canvases = Array.from(mapStageEl.querySelectorAll<HTMLCanvasElement>(':scope > canvas'));

  const drawSvg = async (svg: SVGSVGElement) => {
    const clone = svg.cloneNode(true) as SVGSVGElement;
    clone.setAttribute('width', String(outW));
    clone.setAttribute('height', String(mapH));
    const xml = new XMLSerializer().serializeToString(clone);
    const url = URL.createObjectURL(new Blob([xml], { type: 'image/svg+xml;charset=utf-8' }));
    try {
      const img = new Image();
      img.width = outW;
      img.height = mapH;
      await new Promise<void>((resolve, reject) => {
        img.onload = () => resolve();
        img.onerror = () => reject(new Error('SVG rasterize failed'));
        img.src = url;
      });
      ctx.drawImage(img, 0, headerH, outW, mapH);
    } finally {
      URL.revokeObjectURL(url);
    }
  };

  if (svgs[0]) await drawSvg(svgs[0]);
  for (const layerCanvas of canvases) {
    const op = Number(layerCanvas.style.opacity || '1');
    ctx.save();
    ctx.globalAlpha = Number.isFinite(op) ? op : 1;
    ctx.drawImage(layerCanvas, 0, headerH, outW, mapH);
    ctx.restore();
  }
  if (svgs[1]) await drawSvg(svgs[1]);

  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
  if (!blob) throw new Error('PNG encoding failed');
  triggerDownload('us-weather-station.png', blob, 'image/png');
}
