import { fileURLToPath } from 'node:url';
import { US_STATES } from '../../shared/states';
import { round1 } from '../../shared/units';

const INVENTORY_URL =
  'https://www.ncei.noaa.gov/data/normals-monthly/1991-2020/doc/inventory_30yr.txt';
const DATA_URL = 'https://www.ncei.noaa.gov/access/services/data/v1';

interface StationCandidate {
  id: string;
  lat: number;
  lon: number;
  state: string;
  name: string;
  distKm: number;
}

interface NceiMonthlyRow {
  STATION?: string;
  DATE?: string;
  'MLY-TMAX-NORMAL'?: string;
  'MLY-TMIN-NORMAL'?: string;
}

function haversineKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function parseInventory(text: string): Array<Omit<StationCandidate, 'distKm'>> {
  const out: Array<Omit<StationCandidate, 'distKm'>> = [];
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(
      /^([A-Z0-9]{11})\s+(-?\d+\.\d+)\s+(-?\d+\.\d+)\s+-?\d+\.\d+\s+([A-Z]{2})\s+(.+)$/,
    );
    if (!m) continue;
    const [, id, latStr, lonStr, state, rawName] = m;
    const lat = Number(latStr);
    const lon = Number(lonStr);
    if (!id || !state || !Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    out.push({ id, lat, lon, state, name: (rawName ?? '').trim() });
  }
  return out;
}

console.log('Downloading NOAA NCEI 1991–2020 station inventory...');
const invRes = await fetch(INVENTORY_URL, { signal: AbortSignal.timeout(30_000) });
if (!invRes.ok) {
  throw new Error(`Failed to fetch NCEI inventory (${invRes.status})`);
}
const allStations = parseInventory(await invRes.text());

const candidatesByState = new Map<string, StationCandidate[]>();
const stationIdsToFetch = new Set<string>();

for (const st of US_STATES) {
  const sameState = allStations
    .filter((s) => s.state === st.code && s.id.startsWith('US'))
    .map((s) => ({ ...s, distKm: haversineKm(st.lat, st.lon, s.lat, s.lon) }))
    .sort((a, b) => {
      // Favor USW airport/NWS stations (+12 km penalty for non-USW) for completeness
      const aScore = a.distKm + (a.id.startsWith('USW') ? 0 : 12);
      const bScore = b.distKm + (b.id.startsWith('USW') ? 0 : 12);
      return aScore - bScore;
    })
    .slice(0, 6);

  if (sameState.length === 0) {
    throw new Error(`No NCEI stations found for state ${st.code}`);
  }
  candidatesByState.set(st.code, sameState);
  for (const c of sameState) stationIdsToFetch.add(c.id);
}

const stationIds = Array.from(stationIdsToFetch);
const rowsByStation = new Map<string, Map<number, [number, number]>>();

console.log(`Fetching 1991–2020 monthly normals across ${stationIds.length} candidate stations...`);
for (let i = 0; i < stationIds.length; i += 50) {
  const batch = stationIds.slice(i, i + 50);
  const params = new URLSearchParams({
    dataset: 'normals-monthly-1991-2020',
    stations: batch.join(','),
    dataTypes: 'MLY-TMAX-NORMAL,MLY-TMIN-NORMAL',
    format: 'json',
    units: 'standard',
  });
  const res = await fetch(`${DATA_URL}?${params.toString()}`, {
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) {
    throw new Error(`NCEI data fetch failed (${res.status}): ${await res.text()}`);
  }
  const rows = (await res.json()) as NceiMonthlyRow[];
  for (const row of rows) {
    const id = row.STATION;
    const month = Number(row.DATE) - 1;
    const tmax = Number(row['MLY-TMAX-NORMAL']);
    const tmin = Number(row['MLY-TMIN-NORMAL']);
    if (!id || month < 0 || month > 11 || !Number.isFinite(tmax) || !Number.isFinite(tmin)) {
      continue;
    }
    const map = rowsByStation.get(id) ?? new Map<number, [number, number]>();
    map.set(month, [round1(tmax), round1(tmin)]);
    rowsByStation.set(id, map);
  }
}

const states: Record<string, [number, number][]> = {};
for (const st of US_STATES) {
  const candidates = candidatesByState.get(st.code) ?? [];
  let chosen: { candidate: StationCandidate; months: Map<number, [number, number]> } | null = null;
  for (const c of candidates) {
    const m = rowsByStation.get(c.id);
    if (m && m.size === 12) {
      chosen = { candidate: c, months: m };
      break;
    }
  }
  if (!chosen) {
    throw new Error(`No complete 12-month temperature normals found for ${st.code}`);
  }
  states[st.code] = Array.from({ length: 12 }, (_, m) => chosen.months.get(m)!);
  console.log(
    `  ${st.code} (${st.primaryCity}) -> ${chosen.candidate.id} (${chosen.candidate.name}, ${chosen.candidate.distKm.toFixed(1)} km)`,
  );
}

const outPath = fileURLToPath(new URL('../../shared/climateNormals.json', import.meta.url));
const output = {
  period: '1991-2020',
  source: 'noaa-ncei-normals',
  states,
};

await Bun.write(outPath, JSON.stringify(output));
const file = Bun.file(outPath);
console.log(`Wrote 1991–2020 climate normals to ${outPath} (${(file.size / 1024).toFixed(1)} KB)`);
